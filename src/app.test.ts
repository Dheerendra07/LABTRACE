import { describe, expect, it } from "vitest";
import { app } from "./app";

describe("LABTRACE API", () => {
  it("exposes a health endpoint", async () => {
    const server = app.listen(0);
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No TCP address");
      const response = await fetch(`http://127.0.0.1:${address.port}/health`);
      expect(response.status).toBe(200);
      const body = await response.json() as { status: string; service: string };
      expect(body.status).toBe("ok");
      expect(body.service).toBe("labtrace-api");
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it("returns a structured 404", async () => {
    const server = app.listen(0);
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No TCP address");
      const response = await fetch(`http://127.0.0.1:${address.port}/missing`);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({
        error: { code: "NOT_FOUND", message: "Route not found" }
      });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});
