import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Client } from "pg";

/**
 * Applies pending migrations. Safe to run on every start and from several
 * instances at once: an advisory lock lets one run while the others wait.
 */
export async function runMigrations(connectionString: string, log: (line: string) => void = console.log): Promise<number> {
  const client = new Client({ connectionString, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock(781237560)");
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");
    const folder = resolve(process.cwd(), "database/migrations");
    const files = (await readdir(folder)).filter((name) => /^\d+_[a-z0-9_-]+\.sql$/i.test(name)).sort();
    const done = new Set((await client.query<{ version: string }>("SELECT version FROM schema_migrations")).rows.map((row) => row.version));
    let applied = 0;
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(join(folder, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations(version) VALUES ($1)", [file]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
      applied += 1;
      log(`Applied migration ${file}`);
    }
    return applied;
  } finally {
    await client.end();
  }
}
