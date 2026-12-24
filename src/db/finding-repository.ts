import { isDeepStrictEqual } from "node:util";
import { AppError, notFound } from "../lib/http";
import { comparePassage, type DriftState } from "../research/drift";
import { asWritten, createSimilarity } from "../research/similarity";
import type { Flag } from "./paper-repository";
import { checkRevision, claimedBefore, database, recordActivity, withTransaction, type Db, type Scope } from "./pool";

export type FindingStatus = "supported" | "contradicted" | "inconclusive" | "unknown";
export type EvidenceRole = "supports" | "contradicts" | "context";
export interface EvidenceLink { sourceId: string; role: EvidenceRole; note?: string }

interface EvidenceView {
  sourceId: string; kind: "passage" | "experiment"; role: EvidenceRole; note: string | null; title: string; quote: string;
  documentId?: string; version?: number; latestVersion?: number; page?: number | null; outcome?: string;
  /** "changed" is the experiment equivalent of a reworded passage. */
  drift: DriftState | "changed"; missing?: string[]; needsReview: boolean;
  /** What an edited experiment said when it was linked. */
  changes?: Array<{ field: string; from: unknown; to: unknown }>;
  flag?: Flag | null; doi?: string | null; authors?: string[]; year?: number | null; venue?: string | null; isReference?: boolean;
}

export interface FindingView {
  id: string; statement: string; status: FindingStatus; sourceKind: string; createdAt: Date; updatedAt: Date; reviewedAt: Date | null; createdBy: string | null; revision: number;
  evidence: EvidenceView[];
  balance: { supports: number; contradicts: number; context: number };
  suggestedStatus: FindingStatus;
  /** A cited source or experiment was deleted after the last review. */
  evidenceLost: boolean;
  needsReview: boolean;
}

/** Links evidence by id; each id may be a passage or an experiment in this workspace. */
async function attachEvidence(db: Db, scope: Scope, findingId: string, links: EvidenceLink[]): Promise<void> {
  for (const link of links) {
    const args = [scope.workspaceId, findingId, link.sourceId, link.role, link.note ?? null];
    const passage = await db.query(
      `INSERT INTO finding_evidence (workspace_id, finding_id, chunk_id, evidence_role, note)
       SELECT $1, $2, c.id, $4, $5 FROM document_chunks c WHERE c.id = $3 AND c.workspace_id = $1
       ON CONFLICT DO NOTHING RETURNING 1`, args);
    if (passage.rowCount) continue;
    const experiment = await db.query(
      `INSERT INTO finding_experiments (workspace_id, finding_id, experiment_id, evidence_role, note)
       SELECT $1, $2, e.id, $4, $5 FROM experiments e WHERE e.id = $3 AND e.workspace_id = $1
       ON CONFLICT (finding_id, experiment_id) DO UPDATE SET evidence_role = excluded.evidence_role RETURNING 1`, args);
    if (experiment.rowCount) continue;
    const known = await db.query("SELECT 1 FROM document_chunks WHERE id = $1 AND workspace_id = $2", [link.sourceId, scope.workspaceId]);
    if (!known.rowCount) throw notFound("A piece of evidence");
  }
}

export async function createFinding(scope: Scope, input: {
  id?: string; statement: string; status: FindingStatus; sourceKind: string; evidence: EvidenceLink[];
}): Promise<{ id: string }> {
  return withTransaction(async (client) => {
    const result = await client.query<{ id: string }>(
      "INSERT INTO findings (workspace_id, statement, status, source_kind, created_by, id) VALUES ($1,$2,$3,$4,$5,coalesce($6, gen_random_uuid())) ON CONFLICT DO NOTHING RETURNING id",
      [scope.workspaceId, input.statement, input.status, input.sourceKind, scope.userId, input.id ?? null]);
    if (!result.rows[0]) return claimedBefore(client, scope, "findings", input.id!);
    const { id } = result.rows[0];
    await attachEvidence(client, scope, id, input.evidence);
    await client.query("INSERT INTO finding_status_history (workspace_id, finding_id, to_status, changed_by) VALUES ($1,$2,$3,$4)", [scope.workspaceId, id, input.status, scope.userId]);
    await recordActivity(client, scope, "finding.created", "finding", id, { statement: input.statement.slice(0, 160), status: input.status, evidence: input.evidence.length });
    return { id };
  });
}

async function lockFinding(db: Db, scope: Scope, id: string): Promise<{ statement: string; status: FindingStatus; revision: number }> {
  const result = await db.query<{ statement: string; status: FindingStatus; revision: number }>("SELECT statement, status, revision FROM findings WHERE id = $1 AND workspace_id = $2 FOR UPDATE", [id, scope.workspaceId]);
  if (!result.rows[0]) throw notFound("That finding");
  return result.rows[0];
}

