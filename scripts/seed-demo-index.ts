import "dotenv/config";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { MossClient, type DocumentInfo } from "@moss-js/moss";

async function main(): Promise<void> {
  const projectId = process.env.MOSS_PROJECT_ID;
  const projectKey = process.env.MOSS_PROJECT_KEY;
  const indexName = process.env.MOSS_INDEX_NAME ?? "labtrace-research-v1";

  if (!projectId || !projectKey) {
    throw new Error("Set MOSS_PROJECT_ID and MOSS_PROJECT_KEY in your local .env.");
  }

  const docsPath = resolve(process.cwd(), "benchmark/seed-documents.json");
  const documents = JSON.parse(await readFile(docsPath, "utf8")) as DocumentInfo[];
  const client = new MossClient(projectId, projectKey);

  try {
    await client.createIndex(indexName, documents);
    console.log(`Created Moss index '${indexName}' with ${documents.length} clearly labelled synthetic records.`);
  } catch (error) {
    const status = (error as { status?: number }).status;
    const message = error instanceof Error ? error.message : String(error);
    if (status !== 409 && !/already exists|index exists|conflict/i.test(message)) throw error;

    await client.addDocs(indexName, documents, { upsert: true });
    console.log(`Updated existing Moss index '${indexName}' with ${documents.length} synthetic records.`);
  }
}

main().catch((error: unknown) => {
  console.error("Demo index seeding failed:", error);
  process.exitCode = 1;
});
