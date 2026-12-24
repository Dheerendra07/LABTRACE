import { AppError, notFound } from "../lib/http";
import { fullCitation, titleAppearsIn, type Reference } from "../research/references";
import { prepareText, type PreparedSource } from "../services/pdf-ingestion";
import { standingFlag, type Notice, type RegistryWork, type Severity } from "../services/registry";
import { insertSource, lockLibrary, type SavedSource } from "./library-repository";
import { database, recordActivity, withTransaction, type Db, type Scope } from "./pool";

export type Flag = Exclude<Severity, "info">;

/** A paper known only by its citation and abstract. The PDF can follow as a new version. */
function prepareReference(reference: Reference): PreparedSource {
  const citation = prepareText(reference.title, fullCitation(reference));
  if (!reference.abstract) return citation;
  const abstract = prepareText(reference.title, reference.abstract);
  const whole = prepareText(reference.title, `${fullCitation(reference)}\n\n${reference.abstract}`);
  // Kept as separate passages so evidence can point at the abstract alone.
  return { ...whole, passages: [...abstract.passages, ...citation.passages] };
}

export async function addReference(scope: Scope, reference: Reference): Promise<SavedSource> {
  return withTransaction(async (client) => {
    await lockLibrary(client, scope);
    return insertSource(client, scope, prepareReference(reference), { fileName: "reference.txt", documentType: "paper", paper: reference, isReference: true });
  });
}

/** Adds many references at once. What is already in the library is left alone. */
export async function importReferences(scope: Scope, references: Reference[]): Promise<{ added: number; skipped: number }> {
  return withTransaction(async (client) => {
    await lockLibrary(client, scope);
    const known = await client.query<{ doi: string | null; title: string }>("SELECT lower(doi) AS doi, lower(title) AS title FROM documents WHERE workspace_id = $1", [scope.workspaceId]);
    const dois = new Set(known.rows.map((row) => row.doi).filter(Boolean));
    const titles = new Set(known.rows.map((row) => row.title));
    let added = 0; let skipped = 0;
    for (const reference of references) {
      if ((reference.doi && dois.has(reference.doi)) || titles.has(reference.title.toLowerCase())) { skipped += 1; continue; }
      await insertSource(client, scope, prepareReference(reference), { fileName: "reference.txt", documentType: "paper", paper: reference, isReference: true, silent: true });
      if (reference.doi) dois.add(reference.doi);
      titles.add(reference.title.toLowerCase());
      added += 1;
    }
    if (added) await recordActivity(client, scope, "source.imported", "workspace", scope.workspaceId, { added, skipped });
    return { added, skipped };
  });
}

/** Records what the registry says about one paper, and flags it if that got worse. */
export async function applyRegistry(db: Db, workspaceId: string, documentId: string, work: Pick<RegistryWork, "notices" | "version">): Promise<Flag | null> {
  const current = await db.query<{ title: string; flag: Flag | null; registry_version: number | null }>(
    "SELECT title, flag, registry_version FROM documents WHERE id = $1 AND workspace_id = $2 FOR UPDATE", [documentId, workspaceId]);
  const paper = current.rows[0];
  if (!paper) return null;
  const notices: Notice[] = [...work.notices];
  if (work.version && paper.registry_version && work.version > paper.registry_version) {
    notices.push({ key: `version:${work.version}`, severity: "corrected", label: `Version ${work.version} posted`, doi: null, publishedOn: null });
  }
  for (const item of notices) {
    await db.query(
      `INSERT INTO source_notices (workspace_id, document_id, notice_key, severity, label, notice_doi, published_on) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (document_id, notice_key) DO NOTHING`, [workspaceId, documentId, item.key, item.severity, item.label, item.doi, item.publishedOn]);
  }
  const all = await db.query<{ severity: Severity; label: string; publishedOn: string | null }>(
    `SELECT severity, label, published_on::text AS "publishedOn" FROM source_notices WHERE document_id = $1`, [documentId]);
  const flag = standingFlag(all.rows);
  await db.query(
    `UPDATE documents SET registry_checked_at = now(), registry_version = coalesce(registry_version, $3::int), flag = $2::text,
       flagged_at = CASE WHEN flag IS DISTINCT FROM $2::text THEN CASE WHEN $2::text IS NULL THEN NULL ELSE now() END ELSE flagged_at END,
       flag_acknowledged_at = CASE WHEN flag IS DISTINCT FROM $2::text THEN NULL ELSE flag_acknowledged_at END
     WHERE id = $1`, [documentId, flag, work.version]);
  if (flag !== paper.flag && (flag === "retracted" || flag === "concern")) {
    await recordActivity(db, { workspaceId, userId: null }, "source.flagged", "document", documentId, { title: paper.title, flag });
  }
  return flag;
}

