import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { env } from "../config/env";
import { bootstrapFirstOwner, createUserSession, getUserByEmail, hasUsers, revokeSession } from "../db/auth-repository";
import { acceptWorkspaceInvitation, createWorkspaceInvitation, listWorkspaceInvitations, listWorkspaceMembers, previewWorkspaceInvitation, revokeWorkspaceInvitation, updateWorkspaceMemberRole } from "../db/invitation-repository";
import { authRateLimiter, invitationRateLimiter } from "../middleware/rate-limit";
import { hashPassword, verifyPassword } from "../auth/password";
import {
  CSRF_COOKIE,
  getCookieValue,
  isSameOrigin,
  requireAdminToken,
  requireAdminOrOwnerRole,
  requireOwnerRole,
  requireSession,
  type LabtracePrincipal,
  SESSION_COOKIE
} from "../middleware/auth";

export const authRouter = Router();

const credentialsSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(12).max(128)
}).strict();

const bootstrapSchema = credentialsSchema.extend({
  displayName: z.string().trim().min(2).max(100)
}).strict();

const secureCookies = (req: Request) => req.secure;
const cookieOptions = (req: Request) => ({
  secure: secureCookies(req),
  sameSite: "strict" as const,
  path: "/"
});

function setSessionCookies(req: Request, res: Response, issued: {
  sessionToken: string;
  csrfToken: string;
}): void {
  res.cookie(SESSION_COOKIE, issued.sessionToken, {
    ...cookieOptions(req),
    httpOnly: true,
    maxAge: 7 * 24 * 60 * 60 * 1000
  });
  res.cookie(CSRF_COOKIE, issued.csrfToken, {
    ...cookieOptions(req),
    httpOnly: false,
    maxAge: 7 * 24 * 60 * 60 * 1000
  });
}

function clearSessionCookies(req: Request, res: Response): void {
  res.clearCookie(SESSION_COOKIE, { ...cookieOptions(req), httpOnly: true });
  res.clearCookie(CSRF_COOKIE, { ...cookieOptions(req), httpOnly: false });
}

function validateSameOrigin(req: Request, res: Response): boolean {
  if (isSameOrigin(req)) return true;
  res.status(403).json({
    error: { code: "CROSS_ORIGIN_REQUEST", message: "Cross-origin authentication requests are not allowed." }
  });
  return false;
}

authRouter.get("/status", async (_req, res) => {
  try {
    const bootstrapRequired = !(await hasUsers());
    res.json({
      bootstrapRequired,
      sessionDays: 7,
      passwordMinimumLength: 12
    });
  } catch {
    res.status(503).json({
      error: { code: "AUTH_STATUS_UNAVAILABLE", message: "Authentication database is not ready." }
    });
  }
});

authRouter.post("/bootstrap", authRateLimiter, requireAdminToken, async (req, res) => {
  const parsed = bootstrapSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid owner account details." }
    });
    return;
  }

  try {
    const issued = await bootstrapFirstOwner({
      email: parsed.data.email.toLowerCase(),
      displayName: parsed.data.displayName,
      passwordHash: await hashPassword(parsed.data.password)
    });
    setSessionCookies(req, res, issued);
    res.status(201).json({
      status: "owner_created",
      user: issued.user,
      expiresAt: issued.expiresAt
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Owner bootstrap failed.";
    const closed = /already complete/i.test(message);
    res.status(closed ? 409 : 503).json({
      error: {
        code: closed ? "BOOTSTRAP_CLOSED" : "BOOTSTRAP_FAILED",
        message: closed ? "Owner bootstrap is already complete. Sign in instead." : message
      }
    });
  }
});

authRouter.post("/login", authRateLimiter, async (req, res) => {
  if (!validateSameOrigin(req, res)) return;
  const parsed = credentialsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid login details." }
    });
    return;
  }

  try {
    const user = await getUserByEmail(parsed.data.email.toLowerCase());
    const verified = user ? await verifyPassword(parsed.data.password, user.passwordHash) : false;
    if (!user || !verified) {
      res.status(401).json({
        error: { code: "INVALID_CREDENTIALS", message: "Email or password is incorrect." }
      });
      return;
    }

    const issued = await createUserSession(user);
    setSessionCookies(req, res, issued);
    res.json({ status: "signed_in", user: issued.user, expiresAt: issued.expiresAt });
  } catch {
    res.status(503).json({
      error: { code: "LOGIN_UNAVAILABLE", message: "Sign-in is temporarily unavailable." }
    });
  }
});

authRouter.get("/me", requireSession, (_req, res) => {
  const principal = res.locals.labtracePrincipal as LabtracePrincipal;
  res.json({
    authenticated: true,
    user: {
      id: principal.userId,
      email: principal.email,
      displayName: principal.displayName,
      role: principal.role,
      workspaceId: principal.workspaceId
    }
  });
});

authRouter.post("/logout", requireSession, async (req, res) => {
  try {
    const sessionToken = getCookieValue(req, SESSION_COOKIE);
    if (sessionToken) await revokeSession(sessionToken);
    clearSessionCookies(req, res);
    res.json({ status: "signed_out" });
  } catch {
    res.status(503).json({
      error: { code: "LOGOUT_UNAVAILABLE", message: "Unable to revoke the session. Retry shortly." }
    });
  }
});


const invitationCreateSchema = z.object({
  email: z.string().trim().email().max(254),
  role: z.enum(["admin", "researcher", "viewer"])
}).strict();

const invitationAcceptSchema = z.object({
  token: z.string().min(32).max(128),
  displayName: z.string().trim().min(2).max(100),
  password: z.string().min(12).max(128)
}).strict();

