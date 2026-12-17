import express from "express";
import cors from "cors";
import helmet from "helmet";
import { resolve } from "node:path";
import { env } from "./config/env";
import { apiRateLimiter } from "./middleware/rate-limit";
import { healthRouter } from "./routes/health";
import { authRouter } from "./routes/auth";
import { researchRouter } from "./routes/research";
import { requestObservabilityMiddleware } from "./middleware/request-observability";

export const app = express();
app.set("trust proxy", env.TRUST_PROXY_HOPS);
app.disable("x-powered-by");
app.use(requestObservabilityMiddleware);
app.use(helmet());
app.use(cors({ origin: env.CORS_ORIGIN }));
app.use(express.json({ limit: "2mb" }));

app.get("/", (_req, res) => {
  res.json({
    name: "LABTRACE API",
    version: "0.2.0",
    console: "/console/",
    capabilities: ["health", "moss-research-indexing", "moss-evidence-query", "pdf-ingestion"]
  });
});
app.use("/console", express.static(resolve(process.cwd(), "public"), {
  index: "index.html",
  dotfiles: "deny",
  fallthrough: true
}));
app.use("/health", healthRouter);
app.use("/api/v1/auth", apiRateLimiter, authRouter);
app.use("/api/v1/research", apiRateLimiter, researchRouter);
app.use((_req, res) => {
  res.status(404).json({ error: { code: "NOT_FOUND", message: "Route not found" } });
});
app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const requestId = String(res.locals.requestId ?? "unknown");
  console.error(JSON.stringify({
    level: "error",
    event: "http.unhandled_error",
    requestId,
    errorName: error instanceof Error ? error.name : "UnknownError"
  }));
  res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "An unexpected error occurred", requestId } });
});
