import express from "express";
import { afterAll, describe, expect, it } from "vitest";
import { createRateLimiter } from "./rate-limit";

describe("API rate limiting", () => {
  it("returns a structured 429 response after the configured limit", async () => {
    const app = express();
    app.use(createRateLimiter(
      2,
      60_000,
      "TEST_RATE_LIMITED",
      "Test rate limit reached."
    ));
    app.get("/resource", (_req, res) => res.json({ status: "ok" }));

    const server = app.listen(0);
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No TCP address");
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const first = await fetch(`${baseUrl}/resource`);
      const second = await fetch(`${baseUrl}/resource`);
      const third = await fetch(`${baseUrl}/resource`);

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(third.status).toBe(429);
      expect(third.headers.get("ratelimit")).toBeTruthy();
      expect(await third.json()).toMatchObject({
        error: {
          code: "TEST_RATE_LIMITED",
          message: "Test rate limit reached.",
          retryAfterSeconds: 60
        }
      });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  });
});
