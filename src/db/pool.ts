import { Pool, type PoolClient } from "pg";
import { env } from "../config/env";

export type Db = Pick<PoolClient, "query">;

/** Who is acting, and in which workspace. Every data function takes one. */
export interface Scope {
  workspaceId: string;
  userId: string | null;
}

export const databaseConfigured = Boolean(env.DATABASE_URL);
export const pool = env.DATABASE_URL
  ? new Pool({
      connectionString: env.DATABASE_URL,
      max: env.DATABASE_POOL_MAX,
      idleTimeoutMillis: env.DATABASE_POOL_IDLE_TIMEOUT_MS,
      connectionTimeoutMillis: env.DATABASE_POOL_CONNECTION_TIMEOUT_MS,
      statement_timeout: env.DATABASE_POOL_STATEMENT_TIMEOUT_MS
    })
  : null;

// Without a listener, a dropped idle connection (a routine managed-database
// restart) would crash the whole process.
pool?.on("error", (error) => {
  console.error(JSON.stringify({ level: "error", event: "db.idle_client_error", message: error.message }));
});

export function database(): Pool {
  if (!pool) throw new Error("DATABASE_URL is not configured.");
  return pool;
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await database().connect();
  let broken: Error | undefined;
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch((rollbackError: Error) => { broken = rollbackError; });
    throw error;
  } finally {
    client.release(broken);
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

/** Appends to the workspace's hash-chained log. The database computes the chain. */
export async function recordActivity(
  db: Db, scope: Scope, action: string, resourceType: string, resourceId: string | null, metadata: Record<string, unknown> = {}
): Promise<void> {
  await db.query(
    `INSERT INTO audit_events (workspace_id, actor_user_id, action, resource_type, resource_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [scope.workspaceId, scope.userId, action, resourceType, resourceId, JSON.stringify(metadata)]
  );
}
