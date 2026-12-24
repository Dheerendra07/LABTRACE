import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { env } from "../config/env";
import {
  addWorkspace, bootstrapFirstOwner, changePassword, completeLogin, createAccount, deleteAccount, deleteWorkspace, findLogin, getPasswordHash,
  hasUsers, listSessions, listWorkspaces, recordFailedLogin, recoverAccount, removeMember, renameUser, renameWorkspace,
  RESEARCH_FIELDS, revokeSession, revokeSessionById, rotateRecoveryCode, setWorkspaceField, switchWorkspace, transferOwnership, type IssuedSession
} from "../db/auth-repository";
import {
  acceptWorkspaceInvitation, createWorkspaceInvitation, joinWorkspace, listWorkspaceInvitations, listWorkspaceMembers,
  previewWorkspaceInvitation, revokeWorkspaceInvitation, updateWorkspaceMemberRole
} from "../db/invitation-repository";
import { authRateLimiter, invitationRateLimiter, signupRateLimiter } from "../middleware/rate-limit";
import { hashPassword, verifyPassword } from "../auth/password";
import { restoreBackup, type Restored } from "../db/backup-repository";
import { receiveFile } from "../lib/upload";
import { openExample } from "../services/example";
import { syncSemanticIndex } from "../services/moss";
import { AppError, notFound, parse, route, uuidParam } from "../lib/http";
import {
  CSRF_COOKIE, getCookieValue, isSameOrigin, personOf, principalOf, requireAdminOrOwnerRole, requireAdminToken,
  requireOwnerRole, requireSession, SESSION_COOKIE
} from "../middleware/auth";

export const authRouter = Router();

const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const email = z.string().trim().toLowerCase().email("Enter a valid email address.").max(254);
const password = z.string().min(12, "Use at least 12 characters.").max(128);
const displayName = z.string().trim().min(2, "Enter your name.").max(100);
const workspaceName = z.string().trim().min(2).max(160);
const inviteToken = z.string().min(32).max(128);
const memberRole = z.enum(["admin", "researcher", "viewer"]);

const cookieOptions = (req: Request) => ({ secure: req.secure, sameSite: "strict" as const, path: "/" });

function sendSession(req: Request, res: Response, status: number, issued: IssuedSession & { recoveryCode?: string }): void {
  res.cookie(SESSION_COOKIE, issued.sessionToken, { ...cookieOptions(req), httpOnly: true, maxAge: SESSION_MS });
  res.cookie(CSRF_COOKIE, issued.csrfToken, { ...cookieOptions(req), httpOnly: false, maxAge: SESSION_MS });
  res.status(status).json({
    user: issued.user, expiresAt: issued.expiresAt,
    ...(issued.recoveryCode ? { recoveryCode: issued.recoveryCode } : {})
  });
}

function clearSession(req: Request, res: Response): void {
  res.clearCookie(SESSION_COOKIE, { ...cookieOptions(req), httpOnly: true });
  res.clearCookie(CSRF_COOKIE, cookieOptions(req));
}

function sameOrigin(req: Request, _res: Response, next: NextFunction): void {
  next(isSameOrigin(req) ? undefined : new AppError(403, "CROSS_ORIGIN_REQUEST", "Cross-origin requests are not allowed."));
}

/** A readable name for the "signed-in devices" list, not a fingerprint. */
export function deviceLabel(req: Request): string {
  const agent = req.header("user-agent") ?? "";
  const system = /iPhone/.test(agent) ? "iPhone" : /iPad/.test(agent) ? "iPad" : /Android/.test(agent) ? "Android"
    : /Mac OS X/.test(agent) ? "Mac" : /Windows/.test(agent) ? "Windows" : /Linux/.test(agent) ? "Linux" : "Unknown device";
  const browser = /Edg\//.test(agent) ? "Edge" : /Firefox\/|FxiOS/.test(agent) ? "Firefox" : /Chrome\/|CriOS/.test(agent) ? "Chrome"
    : /Safari\//.test(agent) ? "Safari" : "";
  return browser ? `${browser} on ${system}` : system;
}

