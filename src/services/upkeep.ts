import { database } from "../db/pool";

const EVERY_MS = 6 * 60 * 60_000;

/** Removes what nobody can use any more. Safe to run from several instances at once. */
export async function tidyUp(): Promise<void> {
  const db = database();
  await db.query("DELETE FROM rate_limits WHERE resets_at < now()");
  await db.query("DELETE FROM user_sessions WHERE least(expires_at, coalesce(revoked_at, expires_at)) < now() - interval '30 days'");
  await db.query("DELETE FROM workspace_invitations WHERE accepted_at IS NULL AND least(expires_at, coalesce(revoked_at, expires_at)) < now() - interval '30 days'");
}

export function keepTidy(): void {
  const run = () => { tidyUp().catch((error: Error) => console.error(JSON.stringify({ level: "warn", event: "upkeep.failed", errorName: error.name }))); };
  setTimeout(run, 60_000).unref();
  setInterval(run, EVERY_MS).unref();
}
