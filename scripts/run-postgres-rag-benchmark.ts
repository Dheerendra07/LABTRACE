import "dotenv/config";
import { Pool } from "pg";
import { performance } from "node:perf_hooks";
import { searchEvidence } from "../src/db/evidence-store";
import { pool as appPool } from "../src/db/pool";

interface BenchmarkCase {
  id: string;
  query: string;
  expected: Array<
    | { table: "experiments" | "research_entities"; title: string }
    | { table: "research_relations"; relationType: string; sourceName: string; targetName: string }
  >;
}

interface QueryMetric {
  recallAt5: number;
  reciprocalRank: number;
  latencyMs: number;
  retrieved: string[];
  expected: string[];
}

const TOP_K = 5;

const cases: BenchmarkCase[] = [
  {
    id: "DB-RAG-01",
    query: "embedding version v2 retrieve relevant passages",
    expected: [{ table: "experiments", title: "DEMO — R-14 embedding model comparison" }]
  },
  {
    id: "DB-RAG-02",
    query: "dataset version preprocessing script provenance",
    expected: [{ table: "experiments", title: "DEMO — R-18 missing provenance experiment" }]
  },
  {
    id: "DB-RAG-03",
    query: "environment versions reproduction attempt failed",
    expected: [{ table: "experiments", title: "DEMO — R-09 failed reproduction attempt" }]
  },
  {
    id: "DB-RAG-04",
    query: "hybrid semantic lexical retrieval",
    expected: [{ table: "research_entities", title: "DEMO — Hybrid semantic + lexical retrieval" }]
  },
  {
    id: "DB-RAG-05",
    query: "evidence recall",
    expected: [{ table: "research_entities", title: "DEMO — Does hybrid retrieval improve evidence recall?" }]
  },
  {
    id: "DB-RAG-06",
    query: "hybrid retrieval evaluates method",
    expected: [{
      table: "research_relations",
      relationType: "EVALUATES",
      sourceName: "DEMO — Does hybrid retrieval improve evidence recall?",
      targetName: "DEMO — Hybrid semantic + lexical retrieval"
    }]
  }
];

function percentile(values: number[], fraction: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)];
}

function round(value: number): number {
  return Number(value.toFixed(4));
}

async function resolveExpectedIds(pool: Pool, workspaceId: string, item: BenchmarkCase): Promise<string[]> {
  const ids: string[] = [];
  for (const expected of item.expected) {
    let result;
    if (expected.table === "research_relations") {
      result = await pool.query<{ id: string }>(
        `SELECT rr.id
         FROM research_relations rr
         JOIN research_entities source
           ON source.workspace_id = rr.workspace_id AND source.id = rr.source_entity_id
         JOIN research_entities target
           ON target.workspace_id = rr.workspace_id AND target.id = rr.target_entity_id
         WHERE rr.workspace_id = $1
           AND rr.relation_type = $2
           AND source.canonical_name = $3
           AND target.canonical_name = $4
         LIMIT 1`,
        [workspaceId, expected.relationType, expected.sourceName, expected.targetName]
      );
    } else {
      const table = expected.table === "experiments" ? "experiments" : "research_entities";
      const titleColumn = expected.table === "experiments" ? "title" : "canonical_name";
      result = await pool.query<{ id: string }>(
        `SELECT id FROM ${table} WHERE workspace_id = $1 AND ${titleColumn} = $2 LIMIT 1`,
        [workspaceId, expected.title]
      );
    }
    if (!result.rows[0]) {
      throw new Error(
        `Expected synthetic record is missing for ${item.id}. Run npm run seed:db-demo first.`
      );
    }
    ids.push(result.rows[0].id);
  }
  return ids;
}

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required.");

  const pool = new Pool({ connectionString, max: 2, connectionTimeoutMillis: 5000 });
  try {
    const workspaceResult = await pool.query<{ id: string }>(
      "SELECT id FROM workspaces WHERE is_default = TRUE LIMIT 1"
    );
    const workspaceId = workspaceResult.rows[0]?.id;
    if (!workspaceId) throw new Error("No default workspace exists. Run npm run db:migrate first.");

    const metrics: QueryMetric[] = [];
    for (const item of cases) {
      const expectedIds = await resolveExpectedIds(pool, workspaceId, item);
      const started = performance.now();
      const retrieved = await searchEvidence(workspaceId, item.query, 20);
      const latencyMs = performance.now() - started;
      const ranked = retrieved;
      const ids = ranked.map((record) => record.id);
      const expectedSet = new Set(expectedIds);
      const topK = ids.slice(0, TOP_K);
      const found = topK.filter((id) => expectedSet.has(id)).length;
      const firstRelevantRank = ids.findIndex((id) => expectedSet.has(id));
      const metric: QueryMetric = {
        recallAt5: expectedIds.length ? found / expectedIds.length : 0,
        reciprocalRank: firstRelevantRank >= 0 ? 1 / (firstRelevantRank + 1) : 0,
        latencyMs,
        retrieved: topK,
        expected: expectedIds
      };
      metrics.push(metric);
      console.log(JSON.stringify({
        queryId: item.id,
        query: item.query,
        expectedIds,
        retrievedTop5: topK,
        recallAt5: round(metric.recallAt5),
        reciprocalRank: round(metric.reciprocalRank),
        latencyMs: round(latencyMs),
        recordTypes: [...new Set(ranked.slice(0, TOP_K).map((record) => record.sourceType))]
      }));
    }

    const count = metrics.length;
    const misses = metrics
      .map((metric, index) => ({ metric, item: cases[index]! }))
      .filter(({ metric }) => metric.recallAt5 < 1);
    console.log(JSON.stringify({
      benchmark: "labtrace-postgres-rag-synthetic-v1",
      workspace: "default",
      questions: count,
      corpus: "seed:db-demo (synthetic only)",
      retrieval: "PostgreSQL full-text search ranked by distinctive-word coverage, over all record types",
      topK: TOP_K,
      meanRecallAt5: round(metrics.reduce((sum, value) => sum + value.recallAt5, 0) / count),
      meanReciprocalRank: round(metrics.reduce((sum, value) => sum + value.reciprocalRank, 0) / count),
      p50LatencyMs: round(percentile(metrics.map((value) => value.latencyMs), 0.50)),
      p95LatencyMs: round(percentile(metrics.map((value) => value.latencyMs), 0.95)),
      note: "This is a reproducible synthetic smoke benchmark, not a scientific performance claim. The benchmark does not call Moss or use Moss credits."
    }, null, 2));
    if (misses.length) {
      throw new Error(`Synthetic RAG smoke benchmark missed expected records: ${misses.map(({ item }) => item.id).join(", ")}`);
    }
  } finally {
    await pool.end();
    await appPool?.end();
  }
}

main().catch((error: unknown) => {
  console.error("PostgreSQL RAG benchmark failed:", error);
  process.exitCode = 1;
});
