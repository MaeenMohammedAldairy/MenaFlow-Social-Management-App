import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import express from "express";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const state = { calls: [], errorCode: null, logs: [], canWrite: true };
const mockSources = {
  "product-intake-service": `
    export const requireProductWriter=(req,res,next)=>globalThis.__associationRouteTest.canWrite
      ? next()
      : res.status(403).json({error:"forbidden"});
  `,
  "workspace-context": `
    export const requireWorkspace=(req,res,next)=>req.get("x-workspace") ? next() : res.status(401).json({error:"workspace required"});
    export const requestWorkspaceId=(req)=>req.get("x-workspace");
    export const requestWorkspaceUserId=(req)=>req.get("x-user") || "unknown-user";
  `,
  "whatsapp-content-associations": `
    const state=globalThis.__associationRouteTest;
    export const WHATSAPP_ASSOCIATION_BATCH_LIMIT=25;
    export class WhatsAppContentAssociationError extends Error {
      constructor(code){ super(code); this.code=code; }
    }
    export const decideWhatsAppContentAssociation=async(input)=>{
      state.calls.push({operation:"decide",input});
      return {decision:input.decision,contentBundleId:input.decision==="accepted"?"bundle-1":null};
    };
    export const resetWhatsAppContentAssociation=async(input)=>{
      state.calls.push({operation:"reset",input});
      return {reset:true,groupMembershipChanged:false};
    };
    export const decideWhatsAppContentAssociationsBatch=async(input)=>{
      state.calls.push({operation:"batch",input});
      return input.decisions.map((item)=>({ok:true,decision:item.decision==="reset"?"undecided":item.decision,contentBundleId:null}));
    };
    export const undoWhatsAppContentAssociation=async(input)=>{
      state.calls.push({operation:"undo",input});
      if(state.errorCode) throw new WhatsAppContentAssociationError(state.errorCode);
      return {undone:true,groupMembershipChanged:true};
    };
  `,
  logger: `export const logger={error:(context,message)=>globalThis.__associationRouteTest.logs.push([context,message])};`,
};

async function withRoute(run) {
  globalThis.__associationRouteTest = state;
  state.calls.length = 0;
  state.logs.length = 0;
  state.errorCode = null;
  state.canWrite = true;
  const dir = await mkdtemp(
    path.join(here, ".whatsapp-association-route-test-"),
  );
  const outfile = path.join(dir, "route.mjs");
  const plugin = {
    name: "isolated-association-route-dependencies",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, (args) => {
        if (
          path.resolve(args.path) ===
          path.join(here, "whatsapp-content-associations.ts")
        )
          return null;
        const base = path.basename(args.path).replace(/\.ts$/, "");
        const name = mockSources[args.path]
          ? args.path
          : mockSources[base]
            ? base
            : null;
        return name ? { path: name, namespace: "mock" } : null;
      });
      builder.onLoad({ filter: /.*/, namespace: "mock" }, (args) => ({
        contents: mockSources[args.path],
        loader: "js",
      }));
    },
  };
  let server;
  try {
    const built = await build({
      entryPoints: [path.join(here, "whatsapp-content-associations.ts")],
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
    await run(
      `http://127.0.0.1:${server.address().port}/api/social/whatsapp/content-associations`,
    );
  } finally {
    if (server)
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    delete globalThis.__associationRouteTest;
    await rm(dir, { recursive: true, force: true });
  }
}

test("association mutations require a product writer role", async () => {
  await withRoute(async (url) => {
    state.canWrite = false;
    for (const method of ["POST", "DELETE"]) {
      const response = await fetch(url, {
        method,
        headers: {
          "content-type": "application/json",
          "x-workspace": "workspace",
        },
        body: JSON.stringify({
          firstMessageId: "a",
          secondMessageId: "b",
          decision: "accepted",
        }),
      });
      assert.equal(response.status, 403);
    }
    const batch = await fetch(`${url}/batch`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-workspace": "workspace",
      },
      body: JSON.stringify({
        decisions: [
          { firstMessageId: "a", secondMessageId: "b", decision: "accepted" },
        ],
      }),
    });
    assert.equal(batch.status, 403);
    assert.equal(state.calls.length, 0);
  });
});

