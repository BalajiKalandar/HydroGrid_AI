import type pg from "pg";

/**
 * Parameterised multi-row INSERT in chunks (values are always bound, never interpolated).
 * `expressions` optionally wraps a placeholder, e.g. { geom: "ST_SetSRID(ST_GeomFromGeoJSON(?), 32643)" }.
 */
export async function insertRows(client: pg.PoolClient, table: string, columns: string[], rows: unknown[][],
  { suffix = "", expressions = {} as Record<string, string>, chunk = 500 } = {}): Promise<void> {
  for (let start = 0; start < rows.length; start += chunk) {
    const slice = rows.slice(start, start + chunk);
    const params: unknown[] = [];
    const tuples = slice.map(row => `(${row.map((value, i) => {
      params.push(value);
      const placeholder = `$${params.length}`;
      const expression = expressions[columns[i]];
      return expression ? expression.replace("?", placeholder) : placeholder;
    }).join(", ")})`);
    await client.query(`INSERT INTO ${table} (${columns.join(", ")}) VALUES ${tuples.join(", ")} ${suffix}`, params);
  }
}

export async function transaction<T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