/**
 * Saving a review (even an unchanged one) records that the evidence was re-read,
 * as it stood when the person opened it. A retraction that arrived while they
 * were writing is still waiting for them afterwards.
 */
export async function reviewFinding(scope: Scope, id: string, input: { status?: FindingStatus; statement?: string; reason?: string; revision?: number; readAt?: string }): Promise<void> {
  await withTransaction(async (client) => {
    const before = await lockFinding(client, scope, id);
    await checkRevision(client, scope, id, before.revision, input.revision);
    const status = input.status ?? before.status;
    await client.query("UPDATE findings SET status = $2, statement = $3, reviewed_at = greatest(reviewed_at, least(now(), coalesce($4::timestamptz, now()))), updated_at = now(), revision = revision + 1 WHERE id = $1", [id, status, input.statement ?? before.statement, input.readAt ?? null]);
    await client.query(
      "INSERT INTO finding_status_history (workspace_id, finding_id, from_status, to_status, reason, changed_by) VALUES ($1,$2,$3,$4,$5,$6)",
      [scope.workspaceId, id, before.status, status, input.reason || null, scope.userId]);
    await recordActivity(client, scope, "finding.reviewed", "finding", id, {
      statement: (input.statement ?? before.statement).slice(0, 160), from: before.status, to: status, ...(input.reason ? { reason: input.reason.slice(0, 300) } : {})
    });
  });
}

export async function addFindingEvidence(scope: Scope, id: string, links: EvidenceLink[]): Promise<void> {
  await withTransaction(async (client) => {
    const { statement } = await lockFinding(client, scope, id);
    await attachEvidence(client, scope, id, links);
    await client.query("UPDATE findings SET updated_at = now(), revision = revision + 1 WHERE id = $1", [id]);
    await recordActivity(client, scope, "finding.evidence_added", "finding", id, { statement: statement.slice(0, 160), added: links.length });
  });
}

export async function removeFindingEvidence(scope: Scope, id: string, sourceId: string): Promise<void> {
  await withTransaction(async (client) => {
    const { statement } = await lockFinding(client, scope, id);
    const passages = await client.query("DELETE FROM finding_evidence WHERE finding_id = $1 AND chunk_id = $2", [id, sourceId]);
    const experiments = await client.query("DELETE FROM finding_experiments WHERE finding_id = $1 AND experiment_id = $2", [id, sourceId]);
    if (!passages.rowCount && !experiments.rowCount) throw notFound("That piece of evidence");
    await client.query("UPDATE findings SET revision = revision + 1 WHERE id = $1", [id]);
    await recordActivity(client, scope, "finding.evidence_removed", "finding", id, { statement: statement.slice(0, 160), sourceId });
  });
}

export async function deleteFinding(scope: Scope, id: string): Promise<void> {
  await withTransaction(async (client) => {
    const { statement } = await lockFinding(client, scope, id);
    await client.query("DELETE FROM findings WHERE id = $1", [id]);
    await recordActivity(client, scope, "finding.deleted", "finding", id, { statement: statement.slice(0, 160) });
  });
}

/** What the linked evidence says on its own, counting each independent source once. */
export function suggestStatus(supports: number, contradicts: number): FindingStatus {
  if (supports && contradicts) return "inconclusive";
  if (contradicts) return "contradicted";
  return supports ? "supported" : "unknown";
}

