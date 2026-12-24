import { randomBytes } from "node:crypto";
import { AppError } from "../lib/http";
import { sha256 } from "../lib/text";
import { database, recordActivity, withTransaction, type Db } from "./pool";

export const RESEARCH_FIELDS = ["lab", "computational", "clinical", "social", "humanities", "engineering", "general"] as const;
export type ResearchField = (typeof RESEARCH_FIELDS)[number];
export type WorkspaceRole = "owner" | "admin" | "researcher" | "viewer";

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  role: WorkspaceRole;
  workspaceId: string;
  workspaceName: string;
  /** What kind of research this is; null until someone says. Shapes wording, nothing else. */
  workspaceField: ResearchField | null;
  /** The guided example: invented content, made to be explored. */
  workspaceIsExample: boolean;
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
  csrfHash: string;
}

const MAX_FAILED_LOGINS = 8;

/** 100 random bits in an alphabet without look-alike characters. */
export function newRecoveryCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const characters = [...randomBytes(20)].map((byte) => alphabet[byte % 32]).join("");
  return characters.match(/.{4}/g)!.join("-");
}
const recoveryHash = (code: string) => sha256(code.toUpperCase().replace(/[^A-Z0-9]/g, ""));

export async function issueSession(db: Db, userId: string, workspaceId: string, deviceLabel: string | null): Promise<IssuedSession> {
  const sessionToken = randomBytes(32).toString("base64url");
  const csrfToken = randomBytes(32).toString("base64url");
  const session = await db.query<{ expires_at: Date }>(
    `INSERT INTO user_sessions (user_id, workspace_id, token_hash, csrf_hash, device_label, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + interval '7 days') RETURNING expires_at`,
    [userId, workspaceId, sha256(sessionToken), sha256(csrfToken), deviceLabel]
  );
  const user = await db.query<PublicUser>(
    `SELECT u.id, u.email, u.display_name AS "displayName", wm.role, w.id AS "workspaceId", w.name AS "workspaceName", w.field AS "workspaceField", w.is_example AS "workspaceIsExample"
     FROM users u JOIN workspace_members wm ON wm.user_id = u.id JOIN workspaces w ON w.id = wm.workspace_id
     WHERE u.id = $1 AND w.id = $2`,
    [userId, workspaceId]
  );
  return { sessionToken, csrfToken, user: user.rows[0]!, expiresAt: session.rows[0]!.expires_at.toISOString() };
}

export async function hasUsers(): Promise<boolean> {
  const result = await database().query<{ exists: boolean }>("SELECT EXISTS (SELECT 1 FROM users) AS exists");
  return result.rows[0]!.exists;
}

export async function createWorkspace(db: Db, userId: string, name: string): Promise<string> {
  const created = await db.query<{ id: string }>("INSERT INTO workspaces (name) VALUES ($1) RETURNING id", [name]);
  const workspaceId = created.rows[0]!.id;
  await db.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')", [workspaceId, userId]);
  await recordActivity(db, { workspaceId, userId }, "workspace.created", "workspace", workspaceId, { name });
  return workspaceId;
}

export const personalWorkspaceName = (displayName: string) => `${displayName.trim().split(/\s+/)[0]}’s lab`.slice(0, 160);

export async function createAccount(input: {
  email: string; displayName: string; passwordHash: string; workspaceName?: string; deviceLabel: string | null;
}): Promise<IssuedSession & { recoveryCode: string }> {
  const recoveryCode = newRecoveryCode();
  try {
    return await withTransaction(async (client) => {
      const user = await client.query<{ id: string }>(
        `INSERT INTO users (email, display_name, password_hash, recovery_hash, last_login_at)
         VALUES (lower($1), $2, $3, $4, now()) RETURNING id`,
        [input.email, input.displayName, input.passwordHash, recoveryHash(recoveryCode)]
      );
      const userId = user.rows[0]!.id;
      const workspaceId = await createWorkspace(client, userId, input.workspaceName || personalWorkspaceName(input.displayName));
      return { ...(await issueSession(client, userId, workspaceId, input.deviceLabel)), recoveryCode };
    });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      throw new AppError(409, "ACCOUNT_EXISTS", "An account already uses this email. Sign in instead.");
    }
    throw error;
  }
}

