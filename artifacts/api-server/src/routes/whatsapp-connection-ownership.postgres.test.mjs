// Optional: disposable PostgreSQL only; never point this at production.
//
// Who may hold a WhatsApp number, end to end: the real social routes, locks and
// migrations against a fake Evolution whose status codes follow the provider's
// source. Instance names derive from the phone number, so an account that let a
// number go still points at the instance name its next owner uses. These tests
// pin that an old row never regains that session.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { after, before, beforeEach, mock, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { build } from "esbuild";
import express from "express";
import pg from "pg";

import * as schemaIndexNs from "../../../../lib/db/src/schema/index.ts";
import {
  applyMigrationsToSchema,
  ensureVanillaPgShims,
  pgConnectionOptions,
  pgTestOptions,
} from "../lib/test-support/pg-test-harness.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PHONE = "+967777000111";
const options = pgTestOptions({ timeout: 60_000 });

const instances = new Map();
const calls = [];
const evolution = {
  createdCodes: 0,
  nameHeldForCreates: 0,
  /** Every request answers this status when set. */
  failure: null,
  refusesDelete: false,
  refusesWebhook: false,
};
const cleanup = [];
let pool;
let app;
let baseUrl;

function answerEvolution(req, body) {
  if (evolution.failure) return [evolution.failure, {}];
  const [, operation, name] = req.pathname.split("/").slice(1);
  if (operation === "fetchInstances") {
    return [
      200,
      [...instances].map(([instanceName, instance]) => ({
        name: instanceName,
        connectionStatus: instance.state,
        ownerJid: instance.ownerJid,
      })),
    ];
  }
  if (operation === "create") {
    if (evolution.nameHeldForCreates > 0) {
      evolution.nameHeldForCreates -= 1;
      return [403, { message: "This name is already in use" }];
    }
    if (instances.has(body.instanceName)) {
      return [403, { message: "This name is already in use" }];
    }
    evolution.createdCodes += 1;
    instances.set(body.instanceName, {
      state: "connecting",
      ownerJid: null,
      code: `CODE${String(evolution.createdCodes).padStart(4, "0")}`,
    });
    return [201, { instance: { instanceName: body.instanceName } }];
  }
  const instance = instances.get(name);
  if (!instance) return [404, {}];
  if (operation === "connectionState") {
    return [200, { instance: { instanceName: name, state: instance.state } }];
  }
  if (operation === "connect") return [200, { pairingCode: instance.code }];
  if (req.pathname.startsWith("/webhook/") && evolution.refusesWebhook) {
    return [500, {}];
  }
  if (operation === "logout") return [200, { status: "SUCCESS" }];
  if (operation === "delete" && evolution.refusesDelete) {
    return [400, { message: "Connection Closed" }];
  }
  if (operation === "delete") {
    instances.delete(name);
    return [200, { status: "SUCCESS" }];
  }
  return [201, {}];
}

async function listen(server) {
  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  cleanup.push(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
      }),
  );
  return `http://127.0.0.1:${server.address().port}`;
}

