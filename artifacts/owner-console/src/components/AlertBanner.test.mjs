import assert from "node:assert/strict";
import { test } from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import "../../test-support/register-tsx.mjs";
import { withDom } from "../../test-support/dom.mjs";
const { AlertBanner } = await import("./AlertBanner.tsx");

function alertsPayload(count, { critical = 0 } = {}) {
  return {
    generatedAt: "2026-12-04T12:00:00.000Z",
    critical,
    warnings: count - critical,
    alerts: Array.from({ length: count }, (_, i) => ({
      code: `ALERT_${i + 1}`,
      severity: i < critical ? "critical" : "warning",
      message: `تنبيه رقم ${i + 1}`,
      hint: `تلميح ${i + 1}`,
    })),
  };
}

async function renderBanner(payloads, { token = "owner-token" } = {}) {
  const requests = [];
  const originalFetch = globalThis.fetch;
  let index = 0;
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init });
    const body = payloads[Math.min(index++, payloads.length - 1)];
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(AlertBanner, { token }));
  });
  return {
    container,
    requests,
    async rerender(nextToken) {
      await act(async () => {
        root.render(createElement(AlertBanner, { token: nextToken }));
      });
    },
    async cleanup() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
      globalThis.fetch = originalFetch;
    },
  };
}

test("AlertBanner renders nothing when the deployment is healthy", async () => {
  await withDom(async () => {
    const view = await renderBanner([alertsPayload(0)]);
    try {
      assert.equal(view.container.innerHTML, "");
      assert.equal(view.requests[0].url, "/api/owner/alerts");
      assert.deepEqual(view.requests[0].init.headers, {
        authorization: "Bearer owner-token",
      });
    } finally {
      await view.cleanup();
    }
  });
});

test("AlertBanner shows critical tone and expands beyond three alerts", async () => {
  await withDom(async () => {
    const view = await renderBanner([alertsPayload(5, { critical: 2 })]);
    try {
      const banner = view.container.querySelector('[role="alert"]');
      assert.ok(banner);
      assert.match(banner.className, /border-rose-500\/50/);
      assert.match(banner.textContent, /2 مشكلة حرجة تحتاج إصلاحاً الآن/);
      assert.equal(view.container.querySelectorAll("li").length, 3);
      assert.ok(!view.container.textContent.includes("تنبيه رقم 4"));

      const toggle = view.container.querySelector("button");
      assert.match(toggle.textContent, /كل التنبيهات \(5\)/);
      await act(async () => {
        toggle.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      assert.equal(view.container.querySelectorAll("li").length, 5);
      assert.equal(toggle.textContent, "أقل");

      await act(async () => {
        toggle.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      assert.equal(view.container.querySelectorAll("li").length, 3);
    } finally {
      await view.cleanup();
    }
  });
});

test("AlertBanner uses warning tone when there are no critical alerts and hides toggle for <=3", async () => {
  await withDom(async () => {
    const view = await renderBanner([alertsPayload(2, { critical: 0 })]);
    try {
      const banner = view.container.querySelector('[role="alert"]');
      assert.match(banner.className, /border-amber-500\/40/);
      assert.match(banner.textContent, /2 تحذير تشغيلي/);
      assert.equal(view.container.querySelector("button"), null);
      assert.equal(view.container.querySelectorAll("li").length, 2);
    } finally {
      await view.cleanup();
    }
  });
});

test("App passes the authenticated session token into AlertBanner", async () => {
  const { readFileSync } = await import("node:fs");
  const appSource = readFileSync(
    new URL("../App.tsx", import.meta.url),
    "utf8",
  );
  assert.match(appSource, /<AlertBanner\s+token=\{token\}\s*\/>/);
  assert.doesNotMatch(appSource, /<AlertBanner\s*\/>/);
});
