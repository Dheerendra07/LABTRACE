import { notFound } from "../lib/http";
import { squash } from "../research/references";
import { standingFlag, type Notice, type RegistryWork } from "../services/registry";
import { database, withTransaction } from "./pool";

/** A person's own papers. Nobody else can see them, not even in a shared workspace. */
export interface NewPublication { doi: string | null; title: string; authors?: string[]; year: number | null; venue: string | null }
export type PublicationState = "retracted" | "concern" | "corrected" | "clear" | "unknown" | "unmatched" | "pending";
export interface Publication {
  id: string; doi: string | null; title: string; authors: string[]; year: number | null; venue: string | null; origin: "orcid" | "added";
  state: PublicationState; notices: Notice[]; reason: string | null; isNew: boolean; checkedAt: Date | null;
}
const MAX_PUBLICATIONS = 3_000;

export async function listPublications(userId: string): Promise<{ orcid: string | null; syncedAt: Date | null; publications: Publication[] }> {
  const db = database();
  const [person, rows] = await Promise.all([
    db.query<{ orcid: string | null; syncedAt: Date | null }>(`SELECT orcid, orcid_synced_at AS "syncedAt" FROM users WHERE id = $1`, [userId]),
    db.query<Omit<Publication, "state" | "notices" | "isNew"> & { seen_flag: string | null; work: RegistryWork | null }>(
      `SELECT p.id, p.doi, p.title, p.authors, p.published_year AS year, p.venue, p.origin, p.reason, p.seen_flag, w.work, w.checked_at AS "checkedAt"
       FROM publications p LEFT JOIN registry_works w ON w.doi = p.doi WHERE p.user_id = $1 ORDER BY p.published_year DESC NULLS LAST, p.title`, [userId])
  ]);
  return {
    orcid: person.rows[0]?.orcid ?? null, syncedAt: person.rows[0]?.syncedAt ?? null,
    publications: rows.rows.map(({ work, seen_flag: seen, ...item }) => {
      const flag = work ? standingFlag(work.notices) : null;
      return {
        // A pasted DOI has no title of its own until the registry gives one.
        ...item, title: item.title === item.doi && work?.title ? work.title : item.title, authors: item.authors.length ? item.authors : work?.authors ?? [], venue: item.venue ?? work?.venue ?? null, year: item.year ?? work?.year ?? null,
        state: !item.doi ? "unmatched" : !item.checkedAt ? "pending" : !work ? "unknown" : flag ?? "clear",
        notices: (work?.notices ?? []).filter((notice) => notice.severity !== "info"), isNew: (flag === "retracted" || flag === "concern") && seen !== flag
      };
    })
  };
}

