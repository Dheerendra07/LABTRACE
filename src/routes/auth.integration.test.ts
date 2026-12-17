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
const createdInvitationIds: string[] = [];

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
    for (const id of createdInvitationIds) {
      await pool.query("DELETE FROM workspace_invitations WHERE id = $1", [id]);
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

      const viewerInviteResponse = await fetch(`${baseUrl}/api/v1/auth/invitations`, {
        method: "POST",
        headers: jsonHeaders(ownerCookies.cookieHeader, ownerCookies.csrf),
        body: JSON.stringify({ email: viewerEmail, role: "viewer" })
      });
      expect(viewerInviteResponse.status).toBe(201);
      const viewerInviteBody = await viewerInviteResponse.json() as {
        invitation: { id: string; token: string; email: string; role: string };
        delivery: string;
      };
      createdInvitationIds.push(viewerInviteBody.invitation.id);
      expect(viewerInviteBody.invitation).toMatchObject({ email: viewerEmail, role: "viewer" });
      expect(viewerInviteBody.delivery).toBe("manual_link");

      const preview = await fetch(`${baseUrl}/api/v1/auth/invitations/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: viewerInviteBody.invitation.token })
      });
      expect(preview.status).toBe(200);
      expect(await preview.json()).toMatchObject({
        invitation: { email: viewerEmail, role: "viewer" }
      });

      const accepted = await fetch(`${baseUrl}/api/v1/auth/invitations/accept`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: viewerInviteBody.invitation.token,
          displayName: "Read-only Viewer",
          password: viewerPassword
        })
      });
      expect(accepted.status).toBe(201);
      const viewerCookies = readCookies(accepted);
      const acceptedBody = await accepted.json() as { user: { id: string; email: string; role: string } };
      createdUserIds.push(acceptedBody.user.id);
      expect(acceptedBody.user).toMatchObject({ email: viewerEmail, role: "viewer" });

      const reusedInvite = await fetch(`${baseUrl}/api/v1/auth/invitations/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: viewerInviteBody.invitation.token })
      });
      expect(reusedInvite.status).toBe(404);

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

      const memberList = await fetch(`${baseUrl}/api/v1/auth/members`, {
        headers: { Cookie: ownerCookies.cookieHeader }
      });
      expect(memberList.status).toBe(200);
      const memberListBody = await memberList.json() as { members: Array<{ id: string; role: string }> };
      expect(memberListBody.members.some((member) => member.id === acceptedBody.user.id && member.role === "viewer")).toBe(true);

      const roleUpdated = await fetch(`${baseUrl}/api/v1/auth/members/${acceptedBody.user.id}/role`, {
        method: "PATCH",
        headers: jsonHeaders(ownerCookies.cookieHeader, ownerCookies.csrf),
        body: JSON.stringify({ role: "researcher" })
      });
      expect(roleUpdated.status).toBe(200);

      const revokeInviteCreate = await fetch(`${baseUrl}/api/v1/auth/invitations`, {
        method: "POST",
        headers: jsonHeaders(ownerCookies.cookieHeader, ownerCookies.csrf),
        body: JSON.stringify({ email: `revoked-${randomUUID()}@labtrace.test`, role: "viewer" })
      });
      expect(revokeInviteCreate.status).toBe(201);
      const revokeInviteBody = await revokeInviteCreate.json() as { invitation: { id: string; token: string } };
      createdInvitationIds.push(revokeInviteBody.invitation.id);
      const revokeResponse = await fetch(`${baseUrl}/api/v1/auth/invitations/${revokeInviteBody.invitation.id}/revoke`, {
        method: "POST",
        headers: jsonHeaders(ownerCookies.cookieHeader, ownerCookies.csrf)
      });
      expect(revokeResponse.status).toBe(200);
      const revokedPreview = await fetch(`${baseUrl}/api/v1/auth/invitations/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: revokeInviteBody.invitation.token })
      });
      expect(revokedPreview.status).toBe(404);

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