/** Rejects passwords that are long but trivially guessable. */
function checkPasswordStrength(candidate: string, ...personal: string[]): void {
  const lower = candidate.toLowerCase();
  const guessable = new Set(lower).size < 5
    || /^(?:password|qwerty|letmein|123456|abcdef|labtrace)[\d\W_a-z]{0,6}$/.test(lower)
    || personal.some((value) => value.length >= 4 && lower.replace(value.toLowerCase(), "").length < 6);
  if (guessable) throw new AppError(400, "WEAK_PASSWORD", "That password is easy to guess. Try a few unrelated words.");
}

authRouter.get("/status", route(async (_req, res) => {
  res.json({ bootstrapRequired: !(await hasUsers()), signupOpen: env.LABTRACE_OPEN_SIGNUP, sessionDays: 7, passwordMinimumLength: 12 });
}));

authRouter.post("/signup", sameOrigin, signupRateLimiter, route(async (req, res) => {
  if (!env.LABTRACE_OPEN_SIGNUP) throw new AppError(403, "SIGNUP_CLOSED", "New accounts are by invitation only on this server.");
  const input = parse(z.object({ email, password, displayName, workspaceName: workspaceName.optional() }).strict(), req.body);
  checkPasswordStrength(input.password, input.email, input.email.split("@")[0]!, input.displayName);
  sendSession(req, res, 201, await createAccount({ ...input, passwordHash: await hashPassword(input.password), deviceLabel: deviceLabel(req) }));
}));

authRouter.post("/bootstrap", authRateLimiter, requireAdminToken, route(async (req, res) => {
  const input = parse(z.object({ email, password, displayName }).strict(), req.body);
  sendSession(req, res, 201, await bootstrapFirstOwner({ ...input, passwordHash: await hashPassword(input.password), deviceLabel: deviceLabel(req) }));
}));

// Checked when the email is unknown, so response time does not reveal accounts.
const decoyHash = hashPassword("a decoy password nobody uses");

authRouter.post("/login", sameOrigin, authRateLimiter, route(async (req, res) => {
  const input = parse(z.object({ email, password: z.string().min(1, "Enter your password.").max(128) }).strict(), req.body);
  const user = await findLogin(input.email);
  if (user?.locked) throw new AppError(429, "ACCOUNT_LOCKED", "Too many wrong passwords. Try again in 10 minutes or use your recovery code.");
  const valid = await verifyPassword(input.password, user?.passwordHash ?? await decoyHash);
  if (!user || !valid) {
    if (user) await recordFailedLogin(user.id);
    throw new AppError(401, "INVALID_CREDENTIALS", "Email or password is incorrect.");
  }
  sendSession(req, res, 200, await completeLogin(user.id, deviceLabel(req)));
}));

authRouter.post("/recover", sameOrigin, authRateLimiter, route(async (req, res) => {
  const input = parse(z.object({ email, recoveryCode: z.string().min(16).max(64), newPassword: password }).strict(), req.body);
  checkPasswordStrength(input.newPassword, input.email, input.email.split("@")[0]!);
  sendSession(req, res, 200, await recoverAccount({ ...input, passwordHash: await hashPassword(input.newPassword), deviceLabel: deviceLabel(req) }));
}));

authRouter.get("/me", requireSession, route(async (_req, res) => {
  const { userId, sessionId: _sessionId, ...user } = principalOf(res);
  res.json({ authenticated: true, user: { id: userId, ...user }, workspaces: userId ? await listWorkspaces(userId) : [] });
}));

authRouter.patch("/me", requireSession, route(async (req, res) => {
  const input = parse(z.object({ displayName }).strict(), req.body);
  await renameUser(personOf(res).userId, input.displayName);
  res.json({ status: "updated" });
}));

async function confirmPassword(res: Response, candidate: string): Promise<string> {
  const { userId } = personOf(res);
  if (!(await verifyPassword(candidate, await getPasswordHash(userId)))) {
    throw new AppError(403, "WRONG_PASSWORD", "Your current password is not correct.");
  }
  return userId;
}

authRouter.post("/password", requireSession, authRateLimiter, route(async (req, res) => {
  const input = parse(z.object({ currentPassword: z.string().max(128), newPassword: password }).strict(), req.body);
  const userId = await confirmPassword(res, input.currentPassword);
  checkPasswordStrength(input.newPassword, principalOf(res).email);
  await changePassword(userId, principalOf(res).sessionId, await hashPassword(input.newPassword));
  res.json({ status: "updated" });
}));