const invitationTokenSchema = z.object({
  token: z.string().min(32).max(128)
}).strict();

const memberRoleSchema = z.object({
  role: z.enum(["admin", "researcher", "viewer"])
}).strict();

authRouter.get("/members", requireSession, requireAdminOrOwnerRole, async (_req, res) => {
  try {
    const principal = res.locals.labtracePrincipal as LabtracePrincipal;
    res.json({ members: await listWorkspaceMembers(principal.workspaceId) });
  } catch {
    res.status(503).json({ error: { code: "MEMBERS_UNAVAILABLE", message: "Workspace members could not be loaded." } });
  }
});

authRouter.get("/invitations", requireSession, requireAdminOrOwnerRole, async (_req, res) => {
  try {
    const principal = res.locals.labtracePrincipal as LabtracePrincipal;
    res.json({ invitations: await listWorkspaceInvitations(principal.workspaceId) });
  } catch {
    res.status(503).json({ error: { code: "INVITATIONS_UNAVAILABLE", message: "Workspace invitations could not be loaded." } });
  }
});

authRouter.post("/invitations", requireSession, requireAdminOrOwnerRole, invitationRateLimiter, async (req, res) => {
  const parsed = invitationCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid invitation." } });
    return;
  }

  const principal = res.locals.labtracePrincipal as LabtracePrincipal;
  if (parsed.data.role === "admin" && principal.role !== "owner") {
    res.status(403).json({ error: { code: "OWNER_ROLE_REQUIRED", message: "Only the workspace owner can invite another admin." } });
    return;
  }

  try {
    const invitation = await createWorkspaceInvitation({
      workspaceId: principal.workspaceId,
      actorUserId: principal.userId,
      email: parsed.data.email,
      role: parsed.data.role
    });
    res.status(201).json({
      status: "created",
      invitation,
      delivery: "manual_link",
      notice: "Share the one-time invitation link privately with the intended recipient. This prototype does not verify the recipient's mailbox."
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invitation could not be created.";
    res.status(409).json({ error: { code: "INVITATION_CONFLICT", message } });
  }
});

authRouter.post("/invitations/preview", authRateLimiter, async (req, res) => {
  if (!validateSameOrigin(req, res)) return;
  const parsed = invitationTokenSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "A valid invitation token is required." } });
    return;
  }
  try {
    const preview = await previewWorkspaceInvitation(parsed.data.token);
    if (!preview) {
      res.status(404).json({ error: { code: "INVITATION_INVALID", message: "This invitation link is invalid, expired, or revoked." } });
      return;
    }
    res.json({ invitation: preview });
  } catch {
    res.status(503).json({ error: { code: "INVITATION_PREVIEW_UNAVAILABLE", message: "Invitation preview is unavailable." } });
  }
});

authRouter.post("/invitations/accept", authRateLimiter, async (req, res) => {
  if (!validateSameOrigin(req, res)) return;
  const parsed = invitationAcceptSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]?.message ?? "Invalid invitation acceptance details." } });
    return;
  }
  try {
    const issued = await acceptWorkspaceInvitation({
      token: parsed.data.token,
      displayName: parsed.data.displayName,
      passwordHash: await hashPassword(parsed.data.password)
    });
    setSessionCookies(req, res, issued);
    res.status(201).json({ status: "invitation_accepted", user: issued.user, expiresAt: issued.expiresAt });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invitation acceptance failed.";
    const conflict = /already exists|already used|invalid, expired/i.test(message);
    res.status(conflict ? 409 : 503).json({
      error: { code: conflict ? "INVITATION_UNAVAILABLE" : "INVITATION_ACCEPT_FAILED", message }
    });
  }
});

authRouter.post("/invitations/:invitationId/revoke", requireSession, requireAdminOrOwnerRole, async (req, res) => {
  const principal = res.locals.labtracePrincipal as LabtracePrincipal;
  const invitationId = req.params.invitationId;
  if (typeof invitationId !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(invitationId)) {
    res.status(400).json({ error: { code: "INVALID_INVITATION_ID", message: "Invitation ID must be a UUID." } });
    return;
  }
  try {
    const revoked = await revokeWorkspaceInvitation({
      invitationId,
      workspaceId: principal.workspaceId,
      actorUserId: principal.userId
    });
    res.status(revoked ? 200 : 404).json({
      status: revoked ? "revoked" : "not_found",
      ...(revoked ? {} : { error: { code: "INVITATION_NOT_FOUND", message: "Pending invitation was not found." } })
    });
  } catch {
    res.status(503).json({ error: { code: "INVITATION_REVOKE_FAILED", message: "Invitation could not be revoked." } });
  }
});

authRouter.patch("/members/:userId/role", requireSession, requireOwnerRole, async (req, res) => {
  const userId = req.params.userId;
  if (typeof userId !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(userId)) {
    res.status(400).json({ error: { code: "INVALID_USER_ID", message: "User ID must be a UUID." } });
    return;
  }
  const parsed = memberRoleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Select admin, researcher or viewer." } });
    return;
  }
  const principal = res.locals.labtracePrincipal as LabtracePrincipal;
  try {
    const updated = await updateWorkspaceMemberRole({
      userId,
      workspaceId: principal.workspaceId,
      role: parsed.data.role,
      actorUserId: principal.userId
    });
    res.status(updated ? 200 : 404).json({
      status: updated ? "updated" : "not_found",
      ...(updated ? {} : { error: { code: "MEMBER_NOT_FOUND", message: "Member was not found or is the workspace owner." } })
    });
  } catch {
    res.status(503).json({ error: { code: "ROLE_UPDATE_FAILED", message: "Member role could not be changed." } });
  }
});
