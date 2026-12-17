import { Router } from "express";
import { checkDatabase, databaseConfigured } from "../db/pool";
import { hasMossCredentials } from "../config/env";

export const healthRouter = Router();

// Liveness: the Node process can accept requests.
healthRouter.get("/", (_req, res) => {
  res.status(200).json({
    status: "ok",
    service: "labtrace-api",
    timestamp: new Date().toISOString()
  });
});

// Readiness: the primary metadata store is reachable.
// Moss is optional for retrieval-only mode, so it is reported separately.
healthRouter.get("/ready", async (_req, res) => {
  const databaseConnected = await checkDatabase();
  const ready = databaseConfigured && databaseConnected;
  res.status(ready ? 200 : 503).json({
    status: ready ? "ready" : "not_ready",
    service: "labtrace-api",
    dependencies: {
      database: databaseConnected ? "connected" : databaseConfigured ? "unavailable" : "not_configured",
      mossInference: hasMossCredentials() ? "configured" : "not_configured"
    },
    timestamp: new Date().toISOString()
  });
});
