import type pg from "pg";
import type { v1 } from "@hydrogrid/contracts";

export const HISTORY_TURNS = 6;

/** Creates the conversation if new; returns the next turn index and the bounded history (scopes, never answers). */
export async function conversationContext(pool: pg.Pool, conversationId: string) {
  await pool.query("INSERT INTO assistant_conversations (conversation_id) VALUES ($1) ON CONFLICT DO NOTHING", [conversationId]);
  const { rows } = await pool.query(
    `SELECT turn_index, question, intents, scope FROM assistant_turns WHERE conversation_id = $1 ORDER BY turn_index DESC LIMIT $2`,
    [conversationId, HISTORY_TURNS]);
  const next = rows.length ? rows[0].turn_index + 1 : 0;
  return { turnIndex: next, history: rows.reverse().map(r => ({ question: r.question, intents: r.intents, scope: r.scope })) };
}

export async function saveTurn(pool: pg.Pool, a: v1.CentralAnswer) {
  await pool.query(
    `INSERT INTO assistant_turns (conversation_id, turn_index, question, simulation_run_id, intents, scope, route, generated_by, llm_used, answer)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [a.conversation_id, a.turn_index, a.question, a.scope.simulation_run_id, a.intents, JSON.stringify(a.scope), a.route,
      a.generated_by, a.llm_used, JSON.stringify(a)]);
}

export async function getConversation(pool: pg.Pool, conversationId: string) {
  const conv = await pool.query("SELECT created_at FROM assistant_conversations WHERE conversation_id = $1", [conversationId]);
  if (!conv.rowCount) return null;
  const { rows } = await pool.query("SELECT answer FROM assistant_turns WHERE conversation_id = $1 ORDER BY turn_index LIMIT 200", [conversationId]);
  return { conversation_id: conversationId, created_at_utc: conv.rows[0].created_at.toISOString(), turns: rows.map(r => r.answer) };
}
