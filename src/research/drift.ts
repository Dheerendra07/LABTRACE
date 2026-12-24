import { splitSentences } from "../lib/text";

export type DriftState = "current" | "carried_over" | "reworded" | "removed";

const normalise = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}.%]+/gu, " ").replace(/\.(?=\s|$)/g, "").trim();

/**
 * Is a cited passage still present in a newer version of its source? Compared
 * sentence by sentence, because text that moves between pages or passages has
 * not changed in meaning.
 */
export function comparePassage(cited: string, latestText: string): { state: Exclude<DriftState, "current">; kept: number; missing: string[] } {
  const haystack = ` ${normalise(latestText)} `;
  let sentences = splitSentences(cited).filter((sentence) => normalise(sentence).split(" ").length >= 4);
  // The first and last pieces of a passage are often cut mid-sentence.
  if (sentences.length > 3) sentences = sentences.slice(1, -1);
  if (!sentences.length) sentences = [cited];
  const missing = sentences.filter((sentence) => !haystack.includes(` ${normalise(sentence)} `));
  const kept = 1 - missing.length / sentences.length;
  return { state: missing.length === 0 ? "carried_over" : kept >= 0.5 ? "reworded" : "removed", kept, missing: missing.slice(0, 3) };
}
