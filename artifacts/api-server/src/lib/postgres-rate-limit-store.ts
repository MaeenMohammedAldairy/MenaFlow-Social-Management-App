import { createHash } from "node:crypto";
import type { Store } from "express-rate-limit";

type Queryable = {
  query: (
    text: string,
    values?: unknown[],
  ) => Promise<{ rows: Record<string, unknown>[] }>;
};

/** Atomic fixed-window counters shared by API replicas. Keys are hashed so the
 * table does not retain raw IP addresses or user IDs. Each limiter gets its own
 * namespace and window. Database failures propagate (fail closed). */
export class PostgresRateLimitStore implements Store {
  readonly localKeys = false;
  readonly prefix: string;
  private windowMs = 60_000;
  private increments = 0;
  private readonly pool: Queryable;

  constructor(
    pool: Queryable,
    namespace: string,
  ) {
    this.pool = pool;
    this.prefix = `menaflow:${namespace}:`;
  }

  init(options: { windowMs: number }): void {
    this.windowMs = options.windowMs;
  }

  private key(value: string): string {
    return createHash("sha256").update(this.prefix).update(value).digest("hex");
  }

  async increment(
    value: string,
  ): Promise<{ totalHits: number; resetTime: Date }> {
    const result = await this.pool.query(
      `
      INSERT INTO public.mena_rate_limit_counters (key_hash, hits, reset_at)
      VALUES ($1, 1, statement_timestamp() + ($2 * interval '1 millisecond'))
      ON CONFLICT (key_hash) DO UPDATE SET
        hits = CASE WHEN mena_rate_limit_counters.reset_at <= statement_timestamp()
                    THEN 1 ELSE LEAST(mena_rate_limit_counters.hits::bigint + 1, 2147483647)::integer END,
        reset_at = CASE WHEN mena_rate_limit_counters.reset_at <= statement_timestamp()
                        THEN statement_timestamp() + ($2 * interval '1 millisecond')
                        ELSE mena_rate_limit_counters.reset_at END
      RETURNING hits, reset_at`,
      [this.key(value), this.windowMs],
    );
    const row = result.rows[0];
    // Best-effort bounded cleanup; failures must not turn a valid count into a
    // server error. Expired entries otherwise disappear as their keys recur.
    if (++this.increments % 1000 === 0) {
      void this.pool
        .query(
          `DELETE FROM public.mena_rate_limit_counters WHERE key_hash IN
        (SELECT key_hash FROM public.mena_rate_limit_counters WHERE reset_at < statement_timestamp() - interval '1 hour' LIMIT 1000)`,
        )
        .catch(() => undefined);
    }
    return {
      totalHits: Number(row.hits),
      resetTime: new Date(row.reset_at as string | Date),
    };
  }

  async decrement(value: string): Promise<void> {
    await this.pool.query(
      "UPDATE public.mena_rate_limit_counters SET hits = GREATEST(hits - 1, 0) WHERE key_hash = $1 AND reset_at > statement_timestamp()",
      [this.key(value)],
    );
  }

  async resetKey(value: string): Promise<void> {
    await this.pool.query(
      "DELETE FROM public.mena_rate_limit_counters WHERE key_hash = $1",
      [this.key(value)],
    );
  }
}
