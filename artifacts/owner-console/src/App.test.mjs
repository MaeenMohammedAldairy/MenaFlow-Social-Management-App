import assert from "node:assert/strict";
import { test } from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import "../test-support/register-tsx.mjs";
import { withDom } from "../test-support/dom.mjs";
const { App } = await import("./App.tsx");

test("App renders the disabled notice when /session returns 404", async () => {
  await withDom(async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: "Not found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(createElement(App));
      });
      await act(async () => {});
      assert.ok(container.textContent.includes("MENA_OWNER_CONSOLE_TOKEN"));
    } finally {
      await act(async () => root.unmount());
      container.remove();
      globalThis.fetch = originalFetch;
    }
  });
});

test("App renders the authenticated shell and scope badge when /session succeeds", async () => {
  await withDom(async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      if (String(url).includes("/session")) {
        return new Response(
          JSON.stringify({
            mode: "clerk",
            scope: "read+subscription-write",
            serverTime: "2026-12-16T00:00:00Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (String(url).includes("/alerts")) {
        return new Response(
          JSON.stringify({
            generatedAt: "2026-12-16T00:00:00Z",
            alerts: [],
            critical: 0,
            warnings: 0,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(createElement(App));
      });
      await act(async () => {});
      assert.ok(container.textContent.includes("read+subscription-write"));
      assert.ok(container.textContent.includes("نظرة عامة"));
    } finally {
      await act(async () => root.unmount());
      container.remove();
      globalThis.fetch = originalFetch;
    }
  });
});
