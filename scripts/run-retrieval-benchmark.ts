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

function percentile(values: number[], fraction: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)];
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
  const client = new MossClient(projectId, projectKey);
  const topK = 5;
  const latencies: number[] = [];
  let relevantFound = 0;
  let relevantTotal = 0;
  let reciprocalRankTotal = 0;

  await client.loadIndex(indexName);

  for (const item of queries) {
    const started = performance.now();
    const result = await client.query(indexName, item.question, { topK, alpha: 0.65 });
    const elapsed = result.timeTakenInMs ?? performance.now() - started;
    latencies.push(elapsed);

    const resultIds = result.docs.map((doc) => doc.id);
    const expected = new Set(item.expectedDocumentIds);
    const found = resultIds.filter((id) => expected.has(id));
    relevantFound += new Set(found).size;
    relevantTotal += expected.size;

    const firstRelevantRank = resultIds.findIndex((id) => expected.has(id));
    const reciprocalRank = firstRelevantRank >= 0 ? 1 / (firstRelevantRank + 1) : 0;
    reciprocalRankTotal += reciprocalRank;

    console.log(JSON.stringify({
      queryId: item.id,
      expected: item.expectedDocumentIds,
      retrieved: resultIds,
      recallAt5: found.length / expected.size,
      reciprocalRank,
      retrievalMs: elapsed
    }));
  }

  console.log(JSON.stringify({
    index: indexName,
    dataset: "synthetic-demo-v1",
    questions: queries.length,
    topK,
    alpha: 0.65,
    recallAt5: relevantTotal ? relevantFound / relevantTotal : 0,
    meanReciprocalRank: queries.length ? reciprocalRankTotal / queries.length : 0,
    p50RetrievalMs: percentile(latencies, 0.50),
    p95RetrievalMs: percentile(latencies, 0.95),
    note: "These are measured only when this script is run against the configured Moss project and index."
  }, null, 2));
}

main().catch((error: unknown) => {
  console.error("Retrieval benchmark failed:", error);
  process.exitCode = 1;
});
