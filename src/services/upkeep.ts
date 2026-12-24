import { database } from "../db/pool";

const EVERY_MS = 6 * 60 * 60_000;

/** Removes what nobody can use any more. Safe to run from several instances at once. */
export async function tidyUp(): Promise<void> {
  const db = database();
  await db.query("DELETE FROM rate_limits WHERE resets_at < now()");
  // Public facts nobody asked about lately. They can be looked up again.
  await db.query(`DELETE FROM registry_works w WHERE checked_at < now() - interval '45 days' AND NOT EXISTS (SELECT 1 FROM publications p WHERE p.doi = w.doi)`);
  await db.query("DELETE FROM registry_matches WHERE checked_at < now() - interval '180 days'");
  await db.query("DELETE FROM user_sessions WHERE least(expires_at, coalesce(revoked_at, expires_at)) < now() - interval '30 days'");
  await db.query("DELETE FROM workspace_invitations WHERE accepted_at IS NULL AND least(expires_at, coalesce(revoked_at, expires_at)) < now() - interval '30 days'");
}

export function keepTidy(): void {
  const run = () => { tidyUp().catch((error: Error) => console.error(JSON.stringify({ level: "warn", event: "upkeep.failed", errorName: error.name }))); };
  setTimeout(run, 60_000).unref();
  setInterval(run, EVERY_MS).unref();
}
