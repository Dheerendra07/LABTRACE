import type { ClientRateLimitInfo, Options, Store } from "express-rate-limit";
import { sha256 } from "../lib/text";
import { database } from "./pool";

/** Counts in PostgreSQL, so a restart does not reset them and several instances share them. */
export class DatabaseStore implements Store {
  private windowMs = 60_000;
  constructor(readonly prefix: string) {}

  init(options: Options): void { this.windowMs = options.windowMs; }
  private digest(key: string): string { return sha256(`${this.prefix}:${key}`); }

  async increment(key: string): Promise<ClientRateLimitInfo> {
    const result = await database().query<{ hits: number; resets_at: Date }>(
      `INSERT INTO rate_limits AS r (key, hits, resets_at) VALUES ($1, 1, now() + $2 * interval '1 millisecond')
       ON CONFLICT (key) DO UPDATE SET
         hits = CASE WHEN r.resets_at <= now() THEN 1 ELSE r.hits + 1 END,
         resets_at = CASE WHEN r.resets_at <= now() THEN excluded.resets_at ELSE r.resets_at END
       RETURNING hits, resets_at`, [this.digest(key), this.windowMs]);
    return { totalHits: result.rows[0]!.hits, resetTime: result.rows[0]!.resets_at };
  }

  async decrement(key: string): Promise<void> {
    await database().query("UPDATE rate_limits SET hits = greatest(hits - 1, 0) WHERE key = $1", [this.digest(key)]);
  }

  async resetKey(key: string): Promise<void> {
    await database().query("DELETE FROM rate_limits WHERE key = $1", [this.digest(key)]);
  }
}
