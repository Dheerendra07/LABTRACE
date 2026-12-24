import { randomUUID } from "node:crypto";
import { z } from "zod";
import { env } from "../config/env";
import { AppError, notFound, parse } from "../lib/http";
import { sha256 } from "../lib/text";
import { receiptDigest } from "../research/evidence";
import type { CitationReference } from "../research/types";
import { openNewWorkspace } from "./auth-repository";
import { database, recordActivity, withTransaction, type Db, type Scope } from "./pool";

export const FORMAT = "labtrace-export-v2";

/**
 * What a backup holds, table by table, in the order it can be put back. Export
 * and restore both read this list, so they can't drift apart.
 */
interface Table {
  key: string;
  table: string;
  /** Other things refer to these rows, so they get a new id when restored. */
  own?: boolean;
  /** Columns naming another row in the file. "optional" ones may be empty. */
  refs?: Record<string, "required" | "optional">;
  /** Points at a row of the same table, filled in once all of them exist. */
  self?: string;
  /** Columns naming a person. */
  person?: string;
  columns: Record<string, string>;
  /** Worked out on the server, never taken from the file. */
  computed?: Record<string, string>;
  order: string;
}

const TABLES: Table[] = [
  { key: "documents", table: "documents", own: true, person: "created_by", order: "created_at, id",
    columns: { title: "text", document_type: "text", doi: "text", authors: "text[]", published_year: "int", venue: "text", flag: "text", flagged_at: "timestamptz", flag_acknowledged_at: "timestamptz", registry_checked_at: "timestamptz", registry_version: "int", created_at: "timestamptz", updated_at: "timestamptz" } },
  { key: "notices", table: "source_notices", refs: { document_id: "required" }, order: "detected_at, notice_key",
    columns: { notice_key: "text", severity: "text", label: "text", notice_doi: "text", published_on: "date", detected_at: "timestamptz" } },
  { key: "versions", table: "document_versions", own: true, refs: { document_id: "required" }, order: "ingested_at, id", computed: { storage_key: "'db:' || x.id" },
    columns: { version_number: "int", sha256: "text", mime_type: "text", byte_size: "bigint", source_file_name: "text", page_count: "int", is_reference: "boolean", ingested_at: "timestamptz" } },
  { key: "passages", table: "document_chunks", own: true, refs: { document_version_id: "required" }, order: "document_version_id, ordinal", computed: { content_sha256: "encode(sha256(convert_to(x.content, 'UTF8')), 'hex')" },
    columns: { ordinal: "int", page_start: "int", page_end: "int", section_path: "text[]", content: "text", token_count: "int", created_at: "timestamptz" } },
  { key: "experiments", table: "experiments", own: true, self: "parent_experiment_id", person: "created_by", order: "created_at, id",
    columns: { title: "text", hypothesis: "text", method_summary: "text", learnings: "text", outcome_status: "text", metrics: "jsonb", environment: "jsonb", tags: "text[]", is_synthetic: "boolean", revision: "int", created_at: "timestamptz", updated_at: "timestamptz" } },
  { key: "experimentRevisions", table: "experiment_revisions", refs: { experiment_id: "required" }, person: "changed_by", order: "id",
    columns: { before: "jsonb", changed: "text[]", created_at: "timestamptz" } },
  { key: "findings", table: "findings", own: true, person: "created_by", order: "created_at, id",
    columns: { statement: "text", status: "text", source_kind: "text", reviewed_at: "timestamptz", evidence_lost_at: "timestamptz", revision: "int", created_at: "timestamptz", updated_at: "timestamptz" } },
  { key: "findingPassages", table: "finding_evidence", refs: { finding_id: "required", chunk_id: "required" }, order: "created_at, chunk_id",
    columns: { evidence_role: "text", note: "text", created_at: "timestamptz" } },
  { key: "findingExperiments", table: "finding_experiments", refs: { finding_id: "required", experiment_id: "required" }, order: "created_at, experiment_id",
    columns: { evidence_role: "text", note: "text", created_at: "timestamptz" } },
  { key: "findingHistory", table: "finding_status_history", refs: { finding_id: "required" }, person: "changed_by", order: "id",
    columns: { from_status: "text", to_status: "text", reason: "text", created_at: "timestamptz" } },
  { key: "topics", table: "research_entities", own: true, order: "created_at, id",
    columns: { entity_type: "text", canonical_name: "text", attributes: "jsonb", created_at: "timestamptz" } },
  { key: "connections", table: "research_relations", refs: { source_entity_id: "required", target_entity_id: "required", evidence_chunk_id: "optional" }, order: "created_at, id",
    columns: { relation_type: "text", confidence: "numeric", created_at: "timestamptz" } },
  { key: "dismissedConflicts", table: "conflict_dismissals", refs: { left_id: "required", right_id: "required" }, person: "dismissed_by", order: "created_at",
    columns: { created_at: "timestamptz" } },
  { key: "answers", table: "research_answers", own: true, person: "asked_by", order: "created_at, id",
    columns: { question: "text", answer: "text", mode: "text", model: "text", evidence: "jsonb", grounding: "jsonb", receipt_sha256: "text", created_at: "timestamptz" } }
];

