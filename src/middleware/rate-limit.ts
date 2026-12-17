import { rateLimit } from "express-rate-limit";

export function createRateLimiter(limit: number, windowMs: number, code: string, message: string) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_request, response) => {
      response.status(429).json({
        error: {
          code,
          message,
          retryAfterSeconds: Math.ceil(windowMs / 1000)
        }
      });
    }
  });
}

/**
 * In-memory counters are suitable for the current single-process prototype.
 * A multi-instance deployment must move these counters to a shared store.
 */
export const apiRateLimiter = createRateLimiter(
  180,
  15 * 60 * 1000,
  "API_RATE_LIMITED",
  "Too many API requests. Please retry after the rate-limit window."
);

export const inferenceRateLimiter = createRateLimiter(
  8,
  60 * 1000,
  "INFERENCE_RATE_LIMITED",
  "Too many research queries. Please wait before requesting another inference."
);

export const uploadRateLimiter = createRateLimiter(
  6,
  60 * 60 * 1000,
  "UPLOAD_RATE_LIMITED",
  "Upload limit reached. Please retry later."
);

export const authRateLimiter = createRateLimiter(
  8,
  15 * 60 * 1000,
  "AUTH_RATE_LIMITED",
  "Too many sign-in attempts. Wait before trying again."
);

export const invitationRateLimiter = createRateLimiter(
  8,
  60 * 60 * 1000,
  "INVITATION_RATE_LIMITED",
  "Too many collaborator invitations were created. Retry later."
);
