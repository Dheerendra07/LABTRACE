import { env } from "../config/env";
import { addPublications, claimDueRecords, dueDois, identifyPublication, papersWithoutDoi } from "../db/publication-repository";
import { knownMatches } from "../db/registry-repository";
import { matchKey, type Citation } from "../research/citations";
import { readOrcid } from "./orcid";
import { lookUp, matchCitation } from "./reference-check";
import { inRetractionList } from "./retraction-list";

const BATCH = 800;
const RECORDS = 20;
/** Titles without a DOI that are searched for in one go. The rest follow next time. */
const TITLES = 40;

const checking = new Set<string>();

/** Whether this person's papers are being looked up right now, on this server. */
export const isChecking = (userId: string): boolean => checking.has(userId);

/** Checks one person's papers in the background. Asking twice at once does it once. */
export function checkPublicationsSoon(userId: string): void {
  if (!env.LABTRACE_PAPER_CHECKS || checking.has(userId)) return;
  checking.add(userId);
  void (async () => {
    for await (const _found of lookUp(await dueDois(BATCH, userId), { freshHours: 24 * 7 })) { /* kept as they arrive */ }
    const papers = await papersWithoutDoi(userId, 500);
    const items = papers.map((paper): [string, Citation] => [paper.id, { label: null, text: paper.title, title: paper.title, authors: null, coauthor: paper.person, year: paper.year, dois: [] }]);
    // Known retractions first: they need no search.
    for (const [index, work] of await inRetractionList(items.map(([, item], index) => [index, item]))) if (work.doi) await identifyPublication(items[index]![0], work.doi);
    const known = await knownMatches(items.map(([, item]) => matchKey(item)));
    let searched = 0;
    for (const [id, item] of items) {
      let doi = known.get(matchKey(item));
      if (doi === undefined) { if (searched >= TITLES) continue; searched += 1; doi = await matchCitation(item); }
      if (doi) await identifyPublication(id, doi);
    }
    for await (const _found of lookUp(await dueDois(BATCH, userId), { freshHours: 24 * 7 })) { /* papers just identified */ }
  })().catch((error: unknown) => {
    console.error(JSON.stringify({ level: "warn", event: "publications.check_failed", errorName: error instanceof Error ? error.name : "UnknownError" }));
  }).finally(() => checking.delete(userId));
}

/** Everyone's papers, once a week: new works from ORCID first, then notices. */
export async function refreshPublications(): Promise<void> {
  if (!env.LABTRACE_PAPER_CHECKS) return;
  for (const { id, orcid } of await claimDueRecords(RECORDS)) {
    const record = await readOrcid(orcid).catch(() => null);
    if (record) await addPublications(id, record.works, "orcid");
  }
  for await (const _found of lookUp(await dueDois(BATCH), { lane: "background", freshHours: 24 * 7 })) { /* kept as they arrive */ }
}
