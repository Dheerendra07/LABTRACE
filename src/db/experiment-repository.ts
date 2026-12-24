import { notFound, AppError } from "../lib/http";
import { createSimilarity } from "../research/similarity";
import { database, recordActivity, withTransaction, type Scope } from "./pool";

export type Outcome = "succeeded" | "failed" | "inconclusive" | "not_run";

export interface ExperimentInput {
  title: string;
  hypothesis?: string | null;
  methodSummary?: string | null;
  learnings?: string | null;
  outcomeStatus: Outcome;
  metrics?: Record<string, unknown>;
  environment?: Record<string, unknown>;
  tags?: string[];
  parentExperimentId?: string | null;
  isSynthetic?: boolean;
}

const COLUMNS = `e.id, e.title, e.hypothesis, e.method_summary AS "methodSummary", e.learnings, e.outcome_status AS "outcomeStatus",
  e.metrics, e.environment, e.tags, e.parent_experiment_id AS "parentExperimentId", e.is_synthetic AS "isSynthetic",
  e.created_at AS "createdAt", e.updated_at AS "updatedAt", u.display_name AS "createdBy"`;

/** A repeat must point at a real experiment here, and lineage can never loop. */
async function checkParent(client: import("pg").PoolClient, scope: Scope, parentId: string | null | undefined, selfId?: string): Promise<void> {
  if (!parentId) return;
  const chain = await client.query<{ id: string }>(
    `WITH RECURSIVE up AS (
       SELECT id, parent_experiment_id FROM experiments WHERE id = $1 AND workspace_id = $2
       UNION SELECT e.id, e.parent_experiment_id FROM experiments e JOIN up ON e.id = up.parent_experiment_id
     ) SELECT id FROM up`, [parentId, scope.workspaceId]);
  if (!chain.rows.length) throw notFound("The original experiment");
  if (selfId && chain.rows.some((row) => row.id === selfId)) throw new AppError(400, "LINEAGE_LOOP", "An experiment cannot be a repeat of itself.");
}

export async function createExperiment(scope: Scope, input: ExperimentInput): Promise<{ id: string }> {
  return withTransaction(async (client) => {
    await checkParent(client, scope, input.parentExperimentId);
    const result = await client.query<{ id: string }>(
      `INSERT INTO experiments (workspace_id, title, hypothesis, method_summary, learnings, outcome_status, metrics, environment, tags, parent_experiment_id, is_synthetic, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11,$12) RETURNING id`,
      [scope.workspaceId, input.title, input.hypothesis || null, input.methodSummary || null, input.learnings || null, input.outcomeStatus,
        JSON.stringify(input.metrics ?? {}), JSON.stringify(input.environment ?? {}), input.tags ?? [], input.parentExperimentId ?? null,
        input.isSynthetic ?? false, scope.userId]);
    const id = result.rows[0]!.id;
    await recordActivity(client, scope, "experiment.created", "experiment", id, { title: input.title, outcomeStatus: input.outcomeStatus });
    return { id };
  });
}

export async function updateExperiment(scope: Scope, id: string, input: Partial<ExperimentInput>): Promise<void> {
  const fields: Array<[string, unknown]> = [];
  if (input.title !== undefined) fields.push(["title", input.title]);
  if (input.hypothesis !== undefined) fields.push(["hypothesis", input.hypothesis || null]);
  if (input.methodSummary !== undefined) fields.push(["method_summary", input.methodSummary || null]);
  if (input.learnings !== undefined) fields.push(["learnings", input.learnings || null]);
  if (input.outcomeStatus !== undefined) fields.push(["outcome_status", input.outcomeStatus]);
  if (input.metrics !== undefined) fields.push(["metrics", JSON.stringify(input.metrics)]);
  if (input.environment !== undefined) fields.push(["environment", JSON.stringify(input.environment)]);
  if (input.tags !== undefined) fields.push(["tags", input.tags]);
  if (input.parentExperimentId !== undefined) fields.push(["parent_experiment_id", input.parentExperimentId]);
  if (!fields.length) return;
  // Tags and lineage are organisation, not results: they must not trigger evidence reviews.
  const contentChanged = fields.some(([column]) => !["tags", "parent_experiment_id"].includes(column));
  await withTransaction(async (client) => {
    await checkParent(client, scope, input.parentExperimentId, id);
    const before = await client.query<{ title: string; outcome_status: string }>("SELECT title, outcome_status FROM experiments WHERE id = $1 AND workspace_id = $2 FOR UPDATE", [id, scope.workspaceId]);
    if (!before.rows[0]) throw notFound("That experiment");
    await client.query(
      `UPDATE experiments SET ${fields.map(([column], index) => `${column} = $${index + 3}`).join(", ")}${contentChanged ? ", updated_at = now()" : ""} WHERE id = $1 AND workspace_id = $2`,
      [id, scope.workspaceId, ...fields.map(([, value]) => value)]);
    const outcome = input.outcomeStatus && input.outcomeStatus !== before.rows[0].outcome_status ? { from: before.rows[0].outcome_status, to: input.outcomeStatus } : {};
    await recordActivity(client, scope, "experiment.updated", "experiment", id, { title: input.title ?? before.rows[0].title, changed: fields.map(([column]) => column), ...outcome });
  });
}

