import assert from "node:assert/strict";
import { test } from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import "../../test-support/register-tsx.mjs";
import { withDom } from "../../test-support/dom.mjs";
const { Workspaces } = await import("./Workspaces.tsx");

test("workspace grouping distinguishes missing data, historic coverage and daily limits", async () => {
  await withDom(async () => {
    const original = globalThis.fetch;
    const container = document.createElement("div");
    const root = createRoot(container);
    const items = [
      { id: "a", name: "أ" },
      { id: "b", name: "ب" },
    ];
    globalThis.fetch = async (url) => {
      const workspace = items.find((item) => url.endsWith("/" + item.id));
      const grouping =
        workspace?.id === "a"
          ? {
              daily: { limit: 2, used: 2 },
              sources: [
                {
                  channel: "abcdefabcd",
                  supplier: "feabcd1234",
                  fresh: 2,
                  reused: 1,
                  units: 0.5,
                },
              ],
              processing: {
                stored: 350,
                analyzed: 316,
                visionMode: "live",
                fresh: 0,
                reused: 0,
                awaitingTracking: 2,
                trackingP95Seconds: 41290,
                oldestUntrackedSeconds: 180,
                attemptP95Seconds: 24196,
                afterAttemptP95Seconds: null,
                p95Seconds: 43473,
              },
            }
          : null;
      return Response.json(
        workspace
          ? {
              workspace,
              usage: {},
              meta: [],
              autoReplies7d: { meta: [], whatsapp: [] },
              grouping,
            }
          : { items },
      );
    };
    try {
      await act(async () =>
        root.render(createElement(Workspaces, { token: "test" })),
      );
      await act(async () => container.querySelector("tbody button").click());
      assert.match(container.textContent, /90.3%/);
      assert.match(
        container.querySelector("details table").textContent,
        /feabcd1234/,
      );
      assert.match(container.textContent, /6 س 43 د/);
      assert.match(container.textContent, /11 س 28 د/);
      assert.match(container.textContent, /بلغ الحدّ اليومي/);
      assert.doesNotMatch(container.textContent, /إعادة استخدام البصمات|NaN/);
      await act(async () =>
        container.querySelectorAll("tbody button")[1].click(),
      );
      assert.match(container.textContent, /تعذّر الحصول/);
      assert.doesNotMatch(container.textContent, /90.3%/);
    } finally {
      await act(async () => root.unmount());
      globalThis.fetch = original;
    }
  });
});
