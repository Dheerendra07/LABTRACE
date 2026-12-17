import "dotenv/config";
import { performance } from "node:perf_hooks";
import { MossClient, MossInference, type DocumentInfo } from "@moss-js/moss";

async function main(): Promise<void> {
  const projectId = process.env.MOSS_PROJECT_ID;
  const projectKey = process.env.MOSS_PROJECT_KEY;
  const indexName = process.env.MOSS_SMOKE_INDEX_NAME ?? "labtrace-smoke-test";
  const model = process.env.MOSS_MODEL ?? "moss/fastlane-1";

  if (!projectId || !projectKey) {
    throw new Error("MOSS_PROJECT_ID and MOSS_PROJECT_KEY must be configured in the trusted environment.");
  }

  const sourceId = "labtrace-smoke-reproducibility-001";
  const text = [
    "LABTRACE SMOKE TEST — SYNTHETIC RECORD, NOT A REAL SCIENTIFIC FINDING.",
    "A reproducible retrieval experiment must record the dataset identifier and version, preprocessing steps, split, embedding model version, chunking configuration, index settings and expected evidence IDs.",
    "The purpose of this record is to verify the configured Moss indexing, retrieval and inference connection."
  ].join(" ");

  const document: DocumentInfo = {
    id: sourceId,
    text,
    metadata: {
      title: "LABTRACE Moss connectivity check",
      page: "1",
      is_synthetic: "true",
      source_type: "smoke_test"
    }
  };

  const retrievalClient = new MossClient(projectId, projectKey);
  const inferenceClient = new MossInference(projectId, projectKey);

  try {
    let indexCreated = false;
    try {
      await retrievalClient.createIndex(indexName, [document]);
      indexCreated = true;
    } catch (error) {
      const candidate = error as { status?: number; message?: string };
      const message = candidate.message ?? "";
      if (candidate.status !== 409 && !/already exists|index exists|conflict/i.test(message)) {
        throw error;
      }
      await retrievalClient.addDocs(indexName, [document], { upsert: true });
    }

    await retrievalClient.loadIndex(indexName);
    const query = "What dataset version and preprocessing details should a reproducible retrieval experiment record?";
    const retrievalStarted = performance.now();
    const result = await retrievalClient.query(indexName, query, { topK: 3, alpha: 0.65 });
    const retrievalMs = result.timeTakenInMs ?? performance.now() - retrievalStarted;
    const matched = result.docs.some((item) => item.id === sourceId);

    if (!matched) {
      throw new Error("Moss indexing completed, but the synthetic smoke-test document was not found in retrieval.");
    }

    const evidence = result.docs.map((item, index) =>
      `[E${index + 1}] ${item.text}`
    ).join("\n\n");
    const inferenceStarted = performance.now();
    const response = await inferenceClient.responses.create({
      model,
      instructions: [
        "You are checking a synthetic software integration fixture.",
        "Answer only from the supplied evidence.",
        "Mention that this is a synthetic test record and do not present it as real research."
      ].join(" "),
      input: `Question: ${query}\n\nEvidence:\n${evidence}\n\nGive a concise answer and cite the evidence label.`,
      max_output_tokens: 120
    }, { timeout: 45_000 });
    const inferenceMs = performance.now() - inferenceStarted;
    const answer = response.output_text?.trim() ?? "";

    if (!answer) throw new Error("Moss inference returned an empty response.");

    console.log(JSON.stringify({
      status: "passed",
      indexName,
      model,
      indexCreated,
      retrievedDocuments: result.docs.length,
      expectedDocumentFound: matched,
      retrievalMs: Number(retrievalMs.toFixed(1)),
      inferenceMs: Number(inferenceMs.toFixed(1)),
      requestId: response.requestId ?? null,
      usage: response.usage ?? null,
      answer
    }, null, 2));
  } finally {
    await retrievalClient.close();
  }
}

main().catch((error: unknown) => {
  console.error("Moss smoke test failed:", error instanceof Error ? error.message : "Unknown error");
  process.exitCode = 1;
});