/**
 * Attaches a DOI to a source someone uploaded, along with what the registry
 * knows. A mistyped DOI would mark the wrong paper as retracted, so one whose
 * title appears nowhere in the source has to be confirmed.
 */
export async function identifySource(scope: Scope, documentId: string, work: RegistryWork, confirmed = false): Promise<Flag | null> {
  return withTransaction(async (client) => {
    await lockLibrary(client, scope);
    const taken = await client.query<{ title: string }>("SELECT title FROM documents WHERE workspace_id = $1 AND lower(doi) = $2 AND id <> $3", [scope.workspaceId, work.doi, documentId]);
    if (taken.rows[0]) throw new AppError(409, "DUPLICATE_SOURCE", `“${taken.rows[0].title}” already has that DOI.`);
    if (!confirmed) {
      const source = await client.query<{ title: string; opening: string | null }>(
        `SELECT d.title, (SELECT string_agg(first.content, ' ') FROM (
           SELECT c.content FROM document_chunks c JOIN document_versions v ON v.id = c.document_version_id
           WHERE v.document_id = d.id ORDER BY v.version_number DESC, c.ordinal LIMIT 4) first) AS opening
         FROM documents d WHERE d.id = $1 AND d.workspace_id = $2`, [documentId, scope.workspaceId]);
      const { title, opening } = source.rows[0] ?? {};
      if (title !== undefined && !titleAppearsIn(work.title, `${title} ${opening ?? ""}`) && !titleAppearsIn(title, work.title)) {
        throw new AppError(409, "DOI_MISMATCH", `That DOI belongs to “${work.title}”, which doesn’t look like this source.`);
      }
    }
    const updated = await client.query(
      `UPDATE documents SET doi = $3, authors = $4, published_year = $5, venue = $6, registry_version = NULL, flag = NULL, flagged_at = NULL, updated_at = now() WHERE id = $1 AND workspace_id = $2`,
      [documentId, scope.workspaceId, work.doi, work.authors, work.year, work.venue]);
    if (!updated.rowCount) throw notFound("That source");
    await client.query("DELETE FROM source_notices WHERE document_id = $1", [documentId]);
    await recordActivity(client, scope, "source.identified", "document", documentId, { title: work.title, doi: work.doi });
    return applyRegistry(client, scope.workspaceId, documentId, work);
  });
}

export async function acknowledgeFlag(scope: Scope, documentId: string): Promise<void> {
  await withTransaction(async (client) => {
    const result = await client.query<{ title: string }>("UPDATE documents SET flag_acknowledged_at = now() WHERE id = $1 AND workspace_id = $2 AND flag IS NOT NULL RETURNING title", [documentId, scope.workspaceId]);
    if (!result.rows[0]) throw notFound("That notice");
    await recordActivity(client, scope, "source.flag_acknowledged", "document", documentId, { title: result.rows[0].title });
  });
}

export interface DuePaper { id: string; workspaceId: string; doi: string }

/**
 * Takes papers whose last check is a week old. Marking them checked first means
 * two servers never look the same paper up; a failure puts them back.
 */
