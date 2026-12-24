import { keepMatch, keepWorks, knownMatches, knownWorks } from "../db/registry-repository";
import { listStatus } from "../db/retraction-repository";
import { AppError } from "../lib/http";
import { isSamePaper, isUntitled, matchKey, searchText, type Citation } from "../research/citations";
import { findWorks, searchWorks, standingFlag, type Lane, type Notice, type RegistryWork, type Severity } from "./registry";
import { inRetractionList, listedByDoi } from "./retraction-list";

export type Verdict =
  | Exclude<Severity, "info"> | "clear"
  /** The DOI is not registered: usually a typing mistake. */
  | "unknown"
  /** No DOI, but its title was compared with every known retraction and isn't among them. */
  | "compared"
  /** No DOI, and no paper that fits for certain. */
  | "unmatched"
  /** No DOI, and this check had already searched for as many titles as it may. */
  | "unsearched"
  /** The registry didn't answer. */
  | "unavailable";

export interface CheckedCitation {
  n: number; label: string | null; text: string; verdict: Verdict; doi: string | null; matchedBy: "doi" | "title" | null;
  title: string | null; authors: string[]; year: number | null; venue: string | null; notices: Notice[];
  /** The list itself already says that the paper was retracted. */
  admitted: boolean;
}
export type CheckEvent = { type: "items"; items: CheckedCitation[] } | { type: "progress"; done: number; total: number };

/** Notices appear at any time, but asking twice a day about the same paper helps nobody. */
const FRESH_HOURS = 12;

/** Looks up DOIs, using what is already known. Papers that couldn't be asked about are left out. */
export async function* lookUp(dois: string[], options: { lane?: Lane; signal?: AbortSignal; freshHours?: number } = {}): AsyncGenerator<Map<string, RegistryWork | null>> {
  const known = await knownWorks(dois, options.freshHours ?? FRESH_HOURS);
  if (known.size) yield new Map([...known].map(([doi, item]) => [doi, item.work]));
  for await (const found of findWorks(dois.filter((doi) => !known.has(doi)), options)) { await keepWorks(found); yield found; }
}

/** The DOI of the paper a printed reference describes, or null if none fits. */
export async function matchCitation(item: Citation, options: { lane?: Lane; signal?: AbortSignal } = {}): Promise<string | null> {
  const found = await searchWorks(searchText(item), options);
  const same = found.filter(({ work, place }) => isSamePaper(item, work, place)).map(({ work }) => work);
  // The same title can belong to a preprint and an article. The year decides, then the registry's own order.
  const work = same.find((candidate) => candidate.year === item.year) ?? same[0] ?? null;
  if (work) await keepWorks(new Map([[work.doi, work]]));
  await keepMatch(matchKey(item), work?.doi ?? null);
  return work?.doi ?? null;
}

/**
 * Checks a reference list, reporting each answer as soon as it is known. `searches`
 * limits how many references without a DOI are looked for by title, which is slow.
 */
