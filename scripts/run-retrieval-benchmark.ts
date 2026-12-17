import "dotenv/config";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { MossClient } from "@moss-js/moss";

interface BenchmarkQuestion {
  id: string;
  question: string;
  expectedDocumentIds: string[];
}

interface RunMetric {
  recallAt5: number;
  reciprocalRank: number;
  retrievalMs: number;
}

const ALPHA_CONFIGS = [
  { label: "keyword-only", alpha: 0 },
  { label: "hybrid", alpha: 0.65 },
  { label: "semantic-only", alpha: 1 }
] as const;
const TOP_K = 5;

function percentile(values: number[], fraction: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)];
}

function round(value: number): number {
  return Number(value.toFixed(4));
}

async function main(): Promise<void> {
  const projectId = process.env.MOSS_PROJECT_ID;
  const projectKey = process.env.MOSS_PROJECT_KEY;
  const indexName = process.env.MOSS_INDEX_NAME ?? "labtrace-research-v1";
  if (!projectId || !projectKey) {
    throw new Error("Set MOSS_PROJECT_ID and MOSS_PROJECT_KEY in your local .env.");
  }

  const queries = JSON.parse(
    await readFile(resolve(process.cwd(), "benchmark/queries.json"), "utf8")
  ) as BenchmarkQuestion[];
  if (queries.length === 0) throw new Error("Benchmark query set is empty.");

  const client = new MossClient(projectId, projectKey);
  const metrics = new Map<number, RunMetric[]>(
    ALPHA_CONFIGS.map((config) => [config.alpha, []])
  );

  try {
    await client.loadIndex(indexName);

    for (const item of queries) {
      for (const config of ALPHA_CONFIGS) {
        const started = performance.now();
        const result = await client.query(indexName, item.question, {
          topK: TOP_K,
          alpha: config.alpha
        });
        const retrievalMs = result.timeTakenInMs ?? performance.now() - started;
        const resultIds = result.docs.map((doc) => doc.id);
        const expected = new Set(item.expectedDocumentIds);
        const found = new Set(resultIds.filter((id) => expected.has(id)));
        const firstRelevantRank = resultIds.findIndex((id) => expected.has(id));
        const reciprocalRank = firstRelevantRank >= 0 ? 1 / (firstRelevantRank + 1) : 0;
        const recallAt5 = expected.size > 0 ? found.size / expected.size : 0;

        metrics.get(config.alpha)!.push({
          recallAt5,
          reciprocalRank,
          retrievalMs
        });

        console.log(JSON.stringify({
          queryId: item.id,
          mode: config.label,
          alpha: config.alpha,
          expectedDocumentIds: item.expectedDocumentIds,
          retrievedDocumentIds: resultIds,
          recallAt5: round(recallAt5),
          reciprocalRank: round(reciprocalRank),
          retrievalMs: round(retrievalMs)
        }));
      }
    }

    const summary = ALPHA_CONFIGS.map((config) => {
      const records = metrics.get(config.alpha)!;
      const n = records.length;
      return {
        mode: config.label,
        alpha: config.alpha,
        questions: n,
        topK: TOP_K,
        meanRecallAt5: round(records.reduce((sum, item) => sum + item.recallAt5, 0) / n),
        meanReciprocalRank: round(records.reduce((sum, item) => sum + item.reciprocalRank, 0) / n),
        p50RetrievalMs: round(percentile(records.map((item) => item.retrievalMs), 0.50)),
        p95RetrievalMs: round(percentile(records.map((item) => item.retrievalMs), 0.95))
      };
    });

    console.log(JSON.stringify({
      benchmark: "labtrace-synthetic-demo-v1",
      index: indexName,
      sdk: "@moss-js/moss",
      alphaDefinition: "0=keyword-only, 1=semantic-only, intermediate values blend both via RRF",
      configurations: summary,
      note: "Measured only when executed against the configured Moss project. This small synthetic smoke benchmark is not scientific generalization."
    }, null, 2));
  } finally {
    await client.close();
  }
}

main().catch((error: unknown) => {
  console.error("Retrieval benchmark failed:", error);
  process.exitCode = 1;
});
