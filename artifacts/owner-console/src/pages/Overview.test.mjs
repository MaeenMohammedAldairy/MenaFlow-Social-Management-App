import assert from "node:assert/strict";
import { test } from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import "../../test-support/register-tsx.mjs";
import { withDom } from "../../test-support/dom.mjs";
const { Overview } = await import("./Overview.tsx");

const sampleOverview = {
  generatedAt: "2026-12-16T00:00:00Z",
  period: "2026-12",
  workspaces: {
    total: 12,
    last30Days: 3,
    byPlan: [{ planId: "free", total: 10 }],
    byStatus: [
      { status: "active", total: 10 },
      { status: "trial_expired", total: 1 },
      { status: "expired", total: 1 },
    ],
  },
  usage: { aiGenerations: 42, postsCreated: 18 },
  channels: {
    whatsapp: { total: 5, autoReplyEnabled: 2 },
    meta: { total: 4, expiredTokens: 0 },
  },
  orders: { total: 9, last30Days: 4 },
  inbox: { metaItems24h: 11, whatsappInbound24h: 15 },
  autoReplies: {
    whatsapp24h: [{ status: "sent", total: 7 }],
    meta24h: [{ status: "sent", total: 6 }],
    backlog: { whatsapp: 0, meta: 0 },
  },
};

test("Overview renders workspace and usage totals", async () => {
  await withDom(async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify(sampleOverview), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(createElement(Overview, { token: "owner-token" }));
      });
      await act(async () => {});
      assert.ok(container.textContent.includes("تجربة منتهية"));
      assert.ok(container.textContent.includes("اشتراك منتهٍ"));
      assert.ok(
        container.textContent.includes(
          "مجموع فترات الاستخدام الحالية لكل مساحة",
        ),
      );
      assert.ok(container.textContent.includes("42"));
      assert.ok(container.textContent.includes("12"));
    } finally {
      await act(async () => root.unmount());
      container.remove();
      globalThis.fetch = originalFetch;
    }
  });
});
