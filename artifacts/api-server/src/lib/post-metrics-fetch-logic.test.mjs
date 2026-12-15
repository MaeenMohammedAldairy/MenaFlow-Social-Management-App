import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const metrics = readFileSync(
  new URL("./post-metrics.ts", import.meta.url),
  "utf8",
);
const normalizer = readFileSync(
  new URL("./post-metric-snapshot-normalizer.ts", import.meta.url),
  "utf8",
);
const snapshots = readFileSync(
  new URL("./post-analytics-snapshots.ts", import.meta.url),
  "utf8",
);

test("facebook/instagram metric fetches split counters from insights and keep partial results", () => {
  assert.match(metrics, /fetchInsightsWithFallback/);
  assert.match(metrics, /if \(mediaError && insightError\)/);
  assert.match(metrics, /if \(postError && insightError\)/);
  assert.match(metrics, /error: insightError \?\? mediaError/);
  assert.match(metrics, /error: insightError \?\? postError/);
});

test("invalid-metric insights failures fall back to per-metric requests", () => {
  assert.match(metrics, /isInvalidMetricError/);
  assert.match(metrics, /valid insights metric/);
  assert.match(metrics, /for \(const metric of metricNames\)/);
  assert.match(metrics, /failedMetrics/);
});

test("permanent permission errors are not retried endlessly", () => {
  assert.match(metrics, /export function isPermanentMetricError/);
  assert.match(
    metrics,
    /const permanentError = isPermanentMetricError\(previous\?\.error\)/,
  );
  assert.match(
    metrics,
    /previous\.error !== null && !permanentError && fetchedAt <= retryBefore/,
  );
});

test("partial successes keep fetchedAt and store partial error", () => {
  assert.match(metrics, /const hasAnyMetric =/);
  assert.match(metrics, /fetchedAt: row\.error && !hasAnyMetric \? null/);
  assert.match(
    metrics,
    /error: outcome\.error \? outcome\.error\.slice\(0, 500\) : null/,
  );
});

test("normalizer marks null collected metrics as failed when outcome has partial error", () => {
  assert.match(
    normalizer,
    /\(input\.outcome\.error \? "failed" : "unavailable"\)/,
  );
});

test("snapshot publication sync treats partial errors as failed", () => {
  assert.match(
    snapshots,
    /input\.outcome\.ok && !input\.outcome\.error \? "success" : "failed"/,
  );
});