/** Joins an invited person to an existing workspace as part of creating their account. */
export async function createAccountInWorkspace(db: Db, input: {
  email: string; displayName: string; passwordHash: string; deviceLabel: string | null; workspaceId: string; role: WorkspaceRole;
}): Promise<IssuedSession & { recoveryCode: string }> {
  const recoveryCode = newRecoveryCode();
  const user = await db.query<{ id: string }>(
    "INSERT INTO users (email, display_name, password_hash, recovery_hash, last_login_at) VALUES (lower($1), $2, $3, $4, now()) RETURNING id",
    [input.email, input.displayName, input.passwordHash, recoveryHash(recoveryCode)]
  );
  const userId = user.rows[0]!.id;
  await db.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, $3)", [input.workspaceId, userId, input.role]);
  return { ...(await issueSession(db, userId, input.workspaceId, input.deviceLabel)), recoveryCode };
}

/** Operator setup: claims the pre-provisioned default workspace. */
export async function bootstrapFirstOwner(input: {
  email: string; displayName: string; passwordHash: string; deviceLabel: string | null;
}): Promise<IssuedSession & { recoveryCode: string }> {
  return withTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(781237561)");
    const existing = await client.query("SELECT 1 FROM users LIMIT 1");
    if (existing.rowCount) throw new AppError(409, "BOOTSTRAP_CLOSED", "Setup is already complete. Sign in instead.");
    const workspace = await client.query<{ id: string }>("SELECT id FROM workspaces WHERE is_default = TRUE LIMIT 1");
    const workspaceId = workspace.rows[0]?.id ?? (await client.query<{ id: string }>(
      "INSERT INTO workspaces (name, is_default) VALUES ('LABTRACE Research Workspace', TRUE) RETURNING id")).rows[0]!.id;
    return createAccountInWorkspace(client, { ...input, workspaceId, role: "owner" });
  });
}

export async function findLogin(email: string): Promise<{ id: string; passwordHash: string; locked: boolean } | null> {
  const result = await database().query<{ id: string; passwordHash: string; locked: boolean }>(
    `SELECT id, password_hash AS "passwordHash", coalesce(locked_until > now(), FALSE) AS locked
     FROM users WHERE lower(email) = lower($1) AND is_active = TRUE`,
    [email]
  );
  return result.rows[0] ?? null;
}

export async function recordFailedLogin(userId: string): Promise<void> {
  await database().query(
    `UPDATE users SET
       locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + interval '10 minutes' ELSE locked_until END,
       failed_logins = CASE WHEN failed_logins + 1 >= $2 THEN 0 ELSE failed_logins + 1 END
     WHERE id = $1`,
    [userId, MAX_FAILED_LOGINS]
  );
}

/** The workspace used most recently, or a fresh one if the person has none left. */
async function homeWorkspace(db: Db, userId: string): Promise<string> {
  const found = await db.query<{ workspace_id: string }>(
    `SELECT wm.workspace_id FROM workspace_members wm
     LEFT JOIN user_sessions s ON s.user_id = wm.user_id AND s.workspace_id = wm.workspace_id
     WHERE wm.user_id = $1 GROUP BY wm.workspace_id, wm.created_at
     ORDER BY max(s.last_seen_at) DESC NULLS LAST, wm.created_at LIMIT 1`,
    [userId]
  );
  if (found.rows[0]) return found.rows[0].workspace_id;
  const user = await db.query<{ display_name: string }>("SELECT display_name FROM users WHERE id = $1", [userId]);
  return createWorkspace(db, userId, personalWorkspaceName(user.rows[0]!.display_name));
}

export async function completeLogin(userId: string, deviceLabel: string | null): Promise<IssuedSession> {
  return withTransaction(async (client) => {
    await client.query("UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1", [userId]);
    await client.query("DELETE FROM user_sessions WHERE user_id = $1 AND expires_at < now() - interval '1 day'", [userId]);
    return issueSession(client, userId, await homeWorkspace(client, userId), deviceLabel);
  });
}

