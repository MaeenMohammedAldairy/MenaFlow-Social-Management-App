import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import express from "express";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * `POST|GET|DELETE /api/notifications/push-token(s)` — the device registry.
 *
 * `lib/push-notifications.ts` is covered by its own PostgreSQL suites; what is
 * pinned here is the route's half, which is where a device identity becomes an
 * HTTP answer:
 *
 *  - every handler is user-scoped, so one merchant's sign-out cannot unregister
 *    another's device (the query-string form of DELETE exists precisely for
 *    clients that send no body);
 *  - the token bounds are enforced before anything is stored, and the format is
 *    deliberately not pattern-matched — only length and whitespace;
 *  - the platform is a closed set, so a junk value cannot reach the row.
 *
 * The route is bundled for real and served over Express; the collaborators are
 * replaced, so no database, Clerk or Expo call is involved.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const TOKEN = "ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]";

async function withPushRoute(run) {
  globalThis.__pushTest = {
    userId: "user-1",
    registered: [],
    listed: [{ token: TOKEN, platform: "ios", deviceId: "device-1" }],
    removed: 1,
  };
  const dir = await mkdtemp(path.join(here, ".push-route-test-"));
  const outfile = path.join(dir, "route.mjs");
  const stubs = {
    "../lib/owner-access": `
      const x = globalThis.__pushTest;
      export const requestOwnerId = () => x.userId;
    `,
    "../lib/push-notifications": `
      const x = globalThis.__pushTest;
      export const registerPushToken = async (input) => {
        x.registered.push(input);
      };
      export const listPushTokens = async (userId) => {
        x.listedFor = userId;
        return x.listed;
      };
      export const unregisterPushToken = async (userId, token) => {
        x.removedFor = { userId, token };
        return { removed: x.removed };
      };
    `,
  };
  const plugin = {
    name: "isolated-push-dependencies",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, (args) => {
        const tail = args.path.split("/").at(-1);
        const hit = stubs[args.path] ? args.path : stubs[tail] ? tail : null;
        return hit ? { path: hit, namespace: "mock" } : undefined;
      });
      builder.onLoad({ filter: /.*/, namespace: "mock" }, (args) => ({
        contents: stubs[args.path],
        loader: "js",
      }));
    },
  };
  let server;
  try {
    const built = await build({
      entryPoints: [path.join(here, "push-notifications.ts")],
      bundle: true,
      write: false,
      format: "esm",
      platform: "node",
      packages: "external",
      outfile,
      plugins: [plugin],
      logLevel: "silent",
    });
    await writeFile(outfile, built.outputFiles[0].contents);
    const route = (await import(pathToFileURL(outfile).href)).default;
    const app = express();
    app.use(express.json());
    app.use("/api", route);
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => {
      server.once("listening", resolve);
    });
    const { port } = server.address();
    await run(`http://127.0.0.1:${port}/api`);
  } finally {
    if (server) {
      await new Promise((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    }
    delete globalThis.__pushTest;
    await rm(dir, { recursive: true, force: true });
  }
}

const post = (base, payload) =>
  fetch(`${base}/notifications/push-token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });

test("an anonymous caller is refused on every push-token handler", async () => {
  await withPushRoute(async (base) => {
    globalThis.__pushTest.userId = null;
    const created = await post(base, { token: TOKEN, platform: "ios" });
    assert.equal(created.status, 401);
    assert.equal((await created.json()).code, "PUSH_TOKEN_UNAUTHENTICATED");

    const listed = await fetch(`${base}/notifications/push-tokens`);
    assert.equal(listed.status, 401);

    const removed = await fetch(`${base}/notifications/push-token`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: TOKEN }),
    });
    assert.equal(removed.status, 401);
    assert.deepEqual(globalThis.__pushTest.registered, []);
  });
});

test("a token is validated by length and whitespace, not by its prefix", async () => {
  await withPushRoute(async (base) => {
    const tooShort = await post(base, { token: "short", platform: "ios" });
    assert.equal(tooShort.status, 400);
    assert.equal((await tooShort.json()).code, "PUSH_TOKEN_INVALID");

    const spaced = await post(base, {
      token: `${TOKEN} ${TOKEN}`,
      platform: "ios",
    });
    assert.equal(spaced.status, 400);
    assert.equal((await spaced.json()).code, "PUSH_TOKEN_INVALID");

    const oversized = await post(base, {
      token: "x".repeat(201),
      platform: "ios",
    });
    assert.equal(oversized.status, 400);

    assert.deepEqual(globalThis.__pushTest.registered, []);
  });
});

test("the platform is a closed set and a valid registration is stored for the caller", async () => {
  await withPushRoute(async (base) => {
    const badPlatform = await post(base, { token: TOKEN, platform: "windows" });
    assert.equal(badPlatform.status, 400);
    assert.equal(
      (await badPlatform.json()).code,
      "PUSH_TOKEN_PLATFORM_INVALID",
    );

    const created = await post(base, {
      token: TOKEN,
      platform: "android",
      deviceId: "device-9",
    });
    assert.equal(created.status, 201);
    assert.deepEqual(await created.json(), { registered: true, token: TOKEN });
    assert.deepEqual(globalThis.__pushTest.registered, [
      {
        userId: "user-1",
        token: TOKEN,
        platform: "android",
        deviceId: "device-9",
      },
    ]);
  });
});

test("listing is scoped to the caller", async () => {
  await withPushRoute(async (base) => {
    const res = await fetch(`${base}/notifications/push-tokens`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      tokens: [{ token: TOKEN, platform: "ios", deviceId: "device-1" }],
    });
    assert.equal(globalThis.__pushTest.listedFor, "user-1");
  });
});

test("removal accepts the token in the body or the query and stays scoped", async () => {
  await withPushRoute(async (base) => {
    const missing = await fetch(`${base}/notifications/push-token`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).code, "PUSH_TOKEN_INVALID");

    const fromBody = await fetch(`${base}/notifications/push-token`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: TOKEN }),
    });
    assert.equal(fromBody.status, 200);
    assert.deepEqual(await fromBody.json(), { removed: 1 });

    // Sign-out clients often send no body; the query form must work too.
    const fromQuery = await fetch(
      `${base}/notifications/push-token?token=${encodeURIComponent(TOKEN)}`,
      { method: "DELETE" },
    );
    assert.equal(fromQuery.status, 200);
    assert.deepEqual(globalThis.__pushTest.removedFor, {
      userId: "user-1",
      token: TOKEN,
    });
  });
});
