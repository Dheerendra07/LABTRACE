import { AppError, notFound } from "../lib/http";
import { receiptDigest } from "../research/evidence";
import type { CitationReference } from "../research/types";
import { loadEvidence } from "./evidence-store";
import { findConflicts, listFindings } from "./finding-repository";
import { watchSummary } from "./paper-repository";
import { unseenNotices } from "./publication-repository";
import { database, recordActivity, withTransaction, type Scope } from "./pool";

// Answers and receipts ---------------------------------------------------------

export async function saveAnswer(scope: Scope, input: {
  question: string; answer: string; mode: "ai" | "extractive"; model: string | null; evidence: CitationReference[]; grounding: unknown;
}): Promise<{ id: string; receipt: string }> {
  const receipt = receiptDigest(input);
  return withTransaction(async (client) => {
    const result = await client.query<{ id: string }>(
      `INSERT INTO research_answers (workspace_id, asked_by, question, answer, mode, model, evidence, grounding, receipt_sha256)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9) RETURNING id`,
      [scope.workspaceId, scope.userId, input.question, input.answer, input.mode, input.model, JSON.stringify(input.evidence), JSON.stringify(input.grounding ?? null), receipt]);
    const id = result.rows[0]!.id;
    await recordActivity(client, scope, "answer.saved", "answer", id, { question: input.question.slice(0, 160), receipt, sources: input.evidence.length });
    return { id, receipt };
  });
}

export async function listAnswers(workspaceId: string): Promise<unknown[]> {
  const result = await database().query(
    `SELECT a.id, a.question, a.mode, a.created_at AS "createdAt", jsonb_array_length(a.evidence) AS sources, u.display_name AS "askedBy"
     FROM research_answers a LEFT JOIN users u ON u.id = a.asked_by WHERE a.workspace_id = $1 ORDER BY a.created_at DESC LIMIT 1000`, [workspaceId]);
  return result.rows;
}

/** Re-checks a saved answer: is the receipt intact, and does each source still say the same thing? */
export async function getAnswer(workspaceId: string, id: string): Promise<unknown> {
  const db = database();
  const result = await db.query<{
    id: string; question: string; answer: string; mode: string; model: string | null; evidence: CitationReference[]; grounding: unknown; receipt: string; createdAt: Date; askedBy: string | null;
  }>(
    `SELECT a.id, a.question, a.answer, a.mode, a.model, a.evidence, a.grounding, a.receipt_sha256 AS receipt, a.created_at AS "createdAt", u.display_name AS "askedBy"
     FROM research_answers a LEFT JOIN users u ON u.id = a.asked_by WHERE a.id = $1 AND a.workspace_id = $2`, [id, workspaceId]);
  const answer = result.rows[0];
  if (!answer) throw notFound("That answer");
  const [records, logged] = await Promise.all([
    loadEvidence(workspaceId, answer.evidence.map((item) => item.sourceId)),
    db.query<{ receipt: string }>(// A restored answer is vouched for by the entry about the restore.
      `SELECT coalesce(metadata->>'receipt', metadata->'receipts'->>($2::uuid::text)) AS receipt FROM audit_events
       WHERE workspace_id = $1 AND ((action = 'answer.saved' AND resource_id = $2) OR (action = 'workspace.restored' AND metadata->'receipts' ? ($2::uuid::text))) LIMIT 1`, [workspaceId, id])
  ]);
  const sources = answer.evidence.map((item) => {
    const now = records.get(item.sourceId);
    const newlyFlagged = now && now.flag && now.flag !== "corrected" && now.flag !== item.flag;
    const state = !now ? "deleted" : newlyFlagged ? now.flag : now.contentSha256 !== item.contentSha256 ? "changed"
      : now.version && now.latestVersion && now.version < now.latestVersion ? "newer_version" : "intact";
    return { label: item.label, state };
  });
  return {
    ...answer,
    verification: { receiptIntact: receiptDigest(answer) === answer.receipt && logged.rows[0]?.receipt === answer.receipt, sources }
  };
}

export async function deleteAnswer(scope: Scope, id: string): Promise<void> {
  await withTransaction(async (client) => {
    const deleted = await client.query("DELETE FROM research_answers WHERE id = $1 AND workspace_id = $2", [id, scope.workspaceId]);
    if (!deleted.rowCount) throw notFound("That answer");
    await recordActivity(client, scope, "answer.deleted", "answer", id);
  });
}

// Activity ----------------------------------------------------------------------

