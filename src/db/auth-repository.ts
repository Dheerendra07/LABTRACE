import { createHash, randomBytes } from "node:crypto";
import { requireDatabase, withTransaction } from "./pool";

export type WorkspaceRole = "owner" | "admin" | "researcher" | "viewer";

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  role: WorkspaceRole;
}

export interface IssuedSession {
  sessionToken: string;
  csrfToken: string;
  user: PublicUser;
  expiresAt: string;
}

export interface AuthenticatedSession {
  sessionId: string;
  user: PublicUser;
  workspaceId: string;
  csrfHash: string;
}

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash: string;
  role: WorkspaceRole;
  workspace_id: string;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function newSessionTokens(): { sessionToken: string; csrfToken: string } {
  return {
    sessionToken: randomBytes(32).toString("base64url"),
    csrfToken: randomBytes(32).toString("base64url")
  };
}

async function insertSession(
  userId: string,
  user: PublicUser,
  workspaceId: string
): Promise<IssuedSession> {
  const db = await requireDatabase();
  const tokens = newSessionTokens();
  const result = await db.query<{ id: string; expires_at: Date }>(
    `INSERT INTO user_sessions (user_id, token_hash, csrf_hash, expires_at)
     VALUES ($1, $2, $3, now() + interval '7 days')
     RETURNING id, expires_at`,
    [userId, sha256(tokens.sessionToken), sha256(tokens.csrfToken)]
  );
  const row = result.rows[0];
  if (!row) throw new Error("Unable to create an account session.");
  return {
    ...tokens,
    user: { ...user, role: user.role },
    expiresAt: row.expires_at.toISOString()
  };
}

export async function hasUsers(): Promise<boolean> {
  const db = await requireDatabase();
  const result = await db.query<{ exists: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM users WHERE is_active = TRUE) AS exists"
  );
  return result.rows[0]?.exists ?? false;
}

export async function bootstrapFirstOwner(input: {
  email: string;
  displayName: string;
  passwordHash: string;
}): Promise<IssuedSession> {
  const db = await requireDatabase();
  const tokens = newSessionTokens();

  return withTransaction(async (client) => {
    // Serializes simultaneous first-owner requests so only one can win.
    await client.query("SELECT pg_advisory_xact_lock(781237561)");
    const count = await client.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM users WHERE is_active = TRUE"
    );
    if (Number(count.rows[0]?.count ?? 0) > 0) {
      throw new Error("Owner bootstrap is already complete. Sign in with your account.");
    }

    const workspace = await client.query<{ id: string }>(
      "SELECT id FROM workspaces WHERE is_default = TRUE LIMIT 1"
    );
    const workspaceId = workspace.rows[0]?.id;
    if (!workspaceId) throw new Error("Run npm run db:migrate before creating the first owner.");

    const created = await client.query<UserRow>(
      `INSERT INTO users (email, display_name, password_hash)
       VALUES (lower($1), $2, $3)
       RETURNING id, email, display_name, password_hash,
         'owner'::text AS role, $4::uuid AS workspace_id`,
      [input.email, input.displayName, input.passwordHash, workspaceId]
    );
    const user = created.rows[0];
    if (!user) throw new Error("Unable to create owner account.");

    await client.query(
      "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
      [workspaceId, user.id]
    );

    const session = await client.query<{ id: string; expires_at: Date }>(
      `INSERT INTO user_sessions (user_id, token_hash, csrf_hash, expires_at)
       VALUES ($1, $2, $3, now() + interval '7 days')
       RETURNING id, expires_at`,
      [user.id, sha256(tokens.sessionToken), sha256(tokens.csrfToken)]
    );
    const sessionRow = session.rows[0];
    if (!sessionRow) throw new Error("Unable to create owner session.");

    return {
      ...tokens,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        role: "owner"
      },
      expiresAt: sessionRow.expires_at.toISOString()
    };
  });
}

export async function getUserByEmail(email: string): Promise<{
  id: string;
  email: string;
  displayName: string;
  passwordHash: string;
  role: WorkspaceRole;
  workspaceId: string;
} | null> {
  const db = await requireDatabase();
  const result = await db.query<UserRow>(
    `SELECT u.id, u.email, u.display_name, u.password_hash,
            wm.role, wm.workspace_id
     FROM users u
     JOIN workspace_members wm ON wm.user_id = u.id
     JOIN workspaces w ON w.id = wm.workspace_id
     WHERE lower(u.email) = lower($1)
       AND u.is_active = TRUE
       AND w.is_default = TRUE
     LIMIT 1`,
    [email]
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    passwordHash: row.password_hash,
    role: row.role,
    workspaceId: row.workspace_id
  };
}

export async function createUserSession(user: {
  id: string;
  email: string;
  displayName: string;
  role: WorkspaceRole;
  workspaceId: string;
}): Promise<IssuedSession> {
  return insertSession(
    user.id,
    {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      role: user.role
    },
    user.workspaceId
  );
}

export async function getSessionByToken(sessionToken: string): Promise<AuthenticatedSession | null> {
  const db = await requireDatabase();
  const result = await db.query<{
    session_id: string;
    csrf_hash: string;
    user_id: string;
    email: string;
    display_name: string;
    role: WorkspaceRole;
    workspace_id: string;
  }>(
    `SELECT s.id AS session_id, s.csrf_hash, u.id AS user_id,
            u.email, u.display_name, wm.role, wm.workspace_id
     FROM user_sessions s
     JOIN users u ON u.id = s.user_id
     JOIN workspace_members wm ON wm.user_id = u.id
     JOIN workspaces w ON w.id = wm.workspace_id
     WHERE s.token_hash = $1
       AND s.revoked_at IS NULL
       AND s.expires_at > now()
       AND u.is_active = TRUE
       AND w.is_default = TRUE
     LIMIT 1`,
    [sha256(sessionToken)]
  );
  const row = result.rows[0];
  if (!row) return null;

  await db.query(
    "UPDATE user_sessions SET last_seen_at = now() WHERE id = $1",
    [row.session_id]
  );

  return {
    sessionId: row.session_id,
    csrfHash: row.csrf_hash,
    workspaceId: row.workspace_id,
    user: {
      id: row.user_id,
      email: row.email,
      displayName: row.display_name,
      role: row.role
    }
  };
}

export async function revokeSession(sessionToken: string): Promise<void> {
  const db = await requireDatabase();
  await db.query(
    "UPDATE user_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL",
    [sha256(sessionToken)]
  );
}
