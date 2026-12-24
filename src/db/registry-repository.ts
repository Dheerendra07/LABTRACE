import { standingFlag, type RegistryWork } from "../services/registry";
import { database } from "./pool";

/** What the registries said, kept for everyone, so a paper cited by a thousand people is looked up once. */
export interface KnownWork { work: RegistryWork | null; checkedAt: Date }

export async function knownWorks(dois: string[], maxAgeHours: number): Promise<Map<string, KnownWork>> {
  if (!dois.length) return new Map();
  const found = await database().query<{ doi: string; work: Omit<RegistryWork, "abstract"> | null; checked_at: Date }>(
    "SELECT doi, work, checked_at FROM registry_works WHERE doi = ANY($1::text[]) AND checked_at > now() - make_interval(hours => $2::int)", [dois, maxAgeHours]);
  return new Map(found.rows.map((row) => [row.doi, { work: row.work && { ...row.work, abstract: null }, checkedAt: row.checked_at }]));
}

export async function keepWorks(works: Map<string, RegistryWork | null>): Promise<void> {
  const rows = [...works].filter(([doi]) => doi.length <= 300).sort(([a], [b]) => a < b ? -1 : 1).map(([doi, work]) => {
    // Abstracts are the publishers' text and aren't needed to answer "is it retracted?".
    const { abstract: _abstract, ...kept } = work ?? { abstract: null };
    return { doi, work: work ? { ...kept, authors: work.authors.slice(0, 12) } : null, flag: work ? standingFlag(work.notices) : null };
  });
  if (!rows.length) return;
  await database().query(
    `INSERT INTO registry_works (doi, work, flag) SELECT doi, CASE WHEN jsonb_typeof(work) = 'null' THEN NULL ELSE work END, flag FROM jsonb_to_recordset($1::jsonb) AS x(doi text, work jsonb, flag text)
     ON CONFLICT (doi) DO UPDATE SET work = excluded.work, flag = excluded.flag, checked_at = now()`, [JSON.stringify(rows)]);
}

/** `undefined` means it was never looked for; `null` means it was, without success. */
export async function knownMatches(keys: string[]): Promise<Map<string, string | null>> {
  if (!keys.length) return new Map();
  const found = await database().query<{ key: string; doi: string | null }>(
    "SELECT key, doi FROM registry_matches WHERE key = ANY($1::text[]) AND checked_at > now() - CASE WHEN doi IS NULL THEN interval '14 days' ELSE interval '180 days' END", [keys]);
  return new Map(found.rows.map((row) => [row.key, row.doi]));
}

export async function keepMatch(key: string, doi: string | null): Promise<void> {
  await database().query("INSERT INTO registry_matches (key, doi) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET doi = excluded.doi, checked_at = now()", [key, doi]);
}
