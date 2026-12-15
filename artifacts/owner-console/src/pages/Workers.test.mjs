import assert from "node:assert/strict";
import { test } from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import "../../test-support/register-tsx.mjs";
import { withDom } from "../../test-support/dom.mjs";
const { Workers } = await import("./Workers.tsx");

async function renderWorkers(payload) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(Workers, { token: "owner-token" }));
  });
  return {
    container,
    async cleanup() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
      globalThis.fetch = originalFetch;
    },
  };
}

const media = {
  name: "media-download",
  intervalMs: 3000,
  startedAt: "2026-12-08T00:00:00Z",
  running: false,
  stale: false,
  consecutiveErrors: 0,
  lastError: null,
  lastRunFinishedAt: "2026-12-08T00:00:03Z",
  lastRunDurationMs: 10,
};
const payload = (workers, attention = 0, ok = true) => ({
  generatedAt: "2026-12-08T00:00:03Z",
  database: { ok, latencyMs: 1 },
  workers,
  attention,
});

test("no workers does not show a healthy banner", async () => {
  await withDom(async () => {
    const view = await renderWorkers(payload([]));
    try {
      assert.match(view.container.textContent, /لا توجد عمال مسجّلون/);
      assert.doesNotMatch(view.container.textContent, /بلا أخطاء ظاهرة/);
      assert.match(view.container.textContent, /نسخة احتياطية/);
    } finally {
      await view.cleanup();
    }
  });
});

test("the registered media worker is displayed and errors are not labelled healthy", async () => {
  await withDom(async () => {
    const view = await renderWorkers(
      payload([{ ...media, consecutiveErrors: 1, lastError: "failure" }], 1),
    );
    try {
      assert.match(view.container.textContent, /media-download/);
      assert.match(view.container.textContent, /يحتاج انتباهًا/);
      assert.doesNotMatch(view.container.textContent, /سليم/);
    } finally {
      await view.cleanup();
    }
  });
});

test("a database outage is not described as a healthy service", async () => {
  await withDom(async () => {
    const view = await renderWorkers(payload([media], 0, false));
    try {
      assert.match(
        view.container.textContent,
        /تعذّر الوصول إلى قاعدة البيانات/,
      );
      assert.doesNotMatch(view.container.textContent, /بلا أخطاء ظاهرة/);
    } finally {
      await view.cleanup();
    }
  });
});
