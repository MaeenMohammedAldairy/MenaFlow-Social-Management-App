/**
 * What a failed product-extraction attempt does next.
 *
 * Two failure kinds need opposite handling. A provider or parsing fault is
 * worth retrying soon, and after five attempts the job is failed so it stops
 * consuming queue slots. An exhausted AI quota is neither: it is a billing
 * state that lifts on its own at the start of the next period, so spending
 * attempts on it converts a temporary limit into permanent data loss — the
 * merchant upgrades or waits, and the messages are never extracted because
 * their jobs are already `failed`.
 *
 * Quota exhaustion therefore keeps the job `pending`, does not consume an
 * attempt, and postpones the whole workspace queue: every other pending job
 * would fail the same way in the next few seconds, and each of those failures
 * would burn an attempt too.
 */

export const QUOTA_EXHAUSTED_REASON_PREFIX = "SUBSCRIPTION_LIMIT_REACHED";
export const EXTRACTION_MAX_ATTEMPTS = 5;
export const EXTRACTION_PROVIDER_MAX_ATTEMPTS = 10;
export const EXTRACTION_BASE_RETRY_DELAY_MS = 30_000;
export const EXTRACTION_MAX_RETRY_DELAY_MS = 60 * 60_000;
export const EXTRACTION_PROVIDER_BACKOFF_BASE_MS = 15 * 60_000;
export const EXTRACTION_PROVIDER_BACKOFF_MAX_MS = 6 * 60 * 60_000;
export const EXTRACTION_GATEWAY_RETRY_BASE_MS = 2 * 60_000;
export const EXTRACTION_GATEWAY_RETRY_MAX_MS = 30 * 60_000;
export const EXTRACTION_GATEWAY_MAX_ATTEMPTS = 6;
export const EXTRACTION_COOLING_DOWN_MIN_DELAY_MS = 60_000;
export const DEFAULT_EXTRACTION_QUOTA_PAUSE_MS = 6 * 60 * 60_000;
/**
 * How long a storage-quota refusal (HTTP 402 from Supabase Storage, e.g.
 * `PRODUCT_VISION_MEDIA_READ_FAILED:READ_HTTP_402`) parks the job. The org
 * quota refills at the billing-cycle reset, which we cannot read from here,
 * so the park is a long sleep rather than a countdown: every wake re-tests
 * the read path, and a wake inside the restriction costs one refused request
 * instead of the whole retry ladder of downloads that can never succeed.
 */
export const EXTRACTION_STORAGE_QUOTA_PAUSE_MS = 6 * 60 * 60_000;

const MIN_EXTRACTION_QUOTA_PAUSE_MS = 5 * 60_000;
const TRANSIENT_PROVIDER_REASON_PATTERN =
  /^(?:OPENAI|GEMINI)_(?:HTTP_)?(?:429|503)$/;
const GATEWAY_PROVIDER_REASON_PATTERN =
  /^(?:OPENAI|GEMINI)_(?:HTTP_)?(?:502|504)$/;
const PROVIDER_AUTH_REASON_PATTERN =
  /^(?:(?:OPENAI|GEMINI)_(?:HTTP_)?40(?:1|3)|MISSING_(?:AI_PROVIDER|OPENAI|GEMINI)_KEY)$/;

/** True when the reason is the subscription quota, not a provider fault. */
export function isQuotaExhaustedReason(
  reason: string | null | undefined,
): boolean {
  return Boolean(reason?.trim().startsWith(QUOTA_EXHAUSTED_REASON_PREFIX));
}

const STORAGE_QUOTA_REASON_PATTERN =
  /^(?:PRODUCT_VISION_MEDIA_READ_FAILED:READ_HTTP_402|(?:SUPABASE|R2)_STORAGE_(?:READ|SIGN|UPLOAD)_HTTP_402)$/;

/**
 * True when the failure is the storage org-quota refusal (HTTP 402), not a
 * missing object (400/404) or a transient storage fault. While the org is
 * restricted every read/sign/upload returns 402, so retrying on the normal
 * ladder only re-downloads photos that cannot be served and burns the
 * attempt budget — the December 2026 incident dead-lettered three jobs
 * exactly this way before the egress quota reset.
 */
export function isStorageQuotaExhaustedReason(
  reason: string | null | undefined,
): boolean {
  const normalized = reason?.trim();
  return Boolean(normalized && STORAGE_QUOTA_REASON_PATTERN.test(normalized));
}