const columnsOf = (item: Table) => [item.own && "id", ...Object.keys(item.refs ?? {}), item.self, item.person, ...Object.keys(item.columns)].filter(Boolean) as string[];

// Export --------------------------------------------------------------------------

export interface Backup { head: Record<string, unknown>; tables: Array<{ key: string; json: string }>; files: string[] }

/** Everything in one consistent picture. Rows stay as text, so times keep their full precision. */
export async function readBackup(scope: Scope): Promise<Backup> {
  return withTransaction(async (client) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    const rows = async (sql: string) => (await client.query<{ json: string }>(`SELECT coalesce(json_agg(t), '[]')::text AS json FROM (${sql}) t`, [scope.workspaceId])).rows[0]!.json;
    const workspace = (await client.query("SELECT id, name, field, created_at FROM workspaces WHERE id = $1", [scope.workspaceId])).rows[0];
    const by = (await client.query("SELECT id, email FROM users WHERE id = $1", [scope.userId])).rows[0] ?? null;
    const tables: Backup["tables"] = [];
    for (const item of TABLES) tables.push({ key: item.key, json: await rows(`SELECT ${columnsOf(item).join(", ")} FROM ${item.table} WHERE workspace_id = $1 ORDER BY ${item.order}`) });
    tables.push({ key: "people", json: await rows("SELECT u.id, u.display_name AS name, m.role FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = $1 ORDER BY m.created_at") });
    tables.push({ key: "activity", json: await rows("SELECT chain_seq, actor_user_id, action, resource_type, resource_id, metadata, created_at, prev_hash, event_hash FROM audit_events WHERE workspace_id = $1 ORDER BY chain_seq") });
    const files = await client.query<{ id: string }>("SELECT document_version_id AS id FROM source_files WHERE workspace_id = $1 ORDER BY created_at", [scope.workspaceId]);
    await recordActivity(client, scope, "workspace.exported", "workspace", scope.workspaceId);
    return { head: { format: FORMAT, exportedAt: new Date().toISOString(), exportedBy: by, workspace }, tables, files: files.rows.map((row) => row.id) };
  });
}

/** One original at a time, so a large library never sits in memory whole. */
export async function readBackupFile(workspaceId: string, versionId: string): Promise<string | null> {
  const found = await database().query<{ content: Buffer }>("SELECT content FROM source_files WHERE workspace_id = $1 AND document_version_id = $2", [workspaceId, versionId]);
  return found.rows[0]?.content.toString("base64") ?? null;
}

// Restore -------------------------------------------------------------------------

