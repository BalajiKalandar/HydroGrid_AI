import { applyCorpus, indexedModel, knownIndexKeys } from "../repositories/knowledge.js";
import type { Deps } from "./simulation.js";

let pending: Promise<unknown> | null = null;

/**
 * Incremental re-index (B4): the API sends the index keys it holds; intelligence returns only changed
 * documents with embedded chunks. Serialised so concurrent requests never interleave writes.
 */
export async function reindexKnowledge(deps: Deps) {
  while (pending) await pending.catch(() => undefined);
  const work = (async () => {
    const startedAt = new Date();
    const corpus = await deps.intelligence.knowledgeCorpus(await knownIndexKeys(deps.pool));
    return applyCorpus(deps.pool, corpus, startedAt);
  })();
  pending = work;
  try { return await work; } finally { if (pending === work) pending = null; }
}

/** Build the index on first use, so search works on a fresh database without a manual step. */
export async function ensureKnowledgeIndex(deps: Deps) {
  if ((await indexedModel(deps.pool)).chunks === 0) await reindexKnowledge(deps);
}
