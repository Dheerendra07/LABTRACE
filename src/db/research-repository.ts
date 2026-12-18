import { createHash, randomUUID } from "node:crypto";
import type { PreparedPdf } from "../services/pdf-ingestion";
import type { ResearchDocumentInput } from "../services/moss";
import { databaseConfigured, requireDatabase, withTransaction } from "./pool";

export interface SourceSummary {
  id: string;
  sourceKey: string;
  versionId: string;
  title: string;
  documentType: string;
  fileName: string;
  sha256: string;
  byteSize: number;
  version: number;
  chunkCount: number;
  mossSyncStatus: "pending" | "synced" | "failed";
  mossSyncAttempts: number;
  mossSyncLastError: string | null;
  ingestedAt: string;
}

export interface PersistedPdfVersion {
  documentId: string;
  workspaceId: string;
  sourceKey: string;
  storageKey: string;
  versionId: string;
  versionNumber: number;
}

async function getDefaultWorkspaceId(client: import("pg").PoolClient): Promise<string> {
  const result = await client.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE is_default = TRUE LIMIT 1"
  );
  if (!result.rows[0]) throw new Error("No default workspace exists. Run npm run db:migrate first.");
  return result.rows[0].id;
}

export async function persistPdfSource(
  prepared: PreparedPdf,
  originalName: string,
  byteSize: number,
  existingDocumentId?: string,
  actorUserId?: string,
  activeWorkspaceId?: string,
  suppliedStorageKey?: string
): Promise<PersistedPdfVersion> {
  return await withTransaction(async (client) => {
    const workspaceId = activeWorkspaceId ?? await getDefaultWorkspaceId(client);
    const documentId = existingDocumentId ?? prepared.sourceKey;
    const expectedStorageKey = `workspaces/${workspaceId}/sources/${prepared.sourceKey}.pdf`;
    const storageKey = suppliedStorageKey ?? expectedStorageKey;
    if (storageKey !== expectedStorageKey) {
      throw new Error("Original PDF storage key must be scoped to the active workspace and source.");
    }

    if (existingDocumentId) {
      const existing = await client.query<{ id: string }>(
        "SELECT id FROM documents WHERE id = $1 AND workspace_id = $2 FOR UPDATE",
        [existingDocumentId, workspaceId]
      );
      if (!existing.rows[0]) {
        throw new Error("The selected document does not exist in the active workspace.");
      }
    } else {
      await client.query(
        `INSERT INTO documents (id, workspace_id, title, document_type, source_uri, created_by)
         VALUES ($1, $2, $3, 'paper', $4, $5)`,
        [documentId, workspaceId, prepared.title, originalName, actorUserId ?? null]
      );
    }

    const versionResult = await client.query<{ version_number: number }>(
      "SELECT COALESCE(MAX(version_number), 0) + 1 AS version_number FROM document_versions WHERE workspace_id = $1 AND document_id = $2",
      [workspaceId, documentId]
    );
    const versionNumber = versionResult.rows[0]?.version_number ?? 1;

    await client.query(
      `INSERT INTO document_versions
       (id, workspace_id, document_id, version_number, sha256, storage_key, mime_type, byte_size, source_file_name)
       VALUES ($1, $2, $3, $4, $5, $6, 'application/pdf', $7, $8)`,
      [
        prepared.versionId,
        workspaceId,
        documentId,
        versionNumber,
        prepared.sha256,
        storageKey,
        byteSize,
        originalName
      ]
    );

    for (let index = 0; index < prepared.documents.length; index += 1) {
      const item = prepared.documents[index]!;
      await client.query(
        `INSERT INTO document_chunks
         (id, workspace_id, document_version_id, ordinal, page_start, page_end,
          section_path, content, content_sha256, token_count)
         VALUES ($1, $2, $3, $4, $5, $5, ARRAY[]::TEXT[], $6, $7, $8)`,
        [
          item.id,
          workspaceId,
          prepared.versionId,
          index,
          Number(item.metadata.page),
          item.text,
          item.metadata.content_sha256,
          Math.ceil(item.text.length / 4)
        ]
      );
    }

    await client.query(
      `INSERT INTO audit_events (workspace_id, actor_user_id, action, resource_type, resource_id, metadata)
       VALUES ($1, $2, 'document.version_ingested', 'document_version', $3, $4::jsonb)`,
      [workspaceId, actorUserId ?? null, prepared.versionId, JSON.stringify({
        documentId,
        versionNumber,
        sourceKey: prepared.sourceKey,
        fileName: originalName,
        sha256: prepared.sha256,
        pageCount: prepared.pageCount,
        chunks: prepared.documents.length
      })]
    );

    return {
      documentId,
      workspaceId,
      sourceKey: prepared.sourceKey,
      storageKey,
      versionId: prepared.versionId,
      versionNumber
    };
  });
}