authRouter.post("/recovery-code", requireSession, authRateLimiter, route(async (req, res) => {
  const input = parse(z.object({ currentPassword: z.string().max(128) }).strict(), req.body);
  res.json({ recoveryCode: await rotateRecoveryCode(await confirmPassword(res, input.currentPassword)) });
}));

authRouter.post("/account/delete", requireSession, authRateLimiter, route(async (req, res) => {
  const input = parse(z.object({ currentPassword: z.string().max(128) }).strict(), req.body);
  await deleteAccount(await confirmPassword(res, input.currentPassword));
  clearSession(req, res);
  res.json({ status: "deleted" });
}));

authRouter.get("/sessions", requireSession, route(async (_req, res) => {
  const person = personOf(res);
  res.json({ sessions: await listSessions(person.userId, person.sessionId) });
}));

authRouter.delete("/sessions/:sessionId", requireSession, route(async (req, res) => {
  if (!(await revokeSessionById(personOf(res).userId, uuidParam(req, "sessionId", "That device")))) throw notFound("That device");
  res.json({ status: "revoked" });
}));

authRouter.post("/logout", requireSession, route(async (req, res) => {
  const token = getCookieValue(req, SESSION_COOKIE);
  if (token) await revokeSession(token);
  clearSession(req, res);
  res.json({ status: "signed_out" });
}));

// Workspaces -----------------------------------------------------------------

authRouter.post("/workspaces", requireSession, route(async (req, res) => {
  const input = parse(z.object({ name: workspaceName }).strict(), req.body);
  const person = personOf(res);
  res.status(201).json({ id: await addWorkspace(person.sessionId, person.userId, input.name) });
}));

/** A finished, invented project to look around in. One per person. */
authRouter.post("/workspaces/example", requireSession, invitationRateLimiter, route(async (_req, res) => {
  const person = personOf(res);
  res.status(201).json({ id: await openExample(person.sessionId, person.userId) });
}));

// A backup is read whole, so one at a time.
let restoring = false;
const oneRestore = (_req: Request, res: Response, next: NextFunction): void => {
  if (restoring) return next(new AppError(503, "RESTORE_BUSY", "Another backup is being restored right now. Try again in a minute."));
  restoring = true;
  res.once("close", () => { restoring = false; });
  next();
};

/** Turns an export back into a workspace. Its original files follow, one by one, to /research/originals. */
authRouter.post("/workspaces/restore", requireSession, invitationRateLimiter, oneRestore, receiveFile(50, "BACKUP_TOO_LARGE", "The text of a backup"), route(async (req, res) => {
  const person = personOf(res);
  let file: unknown;
  try { file = JSON.parse(req.file?.buffer.toString("utf8") ?? ""); } catch { throw new AppError(422, "NOT_A_BACKUP", "That isn’t a LABTRACE export. Choose the .json file from “Export everything”."); }
  const restored: Restored = await restoreBackup(person, file);
  void syncSemanticIndex(restored.id);
  res.status(201).json(restored);
}));

authRouter.post("/workspace/delete", requireSession, requireOwnerRole, authRateLimiter, route(async (req, res) => {
  const input = parse(z.object({ currentPassword: z.string().max(128).default("") }).strict(), req.body);
  const person = personOf(res);
  // Nothing in the example is anybody's work.
  if (!person.workspaceIsExample) await confirmPassword(res, input.currentPassword);
  await deleteWorkspace(person.workspaceId, person.userId);
  res.json({ status: "deleted" });
}));

authRouter.post("/workspaces/:workspaceId/open", requireSession, route(async (req, res) => {
  const person = personOf(res);
  await switchWorkspace(person.sessionId, person.userId, uuidParam(req, "workspaceId", "That workspace"));
  res.json({ status: "opened" });
}));

authRouter.patch("/workspace", requireSession, requireOwnerRole, route(async (req, res) => {
  const input = parse(z.object({ name: workspaceName.optional(), field: z.enum(RESEARCH_FIELDS).optional() }).strict(), req.body);
  const person = personOf(res);
  if (input.name) await renameWorkspace(person.workspaceId, person.userId, input.name);
  if (input.field) await setWorkspaceField(person.workspaceId, input.field);
  res.json({ status: "updated" });
}));