export async function* checkCitations(citations: Citation[], { searches, signal }: { searches: number; signal?: AbortSignal }): AsyncGenerator<CheckEvent> {
  const total = citations.length; const open = new Map(citations.map((item, index) => [index, item]));
  let done = 0;
  const report = (index: number, verdict: Verdict, work: RegistryWork | null = null, matchedBy: CheckedCitation["matchedBy"] = null): CheckedCitation => {
    const item = citations[index]!;
    open.delete(index); done += 1;
    return {
      n: index + 1, label: item.label, text: item.text, verdict, matchedBy, doi: work ? work.doi || null : item.dois[0] ?? null, title: work?.title || item.title, authors: work?.authors ?? [], year: work?.year ?? item.year,
      venue: work?.venue ?? null, notices: (work?.notices ?? []).filter((notice) => notice.severity !== "info"), admitted: /\b(?:retracted|retraction|withdrawn)\b/i.test(item.text)
    };
  };
  const judged = (index: number, work: RegistryWork, by: "doi" | "title") => report(index, standingFlag(work.notices) ?? "clear", work, by);

  const answers = new Map<string, RegistryWork | null>();
  /** The first reading that exists wins, but only once every shorter reading is ruled out. */
  const settle = (): CheckedCitation[] => [...open].flatMap(([index, item]) => {
    if (!item.dois.length) return [];
    for (const doi of item.dois) { const work = answers.get(doi); if (work) return [judged(index, work, "doi")]; if (work === undefined) return []; }
    return [];
  });
  for await (const found of lookUp([...new Set(citations.flatMap((item) => item.dois))], { signal })) {
    for (const [doi, work] of found) answers.set(doi, work);
    const items = settle();
    if (items.length) yield { type: "items", items };
    yield { type: "progress", done, total };
  }
  // The registry didn't answer for these. The list can still tell bad news, but its silence proves nothing.
  const unanswered = [...open].filter(([, item]) => item.dois.some((doi) => !answers.has(doi)));
  if (unanswered.length) {
    const listed = await listedByDoi(unanswered.flatMap(([, item]) => item.dois));
    yield { type: "items", items: unanswered.map(([index, item]) => { const work = item.dois.map((doi) => listed.get(doi)).find((entry) => entry && standingFlag(entry.notices)); return work ? judged(index, work, "doi") : report(index, "unavailable"); }) };
  }

  // Every known retraction is on one list, so a printed title is compared with all of them at once.
  const list = await listStatus();
  if (list) {
    const titled = [...open].filter(([, item]) => (item.title || item.text.length >= 30));
    const listed = await inRetractionList(titled);
    const items = titled.flatMap(([index, item]) => {
      const work = listed.get(index);
      if (work) return [judged(index, work, "title")];
      // Without a title there is nothing to compare, so these are searched for below.
      return isUntitled(item) ? [] : [report(index, item.dois.length ? "unknown" : "compared")];
    });
    if (items.length) yield { type: "items", items };
    yield { type: "progress", done, total };
  }

  // No DOI, or one that doesn't exist: the title may still tell.
  const byTitle = [...open].filter(([, item]) => item.title || item.text.length >= 30);
  const known = await knownMatches(byTitle.map(([, item]) => matchKey(item)));
  const matched = new Map<number, string>(); const settled: CheckedCitation[] = []; const search: Array<[number, Citation]> = [];
  const without = (index: number) => report(index, citations[index]!.dois.length ? "unknown" : "unmatched");
  for (const [index, item] of open) {
    if (!byTitle.some(([at]) => at === index)) { settled.push(without(index)); continue; }
    const doi = known.get(matchKey(item));
    if (doi) matched.set(index, doi); else if (doi === null) settled.push(without(index)); else search.push([index, item]);
  }
  if (settled.length) yield { type: "items", items: settled };
  if (matched.size) {
    for await (const found of lookUp([...new Set(matched.values())], { signal })) {
      const items = [...matched].flatMap(([index, doi]) => { const work = found.get(doi); return work && open.has(index) ? [judged(index, work, "title")] : []; });
      if (items.length) yield { type: "items", items };
    }
    const lost = [...matched.keys()].filter((index) => open.has(index)).map((index) => report(index, "unavailable"));
    if (lost.length) yield { type: "items", items: lost };
  }
  yield { type: "progress", done, total };

  let failures = 0;
  for (const [at, [index, item]] of search.entries()) {
    if (at >= searches) { yield { type: "items", items: search.slice(at).map(([later]) => report(later, "unsearched")) }; break; }
    try {
      const doi = await matchCitation(item, { signal });
      const work = doi && (await knownWorks([doi], FRESH_HOURS)).get(doi)?.work;
      yield { type: "items", items: [work ? judged(index, work, "title") : without(index)] };
      failures = 0;
    } catch (error) {
      signal?.throwIfAborted();
      // A registry that is down stays down for a while. Don't make people wait for each one.
      failures += 1;
      const busy = error instanceof AppError && error.code === "BUSY";
      yield { type: "items", items: (failures >= 3 || busy ? search.slice(at) : [search[at]!]).map(([later]) => report(later, "unavailable")) };
      if (failures >= 3 || busy) break;
    }
    yield { type: "progress", done, total };
  }
}
