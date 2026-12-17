import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { app } from "../app";
import { env } from "../config/env";
import { databaseConfigured, pool } from "../db/pool";
import { hashPassword } from "../auth/password";

const enabled = Boolean(
  databaseConfigured &&
  env.LABTRACE_ADMIN_TOKEN &&
  env.LABTRACE_ADMIN_TOKEN.length >= 32
);
const authDescribe = enabled ? describe : describe.skip;
const createdUserIds: string[] = [];
const createdExperimentIds: string[] = [];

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

function readCookies(response: Response): { session: string; csrf: string; cookieHeader: string } {
  const joined = response.headers.get("set-cookie") ?? "";
  const session = joined.match(/labtrace_session=([^;,\s]+)/)?.[1];
  const csrf = joined.match(/labtrace_csrf=([^;,\s]+)/)?.[1];
  if (!session || !csrf) throw new Error("Authentication response did not set both session and CSRF cookies.");
  return {
    session,
    csrf,
    cookieHeader: `labtrace_session=${session}; labtrace_csrf=${csrf}`
  };
}

function jsonHeaders(cookieHeader?: string, csrf?: string): HeadersInit {
  return {
    ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    ...(csrf ? { "X-Labtrace-CSRF": csrf } : {}),
    "Content-Type": "application/json"
  };
}

authDescribe("account bootstrap and session authentication", () => {
  afterAll(async () => {
    if (!pool) return;
    for (const id of createdExperimentIds) {
      await pool.query("DELETE FROM experiments WHERE id = $1", [id]);
    }
    for (const id of createdUserIds) {
      await pool.query("DELETE FROM users WHERE id = $1", [id]);
    }
  });

  it("bootstraps the first owner, signs in, checks roles and revokes sessions", async () => {
    const email = `owner-${randomUUID()}@labtrace.test`;
    const password = "A strong LABTRACE integration password";
    const displayName = "LABTRACE Integration Owner";
    const viewerEmail = `viewer-${randomUUID()}@labtrace.test`;
    const viewerPassword = "A strong viewer integration password";

    await withServer(async (baseUrl) => {
      const statusBefore = await fetch(`${baseUrl}/api/v1/auth/status`);
      const statusBody = await statusBefore.json() as { bootstrapRequired: boolean };
      expect(statusBody.bootstrapRequired).toBe(true);

      const bootstrapResponse = await fetch(`${baseUrl}/api/v1/auth/bootstrap`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.LABTRACE_ADMIN_TOKEN}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ email, displayName, password })
      });
      expect(bootstrapResponse.status).toBe(201);
      const ownerCookies = readCookies(bootstrapResponse);
      const ownerBody = await bootstrapResponse.json() as {
        user: { id: string; email: string; role: string };
      };
      createdUserIds.push(ownerBody.user.id);
      expect(ownerBody.user).toMatchObject({ email, role: "owner" });

      const statusAfter = await fetch(`${baseUrl}/api/v1/auth/status`);
      expect(await statusAfter.json()).toMatchObject({ bootstrapRequired: false });

      const meResponse = await fetch(`${baseUrl}/api/v1/auth/me`, {
        headers: { Cookie: ownerCookies.cookieHeader }
      });
      expect(meResponse.status).toBe(200);
      expect(await meResponse.json()).toMatchObject({
        authenticated: true,
        user: { email, role: "owner" }
      });

      const repeatedBootstrap = await fetch(`${baseUrl}/api/v1/auth/bootstrap`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.LABTRACE_ADMIN_TOKEN}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          email: `second-${randomUUID()}@labtrace.test`,
          displayName,
          password
        })
      });
      expect(repeatedBootstrap.status).toBe(409);

      const ownerExperiment = await fetch(`${baseUrl}/api/v1/research/experiments`, {
        method: "POST",
        headers: jsonHeaders(ownerCookies.cookieHeader, ownerCookies.csrf),
        body: JSON.stringify({
          title: `Owner role integration ${randomUUID()}`,
          outcomeStatus: "inconclusive",
          isSynthetic: true
        })
      });
      expect(ownerExperiment.status).toBe(201);
      const ownerExperimentBody = await ownerExperiment.json() as { experiment: { id: string } };
      createdExperimentIds.push(ownerExperimentBody.experiment.id);

      const workspace = await pool!.query<{ id: string }>(
        "SELECT id FROM workspaces WHERE is_default = TRUE LIMIT 1"
      );
      const workspaceId = workspace.rows[0]!.id;
      const viewerPasswordHash = await hashPassword(viewerPassword);
      const viewer = await pool!.query<{ id: string }>(
        `INSERT INTO users (email, display_name, password_hash)
         VALUES (lower($1), 'Read-only Viewer', $2)
         RETURNING id`,
        [viewerEmail, viewerPasswordHash]
      );
      const viewerId = viewer.rows[0]!.id;
      createdUserIds.push(viewerId);
      await pool!.query(
        "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'viewer')",
        [workspaceId, viewerId]
      );

      const invalidLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: viewerEmail, password: "incorrect password value" })
      });
      expect(invalidLogin.status).toBe(401);

      const viewerLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: viewerEmail, password: viewerPassword })
      });
      expect(viewerLogin.status).toBe(200);
      const viewerCookies = readCookies(viewerLogin);

      const deniedWrite = await fetch(`${baseUrl}/api/v1/research/experiments`, {
        method: "POST",
        headers: jsonHeaders(viewerCookies.cookieHeader, viewerCookies.csrf),
        body: JSON.stringify({
          title: `Viewer forbidden write ${randomUUID()}`,
          outcomeStatus: "inconclusive",
          isSynthetic: true
        })
      });
      expect(deniedWrite.status).toBe(403);
      expect(await deniedWrite.json()).toMatchObject({
        error: { code: "INSUFFICIENT_ROLE" }
      });

      const csrfDenied = await fetch(`${baseUrl}/api/v1/research/experiments`, {
        method: "POST",
        headers: jsonHeaders(viewerCookies.cookieHeader, "incorrect-csrf-token"),
        body: JSON.stringify({
          title: `CSRF forbidden write ${randomUUID()}`,
          outcomeStatus: "inconclusive",
          isSynthetic: true
        })
      });
      expect(csrfDenied.status).toBe(403);
      expect(await csrfDenied.json()).toMatchObject({
        error: { code: "CSRF_VALIDATION_FAILED" }
      });

      const viewerLogout = await fetch(`${baseUrl}/api/v1/auth/logout`, {
        method: "POST",
        headers: jsonHeaders(viewerCookies.cookieHeader, viewerCookies.csrf)
      });
      expect(viewerLogout.status).toBe(200);

      const revokedMe = await fetch(`${baseUrl}/api/v1/auth/me`, {
        headers: { Cookie: viewerCookies.cookieHeader }
      });
      expect(revokedMe.status).toBe(401);
    });
  });
});