/** True when an upstream AI provider failed authentication/authorization or lacks a key. */
export function isProviderAuthFailureReason(
  reason: string | null | undefined,
): boolean {
  const normalized = reason?.trim();
  return Boolean(normalized && PROVIDER_AUTH_REASON_PATTERN.test(normalized));
}

/** True when an upstream AI provider hit a brief gateway/availability error (502/504/unavailable). */
export function isGatewayProviderFailureReason(
  reason: string | null | undefined,
): boolean {
  const normalized = reason?.trim();
  if (!normalized) return false;
  return (
    normalized === "AI_PROVIDER_UNAVAILABLE" ||
    GATEWAY_PROVIDER_REASON_PATTERN.test(normalized)
  );
}

/** True when an upstream AI provider signaled transient throttling or overload (429/503/cooldown). */
export function isTransientProviderFailureReason(
  reason: string | null | undefined,
): boolean {
  const normalized = reason?.trim();
  if (!normalized) return false;
  return (
    normalized === "AI_PROVIDER_COOLING_DOWN" ||
    TRANSIENT_PROVIDER_REASON_PATTERN.test(normalized)
  );
}

/** Reads `retryAtMs` from `AiProvidersCoolingDownError` without importing the dispatcher. */
export function extractCoolingDownRetryAtMs(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const { name, retryAtMs } = error as { name?: unknown; retryAtMs?: unknown };
  return name === "AiProvidersCoolingDownError" &&
    typeof retryAtMs === "number" &&
    Number.isFinite(retryAtMs)
    ? retryAtMs
    : null;
}

/** How long the queue waits after the quota runs out. */
export function resolveExtractionQuotaPauseMs(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const parsed = Number.parseInt(
    env.PRODUCT_EXTRACTION_QUOTA_PAUSE_MS?.trim() ?? "",
    10,
  );
  if (!Number.isFinite(parsed) || parsed < 1) {
    return DEFAULT_EXTRACTION_QUOTA_PAUSE_MS;
  }
  return Math.max(MIN_EXTRACTION_QUOTA_PAUSE_MS, parsed);
}

/** Exponential backoff for ordinary faults: 30s, 60s, 120s … capped at an hour. */
export function extractionRetryDelayMs(attempts: number): number {
  const attempt = Number.isFinite(attempts) ? Math.max(1, attempts) : 1;
  return Math.min(
    EXTRACTION_MAX_RETRY_DELAY_MS,
    EXTRACTION_BASE_RETRY_DELAY_MS * 2 ** (attempt - 1),
  );
}

/** Exponential backoff for transient provider throttling: 15m, 30m, 1h, 2h, 4h, capped at 6h. */
export function extractionProviderBackoffDelayMs(attempts: number): number {
  const attempt = Number.isFinite(attempts) ? Math.max(1, attempts) : 1;
  return Math.min(
    EXTRACTION_PROVIDER_BACKOFF_MAX_MS,
    EXTRACTION_PROVIDER_BACKOFF_BASE_MS * 2 ** (attempt - 1),
  );
}

export function extractionGatewayRetryDelayMs(attempts: number): number {
  const attempt = Number.isFinite(attempts) ? Math.max(1, attempts) : 1;
  return Math.min(
    EXTRACTION_GATEWAY_RETRY_MAX_MS,
    EXTRACTION_GATEWAY_RETRY_BASE_MS * 2 ** (attempt - 1),
  );
}

export type ExtractionFailurePlan =
  | {
      kind: "quota_pause";
      status: "pending";
      nextRunAt: Date;
      /** The attempt counter is given back; the quota, not the job, failed. */
      consumeAttempt: false;
      /** Other pending jobs of the workspace would fail identically. */
      pauseWorkspaceQueue: true;
    }
  | {
      kind: "storage_pause";
      status: "pending";
      nextRunAt: Date;
      /** The attempt counter is given back; the org quota, not the job, failed. */
      consumeAttempt: false;
      /** Other pending jobs of the workspace would fail identically. */
      pauseWorkspaceQueue: true;
    }
  | {
      kind: "provider_backoff";
      status: "pending";
      nextRunAt: Date;
      /** False when the dispatcher was already cooling down and skipped the call. */
      consumeAttempt: boolean;
      /** Postpone sibling pending jobs without marking them quota-paused. */
      pauseWorkspaceQueue: true;
    }
  | {
      kind: "retry";
      status: "pending";
      nextRunAt: Date;
      consumeAttempt: true;
      pauseWorkspaceQueue: false;
    }
  | {
      kind: "attempts_exhausted";
      status: "failed";
      nextRunAt: Date;
      consumeAttempt: true;
      pauseWorkspaceQueue: false;
    };