// People ---------------------------------------------------------------------

authRouter.get("/members", requireSession, route(async (_req, res) => {
  res.json({ members: await listWorkspaceMembers(principalOf(res).workspaceId) });
}));

authRouter.patch("/members/:userId/role", requireSession, requireOwnerRole, route(async (req, res) => {
  const { role } = parse(z.object({ role: memberRole }).strict(), req.body);
  const person = personOf(res);
  const updated = await updateWorkspaceMemberRole({
    userId: uuidParam(req, "userId", "That person"), workspaceId: person.workspaceId, role, actorUserId: person.userId
  });
  if (!updated) throw notFound("That person");
  res.json({ status: "updated" });
}));

authRouter.post("/members/:userId/make-owner", requireSession, requireOwnerRole, authRateLimiter, route(async (req, res) => {
  const input = parse(z.object({ currentPassword: z.string().max(128) }).strict(), req.body);
  const target = uuidParam(req, "userId", "That person");
  const userId = await confirmPassword(res, input.currentPassword);
  await transferOwnership(principalOf(res).workspaceId, userId, target);
  res.json({ status: "transferred" });
}));

authRouter.delete("/members/:userId", requireSession, route(async (req, res) => {
  const person = personOf(res);
  const target = uuidParam(req, "userId", "That person");
  if (target !== person.userId && person.role !== "owner") {
    throw new AppError(403, "OWNER_ROLE_REQUIRED", "Only the workspace owner can remove people.");
  }
  await removeMember(person.workspaceId, target, person.userId);
  res.json({ status: "removed" });
}));

authRouter.get("/invitations", requireSession, requireAdminOrOwnerRole, route(async (_req, res) => {
  res.json({ invitations: await listWorkspaceInvitations(principalOf(res).workspaceId) });
}));

authRouter.post("/invitations", requireSession, requireAdminOrOwnerRole, invitationRateLimiter, route(async (req, res) => {
  const input = parse(z.object({ email, role: memberRole }).strict(), req.body);
  const person = personOf(res);
  if (input.role === "admin" && person.role !== "owner") {
    throw new AppError(403, "OWNER_ROLE_REQUIRED", "Only the workspace owner can invite an admin.");
  }
  const invitation = await createWorkspaceInvitation({ ...input, workspaceId: person.workspaceId, actorUserId: person.userId });
  res.status(201).json({ status: "created", invitation, delivery: "manual_link" });
}));

authRouter.post("/invitations/preview", sameOrigin, authRateLimiter, route(async (req, res) => {
  const invitation = await previewWorkspaceInvitation(parse(z.object({ token: inviteToken }).strict(), req.body).token);
  if (!invitation) throw new AppError(404, "INVITATION_INVALID", "This invitation is invalid, expired or already used.");
  res.json({ invitation });
}));

authRouter.post("/invitations/accept", sameOrigin, authRateLimiter, route(async (req, res) => {
  const input = parse(z.object({ token: inviteToken, displayName, password }).strict(), req.body);
  checkPasswordStrength(input.password, input.displayName);
  sendSession(req, res, 201, await acceptWorkspaceInvitation({
    ...input, passwordHash: await hashPassword(input.password), deviceLabel: deviceLabel(req)
  }));
}));

authRouter.post("/invitations/join", requireSession, route(async (req, res) => {
  const { token } = parse(z.object({ token: inviteToken }).strict(), req.body);
  const person = personOf(res);
  res.json({ workspaceName: await joinWorkspace({ token, userId: person.userId, email: person.email, sessionId: person.sessionId }) });
}));

authRouter.post("/invitations/:invitationId/revoke", requireSession, requireAdminOrOwnerRole, route(async (req, res) => {
  const person = personOf(res);
  const revoked = await revokeWorkspaceInvitation({
    invitationId: uuidParam(req, "invitationId", "That invitation"), workspaceId: person.workspaceId, actorUserId: person.userId
  });
  if (!revoked) throw notFound("That invitation");
  res.json({ status: "revoked" });
}));
