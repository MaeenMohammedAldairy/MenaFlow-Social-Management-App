import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";

import { withDom } from "../../test-support/dom.mjs";
import { ApiError, apiGet, readToken, useApi, writeToken } from "./api.ts";

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("readToken/writeToken round-trip in sessionStorage and survive blocked storage", async () => {
  await withDom(async (window) => {
    assert.equal(readToken(), "");
    writeToken("owner-secret");
    assert.equal(readToken(), "owner-secret");
    assert.equal(
      window.sessionStorage.getItem("menaflow.owner.token"),
      "owner-secret",
    );
    writeToken("");
    assert.equal(readToken(), "");

    const throwingStorage = {
      getItem() {
        throw new Error("SecurityError: storage disabled");
      },
      setItem() {
        throw new Error("SecurityError: storage disabled");
      },
      removeItem() {
        throw new Error("SecurityError: storage disabled");
      },
    };
    Object.defineProperty(window, "sessionStorage", {
      value: throwingStorage,
      configurable: true,
    });
    assert.equal(readToken(), "");
    assert.doesNotThrow(() => writeToken("ignored"));
  });
});

test("apiGet always calls the same-origin /api/owner path and sends Bearer only when token is set", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(200, { ok: true });
  });

  assert.deepEqual(await apiGet("/session", "secret-token"), { ok: true });
  assert.deepEqual(await apiGet("/alerts", ""), { ok: true });

  assert.equal(calls[0].url, "/api/owner/session");
  assert.equal(calls[0].init.credentials, "same-origin");
  assert.deepEqual(calls[0].init.headers, {
    authorization: "Bearer secret-token",
  });
  assert.equal(calls[1].url, "/api/owner/alerts");
  assert.equal(calls[1].init.headers, undefined);

  await assert.rejects(
    () => apiGet("https://evil.test/steal", "secret-token"),
    /Invalid owner-console API path/,
  );
  await assert.rejects(
    () => apiGet("//evil.test/steal", "secret-token"),
    /Invalid owner-console API path/,
  );
  assert.equal(calls.length, 2, "rejected paths must never hit fetch");
});

test("apiGet surfaces server Arabic error text with status, and falls back on non-JSON errors", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/unauthorized")) {
      return jsonResponse(401, { error: "تحتاج صلاحية مالك المشروع." });
    }
    return new Response("<html>Bad Gateway</html>", { status: 502 });
  });

  await assert.rejects(
    () => apiGet("/unauthorized", "bad"),
    (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 401);
      assert.equal(err.message, "تحتاج صلاحية مالك المشروع.");
      return true;
    },
  );
  await assert.rejects(
    () => apiGet("/overview", "tok"),
    (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 502);
      assert.equal(err.message, "HTTP 502");
      return true;
    },
  );
});

test("useApi loads data, reloads on demand, and stops polling after unmount", async () => {
  await withDom(async () => {
    let resolveFirst;
    const first = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    const fetchMock = mock.fn(async () => first);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchMock;

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    let latest;
    function Probe({ path }) {
      latest = useApi(path, "tok", 0);
      return null;
    }

    try {
      await act(async () => {
        root.render(createElement(Probe, { path: "/overview" }));
      });
      assert.equal(latest.loading, true);
      assert.equal(latest.data, null);

      await act(async () => {
        resolveFirst(jsonResponse(200, { workspaces: 3 }));
        await first;
      });
      assert.equal(latest.loading, false);
      assert.deepEqual(latest.data, { workspaces: 3 });
      assert.equal(latest.error, null);

      let resolveSecond;
      const second = new Promise((resolve) => {
        resolveSecond = resolve;
      });
      fetchMock.mock.mockImplementationOnce(async () => second);
      await act(async () => {
        latest.reload();
      });
      assert.equal(fetchMock.mock.callCount(), 2);
      await act(async () => {
        root.unmount();
        resolveSecond(jsonResponse(200, { workspaces: 99 }));
        await second;
      });
      assert.equal(
        fetchMock.mock.callCount(),
        2,
        "unmounted hook must not poll further",
      );
    } finally {
      globalThis.fetch = originalFetch;
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});

test("useApi wraps network failures in a user-facing ApiError", async () => {
  await withDom(async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    let latest;
    function Probe() {
      latest = useApi("/workers", "tok", 0);
      return null;
    }
    try {
      await act(async () => {
        root.render(createElement(Probe));
      });
      assert.equal(latest.loading, false);
      assert.ok(latest.error instanceof ApiError);
      assert.equal(latest.error.status, 0);
      assert.equal(latest.error.message, "تعذّر الاتصال بالخادم.");
    } finally {
      globalThis.fetch = originalFetch;
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});
