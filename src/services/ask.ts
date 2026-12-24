import { hasMossCredentials } from "../config/env";
import { loadEvidence, searchEvidence } from "../db/evidence-store";
import { reciprocalRankFuse } from "../research/retrieval";
import type { RankedEvidence } from "../research/types";
import { semanticSearch } from "./moss";

/** Combines both searches and re-reads every result from the workspace's own records. */
export async function retrieve(workspaceId: string, question: string, topK: number): Promise<{ evidence: RankedEvidence[]; discarded: number; retrievalMs: number }> {
  const startedAt = performance.now();
  const [byText, byMeaning] = await Promise.all([
    searchEvidence(workspaceId, question, topK * 2),
    hasMossCredentials() ? semanticSearch(workspaceId, question, topK) : Promise.resolve([])
  ]);
  if (!byMeaning.length) {
    return { evidence: byText.slice(0, topK), discarded: 0, retrievalMs: performance.now() - startedAt };
  }

  const fused = reciprocalRankFuse([
    { name: "full_text", ids: byText.map((item) => item.id) },
    { name: "semantic", ids: byMeaning.map((item) => item.id) }
  ], topK * 2);
  const relevance = new Map(byText.map((item) => [item.id, item.relevance]));
  const semanticScore = new Map(byMeaning.map((item) => [item.id, Math.min(1, Math.max(0, item.score))]));
  const records = await loadEvidence(workspaceId, fused.map((item) => item.id));
  const evidence = fused.flatMap(({ id, channels }) => {
    const record = records.get(id);
    if (!record || (record.version && record.latestVersion && record.version < record.latestVersion)) return [];
    return [{ ...record, channels, relevance: relevance.get(id) ?? semanticScore.get(id) ?? 0 }];
  });
  return { evidence: evidence.slice(0, topK), discarded: fused.length - records.size, retrievalMs: performance.now() - startedAt };
}