export async function listActivity(workspaceId: string, limit = 50, before?: number): Promise<unknown[]> {
  const result = await database().query(
    `SELECT a.chain_seq::int AS seq, a.action, a.resource_type AS "resourceType", a.resource_id AS "resourceId", a.metadata - 'receipts' AS metadata,
            a.created_at AS "at", a.event_hash AS hash, u.display_name AS "by"
     FROM audit_events a LEFT JOIN users u ON u.id = a.actor_user_id
     WHERE a.workspace_id = $1 AND ($3::bigint IS NULL OR a.chain_seq < $3) ORDER BY a.chain_seq DESC LIMIT $2`, [workspaceId, limit, before ?? null]);
  return result.rows;
}

/** Recomputes every link. The final hash can be written down and compared later. */
export async function verifyActivity(workspaceId: string): Promise<{ intact: boolean; entries: number; brokenAt: number | null; head: string | null }> {
  const result = await database().query<{ entries: number; broken: number | null; head: string | null }>(
    `WITH chain AS (
       SELECT a.chain_seq, a.event_hash, a.event_hash = audit_event_digest(a) AS own_ok,
              a.prev_hash = coalesce(lag(a.event_hash) OVER w, repeat('0', 64)) AS link_ok,
              a.chain_seq = row_number() OVER w AS seq_ok
       FROM audit_events a WHERE a.workspace_id = $1 WINDOW w AS (ORDER BY a.chain_seq)
     ) SELECT count(*)::int AS entries, (min(chain_seq) FILTER (WHERE NOT (own_ok AND link_ok AND seq_ok)))::int AS broken,
              (SELECT event_hash FROM chain ORDER BY chain_seq DESC LIMIT 1) AS head FROM chain`, [workspaceId]);
  const { entries, broken, head } = result.rows[0]!;
  return { intact: broken === null, entries, brokenAt: broken, head };
}

// Overview ----------------------------------------------------------------------

export async function getOverview(workspaceId: string, userId: string | null): Promise<unknown> {
  const db = database();
  const [counts, findings, conflicts, activity, watch, unfinished, ownPapers] = await Promise.all([
    db.query(
      `SELECT (SELECT count(*)::int FROM documents WHERE workspace_id = $1) AS sources,
              (SELECT count(*)::int FROM findings WHERE workspace_id = $1) AS findings,
              (SELECT count(*)::int FROM research_answers WHERE workspace_id = $1) AS answers,
              (SELECT count(*)::int FROM workspace_members WHERE workspace_id = $1) AS members,
              count(*)::int AS experiments,
              count(*) FILTER (WHERE outcome_status = 'succeeded')::int AS succeeded,
              count(*) FILTER (WHERE outcome_status = 'failed')::int AS failed,
              count(*) FILTER (WHERE outcome_status = 'inconclusive')::int AS inconclusive,
              count(*) FILTER (WHERE outcome_status = 'not_run')::int AS planned,
              count(*) FILTER (WHERE outcome_status IN ('failed', 'inconclusive') AND learnings IS NULL)::int AS "withoutLesson"
       FROM experiments WHERE workspace_id = $1`, [workspaceId]),
    listFindings(workspaceId), findConflicts(workspaceId), listActivity(workspaceId, 4), watchSummary(workspaceId),
    // Written down as a plan and then forgotten, or ended without saying what it taught.
    db.query<{ id: string; title: string; missing: "result" | "lesson"; createdAt: Date; total: number }>(
      `SELECT id, title, CASE WHEN outcome_status = 'not_run' THEN 'result' ELSE 'lesson' END AS missing, created_at AS "createdAt", count(*) OVER ()::int AS total
       FROM experiments WHERE workspace_id = $1 AND ((outcome_status = 'not_run' AND created_at < now() - interval '7 days') OR (outcome_status IN ('failed', 'inconclusive') AND learnings IS NULL))
       ORDER BY (outcome_status = 'not_run') DESC, created_at, title LIMIT 3`, [workspaceId]),
    unseenNotices(userId)
  ]);
  // The most serious reason first: people see one line per finding.
  const reasonFor = ({ evidence, evidenceLost }: (typeof findings)[number]) => {
    const moved = evidence.filter((item) => item.needsReview);
    return moved.some((item) => item.flag === "retracted") ? "retracted" : moved.some((item) => item.flag === "concern") ? "concern" : evidenceLost ? "lost" : "changed";
  };
  const brief = (finding: (typeof findings)[number]) => ({ id: finding.id, statement: finding.statement, status: finding.status, suggestedStatus: finding.suggestedStatus, reason: reasonFor(finding) });
  return {
    counts: counts.rows[0],
    attention: {
      drifted: findings.filter((finding) => finding.needsReview).map(brief),
      mismatched: findings.filter((finding) => !finding.needsReview && finding.balance.contradicts > 0 && finding.status === "supported").map(brief),
      // Marked supported while nothing trustworthy supports it.
      unsupported: findings.filter((finding) => !finding.needsReview && finding.status === "supported" && !finding.balance.supports && !finding.balance.contradicts).map(brief),
      conflicts, papers: watch.flagged, ownPapers
    },
    unfinished: { total: unfinished.rows[0]?.total ?? 0, items: unfinished.rows.map(({ total: _total, ...item }) => item) },
    watch: { papers: watch.papers, checkedAt: watch.checkedAt },
    activity
  };
}

