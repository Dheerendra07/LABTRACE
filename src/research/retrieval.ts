import type { RetrievedDocument } from "../services/moss";

export interface RetrievalList {
  name: string;
  documents: RetrievedDocument[];
}

/**
 * Reciprocal Rank Fusion combines differently-scaled retrieval scores using
 * rank positions rather than pretending that provider scores are comparable.
 * Metadata from later lists overrides earlier metadata, allowing canonical
 * database provenance to replace untrusted provider metadata.
 */
export function reciprocalRankFuse(
  lists: RetrievalList[],
  topK: number,
  rankConstant = 60
): RetrievedDocument[] {
  const fused = new Map<string, {
    document: RetrievedDocument;
    score: number;
    sources: Set<string>;
  }>();

  for (const list of lists) {
    list.documents.forEach((document, index) => {
      const contribution = 1 / (rankConstant + index + 1);
      const current = fused.get(document.id);
      if (current) {
        current.score += contribution;
        current.sources.add(list.name);
        current.document = {
          ...current.document,
          ...(list.name === "postgres_full_text" ? { text: document.text } : {}),
          metadata: {
            ...(current.document.metadata ?? {}),
            ...(document.metadata ?? {})
          }
        };
      } else {
        fused.set(document.id, {
          document,
          score: contribution,
          sources: new Set([list.name])
        });
      }
    });
  }

  return [...fused.values()]
    .sort((left, right) => right.score - left.score)
    .slice(0, Math.max(0, topK))
    .map(({ document, score, sources }) => ({
      ...document,
      score,
      metadata: {
        ...(document.metadata ?? {}),
        retrieval_sources: [...sources].join(",")
      }
    }));
}