/** Adds what isn't there yet. A paper first known by its title gains its DOI later. */
export async function addPublications(userId: string, items: NewPublication[], origin: Publication["origin"], orcid?: string): Promise<{ added: number }> {
  return withTransaction(async (client) => {
    await client.query("SELECT 1 FROM users WHERE id = $1 FOR UPDATE", [userId]);
    if (orcid) await client.query("UPDATE users SET orcid = $2, orcid_synced_at = now() WHERE id = $1", [userId, orcid]);
    const known = await client.query<{ id: string; doi: string | null; title_key: string }>("SELECT id, doi, title_key FROM publications WHERE user_id = $1", [userId]);
    const dois = new Set(known.rows.flatMap((row) => row.doi ?? []));
    const byTitle = new Map(known.rows.map((row) => [row.title_key, row]));
    let added = 0; let room = MAX_PUBLICATIONS - known.rows.length;
    for (const item of items) {
      const key = squash(item.title) || item.doi!;
      if (item.doi && dois.has(item.doi)) continue;
      const same = byTitle.get(key);
      if (same && !item.doi) continue;
      if (same && item.doi && !same.doi) { await client.query("UPDATE publications SET doi = $2 WHERE id = $1", [same.id, item.doi]); same.doi = item.doi; dois.add(item.doi); continue; }
      if (room <= 0) break;
      await client.query("INSERT INTO publications (user_id, doi, title, title_key, authors, published_year, venue, origin) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [userId, item.doi, item.title || item.doi, key, (item.authors ?? []).slice(0, 12), item.year, item.venue, origin]);
      if (item.doi) dois.add(item.doi);
      byTitle.set(key, { id: "", doi: item.doi, title_key: key });
      added += 1; room -= 1;
    }
    return { added };
  });
}

/** A title turned out to be a registered paper. If that paper is listed already, the title was a duplicate. */
export async function identifyPublication(id: string, doi: string): Promise<void> {
  await withTransaction(async (client) => {
    const row = await client.query<{ user_id: string }>("SELECT user_id FROM publications WHERE id = $1 AND doi IS NULL FOR UPDATE", [id]);
    if (!row.rows[0]) return;
    const twin = await client.query("SELECT 1 FROM publications WHERE user_id = $1 AND doi = $2", [row.rows[0].user_id, doi]);
    await client.query(twin.rowCount ? "DELETE FROM publications WHERE id = $1" : "UPDATE publications SET doi = $2 WHERE id = $1", twin.rowCount ? [id] : [id, doi]);
  });
}

export async function updatePublication(userId: string, id: string, input: { reason: string | null }): Promise<void> {
  const result = await database().query("UPDATE publications SET reason = $3 WHERE id = $1 AND user_id = $2", [id, userId, input.reason]);
  if (!result.rowCount) throw notFound("That paper");
}

export async function removePublication(userId: string, id: string): Promise<void> {
  const result = await database().query("DELETE FROM publications WHERE id = $1 AND user_id = $2", [id, userId]);
  if (!result.rowCount) throw notFound("That paper");
}

/** Forgets the iD and every paper on the list. */
export async function forgetPublications(userId: string): Promise<void> {
  await withTransaction(async (client) => {
    await client.query("DELETE FROM publications WHERE user_id = $1", [userId]);
    await client.query("UPDATE users SET orcid = NULL, orcid_synced_at = NULL WHERE id = $1", [userId]);
  });
}

export async function markNoticesSeen(userId: string): Promise<void> {
  await database().query("UPDATE publications p SET seen_flag = w.flag FROM registry_works w WHERE w.doi = p.doi AND p.user_id = $1 AND p.seen_flag IS DISTINCT FROM w.flag", [userId]);
}

/** Own papers with a retraction or concern their author hasn't opened yet. */
export async function unseenNotices(userId: string | null): Promise<Array<{ id: string; title: string; flag: string }>> {
  if (!userId) return [];
  const result = await database().query<{ id: string; title: string; flag: string }>(
    `SELECT p.id, CASE WHEN p.title = p.doi THEN coalesce(w.work->>'title', p.title) ELSE p.title END AS title, w.flag FROM publications p JOIN registry_works w ON w.doi = p.doi
     WHERE p.user_id = $1 AND w.flag IN ('retracted', 'concern') AND p.seen_flag IS DISTINCT FROM w.flag ORDER BY p.title LIMIT 5`, [userId]);
  return result.rows;
}

// Watching --------------------------------------------------------------------------

/** DOIs not looked at for a week, for one person or for everyone. */
export async function dueDois(limit: number, userId?: string): Promise<string[]> {
  const result = await database().query<{ doi: string }>(
    `SELECT p.doi FROM publications p LEFT JOIN registry_works w ON w.doi = p.doi
     WHERE p.doi IS NOT NULL AND ($2::uuid IS NULL OR p.user_id = $2) AND (w.checked_at IS NULL OR w.checked_at < now() - interval '7 days')
     GROUP BY p.doi, w.checked_at ORDER BY w.checked_at NULLS FIRST LIMIT $1`, [limit, userId ?? null]);
  return result.rows.map((row) => row.doi);
}

export async function papersWithoutDoi(userId: string, limit: number): Promise<Array<{ id: string; title: string; year: number | null; person: string }>> {
  const result = await database().query<{ id: string; title: string; year: number | null; person: string }>(
    "SELECT p.id, p.title, p.published_year AS year, u.display_name AS person FROM publications p JOIN users u ON u.id = p.user_id WHERE p.user_id = $1 AND p.doi IS NULL AND length(p.title_key) >= 16 ORDER BY p.published_year DESC NULLS LAST, p.title LIMIT $2", [userId, limit]);
  return result.rows;
}

/** Records to read again at ORCID. Claiming them first keeps two servers from doing the same one. */
export async function claimDueRecords(limit: number): Promise<Array<{ id: string; orcid: string }>> {
  const result = await database().query<{ id: string; orcid: string }>(
    `UPDATE users SET orcid_synced_at = now() WHERE id IN (SELECT id FROM users WHERE orcid IS NOT NULL AND orcid_synced_at < now() - interval '7 days' ORDER BY orcid_synced_at LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING id, orcid`, [limit]);
  return result.rows;
}
