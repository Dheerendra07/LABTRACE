import { randomBytes } from "node:crypto";
import { AppError } from "../lib/http";
import { sha256 } from "../lib/text";
import { createAccountInWorkspace, type IssuedSession, type WorkspaceRole } from "./auth-repository";
import { database, recordActivity, withTransaction, type Db } from "./pool";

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
      throw new AppError(409, "ALREADY_MEMBER", "This person is already a member. Change their role instead.");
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

interface PendingInvitation {
  id: string;
  workspaceId: string;
  workspaceName: string;
  email: string;
  role: InvitationRole;
  expiresAt: Date;
  invitedBy: string;
  accountExists: boolean;
}

async function findPending(db: Db, token: string, lock = false): Promise<PendingInvitation | null> {
  const result = await db.query<PendingInvitation>(
    `SELECT i.id, i.workspace_id AS "workspaceId", w.name AS "workspaceName", i.email, i.role, i.expires_at AS "expiresAt",
            inviter.display_name AS "invitedBy",
            EXISTS (SELECT 1 FROM users u WHERE lower(u.email) = lower(i.email)) AS "accountExists"
     FROM workspace_invitations i
     JOIN workspaces w ON w.id = i.workspace_id
     JOIN users inviter ON inviter.id = i.created_by
     WHERE i.token_hash = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
     ${lock ? "FOR UPDATE OF i" : ""}`,
    [sha256(token)]
  );
  return result.rows[0] ?? null;
}

const invitationGone = () => new AppError(409, "INVITATION_UNAVAILABLE", "This invitation is invalid, expired or already used.");

export async function previewWorkspaceInvitation(token: string): Promise<Omit<PendingInvitation, "id" | "workspaceId"> | null> {
  const found = await findPending(database(), token);
  if (!found) return null;
  const { id: _id, workspaceId: _workspaceId, ...preview } = found;
  return preview;
}

async function markAccepted(db: Db, invite: PendingInvitation, userId: string): Promise<void> {
  await db.query("UPDATE workspace_invitations SET accepted_at = now(), accepted_by = $2 WHERE id = $1", [invite.id, userId]);
  await recordActivity(db, { workspaceId: invite.workspaceId, userId }, "member.joined", "user", userId, { invitationId: invite.id, role: invite.role });
}

/** For someone new: creates the account directly inside the inviting workspace. */
export async function acceptWorkspaceInvitation(input: {
  token: string; displayName: string; passwordHash: string; deviceLabel: string | null;
}): Promise<IssuedSession & { recoveryCode: string }> {
  return withTransaction(async (client) => {
    const invite = await findPending(client, input.token, true);
    if (!invite) throw invitationGone();
    if (invite.accountExists) throw new AppError(409, "ACCOUNT_EXISTS", "You already have an account. Sign in, then open this link again.");
    const issued = await createAccountInWorkspace(client, { ...input, email: invite.email, workspaceId: invite.workspaceId, role: invite.role });
    await markAccepted(client, invite, issued.user.id);
    return issued;
  });
}

/** For someone already signed in with the invited email. */
export async function joinWorkspace(input: { token: string; userId: string; email: string; sessionId: string }): Promise<string> {
  return withTransaction(async (client) => {
    const invite = await findPending(client, input.token, true);
    if (!invite) throw invitationGone();
    if (invite.email.toLowerCase() !== input.email.toLowerCase()) {
      throw new AppError(403, "INVITATION_FOR_ANOTHER_EMAIL", `This invitation is for ${invite.email}. Sign in with that account to accept it.`);
    }
    await client.query(
      "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [invite.workspaceId, input.userId, invite.role]
    );
    await client.query("UPDATE user_sessions SET workspace_id = $2 WHERE id = $1", [input.sessionId, invite.workspaceId]);
    await markAccepted(client, invite, input.userId);
    return invite.workspaceName;
  });
}

export async function listWorkspaceMembers(workspaceId: string): Promise<WorkspaceMemberSummary[]> {
  const db = database();
  const result = await db.query<{
    id: string; email: string; display_name: string; role: WorkspaceRole; created_at: Date;
  }>(
    `SELECT u.id, u.email, u.display_name, wm.role, wm.created_at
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
  const db = database();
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