// Research map ------------------------------------------------------------------

export async function createEntity(scope: Scope, input: { entityType: string; name: string }): Promise<{ id: string }> {
  return withTransaction(async (client) => {
    const existing = await client.query<{ id: string }>(
      "SELECT id FROM research_entities WHERE workspace_id = $1 AND entity_type = $2 AND lower(canonical_name) = lower($3) LIMIT 1", [scope.workspaceId, input.entityType, input.name]);
    if (existing.rows[0]) throw new AppError(409, "ALREADY_EXISTS", "That is already on your map.");
    const result = await client.query<{ id: string }>(
      "INSERT INTO research_entities (workspace_id, entity_type, canonical_name) VALUES ($1,$2,$3) RETURNING id", [scope.workspaceId, input.entityType, input.name]);
    await recordActivity(client, scope, "entity.created", "research_entity", result.rows[0]!.id, { name: input.name, entityType: input.entityType });
    return result.rows[0]!;
  });
}

export async function deleteEntity(scope: Scope, id: string): Promise<void> {
  await withTransaction(async (client) => {
    const deleted = await client.query<{ canonical_name: string }>("DELETE FROM research_entities WHERE id = $1 AND workspace_id = $2 RETURNING canonical_name", [id, scope.workspaceId]);
    if (!deleted.rows[0]) throw notFound("That item");
    await recordActivity(client, scope, "entity.deleted", "research_entity", id, { name: deleted.rows[0].canonical_name });
  });
}

export async function createRelation(scope: Scope, input: { sourceEntityId: string; targetEntityId: string; relationType: string; evidenceChunkId?: string; confidence?: number }): Promise<{ id: string }> {
  return withTransaction(async (client) => {
    const result = await client.query<{ id: string }>(
      `INSERT INTO research_relations (workspace_id, source_entity_id, target_entity_id, relation_type, evidence_chunk_id, confidence)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [scope.workspaceId, input.sourceEntityId, input.targetEntityId, input.relationType, input.evidenceChunkId ?? null, input.confidence ?? null]);
    await recordActivity(client, scope, "relation.created", "research_relation", result.rows[0]!.id, { relationType: input.relationType });
    return result.rows[0]!;
  });
}

/** Everything connected: evidence links and repeats are drawn automatically, topics are added by hand. */
export async function getMap(workspaceId: string): Promise<{ nodes: unknown[]; edges: unknown[] }> {
  const db = database();
  const [nodes, edges] = await Promise.all([
    db.query(
      `(SELECT id, 'source' AS type, title AS name, document_type AS detail FROM documents WHERE workspace_id = $1 ORDER BY updated_at DESC LIMIT 120)
       UNION ALL (SELECT id, 'experiment', title, outcome_status FROM experiments WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 120)
       UNION ALL (SELECT id, 'finding', statement, status FROM findings WHERE workspace_id = $1 ORDER BY updated_at DESC LIMIT 120)
       UNION ALL (SELECT id, 'topic', canonical_name, entity_type FROM research_entities WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 200)`, [workspaceId]),
    db.query<{ from: string; to: string; label: string }>(
      `SELECT DISTINCT v.document_id AS "from", fe.finding_id AS "to", fe.evidence_role AS label FROM finding_evidence fe
         JOIN document_chunks c ON c.id = fe.chunk_id JOIN document_versions v ON v.id = c.document_version_id WHERE fe.workspace_id = $1
       UNION ALL SELECT experiment_id, finding_id, evidence_role FROM finding_experiments WHERE workspace_id = $1
       UNION ALL SELECT id, parent_experiment_id, 'repeats' FROM experiments WHERE workspace_id = $1 AND parent_experiment_id IS NOT NULL
       UNION ALL SELECT source_entity_id, target_entity_id, lower(replace(relation_type, '_', ' ')) FROM research_relations WHERE workspace_id = $1`, [workspaceId])
  ]);
  const known = new Set(nodes.rows.map((node: { id: string }) => node.id));
  return { nodes: nodes.rows, edges: edges.rows.filter((edge) => known.has(edge.from) && known.has(edge.to)) };
}