type Row = Record<string, unknown>;
const id = z.uuid();
const object = z.record(z.string(), z.unknown());
const count = z.number().int().min(0).max(1_000_000_000);
/** Rules the database doesn't already enforce. Everything else is refused by its types and checks. */
const RULES: Partial<Record<string, z.ZodType>> = {
  documents: z.looseObject({ title: z.string().min(1).max(1_000), doi: z.string().max(300).nullish() }),
  // Originals are shown in the browser, so only types that can't run anything.
  versions: z.looseObject({ mime_type: z.enum(["application/pdf", "text/plain"]), sha256: z.string().regex(/^[0-9a-f]{64}$/), byte_size: count, source_file_name: z.string().max(300) }),
  experiments: z.looseObject({ title: z.string().min(1).max(1_000), metrics: object, environment: object }),
  experimentRevisions: z.looseObject({ before: object }),
  topics: z.looseObject({ attributes: object }),
  answers: z.looseObject({ question: z.string(), answer: z.string(), mode: z.string(), model: z.string().nullable(), evidence: z.array(z.looseObject({ label: z.string().max(20), sourceId: z.string().max(80), title: z.string(), contentSha256: z.string().max(64) })).max(100) })
};
const head = z.looseObject({
  format: z.string(), exportedAt: z.iso.datetime(), exportedBy: z.object({ id, email: z.string() }).nullable(),
  workspace: z.looseObject({ name: z.string().trim().min(1).max(160), field: z.string().nullable() })
});
const damaged = (detail: string) => new AppError(422, "BACKUP_DAMAGED", `This file can’t be restored: ${detail}. Nothing was changed.`);

export interface Restored { id: string; name: string; counts: Record<string, number>; originals: Record<string, string> }

function check(file: unknown): { about: z.infer<typeof head>; rows: Map<string, Row[]> } {
  const format = (file as { format?: unknown } | null)?.format;
  if (format === "labtrace-export-v1") throw new AppError(422, "BACKUP_TOO_OLD", "This file was exported before LABTRACE 1.2 and doesn’t hold enough to restore. Export again from the workspace.");
  if (format !== FORMAT) throw new AppError(422, "NOT_A_BACKUP", "That isn’t a LABTRACE export. Choose the .json file from “Export everything”.");
  const about = parse(head, file);
  const rows = new Map<string, Row[]>();
  for (const { key } of TABLES) {
    const list = z.array(RULES[key] ?? object).safeParse((file as Row)[key]);
    if (!list.success) throw damaged(`its ${key} are incomplete`);
    rows.set(key, list.data as Row[]);
  }
  return { about, rows };
}

