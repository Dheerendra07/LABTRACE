import { randomUUID } from "node:crypto";
import { env } from "../config/env";
import { AppError, notFound } from "../lib/http";
import type { PreparedSource } from "../services/pdf-ingestion";
import { database, recordActivity, withTransaction, type Scope } from "./pool";

export type DocumentType = "paper" | "dataset" | "lab_note" | "experiment_log" | "other";

export interface SavedSource { documentId: string; versionId: string; version: number; title: string; passages: number }

export async function saveSource(
  scope: Scope, source: PreparedSource, input: { fileName: string; documentType: DocumentType; documentId?: string }
): Promise<SavedSource> {
  return withTransaction(async (client) => {
    // Serialises uploads per workspace so the quota and duplicate checks hold.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 7002))", [scope.workspaceId]);
    const usage = await client.query<{ used: string }>("SELECT coalesce(sum(byte_size), 0)::text AS used FROM document_versions WHERE workspace_id = $1", [scope.workspaceId]);
    const limit = env.LABTRACE_WORKSPACE_STORAGE_MB * 1024 * 1024;
    if (Number(usage.rows[0]!.used) + source.original.length > limit) {
      throw new AppError(413, "STORAGE_FULL", `This workspace has used its ${env.LABTRACE_WORKSPACE_STORAGE_MB} MB. Delete a source to make room.`);
    }
    const duplicate = await client.query<{ document_id: string; title: string; version_number: number }>(
      `SELECT dv.document_id, d.title, dv.version_number FROM document_versions dv JOIN documents d ON d.id = dv.document_id
       WHERE dv.workspace_id = $1 AND dv.sha256 = $2 LIMIT 1`, [scope.workspaceId, source.sha256]
    );
    if (duplicate.rows[0]) {
      const { document_id, title, version_number } = duplicate.rows[0];
      throw new AppError(409, "DUPLICATE_SOURCE", `This exact file is already in your library as “${title}” (version ${version_number}).`, { documentId: document_id });
    }

    let documentId = input.documentId;
    let title = source.title;
    if (documentId) {
      const existing = await client.query<{ title: string }>("SELECT title FROM documents WHERE id = $1 AND workspace_id = $2 FOR UPDATE", [documentId, scope.workspaceId]);
      if (!existing.rows[0]) throw notFound("That source");
      title = existing.rows[0].title;
      await client.query("UPDATE documents SET updated_at = now() WHERE id = $1", [documentId]);
    } else {
      documentId = randomUUID();
      await client.query(
        "INSERT INTO documents (id, workspace_id, title, document_type, source_uri, created_by) VALUES ($1, $2, $3, $4, $5, $6)",
        [documentId, scope.workspaceId, title, input.documentType, input.fileName, scope.userId]
      );
    }

    const versionId = randomUUID();
    const inserted = await client.query<{ version_number: number }>(
      `INSERT INTO document_versions (id, workspace_id, document_id, version_number, sha256, storage_key, mime_type, byte_size, source_file_name, page_count)
       SELECT $1::uuid, $2::uuid, $3::uuid, coalesce(max(version_number), 0) + 1, $4, $5, $6, $7::bigint, $8, $9::int
       FROM document_versions WHERE document_id = $3::uuid RETURNING version_number`,
      [versionId, scope.workspaceId, documentId, source.sha256, `db:${versionId}`, source.mimeType, source.original.length, input.fileName, source.pageCount]
    );
    await client.query("INSERT INTO source_files (workspace_id, document_version_id, content) VALUES ($1, $2, $3)", [scope.workspaceId, versionId, source.original]);
    await client.query(
      `INSERT INTO document_chunks (id, workspace_id, document_version_id, ordinal, page_start, page_end, content, content_sha256, token_count)
       SELECT gen_random_uuid(), $1, $2, (t.ordinal - 1)::int, t.page, t.page, t.content, t.hash, ceil(length(t.content) / 4.0)::int
       FROM unnest($3::text[], $4::int[], $5::text[]) WITH ORDINALITY AS t(content, page, hash, ordinal)`,
      [scope.workspaceId, versionId, source.passages.map((p) => p.text), source.passages.map((p) => p.page), source.passages.map((p) => p.sha256)]
    );
    const version = inserted.rows[0]!.version_number;
    await recordActivity(client, scope, version === 1 ? "source.added" : "source.version_added", "document", documentId, {
      title, version, sha256: source.sha256, passages: source.passages.length
    });
    return { documentId, versionId, version, title, passages: source.passages.length };
  });
}