/** Resets the password, signs out every device and rotates the recovery code. */
export async function recoverAccount(input: {
  email: string; recoveryCode: string; passwordHash: string; deviceLabel: string | null;
}): Promise<IssuedSession & { recoveryCode: string }> {
  const next = newRecoveryCode();
  return withTransaction(async (client) => {
    const updated = await client.query<{ id: string }>(
      `UPDATE users SET password_hash = $3, recovery_hash = $4, failed_logins = 0, locked_until = NULL, last_login_at = now(), updated_at = now()
       WHERE lower(email) = lower($1) AND recovery_hash = $2 AND is_active = TRUE RETURNING id`,
      [input.email, recoveryHash(input.recoveryCode), input.passwordHash, recoveryHash(next)]
    );
    const userId = updated.rows[0]?.id;
    if (!userId) throw new AppError(401, "RECOVERY_FAILED", "That email and recovery code do not match.");
    await client.query("UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [userId]);
    return { ...(await issueSession(client, userId, await homeWorkspace(client, userId), input.deviceLabel)), recoveryCode: next };
  });
}

export async function getPasswordHash(userId: string): Promise<string> {
  const result = await database().query<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = $1", [userId]);
  return result.rows[0]?.password_hash ?? "";
}

/** Changes the password and signs out every other device. */
export async function changePassword(userId: string, sessionId: string, passwordHash: string): Promise<void> {
  await withTransaction(async (client) => {
    await client.query("UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1", [userId, passwordHash]);
    await client.query("UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL", [userId, sessionId]);
  });
}

export async function rotateRecoveryCode(userId: string): Promise<string> {
  const code = newRecoveryCode();
  await database().query("UPDATE users SET recovery_hash = $2, updated_at = now() WHERE id = $1", [userId, recoveryHash(code)]);
  return code;
}

export async function renameUser(userId: string, displayName: string): Promise<void> {
  await database().query("UPDATE users SET display_name = $2, updated_at = now() WHERE id = $1", [userId, displayName]);
}

export async function getSessionByToken(sessionToken: string): Promise<AuthenticatedSession | null> {
  const db = database();
  const result = await db.query<PublicUser & { sessionId: string; csrfHash: string; stale: boolean }>(
    `SELECT s.id AS "sessionId", s.csrf_hash AS "csrfHash", s.last_seen_at < now() - interval '5 minutes' AS stale,
            u.id, u.email, u.display_name AS "displayName", wm.role, w.id AS "workspaceId", w.name AS "workspaceName", w.field AS "workspaceField", w.is_example AS "workspaceIsExample"
     FROM user_sessions s
     JOIN users u ON u.id = s.user_id
     JOIN workspace_members wm ON wm.user_id = u.id
     JOIN workspaces w ON w.id = wm.workspace_id
     WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.is_active = TRUE
     ORDER BY (wm.workspace_id = s.workspace_id) DESC NULLS LAST, wm.created_at
     LIMIT 1`,
    [sha256(sessionToken)]
  );
  const row = result.rows[0];
  if (!row) return null;
  const { sessionId, csrfHash, stale, ...user } = row;
  if (stale) await db.query("UPDATE user_sessions SET last_seen_at = now() WHERE id = $1", [sessionId]);
  return { sessionId, csrfHash, user };
}

export async function listSessions(userId: string, currentSessionId: string): Promise<unknown[]> {
  const result = await database().query(
    `SELECT id, coalesce(device_label, 'Unknown device') AS device, created_at AS "createdAt", last_seen_at AS "lastSeenAt", id = $2 AS current
     FROM user_sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
     ORDER BY (id = $2) DESC, last_seen_at DESC LIMIT 50`,
    [userId, currentSessionId]
  );
  return result.rows;
}

export async function revokeSessionById(userId: string, sessionId: string): Promise<boolean> {
  const result = await database().query("UPDATE user_sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL", [sessionId, userId]);
  return Boolean(result.rowCount);
}

export async function listWorkspaces(userId: string): Promise<unknown[]> {
  const result = await database().query(
    `SELECT w.id, w.name, wm.role, w.is_example AS "isExample", (SELECT count(*)::int FROM workspace_members m WHERE m.workspace_id = w.id) AS members
     FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id WHERE wm.user_id = $1 ORDER BY wm.created_at`,
    [userId]
  );
  return result.rows;
}

export async function switchWorkspace(sessionId: string, userId: string, workspaceId: string): Promise<void> {
  const result = await database().query(
    `UPDATE user_sessions SET workspace_id = $3 WHERE id = $1 AND user_id = $2
     AND EXISTS (SELECT 1 FROM workspace_members WHERE user_id = $2 AND workspace_id = $3)`,
    [sessionId, userId, workspaceId]
  );
  if (!result.rowCount) throw new AppError(404, "NOT_FOUND", "You are not a member of that workspace.");
}

/** Makes a workspace, within the limit per person, and opens it on this device. */
export async function openNewWorkspace(client: Db, sessionId: string, userId: string, name: string): Promise<string> {
  const owned = await client.query<{ count: number }>("SELECT count(*)::int AS count FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = $1 AND m.role = 'owner' AND NOT w.is_example", [userId]);
  if (owned.rows[0]!.count >= 10) throw new AppError(409, "WORKSPACE_LIMIT", "You can own up to 10 workspaces.");
  const id = await createWorkspace(client, userId, name);
  await client.query("UPDATE user_sessions SET workspace_id = $2 WHERE id = $1", [sessionId, id]);
  return id;
}

export const addWorkspace = (sessionId: string, userId: string, name: string): Promise<string> =>
  withTransaction((client) => openNewWorkspace(client, sessionId, userId, name));

export async function setWorkspaceField(workspaceId: string, field: ResearchField): Promise<void> {
  await database().query("UPDATE workspaces SET field = $2, updated_at = now() WHERE id = $1", [workspaceId, field]);
}

export async function renameWorkspace(workspaceId: string, userId: string, name: string): Promise<void> {
  await withTransaction(async (client) => {
    await client.query("UPDATE workspaces SET name = $2, updated_at = now() WHERE id = $1", [workspaceId, name]);
    await recordActivity(client, { workspaceId, userId }, "workspace.renamed", "workspace", workspaceId, { name });
  });
}

/** Removes someone (or lets them leave) and gives them a home if it was their last workspace. */
export async function removeMember(workspaceId: string, userId: string, actorId: string): Promise<void> {
  await withTransaction(async (client) => {
    const removed = await client.query(
      "DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 AND role <> 'owner'", [workspaceId, userId]
    );
    if (!removed.rowCount) throw new AppError(409, "CANNOT_REMOVE_MEMBER", "The workspace owner cannot be removed, or that person is not a member.");
    await client.query("UPDATE user_sessions SET workspace_id = NULL WHERE user_id = $1 AND workspace_id = $2", [userId, workspaceId]);
    await homeWorkspace(client, userId);
    await recordActivity(client, { workspaceId, userId: actorId }, actorId === userId ? "member.left" : "member.removed", "user", userId);
  });
}

export async function findExampleWorkspace(userId: string, db: Db = database()): Promise<string | null> {
  const found = await db.query<{ id: string }>(
    "SELECT w.id FROM workspaces w JOIN workspace_members m ON m.workspace_id = w.id WHERE m.user_id = $1 AND m.role = 'owner' AND w.is_example LIMIT 1", [userId]);
  return found.rows[0]?.id ?? null;
}

export async function createExampleWorkspace(userId: string): Promise<{ id: string; fresh: boolean }> {
  return withTransaction(async (client) => {
    // A double tap must not make two.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 7003))", [userId]);
    const existing = await findExampleWorkspace(userId, client);
    if (existing) return { id: existing, fresh: false };
    const id = await createWorkspace(client, userId, "Example: naps and memory");
    await client.query("UPDATE workspaces SET is_example = TRUE, field = 'social' WHERE id = $1", [id]);
    return { id, fresh: true };
  });
}

export const openWorkspace = async (sessionId: string, workspaceId: string): Promise<void> => {
  await database().query("UPDATE user_sessions SET workspace_id = $2 WHERE id = $1", [sessionId, workspaceId]);
};

async function eraseWorkspaces(db: Db, ids: string[]): Promise<void> {
  // Relation evidence is ON DELETE RESTRICT, so clear it before the cascade.
  await db.query("UPDATE research_relations SET evidence_chunk_id = NULL WHERE workspace_id = ANY($1::uuid[])", [ids]);
  await db.query("DELETE FROM workspaces WHERE id = ANY($1::uuid[])", [ids]);
}
export const deleteWorkspaceById = (id: string): Promise<void> => withTransaction((client) => eraseWorkspaces(client, [id]));

/** Erases a workspace nobody else uses, and leaves its owner somewhere to be. */
export async function deleteWorkspace(workspaceId: string, userId: string): Promise<void> {
  await withTransaction(async (client) => {
    await client.query("SELECT 1 FROM workspaces WHERE id = $1 FOR UPDATE", [workspaceId]);
    const others = await client.query("SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND user_id <> $2 LIMIT 1", [workspaceId, userId]);
    if (others.rowCount) throw new AppError(409, "WORKSPACE_HAS_MEMBERS", "Other people still use this workspace. Make one of them the owner, or remove them first.");
    await eraseWorkspaces(client, [workspaceId]);
    await homeWorkspace(client, userId);
  });
}

/** Hands a workspace to another member. The previous owner stays on as an admin. */
export async function transferOwnership(workspaceId: string, fromId: string, toId: string): Promise<void> {
  await withTransaction(async (client) => {
    await client.query("SELECT 1 FROM workspaces WHERE id = $1 FOR UPDATE", [workspaceId]);
    const roles = await client.query<{ user_id: string; role: WorkspaceRole }>(
      "SELECT user_id, role FROM workspace_members WHERE workspace_id = $1 AND user_id = ANY($2::uuid[]) FOR UPDATE", [workspaceId, [fromId, toId]]);
    const roleOf = (id: string) => roles.rows.find((row) => row.user_id === id)?.role;
    const was = roleOf(toId);
    if (!was || fromId === toId) throw new AppError(404, "NOT_FOUND", "Choose another member of this workspace.");
    if (roleOf(fromId) !== "owner") throw new AppError(403, "OWNER_ROLE_REQUIRED", "Only the workspace owner can do this.");
    await client.query("UPDATE workspace_members SET role = 'admin' WHERE workspace_id = $1 AND user_id = $2", [workspaceId, fromId]);
    await client.query("UPDATE workspace_members SET role = 'owner' WHERE workspace_id = $1 AND user_id = $2", [workspaceId, toId]);
    await recordActivity(client, { workspaceId, userId: fromId }, "member.role_changed", "user", toId, { from: was, to: "owner" });
  });
}

/** Permanently deletes the account and every workspace only this person uses. */
export async function deleteAccount(userId: string): Promise<void> {
  await withTransaction(async (client) => {
    const shared = await client.query<{ name: string }>(
      `SELECT w.name FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id
       WHERE wm.user_id = $1 AND wm.role = 'owner'
         AND EXISTS (SELECT 1 FROM workspace_members o WHERE o.workspace_id = w.id AND o.user_id <> $1) LIMIT 1`,
      [userId]
    );
    if (shared.rows[0]) {
      throw new AppError(409, "WORKSPACE_HAS_MEMBERS", `Other people still use “${shared.rows[0].name}”. Make one of them the owner, or remove them, before deleting your account.`);
    }
    const owned = await client.query<{ id: string }>("SELECT workspace_id AS id FROM workspace_members WHERE user_id = $1 AND role = 'owner'", [userId]);
    await eraseWorkspaces(client, owned.rows.map((row) => row.id));
    await client.query("DELETE FROM users WHERE id = $1", [userId]);
  });
}

export async function revokeSession(sessionToken: string): Promise<void> {
  await database().query("UPDATE user_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL", [sha256(sessionToken)]);
}
