import assert from "node:assert/strict";
import test from "node:test";
import { computeOwnerAlerts } from "./owner-alerts.ts";

/**
 * The red banner is only useful if it fires for the failures that actually
 * happen silently, and stays quiet otherwise. Each case below is a real way a
 * deployment has been or could be broken without anyone noticing.
 */

const healthy = {
  databaseOk: true,
  schemaPresent: true,
  workers: [
    {
      name: "push-notifications",
      stale: false,
      consecutiveErrors: 0,
      lastRunStartedAt: "2026-11-30T10:00:00.000Z",
      lastError: null,
    },
  ],
  pushAlertsWithoutRecipients: 0,
  clientCrashOccurrences24h: 0,
  env: { EXPO_PUSH_ACCESS_TOKEN: "token" },
};

const codes = (input) => computeOwnerAlerts(input).map((alert) => alert.code);

test("a healthy deployment raises nothing", () => {
  assert.deepEqual(codes(healthy), []);
});

test("an unreachable database is critical and is reported once, not also as a schema gap", () => {
  assert.deepEqual(codes({ ...healthy, databaseOk: false }), [
    "database-unreachable",
  ]);
});

test("a reachable database without the core tables is critical", () => {
  assert.deepEqual(codes({ ...healthy, schemaPresent: false }), [
    "schema-not-migrated",
  ]);
});

test("no workers at all is critical: the API started but its loops did not", () => {
  assert.deepEqual(codes({ ...healthy, workers: [] }), ["workers-not-running"]);
});

test("a stale worker is critical, a repeatedly failing one is a warning", () => {
  assert.deepEqual(
    codes({
      ...healthy,
      workers: [{ ...healthy.workers[0], stale: true }],
    }),
    ["worker-stale:push-notifications"],
  );
  assert.deepEqual(
    codes({
      ...healthy,
      workers: [
        { ...healthy.workers[0], consecutiveErrors: 3, lastError: "boom" },
      ],
    }),
    ["worker-failing:push-notifications"],
  );
  // Two consecutive failures are noise; three is a pattern.
  assert.deepEqual(
    codes({
      ...healthy,
      workers: [{ ...healthy.workers[0], consecutiveErrors: 2 }],
    }),
    [],
  );
});

test("push notifications without a token warn, because failures then happen in silence", () => {
  assert.deepEqual(codes({ ...healthy, env: {} }), ["push-token-missing"]);
  assert.deepEqual(
    codes({ ...healthy, env: { EXPO_PUSH_ACCESS_TOKEN: "   " } }),
    ["push-token-missing"],
  );
});

test("a burst of client crashes warns, a trickle does not", () => {
  // The mobile reports each crash once per (code, day) with an occurrence
  // count; the banner fires only when real volume shows up.
  assert.deepEqual(codes({ ...healthy, clientCrashOccurrences24h: 0 }), []);
  assert.deepEqual(codes({ ...healthy, clientCrashOccurrences24h: 4 }), []);
  assert.deepEqual(codes({ ...healthy, clientCrashOccurrences24h: 5 }), [
    "client-crash-reports",
  ]);
});

test("alerts that reached no device warn once they add up", () => {
  // One empty alert is a merchant without a phone; a stream of them means the
  // whole channel is delivering nothing while every other probe reads healthy.
  assert.deepEqual(codes({ ...healthy, pushAlertsWithoutRecipients: 0 }), []);
  assert.deepEqual(codes({ ...healthy, pushAlertsWithoutRecipients: 7 }), [
    "push-no-recipients",
  ]);
});

test("a leftover removed feature flag warns instead of pretending it still works", () => {
  assert.deepEqual(
    codes({
      ...healthy,
      env: { ...healthy.env, WHATSAPP_MARKETING_WORKER_ENABLED: "false" },
    }),
    ["removed-config:WHATSAPP_MARKETING_WORKER_ENABLED"],
  );
});

test("every alert says what it is and what to do about it", () => {
  const alerts = computeOwnerAlerts({
    databaseOk: false,
    schemaPresent: false,
    workers: [
      { ...healthy.workers[0], stale: true },
      { ...healthy.workers[0], name: "b", consecutiveErrors: 5 },
    ],
    pushAlertsWithoutRecipients: 0,
    clientCrashOccurrences24h: 0,
    env: { WHATSAPP_MARKETING_WORKER_ENABLED: "true" },
  });
  // database + 2 workers (one stale, one failing) + push token + removed flag
  assert.ok(
    alerts.length >= 5,
    `got ${alerts.length}: ${alerts.map((a) => a.code).join(",")}`,
  );
  for (const alert of alerts) {
    assert.ok(alert.message.length > 0, alert.code);
    assert.ok(
      alert.hint.length > 0,
      `${alert.code}: an alert without a fix is noise`,
    );
    assert.ok(["critical", "warning"].includes(alert.severity));
  }
});

test("media worker alerts use its current registered name", () => {
  const media = { ...healthy.workers[0], name: "media-download" };
  assert.deepEqual(
    codes({ ...healthy, workers: [{ ...media, stale: true }] }),
    ["worker-stale:media-download"],
  );
  assert.deepEqual(
    codes({ ...healthy, workers: [{ ...media, consecutiveErrors: 3 }] }),
    ["worker-failing:media-download"],
  );
});

test("disabling in-process workers suppresses false workers-not-running critical alerts", () => {
  assert.deepEqual(
    codes({
      ...healthy,
      workers: [],
      env: { ...healthy.env, MENA_API_WORKERS_ENABLED: "false" },
    }),
    [],
  );
});

test("missing MENA_PUBLIC_MEDIA_BASE_URL emits a warning only in production", () => {
  assert.deepEqual(
    codes({
      ...healthy,
      env: { ...healthy.env, NODE_ENV: "production" },
    }),
    ["public-media-base-url-missing"],
  );
  assert.deepEqual(
    codes({
      ...healthy,
      env: {
        ...healthy.env,
        NODE_ENV: "production",
        MENA_PUBLIC_MEDIA_BASE_URL: "https://media.example.com",
      },
    }),
    [],
  );
});
