import { timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { env } from "../config/env";
import { getSessionByToken, type PublicUser } from "../db/auth-repository";
import { database, type Scope } from "../db/pool";
import { AppError } from "../lib/http";
import { sha256 } from "../lib/text";

export const SESSION_COOKIE = "labtrace_session";
export const CSRF_COOKIE = "labtrace_csrf";

export interface LabtracePrincipal extends Omit<PublicUser, "id"> {
  /** Null only for the development/CI token, which is not a person. */
  userId: string | null;
  sessionId: string;
}

export const principalOf = (res: Response): LabtracePrincipal => res.locals.labtracePrincipal as LabtracePrincipal;
export const scopeOf = (res: Response): Scope => {
  const { workspaceId, userId } = principalOf(res);
  return { workspaceId, userId };
};
/** For account actions, which need a real person behind the session. */
export function personOf(res: Response): LabtracePrincipal & { userId: string } {
  const principal = principalOf(res);
  if (!principal.userId) throw new AppError(403, "ACCOUNT_REQUIRED", "Sign in with an account to do this.");
  return principal as LabtracePrincipal & { userId: string };
}

function safeEqual(leftValue: string, rightValue: string): boolean {
  const left = Buffer.from(leftValue);
  const right = Buffer.from(rightValue);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function getCookieValue(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;

  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const key = part.slice(0, separator).trim();
    if (key !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function isSameOrigin(req: Request): boolean {
  const origin = req.header("origin");
  if (!origin) return true; // CLI and server-to-server clients may omit Origin.
  const forwardedHost = req.header("x-forwarded-host")?.split(",")[0]?.trim();
  const forwardedProto = req.header("x-forwarded-proto")?.split(",")[0]?.trim();
  const host = forwardedHost || req.get("host");
  const protocol = forwardedProto || req.protocol;
  if (!host) return false;
  return safeEqual(origin, `${protocol}://${host}`);
}

function readBearerToken(req: Request): string {
  const authorization = req.header("authorization") ?? "";
  return authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
}

const signInRequired = () => new AppError(401, "AUTHENTICATION_REQUIRED", "Sign in to continue.");

/** Shared-token access for local development and CI only. */
async function developmentPrincipal(req: Request): Promise<LabtracePrincipal | null> {
  const expected = env.LABTRACE_ADMIN_TOKEN;
  if (env.NODE_ENV === "production" || !env.LABTRACE_ALLOW_BOOTSTRAP_TOKEN) return null;
  if (!expected || expected.length < 32 || !safeEqual(readBearerToken(req), expected)) return null;
  const workspace = await database().query<{ id: string; name: string }>("SELECT id, name FROM workspaces WHERE is_default = TRUE LIMIT 1");
  if (!workspace.rows[0]) return null;
  return {
    userId: null, sessionId: "", email: "bootstrap@local", displayName: "Development token", role: "owner",
    workspaceId: workspace.rows[0].id, workspaceName: workspace.rows[0].name, workspaceField: null, workspaceIsExample: false
  };
}

async function authenticate(req: Request, res: Response): Promise<void> {
  const sessionToken = getCookieValue(req, SESSION_COOKIE);
  if (!sessionToken) {
    const principal = await developmentPrincipal(req);
    if (!principal) throw signInRequired();
    res.locals.labtracePrincipal = principal;
    return;
  }

  const session = await getSessionByToken(sessionToken);
  if (!session) {
    res.clearCookie(SESSION_COOKIE, { path: "/", sameSite: "strict" });
    res.clearCookie(CSRF_COOKIE, { path: "/", sameSite: "strict" });
    throw new AppError(401, "SESSION_EXPIRED", "Your session has expired. Sign in again.");
  }

  if (!["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase())) {
    if (!isSameOrigin(req)) throw new AppError(403, "CROSS_ORIGIN_REQUEST", "Cross-origin requests are not allowed.");
    const csrfHeader = req.header("x-labtrace-csrf") ?? "";
    if (!csrfHeader || !safeEqual(getCookieValue(req, CSRF_COOKIE) ?? "", csrfHeader) || !safeEqual(sha256(csrfHeader), session.csrfHash)) {
      throw new AppError(403, "CSRF_VALIDATION_FAILED", "Refresh the page and try again.");
    }
  }

  const { id, ...user } = session.user;
  res.locals.labtracePrincipal = { ...user, userId: id, sessionId: session.sessionId } satisfies LabtracePrincipal;
}

export function requireSession(req: Request, res: Response, next: NextFunction): void {
  authenticate(req, res).then(() => next(), next);
}

function requireRole(allowed: Array<PublicUser["role"]>, message: string, code = "INSUFFICIENT_ROLE") {
  return (_req: Request, res: Response, next: NextFunction): void => {
    const principal = principalOf(res) as LabtracePrincipal | undefined;
    if (!principal) return next(signInRequired());
    next(allowed.includes(principal.role) ? undefined : new AppError(403, code, message));
  };
}

export const requireResearcherRole = requireRole(["owner", "admin", "researcher"], "Your role in this workspace is view-only.");
export const requireAdminOrOwnerRole = requireRole(["owner", "admin"], "Only workspace owners and admins can manage people.");
export const requireOwnerRole = requireRole(["owner"], "Only the workspace owner can do this.", "OWNER_ROLE_REQUIRED");

export function requireAdminToken(req: Request, _res: Response, next: NextFunction): void {
  const expected = env.LABTRACE_ADMIN_TOKEN;
  if (!expected || expected.length < 32) {
    return next(new AppError(503, "BOOTSTRAP_TOKEN_NOT_CONFIGURED", "Operator setup needs LABTRACE_ADMIN_TOKEN on the server."));
  }
  if (!isSameOrigin(req)) return next(new AppError(403, "CROSS_ORIGIN_REQUEST", "Cross-origin requests are not allowed."));
  if (!safeEqual(readBearerToken(req), expected)) return next(new AppError(401, "INVALID_BOOTSTRAP_TOKEN", "The setup token is not valid."));
  next();
}