export async function listFindings(workspaceId: string, onlyId?: string): Promise<FindingView[]> {
  const db = database();
  const findings = await db.query<Omit<FindingView, "evidence" | "balance" | "suggestedStatus" | "needsReview" | "evidenceLost"> & { lostAt: Date | null }>(
    `SELECT f.id, f.statement, f.status, f.source_kind AS "sourceKind", f.created_at AS "createdAt", f.updated_at AS "updatedAt",
            f.reviewed_at AS "reviewedAt", f.evidence_lost_at AS "lostAt", f.revision, u.display_name AS "createdBy"
     FROM findings f LEFT JOIN users u ON u.id = f.created_by
     WHERE f.workspace_id = $1 AND ($2::uuid IS NULL OR f.id = $2) ORDER BY f.updated_at DESC, f.statement LIMIT 5000`, [workspaceId, onlyId ?? null]);
  const ids = findings.rows.map((row) => row.id);
  if (!ids.length) return [];

  const [passages, experiments, revisions] = await Promise.all([
    db.query(
      `SELECT fe.finding_id, fe.evidence_role, fe.note, c.id, c.content, c.page_start, d.id AS document_id, d.title, v.version_number, v.mime_type, v.is_reference,
              d.flag, d.flagged_at, d.doi, d.authors, d.published_year, d.venue, fe.created_at AS linked_at,
              l.version_number AS latest_version, l.id AS latest_id, l.ingested_at AS latest_at
       FROM finding_evidence fe JOIN document_chunks c ON c.id = fe.chunk_id JOIN document_versions v ON v.id = c.document_version_id
       JOIN documents d ON d.id = v.document_id
       JOIN LATERAL (SELECT id, version_number, ingested_at FROM document_versions x WHERE x.document_id = d.id ORDER BY version_number DESC LIMIT 1) l ON TRUE
       WHERE fe.finding_id = ANY($1::uuid[]) ORDER BY fe.created_at, d.title, c.ordinal`, [ids]),
    db.query(
      `SELECT fe.finding_id, fe.evidence_role, fe.note, fe.created_at AS linked_at, e.id, e.title, e.outcome_status, e.updated_at,
              e.hypothesis, e.method_summary, e.learnings, e.metrics, e.environment,
              coalesce(e.learnings, e.hypothesis, e.method_summary, '') AS quote
       FROM finding_experiments fe JOIN experiments e ON e.id = fe.experiment_id WHERE fe.finding_id = ANY($1::uuid[]) ORDER BY fe.created_at, e.title`, [ids]),
    // The first edit after linking holds what the record said at that moment.
    db.query<{ finding_id: string; experiment_id: string; before: Record<string, unknown> }>(
      `SELECT DISTINCT ON (fe.finding_id, r.experiment_id) fe.finding_id, r.experiment_id, r.before
       FROM finding_experiments fe JOIN experiment_revisions r ON r.experiment_id = fe.experiment_id AND r.created_at > fe.created_at
       WHERE fe.finding_id = ANY($1::uuid[]) ORDER BY fe.finding_id, r.experiment_id, r.id`, [ids])
  ]);

  const outdated = [...new Set(passages.rows.filter((row) => row.version_number < row.latest_version).map((row) => row.latest_id as string))];
  const latestText = new Map<string, string>();
  if (outdated.length) {
    const text = await db.query<{ id: string; text: string }>(
      "SELECT document_version_id AS id, string_agg(content, E'\\n' ORDER BY ordinal) AS text FROM document_chunks WHERE document_version_id = ANY($1::uuid[]) GROUP BY 1", [outdated]);
    for (const row of text.rows) latestText.set(row.id, row.text);
  }

  return findings.rows.map(({ lostAt, ...finding }) => {
    const reviewedSince = (at: Date) => Boolean(finding.reviewedAt && finding.reviewedAt >= at);
    const evidence: EvidenceView[] = [
      ...passages.rows.filter((row) => row.finding_id === finding.id).map((row): EvidenceView => {
        const base = {
          sourceId: row.id, kind: "passage" as const, role: row.evidence_role, note: row.note, title: row.title, quote: row.content, documentId: row.document_id,
          version: row.version_number, latestVersion: row.latest_version, page: row.mime_type === "application/pdf" ? row.page_start : null,
          flag: row.flag, doi: row.doi, authors: row.authors, year: row.published_year, venue: row.venue, isReference: row.is_reference
        };
        // Linking a paper already known to be retracted is a choice; finding out later is news.
        const discredited = ["retracted", "concern"].includes(row.flag) && row.flagged_at > row.linked_at && !reviewedSince(row.flagged_at);
        if (row.version_number === row.latest_version) return { ...base, drift: "current", needsReview: discredited };
        const { state, missing } = comparePassage(row.content, latestText.get(row.latest_id) ?? "");
        return { ...base, drift: state, missing, needsReview: discredited || (state !== "carried_over" && !reviewedSince(row.latest_at)) };
      }),
      ...experiments.rows.filter((row) => row.finding_id === finding.id).map((row): EvidenceView => {
        const then = revisions.rows.find((item) => item.finding_id === finding.id && item.experiment_id === row.id)?.before;
        const changes = Object.entries(then ?? {}).filter(([field, from]) => !isDeepStrictEqual(from, row[field])).map(([field, from]) => ({ field, from, to: row[field] }));
        // Records edited before revisions were kept can only be compared by date.
        const changed = then ? changes.length > 0 : row.updated_at > row.linked_at;
        return {
          sourceId: row.id, kind: "experiment", role: row.evidence_role, note: row.note, title: row.title, quote: row.quote, outcome: row.outcome_status,
          drift: changed ? "changed" : "current", ...(changes.length ? { changes } : {}), needsReview: changed && !reviewedSince(row.updated_at)
        };
      })
    ];
    // Ten passages from one paper are one source, not ten. A retracted paper counts for nothing.
    const independent = (role: EvidenceRole) => new Set(evidence.filter((item) => item.role === role && item.flag !== "retracted").map((item) => item.documentId ?? item.sourceId)).size;
    const evidenceLost = Boolean(lostAt && !reviewedSince(lostAt));
    const balance = { supports: independent("supports"), contradicts: independent("contradicts"), context: independent("context") };
    return { ...finding, evidence, balance, suggestedStatus: suggestStatus(balance.supports, balance.contradicts), evidenceLost, needsReview: evidenceLost || evidence.some((item) => item.needsReview) };
  });
}

