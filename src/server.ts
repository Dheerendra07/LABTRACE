import { app } from "./app";
import { env } from "./config/env";
import { runMigrations } from "./db/migrations";
import { pool } from "./db/pool";
import { watchPapers } from "./services/paper-watch";
import { keepTidy } from "./services/upkeep";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Migrations run here, not only in the container command, so a hosting
 * start-command override cannot leave the app running on an empty database.
 */
async function prepareDatabase(connectionString: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await runMigrations(connectionString);
      return;
    } catch (error) {
      const transient = /ECONN|ENOTFOUND|EAI_AGAIN|timeout|terminated|starting up|57P0/i.test(`${(error as { code?: string }).code ?? ""} ${String(error)}`);
      if (!transient || attempt >= 6) throw error;
      console.error(`Database not ready (attempt ${attempt}); retrying.`);
      await wait(attempt * 2_000);
    }
  }
}

async function main(): Promise<void> {
  if (env.DATABASE_URL) { await prepareDatabase(env.DATABASE_URL); watchPapers(); keepTidy(); }
  else console.error("DATABASE_URL is not set: accounts and research are unavailable until it is.");

  const server = app.listen(env.PORT, () => console.log(`LABTRACE listening on port ${env.PORT}`));
  const shutdown = (signal: string) => {
    console.log(`${signal} received; shutting down gracefully`);
    setTimeout(() => process.exit(1), 20_000).unref();
    server.close(() => { void (pool?.end() ?? Promise.resolve()).finally(() => process.exit(0)); });
    server.closeIdleConnections();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((error: unknown) => {
  console.error("LABTRACE could not start:", error);
  process.exit(1);
});
