import assert from "node:assert/strict";
import { test } from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import "../../test-support/register-tsx.mjs";
import { withDom } from "../../test-support/dom.mjs";
const { Badge, BarList, Card, Empty, Stat, StateNote } =
  await import("./ui.tsx");

async function renderNode(node) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(node);
  });
  return {
    container,
    async cleanup() {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

test("Card renders title, hint, action, and alert tone", async () => {
  await withDom(async () => {
    const action = createElement("button", { type: "button" }, "تحديث");
    const view = await renderNode(
      createElement(
        Card,
        { title: "العمال", hint: "كل ٣٠ ثانية", action, tone: "alert" },
        "محتوى",
      ),
    );
    try {
      assert.equal(view.container.querySelector("h2").textContent, "العمال");
      assert.match(
        view.container.querySelector("section").className,
        /border-amber-500\/40/,
      );
      assert.equal(view.container.querySelector("button").textContent, "تحديث");
      assert.match(view.container.textContent, /محتوى/);
    } finally {
      await view.cleanup();
    }
  });
});

test("Card omits header when neither title nor action is provided", async () => {
  await withDom(async () => {
    const view = await renderNode(createElement(Card, null, "فقط المحتوى"));
    try {
      assert.equal(view.container.querySelector("header"), null);
      assert.equal(view.container.textContent, "فقط المحتوى");
    } finally {
      await view.cleanup();
    }
  });
});

test("Stat and Badge apply semantic tone classes", async () => {
  await withDom(async () => {
    const view = await renderNode(
      createElement(
        "div",
        null,
        createElement(Stat, {
          label: "فشل",
          value: "3",
          hint: "آخر ساعة",
          tone: "bad",
        }),
        createElement(Badge, { tone: "good" }, "نشط"),
      ),
    );
    try {
      assert.match(
        view.container.querySelector(".tabular").className,
        /text-rose-300/,
      );
      assert.match(
        view.container.querySelector("span.inline-flex").className,
        /text-emerald-300/,
      );
      assert.match(view.container.textContent, /آخر ساعة/);
    } finally {
      await view.cleanup();
    }
  });
});

test("BarList shows empty label when empty and scales widths against the maximum", async () => {
  await withDom(async () => {
    const empty = await renderNode(createElement(BarList, { items: [] }));
    try {
      assert.equal(empty.container.textContent, "لا توجد بيانات");
    } finally {
      await empty.cleanup();
    }

    const view = await renderNode(
      createElement(BarList, {
        items: [
          { label: "free", value: 50 },
          { label: "growth", value: 10 },
          { label: "zero", value: 0 },
        ],
        colors: { growth: "bg-sky-400" },
      }),
    );
    try {
      const bars = [...view.container.querySelectorAll("ul .h-2 > div")];
      assert.equal(bars[0].style.width, "100%");
      assert.equal(bars[1].style.width, "20%");
      assert.match(bars[1].className, /bg-sky-400/);
      // Non-max values get at least a 2% sliver unless the item is literally 0
      // relative to a zero max.
      assert.equal(bars[2].style.width, "2%");
    } finally {
      await view.cleanup();
    }
  });
});

test("StateNote prioritizes loading over error, shows error, or renders nothing", async () => {
  await withDom(async () => {
    const err = { message: "تعذّر التحميل" };
    const loading = await renderNode(
      createElement(StateNote, { loading: true, error: err }),
    );
    assert.equal(loading.container.textContent, "جارٍ التحميل…");
    await loading.cleanup();

    const failed = await renderNode(
      createElement(StateNote, { loading: false, error: err }),
    );
    assert.equal(failed.container.textContent, "تعذّر التحميل");
    await failed.cleanup();

    const ok = await renderNode(
      createElement(StateNote, { loading: false, error: null }),
    );
    assert.equal(ok.container.innerHTML, "");
    await ok.cleanup();

    const empty = await renderNode(
      createElement(Empty, null, "لا توجد مساحات عمل"),
    );
    assert.equal(empty.container.textContent, "لا توجد مساحات عمل");
    await empty.cleanup();
  });
});
