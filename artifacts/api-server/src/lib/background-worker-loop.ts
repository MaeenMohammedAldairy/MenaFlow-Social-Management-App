export type BackgroundWorkerLoopHandle = {
  stop: () => Promise<void>;
};

export type BackgroundWorkerLoopOptions = {
  /**
   * Optional pre-run gate (e.g. pending DB migrations). Returning `false` skips
   * the pass without counting an error and retries within `holdRetryMs`.
   */
  beforeRun?: () => Promise<boolean>;
  /**
   * Return `true` when an error is already reported centrally (e.g. one
   * rate-limited SCHEMA_BEHIND_MIGRATIONS log instead of 24 stack traces).
   * State counters still record the error for `/readyz` snapshots.
   */
  suppressErrorLog?: (error: unknown) => boolean;
  /** Retry delay while `beforeRun` holds the loop (default min(interval, 5s)). */
  holdRetryMs?: number;
  /**
   * How often the same repeating fault is reported in full (default 5 minutes).
   * A worker whose pass throws every tick used to print a stack trace per tick
   * — 28,800 a day at the default interval — which buries the first occurrence
   * an operator actually needs. The counters in `/readyz` keep counting.
   */
  errorLogIntervalMs?: number;
  /**
   * Optional ceiling for adaptive idle backoff. When a pass returns `0`, the
   * next delay doubles from `idleIntervalMs` up to this cap; any pass returning
   * `> 0` resets immediately to `idleIntervalMs`. Staleness checks use this cap
   * so an idle backed-off loop is never falsely flagged as stale.
   */
  maxIdleIntervalMs?: number;
  /**
   * Optional predicate controlling when a busy pass drains immediately (`0ms`)
   * instead of sleeping for `idleIntervalMs`. Defaults to `processed > 0`.
   */
  shouldDrainImmediately?: (processed: number) => boolean;
};

/**
 * Heartbeat of one background worker loop, exposed through `/readyz`.
 *
 * Queue workers run inside the API process, so a deployment that never starts
 * them looks healthy from the outside: the API answers requests while replies
 * silently pile up in the database. These counters make a stopped or crashing
 * worker visible without reading the logs.
 */
export type BackgroundWorkerSnapshot = {
  name: string;
  intervalMs: number;
  startedAt: string;
  running: boolean;
  lastRunStartedAt: string | null;
  lastRunFinishedAt: string | null;
  lastRunDurationMs: number | null;
  consecutiveErrors: number;
  lastError: string | null;
  lastErrorAt: string | null;
  /** True when the loop missed several expected cycles (or never completed one). */
  stale: boolean;
};

type BackgroundWorkerState = {
  intervalMs: number;
  maxIntervalMs: number;
  startedAt: number;
  running: boolean;
  lastRunStartedAt: number | null;
  lastRunFinishedAt: number | null;
  lastRunDurationMs: number | null;
  consecutiveErrors: number;
  lastError: string | null;
  lastErrorAt: number | null;
};

const activeLoops = new Map<string, BackgroundWorkerLoopHandle>();
const workerStates = new Map<string, BackgroundWorkerState>();

const staleGraceMs = 15_000;

function staleAfterMs(intervalMs: number): number {
  return Math.max(intervalMs, 1_000) * 3 + staleGraceMs;
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 300);
  return String(error).slice(0, 300);
}

export function backgroundWorkerSnapshots(
  now: number = Date.now(),
): BackgroundWorkerSnapshot[] {
  return [...workerStates.entries()].map(([name, state]) => {
    const lastActivity = state.lastRunFinishedAt ?? state.startedAt;
    return {
      name,
      intervalMs: state.intervalMs,
      startedAt: new Date(state.startedAt).toISOString(),
      running: state.running,
      lastRunStartedAt:
        state.lastRunStartedAt === null
          ? null
          : new Date(state.lastRunStartedAt).toISOString(),
      lastRunFinishedAt:
        state.lastRunFinishedAt === null
          ? null
          : new Date(state.lastRunFinishedAt).toISOString(),
      lastRunDurationMs: state.lastRunDurationMs,
      consecutiveErrors: state.consecutiveErrors,
      lastError: state.lastError,
      lastErrorAt:
        state.lastErrorAt === null
          ? null
          : new Date(state.lastErrorAt).toISOString(),
      stale: now - lastActivity > staleAfterMs(state.maxIntervalMs),
    };
  });
}

/**
 * Which loops have missed several cycles, from a snapshot list.
 *
 * Separate from `backgroundWorkerSnapshots` so a caller that already fetched the
 * snapshots — `/readyz`, a worker service checking its own health — reads the
 * names through one rule instead of re-deriving `stale` and drifting from it.
 */
