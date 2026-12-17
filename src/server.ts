import { app } from "./app";
import { env } from "./config/env";
import { pool } from "./db/pool";

const server = app.listen(env.PORT, () => {
  console.log(`LABTRACE API listening on port ${env.PORT}`);
});

const shutdown = (signal: string) => {
  console.log(`${signal} received; shutting down gracefully`);
  server.close((error) => {
    if (error) {
      console.error("HTTP server shutdown failed", error);
      process.exitCode = 1;
    }
    void pool?.end().finally(() => process.exit(process.exitCode ?? 0));
    if (!pool) process.exit(process.exitCode ?? 0);
  });
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
