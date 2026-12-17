import "dotenv/config";
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Pool } from "pg";

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required to run migrations.");

  const pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 5000 });
  const client = await pool.connect();

  try {
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");

    const folder = resolve(process.cwd(), "database/migrations");
    const files = (await readdir(folder)).filter((name) => /^\d+_[a-z0-9_-]+\.sql$/i.test(name)).sort();

    for (const file of files) {
      const exists = await client.query("SELECT 1 FROM schema_migrations WHERE version = $1", [file]);
      if (exists.rowCount) {
        console.log(`Already applied: ${file}`);
        continue;
      }

      const sql = await readFile(join(folder, file), "utf8");
      console.log(`Applying: ${file}`);
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations(version) VALUES ($1)", [file]);
        await client.query("COMMIT");
        console.log(`Applied: ${file}`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
    const workspaceName = process.env.LABTRACE_WORKSPACE_NAME?.trim();
    if (workspaceName) {
      await client.query("UPDATE workspaces SET name = $1, updated_at = now() WHERE is_default = TRUE", [workspaceName]);
    }
    console.log("Database migrations complete.");
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error("Database migration failed:", error);
  process.exitCode = 1;
});
