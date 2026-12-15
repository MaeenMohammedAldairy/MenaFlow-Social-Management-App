import assert from "node:assert/strict";
import test from "node:test";
import {
  WEBHOOK_THROTTLE_MS,
  createOwnerAlertNotifier,
} from "./owner-alert-webhook.ts";

const critical = [
  {
    code: "database-unreachable",
    severity: "critical",
    message: "قاعدة البيانات لا تستجيب.",
    hint: "تحقق من DATABASE_URL.",
  },
];
const warningOnly = [
  {
    code: "push-token-missing",
    severity: "warning",
    message: "لا يوجد EXPO_PUSH_ACCESS_TOKEN.",
    hint: "أنشئ المفتاح.",
  },
];

function fakeFetch(calls, { fail = false } = {}) {
  return async (url, init) => {
    calls.push({ url, init });
    if (fail) throw new Error("webhook down");
    return { ok: true };
  };
}

test("no webhook configured means silently disabled", async () => {
  const calls = [];
  const notify = createOwnerAlertNotifier({ fetchImpl: fakeFetch(calls) });
  assert.equal(await notify(critical, {}), "disabled");
  assert.equal(
    await notify(critical, { MENA_OWNER_ALERT_WEBHOOK_URL: "   " }),
    "disabled",
  );
  assert.equal(calls.length, 0);
});

test("only warnings never reach the webhook", async () => {
  const calls = [];
  const notify = createOwnerAlertNotifier({ fetchImpl: fakeFetch(calls) });
  assert.equal(
    await notify(warningOnly, {
      MENA_OWNER_ALERT_WEBHOOK_URL: "https://hooks.example.com/x",
    }),
    "nothing-critical",
  );
  assert.equal(calls.length, 0);
});

test("a critical alert posts a Slack-compatible payload", async () => {
  const calls = [];
  const notify = createOwnerAlertNotifier({
    fetchImpl: fakeFetch(calls),
    now: () => 1_000,
  });
  const result = await notify(critical, {
    MENA_OWNER_ALERT_WEBHOOK_URL: "https://hooks.example.com/x",
  });
  assert.equal(result, "sent");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, "POST");
  const body = JSON.parse(calls[0].init.body);
  assert.match(body.text, /قاعدة البيانات لا تستجيب/);
  assert.deepEqual(body.alerts, [
    { code: "database-unreachable", message: "قاعدة البيانات لا تستجيب." },
  ]);
});

test("repeated polls inside the throttle window send once", async () => {
  const calls = [];
  let now = 1_000;
  const notify = createOwnerAlertNotifier({
    fetchImpl: fakeFetch(calls),
    now: () => now,
    throttleMs: WEBHOOK_THROTTLE_MS,
  });
  const env = { MENA_OWNER_ALERT_WEBHOOK_URL: "https://hooks.example.com/x" };
  assert.equal(await notify(critical, env), "sent");
  now += 30_000; // the console polls every 30s
  assert.equal(await notify(critical, env), "throttled");
  now += WEBHOOK_THROTTLE_MS;
  assert.equal(await notify(critical, env), "sent");
  assert.equal(calls.length, 2);
});

test("a failing webhook reports failure and never throws", async () => {
  const calls = [];
  const warnings = [];
  const notify = createOwnerAlertNotifier({
    fetchImpl: fakeFetch(calls, { fail: true }),
    now: () => 1_000,
    log: { warn: (obj, msg) => warnings.push({ obj, msg }) },
  });
  const result = await notify(critical, {
    MENA_OWNER_ALERT_WEBHOOK_URL: "https://hooks.example.com/x",
  });
  assert.equal(result, "failed");
  assert.equal(warnings.length, 1);
});