export async function deletePdfSource(
  persisted: PersistedPdfVersion,
  actorUserId?: string
): Promise<void> {
  await withTransaction(async (client) => {
    const workspaceId = persisted.workspaceId;
    await client.query(
      "DELETE FROM document_versions WHERE id = $1 AND document_id = $2 AND workspace_id = $3",
      [persisted.versionId, persisted.documentId, workspaceId]
    );

    await client.query(
      `DELETE FROM documents d
       WHERE d.id = $1 AND d.workspace_id = $2
         AND NOT EXISTS (
           SELECT 1 FROM document_versions dv
           WHERE dv.document_id = d.id AND dv.workspace_id = d.workspace_id
         )`,
      [persisted.documentId, workspaceId]
    );

    await client.query(
      `INSERT INTO audit_events (workspace_id, actor_user_id, action, resource_type, resource_id, metadata)
       VALUES ($1, $2, 'document.version_ingestion_rolled_back', 'document_version', $3, $4::jsonb)`,
      [workspaceId, actorUserId ?? null, persisted.versionId, JSON.stringify({
        documentId: persisted.documentId,
        sourceKey: persisted.sourceKey,
        versionNumber: persisted.versionNumber
      })]
    );
  });
}

export async function getPdfStorageKeyBySourceKey(
  sourceKey: string,
  workspaceId: string
): Promise<string | null> {
  const db = await requireDatabase();
  const result = await db.query<{ storage_key: string }>(
    `SELECT storage_key
     FROM document_versions
     WHERE workspace_id = $1
       AND storage_key = $2
     LIMIT 1`,
    [workspaceId, `workspaces/${workspaceId}/sources/${sourceKey}.pdf`]
  );
  return result.rows[0]?.storage_key ?? null;
}

export async function getPdfSourceStorageInfo(
  sourceKey: string,
  workspaceId: string
): Promise<{ storageKey: string; sha256: string; byteSize: number } | null> {
  const db = await requireDatabase();
  const result = await db.query<{
    storage_key: string;
    sha256: string;
    byte_size: string;
  }>(
    `SELECT storage_key, sha256, byte_size
     FROM document_versions
     WHERE workspace_id = $1
       AND storage_key = $2
     LIMIT 1`,
    [workspaceId, `workspaces/${workspaceId}/sources/${sourceKey}.pdf`]
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    storageKey: row.storage_key,
    sha256: row.sha256.trim(),
    byteSize: Number(row.byte_size)
  };
}

export async function getPdfChunksForMossSync(
  versionId: string,
  workspaceId: string
): Promise<ResearchDocumentInput[]> {
  const db = await requireDatabase();
  const result = await db.query<{
    id: string;
    content: string;
    title: string;
    file_name: string;
    source_sha256: string;
    storage_key: string;
    version_id: string;
    content_sha256: string;
    page_start: number | null;
    ordinal: number;
  }>(
    `SELECT dc.id, dc.content, d.title,
            dv.source_file_name AS file_name, dv.sha256 AS source_sha256,
            dv.storage_key, dv.id AS version_id, dc.content_sha256,
            dc.page_start, dc.ordinal
     FROM document_chunks dc
     JOIN document_versions dv
       ON dv.workspace_id = dc.workspace_id AND dv.id = dc.document_version_id
     JOIN documents d
       ON d.workspace_id = dv.workspace_id AND d.id = dv.document_id
     WHERE dv.workspace_id = $1 AND dv.id = $2
     ORDER BY dc.ordinal ASC`,
    [workspaceId, versionId]
  );

  return result.rows.map((row) => ({
    id: row.id,
    text: row.content,
    metadata: {
      title: row.title,
      source_key: row.storage_key.slice(row.storage_key.lastIndexOf("/") + 1).replace(/\\.pdf$/i, ""),
      source_sha256: row.source_sha256.trim(),
      version_id: row.version_id,
      content_sha256: row.content_sha256.trim(),
      original_file_name: row.file_name,
      page: row.page_start === null ? "" : String(row.page_start),
      chunk_index: String(row.ordinal),
      source_type: "uploaded_pdf"
    }
  }));
}

