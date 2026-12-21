/**
 * B6a — approved decision #4 (2026-12-17): the four operational rate limits
 * of the extraction pipeline, as PRELIMINARY values behind feature flags,
 * until a load test measures them («القيم أولية حتى يقيسها اختبار الحَمل»).
 *
 * The four values, as approved:
 *   1. 20          — max extraction jobs claimed (and processed concurrently)
 *                    per queue pass.
 *   2. 72h         — job-age horizon: the age at which a parked job's
 *                    safety-net re-check gap reaches its maximum.
 *   3. ≤6–24h      — those re-check gaps stay inside [6h .. 24h].
 *   4. 3-in-15min  — explicit merchant reprocess presses per surface.
 *
 * Changing one value is an env edit, never a deploy. These are policy numbers,
 * not measurements: a load test is what turns them from «أولية» into measured
 * ones, and nothing here may be presented as a measured result before it is.
 */

const parseIntEnv = (raw: string | undefined, fallback: number): number => {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

// 1. Max extraction work per queue pass. The queue claims up to this many
//    jobs and processes them CONCURRENTLY (Promise.allSettled), so this is the
//    pipeline's concurrency ceiling, not just a page size.
export const DEFAULT_EXTRACTION_MAX_BATCH = 20;
export const MIN_EXTRACTION_MAX_BATCH = 1;
export const MAX_EXTRACTION_MAX_BATCH = 50;

export function resolveExtractionMaxBatch(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const parsed = parseIntEnv(
    env.PRODUCT_EXTRACTION_MAX_BATCH,
    DEFAULT_EXTRACTION_MAX_BATCH,
  );
  return Math.min(
    MAX_EXTRACTION_MAX_BATCH,
    Math.max(MIN_EXTRACTION_MAX_BATCH, parsed),
  );
}

// 2. Job-age horizon (the approved «72 ساعة»): a parked job at this age has
//    earned the maximum gap between safety-net re-checks.
export const DEFAULT_EXTRACTION_JOB_AGE_HORIZON_HOURS = 72;
export const MAX_EXTRACTION_JOB_AGE_HORIZON_HOURS = 168; // one week

export function resolveExtractionJobAgeHorizonMs(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const parsed = parseIntEnv(
    env.PRODUCT_EXTRACTION_JOB_AGE_HORIZON_HOURS,
    DEFAULT_EXTRACTION_JOB_AGE_HORIZON_HOURS,
  );
  const hours = Math.min(
    MAX_EXTRACTION_JOB_AGE_HORIZON_HOURS,
    Math.max(1, parsed),
  );
  return hours * 60 * 60_000;
}

// 3. Reschedule bounds (the approved «≤6-24س»): the gap between safety-net
//    re-checks of a parked job never drops below minMs once the job has aged,
//    and never exceeds maxMs at the horizon.
export const DEFAULT_EXTRACTION_RESCHEDULE_MIN_HOURS = 6;
export const DEFAULT_EXTRACTION_RESCHEDULE_MAX_HOURS = 24;

export function resolveExtractionRescheduleBounds(
  env: NodeJS.ProcessEnv = process.env,
): { minMs: number; maxMs: number } {
  const minHours = Math.max(
    1,
    parseIntEnv(
      env.PRODUCT_EXTRACTION_RESCHEDULE_MIN_HOURS,
      DEFAULT_EXTRACTION_RESCHEDULE_MIN_HOURS,
    ),
  );
  const maxHours = Math.max(
    minHours,
    parseIntEnv(
      env.PRODUCT_EXTRACTION_RESCHEDULE_MAX_HOURS,
      DEFAULT_EXTRACTION_RESCHEDULE_MAX_HOURS,
    ),
  );
  return { minMs: minHours * 60 * 60_000, maxMs: maxHours * 60 * 60_000 };
}

// 4. Manual reprocess rate limit (the approved «3 في 15 دقيقة»): explicit
//    merchant reprocess presses are precious (each one is a full AI re-read)
//    and easy to hammer, so they get their own sliding window.
export const DEFAULT_MANUAL_REPROCESS_LIMIT = 3;
export const DEFAULT_MANUAL_REPROCESS_WINDOW_MINUTES = 15;

export function resolveManualReprocessRateLimit(
  env: NodeJS.ProcessEnv = process.env,
): { limit: number; windowMs: number } {
  const limit = Math.max(
    1,
    parseIntEnv(
      env.PRODUCT_EXTRACTION_MANUAL_REPROCESS_LIMIT,
      DEFAULT_MANUAL_REPROCESS_LIMIT,
    ),
  );
  const minutes = Math.max(
    1,
    parseIntEnv(
      env.PRODUCT_EXTRACTION_MANUAL_REPROCESS_WINDOW_MINUTES,
      DEFAULT_MANUAL_REPROCESS_WINDOW_MINUTES,
    ),
  );
  return { limit, windowMs: minutes * 60_000 };
}

/**
 * Sliding-window check behind the manual-reprocess limit: is one more press
 * allowed given the timestamps of the presses already made? Pure policy — the
 * HTTP surface maps this onto its rate-limit store.
 */
export function isWithinManualReprocessLimit(
  recentAts: readonly (Date | string | number)[],
  now: Date | number,
  options: { limit: number; windowMs: number },
): boolean {
  const nowMs = now instanceof Date ? now.getTime() : now;
  const windowStart = nowMs - options.windowMs;
  const withinWindow = recentAts.filter((at) => {
    const atMs = at instanceof Date ? at.getTime() : new Date(at).getTime();
    return Number.isFinite(atMs) && atMs > windowStart && atMs <= nowMs;
  });
  return withinWindow.length < options.limit;
}
