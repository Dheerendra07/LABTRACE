import express from "express";
import cors from "cors";
import helmet from "helmet";
import { resolve } from "node:path";
import { env } from "./config/env";
import { describeError } from "./lib/http";
import { apiRateLimiter } from "./middleware/rate-limit";
import { healthRouter } from "./routes/health";
import { authRouter } from "./routes/auth";
import { checkRouter } from "./routes/check";
import { publicationsRouter } from "./routes/publications";
import { researchRouter } from "./routes/research";
import { shell, workerScript } from "./services/app-shell";
import { requestObservabilityMiddleware } from "./middleware/request-observability";

export const app = express();
app.set("trust proxy", env.TRUST_PROXY_HOPS);
app.disable("x-powered-by");
app.use(requestObservabilityMiddleware);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], fontSrc: ["'self'"], imgSrc: ["'self'", "data:"],
      connectSrc: ["'self'"], objectSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'self'"],
      // Plain-HTTP local development would otherwise be upgraded and break.
      upgradeInsecureRequests: env.NODE_ENV === "production" ? [] : null
    }
  },
  referrerPolicy: { policy: "no-referrer" }
}));
app.use(cors({ origin: env.CORS_ORIGIN }));
app.use(express.json({ limit: "2mb" }));

app.get("/", (_req, res) => res.redirect(302, "/console/"));
app.get("/check", (_req, res) => res.redirect(302, "/console/#/check"));
app.get("/console/sw.js", (_req, res) => {
  res.setHeader("Cache-Control", "no-cache");
  res.type("text/javascript").send(workerScript);
});
app.use("/console", express.static(resolve(process.cwd(), "public"), {
  index: "index.html",
  dotfiles: "deny",
  // Always revalidate (ETag), so a deploy is picked up on the next open.
  setHeaders: (res) => { res.setHeader("Cache-Control", "no-cache"); res.setHeader("X-Labtrace-Shell", shell.version); }
}));
app.use("/health", healthRouter);
app.use("/api", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });
app.use("/api/v1/auth", apiRateLimiter, authRouter);
app.use("/api/v1/check", apiRateLimiter, checkRouter);
app.use("/api/v1/publications", apiRateLimiter, publicationsRouter);
app.use("/api/v1/research", apiRateLimiter, researchRouter);
app.use((_req, res) => {
  res.status(404).json({ error: { code: "NOT_FOUND", message: "Route not found" } });
});
app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) return next(error);
  const requestId = String(res.locals.requestId ?? "unknown");
  const { status, ...body } = describeError(error);
  if (status >= 500) {
    // Name, database code and stack only: messages can contain research text.
    console.error(JSON.stringify({
      level: "error", event: "http.unhandled_error", requestId, code: (error as { code?: string })?.code,
      errorName: error instanceof Error ? error.name : "UnknownError",
      stack: error instanceof Error ? error.stack?.split("\n").slice(1, 6).map((line) => line.trim()) : undefined
    }));
  }
  res.status(status).json({ error: { ...body, ...(status >= 500 ? { requestId } : {}) } });
});
