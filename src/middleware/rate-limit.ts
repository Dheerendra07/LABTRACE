import { ipKeyGenerator, rateLimit, type Options } from "express-rate-limit";
import type { Request, Response } from "express";
import { env } from "../config/env";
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

// Counters live in this process. Running several instances needs a shared store.
export const apiRateLimiter = createRateLimiter(900, 15 * MINUTE, "API_RATE_LIMITED", "Too many requests. Wait a few minutes and try again.");
export const inferenceRateLimiter = createRateLimiter(20, MINUTE, "INFERENCE_RATE_LIMITED", "That is a lot of questions at once. Wait a moment and ask again.", perPerson);
export const uploadRateLimiter = createRateLimiter(120, HOUR, "UPLOAD_RATE_LIMITED", "You have reached the hourly upload limit.", perPerson);
export const invitationRateLimiter = createRateLimiter(20, HOUR, "INVITATION_RATE_LIMITED", "Too many invitations. Try again later.", perPerson);
/** Only failures count, so normal sign-ins never lock out a shared network. */
export const authRateLimiter = createRateLimiter(20, 15 * MINUTE, "AUTH_RATE_LIMITED", "Too many attempts. Wait 15 minutes and try again.", { skipSuccessfulRequests: true });
export const signupRateLimiter = createRateLimiter(env.NODE_ENV === "test" ? 10_000 : 40, HOUR, "SIGNUP_RATE_LIMITED", "Too many new accounts from this network. Try again later.", { skipFailedRequests: true });
