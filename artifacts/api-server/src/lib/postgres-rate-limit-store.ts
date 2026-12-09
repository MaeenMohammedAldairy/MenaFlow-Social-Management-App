import { createHash } from "node:crypto";
import type { ClientRateLimitInfo, Store } from "express-rate-limit";

export type RateLimitQueryable = {
  query: (
    text: string,
    values?: unknown[],
  ) => Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>;
};

export type RateLimitStoreMode = "postgres" | "memory";

const TRANSIENT_PG_UNAVAILABLE_CODES = new Set([
  "08000",
  "08001",
  "08003",
  "08004",
  "08006",
  "57P01",
  "57P02",
  "57P03",
]);

const TRANSIENT_NODE_NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "ENOTFOUND",
]);

export function resolveRateLimitStoreMode(
  env: NodeJS.ProcessEnv = process.env,
): RateLimitStoreMode {
  const raw = env.MENA_RATE_LIMIT_STORE?.trim();
  const mode = raw || (env.NODE_ENV === "production" ? "postgres" : "memory");
  if (mode !== "postgres" && mode !== "memory") {
    throw new Error("MENA_RATE_LIMIT_STORE must be postgres or memory");
  }
  return mode;
}

export function isTransientDatabaseUnavailableError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const code = (current as { code?: unknown }).code;
    if (
      typeof code === "string" &&
      (TRANSIENT_PG_UNAVAILABLE_CODES.has(code) ||
        TRANSIENT_NODE_NETWORK_CODES.has(code))
    ) {
      return true;
    }
    const message = (current as { message?: unknown }).message;
    if (
      typeof message === "string" &&
      /(?:connection terminated|timeout exceeded when trying to connect|sorry, too many clients already|the database system is starting up|terminating connection due to administrator command)/i.test(
        message,
      )
    ) {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Deletes expired fixed-window rows in bounded batches so long-lived tables
 * stay compact even when low-volume or serverless API processes restart before
 * hitting opportunistic inline cleanup thresholds.
 */
export async function purgeExpiredRateLimitCounters(
  queryable: RateLimitQueryable,
  batchSize = 5_000,
): Promise<number> {
  const safeBatchSize =
    Number.isInteger(batchSize) && batchSize > 0 ? batchSize : 5_000;
  const result = await queryable.query(
    `DELETE FROM public.mena_rate_limit_counters
     WHERE key_hash IN (
       SELECT key_hash FROM public.mena_rate_limit_counters
       WHERE reset_at < statement_timestamp() - interval '1 hour'
       LIMIT $1
     )
     RETURNING key_hash`,
    [safeBatchSize],
  );
  return typeof result.rowCount === "number"
    ? result.rowCount
    : result.rows.length;
}

/** Atomic fixed-window counters shared by API replicas. Keys are hashed so the
 * table does not retain raw IP addresses or user IDs. Each limiter gets its own
 * namespace and window. Database failures propagate (fail closed). */
export class PostgresRateLimitStore implements Store {
  readonly localKeys = false;
  readonly prefix: string;
  private windowMs = 60_000;
  private increments = 0;
  private readonly pool: RateLimitQueryable;

  constructor(
    pool: RateLimitQueryable,
    namespace: string,
  ) {
    this.pool = pool;
    this.prefix = `menaflow:${namespace}:`;
  }

  init(options: { windowMs: number }): void {
    if (!Number.isFinite(options.windowMs) || options.windowMs <= 0) {
      throw new RangeError("Rate limit windowMs must be a positive number");
    }
    this.windowMs = Math.max(1, Math.trunc(options.windowMs));
  }

  private key(value: string): string {
    return createHash("sha256").update(this.prefix).update(value).digest("hex");
  }

  async get(value: string): Promise<ClientRateLimitInfo | undefined> {
    const result = await this.pool.query(
      `SELECT hits, reset_at
       FROM public.mena_rate_limit_counters
       WHERE key_hash = $1 AND reset_at > statement_timestamp()`,
      [this.key(value)],
    );
    const row = result.rows[0];
    if (!row) return undefined;
    return {
      totalHits: Number(row.hits),
      resetTime: new Date(row.reset_at as string | Date),
    };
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
    // server error. Scheduled retention also runs via rate-limit-retention.
    if (++this.increments % 1000 === 0) {
      void purgeExpiredRateLimitCounters(this.pool, 1_000).catch(
        () => undefined,
      );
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

  async pruneExpired(batchSize = 5_000): Promise<number> {
    return purgeExpiredRateLimitCounters(this.pool, batchSize);
  }
}
