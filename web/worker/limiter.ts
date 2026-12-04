import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";

export type UsageKind = "message" | "upload";

export interface Verdict {
  ok: boolean;
  /** Set when refused: seconds until the exhausted window resets. */
  retryAfter?: number;
  reason?: string;
}

/**
 * Per-user usage counters, one Durable Object per user (addressed by their Cognito `sub`). A Durable
 * Object processes one request at a time, so check-and-increment is atomic: concurrent requests
 * can't both slip under a limit the way they could with an eventually consistent store like KV.
 */
export class UsageLimiter extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS usage (kind TEXT NOT NULL, bucket TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (kind, bucket))",
    );
  }

  /** Counts one use of `kind` if it stays within both the per-minute and per-day limits. */
  take(kind: UsageKind, perMinute: number, perDay: number): Verdict {
    const now = new Date();
    const day = `d:${now.toISOString().slice(0, 10)}`; // UTC day
    const minute = `m:${now.toISOString().slice(0, 16)}`;
    const sql = this.ctx.storage.sql;
    // Old windows are never read again; dropping them keeps the table to a handful of rows.
    sql.exec("DELETE FROM usage WHERE kind = ? AND bucket NOT IN (?, ?)", kind, day, minute);

    const count = (bucket: string) =>
      (sql.exec<{ count: number }>("SELECT count FROM usage WHERE kind = ? AND bucket = ?", kind, bucket).toArray()[0]
        ?.count ?? 0);

    if (count(day) >= perDay) {
      const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
      return {
        ok: false,
        retryAfter: Math.ceil((midnight - now.getTime()) / 1000),
        reason: `Daily limit reached (${perDay} ${kind}s per day). It resets at 00:00 UTC.`,
      };
    }
    if (count(minute) >= perMinute) {
      return {
        ok: false,
        retryAfter: 60 - now.getUTCSeconds(),
        reason: `Too many ${kind}s in a short time (${perMinute} per minute). Try again in a minute.`,
      };
    }
    for (const bucket of [day, minute]) {
      sql.exec(
        "INSERT INTO usage (kind, bucket, count) VALUES (?, ?, 1) ON CONFLICT (kind, bucket) DO UPDATE SET count = count + 1",
        kind,
        bucket,
      );
    }
    return { ok: true };
  }
}

export function checkUsage(env: Env, sub: string, kind: UsageKind, demo: boolean): Promise<Verdict> {
  const limiter = env.USAGE_LIMITER.get(env.USAGE_LIMITER.idFromName(sub));
  if (kind === "upload") return limiter.take(kind, Number(env.UPLOADS_PER_MINUTE), Number(env.UPLOADS_PER_DAY));
  return demo
    ? limiter.take(kind, Number(env.DEMO_MESSAGES_PER_MINUTE), Number(env.DEMO_MESSAGES_PER_DAY))
    : limiter.take(kind, Number(env.MESSAGES_PER_MINUTE), Number(env.MESSAGES_PER_DAY));
}
