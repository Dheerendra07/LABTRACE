import { createHash, randomBytes } from "node:crypto";
import type { IssuedSession, WorkspaceRole } from "./auth-repository";
import { requireDatabase, withTransaction } from "./pool";

export type InvitationRole = "admin" | "researcher" | "viewer";

export interface IssuedWorkspaceInvitation {
  id: string;
  token: string;
  email: string;
  role: InvitationRole;
  expiresAt: string;
}

export interface WorkspaceMemberSummary {
  id: string;
  email: string;
  displayName: string;
  role: WorkspaceRole;
  joinedAt: string;
}

export interface WorkspaceInvitationSummary {
  id: string;
  email: string;
  role: InvitationRole;
  createdAt: string;
  expiresAt: string;
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export async function createWorkspaceInvitation(input: {
  workspaceId: string;
  actorUserId: string;
  email: string;
  role: InvitationRole;
}): Promise<IssuedWorkspaceInvitation> {
  const token = randomBytes(32).toString("base64url");
  const email = input.email.trim().toLowerCase();

  return withTransaction(async (client) => {
    const existing = await client.query(
      `SELECT u.id FROM users u
       JOIN workspace_members wm ON wm.user_id = u.id
       WHERE lower(u.email) = $1 AND wm.workspace_id = $2 AND u.is_active = TRUE
       LIMIT 1`,
      [email, input.workspaceId]
    );
    if (existing.rows[0]) {
      throw new Error("This email already has a workspace account. Change the member role instead.");
    }

    await client.query(
      `UPDATE workspace_invitations
       SET revoked_at = now()
       WHERE workspace_id = $1 AND lower(email) = $2
         AND accepted_at IS NULL AND revoked_at IS NULL`,
      [input.workspaceId, email]
    );

    const result = await client.query<{ id: string; expires_at: Date }>(
      `INSERT INTO workspace_invitations
       (workspace_id, email, role, token_hash, created_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + interval '72 hours')
       RETURNING id, expires_at`,
      [input.workspaceId, email, input.role, sha256(token), input.actorUserId]
    );
    const row = result.rows[0];
    if (!row) throw new Error("Unable to create the workspace invitation.");

    await client.query(
      `INSERT INTO audit_events (workspace_id, actor_user_id, action, resource_type, resource_id, metadata)
       VALUES ($1, $2, 'member.invited', 'workspace_invitation', $3, $4::jsonb)`,
      [input.workspaceId, input.actorUserId, row.id, JSON.stringify({ email, role: input.role })]
    );

    return {
      id: row.id,
      token,
      email,
      role: input.role,
      expiresAt: row.expires_at.toISOString()
    };
  });
}

export async function previewWorkspaceInvitation(token: string): Promise<{
  email: string;
  role: InvitationRole;
  expiresAt: string;
} | null> {
  const db = await requireDatabase();
  const result = await db.query<{ email: string; role: InvitationRole; expires_at: Date }>(
    `SELECT i.email, i.role, i.expires_at
     FROM workspace_invitations i
     JOIN workspaces w ON w.id = i.workspace_id
     WHERE i.token_hash = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL
       AND i.expires_at > now() AND w.is_default = TRUE
     LIMIT 1`,
    [sha256(token)]
  );
  const row = result.rows[0];
  return row ? { email: row.email, role: row.role, expiresAt: row.expires_at.toISOString() } : null;
}

export async function acceptWorkspaceInvitation(input: {
  token: string;
  displayName: string;
  passwordHash: string;
}): Promise<IssuedSession> {
  const tokens = {
    sessionToken: randomBytes(32).toString("base64url"),
    csrfToken: randomBytes(32).toString("base64url")
  };

  return withTransaction(async (client) => {
    const found = await client.query<{
      id: string; workspace_id: string; email: string; role: InvitationRole;
    }>(
      `SELECT i.id, i.workspace_id, i.email, i.role
       FROM workspace_invitations i
       JOIN workspaces w ON w.id = i.workspace_id
       WHERE i.token_hash = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL
         AND i.expires_at > now() AND w.is_default = TRUE
       FOR UPDATE OF i`,
      [sha256(input.token)]
    );
    const invite = found.rows[0];
    if (!invite) throw new Error("This invitation link is invalid, expired, or already used.");

    const existing = await client.query(
      "SELECT id FROM users WHERE lower(email) = lower($1) LIMIT 1",
      [invite.email]
    );
    if (existing.rows[0]) {
      throw new Error("An account already exists for this email. Ask the workspace owner to update its membership.");
    }

    const created = await client.query<{ id: string; email: string; display_name: string }>(
      `INSERT INTO users (email, display_name, password_hash)
       VALUES (lower($1), $2, $3) RETURNING id, email, display_name`,
      [invite.email, input.displayName, input.passwordHash]
    );
    const user = created.rows[0];
    if (!user) throw new Error("Unable to create the invited account.");

    await client.query(
      "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, $3)",
      [invite.workspace_id, user.id, invite.role]
    );
    const session = await client.query<{ expires_at: Date }>(
      `INSERT INTO user_sessions (user_id, token_hash, csrf_hash, expires_at)
       VALUES ($1, $2, $3, now() + interval '7 days') RETURNING expires_at`,
      [user.id, sha256(tokens.sessionToken), sha256(tokens.csrfToken)]
    );
    const row = session.rows[0];
    if (!row) throw new Error("Unable to create collaborator session.");

    await client.query(
      "UPDATE workspace_invitations SET accepted_at = now(), accepted_by = $2 WHERE id = $1",
      [invite.id, user.id]
    );
    await client.query(
      `INSERT INTO audit_events (workspace_id, actor_user_id, action, resource_type, resource_id, metadata)
       VALUES ($1, $2, 'member.joined', 'user', $2, $3::jsonb)`,
      [invite.workspace_id, user.id, JSON.stringify({ invitationId: invite.id, role: invite.role })]
    );

    return {
      ...tokens,
      user: { id: user.id, email: user.email, displayName: user.display_name, role: invite.role },
      expiresAt: row.expires_at.toISOString()
    };
  });
}

export async function listWorkspaceMembers(workspaceId: string): Promise<WorkspaceMemberSummary[]> {
  const db = await requireDatabase();
  const result = await db.query<{
    id: string; email: string; display_name: string; role: WorkspaceRole; created_at: Date;
  }>(
    `SELECT u.id, u.email, u.display_name, wm.role, u.created_at
     FROM workspace_members wm JOIN users u ON u.id = wm.user_id
     WHERE wm.workspace_id = $1 AND u.is_active = TRUE
     ORDER BY CASE wm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'researcher' THEN 2 ELSE 3 END,
              u.created_at ASC`,
    [workspaceId]
  );
  return result.rows.map((row) => ({
    id: row.id, email: row.email, displayName: row.display_name,
    role: row.role, joinedAt: row.created_at.toISOString()
  }));
}

export async function listWorkspaceInvitations(workspaceId: string): Promise<WorkspaceInvitationSummary[]> {
  const db = await requireDatabase();
  const result = await db.query<{
    id: string; email: string; role: InvitationRole; created_at: Date; expires_at: Date;
  }>(
    `SELECT id, email, role, created_at, expires_at
     FROM workspace_invitations
     WHERE workspace_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
     ORDER BY created_at DESC LIMIT 100`,
    [workspaceId]
  );
  return result.rows.map((row) => ({
    id: row.id, email: row.email, role: row.role,
    createdAt: row.created_at.toISOString(), expiresAt: row.expires_at.toISOString()
  }));
}

export async function revokeWorkspaceInvitation(input: {
  invitationId: string; workspaceId: string; actorUserId: string;
}): Promise<boolean> {
  return withTransaction(async (client) => {
    const result = await client.query(
      `UPDATE workspace_invitations SET revoked_at = now()
       WHERE id = $1 AND workspace_id = $2
         AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
       RETURNING id`,
      [input.invitationId, input.workspaceId]
    );
    if (!result.rows[0]) return false;
    await client.query(
      `INSERT INTO audit_events (workspace_id, actor_user_id, action, resource_type, resource_id, metadata)
       VALUES ($1, $2, 'member.invitation_revoked', 'workspace_invitation', $3, '{}'::jsonb)`,
      [input.workspaceId, input.actorUserId, input.invitationId]
    );
    return true;
  });
}

export async function updateWorkspaceMemberRole(input: {
  userId: string; workspaceId: string; role: "admin" | "researcher" | "viewer"; actorUserId: string;
}): Promise<boolean> {
  return withTransaction(async (client) => {
    const member = await client.query<{ role: WorkspaceRole }>(
      "SELECT role FROM workspace_members WHERE user_id = $1 AND workspace_id = $2 FOR UPDATE",
      [input.userId, input.workspaceId]
    );
    const currentRole = member.rows[0]?.role;
    if (!currentRole || currentRole === "owner") return false;

    await client.query(
      "UPDATE workspace_members SET role = $3 WHERE user_id = $1 AND workspace_id = $2",
      [input.userId, input.workspaceId, input.role]
    );
    await client.query(
      `INSERT INTO audit_events (workspace_id, actor_user_id, action, resource_type, resource_id, metadata)
       VALUES ($1, $2, 'member.role_changed', 'user', $3, $4::jsonb)`,
      [input.workspaceId, input.actorUserId, input.userId, JSON.stringify({ from: currentRole, to: input.role })]
    );
    return true;
  });
}
