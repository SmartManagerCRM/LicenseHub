import { HttpError } from "./util";
import { one, run } from "./db";

/**
 * Fixed-window counter in D1. Returns the new count; throws 429 when over the limit.
 * Used both for general request limits and for failed-license-key attempts (brute-force protection).
 */
export async function hit(db: D1Database, bucket: string, windowSec: number, limit: number, cost = 1): Promise<number> {
  const win = Math.floor(Date.now() / 1000 / windowSec) * windowSec;
  await run(db, "INSERT INTO rate_limits (bucket, window_start, count) VALUES (?,?,?) ON CONFLICT(bucket, window_start) DO UPDATE SET count = count + ?", bucket, win, cost, cost);
  const row = await one<{ count: number }>(db, "SELECT count FROM rate_limits WHERE bucket = ? AND window_start = ?", bucket, win);
  const count = row?.count ?? cost;
  if (count > limit) throw new HttpError(429, "rate_limited", "Too many requests. Try again later.");
  return count;
}

export async function peek(db: D1Database, bucket: string, windowSec: number): Promise<number> {
  const win = Math.floor(Date.now() / 1000 / windowSec) * windowSec;
  return (await one<{ count: number }>(db, "SELECT count FROM rate_limits WHERE bucket = ? AND window_start = ?", bucket, win))?.count ?? 0;
}

/** Opportunistic cleanup so the table stays small on the free tier. */
export async function prune(db: D1Database) {
  await run(db, "DELETE FROM rate_limits WHERE window_start < ?", Math.floor(Date.now() / 1000) - 86400);
}