export async function deleteExperiment(scope: Scope, id: string): Promise<void> {
  await withTransaction(async (client) => {
    const deleted = await client.query<{ title: string }>("DELETE FROM experiments WHERE id = $1 AND workspace_id = $2 RETURNING title", [id, scope.workspaceId]);
    if (!deleted.rows[0]) throw notFound("That experiment");
    await recordActivity(client, scope, "experiment.deleted", "experiment", id, { title: deleted.rows[0].title });
  });
}

export async function listExperiments(workspaceId: string): Promise<unknown[]> {
  const result = await database().query(
    `SELECT ${COLUMNS}, (SELECT count(*)::int FROM experiments r WHERE r.parent_experiment_id = e.id) AS repeats
     FROM experiments e LEFT JOIN users u ON u.id = e.created_by WHERE e.workspace_id = $1 ORDER BY e.created_at DESC LIMIT 500`, [workspaceId]);
  return result.rows;
}

export async function getExperiment(workspaceId: string, id: string): Promise<unknown> {
  const db = database();
  const experiment = await db.query(`SELECT ${COLUMNS} FROM experiments e LEFT JOIN users u ON u.id = e.created_by WHERE e.id = $1 AND e.workspace_id = $2`, [id, workspaceId]);
  if (!experiment.rows[0]) throw notFound("That experiment");
  const [lineage, findings] = await Promise.all([
    // The whole family: walk up to the first attempt, then down through every repeat.
    db.query(
      `WITH RECURSIVE up AS (
         SELECT id, parent_experiment_id FROM experiments WHERE id = $1
         UNION SELECT e.id, e.parent_experiment_id FROM experiments e JOIN up ON e.id = up.parent_experiment_id
       ), down AS (
         SELECT id FROM up WHERE parent_experiment_id IS NULL
         UNION SELECT e.id FROM experiments e JOIN down ON e.parent_experiment_id = down.id
       ) SELECT e.id, e.title, e.outcome_status AS "outcomeStatus", e.created_at AS "createdAt" FROM experiments e JOIN down USING (id) ORDER BY e.created_at`, [id]),
    db.query(
      `SELECT f.id, f.statement, f.status, fe.evidence_role AS role FROM finding_experiments fe JOIN findings f ON f.id = fe.finding_id WHERE fe.experiment_id = $1`, [id])
  ]);
  return { ...experiment.rows[0], lineage: lineage.rows, findings: findings.rows };
}

export interface PriorAttempt {
  id: string; title: string; outcomeStatus: Outcome; learnings: string | null; hypothesis: string | null; createdAt: Date; similarity: number; shared: string[];
}

export type PreflightVerdict = "failed_before" | "unclear_before" | "worked_before" | "mixed_before" | "planned_already" | "new";

/** Has this workspace already tried something like this? */
export async function findPriorAttempts(workspaceId: string, draft: { title: string; hypothesis?: string; excludeId?: string }): Promise<{ verdict: PreflightVerdict; attempts: PriorAttempt[] }> {
  const db = database();
  const [draftTerms, past] = await Promise.all([
    db.query<{ terms: string[] }>("SELECT tsvector_to_array(to_tsvector('english', $1)) AS terms", [`${draft.title} ${draft.hypothesis ?? ""}`]),
    db.query<Omit<PriorAttempt, "similarity" | "shared"> & { terms: string[] }>(
      `SELECT id, title, outcome_status AS "outcomeStatus", learnings, hypothesis, created_at AS "createdAt",
              tsvector_to_array(to_tsvector('english', title || ' ' || coalesce(hypothesis, ''))) AS terms
       FROM experiments WHERE workspace_id = $1 AND id IS DISTINCT FROM $2::uuid ORDER BY created_at DESC LIMIT 2000`, [workspaceId, draft.excludeId ?? null])
  ]);
  const compare = createSimilarity(past.rows);
  const attempts = past.rows
    .map(({ terms, ...row }) => { const { score, shared } = compare(draftTerms.rows[0]!.terms, terms); return { ...row, similarity: score, shared: shared.slice(0, 6) }; })
    .filter((row) => row.similarity >= 0.42)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, 4);
  const outcomes = new Set(attempts.map((row) => row.outcomeStatus).filter((outcome) => outcome !== "not_run"));
  const verdict: PreflightVerdict = !attempts.length ? "new"
    : outcomes.size > 1 ? "mixed_before"
    : outcomes.has("failed") ? "failed_before"
    : outcomes.has("inconclusive") ? "unclear_before"
    : outcomes.has("succeeded") ? "worked_before" : "planned_already";
  return { verdict, attempts };
}
