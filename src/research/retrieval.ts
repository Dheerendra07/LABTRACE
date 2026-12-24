export interface RetrievalList { name: string; ids: string[] }

/**
 * Reciprocal Rank Fusion merges result lists by position, because scores from
 * different search systems are not comparable with each other.
 */
export function reciprocalRankFuse(lists: RetrievalList[], topK: number, rankConstant = 60): Array<{ id: string; score: number; channels: string[] }> {
  const fused = new Map<string, { id: string; score: number; channels: string[] }>();
  for (const list of lists) {
    list.ids.forEach((id, index) => {
      const entry = fused.get(id) ?? { id, score: 0, channels: [] };
      entry.score += 1 / (rankConstant + index + 1);
      if (!entry.channels.includes(list.name)) entry.channels.push(list.name);
      fused.set(id, entry);
    });
  }
  return [...fused.values()].sort((a, b) => b.score - a.score).slice(0, Math.max(0, topK));
}