before(async () => {
  if (options.skip) return;
  const schema = `wa_ownership_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Client(pgConnectionOptions());
  await admin.connect();
  cleanup.push(async () => {
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  });
  await ensureVanillaPgShims(admin);
  await applyMigrationsToSchema(admin, schema);
  pool = new pg.Pool(
    pgConnectionOptions({
      options: `-c search_path=${schema},public`,
      max: 10,
      connectionTimeoutMillis: 5_000,
    }),
  );
  cleanup.push(() => pool.end());
  mock.module("@workspace/db", {
    namedExports: { ...schemaIndexNs, db: drizzle(pool), pool },
  });

  const evolutionUrl = await listen(
    http.createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const { pathname } = new URL(req.url, "http://evolution");
      calls.push(`${req.method} ${pathname}`);
      const [status, payload] = answerEvolution(
        { pathname },
        raw ? JSON.parse(raw) : null,
      );
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    }),
  );
  Object.assign(process.env, {
    LOG_LEVEL: "silent",
    ENCRYPTION_KEY: "a".repeat(64),
    WHATSAPP_EVOLUTION_BASE_URL: evolutionUrl,
    WHATSAPP_EVOLUTION_API_KEY: "test-key",
    WHATSAPP_EVOLUTION_WEBHOOK_SECRET: "test-secret",
    WHATSAPP_EVOLUTION_WEBHOOK_URL: "https://api.example.test/webhook",
  });

  const identityStubs = {
    "owner-access": `
      export const requestOwnerId = (req) => req.headers["x-user"];
      export const requireOwnerId = requestOwnerId;
      export const isLocalAuthDisabled = () => true;
      export const canWriteProducts = () => true;
    `,
    "workspace-context": `
      export const requireWorkspace = (_req, _res, next) => next();
      export const requestWorkspaceId = (req) => req.headers["x-workspace"];
      export const requestWorkspaceContext = (req) => ({
        role: "owner",
        workspaceId: req.headers["x-workspace"],
        userId: req.headers["x-user"],
      });
    `,
  };
  const bundle = await build({
    stdin: {
      contents: `
        export { default as social } from "./social.ts";
        export {
          processAcceptedWhatsAppWebhookEvent,
          processWhatsAppAutoReplyQueue,
          syncGroupHistory,
        } from "../lib/whatsapp-sync.ts";
        export { processWhatsAppOrderConfirmationsQueue } from
          "../lib/whatsapp-order-confirmation-queue.ts";
        export { finishPendingWhatsAppUnlinks } from
          "../lib/whatsapp-pending-unlink.ts";
        export { clearConnectionStateCache } from "../lib/whatsapp-evolution.ts";
      `,
      resolveDir: HERE,
      loader: "ts",
    },
    bundle: true,
    packages: "external",
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "identity",
        setup(builder) {
          builder.onResolve(
            { filter: /\/(owner-access|workspace-context)(\.ts)?$/ },
            (args) => ({
              path: path.basename(args.path).replace(/\.ts$/, ""),
              namespace: "identity",
            }),
          );
          builder.onLoad({ filter: /.*/, namespace: "identity" }, (args) => ({
            contents: identityStubs[args.path],
            loader: "js",
          }));
        },
      },
    ],
  });
  // Inside the package so the external npm imports resolve.
  const dir = await mkdtemp(path.join(HERE, "../../.test-bundle-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "social.mjs");
  await writeFile(file, bundle.outputFiles[0].text);
  app = await import(pathToFileURL(file).href);

  const server = express();
  server.use(express.json());
  server.use(app.social);
  baseUrl = await listen(http.createServer(server));

  for (const [workspace, user] of [
    ["ws-a", "user-a"],
    ["ws-a2", "user-a"],
    ["ws-b", "user-b"],
  ]) {
    await pool.query(
      "INSERT INTO mena_workspaces (id, name, created_by) VALUES ($1, $1, $2)",
      [workspace, user],
    );
    await pool.query(
      `INSERT INTO mena_workspace_members (id, workspace_id, user_id, role)
       VALUES ($1, $1, $2, 'owner')`,
      [workspace, user],
    );
  }
});

after(async () => {
  for (const step of cleanup.reverse()) await step();
});

beforeEach(async () => {
  if (options.skip) return;
  await pool.query("DELETE FROM mena_whatsapp_connections");
  await pool.query("DELETE FROM mena_whatsapp_direct_messages");
  instances.clear();
  evolution.nameHeldForCreates = 0;
  evolution.failure = null;
  evolution.refusesDelete = false;
  evolution.refusesWebhook = false;
  app.clearConnectionStateCache();
  calls.length = 0;
});

async function request(workspace, method, url, body) {
  const response = await fetch(`${baseUrl}${url}`, {
    method,
    headers: {
      "x-workspace": workspace,
      "x-user": workspace === "ws-b" ? "user-b" : "user-a",
      "content-type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() };
}

const connect = (workspace, extra = {}) =>
  request(workspace, "POST", "/social/whatsapp/connect", {
    phoneNumber: PHONE,
    ...extra,
  });
const disconnect = (workspace) =>
  request(workspace, "DELETE", "/social/whatsapp");
const pollStatus = (workspace, instanceName) =>
  request(
    workspace,
    "GET",
    `/social/whatsapp/connection-status?instanceName=${instanceName}`,
  );
const openApp = async (workspace) =>
  (await request(workspace, "GET", "/social/connections")).body.whatsapp;

async function connectionRow(workspace) {
  const { rows } = await pool.query(
    `SELECT status, unlinked_at IS NOT NULL AS unlinked
     FROM mena_whatsapp_connections WHERE workspace_id = $1`,
    [workspace],
  );
  return rows[0];
}

/** The merchant enters the code on the phone. */
function phoneLinks() {
  for (const instance of instances.values()) {
    instance.state = "open";
    instance.ownerJid = "967777000111@s.whatsapp.net";
  }
}

function setProviderState(state) {
  for (const instance of instances.values()) instance.state = state;
  app.clearConnectionStateCache();
}

async function link(workspace) {
  const { status, body } = await connect(workspace);
  assert.equal(status, 200, JSON.stringify(body));
  phoneLinks();
  app.clearConnectionStateCache();
  const poll = await pollStatus(workspace, body.instanceName);
  assert.equal(poll.body.state, "connected");
  return body.instanceName;
}

async function numberMovesFromAToB() {
  await link("ws-a");
  await disconnect("ws-a");
  const instanceName = await link("ws-b");
  app.clearConnectionStateCache();
  return instanceName;
}

test(
  "a number that moved to another account stays with that account",
  options,
  async () => {
    const instanceName = await numberMovesFromAToB();

    const card = await openApp("ws-a");
    assert.equal(card.connected, false);
    assert.equal(card.connectionState, "disconnected");
    assert.equal(
      (await pollStatus("ws-a", instanceName)).body.state,
      "disconnected",
    );
    assert.deepEqual(await connectionRow("ws-a"), {
      status: "disconnected",
      unlinked: true,
    });
    assert.equal((await connect("ws-a")).body.code, "WHATSAPP_PHONE_IN_USE");

    await app.processAcceptedWhatsAppWebhookEvent({
      event: "messages.upsert",
      instance: instanceName,
      data: {
        key: {
          remoteJid: "967700000009@s.whatsapp.net",
          fromMe: false,
          id: "MSG-1",
        },
        message: { conversation: "for account B only" },
        messageTimestamp: Math.floor(Date.now() / 1000),
      },
    });
    const { rows } = await pool.query(
      "SELECT workspace_id FROM mena_whatsapp_direct_messages",
    );
    assert.deepEqual(rows, [{ workspace_id: "ws-b" }]);

    // A pressing disconnect again must not cut B off; B still can.
    assert.equal(
      (await disconnect("ws-a")).body.evolutionInstanceDeleted,
      false,
    );
    assert.equal(instances.size, 1);
    assert.equal(
      (await disconnect("ws-b")).body.evolutionInstanceDeleted,
      true,
    );
    assert.equal(instances.size, 0);
  },
);

test(
  "an unmarked old row does not follow a session another account owns",
  options,
  async () => {
    const instanceName = await numberMovesFromAToB();
    await pool.query(
      "UPDATE mena_whatsapp_connections SET unlinked_at = NULL WHERE workspace_id = 'ws-a'",
    );
    assert.equal((await openApp("ws-a")).connected, false);
    assert.equal(
      (await pollStatus("ws-a", instanceName)).body.state,
      "disconnected",
    );
    assert.equal((await connectionRow("ws-a")).status, "disconnected");
  },
);

test(
  "background work never uses the new owner's session for the old workspace",
  options,
  async () => {
    const instanceName = await numberMovesFromAToB();
    await pool.query(
      `INSERT INTO mena_whatsapp_auto_reply_events
       (id, owner_id, workspace_id, instance_name, remote_message_id, status)
     VALUES ('reply-1', 'user-a', 'ws-a', $1, 'OLD-1', 'queued')`,
      [instanceName],
    );
    await pool.query(
      `INSERT INTO mena_orders
       (id, order_number, owner_id, client_request_id, workspace_id,
        customer_name, currency, total, status, source_platform, source_whatsapp_instance_name,
        source_conversation_id, whatsapp_confirmation_status)
     VALUES ('order-1', 'O-1', 'user-a', 'request-1', 'ws-a', 'Customer',
        'YER', 1, 'confirmed', 'whatsapp', $1, 'conversation', 'queued')`,
      [instanceName],
    );
    calls.length = 0;

    await app.processWhatsAppAutoReplyQueue();
    await app.processWhatsAppOrderConfirmationsQueue();
    const history = await app.syncGroupHistory(
      "ws-a",
      instanceName,
      "120363000000000001@g.us",
      "Group",
      "group-1",
    );

    const reply = await pool.query(
      "SELECT status, error_code FROM mena_whatsapp_auto_reply_events WHERE id = 'reply-1'",
    );
    assert.deepEqual(reply.rows[0], {
      status: "failed",
      error_code: "WHATSAPP_CONNECTION_NOT_FOUND",
    });
    const order = await pool.query(
      `SELECT whatsapp_confirmation_status AS status, whatsapp_confirmation_error AS error
     FROM mena_orders WHERE id = 'order-1'`,
    );
    assert.deepEqual(order.rows[0], {
      status: "manual_followup",
      error: "WHATSAPP_CONNECTION_NOT_FOUND",
    });
    assert.equal(history.status, "cancelled");
    assert.deepEqual(calls, []);
  },
);

test(
  "leaving a number shared with my other workspace survives a refresh, and joining again works",
  options,
  async () => {
    await link("ws-a");
    assert.equal((await connect("ws-a2")).body.state, "connected");
    assert.equal(
      (await disconnect("ws-a2")).body.evolutionInstanceDeleted,
      false,
    );

    assert.equal((await openApp("ws-a2")).connected, false);
    assert.equal((await connectionRow("ws-a2")).status, "disconnected");
    assert.equal((await openApp("ws-a")).connected, true);

    assert.equal((await connect("ws-a2")).body.state, "connected");
    assert.deepEqual(await connectionRow("ws-a2"), {
      status: "connected",
      unlinked: false,
    });
  },
);

test("a brief provider drop still recovers on its own", options, async () => {
  await link("ws-a");
  setProviderState("close");
  assert.equal((await openApp("ws-a")).connectionState, "disconnected");
  setProviderState("open");

  // The live session is still A's, so nobody else can take or delete it.
  assert.equal((await connect("ws-b")).body.code, "WHATSAPP_PHONE_IN_USE");
  assert.equal(instances.size, 1);

  assert.equal((await openApp("ws-a")).connected, true);
  assert.equal((await connectionRow("ws-a")).status, "connected");
});

test(
  "an unfinished pairing does not reserve the number, a finished one does",
  options,
  async () => {
    assert.equal((await connect("ws-a")).status, 200);
    const taken = await connect("ws-b");
    assert.equal(taken.status, 200, JSON.stringify(taken.body));
    assert.deepEqual(await connectionRow("ws-a"), {
      status: "failed",
      unlinked: true,
    });
    phoneLinks();
    app.clearConnectionStateCache();
    assert.equal(
      (await pollStatus("ws-b", taken.body.instanceName)).body.state,
      "connected",
    );
    assert.equal((await openApp("ws-a")).connected, false);

    // The provider reconnecting a linked phone also reads `connecting`.
    setProviderState("connecting");
    await openApp("ws-b");
    assert.equal((await connectionRow("ws-b")).status, "connecting");
    assert.equal((await connect("ws-a")).body.code, "WHATSAPP_PHONE_IN_USE");
  },
);

test(
  "asking for a new code after the phone linked keeps the session",
  options,
  async () => {
    const { body } = await connect("ws-a");
    await pollStatus("ws-a", body.instanceName); // caches `connecting`
    phoneLinks();
    const refreshed = await connect("ws-a", { refreshCode: true });
    assert.equal(refreshed.body.state, "connected");
    assert.equal(calls.filter((call) => call.startsWith("DELETE")).length, 0);
  },
);

test(
  "a name the provider has not released yet does not fail the pairing",
  options,
  async () => {
    await connect("ws-a");
    evolution.nameHeldForCreates = 1;
    const refreshed = await connect("ws-a", { refreshCode: true });
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.body));
    assert.equal(refreshed.body.pairingCode, [...instances.values()][0].code);
  },
);

test(
  "an instance no workspace claims is replaced, never joined",
  options,
  async () => {
    await link("ws-a");
    await pool.query("DELETE FROM mena_whatsapp_connections");
    app.clearConnectionStateCache();
    const { body } = await connect("ws-b");
    assert.equal(body.state, "connecting");
    assert.ok(body.pairingCode);
  },
);

test(
  "a shared number whose instance is gone can be paired again",
  options,
  async () => {
    await link("ws-a");
    instances.clear();
    const { status, body } = await connect("ws-a2");
    assert.equal(status, 200, JSON.stringify(body));
    assert.ok(body.pairingCode);
  },
);

test("a cancelled pairing reads as not linked", options, async () => {
  await connect("ws-a");
  await request("ws-a", "DELETE", "/social/whatsapp?cancelPairing=true");
  const card = await openApp("ws-a");
  assert.equal(card.connectionState, "disconnected");
  assert.ok(card.unlinkedAt);
});

test(
  "parallel polls while pairing do not exhaust the database pool",
  options,
  async () => {
    const { body } = await connect("ws-a");
    const polls = await Promise.all(
      Array.from({ length: 20 }, () => pollStatus("ws-a", body.instanceName)),
    );
    assert.deepEqual(
      polls.map((poll) => poll.status),
      polls.map(() => 200),
    );
  },
);

for (const [name, fault] of [
  ["is down", { failure: 502 }],
  ["rejects our key", { failure: 401 }],
  ["refuses the delete", { refusesDelete: true }],
]) {
  test(
    `disconnecting works when the provider ${name}, and the session is removed later`,
    options,
    async () => {
      await link("ws-a");
      Object.assign(evolution, fault);
      const { status, body } = await disconnect("ws-a");
      assert.equal(status, 200, JSON.stringify(body));
      assert.equal(body.disconnected, true);
      assert.equal(body.evolutionInstanceDeleted, false);
      assert.equal(body.providerUnlinkPending, true);
      assert.deepEqual(await connectionRow("ws-a"), {
        status: "disconnected",
        unlinked: true,
      });
      assert.equal(await app.finishPendingWhatsAppUnlinks(), 0);
      assert.equal(instances.size, 1);

      Object.assign(evolution, { failure: null, refusesDelete: false });
      // Still open at the provider, but no longer this workspace's.
      assert.equal((await openApp("ws-a")).connected, false);
      assert.equal(await app.finishPendingWhatsAppUnlinks(), 1);
      assert.equal(instances.size, 0);
      assert.equal(await app.finishPendingWhatsAppUnlinks(), 0);
    },
  );
}

test(
  "a pairing can be cancelled while the provider is down",
  options,
  async () => {
    await connect("ws-a");
    evolution.failure = 502;
    app.clearConnectionStateCache();
    const { status, body } = await request(
      "ws-a",
      "DELETE",
      "/social/whatsapp?cancelPairing=true",
    );
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.providerUnlinkPending, true);
    assert.deepEqual(await connectionRow("ws-a"), {
      status: "failed",
      unlinked: true,
    });
  },
);

test(
  "finishing old unlinks never touches a session someone uses",
  options,
  async () => {
    await numberMovesFromAToB();
    assert.equal(await app.finishPendingWhatsAppUnlinks(), 0);

    // B's session drops for a moment: not an unlink, so still off limits.
    setProviderState("close");
    await openApp("ws-b");
    assert.deepEqual(await connectionRow("ws-b"), {
      status: "disconnected",
      unlinked: false,
    });
    assert.equal(await app.finishPendingWhatsAppUnlinks(), 0);
    assert.equal(instances.size, 1);
  },
);

test(
  "finishing old unlinks waits for a pairing of the same number",
  options,
  async () => {
    await link("ws-a");
    evolution.failure = 502;
    await disconnect("ws-a");
    evolution.failure = null;
    const pairing = await pool.connect();
    const key = "menaflow:whatsapp-phone:967777000111";
    try {
      await pairing.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [
        key,
      ]);
      assert.equal(await app.finishPendingWhatsAppUnlinks(), 0);
      assert.equal(instances.size, 1);
    } finally {
      await pairing.query(
        "SELECT pg_advisory_unlock(hashtextextended($1, 0))",
        [key],
      );
      pairing.release();
    }
    assert.equal(await app.finishPendingWhatsAppUnlinks(), 1);
  },
);

test(
  "a rejected provider key is not reported as an expired login",
  options,
  async () => {
    evolution.failure = 401;
    assert.equal((await connect("ws-a")).status, 503);
  },
);

async function automation(workspace) {
  const { rows } = await pool.query(
    `SELECT auto_sync_enabled AS sync, auto_reply_enabled AS reply
     FROM mena_whatsapp_connections WHERE workspace_id = $1`,
    [workspace],
  );
  return rows[0];
}
const setAutomation = (workspace, sync, reply) =>
  pool.query(
    `UPDATE mena_whatsapp_connections
     SET auto_sync_enabled = $2, auto_reply_enabled = $3 WHERE workspace_id = $1`,
    [workspace, sync, reply],
  );

test(
  "linking again after a disconnect resumes group syncing, not automatic replies",
  options,
  async () => {
    await link("ws-a");
    await setAutomation("ws-a", true, true);
    await disconnect("ws-a");
    assert.deepEqual(await automation("ws-a"), { sync: false, reply: false });
    await link("ws-a");
    assert.deepEqual(await automation("ws-a"), { sync: true, reply: false });

    // The instant join of a number already open in my other workspace.
    await connect("ws-a2");
    await disconnect("ws-a2");
    assert.equal((await connect("ws-a2")).body.state, "connected");
    assert.deepEqual(await automation("ws-a2"), { sync: true, reply: false });
  },
);

test(
  "syncing the merchant switched off stays off through a new code or a brief drop",
  options,
  async () => {
    await connect("ws-a");
    await setAutomation("ws-a", false, false);
    await connect("ws-a", { refreshCode: true });
    assert.equal((await automation("ws-a")).sync, false);

    phoneLinks();
    app.clearConnectionStateCache();
    await openApp("ws-a");
    setProviderState("close");
    await openApp("ws-a");
    assert.equal((await connectionRow("ws-a")).status, "disconnected");
    await link("ws-a");
    assert.equal((await automation("ws-a")).sync, false);
  },
);

test(
  "joining a shared number is not saved when its webhook cannot be set",
  options,
  async () => {
    await link("ws-a");
    evolution.refusesWebhook = true;
    assert.notEqual((await connect("ws-a2")).status, 200);
    assert.equal(await connectionRow("ws-a2"), undefined);

    evolution.refusesWebhook = false;
    assert.equal((await connect("ws-a2")).body.state, "connected");
  },
);
