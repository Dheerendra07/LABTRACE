export interface Comparable { id: string; terms: string[] }

/**
 * Compares records by shared vocabulary, weighting rare words more. Blends
 * cosine (overall similarity) with containment (a short plan fully inside a
 * longer record still counts as the same idea).
 */
export function createSimilarity(corpus: Comparable[]): (a: string[], b: string[]) => { score: number; shared: string[] } {
  const frequency = new Map<string, number>();
  for (const item of corpus) for (const term of new Set(item.terms)) frequency.set(term, (frequency.get(term) ?? 0) + 1);
  const total = corpus.length;
  const weight = (term: string) => Math.log(1 + (total + 1) / ((frequency.get(term) ?? 0) + 0.5));

  return (a, b) => {
    const left = new Set(a);
    const right = new Set(b);
    const shared = [...left].filter((term) => right.has(term));
    if (shared.length < 2) return { score: 0, shared };
    const mass = (terms: Iterable<string>) => { let sum = 0; for (const term of terms) sum += weight(term) ** 2; return sum; };
    const common = mass(shared);
    const cosine = common / Math.sqrt(mass(left) * mass(right));
    const containment = common / Math.min(mass(left), mass(right));
    return { score: Math.round((0.6 * cosine + 0.4 * containment) * 100) / 100, shared: shared.sort((x, y) => weight(y) - weight(x)) };
  };
}
