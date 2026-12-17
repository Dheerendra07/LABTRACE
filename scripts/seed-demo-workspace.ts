import "dotenv/config";
import { Pool } from "pg";
import { randomUUID } from "node:crypto";

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required.");

  const pool = new Pool({ connectionString, max: 2, connectionTimeoutMillis: 5000 });
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const workspace = await client.query<{ id: string }>(
      "SELECT id FROM workspaces WHERE is_default = TRUE LIMIT 1"
    );
    const workspaceId = workspace.rows[0]?.id;
    if (!workspaceId) throw new Error("Run npm run db:migrate first.");

    const records = [
      {
        key: "LABTRACE-DEMO-R14",
        title: "DEMO — R-14 embedding model comparison",
        hypothesis: "Embedding version v2 will retrieve more expected relevant passages than v1.",
        method: "Synthetic fixed-query comparison with ten illustrative questions.",
        outcome: "inconclusive",
        metrics: { illustrativeQueries: 10, synthetic: true },
        environment: { corpus: "labtrace-synthetic-demo-v1" }
      },
      {
        key: "LABTRACE-DEMO-R18",
        title: "DEMO — R-18 missing provenance experiment",
        hypothesis: "The result can be compared with previous runs.",
        method: "Illustrative run with missing dataset version and preprocessing script.",
        outcome: "inconclusive",
        metrics: { provenanceComplete: false, synthetic: true },
        environment: { corpus: "labtrace-synthetic-demo-v1" }
      },
      {
        key: "LABTRACE-DEMO-R09",
        title: "DEMO — R-09 failed reproduction attempt",
        hypothesis: "The documented run can be reproduced with matching environment versions.",
        method: "Illustrative reproduction where environment metadata did not match.",
        outcome: "failed",
        metrics: { reproductionVerified: false, synthetic: true },
        environment: { corpus: "labtrace-synthetic-demo-v1", environmentMismatch: true }
      }
    ];

    const inserted: string[] = [];
    for (const record of records) {
      const existing = await client.query<{ id: string }>(
        "SELECT id FROM experiments WHERE workspace_id=$1 AND title=$2 LIMIT 1",
        [workspaceId, record.title]
      );
      if (existing.rows[0]) {
        inserted.push(existing.rows[0].id);
        continue;
      }
      const id = randomUUID();
      await client.query(
        `INSERT INTO experiments
         (id, workspace_id, title, hypothesis, method_summary, outcome_status, metrics, environment, is_synthetic)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,TRUE)`,
        [id, workspaceId, record.title, record.hypothesis, record.method,
          record.outcome, JSON.stringify(record.metrics), JSON.stringify(record.environment)]
      );
      inserted.push(id);
    }

    const entitySpecs = [
      ["question", "DEMO — Does hybrid retrieval improve evidence recall?"],
      ["method", "DEMO — Hybrid semantic + lexical retrieval"],
      ["metric", "DEMO — Recall@5"]
    ] as const;
    const entityIds: string[] = [];

    for (const [type, name] of entitySpecs) {
      const existing = await client.query<{ id: string }>(
        "SELECT id FROM research_entities WHERE workspace_id=$1 AND canonical_name=$2 LIMIT 1",
        [workspaceId, name]
      );
      if (existing.rows[0]) {
        entityIds.push(existing.rows[0].id);
        continue;
      }
      const id = randomUUID();
      await client.query(
        "INSERT INTO research_entities (id,workspace_id,entity_type,canonical_name,attributes) VALUES ($1,$2,$3,$4,$5::jsonb)",
        [id, workspaceId, type, name, JSON.stringify({ synthetic: true, demoKey: "LABTRACE-DEMO" })]
      );
      entityIds.push(id);
    }

    const [questionId, methodId, metricId] = entityIds;
    const relationships = [
      [questionId, methodId, "EVALUATES"],
      [methodId, metricId, "MEASURED_BY"]
    ] as const;

    for (const [sourceId, targetId, relationType] of relationships) {
      await client.query(
        `INSERT INTO research_relations (id,workspace_id,source_entity_id,target_entity_id,relation_type,confidence)
         SELECT $1,$2,$3,$4,$5,0.5
         WHERE NOT EXISTS (
           SELECT 1 FROM research_relations
           WHERE workspace_id=$2 AND source_entity_id=$3 AND target_entity_id=$4 AND relation_type=$5
         )`,
        [randomUUID(), workspaceId, sourceId, targetId, relationType]
      );
    }

    await client.query(
      "INSERT INTO audit_events (workspace_id, action, resource_type, metadata) VALUES ($1,'demo.seeded','workspace',$2::jsonb)",
      [workspaceId, JSON.stringify({ key: "LABTRACE-DEMO", experimentIds: inserted, syntheticOnly: true })]
    );
    await client.query("COMMIT");

    console.log(JSON.stringify({
      status: "seeded",
      syntheticOnly: true,
      experiments: inserted.length,
      entities: entityIds.length,
      relationships: relationships.length,
      note: "These are labelled synthetic demo records, not real research observations."
    }, null, 2));
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error("Demo workspace seeding failed:", error);
  process.exitCode = 1;
});