export async function claimDuePapers(limit: number, workspaceId?: string): Promise<DuePaper[]> {
  const result = await database().query<DuePaper>(
    `UPDATE documents SET registry_checked_at = now() WHERE id IN (
       SELECT id FROM documents WHERE doi IS NOT NULL AND (registry_checked_at IS NULL OR registry_checked_at < now() - interval '7 days') AND ($2::uuid IS NULL OR workspace_id = $2)
       ORDER BY registry_checked_at NULLS FIRST LIMIT $1 FOR UPDATE SKIP LOCKED
     ) RETURNING id, workspace_id AS "workspaceId", lower(doi) AS doi`, [limit, workspaceId ?? null]);
  return result.rows;
}

/** Tries again tomorrow rather than next week. */
export async function releasePapers(ids: string[]): Promise<void> {
  await database().query("UPDATE documents SET registry_checked_at = now() - interval '6 days' WHERE id = ANY($1::uuid[])", [ids]);
}

export async function watchSummary(workspaceId: string): Promise<{ papers: number; checkedAt: Date | null; flagged: unknown[] }> {
  const db = database();
  const [totals, flagged] = await Promise.all([
    db.query<{ papers: number; checkedAt: Date | null }>(`SELECT count(*)::int AS papers, max(registry_checked_at) AS "checkedAt" FROM documents WHERE workspace_id = $1 AND doi IS NOT NULL`, [workspaceId]),
    db.query("SELECT id, title, flag FROM documents WHERE workspace_id = $1 AND flag IN ('retracted', 'concern') AND flag_acknowledged_at IS NULL ORDER BY flagged_at DESC LIMIT 20", [workspaceId])
  ]);
  return { ...totals.rows[0]!, flagged: flagged.rows };
}

/** Which of these papers are in the library, and which findings rest on them. */
export async function restingOn(workspaceId: string, dois: string[]): Promise<Array<{ doi: string; sourceId: string; findings: Array<{ id: string; statement: string }> }>> {
  const result = await database().query<{ doi: string; sourceId: string; findings: Array<{ id: string; statement: string }> }>(
    `SELECT lower(d.doi) AS doi, d.id AS "sourceId", coalesce((
       SELECT jsonb_agg(jsonb_build_object('id', f.id, 'statement', f.statement) ORDER BY f.statement, f.id) FROM findings f WHERE f.workspace_id = $1 AND f.id IN (
         SELECT fe.finding_id FROM finding_evidence fe JOIN document_chunks c ON c.id = fe.chunk_id JOIN document_versions v ON v.id = c.document_version_id WHERE v.document_id = d.id)), '[]'::jsonb) AS findings
     FROM documents d WHERE d.workspace_id = $1 AND lower(d.doi) = ANY($2::text[]) ORDER BY d.title, d.id`, [workspaceId, dois]);
  return result.rows;
}

/** The papers behind one finding, or the whole library, ready to cite. */
export async function listReferences(workspaceId: string, findingId?: string): Promise<Array<Reference & { note?: string }>> {
  const result = await database().query<Reference & { flag: Flag | null }>(
    `SELECT d.title, d.authors, d.published_year AS year, d.venue, d.doi, NULL AS abstract, d.flag FROM documents d
     WHERE d.workspace_id = $1 AND d.document_type = 'paper' AND ($2::uuid IS NULL OR d.id IN (
       SELECT v.document_id FROM finding_evidence fe JOIN document_chunks c ON c.id = fe.chunk_id JOIN document_versions v ON v.id = c.document_version_id WHERE fe.finding_id = $2))
     ORDER BY d.authors[1] NULLS LAST, d.published_year, d.title`, [workspaceId, findingId ?? null]);
  return result.rows.map(({ flag, ...item }) => ({ ...item, ...(flag === "retracted" ? { note: "RETRACTED" } : flag === "concern" ? { note: "Expression of concern" } : {}) }));
}
