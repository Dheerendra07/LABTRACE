import { describe, expect, it } from "vitest";
import { app } from "./app";
import { env, hasMossCredentials } from "./config/env";
import { databaseConfigured, pool } from "./db/pool";
import { createExperiment } from "./db/research-repository";

async function withServer<T>(run: (baseUrl: string) => Promise<T>): Promise<T> {
  const server = app.listen(0);
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No TCP address");
    return await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve())
    );
  }
}

describe("LABTRACE API", () => {
  it("exposes a health endpoint", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/health`);
      expect(response.status).toBe(200);
      const body = await response.json() as { status: string; service: string };
      expect(body.status).toBe("ok");
      expect(body.service).toBe("labtrace-api");
    });
  });

  it("reports database readiness separately from process liveness", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/health/ready`);
      expect([200, 503]).toContain(response.status);
      const body = await response.json() as {
        status: string;
        dependencies: { database: string; mossInference: string };
      };
      expect(["ready", "not_ready"]).toContain(body.status);
      expect(["connected", "unavailable", "not_configured"]).toContain(body.dependencies.database);
      if (!databaseConfigured) expect(response.status).toBe(503);
    });
  });

  it("serves the researcher console", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/console/`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(await response.text()).toContain("Keep the evidence");
    });
  });

  it("exposes non-secret Moss configuration status", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/v1/research/status`);
      expect(response.status).toBe(200);
      const body = await response.json() as Record<string, unknown>;
      expect(body).toHaveProperty("mossConfigured");
      expect(body).not.toHaveProperty("projectKey");
      expect(body).not.toHaveProperty("apiKey");
      expect(body).toHaveProperty("databaseConnected");
      expect(["s3_compatible", "local_development_only", "disabled_missing_configuration"])
        .toContain(body.originalFileStorage);
    });
  });

  it("blocks research query requests without an authenticated session", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/v1/research/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: "What does the research say?" })
      });
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({
        error: { code: "AUTHENTICATION_REQUIRED" }
      });
    });
  });

  it("returns a structured 404", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/missing`);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({
        error: { code: "NOT_FOUND", message: "Route not found" }
      });
    });
  });

  it.skipIf(!databaseConfigured || !env.LABTRACE_ADMIN_TOKEN || !env.LABTRACE_ALLOW_BOOTSTRAP_TOKEN)("accepts an authorized experiment create request", async () => {
    let experimentId: string | undefined;
    try {
      await withServer(async (baseUrl) => {
        const response = await fetch(`${baseUrl}/api/v1/research/experiments`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${env.LABTRACE_ADMIN_TOKEN}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            title: `API smoke test ${crypto.randomUUID()}`,
            outcomeStatus: "inconclusive",
            isSynthetic: true
          })
        });
        expect(response.status).toBe(201);
        const body = await response.json() as { experiment: { id: string } };
        experimentId = body.experiment.id;
      });
    } finally {
      if (experimentId && pool) {
        await pool.query("DELETE FROM experiments WHERE id = $1", [experimentId]);
      }
    }
  });

  it.skipIf(!databaseConfigured || !env.LABTRACE_ADMIN_TOKEN || !env.LABTRACE_ALLOW_BOOTSTRAP_TOKEN || hasMossCredentials())(
    "retrieves and verifies PostgreSQL research memory when Moss inference is not configured",
    async () => {
      const title = `LABTRACE retrieval fixture ${crypto.randomUUID()}`;
      const experiment = await createExperiment({
        title,
        hypothesis: "The synthetic parachute pipeline should preserve experiment provenance.",
        methodSummary: "A database full-text retrieval integration fixture.",
        outcomeStatus: "inconclusive",
        isSynthetic: true
      });

      try {
        await withServer(async (baseUrl) => {
          const response = await fetch(`${baseUrl}/api/v1/research/query/stream`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${env.LABTRACE_ADMIN_TOKEN}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              question: "parachute pipeline experiment provenance",
              topK: 6
            })
          });

          expect(response.status).toBe(200);
          expect(response.headers.get("content-type")).toContain("application/json");
          const body = await response.json() as {
            status: string;
            answer: string;
            retrievalSources: string[];
            retrievedEvidence: Array<{ sourceId: string; title: string }>;
          };
          expect(body.status).toBe("retrieval_only");
          expect(body.retrievalSources).toContain("postgres_full_text");
          expect(body.retrievedEvidence.some((item) => item.sourceId === experiment.id && item.title === title)).toBe(true);
          expect(body.answer).toContain("Configure Moss project credentials");
        });
      } finally {
        if (pool) await pool.query("DELETE FROM experiments WHERE id = $1", [experiment.id]);
      }
    }
  );

  it("serves the first-owner bootstrap and account sign-in controls", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/console/`);
      const markup = await response.text();
      expect(response.status).toBe(200);
      expect(markup).toContain("Sign in to LABTRACE");
      expect(markup).toContain('id="authTitle"');
      expect(markup).toContain('id="bootstrapTokenInput"');
      expect(markup).toContain('id="emailInput"');
      expect(markup).toContain('id="passwordInput"');
      expect(markup).toContain('id="logoutButton"');
      expect(markup).not.toContain('id="tokenInput"');
    });
  });

});
