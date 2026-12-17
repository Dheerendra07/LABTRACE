import { createHash, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { env } from "../config/env";
import { getSessionByToken } from "../db/auth-repository";

export const SESSION_COOKIE = "labtrace_session";
export const CSRF_COOKIE = "labtrace_csrf";

export interface LabtracePrincipal {
  userId: string;
  email: string;
  displayName: string;
  role: "owner" | "admin" | "researcher" | "viewer";
  workspaceId: string;
  sessionId?: string;
  csrfHash?: string;
  bootstrap?: boolean;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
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

/**
 * Legacy shared-token access exists only when explicitly enabled outside
 * production. It is intended for local/CI migration, never as a production
 * alternative to account sessions.
 */
export function requireSession(req: Request, res: Response, next: NextFunction): void {
  void (async () => {
    const sessionToken = getCookieValue(req, SESSION_COOKIE);
    if (!sessionToken) {
      const allowLegacy = env.NODE_ENV !== "production" && env.LABTRACE_ALLOW_BOOTSTRAP_TOKEN;
      const expected = env.LABTRACE_ADMIN_TOKEN;
      const provided = readBearerToken(req);
      if (allowLegacy && expected && expected.length >= 32 && safeEqual(provided, expected)) {
        res.locals.labtracePrincipal = {
          userId: "legacy-bootstrap",
          email: "bootstrap@local",
          displayName: "Bootstrap operator",
          role: "owner",
          workspaceId: "default",
          bootstrap: true
        } satisfies LabtracePrincipal;
        next();
        return;
      }
      res.status(401).json({
        error: { code: "AUTHENTICATION_REQUIRED", message: "Sign in to access this research workspace." }
      });
      return;
    }

    const session = await getSessionByToken(sessionToken);
    if (!session) {
      res.clearCookie(SESSION_COOKIE, { path: "/", sameSite: "strict" });
      res.clearCookie(CSRF_COOKIE, { path: "/", sameSite: "strict" });
      res.status(401).json({
        error: { code: "SESSION_EXPIRED", message: "Your session has expired. Sign in again." }
      });
      return;
    }

    const method = req.method.toUpperCase();
    const mutating = !["GET", "HEAD", "OPTIONS"].includes(method);
    if (mutating) {
      if (!isSameOrigin(req)) {
        res.status(403).json({
          error: { code: "CROSS_ORIGIN_REQUEST", message: "Cross-origin requests are not allowed." }
        });
        return;
      }
      const csrfCookie = getCookieValue(req, CSRF_COOKIE) ?? "";
      const csrfHeader = req.header("x-labtrace-csrf") ?? "";
      if (!csrfCookie || !csrfHeader || !safeEqual(csrfCookie, csrfHeader) ||
          !safeEqual(sha256(csrfHeader), session.csrfHash)) {
        res.status(403).json({
          error: { code: "CSRF_VALIDATION_FAILED", message: "Refresh the page and retry this protected action." }
        });
        return;
      }
    }

    res.locals.labtracePrincipal = {
      userId: session.user.id,
      email: session.user.email,
      displayName: session.user.displayName,
      role: session.user.role,
      workspaceId: session.workspaceId,
      sessionId: session.sessionId,
      csrfHash: session.csrfHash
    } satisfies LabtracePrincipal;
    next();
  })().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Authentication dependency failed.";
    res.status(503).json({
      error: { code: "AUTH_SERVICE_UNAVAILABLE", message: /database|configured/i.test(message) ? message : "Authentication service is temporarily unavailable." }
    });
  });
}

export function requireResearcherRole(req: Request, res: Response, next: NextFunction): void {
  const principal = res.locals.labtracePrincipal as LabtracePrincipal | undefined;
  if (!principal) {
    res.status(401).json({ error: { code: "AUTHENTICATION_REQUIRED", message: "Sign in to continue." } });
    return;
  }
  if (!["owner", "admin", "researcher"].includes(principal.role)) {
    res.status(403).json({
      error: { code: "INSUFFICIENT_ROLE", message: "Your workspace role is read-only." }
    });
    return;
  }
  next();
}

export function requireAdminToken(req: Request, res: Response, next: NextFunction): void {
  const expected = env.LABTRACE_ADMIN_TOKEN;
  const authorization = readBearerToken(req);
  if (!expected || expected.length < 32) {
    res.status(503).json({
      error: { code: "BOOTSTRAP_TOKEN_NOT_CONFIGURED", message: "Initial owner bootstrap is disabled until LABTRACE_ADMIN_TOKEN is configured." }
    });
    return;
  }
  if (!isSameOrigin(req)) {
    res.status(403).json({
      error: { code: "CROSS_ORIGIN_REQUEST", message: "Cross-origin requests are not allowed." }
    });
    return;
  }
  if (!safeEqual(authorization, expected)) {
    res.status(401).json({
      error: { code: "INVALID_BOOTSTRAP_TOKEN", message: "A valid one-time bootstrap token is required." }
    });
    return;
  }
  next();
}


export function requireAdminOrOwnerRole(_req: Request, res: Response, next: NextFunction): void {
  const principal = res.locals.labtracePrincipal as LabtracePrincipal | undefined;
  if (!principal) {
    res.status(401).json({ error: { code: "AUTHENTICATION_REQUIRED", message: "Sign in to continue." } });
    return;
  }
  if (!["owner", "admin"].includes(principal.role)) {
    res.status(403).json({
      error: { code: "INSUFFICIENT_ROLE", message: "Only workspace owners and admins can manage collaborators." }
    });
    return;
  }
  next();
}

export function requireOwnerRole(_req: Request, res: Response, next: NextFunction): void {
  const principal = res.locals.labtracePrincipal as LabtracePrincipal | undefined;
  if (!principal) {
    res.status(401).json({ error: { code: "AUTHENTICATION_REQUIRED", message: "Sign in to continue." } });
    return;
  }
  if (principal.role !== "owner") {
    res.status(403).json({
      error: { code: "OWNER_ROLE_REQUIRED", message: "Only the workspace owner can change member roles." }
    });
    return;
  }
  next();
}
