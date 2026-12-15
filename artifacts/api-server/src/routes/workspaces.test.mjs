import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

async function loadWorkspacesRouter({
  ownerId,
  context,
  memberships,
  updatedRow,
  existingDeletion,
  createdDeletion,
}) {
  const routes = [];
  const table = (name) =>
    new Proxy(
      { __table: name },
      { get: (target, key) => target[key] ?? `${name}.${String(key)}` },
    );
  const tables = Object.fromEntries(
    ["workspaceDeletionRequests", "workspaceMembers", "workspaces"].map((n) => [
      n,
      table(n),
    ]),
  );
  const dbOps = { updatedPayloads: [] };
  const db = {
    select: () => {
      let tbl = "";
      const chain = {
        from: (t) => {
          tbl = t.__table;
          return chain;
        },
        innerJoin: () => chain,
        where: () => chain,
        limit: () => chain,
        then: (resolve) => {
          if (tbl === "workspaceMembers") return resolve(memberships ?? []);
          if (tbl === "workspaceDeletionRequests")
            return resolve(existingDeletion ? [existingDeletion] : []);
          return resolve([]);
        },
      };
      return chain;
    },
    update: (tbl) => ({
      set: (values) => {
        dbOps.updatedPayloads.push({ table: tbl.__table, values });
        return {
          where: () => ({
            returning: async () =>
              tbl.__table === "workspaces"
                ? updatedRow
                  ? [updatedRow]
                  : []
                : [
                    {
                      id: "del-1",
                      status: values.status,
                      requestedAt: values.requestedAt,
                      completedAt: null,
                    },
                  ],
          }),
        };
      },
    }),
    insert: () => ({
      values: () => ({
        onConflictDoNothing: () => ({
          returning: async () => (createdDeletion ? [createdDeletion] : []),
        }),
      }),
    }),
  };

  globalThis.__workspacesTest = { routes, db, tables, ownerId, context };
  const stubs = {
    express: `const __ws = globalThis.__workspacesTest; export const Router = () => ({
      get: (p, ...fns) => __ws.routes.push({ method: "GET", path: p, handler: fns.at(-1) }),
      patch: (p, ...fns) => __ws.routes.push({ method: "PATCH", path: p, handler: fns.at(-1) }),
      post: (p, ...fns) => __ws.routes.push({ method: "POST", path: p, handler: fns.at(-1) }),
    });`,
    "drizzle-orm": `export const eq=(...a)=>a;`,
    "@workspace/db": `
      const f = globalThis.__workspacesTest;
      export const db = f.db;
      export const { workspaceDeletionRequests, workspaceMembers, workspaces } = f.tables;
    `,
    "@workspace/api-zod": `
      export const UpdateWorkspaceCurrentBody = {
        safeParse: (body) =>
          body && typeof body === "object"
            ? { success: true, data: body }
            : { success: false },
      };
    `,
    scheduling: `
      export const isValidTimezone = (tz) => tz === "Asia/Aden";
      export const normalizeCountryCode = (c) => (c === "ye" ? "YE" : null);
    `,
    "workspace-export": `export const buildWorkspaceExport = async () => ({ workspace: { id: "ws1" } });`,
    "owner-access": `const __ws = globalThis.__workspacesTest; export const requestOwnerId = () => __ws.ownerId;`,
    "workspace-context": `
      const __ws = globalThis.__workspacesTest;
      export const requireWorkspace = (_r, _s, n) => n?.();
      export const requestWorkspaceContext = () => __ws.context;
    `,
  };

  try {
    const result = await build({
      entryPoints: [new URL("./workspaces.ts", import.meta.url).pathname],
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      plugins: [
        {
          name: "workspaces-fixture",
          setup(builder) {
            builder.onResolve({ filter: /.*/ }, (args) => {
              const tail = args.path.split("/").at(-1);
              const hit = stubs[args.path]
                ? args.path
                : stubs[tail]
                  ? tail
                  : null;
              return hit ? { path: hit, namespace: "ws-stub" } : undefined;
            });
            builder.onLoad({ filter: /.*/, namespace: "ws-stub" }, (args) => ({
              contents: stubs[args.path],
              loader: "js",
            }));
          },
        },
      ],
    });
    await import(
      `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}#${Math.random()}`
    );
    return { routes, dbOps };
  } finally {
    delete globalThis.__workspacesTest;
  }
}

function makeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: undefined,
    status(c) {
      this.statusCode = c;
      return this;
    },
    setHeader(k, v) {
      this.headers[k] = v;
    },
    json(b) {
      this.body = b;
      return this;
    },
  };
  return res;
}

test("workspaces routes enforce auth, owner-only mutation, validation, and failed deletion-request restart", async () => {
  // Unauthenticated GET /workspaces -> 401
  const unauth = await loadWorkspacesRouter({ ownerId: null, context: null });
  const res401 = makeRes();
  await unauth.routes
    .find((r) => r.method === "GET" && r.path === "/workspaces")
    .handler({}, res401, () => {});
  assert.equal(res401.statusCode, 401);

  // Member PATCH /workspaces/current -> 403
  const member = await loadWorkspacesRouter({
    ownerId: "u1",
    context: {
      workspaceId: "ws1",
      workspaceName: "Shop",
      role: "member",
      userId: "u1",
    },
  });
  const res403 = makeRes();
  await member.routes
    .find((r) => r.method === "PATCH" && r.path === "/workspaces/current")
    .handler({ body: { name: "New" } }, res403, () => {});
  assert.equal(res403.statusCode, 403);

  // Owner PATCH validates empty fields, invalid country/timezone, and updates valid input
  const owner = await loadWorkspacesRouter({
    ownerId: "u1",
    context: {
      workspaceId: "ws1",
      workspaceName: "Shop",
      role: "owner",
      userId: "u1",
    },
    updatedRow: {
      id: "ws1",
      name: "متجر اليمن",
      businessType: "retail",
      country: "YE",
      timezone: "Asia/Aden",
    },
    existingDeletion: {
      id: "del-1",
      status: "failed",
      requestedAt: new Date("2026-10-01"),
      completedAt: null,
    },
  });
  const patchHandler = owner.routes.find(
    (r) => r.method === "PATCH" && r.path === "/workspaces/current",
  ).handler;

  const emptyPatch = makeRes();
  await patchHandler({ body: {} }, emptyPatch, () => {});
  assert.equal(emptyPatch.statusCode, 400);

  const badCountry = makeRes();
  await patchHandler({ body: { country: "invalid" } }, badCountry, () => {});
  assert.equal(badCountry.statusCode, 422);

  const okPatch = makeRes();
  await patchHandler(
    { body: { name: " متجر اليمن ", country: "ye", timezone: "Asia/Aden" } },
    okPatch,
    () => {},
  );
  assert.equal(okPatch.statusCode, 200);
  assert.equal(okPatch.body.country, "YE");

  // POST deletion-request resets exhausted failed request back to pending
  const delPost = owner.routes.find(
    (r) =>
      r.method === "POST" && r.path === "/workspaces/current/deletion-request",
  ).handler;
  const restartedRes = makeRes();
  await delPost({}, restartedRes, () => {});
  assert.equal(restartedRes.statusCode, 200);
  assert.equal(restartedRes.body.request.status, "pending");
});
