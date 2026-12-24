import type { FindingView } from "../db/finding-repository";
import { fullCitation, shortCitation } from "./references";

const STATUS: Record<string, string> = { supported: "Supported", contradicted: "Contradicted", inconclusive: "Inconclusive", unknown: "Undecided" };
// Readable in any field, unlike "worked" for a trial or "failed" for an archive search.
const OUTCOME: Record<string, string> = { succeeded: "positive result", failed: "negative result", inconclusive: "inconclusive result", not_run: "no result yet" };
const ROLE = { supports: "Evidence for", contradicts: "Evidence against", context: "Context" } as const;
const FLAG: Record<string, string> = { retracted: "**This paper has been retracted.**", concern: "**An expression of concern applies to this paper.**", corrected: "A correction to this paper has been published." };
const day = (value: Date | string) => new Date(value).toISOString().slice(0, 10);

/**
 * One finding as a document a supervisor, co-author or reviewer can read without
 * an account: the claim, everything for and against it, and how the judgement
 * changed. Problems are stated, never left out.
 */
export function findingReport(finding: FindingView & { history: Array<{ from: string | null; to: string; reason: string | null; at: Date; by: string | null }> }, workspaceName: string, now = new Date()): string {
  const lines = [`# ${finding.statement.replace(/\s+/g, " ")}`, "", `**Judgement:** ${STATUS[finding.status]}${finding.reviewedAt ? `, last reviewed ${day(finding.reviewedAt)}` : `, recorded ${day(finding.createdAt)}`}`, `**From:** ${workspaceName}, ${day(now)}`];
  if (finding.needsReview) lines.push("", "> The evidence has changed since this was last reviewed. Treat the judgement above as provisional.");
  const cited = new Map<string, string>();
  for (const role of ["supports", "contradicts", "context"] as const) {
    const items = finding.evidence.filter((item) => item.role === role);
    if (!items.length) continue;
    lines.push("", `## ${ROLE[role]}`);
    for (const item of items) {
      lines.push("", ...item.quote.trim().split(/\n+/).map((line) => `> ${line}`), "");
      if (item.kind === "experiment") lines.push(`Own work: ${item.title} (${OUTCOME[item.outcome!] ?? item.outcome})`);
      else {
        const reference = { title: item.title, authors: item.authors ?? [], year: item.year ?? null, venue: item.venue ?? null, doi: item.doi ?? null, abstract: null };
        cited.set(item.documentId!, fullCitation(reference) + (item.flag === "retracted" ? " [Retracted]" : ""));
        lines.push(`${reference.authors.length ? shortCitation(reference) : item.title}${item.page ? `, p. ${item.page}` : ""}`);
      }
      if (item.flag) lines.push("", FLAG[item.flag]!);
      if (item.drift === "reworded" || item.drift === "removed") lines.push("", `Quoted from version ${item.version}. Version ${item.latestVersion} ${item.drift === "removed" ? "no longer contains this passage" : "words this differently"}.`);
      if (item.drift === "changed") lines.push("", "This record was edited after it was linked here.");
    }
  }
  if (!finding.evidence.length) lines.push("", "No evidence is linked to this finding.");
  lines.push("", "## How the judgement changed", "", ...[...finding.history].reverse().map((entry) => `- ${day(entry.at)}: ${!entry.from ? `recorded as ${STATUS[entry.to]!.toLowerCase()}` : entry.from === entry.to ? `confirmed as ${STATUS[entry.to]!.toLowerCase()}` : `${STATUS[entry.from]!.toLowerCase()} to ${STATUS[entry.to]!.toLowerCase()}`}${entry.by ? ` by ${entry.by}` : ""}${entry.reason ? `. ${entry.reason}` : ""}`));
  if (cited.size) lines.push("", "## References", "", ...[...cited.values()].sort().map((citation) => `- ${citation}`));
  return `${lines.join("\n")}\n`;
}
