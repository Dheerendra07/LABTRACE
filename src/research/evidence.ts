import { contentWords, sha256, splitSentences } from "../lib/text";
import type { CitationReference, EvidenceRecord, RankedEvidence } from "./types";

/** The title is always shown beside a snippet, so do not repeat it inside. */
export function snippetOf(item: EvidenceRecord, length: number): string {
  const body = item.sourceType === "experiment_record" ? item.text.replace(/^Experiment: .*\n?/, "") : item.text;
  return body.slice(0, length);
}

export function buildCitationReferences(evidence: RankedEvidence[]): CitationReference[] {
  return evidence.map((item, index) => ({
    label: `E${index + 1}`,
    sourceId: item.id,
    sourceType: item.sourceType,
    title: item.title,
    snippet: snippetOf(item, 420),
    contentSha256: item.contentSha256,
    relevance: item.relevance,
    recordedAt: item.recordedAt,
    ...(item.documentId ? { documentId: item.documentId } : {}),
    ...(item.version ? { version: item.version } : {}),
    ...(item.page ? { page: item.page } : {}),
    ...(item.outcome ? { outcome: item.outcome } : {}),
    ...(item.status ? { status: item.status } : {}),
    ...(item.flag ? { flag: item.flag } : {})
  }));
}

/** Accepts [E1] and grouped forms such as [E1, E3]. */
export function citedLabels(text: string): string[] {
  const labels = new Set<string>();
  for (const group of text.matchAll(/\[(E\d+(?:\s*[,;]\s*E\d+)*)\]/g)) {
    for (const label of group[1]!.split(/\s*[,;]\s*/)) labels.add(label);
  }
  return [...labels];
}

export function extractKnownCitations(answer: string, references: CitationReference[]): CitationReference[] {
  const cited = new Set(citedLabels(answer));
  return references.filter((reference) => cited.has(reference.label));
}

export function unknownCitationLabels(answer: string, references: CitationReference[]): string[] {
  const known = new Set(references.map((reference) => reference.label));
  return citedLabels(answer).filter((label) => !known.has(label));
}

export interface GroundedSentence {
  text: string;
  paragraph: number;
  labels: string[];
  /** Share of the sentence's meaningful words found in the evidence it cites. */
  overlap: number;
  /** "neutral" sentences make no checkable claim, such as "The sources do not say." */
  level: "strong" | "partial" | "weak" | "uncited" | "neutral";
  /** Numbers in the sentence that appear nowhere in the cited evidence. */
  unsupportedNumbers: string[];
}

export interface Grounding { score: number; sentences: GroundedSentence[] }

const numbersIn = (text: string) => (text.replace(/\[E[^\]]*\]/g, " ").match(/\d+(?:[.,]\d+)*%?/g) ?? []).map((value) => value.replace(/%$/, "").replace(/,(?=\d{3})/g, ""));

/**
 * Checks an answer against its own citations without asking another model:
 * does each sentence cite something, do its words come from that source, and do
 * its numbers actually appear there? This measures wording, not truth.
 */
export function checkGrounding(answer: string, references: CitationReference[], evidence: EvidenceRecord[]): Grounding {
  const textFor = new Map(references.map((reference, index) => [reference.label, evidence[index]!.text]));
  // Keep a citation that follows the full stop attached to its sentence.
  const paragraphs = answer.split(/\n+/).filter((paragraph) => paragraph.trim());
  const sentences = paragraphs.flatMap((paragraph, index) =>
    splitSentences(paragraph.replace(/([.!?])\s*((?:\[E[^\]]*\]\s*)+)/g, " $2$1 ")).map((sentence) => ({ sentence, paragraph: index })));
  // Every sentence is returned, because the answer is displayed from this list.
  const checked = sentences
    .map(({ sentence, paragraph }): GroundedSentence => {
      const text = sentence.replace(/\s+([.!?,])/g, "$1").replace(/^[-*•#\s]+/, "");
      const words = [...new Set(contentWords(text.replace(/\[E[^\]]*\]/g, " ")))];
      const labels = citedLabels(text).filter((label) => textFor.has(label));
      if (!labels.length) {
        const claimsNothing = words.length < 2 || /\b(?:evidence|sources?|passages?|records?)\b.*\b(?:not|no|nothing)\b|\b(?:no|nothing)\b.*\b(?:evidence|sources?|passages?|records?)\b/i.test(text);
        return { text, paragraph, labels, overlap: 0, level: claimsNothing ? "neutral" : "uncited", unsupportedNumbers: [] };
      }
      const source = labels.map((label) => textFor.get(label)!).join("\n");
      const available = new Set(contentWords(source));
      const overlap = words.filter((word) => available.has(word)).length / Math.max(words.length, 1);
      const sourceNumbers = new Set(numbersIn(source));
      const unsupportedNumbers = [...new Set(numbersIn(text))].filter((value) => !sourceNumbers.has(value));
      const level = unsupportedNumbers.length ? "weak" : overlap >= 0.6 ? "strong" : overlap >= 0.35 ? "partial" : "weak";
      return { text, paragraph, labels, overlap: Math.round(overlap * 100) / 100, level, unsupportedNumbers };
    });
  const points = { strong: 1, partial: 0.5, weak: 0, uncited: 0, neutral: 0 };
  const claims = checked.filter((item) => item.level !== "neutral");
  const score = claims.length ? claims.reduce((sum, item) => sum + points[item.level], 0) / claims.length : 0;
  return { score: Math.round(score * 100) / 100, sentences: checked };
}

export interface ExtractedPoint { label: string; quote: string }

/** Quotes the most relevant sentence from each source, word for word. No model involved. */
export function extractPoints(question: string, references: CitationReference[], evidence: RankedEvidence[]): ExtractedPoint[] {
  const wanted = new Set(contentWords(question));
  const strongest = evidence[0]?.relevance ?? 0;
  return evidence.flatMap((item, index) => {
    if (item.sourceType === "research_entity" || item.sourceType === "research_relationship" || item.relevance < strongest * 0.45) return [];
    const parts = item.sourceType === "experiment_record" ? item.text.split("\n").slice(1) : splitSentences(item.text.replace(/^Finding: /, "").replace(/\nAssessed.*$/s, ""));
    const ranked = parts
      .map((text, position) => {
        const words = new Set(contentWords(text));
        const hits = [...wanted].filter((word) => words.has(word)).length;
        // For experiments the recorded lesson and outcome are what people ask about.
        const bonus = item.sourceType === "experiment_record" ? (/^What was learned/.test(text) ? 1.5 : /^Outcome/.test(text) ? 0.5 : 0) : 0;
        return { text, position, value: hits + bonus - Math.max(0, words.size - 45) / 30 };
      })
      .filter((part) => part.value > 0)
      .sort((a, b) => b.value - a.value)
      .slice(0, 2)
      .sort((a, b) => a.position - b.position);
    // Lines of a paper flow together; the fields of an experiment stay separate.
    const quote = ranked.map((part) => part.text).join(item.sourceType === "experiment_record" ? "\n" : " ").slice(0, 700);
    return quote ? [{ label: references[index]!.label, quote }] : [];
  }).slice(0, 5);
}

/** Commits to the question, the answer and the exact text of every source used. */
export function receiptDigest(input: { question: string; answer: string; mode: string; model: string | null; evidence: CitationReference[] }): string {
  return sha256(JSON.stringify([
    "labtrace-receipt-v1", input.question, input.answer, input.mode, input.model,
    input.evidence.map((item) => [item.label, item.sourceId, item.version ?? null, item.contentSha256])
  ]));
}