export function staleBackgroundWorkers(
  snapshots: readonly BackgroundWorkerSnapshot[] = backgroundWorkerSnapshots(),
): string[] {
  return snapshots
    .filter((snapshot) => snapshot.stale)
    .map((snapshot) => snapshot.name);
}

export function startBackgroundWorkerLoop(
  name: string,
  runOnce: () => Promise<number>,
  onError: (error: unknown, context?: { consecutiveErrors: number }) => void,
  idleIntervalMs = 3_000,
  drainImmediately = true,
  options: BackgroundWorkerLoopOptions = {},
): BackgroundWorkerLoopHandle {
  const existing = activeLoops.get(name);
  if (existing) return existing;

  let stopping = false;
  let timer: NodeJS.Timeout | null = null;
  let activeRun: Promise<void> | null = null;
  // The fault reported last, and when. A repeating fault is reported in full
  // once per `errorLogIntervalMs`; a different one is reported at once, because
  // a new message means the previous diagnosis no longer applies.
  let lastErrorSignature: string | null = null;
  let lastErrorLoggedAt = 0;
  const errorLogIntervalMs = options.errorLogIntervalMs ?? 5 * 60_000;
  const maxIdleIntervalMs = Math.max(
    idleIntervalMs,
    options.maxIdleIntervalMs ?? idleIntervalMs,
  );
  const shouldDrainImmediately =
    options.shouldDrainImmediately ??
    ((processed: number) => drainImmediately && processed > 0);
  let currentIdleDelayMs = idleIntervalMs;

  const state: BackgroundWorkerState = {
    intervalMs: idleIntervalMs,
    maxIntervalMs: maxIdleIntervalMs,
    startedAt: Date.now(),
    running: false,
    lastRunStartedAt: null,
    lastRunFinishedAt: null,
    lastRunDurationMs: null,
    consecutiveErrors: 0,
    lastError: null,
    lastErrorAt: null,
  };
  workerStates.set(name, state);

  const schedule = (delayMs: number) => {
    if (stopping) return;
    timer = setTimeout(() => {
      timer = null;
      void run();
    }, delayMs);
    timer.unref();
  };

  const run = () => {
    if (stopping || activeRun) return;
    const startedAt = Date.now();
    state.running = true;
    state.lastRunStartedAt = startedAt;
    activeRun = Promise.resolve()
      .then(async () => {
        if (options.beforeRun && !(await options.beforeRun())) {
          schedule(
            options.holdRetryMs ??
              Math.min(Math.max(idleIntervalMs, 1_000), 5_000),
          );
          return;
        }
        if (stopping) return;
        const processed = await runOnce();
        state.consecutiveErrors = 0;
        // A streak that ended is a streak that ended: the next failure is a new
        // fault to an operator reading the log, and is reported in full.
        lastErrorSignature = null;
        if (processed > 0) {
          currentIdleDelayMs = idleIntervalMs;
          schedule(shouldDrainImmediately(processed) ? 0 : idleIntervalMs);
        } else {
          const delayMs = currentIdleDelayMs;
          if (maxIdleIntervalMs > idleIntervalMs) {
            currentIdleDelayMs = Math.min(
              currentIdleDelayMs * 2,
              maxIdleIntervalMs,
            );
          }
          schedule(delayMs);
        }
      })
      .catch((error: unknown) => {
        state.consecutiveErrors += 1;
        state.lastError = describeError(error);
        state.lastErrorAt = Date.now();
        currentIdleDelayMs = idleIntervalMs;
        if (!options.suppressErrorLog?.(error)) {
          const signature = state.lastError;
          const changed = signature !== lastErrorSignature;
          const due = Date.now() - lastErrorLoggedAt >= errorLogIntervalMs;
          if (changed || due) {
            lastErrorSignature = signature;
            lastErrorLoggedAt = Date.now();
            onError(error, { consecutiveErrors: state.consecutiveErrors });
          }
        }
        schedule(idleIntervalMs);
      })
      .finally(() => {
        const finishedAt = Date.now();
        state.lastRunFinishedAt = finishedAt;
        state.lastRunDurationMs = finishedAt - startedAt;
        state.running = false;
        activeRun = null;
      });
  };

  const handle: BackgroundWorkerLoopHandle = {
    async stop() {
      if (stopping) {
        await activeRun;
        return;
      }
      stopping = true;
      if (timer) clearTimeout(timer);
      timer = null;
      await activeRun;
      if (activeLoops.get(name) === handle) activeLoops.delete(name);
    },
  };

  activeLoops.set(name, handle);
  run();
  return handle;
}