export async function getFinding(workspaceId: string, id: string): Promise<FindingView & { readAt: Date; history: Array<{ from: string | null; to: string; reason: string | null; at: Date; by: string | null }> }> {
  // Taken before reading: anything that changes after this moment has not been seen.
  const clock = await database().query<{ now: Date }>("SELECT now() AS now");
  const [finding] = await listFindings(workspaceId, id);
  if (!finding) throw notFound("That finding");
  const history = await database().query(
    `SELECT h.from_status AS "from", h.to_status AS "to", h.reason, h.created_at AS "at", u.display_name AS "by"
     FROM finding_status_history h LEFT JOIN users u ON u.id = h.changed_by WHERE h.finding_id = $1 ORDER BY h.id DESC`, [id]);
  return { ...finding, readAt: clock.rows[0]!.now, history: history.rows };
}

export interface Conflict {
  kind: "finding" | "experiment";
  left: { id: string; title: string; status: string };
  right: { id: string; title: string; status: string };
  shared: string[];
  similarity: number;
}

const OPPOSITE: Record<string, string> = { supported: "contradicted", contradicted: "supported", succeeded: "failed", failed: "succeeded" };

/** Records about the same thing that reached opposite conclusions. */
export async function findConflicts(workspaceId: string): Promise<Conflict[]> {
  const db = database();
  const [rows, dismissed] = await Promise.all([
    db.query<{ id: string; kind: Conflict["kind"]; title: string; status: string; hypothesis: string | null; terms: string[] }>(
      `(SELECT id, 'finding' AS kind, statement AS title, status, NULL AS hypothesis, tsvector_to_array(to_tsvector('english', statement)) AS terms
        FROM findings WHERE workspace_id = $1 AND status IN ('supported', 'contradicted') ORDER BY updated_at DESC LIMIT 400)
       UNION ALL
       (SELECT id, 'experiment', title, outcome_status, hypothesis, tsvector_to_array(to_tsvector('english', title || ' ' || coalesce(hypothesis, '')))
        FROM experiments WHERE workspace_id = $1 AND outcome_status IN ('succeeded', 'failed') ORDER BY created_at DESC LIMIT 400)`, [workspaceId]),
    db.query<{ left_id: string; right_id: string }>("SELECT left_id, right_id FROM conflict_dismissals WHERE workspace_id = $1", [workspaceId])
  ]);
  const hidden = new Set(dismissed.rows.map((row) => `${row.left_id}:${row.right_id}`));
  const compare = createSimilarity(rows.rows);
  const conflicts: Conflict[] = [];
  rows.rows.forEach((a, index) => {
    for (const b of rows.rows.slice(index + 1)) {
      if (a.kind !== b.kind || OPPOSITE[a.status] !== b.status) continue;
      const [left, right] = a.id < b.id ? [a, b] : [b, a];
      if (hidden.has(`${left.id}:${right.id}`)) continue;
      const { score, shared } = compare(a.terms, b.terms);
      if (score < 0.5) continue;
      const brief = ({ id, title, status }: typeof a) => ({ id, title, status });
      conflicts.push({ kind: a.kind, left: brief(left), right: brief(right), shared: asWritten(shared, a.title, b.title, a.hypothesis, b.hypothesis).slice(0, 6), similarity: score });
    }
  });
  return conflicts.sort((a, b) => b.similarity - a.similarity).slice(0, 20);
}

export async function dismissConflict(scope: Scope, a: string, b: string): Promise<void> {
  if (a === b) throw new AppError(400, "VALIDATION_ERROR", "Choose two different records.");
  const [left, right] = a < b ? [a, b] : [b, a];
  await withTransaction(async (client) => {
    const known = await client.query(
      "SELECT 1 FROM findings WHERE workspace_id = $1 AND id IN ($2, $3) UNION ALL SELECT 1 FROM experiments WHERE workspace_id = $1 AND id IN ($2, $3)", [scope.workspaceId, left, right]);
    if (known.rowCount !== 2) throw notFound("That pair of records");
    await client.query("INSERT INTO conflict_dismissals (workspace_id, left_id, right_id, dismissed_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [scope.workspaceId, left, right, scope.userId]);
    await recordActivity(client, scope, "conflict.dismissed", "conflict", null, { left, right });
  });
}
