import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

/**
 * The metered wrapper's contract, with the ledger and the provider replaced.
 *
 * `callMeteredAiProvider` is the one door every AI feature walks through, and
 * its whole job is bookkeeping: charge a unit, hand the call to the provider,
 * refund on a refused answer, and warn the merchant at the right moment. Every
 * one of those steps is a place where a mistake is silent — a double charge, a
 * lost refund, a warning that fires on the wrong ceiling — so the composition is
 * worth pinning down even though the pieces have their own tests.
 *
 * The real module is bundled with esbuild and its three collaborators are
 * replaced by stubs, because `subscriptions.ts` opens a pool and `ai-provider.ts`
 * reads credentials: neither may run here.
 */

/**
 * One fixture object for the whole file.
 *
 * The bundled stubs capture `globalThis.__meteredAiTest` when their module is
 * first evaluated, so the object identity must survive between tests: replacing
 * it would leave the stubs reading a stale fixture. Each call therefore resets
 * the same object's fields.
 */
const DEFAULT_QUOTA = {
  allowed: true,
  used: 3,
  limit: 100,
  periodKey: "2026-12",
};
const DEFAULT_ALERT = { notify: false, used: 3, limit: 100 };

const fixture = {
  quota: DEFAULT_QUOTA,
  providerResult: { text: "ok", usage: { input: 1, output: 1 } },
  providerError: null,
  guardError: null,
  alert: DEFAULT_ALERT,
  calls: { consumed: [], released: [], provider: [], guards: [], alerts: [] },
};

function loadMeteredProvider({
  quota = DEFAULT_QUOTA,
  providerResult = fixture.providerResult,
  providerError = null,
  alert = DEFAULT_ALERT,
} = {}) {
  fixture.quota = quota;
  fixture.providerResult = providerResult;
  fixture.providerError = providerError;
  fixture.alert = alert;
  fixture.calls = {
    consumed: [],
    released: [],
    provider: [],
    guards: [],
    alerts: [],
  };
  globalThis.__meteredAiTest = fixture;
  const calls = fixture.calls;

  const stubs = {
    "subscriptions.ts": `
      const t = globalThis.__meteredAiTest;
      export const consumeSubscriptionUsage = async (workspaceId, meter, opts) => {
        t.calls.consumed.push({ workspaceId, meter, purpose: opts.purpose });
        return t.quota;
      };
      export const releaseSubscriptionUsage = async (workspaceId, meter, periodKey, purpose) => {
        t.calls.released.push({ workspaceId, meter, periodKey, purpose });
      };
      export const notifyQuotaApproaching = async (workspaceId, meter) => {
        t.calls.alerts.push({ workspaceId, meter });
      };
    `,
    "ai-provider.ts": `
      const t = globalThis.__meteredAiTest;
      export const callAiProvider = async (options) => {
        t.calls.provider.push(options);
        if (t.providerError) throw t.providerError;
        return t.providerResult;
      };
    `,
    "quota-alert-policy.ts": `
      const t = globalThis.__meteredAiTest;
      export const planQuotaApproaching = () => t.alert.notify;
    `,
    "entitlements.ts": `
      export const resolveVisionGroupingMaxQuotaShare = () => 0.2;
    `,
  };

  return (async () => {
    const result = await build({
      entryPoints: [
        new URL("./metered-ai-provider.ts", import.meta.url).pathname,
      ],
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      logLevel: "silent",
      plugins: [
        {
          name: "metered-ai-fixture",
          setup(builder) {
            builder.onResolve({ filter: /.*/ }, (args) => {
              const tail = args.path.split("/").at(-1);
              const hit = stubs[args.path]
                ? args.path
                : stubs[tail]
                  ? tail
                  : null;
              return hit ? { path: hit, namespace: "metered-stub" } : undefined;
            });
            builder.onLoad(
              { filter: /.*/, namespace: "metered-stub" },
              (args) => ({
                contents: stubs[args.path],
                loader: "js",
              }),
            );
          },
        },
      ],
    });
    const module = await import(
      `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}#${Math.random()}`
    );
    return { module, calls };
  })();
}

const options = {
  openAiMessages: [
    { role: "system", content: "s" },
    { role: "user", content: "u" },
  ],
  geminiContents: [{ parts: [{ text: "u" }] }],
  geminiSystemInstruction: "s",
};