export async function listDocuments(workspaceId: string): Promise<{ documents: unknown[]; storage: { usedBytes: number; limitBytes: number } }> {
  const [documents, usage] = await Promise.all([
    database().query(
      `SELECT d.id, d.title, d.document_type AS "documentType", d.created_at AS "createdAt", latest.version_number AS version,
              latest.id AS "versionId", latest.source_file_name AS "fileName", latest.mime_type AS "mimeType", latest.page_count AS "pageCount",
              latest.byte_size::float8 AS "byteSize", latest.ingested_at AS "updatedAt", u.display_name AS "addedBy",
              (SELECT count(*)::int FROM document_chunks WHERE document_version_id = latest.id) AS passages,
              (SELECT count(DISTINCT fe.finding_id)::int FROM finding_evidence fe JOIN document_chunks c ON c.id = fe.chunk_id
                 JOIN document_versions v ON v.id = c.document_version_id WHERE v.document_id = d.id) AS "usedInFindings"
       FROM documents d
       JOIN LATERAL (SELECT * FROM document_versions v WHERE v.document_id = d.id ORDER BY v.version_number DESC LIMIT 1) latest ON TRUE
       LEFT JOIN users u ON u.id = d.created_by
       WHERE d.workspace_id = $1 ORDER BY latest.ingested_at DESC LIMIT 500`, [workspaceId]),
    database().query<{ used: number }>("SELECT coalesce(sum(byte_size), 0)::float8 AS used FROM document_versions WHERE workspace_id = $1", [workspaceId])
  ]);
  return { documents: documents.rows, storage: { usedBytes: usage.rows[0]!.used, limitBytes: env.LABTRACE_WORKSPACE_STORAGE_MB * 1024 * 1024 } };
}

export async function getDocument(workspaceId: string, documentId: string, version?: number): Promise<unknown> {
  const db = database();
  const document = await db.query(
    `SELECT d.id, d.title, d.document_type AS "documentType", d.created_at AS "createdAt", u.display_name AS "addedBy"
     FROM documents d LEFT JOIN users u ON u.id = d.created_by WHERE d.id = $1 AND d.workspace_id = $2`, [documentId, workspaceId]);
  if (!document.rows[0]) throw notFound("That source");
  const versions = await db.query<{ id: string; version: number }>(
    `SELECT id, version_number AS version, source_file_name AS "fileName", mime_type AS "mimeType", byte_size::float8 AS "byteSize",
            page_count AS "pageCount", sha256, ingested_at AS "addedAt"
     FROM document_versions WHERE document_id = $1 ORDER BY version_number DESC`, [documentId]);
  const shown = versions.rows.find((row) => row.version === version) ?? versions.rows[0];
  if (!shown) throw notFound("That source");
  const [passages, findings] = await Promise.all([
    db.query("SELECT id, ordinal, page_start AS page, content AS text FROM document_chunks WHERE document_version_id = $1 ORDER BY ordinal", [shown.id]),
    db.query(
      `SELECT DISTINCT f.id, f.statement, f.status FROM findings f JOIN finding_evidence fe ON fe.finding_id = f.id
       JOIN document_chunks c ON c.id = fe.chunk_id JOIN document_versions v ON v.id = c.document_version_id
       WHERE v.document_id = $1 AND f.workspace_id = $2`, [documentId, workspaceId])
  ]);
  return { ...document.rows[0], versions: versions.rows, shownVersion: shown.version, passages: passages.rows, findings: findings.rows };
}

export async function getOriginal(workspaceId: string, versionId: string): Promise<{ content: Buffer; mimeType: string; fileName: string }> {
  const result = await database().query<{ content: Buffer; mimeType: string; fileName: string }>(
    `SELECT sf.content, dv.mime_type AS "mimeType", dv.source_file_name AS "fileName"
     FROM source_files sf JOIN document_versions dv ON dv.id = sf.document_version_id WHERE sf.document_version_id = $1 AND sf.workspace_id = $2`,
    [versionId, workspaceId]);
  if (!result.rows[0]) throw notFound("The original file");
  return result.rows[0];
}

export async function renameDocument(scope: Scope, documentId: string, title: string): Promise<void> {
  await withTransaction(async (client) => {
    const result = await client.query("UPDATE documents SET title = $3, updated_at = now() WHERE id = $1 AND workspace_id = $2", [documentId, scope.workspaceId, title]);
    if (!result.rowCount) throw notFound("That source");
    await recordActivity(client, scope, "source.renamed", "document", documentId, { title });
  });
}

export async function deleteDocument(scope: Scope, documentId: string): Promise<void> {
  await withTransaction(async (client) => {
    await client.query(
      `UPDATE research_relations SET evidence_chunk_id = NULL WHERE workspace_id = $2 AND evidence_chunk_id IN
         (SELECT c.id FROM document_chunks c JOIN document_versions v ON v.id = c.document_version_id WHERE v.document_id = $1)`, [documentId, scope.workspaceId]);
    const deleted = await client.query<{ title: string }>("DELETE FROM documents WHERE id = $1 AND workspace_id = $2 RETURNING title", [documentId, scope.workspaceId]);
    if (!deleted.rows[0]) throw notFound("That source");
    await recordActivity(client, scope, "source.deleted", "document", documentId, { title: deleted.rows[0].title });
  });
}
