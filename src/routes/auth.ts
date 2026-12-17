import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { env } from "../config/env";
import { bootstrapFirstOwner, createUserSession, getUserByEmail, hasUsers, revokeSession } from "../db/auth-repository";
import { authRateLimiter } from "../middleware/rate-limit";
import { hashPassword, verifyPassword } from "../auth/password";
import {
  CSRF_COOKIE,
  getCookieValue,
  isSameOrigin,
  requireAdminToken,
  requireSession,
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
  const principal = res.locals.labtracePrincipal;
  res.json({ authenticated: true, user: principal });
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
