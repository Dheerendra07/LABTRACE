import { env } from "../config/env";
import { applyRegistry } from "../db/paper-repository";
import { withTransaction } from "../db/pool";
import {
  claimSync, countRecords, dropRecordsExcept, finishSync, papersWithoutDoi, recordsByDoi, recordsByHead, retrySyncIn, saveRecords, type FoundRecord, type RetractionRecord
} from "../db/retraction-repository";
import { cleanText, sha256 } from "../lib/text";
import { isSamePaper, type Citation } from "../research/citations";
import { normaliseDoi, squash, titleKey } from "../research/references";
import { severityOf, type Notice, type RegistryWork } from "./registry";

/**
 * Crossref publishes the Retraction Watch list as one open file, renewed every
 * working day. Having it here answers for references that carry no DOI.
 */
const SOURCE = "https://gitlab.com/crossref/retraction-watch-data/-/raw/main/retraction_watch.csv";
const EVERY_HOURS = 72;
const TIME_LIMIT_MS = 10 * 60_000;
const MAX_BYTES = 400 * 1024 * 1024;
const BATCH = 400;
/** Enough letters to rule most titles out without reading them. */
export const HEAD = 16;

/** Splits CSV into rows as it arrives. Quoted fields may hold commas, line breaks and doubled quotes. */
export async function* csvRows(chunks: AsyncIterable<string>): AsyncGenerator<string[]> {
  let rest = ""; let row: string[] = []; let from = 0; let at = 0; let quoted = false; let doubled = false;
  const field = () => { let text = rest.slice(from, at); if (text.startsWith("\"")) { text = text.replace(/\r$/, "").slice(1, -1); if (doubled) text = text.replace(/""/g, "\""); } doubled = false; return text; };
  for await (const chunk of chunks) {
    rest += chunk;
    for (; at < rest.length; at += 1) {
      const code = rest.charCodeAt(at);
      if (code === 34) { if (!quoted && at > from && rest.charCodeAt(at - 1) === 34) doubled = true; quoted = !quoted; }
      else if (quoted) continue;
      else if (code === 44) { row.push(field()); from = at + 1; }
      else if (code === 10) { row.push(field().replace(/\r$/, "")); from = at + 1; yield row; row = []; }
    }
    rest = rest.slice(from); at -= from; from = 0;
    // One field never legitimately fills megabytes; the file must be damaged.
    if (rest.length > 4_000_000) throw new Error("The list is not readable as CSV.");
  }
  if (rest.length > from || row.length) { row.push(field()); yield row; }
}

const COLUMNS = ["Record ID", "Title", "Journal", "Author", "RetractionDate", "RetractionDOI", "OriginalPaperDate", "OriginalPaperDOI", "RetractionNature"] as const;

/** "8/21/2019 0:00" as an ISO date. */
function dateOf(value: string): string | null {
  const [, month, day, year] = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(value) ?? [];
  if (!year || Number(month) > 12 || Number(day) > 31 || Number(year) < 1000) return null;
  const iso = `${year}-${month!.padStart(2, "0")}-${day!.padStart(2, "0")}`;
  return Number.isNaN(Date.parse(iso)) || new Date(iso).toISOString().slice(0, 10) !== iso ? null : iso;
}
const doiOf = (value: string): string | null => /^10\./.test(value.trim()) ? normaliseDoi(value) : null;

function toRecord(row: Record<(typeof COLUMNS)[number], string>): RetractionRecord | null {
  const id = Number(row["Record ID"]); const title = cleanText(row.Title).replace(/\s+/g, " ").trim().slice(0, 600);
  if (!Number.isSafeInteger(id) || id <= 0 || !title || !row.RetractionNature) return null;
  const key = titleKey(title);
  const record = {
    id, title, doi: doiOf(row.OriginalPaperDOI), head: key.length >= HEAD ? key.slice(0, HEAD) : null,
    authors: cleanText(row.Author).split(";").map((name) => name.trim()).filter((name) => name && !/^unknown$/i.test(name)).slice(0, 6), year: Number(dateOf(row.OriginalPaperDate)?.slice(0, 4)) || null,
    venue: cleanText(row.Journal).trim().slice(0, 240) || null, nature: row.RetractionNature.trim().slice(0, 60), noticedOn: dateOf(row.RetractionDate), noticeDoi: doiOf(row.RetractionDOI)
  };
  return { ...record, digest: sha256(JSON.stringify(record)).slice(0, 16) };
}

async function* textOf(response: Response): AsyncGenerator<string> {
  const decoder = new TextDecoder(); let bytes = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    bytes += chunk.length;
    if (bytes > MAX_BYTES) throw new Error("The list is far larger than expected.");
    yield decoder.decode(chunk, { stream: true });
  }
  yield decoder.decode();
}