export async function recordMossSyncResult(input: {
  versionId: string;
  workspaceId: string;
  status: "pending" | "synced" | "failed";
  errorCode?: string;
  actorUserId?: string;
}): Promise<void> {
  await withTransaction(async (client) => {
    const updated = await client.query(
      `UPDATE document_versions
       SET moss_sync_status = $3,
           moss_sync_attempts = moss_sync_attempts + CASE WHEN $3 = 'pending' THEN 0 ELSE 1 END,
           moss_synced_at = CASE WHEN $3 = 'synced' THEN now() ELSE NULL END,
           moss_sync_last_error = CASE WHEN $3 = 'failed' THEN $4 ELSE NULL END
       WHERE id = $1 AND workspace_id = $2
       RETURNING id`,
      [input.versionId, input.workspaceId, input.status, input.errorCode ?? null]
    );
    if (!updated.rowCount) throw new Error("Source version was not found in the active workspace.");

    await client.query(
      `INSERT INTO audit_events (workspace_id, actor_user_id, action, resource_type, resource_id, metadata)
       VALUES ($1, $2, 'document.moss_sync_updated', 'document_version', $3, $4::jsonb)`,
      [input.workspaceId, input.actorUserId ?? null, input.versionId, JSON.stringify({
        status: input.status,
        errorCode: input.errorCode ?? null
      })]
    );
  });
}

export async function getPdfVersionBySourceKey(sourceKey: string): Promise<boolean> {
  const db = await requireDatabase();
  const result = await db.query(
    `SELECT 1
     FROM document_versions dv
     JOIN documents d
       ON d.workspace_id = dv.workspace_id AND d.id = dv.document_id
     JOIN workspaces w ON w.id = d.workspace_id
     WHERE w.is_default = TRUE
       AND dv.storage_key IN (
         $1,
         'workspaces/' || w.id::text || '/sources/' || $2 || '.pdf'
       )
     LIMIT 1`,
    [`${sourceKey}.pdf`, sourceKey]
  );
  return Boolean(result.rows[0]);
}

export async function listPdfSources(): Promise<SourceSummary[]> {
  const db = await requireDatabase();
  const result = await db.query<{
    id: string;
    source_key: string;
    version_id: string;
    title: string;
    document_type: string;
    file_name: string;
    sha256: string;
    byte_size: string;
    version_number: number;
    chunk_count: string;
    moss_sync_status: "pending" | "synced" | "failed";
    moss_sync_attempts: number;
    moss_sync_last_error: string | null;
    ingested_at: Date;
  }>(
    `SELECT d.id,
            left(regexp_replace(dv.storage_key, '^.*/', ''), length(regexp_replace(dv.storage_key, '^.*/', '')) - 4) AS source_key,
            dv.id AS version_id, d.title, d.document_type,
            dv.source_file_name AS file_name, dv.sha256, dv.byte_size,
            dv.version_number, COUNT(dc.id)::text AS chunk_count,
            dv.moss_sync_status, dv.moss_sync_attempts, dv.moss_sync_last_error,
            dv.ingested_at
     FROM documents d
     JOIN document_versions dv ON dv.workspace_id = d.workspace_id AND dv.document_id = d.id
     LEFT JOIN document_chunks dc ON dc.workspace_id = dv.workspace_id AND dc.document_version_id = dv.id
     JOIN workspaces w ON w.id = d.workspace_id
     WHERE w.is_default = TRUE
     GROUP BY d.id, dv.id, d.title, d.document_type, dv.storage_key,
              dv.source_file_name, dv.sha256, dv.byte_size, dv.version_number,
              dv.moss_sync_status, dv.moss_sync_attempts, dv.moss_sync_last_error, dv.ingested_at
     ORDER BY dv.ingested_at DESC
     LIMIT 200`
  );

  return result.rows.map((row) => ({
    id: row.id,
    sourceKey: row.source_key,
    versionId: row.version_id,
    title: row.title,
    documentType: row.document_type,
    fileName: row.file_name,
    sha256: row.sha256,
    byteSize: Number(row.byte_size),
    version: row.version_number,
    chunkCount: Number(row.chunk_count),
    mossSyncStatus: row.moss_sync_status,
    mossSyncAttempts: row.moss_sync_attempts,
    mossSyncLastError: row.moss_sync_last_error,
    ingestedAt: row.ingested_at.toISOString()
  }));
}

