import { afterAll, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import {
  createExperiment,
  createFinding,
  createResearchEntity,
  createResearchRelation,
  deletePdfSource,
  getPdfSourceStorageInfo,
  getPdfStorageKeyBySourceKey,
  getPdfVersionBySourceKey,
  getPdfChunksForMossSync,
  recordMossSyncResult,
  getResearchGraph,
  listExperiments,
  listFindings,
  listPdfSources,
  persistPdfSource,
  retrieveDatabaseEvidence,
  verifyRetrievedEvidence
} from "./research-repository";
import { databaseConfigured, pool } from "./pool";
import type { PreparedPdf } from "../services/pdf-ingestion";

const dbDescribe = databaseConfigured ? describe : describe.skip;
const createdSources: Array<Awaited<ReturnType<typeof persistPdfSource>>> = [];
const createdFindings: string[] = [];
const createdExperiments: string[] = [];
const createdEntities: string[] = [];

dbDescribe("PostgreSQL research repository", () => {
  afterAll(async () => {
    if (!pool) return;
    for (const id of createdFindings) {
      await pool.query("DELETE FROM findings WHERE id = $1", [id]);
    }
    for (const id of createdExperiments) {
      await pool.query("DELETE FROM experiments WHERE id = $1", [id]);
    }
    for (const id of createdEntities) {
      await pool.query("DELETE FROM research_entities WHERE id = $1", [id]);
    }
    for (const id of createdSources) {
      await deletePdfSource(id);
    }
  });

  it("persists source versions, page chunks, and evidence-linked findings", async () => {
    const sourceKey = randomUUID();
    const versionId = randomUUID();
    const chunkId = randomUUID();
    const hash = "a".repeat(64);
    const chunkText = "This synthetic passage records a retrieval experiment outcome for database integration testing.";
    const chunkHash = createHash("sha256").update(chunkText).digest("hex");
    const prepared: PreparedPdf = {
      sourceKey,
      versionId,
      sha256: hash,
      title: "LABTRACE DB integration test",
      pageCount: 1,
      indexedPageCount: 1,
      documents: [{
        id: chunkId,
        text: chunkText,
        metadata: {
          title: "LABTRACE DB integration test",
          page: "1",
          source_sha256: hash,
          content_sha256: chunkHash
        }
      }]
    };

    const persisted = await persistPdfSource(prepared, "labtrace-db-test.pdf", 2048);
    createdSources.push(persisted);
    expect(persisted.storageKey).toBe(`workspaces/${persisted.workspaceId}/sources/${sourceKey}.pdf`);
    expect(await getPdfStorageKeyBySourceKey(sourceKey, persisted.workspaceId)).toBe(persisted.storageKey);
    expect(await getPdfSourceStorageInfo(sourceKey, persisted.workspaceId)).toMatchObject({
      storageKey: persisted.storageKey,
      sha256: hash,
      byteSize: 2048
    });
    const syncChunks = await getPdfChunksForMossSync(persisted.versionId, persisted.workspaceId);
    expect(syncChunks).toHaveLength(1);
    expect(syncChunks[0]).toMatchObject({
      id: chunkId,
      text: chunkText,
      metadata: { source_key: sourceKey, page: "1", source_type: "uploaded_pdf" }
    });
    await recordMossSyncResult({
      versionId: persisted.versionId,
      workspaceId: persisted.workspaceId,
      status: "synced"
    });

    const sources = await listPdfSources();
    expect(sources.some((source) =>
      source.id === sourceKey &&
      source.version === 1 &&
      source.sourceKey === sourceKey &&
      source.chunkCount === 1 &&
      source.mossSyncStatus === "synced" &&
      source.mossSyncAttempts === 1
    )).toBe(true);

    await recordMossSyncResult({
      versionId: persisted.versionId,
      workspaceId: persisted.workspaceId,
      status: "failed",
      errorCode: "MOSS_INDEX_SYNC_FAILED"
    });
    const failedSyncSources = await listPdfSources();
    expect(failedSyncSources.find((source) => source.versionId === persisted.versionId)).toMatchObject({
      mossSyncStatus: "failed",
      mossSyncAttempts: 2,
      mossSyncLastError: "MOSS_INDEX_SYNC_FAILED"
    });

    const documentSearch = await retrieveDatabaseEvidence("retrieval experiment outcome", 5);
    const documentHit = documentSearch.find((item) => item.id === chunkId);
    expect(documentHit?.metadata.source_type).toBe("uploaded_pdf");
    const verifiedDocumentHit = await verifyRetrievedEvidence(documentHit ? [documentHit] : []);
    expect(verifiedDocumentHit[0]?.metadata?.provenance_status).toBe("database_verified");

    const secondSourceKey = randomUUID();
    const secondVersionId = randomUUID();
    const secondChunkId = randomUUID();
    const secondText = "This second synthetic passage records a later revision of the same research paper.";
    const secondHash = createHash("sha256").update(secondText).digest("hex");
    const secondPrepared: PreparedPdf = {
      sourceKey: secondSourceKey,
      versionId: secondVersionId,
      sha256: "e".repeat(64),
      title: "LABTRACE DB integration test — revision two",
      pageCount: 1,
      indexedPageCount: 1,
      documents: [{
        id: secondChunkId,
        text: secondText,
        metadata: {
          title: "LABTRACE DB integration test — revision two",
          page: "2",
          source_sha256: "e".repeat(64),
          content_sha256: secondHash
        }
      }]
    };
    const persistedSecond = await persistPdfSource(
      secondPrepared,
      "labtrace-db-test-v2.pdf",
      3072,
      persisted.documentId
    );
    createdSources.push(persistedSecond);
    expect(persistedSecond.documentId).toBe(persisted.documentId);
    expect(persistedSecond.versionNumber).toBe(2);
    expect(await getPdfVersionBySourceKey(secondSourceKey)).toBe(true);

    const versionRows = await listPdfSources();
    expect(versionRows.some((source) =>
      source.id === persisted.documentId &&
      source.sourceKey === secondSourceKey &&
      source.version === 2 &&
      source.fileName === "labtrace-db-test-v2.pdf"
    )).toBe(true);

    const verified = await verifyRetrievedEvidence([
      {
        id: chunkId,
        text: prepared.documents[0]!.text,
        score: 0.91,
        metadata: { title: "Untrusted Moss title", page: "999", source_key: "forged-source-key" }
      },
      {
        id: secondChunkId,
        text: secondPrepared.documents[0]!.text,
        score: 0.89,
        metadata: { title: "Untrusted title for v2", page: "999" }
      },
      {
        id: chunkId,
        text: "This text does not match the stored source checksum and must be rejected.",
        score: 0.95,
        metadata: { title: "Tampered index passage" }
      },
      {
        id: "synthetic-demo-document",
        text: "Explicitly synthetic demo evidence.",
        score: 0.8,
        metadata: { title: "Synthetic fixture", is_synthetic: "true" }
      },
      {
        id: "unregistered-document",
        text: "This item has no trusted provenance.",
        score: 0.7,
        metadata: { title: "Unregistered source" }
      }
    ]);
    expect(verified).toHaveLength(3);
    expect(verified.find((item) => item.id === chunkId)?.metadata).toMatchObject({
      title: "LABTRACE DB integration test",
      page: "1",
      source_key: sourceKey,
      source_version: "1",
      source_document_id: persisted.documentId,
      provenance_status: "database_verified"
    });
    expect(verified.find((item) => item.id === secondChunkId)?.metadata).toMatchObject({
      title: "LABTRACE DB integration test",
      page: "2",
      source_key: secondSourceKey,
      source_version: "2",
      source_document_id: persisted.documentId,
      provenance_status: "database_verified"
    });
    expect(verified.some((item) => item.id === "unregistered-document")).toBe(false);

    const finding = await createFinding({
      statement: "The synthetic test passage records a retrieval experiment outcome.",
      status: "inconclusive",
      sourceKind: "paper",
      evidence: [{ chunkId, evidenceRole: "context", note: "Synthetic database integration test." }]
    });
    createdFindings.push(finding.id);

    const findings = await listFindings() as Array<{ id: string; evidence: Array<{ chunkId: string }> }>;
    const saved = findings.find((item) => item.id === finding.id);
    expect(saved?.evidence[0]?.chunkId).toBe(chunkId);

    const findingSearch = await retrieveDatabaseEvidence("retrieval experiment outcome", 10);
    const findingHit = findingSearch.find((item) => item.id === finding.id);
    expect(findingHit?.metadata.source_type).toBe("research_finding");
    const verifiedFinding = await verifyRetrievedEvidence(findingHit ? [findingHit] : []);
    expect(verifiedFinding[0]?.metadata).toMatchObject({
      finding_status: "inconclusive",
      source_kind: "paper",
      provenance_status: "database_verified"
    });
  });

  it("persists experiment outcomes including inconclusive", async () => {
    const title = `LABTRACE integration ${randomUUID()}`;
    const experiment = await createExperiment({
      title,
      outcomeStatus: "inconclusive",
      hypothesis: "A synthetic test hypothesis.",
      methodSummary: "A synthetic integration test method.",
      isSynthetic: true
    });
    createdExperiments.push(experiment.id);

    const experiments = await listExperiments() as Array<{ id: string; outcomeStatus: string; isSynthetic: boolean }>;
    const saved = experiments.find((item) => item.id === experiment.id);
    expect(saved).toMatchObject({ outcomeStatus: "inconclusive", isSynthetic: true });

    const experimentSearch = await retrieveDatabaseEvidence("synthetic test hypothesis", 10);
    const experimentHit = experimentSearch.find((item) => item.id === experiment.id);
    expect(experimentHit?.metadata.source_type).toBe("experiment_record");
    const verifiedExperiment = await verifyRetrievedEvidence(experimentHit ? [experimentHit] : []);
    expect(verifiedExperiment[0]?.metadata).toMatchObject({
      outcome_status: "inconclusive",
      is_synthetic: "true",
      provenance_status: "database_verified"
    });
  });

  it("records the authenticated actor on research write audit events", async () => {
    const actorId = randomUUID();
    const experiment = await createExperiment({
      title: `Audit attribution fixture ${randomUUID()}`,
      outcomeStatus: "inconclusive",
      isSynthetic: true
    }, actorId);
    createdExperiments.push(experiment.id);

    const audit = await pool!.query<{
      actor_user_id: string | null;
      created_by: string | null;
    }>(
      `SELECT ae.actor_user_id, e.created_by
       FROM audit_events ae
       JOIN experiments e ON e.id = ae.resource_id
       WHERE ae.action = 'experiment.created' AND ae.resource_id = $1
       ORDER BY ae.id DESC
       LIMIT 1`,
      [experiment.id]
    );

    expect(audit.rows[0]?.actor_user_id).toBe(actorId);
    expect(audit.rows[0]?.created_by).toBe(actorId);
  });

  it("connects graph entities within the default workspace", async () => {
    const questionName = `Synthetic question ${randomUUID()}`;
    const question = await createResearchEntity({
      entityType: "question",
      name: questionName
    });
    const method = await createResearchEntity({
      entityType: "method",
      name: `Synthetic method ${randomUUID()}`
    });
    createdEntities.push(question.id, method.id);

    const relation = await createResearchRelation({
      sourceEntityId: question.id,
      targetEntityId: method.id,
      relationType: "TESTED_BY",
      confidence: 0.9
    });

    const graph = await getResearchGraph();
    expect(graph.nodes.some((node) => (node as { id: string }).id === question.id)).toBe(true);
    expect(graph.edges.some((edge) => (edge as { sourceEntityId: string }).sourceEntityId === question.id)).toBe(true);

    const entitySearch = await retrieveDatabaseEvidence("Synthetic question", 10);
    const entityHit = entitySearch.find((item) => item.id === question.id);
    expect(entityHit?.metadata.source_type).toBe("research_entity");
    const verifiedEntity = await verifyRetrievedEvidence(entityHit ? [entityHit] : []);
    expect(verifiedEntity[0]?.metadata).toMatchObject({
      title: questionName,
      entity_type: "question",
      provenance_status: "database_verified"
    });

    const relationshipSearch = await retrieveDatabaseEvidence("Synthetic question", 10);
    const relationshipHit = relationshipSearch.find((item) => item.id === relation.id);
    expect(relationshipHit?.metadata.source_type).toBe("research_relationship");
    const verifiedRelationship = await verifyRetrievedEvidence(
      relationshipHit ? [relationshipHit] : []
    );
    expect(verifiedRelationship[0]?.metadata).toMatchObject({
      relation_type: "TESTED_BY",
      source_entity_id: question.id,
      target_entity_id: method.id,
      provenance_status: "database_verified"
    });
  });
});