test("DELETE association route validates ids, records user scope, and maps a missing row safely", async () => {
  await withRoute(async (url) => {
    const invalid = await fetch(url, {
      method: "DELETE",
      headers: {
        "content-type": "application/json",
        "x-workspace": "workspace",
      },
      body: JSON.stringify({ firstMessageId: "same", secondMessageId: "same" }),
    });
    assert.equal(invalid.status, 400);
    assert.equal(state.calls.length, 0);

    const response = await fetch(url, {
      method: "DELETE",
      headers: {
        "content-type": "application/json",
        "x-workspace": "workspace",
        "x-user": "merchant-user",
      },
      body: JSON.stringify({
        firstMessageId: "photo",
        secondMessageId: "caption",
      }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      undone: true,
      groupMembershipChanged: true,
    });
    assert.deepEqual(state.calls[0], {
      operation: "undo",
      input: {
        decidedBy: "merchant-user",
        workspaceId: "workspace",
        firstMessageId: "photo",
        secondMessageId: "caption",
      },
    });

    state.errorCode = "ASSOCIATION_DECISION_NOT_FOUND";
    const missing = await fetch(url, {
      method: "DELETE",
      headers: {
        "content-type": "application/json",
        "x-workspace": "workspace",
      },
      body: JSON.stringify({
        firstMessageId: "photo",
        secondMessageId: "caption",
      }),
    });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).code, "ASSOCIATION_DECISION_NOT_FOUND");
  });
});

test("POST supports dismissed and reset decisions, and DELETE mode=reset clears any state", async () => {
  await withRoute(async (url) => {
    const headers = {
      "content-type": "application/json",
      "x-workspace": "workspace",
      "x-user": "admin-user",
    };
    const dismissed = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        firstMessageId: "text",
        secondMessageId: "photo",
        decision: "dismissed",
      }),
    });
    assert.equal(dismissed.status, 200);
    assert.deepEqual(await dismissed.json(), {
      decision: "dismissed",
      contentBundleId: null,
    });

    const reset = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        firstMessageId: "text",
        secondMessageId: "photo",
        decision: "reset",
      }),
    });
    assert.equal(reset.status, 200);
    assert.deepEqual(await reset.json(), {
      decision: "undecided",
      contentBundleId: null,
      reset: true,
      groupMembershipChanged: false,
    });

    const deleteReset = await fetch(url, {
      method: "DELETE",
      headers,
      body: JSON.stringify({
        firstMessageId: "text",
        secondMessageId: "photo",
        mode: "reset",
      }),
    });
    assert.equal(deleteReset.status, 200);
    assert.equal(state.calls.at(-1).operation, "reset");

    const bad = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        firstMessageId: "text",
        secondMessageId: "photo",
        decision: "maybe",
      }),
    });
    assert.equal(bad.status, 400);
  });
});

test("POST /batch enforces 1..25 valid items and returns per-item results", async () => {
  await withRoute(async (url) => {
    const headers = {
      "content-type": "application/json",
      "x-workspace": "workspace",
      "x-user": "merchant-user",
    };
    const tooLarge = await fetch(`${url}/batch`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        decisions: Array.from({ length: 26 }, (_, index) => ({
          firstMessageId: `a-${index}`,
          secondMessageId: `b-${index}`,
          decision: "accepted",
        })),
      }),
    });
    assert.equal(tooLarge.status, 400);

    const ok = await fetch(`${url}/batch`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        decisions: [
          { firstMessageId: "a", secondMessageId: "b", decision: "accepted" },
          { firstMessageId: "c", secondMessageId: "d", decision: "dismissed" },
          { firstMessageId: "e", secondMessageId: "f", decision: "reset" },
        ],
      }),
    });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.applied, 3);
    assert.deepEqual(
      body.results.map((item) => item.decision),
      ["accepted", "dismissed", "undecided"],
    );
    assert.equal(state.calls.at(-1).operation, "batch");
    assert.equal(state.calls.at(-1).input.decidedBy, "merchant-user");
  });
});
