import type pg from "pg";
import type { v1 } from "@hydrogrid/contracts";
import { insertRows, transaction } from "../db/sql.js";

export class ConflictError extends Error {}

export type RegistrySyncResult = { status: "loaded" | "unchanged"; dataset_version: string; assets: number; connections: number; sensors: number };

/**
 * Persist the validated registry in one transaction. Identities are immutable: a dataset version may
 * only be loaded with the identity hash it was first loaded with, and asset codes never move IDs.
 */
export async function syncRegistry(pool: pg.Pool, payload: v1.RegistryPayload, opts: { srid?: number } = {}): Promise<RegistrySyncResult> {
  const srid = Number.isInteger(opts.srid) ? opts.srid! : 32643;
  const counts = { assets: payload.assets.length, connections: payload.connections.length, sensors: payload.sensors.length };
  return transaction(pool, async client => {
    const existing = await client.query<{ identity_sha256: string }>(
      "SELECT identity_sha256 FROM registry_versions WHERE dataset_version = $1 FOR UPDATE", [payload.dataset_version]);
    if (existing.rowCount) {
      if (existing.rows[0].identity_sha256 !== payload.identity_sha256) {
        throw new ConflictError(`Registry ${payload.dataset_version} already loaded with different identities; publish a new dataset version`);
      }
      return { status: "unchanged", dataset_version: payload.dataset_version, ...counts };
    }
    await client.query(
      `INSERT INTO registry_versions (dataset_version, identity_sha256, accepted, asset_count, connection_count, sensor_count)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [payload.dataset_version, payload.identity_sha256, payload.accepted, counts.assets, counts.connections, counts.sensors]);
    const codes = await client.query<{ asset_id: string; asset_code: string }>(
      "SELECT asset_id, asset_code FROM registry_assets WHERE asset_code = ANY($1) AND case_id = $2",
      [payload.assets.map(a => a.asset_code), payload.assets[0]?.case_id ?? "HG-001"]);
    const byCode = new Map(codes.rows.map(r => [r.asset_code, r.asset_id]));
    for (const a of payload.assets) {
      if (byCode.has(a.asset_code) && byCode.get(a.asset_code) !== a.asset_id) throw new ConflictError(`Asset code ${a.asset_code} cannot change identity`);
    }
    await insertRows(client, "registry_assets",
      ["asset_id", "asset_code", "case_id", "phase_id", "parent_asset_id", "asset_type", "name", "geom", "elevation_m", "vertical_datum_id",
        "design_parameters", "criticality", "model_ref", "simulation_ref", "provenance", "schema_version", "dataset_version"],
      payload.assets.map(a => [a.asset_id, a.asset_code, a.case_id, a.phase_id, a.parent_asset_id, a.asset_type, a.name, JSON.stringify(a.geometry),
        a.elevation_m, a.vertical_datum_id, a.design_parameters, a.criticality, a.model_ref, a.simulation_ref, a.provenance, a.schema_version, a.dataset_version]),
      {
        // Project geometry arrives in its declared engineering CRS; storage is EPSG:32643 (transformed when different).
        expressions: { geom: srid === 32643 ? "ST_SetSRID(ST_GeomFromGeoJSON(?), 32643)" : `ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(?), ${srid}), 32643)` },
        suffix: `ON CONFLICT (asset_id) DO UPDATE SET parent_asset_id = EXCLUDED.parent_asset_id, asset_type = EXCLUDED.asset_type,
          name = EXCLUDED.name, geom = EXCLUDED.geom, elevation_m = EXCLUDED.elevation_m, design_parameters = EXCLUDED.design_parameters,
          criticality = EXCLUDED.criticality, model_ref = EXCLUDED.model_ref, simulation_ref = EXCLUDED.simulation_ref,
          provenance = EXCLUDED.provenance, schema_version = EXCLUDED.schema_version, dataset_version = EXCLUDED.dataset_version`,
      });
    const ports = payload.assets.flatMap(a => a.ports.map(p => [a.asset_id, p.port_id, p.domain]));
    if (ports.length) await insertRows(client, "asset_ports", ["asset_id", "port_id", "domain"], ports, { suffix: "ON CONFLICT DO NOTHING" });
    if (payload.connections.length) {
      await insertRows(client, "asset_connections",
        ["connection_id", "source_asset_id", "source_port_id", "target_asset_id", "target_port_id", "connection_type", "directionality", "design_parameters", "provenance"],
        payload.connections.map(c => [c.connection_id, c.source_asset_id, c.source_port_id, c.target_asset_id, c.target_port_id, c.connection_type,
          c.directionality, c.design_parameters, c.provenance]),
        { suffix: "ON CONFLICT (connection_id) DO UPDATE SET design_parameters = EXCLUDED.design_parameters, directionality = EXCLUDED.directionality" });
    }
    if (payload.sensors.length) {
      await insertRows(client, "sensors",
        ["sensor_id", "station_asset_id", "monitored_asset_id", "metric_code", "unit", "sampling_interval_s", "provenance", "schema_version"],
        payload.sensors.map(s => [s.sensor_id, s.station_asset_id, s.monitored_asset_id, s.metric_code, s.unit, s.sampling_interval_s, s.provenance, s.schema_version]),
        { suffix: "ON CONFLICT (sensor_id) DO UPDATE SET sampling_interval_s = EXCLUDED.sampling_interval_s" });
    }
    return { status: "loaded", dataset_version: payload.dataset_version, ...counts };
  });
}

export async function registryLoaded(pool: pg.Pool): Promise<boolean> {
  const { rows } = await pool.query<{ n: string }>("SELECT count(*) AS n FROM registry_assets WHERE case_id = 'HG-001'");
  return Number(rows[0].n) > 0;
}

/** GeoJSON FeatureCollection in EPSG:4326 for exchange/GIS; authoritative storage remains EPSG:32643. */
export async function assetsGeoJson(pool: pg.Pool, phase?: number, caseId = "HG-001") {
  const { rows } = await pool.query(
    `SELECT asset_id, asset_code, phase_id, parent_asset_id, asset_type, name, elevation_m, vertical_datum_id, design_parameters,
            criticality, provenance, dataset_version, ST_AsGeoJSON(ST_Transform(geom, 4326), 7)::json AS geometry
       FROM registry_assets WHERE ($1::smallint IS NULL OR phase_id = $1) AND case_id = $2 ORDER BY asset_code`, [phase ?? null, caseId]);
  return {
    type: "FeatureCollection", crs_note: "EPSG:4326 lon/lat exchange; authoritative EPSG:32643; synthetic HG001-VD-01 heights",
    features: rows.map(({ geometry, ...properties }) => ({ type: "Feature", id: properties.asset_id, geometry, properties })),
  };
}

export async function assetDetail(pool: pg.Pool, assetId: string) {
  const asset = await pool.query(
    `SELECT a.*, ST_AsGeoJSON(a.geom)::json AS geometry_utm, ST_AsGeoJSON(ST_Transform(a.geom, 4326), 7)::json AS geometry_wgs84
       FROM registry_assets a WHERE asset_id = $1`, [assetId]);
  if (!asset.rowCount) return null;
  const { geom: _geom, ...row } = asset.rows[0];
  const [ports, connections, sensors] = await Promise.all([
    pool.query("SELECT port_id, domain FROM asset_ports WHERE asset_id = $1 ORDER BY port_id", [assetId]),
    pool.query("SELECT * FROM asset_connections WHERE source_asset_id = $1 OR target_asset_id = $1 ORDER BY connection_type, connection_id", [assetId]),
    pool.query("SELECT * FROM sensors WHERE station_asset_id = $1 OR monitored_asset_id = $1 ORDER BY metric_code", [assetId]),
  ]);
  return { ...row, ports: ports.rows, connections: connections.rows, sensors: sensors.rows };
}