test("an allowed call charges one unit and returns the provider answer", async () => {
  const { module, calls } = await loadMeteredProvider();
  const result = await module.callMeteredAiProvider(
    "ws-1",
    options,
    undefined,
    {
      purpose: "auto_reply",
    },
  );

  assert.deepEqual(result, { text: "ok", usage: { input: 1, output: 1 } });
  assert.deepEqual(calls.consumed, [
    { workspaceId: "ws-1", meter: "aiGenerations", purpose: "auto_reply" },
  ]);
  assert.equal(calls.provider.length, 1);
  assert.deepEqual(calls.provider[0], options);
  // A successful call is never refunded.
  assert.deepEqual(calls.released, []);
  assert.deepEqual(calls.alerts, []);
});

test("a refused call throws the quota error and charges nothing", async () => {
  const { module, calls } = await loadMeteredProvider({
    quota: { allowed: false, used: 40, limit: 40, periodKey: "2026-12" },
  });

  await assert.rejects(
    () => module.callMeteredAiProvider("ws-1", options),
    (error) => {
      assert.ok(error instanceof module.SubscriptionAiQuotaError);
      assert.equal(error.message, "SUBSCRIPTION_LIMIT_REACHED:aiGenerations");
      assert.equal(error.used, 40);
      assert.equal(error.limit, 40);
      return true;
    },
  );
  assert.equal(calls.provider.length, 0);
  assert.deepEqual(calls.released, []);
});

test("a provider failure refunds the unit it just charged", async () => {
  const { module, calls } = await loadMeteredProvider({
    providerError: new Error("OPENAI_HTTP_500"),
  });

  await assert.rejects(
    () =>
      module.callMeteredAiProvider("ws-1", options, undefined, {
        purpose: "product_extraction",
      }),
    /OPENAI_HTTP_500/,
  );
  assert.deepEqual(calls.released, [
    {
      workspaceId: "ws-1",
      meter: "aiGenerations",
      periodKey: "2026-12",
      purpose: "product_extraction",
    },
  ]);
});

test("a refused answer refunds in the same period the charge was taken from", async () => {
  const { module, calls } = await loadMeteredProvider({
    guardError: new Error("PRICE_MISMATCH"),
  });

  await assert.rejects(
    () =>
      module.callMeteredAiProvider("ws-1", options, () => {
        throw new Error("PRICE_MISMATCH");
      }),
    /PRICE_MISMATCH/,
  );
  assert.equal(calls.released.length, 1);
  // The period key comes from the charge, not from the caller: the refund must
  // land where the unit was spent.
  assert.equal(calls.released[0].periodKey, "2026-12");
});

test("the merchant is warned only when the plan itself is close to spent", async () => {
  const approaching = await loadMeteredProvider({
    alert: { notify: true, used: 39, limit: 40 },
  });
  await approaching.module.callMeteredAiProvider("ws-1", options);
  assert.deepEqual(approaching.calls.alerts, [
    { workspaceId: "ws-1", meter: "aiGenerations" },
  ]);

  const comfortable = await loadMeteredProvider({
    alert: { notify: false, used: 3, limit: 40 },
  });
  await comfortable.module.callMeteredAiProvider("ws-1", options);
  assert.deepEqual(comfortable.calls.alerts, []);
});

test("the quota alert is not sent when the call itself fails", async () => {
  const { module, calls } = await loadMeteredProvider({
    alert: { notify: true, used: 39, limit: 40 },
    providerError: new Error("GEMINI_EMPTY_RESPONSE"),
  });

  await assert.rejects(
    () => module.callMeteredAiProvider("ws-1", options),
    /GEMINI_EMPTY_RESPONSE/,
  );
  // The unit was refunded, so warning about spending the merchant did not make
  // would be both wrong and noisy.
  assert.deepEqual(calls.alerts, []);
  assert.equal(calls.released.length, 1);
});

test("textAiProviderOptions hands both providers the same conversation", async () => {
  const { module } = await loadMeteredProvider();
  const shaped = module.textAiProviderOptions({
    system: "be brief",
    user: "hello",
  });

  assert.deepEqual(shaped.openAiMessages, [
    { role: "system", content: "be brief" },
    { role: "user", content: "hello" },
  ]);
  assert.deepEqual(shaped.geminiContents, [{ parts: [{ text: "hello" }] }]);
  assert.equal(shaped.geminiSystemInstruction, "be brief");
});
