import assert from "node:assert/strict";
import { test } from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import "../../test-support/register-tsx.mjs";
import { withDom } from "../../test-support/dom.mjs";
const { AutoReplies } = await import("./AutoReplies.tsx");

const sampleAutoReplies = {
  window: "24h",
  since: "2026-12-15T00:00:00Z",
  whatsapp: {
    byStatus: [{ status: "sent", total: 14 }],
    topErrors: [],
    withheld: 1,
    decisions: { grounded: 10, corrected: 2, clarification: 1, withheld: 1 },
    backlog: 0,
    oldestPendingAt: null,
    recentFailures: [],
  },
  meta: {
    byStatus: [{ status: "sent", total: 8 }],
    topErrors: [],
    withheld: 0,
    decisions: null,
    backlog: 0,
    oldestPendingAt: null,
    recentFailures: [],
  },
};

test("AutoReplies renders WhatsApp and Meta channel summaries", async () => {
  await withDom(async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify(sampleAutoReplies), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(createElement(AutoReplies, { token: "owner-token" }));
      });
      await act(async () => {});
      assert.ok(container.textContent.includes("14"));
      assert.ok(container.textContent.includes("8"));
    } finally {
      await act(async () => root.unmount());
      container.remove();
      globalThis.fetch = originalFetch;
    }
  });
});