export function planExtractionFailure(input: {
  reason: string | null | undefined;
  /** Attempts already spent, counting the one that just failed. */
  attempts: number;
  now?: Date;
  maxAttempts?: number;
  gatewayMaxAttempts?: number;
  providerMaxAttempts?: number;
  quotaPauseMs?: number;
  /** Park duration for a storage-quota (402) refusal; defaults to 6h. */
  storagePauseMs?: number;
  coolingDownRetryAtMs?: number | null;
  /** Latest in-process workspace backoff deadline so concurrent batch jobs never wake earlier. */
  workspaceBackoffUntilMs?: number | null;
  /**
   * Randomness source for retry jitter. Production passes `Math.random`: a
   * batch that fails together used to be rescheduled for the same instant,
   * waking as a herd against the provider that had just throttled it.
   * Omitted (tests) keeps schedules exact. Jitter only ever delays further,
   * never before the computed target or a workspace floor.
   */
  random?: () => number;
}): ExtractionFailurePlan {
  const now = input.now ?? new Date();
  const jitterAfter = (targetMs: number): number => {
    if (!input.random) return targetMs;
    const spread = Math.min(
      60_000,
      Math.max(0, targetMs - now.getTime()) * 0.25,
    );
    const roll = input.random();
    const unit = Number.isFinite(roll) ? Math.min(1, Math.max(0, roll)) : 0;
    return targetMs + Math.floor(unit * spread);
  };
  if (isQuotaExhaustedReason(input.reason)) {
    const pauseMs = input.quotaPauseMs ?? DEFAULT_EXTRACTION_QUOTA_PAUSE_MS;
    return {
      kind: "quota_pause",
      status: "pending",
      nextRunAt: new Date(now.getTime() + pauseMs),
      consumeAttempt: false,
      pauseWorkspaceQueue: true,
    };
  }
  // Storage org-quota refusal (402): the photos are stored, the read path is
  // refused until the billing cycle resets. Same shape as the AI quota pause
  // — pending, attempt refunded, workspace queue postponed — so the job
  // wakes by itself after the reset instead of dead-lettering on the ladder.
  if (isStorageQuotaExhaustedReason(input.reason)) {
    const pauseMs = input.storagePauseMs ?? EXTRACTION_STORAGE_QUOTA_PAUSE_MS;
    return {
      kind: "storage_pause",
      status: "pending",
      nextRunAt: new Date(jitterAfter(now.getTime() + pauseMs)),
      consumeAttempt: false,
      pauseWorkspaceQueue: true,
    };
  }
  // Authentication/credential failures (401/403/missing key) are configuration
  // faults, never transient throttles — fail immediately instead of spinning,
  // even when wrapped in `AiProvidersCoolingDownError`.
  if (isProviderAuthFailureReason(input.reason)) {
    return {
      kind: "attempts_exhausted",
      status: "failed",
      nextRunAt: now,
      consumeAttempt: true,
      pauseWorkspaceQueue: false,
    };
  }
  // Invalid input syntax is deterministic for a given payload: the identical
  // insert will reject five times in a row. Fail fast instead of burning the
  // attempt ladder. (The live cluster was a suggestions insert whose inputs
  // are now sanitized at the boundary — 13–16 Dec 2026, none since; if one
  // returns it should be loud, not retried into silence.)
  if (input.reason === "DATABASE_ERROR:22P02") {
    return {
      kind: "attempts_exhausted",
      status: "failed",
      nextRunAt: now,
      consumeAttempt: true,
      pauseWorkspaceQueue: false,
    };
  }
  const attempts = Number.isFinite(input.attempts) ? input.attempts : 0;
  const providerMaxAttempts =
    input.providerMaxAttempts ?? EXTRACTION_PROVIDER_MAX_ATTEMPTS;
  const workspaceFloorMs =
    typeof input.workspaceBackoffUntilMs === "number" &&
    Number.isFinite(input.workspaceBackoffUntilMs)
      ? input.workspaceBackoffUntilMs
      : 0;
  if (
    typeof input.coolingDownRetryAtMs === "number" &&
    Number.isFinite(input.coolingDownRetryAtMs) &&
    attempts <= providerMaxAttempts
  ) {
    const minResume = now.getTime() + EXTRACTION_COOLING_DOWN_MIN_DELAY_MS;
    return {
      kind: "provider_backoff",
      status: "pending",
      nextRunAt: new Date(
        jitterAfter(
          Math.max(minResume, input.coolingDownRetryAtMs, workspaceFloorMs),
        ),
      ),
      consumeAttempt: false,
      pauseWorkspaceQueue: true,
    };
  }
  if (isTransientProviderFailureReason(input.reason)) {
    if (attempts < providerMaxAttempts) {
      const targetMs = Math.max(
        now.getTime() + extractionProviderBackoffDelayMs(attempts),
        workspaceFloorMs,
      );
      return {
        kind: "provider_backoff",
        status: "pending",
        nextRunAt: new Date(jitterAfter(targetMs)),
        consumeAttempt: true,
        pauseWorkspaceQueue: true,
      };
    }
    return {
      kind: "attempts_exhausted",
      status: "failed",
      nextRunAt: now,
      consumeAttempt: true,
      pauseWorkspaceQueue: false,
    };
  }
  if (isGatewayProviderFailureReason(input.reason)) {
    const gatewayMax =
      input.gatewayMaxAttempts ?? EXTRACTION_GATEWAY_MAX_ATTEMPTS;
    if (attempts < gatewayMax) {
      return {
        kind: "retry",
        status: "pending",
        nextRunAt: new Date(
          jitterAfter(now.getTime() + extractionGatewayRetryDelayMs(attempts)),
        ),
        consumeAttempt: true,
        pauseWorkspaceQueue: false,
      };
    }
    return {
      kind: "attempts_exhausted",
      status: "failed",
      nextRunAt: now,
      consumeAttempt: true,
      pauseWorkspaceQueue: false,
    };
  }
  const maxAttempts = input.maxAttempts ?? EXTRACTION_MAX_ATTEMPTS;
  if (attempts < maxAttempts) {
    return {
      kind: "retry",
      status: "pending",
      nextRunAt: new Date(
        jitterAfter(now.getTime() + extractionRetryDelayMs(attempts)),
      ),
      consumeAttempt: true,
      pauseWorkspaceQueue: false,
    };
  }
  return {
    kind: "attempts_exhausted",
    status: "failed",
    nextRunAt: now,
    consumeAttempt: true,
    pauseWorkspaceQueue: false,
  };
}