/** Puts a backup into a new workspace of its own. Nothing that exists already is touched. */
export async function restoreBackup(session: { sessionId: string; userId: string; email: string }, file: unknown): Promise<Restored> {
  const { about, rows } = check(file);
  const total = rows.get("versions")!.reduce((sum, row) => sum + (row.byte_size as number), 0);
  if (total > env.LABTRACE_WORKSPACE_STORAGE_MB * 1024 * 1024) throw new AppError(413, "STORAGE_FULL", `This backup is larger than the ${env.LABTRACE_WORKSPACE_STORAGE_MB} MB a workspace can hold here.`);

  // Every row gets a new id: the same backup can be restored twice, and a file can never point at someone else's records.
  const ids = new Map<string, string>();
  for (const item of TABLES) if (item.own) for (const row of rows.get(item.key)!) {
    if (!id.safeParse(row.id).success || ids.has(row.id as string)) throw damaged(`its ${item.key} have unusable ids`);
    ids.set(row.id as string, randomUUID());
  }
  // Only the person restoring can be named. Anyone else's name would just be the file's word for it.
  const self = about.exportedBy?.email.toLowerCase() === session.email.toLowerCase() ? about.exportedBy.id : session.userId;

  try {
    return await withTransaction(async (client) => {
      const name = `${about.workspace.name.slice(0, 149)} (restored)`;
      const workspaceId = await openNewWorkspace(client, session.sessionId, session.userId, name);
      const scope: Scope = { workspaceId, userId: session.userId };
      if (about.workspace.field) await client.query("UPDATE workspaces SET field = $2 WHERE id = $1", [workspaceId, about.workspace.field]);
      const receipts: Record<string, string> = {};
      for (const item of TABLES) {
        const prepared = rows.get(item.key)!.map((row) => {
          const next: Row = { ...row };
          if (item.own) next.id = ids.get(row.id as string);
          for (const [column, need] of Object.entries(item.refs ?? {})) {
            next[column] = ids.get(row[column] as string) ?? null;
            if (need === "required" && !next[column]) throw damaged(`its ${item.key} refer to something missing`);
          }
          if (item.person) next[item.person] = row[item.person] === self ? session.userId : null;
          if (item.key === "dismissedConflicts" && (next.left_id as string) > (next.right_id as string)) [next.left_id, next.right_id] = [next.right_id, next.left_id];
          if (item.key === "answers") {
            next.evidence = (row.evidence as Row[]).map((source) => Object.fromEntries(Object.entries(source).map(([key, value]) => [key, typeof value === "string" ? ids.get(value) ?? value : value])));
            // The sources have new ids, so the receipt is issued again. The log says where it came from.
            next.receipt_sha256 = receiptDigest(next as unknown as { question: string; answer: string; mode: string; model: string | null; evidence: CitationReference[] });
            receipts[next.id as string] = next.receipt_sha256 as string;
          }
          return next;
        });
        await insert(client, workspaceId, item, prepared);
        if (item.self) {
          const links = rows.get(item.key)!.flatMap((row) => ids.has(row[item.self!] as string) ? [{ id: ids.get(row.id as string), parent: ids.get(row[item.self!] as string) }] : []);
          await client.query(`UPDATE ${item.table} t SET ${item.self} = x.parent FROM jsonb_to_recordset($2::jsonb) AS x(id uuid, parent uuid) WHERE t.id = x.id AND t.workspace_id = $1`, [workspaceId, JSON.stringify(links)]);
        }
      }
      const counts = { sources: rows.get("documents")!.length, experiments: rows.get("experiments")!.length, findings: rows.get("findings")!.length, answers: rows.get("answers")!.length };
      await recordActivity(client, scope, "workspace.restored", "workspace", workspaceId, { from: about.workspace.name, exportedAt: about.exportedAt, ...counts, receipts });
      return { id: workspaceId, name, counts, originals: Object.fromEntries(rows.get("versions")!.map((row) => [row.id as string, ids.get(row.id as string)!])) };
    });
  } catch (error) {
    // Wrong types, broken links and refused values: the file is at fault, not the server.
    const code = (error as { code?: unknown }).code;
    if (!(error instanceof AppError) && typeof code === "string" && /^(22|23)/.test(code)) throw damaged("some of it doesn’t make sense");
    throw error;
  }
}

async function insert(db: Db, workspaceId: string, item: Table, rows: Row[]): Promise<void> {
  const uuids = [item.own && "id", ...Object.keys(item.refs ?? {}), item.person].filter(Boolean) as string[];
  const types = { ...Object.fromEntries(uuids.map((column) => [column, "uuid"])), ...item.columns };
  const names = Object.keys(types); const computed = Object.entries(item.computed ?? {});
  const sql = `INSERT INTO ${item.table} (workspace_id, ${[...names, ...computed.map(([column]) => column)].join(", ")})
    SELECT $1, ${[...names.map((column) => `x.${column}`), ...computed.map(([, value]) => value)].join(", ")}
    FROM jsonb_to_recordset($2::jsonb) AS x(${Object.entries(types).map(([column, type]) => `${column} ${type}`).join(", ")})`;
  // In small steps, so a big library never runs into the time allowed for one statement.
  for (let at = 0; at < rows.length; at += 400) await db.query(sql, [workspaceId, JSON.stringify(rows.slice(at, at + 400))]);
}

/** Puts an original back beside its text. Only the exact file is accepted. */
export async function restoreOriginal(scope: Scope, versionId: string, content: Buffer): Promise<void> {
  const db = database();
  const version = await db.query<{ sha256: string }>("SELECT sha256 FROM document_versions WHERE id = $1 AND workspace_id = $2", [versionId, scope.workspaceId]);
  if (!version.rows[0]) throw notFound("That source");
  if (sha256(content) !== version.rows[0].sha256) throw new AppError(422, "ORIGINAL_MISMATCH", "That isn’t the file this source was made from.");
  await db.query("INSERT INTO source_files (workspace_id, document_version_id, content) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [scope.workspaceId, versionId, content]);
}
