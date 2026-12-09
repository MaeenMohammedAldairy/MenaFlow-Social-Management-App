/**
 * Reports a condition once per key per interval.
 *
 * Several passes walk a collection — a workspace's groups, the workspaces with
 * a selected group — and log a warning when one item fails. The item is still
 * there on the next pass, and it fails the same way, so the warning repeats
 * every interval for as long as the underlying problem lasts: one stack trace
 * per item per pass, which is how a single bad row turns a log into noise and
 * buries the first line that named the cause.
 *
 * The counters and the pass summaries keep counting every failure; only the
 * per-item report is held back. A *different* key is reported at once, because
 * it is a different problem.
 *
 * Deliberately tiny and dependency-free so a caller can hold one per concern.
 */

export type LogThrottle = {
  /** True when this key should be reported now. */
  shouldLog: (key: string) => boolean;
  /** Forget every key — the state is only a log throttle, never a decision. */
  clear: () => void;
};

export function createLogThrottle(
  intervalMs: number,
  options: { now?: () => number; limit?: number } = {},
): LogThrottle {
  const now = options.now ?? (() => Date.now());
  const limit = options.limit ?? 1000;
  const reportedAt = new Map<string, number>();

  const shouldLog = (key: string): boolean => {
    const at = now();
    const last = reportedAt.get(key);
    if (last !== undefined && at - last < intervalMs) return false;
    if (reportedAt.size >= limit && !reportedAt.has(key)) {
      const oldest = reportedAt.keys().next().value;
      if (oldest !== undefined) reportedAt.delete(oldest);
    }
    reportedAt.set(key, at);
    return true;
  };

  return { shouldLog, clear: () => reportedAt.clear() };
}