export async function createExperiment(input: {
  title: string;
  hypothesis?: string;
  methodSummary?: string;
  outcomeStatus: "succeeded" | "failed" | "inconclusive" | "not_run";
  metrics?: Record<string, unknown>;
  environment?: Record<string, unknown>;
  isSynthetic?: boolean;
}, actorUserId?: string): Promise<{ id: string }> {
  const db = await requireDatabase();
  const workspaceResult = await db.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE is_default = TRUE LIMIT 1"
  );
  const workspaceId = workspaceResult.rows[0]?.id;
  if (!workspaceId) throw new Error("No default workspace exists. Run npm run db:migrate first.");

  const id = randomUUID();
  await withTransaction(async (client) => {
    await client.query(
      `INSERT INTO experiments
       (id, workspace_id, title, hypothesis, method_summary, outcome_status, metrics, environment, is_synthetic, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10)`,
      [
        id, workspaceId, input.title, input.hypothesis ?? null, input.methodSummary ?? null,
        input.outcomeStatus, JSON.stringify(input.metrics ?? {}),
        JSON.stringify(input.environment ?? {}), input.isSynthetic ?? false, actorUserId ?? null
      ]
    );
    await client.query(
      `INSERT INTO audit_events (workspace_id, actor_user_id, action, resource_type, resource_id, metadata)
       VALUES ($1, $2, 'experiment.created', 'experiment', $3, $4::jsonb)`,
      [workspaceId, actorUserId ?? null, id, JSON.stringify({ outcomeStatus: input.outcomeStatus, isSynthetic: input.isSynthetic ?? false })]
    );
  });
  return { id };
}

export async function listExperiments(): Promise<unknown[]> {
  const db = await requireDatabase();
  const result = await db.query(
    `SELECT e.id, e.title, e.hypothesis, e.method_summary AS "methodSummary",
            e.outcome_status AS "outcomeStatus", e.metrics, e.environment,
            e.is_synthetic AS "isSynthetic", e.created_at AS "createdAt"
     FROM experiments e
     JOIN workspaces w ON w.id = e.workspace_id
     WHERE w.is_default = TRUE
     ORDER BY e.created_at DESC
     LIMIT 200`
  );
  return result.rows;
}


export async function createResearchEntity(input: {
  entityType: "question" | "hypothesis" | "method" | "dataset" | "model" | "metric" | "researcher" | "code_version";
  name: string;
  attributes?: Record<string, unknown>;
}, actorUserId?: string): Promise<{ id: string }> {
  const id = randomUUID();
  await withTransaction(async (client) => {
    const workspaceId = await getDefaultWorkspaceId(client);
    await client.query(
      "INSERT INTO research_entities (id, workspace_id, entity_type, canonical_name, attributes) VALUES ($1,$2,$3,$4,$5::jsonb)",
      [id, workspaceId, input.entityType, input.name, JSON.stringify(input.attributes ?? {})]
    );
    await client.query(
      "INSERT INTO audit_events (workspace_id, actor_user_id, action, resource_type, resource_id, metadata) VALUES ($1,$2,'entity.created','research_entity',$3,$4::jsonb)",
      [workspaceId, actorUserId ?? null, id, JSON.stringify({ entityType: input.entityType })]
    );
  });
  return { id };
}

