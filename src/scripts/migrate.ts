import "dotenv/config";
import { runMigrations } from "../db/migrations";

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required to run migrations.");
  const applied = await runMigrations(connectionString);
  console.log(`Database migrations complete (${applied} applied).`);
}

main().catch((error: unknown) => {
  console.error("Database migration failed:", error);
  process.exitCode = 1;
});