/** Fetches the list if it is due. Returns how many records it holds, or null if there was nothing to do. */
export async function syncRetractions(): Promise<number | null> {
  if (!env.LABTRACE_PAPER_CHECKS) return null;
  const claimed = await claimSync();
  if (!claimed) return null;
  try {
    const response = await fetch(SOURCE, { headers: { "User-Agent": "LABTRACE/1.3 (research memory)", ...(claimed.etag ? { "If-None-Match": claimed.etag } : {}) }, signal: AbortSignal.timeout(TIME_LIMIT_MS), redirect: "follow" });
    if (response.status === 304) { await finishSync(claimed.etag, EVERY_HOURS); return await countRecords(); }
    if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error(`The list answered ${response.status}.`); }

    let columns: number[] | null = null; let batch: RetractionRecord[] = []; const ids: number[] = [];
    for await (const row of csvRows(textOf(response))) {
      if (!columns) {
        columns = COLUMNS.map((name) => row.findIndex((title) => title.replace(/^\ufeff/, "") === name));
        if (columns.includes(-1)) throw new Error("The list has different columns now.");
        continue;
      }
      const record = toRecord(Object.fromEntries(COLUMNS.map((name, index) => [name, row[columns![index]!] ?? ""])) as Record<(typeof COLUMNS)[number], string>);
      if (!record) continue;
      ids.push(record.id); batch.push(record);
      if (batch.length >= BATCH) { await saveRecords(batch); batch = []; }
    }
    await saveRecords(batch);
    // A file that was cut short must not erase what is known.
    if (ids.length < Math.max(1, await countRecords() * 0.9)) throw new Error("The list looks incomplete.");
    await dropRecordsExcept(ids);
    await finishSync(response.headers.get("etag"), EVERY_HOURS);
    return ids.length;
  } catch (error) { await retrySyncIn(3).catch(() => undefined); throw error; }
}

const noticeOf = (record: FoundRecord): Notice => ({
  key: `${record.nature.toLowerCase().replace(/[^a-z]+/g, "_")}:${record.noticeDoi ?? record.id}`, severity: severityOf(record.nature), label: record.nature, doi: record.noticeDoi, publishedOn: record.noticedOn
});

/** Everything the list says about one paper, in the form the registries use. */
function toWork(records: FoundRecord[]): RegistryWork {
  const [first] = records as [FoundRecord];
  return { doi: records.find((record) => record.doi)?.doi ?? "", title: first.title, authors: first.authors, year: first.year, venue: first.venue, abstract: null, version: null, notices: records.map(noticeOf) };
}

/** Where a title could begin: the first letters from every word onwards. */
export function headsIn(text: string): string[] {
  const words = text.normalize("NFKC").split(/[^\p{L}\p{M}\p{N}]+/u).map(titleKey).filter(Boolean);
  const joined = words.join(""); const heads: string[] = [];
  for (let at = 0, index = 0; index < words.length && at + HEAD <= joined.length; at += words[index]!.length, index += 1) heads.push(joined.slice(at, at + HEAD));
  return heads;
}

/** Compares printed references with the list, by title. */
export async function inRetractionList(items: Array<[number, Citation]>): Promise<Map<number, RegistryWork>> {
  const found = new Map<number, RegistryWork>();
  for (let from = 0; from < items.length; from += 60) {
    const part = items.slice(from, from + 60).map(([index, item]) => ({ index, item, heads: new Set(item.title ? headsIn(item.title).slice(0, 1) : headsIn(item.text)) }));
    const byHead = new Map<string, FoundRecord[]>();
    for (const record of await recordsByHead([...new Set(part.flatMap(({ heads }) => [...heads]))])) byHead.set(record.head!, [...(byHead.get(record.head!) ?? []), record]);
    for (const { index, item, heads } of part) {
      const same = [...heads].flatMap((head) => byHead.get(head) ?? []).filter((record) => isSamePaper(item, record));
      if (!same.length) continue;
      // The longest title wins: a short one can be part of another. Every notice about that paper counts.
      const best = same.reduce((a, b) => b.title.length > a.title.length ? b : a);
      found.set(index, toWork(same.filter((record) => record === best || (best.doi ? record.doi === best.doi : squash(record.title) === squash(best.title)))));
    }
  }
  return found;
}

/** What the list says about papers whose DOI couldn't be asked about just now. */
export async function listedByDoi(dois: string[]): Promise<Map<string, RegistryWork>> {
  const groups = new Map<string, FoundRecord[]>();
  for (const record of await recordsByDoi(dois)) groups.set(record.doi!, [...(groups.get(record.doi!) ?? []), record]);
  return new Map([...groups].map(([doi, records]) => [doi, toWork(records)]));
}

/** Papers in libraries without a DOI are compared after every fetch and every import, so they are watched as well. */
export async function comparePapersWithoutDoi(workspaceId?: string): Promise<void> {
  for (let after: string | null = null; ;) {
    const papers = await papersWithoutDoi(after, 500, workspaceId);
    if (!papers.length) return;
    const found = await inRetractionList(papers.map((paper, index) => [index, { label: null, text: paper.title, title: paper.title, authors: paper.authors.join(", ") || null, year: paper.year, dois: [] }]));
    for (const [index, work] of found) { const paper = papers[index]!; await withTransaction((client) => applyRegistry(client, paper.workspaceId, paper.id, work)); }
    after = papers.at(-1)!.id;
  }
}
