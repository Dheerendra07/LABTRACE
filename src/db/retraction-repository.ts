import { database } from "./pool";

/** One line of the Retraction Watch list. */
export interface RetractionRecord {
  id: number; doi: string | null; title: string; head: string | null; authors: string[]; year: number | null; venue: string | null;
  nature: string; noticedOn: string | null; noticeDoi: string | null; digest: string;
}

const LIST = "retraction-watch";
/** Older than this, the list is no longer good enough to say "it isn't in there". */
const STALE_DAYS = 14;

/** Taken for an hour, so that a server that stops halfway only delays the next try. */
export async function claimSync(): Promise<{ etag: string | null } | null> {
  const db = database();
  await db.query("INSERT INTO data_syncs (name) VALUES ($1) ON CONFLICT DO NOTHING", [LIST]);
  const claimed = await db.query<{ etag: string | null }>("UPDATE data_syncs SET next_at = now() + interval '1 hour' WHERE name = $1 AND next_at <= now() RETURNING etag", [LIST]);
  return claimed.rows[0] ?? null;
}
export async function finishSync(etag: string | null, nextInHours: number): Promise<void> {
  await database().query("UPDATE data_syncs SET synced_at = now(), etag = $2, next_at = now() + make_interval(hours => $3::int) WHERE name = $1", [LIST, etag, nextInHours]);
}
export async function retrySyncIn(hours: number): Promise<void> {
  await database().query("UPDATE data_syncs SET next_at = now() + make_interval(hours => $2::int) WHERE name = $1", [LIST, hours]);
}

export async function saveRecords(records: RetractionRecord[]): Promise<void> {
  if (!records.length) return;
  await database().query(
    `INSERT INTO retraction_records (id, doi, title, head, authors, published_year, venue, nature, noticed_on, notice_doi, digest)
     SELECT id, doi, title, head, ARRAY(SELECT jsonb_array_elements_text(authors)), year, venue, nature, "noticedOn", "noticeDoi", digest
     FROM jsonb_to_recordset($1::jsonb) AS x(id bigint, doi text, title text, head text, authors jsonb, year int, venue text, nature text, "noticedOn" date, "noticeDoi" text, digest text)
     ON CONFLICT (id) DO UPDATE SET doi = excluded.doi, title = excluded.title, head = excluded.head, authors = excluded.authors, published_year = excluded.published_year, venue = excluded.venue,
       nature = excluded.nature, noticed_on = excluded.noticed_on, notice_doi = excluded.notice_doi, digest = excluded.digest
     WHERE retraction_records.digest <> excluded.digest`, [JSON.stringify(records)]);
}

/** Drops what the list no longer contains. */
export async function dropRecordsExcept(ids: number[]): Promise<void> {
  await database().query("DELETE FROM retraction_records r WHERE NOT EXISTS (SELECT 1 FROM unnest($1::bigint[]) AS kept(id) WHERE kept.id = r.id)", [ids]);
}

export async function countRecords(): Promise<number> {
  return (await database().query<{ count: number }>("SELECT count(*)::int AS count FROM retraction_records")).rows[0]!.count;
}

/** How much the list can be trusted right now, or null if it is missing or old. */
export async function listStatus(): Promise<{ records: number; syncedAt: Date } | null> {
  const found = await database().query<{ syncedAt: Date }>(`SELECT synced_at AS "syncedAt" FROM data_syncs WHERE name = $1 AND synced_at > now() - make_interval(days => $2::int)`, [LIST, STALE_DAYS]);
  if (!found.rows[0]) return null;
  return { records: await countRecords(), syncedAt: found.rows[0].syncedAt };
}

export type FoundRecord = Omit<RetractionRecord, "digest" | "head"> & { head: string | null };
const FIELDS = `id::int AS id, doi, title, head, authors, published_year AS year, venue, nature, noticed_on::text AS "noticedOn", notice_doi AS "noticeDoi"`;

export async function recordsByHead(heads: string[]): Promise<FoundRecord[]> {
  return heads.length ? (await database().query<FoundRecord>(`SELECT ${FIELDS} FROM retraction_records WHERE head = ANY($1::text[]) ORDER BY id`, [heads])).rows : [];
}
export async function recordsByDoi(dois: string[]): Promise<FoundRecord[]> {
  return dois.length ? (await database().query<FoundRecord>(`SELECT ${FIELDS} FROM retraction_records WHERE doi = ANY($1::text[]) ORDER BY id`, [dois])).rows : [];
}

/** Papers in libraries that have no DOI and can only be compared by title. */
export async function papersWithoutDoi(after: string | null, limit: number, workspaceId?: string): Promise<Array<{ id: string; workspaceId: string; title: string; authors: string[]; year: number | null }>> {
  const result = await database().query<{ id: string; workspaceId: string; title: string; authors: string[]; year: number | null }>(
    `SELECT id, workspace_id AS "workspaceId", title, authors, published_year AS year FROM documents WHERE doi IS NULL AND document_type = 'paper' AND ($1::uuid IS NULL OR id > $1) AND ($3::uuid IS NULL OR workspace_id = $3) ORDER BY id LIMIT $2`, [after, limit, workspaceId ?? null]);
  return result.rows;
}
