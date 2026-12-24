import { ipKeyGenerator, rateLimit, type Options } from "express-rate-limit";
import type { Request, Response } from "express";
import { env } from "../config/env";
import { DatabaseStore } from "../db/rate-limit-store";
import type { LabtracePrincipal } from "./auth";

export function createRateLimiter(limit: number, windowMs: number, code: string, message: string, options: Partial<Options> = {}) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_request, response) => {
      const reset = Number(response.getHeader("Retry-After")) || Math.ceil(windowMs / 1000);
      response.status(429).json({ error: { code, message, retryAfterSeconds: reset } });
    },
    ...options
  });
}

/** Signed-in limits follow the person, so a shared campus IP is not punished. */
const perPerson = {
  keyGenerator: (req: Request, res: Response) =>
    (res.locals.labtracePrincipal as LabtracePrincipal | undefined)?.userId ?? ipKeyGenerator(req.ip ?? "unknown")
};
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Limits that matter after a restart are kept in the database. If it is down, so is everything they guard. */
const shared = (name: string): Partial<Options> => env.NODE_ENV === "test" ? {} : { store: new DatabaseStore(name), passOnStoreError: true };

// Ordinary traffic is counted in memory: generous per network, since a whole campus can share one address, then per person.
const TOO_MANY = "Too many requests. Wait a few minutes and try again.";
export const apiRateLimiter = createRateLimiter(6_000, 15 * MINUTE, "API_RATE_LIMITED", TOO_MANY);
export const researchRateLimiter = createRateLimiter(1_200, 15 * MINUTE, "API_RATE_LIMITED", TOO_MANY, perPerson);
export const inferenceRateLimiter = createRateLimiter(20, MINUTE, "INFERENCE_RATE_LIMITED", "That is a lot of questions at once. Wait a moment and ask again.", { ...perPerson, ...shared("ask") });
export const uploadRateLimiter = createRateLimiter(120, HOUR, "UPLOAD_RATE_LIMITED", "You have reached the hourly upload limit.", { ...perPerson, ...shared("upload") });
/** Open to everyone, so it is counted per network. A lab sharing one address still has room. */
export const openCheckRateLimiter = createRateLimiter(env.NODE_ENV === "test" ? 10_000 : 40, HOUR, "CHECK_RATE_LIMITED", "Many lists were checked from this network in the last hour. Try again later, or sign in.", shared("open-check"));
export const checkRateLimiter = createRateLimiter(60, HOUR, "CHECK_RATE_LIMITED", "You have checked a lot of lists in the last hour. Try again later.", { ...perPerson, ...shared("check") });
export const invitationRateLimiter = createRateLimiter(20, HOUR, "INVITATION_RATE_LIMITED", "Too many new invitations or workspaces. Try again later.", { ...perPerson, ...shared("invite") });
/** Only failures count, so normal sign-ins never lock out a shared network. */
export const authRateLimiter = createRateLimiter(20, 15 * MINUTE, "AUTH_RATE_LIMITED", "Too many attempts. Wait 15 minutes and try again.", { skipSuccessfulRequests: true, ...shared("auth") });
export const signupRateLimiter = createRateLimiter(env.NODE_ENV === "test" ? 10_000 : 40, HOUR, "SIGNUP_RATE_LIMITED", "Too many new accounts from this network. Try again later.", { skipFailedRequests: true, ...shared("signup") });