export async function createResearchRelation(input: {
  sourceEntityId: string;
  targetEntityId: string;
  relationType: string;
  evidenceChunkId?: string;
  confidence?: number;
}, actorUserId?: string): Promise<{ id: string }> {
  const id = randomUUID();
  await withTransaction(async (client) => {
    const workspaceId = await getDefaultWorkspaceId(client);
    await client.query(
      `INSERT INTO research_relations
       (id, workspace_id, source_entity_id, target_entity_id, relation_type, evidence_chunk_id, confidence)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, workspaceId, input.sourceEntityId, input.targetEntityId,
       input.relationType, input.evidenceChunkId ?? null, input.confidence ?? null]
    );
    await client.query(
      "INSERT INTO audit_events (workspace_id, actor_user_id, action, resource_type, resource_id, metadata) VALUES ($1,$2,'relation.created','research_relation',$3,$4::jsonb)",
      [workspaceId, actorUserId ?? null, id, JSON.stringify({ relationType: input.relationType })]
    );
  });
  return { id };
}

export async function getResearchGraph(): Promise<{ nodes: unknown[]; edges: unknown[] }> {
  const db = await requireDatabase();
  const workspace = await db.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE is_default = TRUE LIMIT 1"
  );
  const workspaceId = workspace.rows[0]?.id;
  if (!workspaceId) throw new Error("No default workspace exists. Run npm run db:migrate first.");

  const [nodes, edges] = await Promise.all([
    db.query(
      `SELECT id, entity_type AS type, canonical_name AS name, attributes, created_at AS "createdAt"
       FROM research_entities WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 500`,
      [workspaceId]
    ),
    db.query(
      `SELECT id, source_entity_id AS "sourceEntityId", target_entity_id AS "targetEntityId",
              relation_type AS "relationType", evidence_chunk_id AS "evidenceChunkId",
              confidence, created_at AS "createdAt"
       FROM research_relations WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1000`,
      [workspaceId]
    )
  ]);
  return { nodes: nodes.rows, edges: edges.rows };
}


export async function createFinding(input: {
  statement: string;
  status: "supported" | "contradicted" | "inconclusive" | "unknown";
  sourceKind: "paper" | "experiment" | "researcher_note" | "system_synthesis";
  evidence: Array<{
    chunkId: string;
    evidenceRole: "supports" | "contradicts" | "context";
    note?: string;
  }>;
}, actorUserId?: string): Promise<{ id: string }> {
  const id = randomUUID();
  await withTransaction(async (client) => {
    const workspaceId = await getDefaultWorkspaceId(client);
    await client.query(
      "INSERT INTO findings (id, workspace_id, statement, status, source_kind, created_by) VALUES ($1,$2,$3,$4,$5,$6)",
      [id, workspaceId, input.statement, input.status, input.sourceKind, actorUserId ?? null]
    );

    for (const item of input.evidence) {
      await client.query(
        `INSERT INTO finding_evidence (workspace_id, finding_id, chunk_id, evidence_role, note)
         VALUES ($1,$2,$3,$4,$5)`,
        [workspaceId, id, item.chunkId, item.evidenceRole, item.note ?? null]
      );
    }

    await client.query(
      "INSERT INTO audit_events (workspace_id, actor_user_id, action, resource_type, resource_id, metadata) VALUES ($1,$2,'finding.created','finding',$3,$4::jsonb)",
      [workspaceId, actorUserId ?? null, id, JSON.stringify({ status: input.status, sourceKind: input.sourceKind, evidenceCount: input.evidence.length })]
    );
  });
  return { id };
}

export async function listFindings(): Promise<unknown[]> {
  const db = await requireDatabase();
  const result = await db.query(
    `SELECT f.id, f.statement, f.status, f.source_kind AS "sourceKind",
            f.created_at AS "createdAt",
            COALESCE(
              json_agg(
                json_build_object(
                  'chunkId', dc.id,
                  'role', fe.evidence_role,
                  'note', fe.note,
                  'documentTitle', d.title,
                  'fileName', dv.source_file_name,
                  'version', dv.version_number,
                  'page', dc.page_start,
                  'sha256', dc.content_sha256
                )
              ) FILTER (WHERE dc.id IS NOT NULL),
              '[]'::json
            ) AS evidence
     FROM findings f
     JOIN workspaces w ON w.id = f.workspace_id
     LEFT JOIN finding_evidence fe ON fe.workspace_id = f.workspace_id AND fe.finding_id = f.id
     LEFT JOIN document_chunks dc ON dc.workspace_id = fe.workspace_id AND dc.id = fe.chunk_id
     LEFT JOIN document_versions dv ON dv.workspace_id = dc.workspace_id AND dv.id = dc.document_version_id
     LEFT JOIN documents d ON d.workspace_id = dv.workspace_id AND d.id = dv.document_id
     WHERE w.is_default = TRUE
     GROUP BY f.id
     ORDER BY f.created_at DESC
     LIMIT 200`
  );
  return result.rows;
}


export interface DatabaseEvidence {
  id: string;
  text: string;
  score: number;
  metadata: Record<string, string>;
}

interface ExperimentEvidenceRow {
  id: string;
  title: string;
  hypothesis: string | null;
  method_summary: string | null;
  outcome_status: string;
  metrics: Record<string, unknown>;
  environment: Record<string, unknown>;
  is_synthetic: boolean;
}

interface FindingEvidenceRow {
  id: string;
  statement: string;
  status: string;
  source_kind: string;
}

interface ResearchEntityEvidenceRow {
  id: string;
  entity_type: string;
  canonical_name: string;
  attributes: Record<string, unknown>;
}

interface ResearchRelationEvidenceRow {
  id: string;
  relation_type: string;
  confidence: number | null;
  source_entity_id: string;
  source_entity_type: string;
  source_entity_name: string;
  target_entity_id: string;
  target_entity_type: string;
  target_entity_name: string;
}

function buildExperimentEvidenceText(row: ExperimentEvidenceRow): string {
  return [
    "Research experiment record",
    `Title: ${row.title}`,
    `Hypothesis: ${row.hypothesis ?? "Not recorded"}`,
    `Method: ${row.method_summary ?? "Not recorded"}`,
    `Outcome: ${row.outcome_status}`,
    `Metrics: ${JSON.stringify(row.metrics ?? {})}`,
    `Environment: ${JSON.stringify(row.environment ?? {})}`,
    `Synthetic: ${row.is_synthetic ? "yes" : "no"}`
  ].join("\n");
}

function buildResearchRelationEvidenceText(row: ResearchRelationEvidenceRow): string {
  return [
    "Research graph relationship",
    `Source: ${row.source_entity_name} (${row.source_entity_type})`,
    `Relationship: ${row.relation_type}`,
    `Target: ${row.target_entity_name} (${row.target_entity_type})`,
    `Confidence: ${row.confidence === null ? "not recorded" : row.confidence}`
  ].join("\n");
}

function buildResearchEntityEvidenceText(row: ResearchEntityEvidenceRow): string {
  return [
    "Research graph entity",
    `Type: ${row.entity_type}`,
    `Name: ${row.canonical_name}`,
    `Attributes: ${JSON.stringify(row.attributes ?? {})}`
  ].join("\n");
}

function buildFindingEvidenceText(row: FindingEvidenceRow): string {
  return [
    "Saved research finding",
    `Statement: ${row.statement}`,
    `Researcher-assessed status: ${row.status}`,
    `Source kind: ${row.source_kind}`
  ].join("\n");
}

/**
 * Search the canonical PostgreSQL research memory in parallel with Moss.
 * This keeps recorded experiments/findings queryable even if they were not
 * manually copied into the Moss document index.
 */
export async function retrieveDatabaseEvidence(
  query: string,
  topK = 6
): Promise<DatabaseEvidence[]> {
  if (!databaseConfigured || !query.trim()) return [];
  const db = await requireDatabase();
  const workspace = await db.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE is_default = TRUE LIMIT 1"
  );
  const workspaceId = workspace.rows[0]?.id;
  if (!workspaceId) throw new Error("No default workspace exists. Run npm run db:migrate first.");

  const [documents, experiments, findings, entities, relationships] = await Promise.all([
    db.query<{
      id: string;
      content: string;
      title: string;
      file_name: string;
      storage_key: string;
      document_sha256: string;
      version_number: number;
      page_start: number | null;
      content_sha256: string;
      score: number;
    }>(
      `SELECT dc.id, dc.content, d.title, dv.source_file_name AS file_name,
              dv.storage_key, dv.sha256 AS document_sha256,
              dv.version_number, dc.page_start, dc.content_sha256,
              ts_rank_cd(
                dc.search_vector,
                websearch_to_tsquery('english', $1)
              ) AS score
       FROM document_chunks dc
       JOIN document_versions dv
         ON dv.workspace_id = dc.workspace_id AND dv.id = dc.document_version_id
       JOIN documents d
         ON d.workspace_id = dv.workspace_id AND d.id = dv.document_id
       WHERE dc.workspace_id = $2
         AND dc.search_vector @@ websearch_to_tsquery('english', $1)
       ORDER BY score DESC, dc.created_at DESC
       LIMIT $3`,
      [query, workspaceId, topK]
    ),
    db.query<ExperimentEvidenceRow & { score: number }>(
      `SELECT e.id, e.title, e.hypothesis, e.method_summary, e.outcome_status,
              e.metrics, e.environment, e.is_synthetic,
              ts_rank_cd(
                e.search_vector,
                websearch_to_tsquery('english', $1)
              ) AS score
       FROM experiments e
       WHERE e.workspace_id = $2
         AND e.search_vector @@ websearch_to_tsquery('english', $1)
       ORDER BY score DESC, e.created_at DESC
       LIMIT $3`,
      [query, workspaceId, topK]
    ),
    db.query<FindingEvidenceRow & { score: number }>(
      `SELECT f.id, f.statement, f.status, f.source_kind,
              ts_rank_cd(
                f.search_vector,
                websearch_to_tsquery('english', $1)
              ) AS score
       FROM findings f
       WHERE f.workspace_id = $2
         AND f.search_vector
             @@ websearch_to_tsquery('english', $1)
       ORDER BY score DESC, f.created_at DESC
       LIMIT $3`,
      [query, workspaceId, topK]
    ),
    db.query<ResearchEntityEvidenceRow & { score: number }>(
      `SELECT re.id, re.entity_type, re.canonical_name, re.attributes,
              ts_rank_cd(
                re.search_vector,
                websearch_to_tsquery('english', $1)
              ) AS score
       FROM research_entities re
       WHERE re.workspace_id = $2
         AND re.search_vector @@ websearch_to_tsquery('english', $1)
       ORDER BY score DESC, re.created_at DESC
       LIMIT $3`,
      [query, workspaceId, topK]
    ),
    db.query<ResearchRelationEvidenceRow & { score: number }>(
      `SELECT rr.id, rr.relation_type, rr.confidence,
              source.id AS source_entity_id,
              source.entity_type AS source_entity_type,
              source.canonical_name AS source_entity_name,
              target.id AS target_entity_id,
              target.entity_type AS target_entity_type,
              target.canonical_name AS target_entity_name,
              ts_rank_cd(
                source.search_vector || target.search_vector || rr.search_vector,
                websearch_to_tsquery('english', $1)
              ) AS score
       FROM research_relations rr
       JOIN research_entities source
         ON source.workspace_id = rr.workspace_id AND source.id = rr.source_entity_id
       JOIN research_entities target
         ON target.workspace_id = rr.workspace_id AND target.id = rr.target_entity_id
       WHERE rr.workspace_id = $2
         AND (
           source.search_vector @@ websearch_to_tsquery('english', replace($1, ' ', ' OR '))
           OR target.search_vector @@ websearch_to_tsquery('english', replace($1, ' ', ' OR '))
           OR rr.search_vector @@ websearch_to_tsquery('english', replace($1, ' ', ' OR '))
         )
       ORDER BY score DESC, rr.created_at DESC
       LIMIT $3`,
      [query, workspaceId, topK]
    )
  ]);

  const results: DatabaseEvidence[] = [];
  for (const row of documents.rows) {
    results.push({
      id: row.id,
      text: row.content,
      score: Number(row.score),
      metadata: {
        source_type: "uploaded_pdf",
        title: row.title,
        page: row.page_start === null ? "" : String(row.page_start),
        source_key: row.storage_key.slice(0, -4),
        original_file_name: row.file_name,
        source_sha256: row.document_sha256,
        source_version: String(row.version_number),
        content_sha256: row.content_sha256
      }
    });
  }

  for (const row of experiments.rows) {
    results.push({
      id: row.id,
      text: buildExperimentEvidenceText(row),
      score: Number(row.score),
      metadata: {
        source_type: "experiment_record",
        title: row.title,
        outcome_status: row.outcome_status,
        is_synthetic: String(row.is_synthetic)
      }
    });
  }

  for (const row of findings.rows) {
    results.push({
      id: row.id,
      text: buildFindingEvidenceText(row),
      score: Number(row.score),
      metadata: {
        source_type: "research_finding",
        title: "Saved research finding",
        finding_status: row.status,
        source_kind: row.source_kind
      }
    });
  }

  for (const row of entities.rows) {
    results.push({
      id: row.id,
      text: buildResearchEntityEvidenceText(row),
      score: Number(row.score),
      metadata: {
        source_type: "research_entity",
        title: row.canonical_name,
        entity_type: row.entity_type
      }
    });
  }

  for (const row of relationships.rows) {
    results.push({
      id: row.id,
      text: buildResearchRelationEvidenceText(row),
      score: Number(row.score),
      metadata: {
        source_type: "research_relationship",
        title: `${row.source_entity_name} ${row.relation_type} ${row.target_entity_name}`,
        relation_type: row.relation_type
      }
    });
  }

  return results;
}

export async function verifyRetrievedEvidence<T extends {
  id: string;
  text: string;
  score: number;
  metadata?: Record<string, string>;
}>(documents: T[]): Promise<T[]> {
  const synthetic = documents.filter((item) => item.metadata?.is_synthetic === "true");
  if (!documents.length) return [];
  if (!databaseConfigured) {
    if (documents.some((item) => item.metadata?.source_type === "uploaded_pdf" ||
      item.metadata?.source_type === "experiment_record" ||
      item.metadata?.source_type === "research_finding" ||
      item.metadata?.source_type === "research_entity" ||
      item.metadata?.source_type === "research_relationship")) {
      throw new Error("DATABASE_URL is required to verify research memory provenance.");
    }
    return synthetic;
  }

  const candidateIds = documents
    .filter((item) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(item.id))
    .map((item) => item.id);
  if (!candidateIds.length) return synthetic;

  const db = await requireDatabase();
  const workspace = await db.query<{ id: string }>(
    "SELECT id FROM workspaces WHERE is_default = TRUE LIMIT 1"
  );
  const workspaceId = workspace.rows[0]?.id;
  if (!workspaceId) throw new Error("No default workspace exists. Run npm run db:migrate first.");

  const [chunks, experiments, findings, entities, relationships] = await Promise.all([
    db.query<{
      chunk_id: string;
      document_id: string;
      title: string;
      file_name: string;
      storage_key: string;
      sha256: string;
      version_number: number;
      page_start: number | null;
      content_sha256: string;
    }>(
      `SELECT dc.id AS chunk_id, d.id AS document_id, d.title,
              dv.source_file_name AS file_name, dv.storage_key, dv.sha256,
              dv.version_number, dc.page_start, dc.content_sha256
       FROM document_chunks dc
       JOIN document_versions dv
         ON dv.workspace_id = dc.workspace_id AND dv.id = dc.document_version_id
       JOIN documents d
         ON d.workspace_id = dv.workspace_id AND d.id = dv.document_id
       WHERE dc.workspace_id = $1 AND dc.id = ANY($2::uuid[])`,
      [workspaceId, candidateIds]
    ),
    db.query<ExperimentEvidenceRow>(
      `SELECT id, title, hypothesis, method_summary, outcome_status,
              metrics, environment, is_synthetic
       FROM experiments
       WHERE workspace_id = $1 AND id = ANY($2::uuid[])`,
      [workspaceId, candidateIds]
    ),
    db.query<FindingEvidenceRow>(
      `SELECT id, statement, status, source_kind
       FROM findings
       WHERE workspace_id = $1 AND id = ANY($2::uuid[])`,
      [workspaceId, candidateIds]
    ),
    db.query<ResearchEntityEvidenceRow>(
      `SELECT id, entity_type, canonical_name, attributes
       FROM research_entities
       WHERE workspace_id = $1 AND id = ANY($2::uuid[])`,
      [workspaceId, candidateIds]
    ),
    db.query<ResearchRelationEvidenceRow>(
      `SELECT rr.id, rr.relation_type, rr.confidence,
              source.id AS source_entity_id,
              source.entity_type AS source_entity_type,
              source.canonical_name AS source_entity_name,
              target.id AS target_entity_id,
              target.entity_type AS target_entity_type,
              target.canonical_name AS target_entity_name
       FROM research_relations rr
       JOIN research_entities source
         ON source.workspace_id = rr.workspace_id AND source.id = rr.source_entity_id
       JOIN research_entities target
         ON target.workspace_id = rr.workspace_id AND target.id = rr.target_entity_id
       WHERE rr.workspace_id = $1 AND rr.id = ANY($2::uuid[])`,
      [workspaceId, candidateIds]
    )
  ]);

  const canonicalChunks = new Map(chunks.rows.map((row) => [row.chunk_id, row]));
  const canonicalExperiments = new Map(experiments.rows.map((row) => [row.id, row]));
  const canonicalFindings = new Map(findings.rows.map((row) => [row.id, row]));
  const canonicalEntities = new Map(entities.rows.map((row) => [row.id, row]));
  const canonicalRelationships = new Map(relationships.rows.map((row) => [row.id, row]));

  return documents.flatMap((item) => {
    const source = canonicalChunks.get(item.id);
    if (source) {
      const retrievedContentHash = createHash("sha256").update(item.text).digest("hex");
      if (retrievedContentHash !== source.content_sha256) return [];
      return [{
        ...item,
        metadata: {
          ...(item.metadata ?? {}),
          title: source.title,
          page: source.page_start === null ? "" : String(source.page_start),
          source_key: source.storage_key.slice(0, -4),
          source_document_id: source.document_id,
          original_file_name: source.file_name,
          source_sha256: source.sha256,
          source_version: String(source.version_number),
          content_sha256: source.content_sha256,
          source_type: "uploaded_pdf",
          provenance_status: "database_verified"
        }
      }];
    }

    const experiment = canonicalExperiments.get(item.id);
    if (experiment) {
      if (item.text !== buildExperimentEvidenceText(experiment)) return [];
      return [{
        ...item,
        metadata: {
          ...(item.metadata ?? {}),
          title: experiment.title,
          outcome_status: experiment.outcome_status,
          is_synthetic: String(experiment.is_synthetic),
          source_type: "experiment_record",
          provenance_status: "database_verified"
        }
      }];
    }

    const finding = canonicalFindings.get(item.id);
    if (finding) {
      if (item.text !== buildFindingEvidenceText(finding)) return [];
      return [{
        ...item,
        metadata: {
          ...(item.metadata ?? {}),
          title: "Saved research finding",
          finding_status: finding.status,
          source_kind: finding.source_kind,
          source_type: "research_finding",
          provenance_status: "database_verified"
        }
      }];
    }

    const entity = canonicalEntities.get(item.id);
    if (entity) {
      if (item.text !== buildResearchEntityEvidenceText(entity)) return [];
      return [{
        ...item,
        metadata: {
          ...(item.metadata ?? {}),
          title: entity.canonical_name,
          entity_type: entity.entity_type,
          source_type: "research_entity",
          provenance_status: "database_verified"
        }
      }];
    }

    const relationship = canonicalRelationships.get(item.id);
    if (relationship) {
      if (item.text !== buildResearchRelationEvidenceText(relationship)) return [];
      return [{
        ...item,
        metadata: {
          ...(item.metadata ?? {}),
          title: `${relationship.source_entity_name} ${relationship.relation_type} ${relationship.target_entity_name}`,
          relation_type: relationship.relation_type,
          source_entity_id: relationship.source_entity_id,
          target_entity_id: relationship.target_entity_id,
          source_type: "research_relationship",
          provenance_status: "database_verified"
        }
      }];
    }

    return item.metadata?.is_synthetic === "true" ? [item] : [];
  });
}
