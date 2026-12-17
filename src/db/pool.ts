import { Pool, type PoolClient } from "pg";
import { env } from "../config/env";

export const databaseConfigured = Boolean(env.DATABASE_URL);

export const pool = env.DATABASE_URL
  ? new Pool({
      connectionString: env.DATABASE_URL,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      statement_timeout: 15_000
    })
  : null;

export async function requireDatabase(): Promise<Pool> {
  if (!pool) throw new Error("DATABASE_URL is not configured. Start the PostgreSQL service and set DATABASE_URL.");
  await pool.query("SELECT 1");
  return pool;
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const db = await requireDatabase();
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function checkDatabase(): Promise<boolean> {
  if (!pool) return false;
  try {
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}