/**
 * What a batch of messages will cost in AI quota.
 *
 * One extraction is one metered generation; a response the grounding rejects is
 * retried once against the other provider, which is metered again. The estimate
 * is therefore a range, and the honest number to show a merchant before he
 * queues two hundred messages is the low end plus the fact that the high end
 * exists.
 */
export const GENERATIONS_PER_EXTRACTION = 1;
export const GENERATIONS_PER_EXTRACTION_WITH_RETRY = 2;

export type ExtractionQuotaEstimate = {
  messages: number;
  estimatedGenerations: number;
  worstCaseGenerations: number;
  used: number;
  limit: number;
  remaining: number;
  /** True when every message in the batch fits in what is left. */
  fitsWithinQuota: boolean;
  /** How many of the batch can run before the queue has to wait. */
  messagesWithinQuota: number;
};

export function estimateExtractionQuota(input: {
  messages: number;
  used: number;
  limit: number;
}): ExtractionQuotaEstimate {
  const messages = Math.max(0, Math.trunc(input.messages) || 0);
  const used = Math.max(0, Math.trunc(input.used) || 0);
  const limit = Math.max(0, Math.trunc(input.limit) || 0);
  const remaining = Math.max(0, limit - used);
  const estimatedGenerations = messages * GENERATIONS_PER_EXTRACTION;
  return {
    messages,
    estimatedGenerations,
    worstCaseGenerations: messages * GENERATIONS_PER_EXTRACTION_WITH_RETRY,
    used,
    limit,
    remaining,
    fitsWithinQuota: estimatedGenerations <= remaining,
    messagesWithinQuota: Math.min(messages, remaining),
  };
}
