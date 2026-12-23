/**
 * The grouping pass's own model call, at the point where the meter refuses it.
 *
 * A spent AI quota used to be logged exactly like a broken provider: a warning
 * carrying the error, which the logger serializes into a twenty-line stack trace
 * on every deploy, and a fifteen-minute backoff that cannot outlast a billing
 * period. These tests pin the two outcomes the pass must keep apart.
 */

import assert from "node:assert/strict";
import { mock, test } from "node:test";

const state = { media: [], fingerprints: [], messages: [] };
const warnings = [];
let meteredCalls = 0;
let meteredFailure = null;
let visionContent = null;
let mediaReads = 0;
const readIds = [];

const table = (name) =>
  new Proxy(
    { __table: name },
    {
      get: (target, field) =>
        field === "__table" ? target.__table : (row) => row[field],
    },
  );
const menaWhatsAppMessageMedia = table("media");
const menaWhatsAppImageFingerprints = table("fingerprints");
const menaWhatsAppMessages = table("messages");

const savedReadings = [];
class Query {
  constructor(projection) {
    this.projection = projection;
  }
  from(source) {
    this.table = source.__table;
    return this;
  }
  where(predicate) {
    this.predicate = predicate;
    return this;
  }
  orderBy() {
    return this;
  }
  limit(max) {
    this.max = max;
    return this;
  }
  then(resolve, reject) {
    let rows = (state[this.table] ?? []).filter((row) =>
      this.predicate ? this.predicate(row) : true,
    );
    if (this.projection) {
      rows = rows.map((row) =>
        Object.fromEntries(
          Object.entries(this.projection).map(([key, field]) => [
            key,
            field(row),
          ]),
        ),
      );
    }
    return Promise.resolve(rows.slice(0, this.max ?? rows.length)).then(
      resolve,
      reject,
    );
  }
}

const drizzle = await import("drizzle-orm");
const value = (field, row) =>
  typeof field === "function" ? field(row) : field;
mock.module("drizzle-orm", {
  namedExports: {
    ...drizzle,
    and:
      (...items) =>
      (row) =>
        items.filter(Boolean).every((predicate) => predicate(row)),
    eq: (left, right) => (row) => value(left, row) === value(right, row),
    gte: (left, right) => (row) =>
      new Date(value(left, row)).getTime() >=
      new Date(value(right, row)).getTime(),
    lte: (left, right) => (row) =>
      new Date(value(left, row)).getTime() <=
      new Date(value(right, row)).getTime(),
    inArray: (field, values) => (row) => values.includes(value(field, row)),
    asc: () => ({}),
    desc: () => ({}),
    sql:
      (parts, ...values) =>
      (row) =>
        values[0](row) ?? values[1](row),
  },
});
mock.module("@workspace/db", {
  namedExports: {
    db: {
      select: (projection) => new Query(projection),
      insert: () => ({
        values: (row) => ({
          onConflictDoUpdate: async () => {
            savedReadings.push(row.fingerprint);
          },
        }),
      }),
    },
    menaWhatsAppMessageMedia,
    menaWhatsAppImageFingerprints,
    menaWhatsAppMessages,
  },
});
mock.module("./metered-ai-provider.ts", {
  namedExports: {
    textAiProviderOptions: (input) => ({
      system: input.system,
      user: input.user,
    }),
    resolveVisionGroupingMaxQuotaShare: () => 0.2,
    callMeteredAiProvider: async (_workspaceId, _options, guard) => {
      meteredCalls += 1;
      if (meteredFailure) throw meteredFailure;
      const response = {
        provider: "test",
        model: "stub",
        content:
          visionContent ??
          JSON.stringify({ images: [{ isProduct: true, category: "مشط" }] }),
      };
      await guard(response);
      return response;
    },
  },
});
mock.module("./logger.ts", {
  namedExports: {
    logger: {
      info() {},
      debug() {},
      warn: (fields, event) => warnings.push({ fields, event }),
    },
  },
});
let mediaReadError = null;
mock.module("./product-vision-extraction.ts", {
  namedExports: {
    MAX_VISION_SOURCE_BYTES: 10 * 1024 * 1024,
    prepareVisionImage: async () => ({}),
    readStoredVisionMedia: async (row) => {
      readIds.push(row.messageId);
      mediaReads += 1;
      if (mediaReadError) throw mediaReadError;
      return Buffer.from("not-really-a-jpeg");
    },
    visionMediaStorageLocator: (row) =>
      row.storageKey ? { provider: "supabase", locator: row.storageKey } : null,
  },
});
const acceptedLinks = [];
const persistedCandidates = [];
mock.module("./whatsapp-content-associations.ts", {
  namedExports: {
    resetWhatsAppContentAssociation: async () => ({ reset: false }),
    decideWhatsAppContentAssociation: async (input) => {
      acceptedLinks.push(input);
    },
    getWhatsAppContentAssociationDecisions: async () => new Map(),
    WhatsAppContentAssociationError: class extends Error {},
  },
});
mock.module("./whatsapp-link-candidates.ts", {
  namedExports: {
    persistWhatsAppLinkCandidates: async (input) => {
      persistedCandidates.push(input);
    },
  },
});
mock.module("./whatsapp-media-storage.ts", {
  namedExports: { readMediaObject: async () => Buffer.alloc(0) },
});
mock.module("./whatsapp-sender-registry.ts", {
  namedExports: {
    getWhatsAppSenderAliasMap: async () => new Map(),
    senderPolicyBlocksAutoLink: (sender, policies) =>
      policies?.get(sender)?.trust === "muted" ||
      policies?.get(sender)?.role === "buyer",
    getWhatsAppSenderPolicies: async () => new Map(),
  },
});
// What an earlier process recorded, what the counters say, and what this pass
// writes. `preCallHeadroom` is what the read before the first call returns,
// when it must differ from what the once-per-process read saw.
let storedPause = null;
let storedHeadroom = null;
let preCallHeadroom = null;
let stateReadError = null;
let headroomReadError = null;
const persistedPauses = [];
const headroomReads = [];
mock.module("./whatsapp-vision-quota-pause.ts", {
  namedExports: {
    readVisionGroupingQuotaState: async () => {
      if (stateReadError) throw stateReadError;
      return {
        pausedUntil:
          storedPause && storedPause.getTime() > Date.now()
            ? storedPause
            : null,
        headroom: storedHeadroom,
      };
    },
    readVisionGroupingQuotaHeadroom: async () => {
      headroomReads.push(1);
      if (headroomReadError) throw headroomReadError;
      return preCallHeadroom ?? storedHeadroom;
    },
    writeVisionGroupingQuotaPause: async (workspaceId, until) => {
      persistedPauses.push({ workspaceId, until });
    },
  },
});

const { runWhatsAppVisionGroupingForGroup } =
  await import("./whatsapp-vision-grouping.ts");

const scope = {
  workspaceId: "workspace-1",
  instanceName: "instance-1",
  groupId: "group-1",
};
const messages = [
  {
    id: "text-1",
    senderId: "seller",
    textBody: "مشط كهربائي dSP بـ 6300 ريال",
    messageTimestamp: new Date(),
  },
  {
    id: "image-1",
    senderId: "seller",
    textBody: null,
    caption: null,
    messageTimestamp: new Date(),
  },
];
const mediaRow = {
  id: "media-1",
  ownerId: "owner-1",
  workspaceId: "workspace-1",
  messageId: "image-1",
  mediaType: "image",
  mimeType: "image/jpeg",
  sizeBytes: 2048,
  downloadStatus: "stored",
  storageProvider: "supabase",
  storageKey: "whatsapp-media/media-1.jpg",
  storagePath: null,
  mediaIndex: 0,
  sha256: "a".repeat(64),
};

function quotaRefusal() {
  const error = new Error("SUBSCRIPTION_LIMIT_REACHED:aiGenerations");
  error.name = "SubscriptionAiQuotaError";
  return Object.assign(error, { used: 24, limit: 24 });
}

test("a spent quota is reported without a stack trace and pauses the pass for hours", async () => {
  state.media = [mediaRow];
  meteredFailure = quotaRefusal();
  const before = Date.now();
  const budget = { remainingCalls: 4 };

  const result = await runWhatsAppVisionGroupingForGroup({
    ...scope,
    messages,
    mode: "live",
    senderAliases: new Map(),
    budget,
  });

  assert.equal(result.read, 0);
  assert.equal(meteredCalls, 1);
  // The meter refused before anything was called, so the call was not spent.
  assert.equal(budget.remainingCalls, 4);
  const paused = warnings.filter(
    (entry) =>
      entry.event === "WHATSAPP_VISION_GROUPING_FINGERPRINT_QUOTA_PAUSED",
  );
  assert.equal(paused.length, 1);
  // What the pause is holding back: every photo waiting, not the refused chunk.
  assert.equal(paused[0].fields.images, 1);
  assert.equal(paused[0].fields.aiGenerationsUsed, 24);
  // The ceiling that refused is a share of the plan, so it is named as one.
  assert.equal(paused[0].fields.visionShareLimit, 24);
  assert.equal(paused[0].fields.visionShare, 0.2);
  // The meter refused this one; the counters were not consulted first.
  assert.equal(paused[0].fields.quotaSource, "meter");
  // The whole point: a refusal is not a fault, so it carries no error to serialize.
  assert.equal("error" in paused[0].fields, false);
  assert.equal(
    warnings.some(
      (entry) =>
        entry.event === "WHATSAPP_VISION_GROUPING_FINGERPRINT_CALL_FAILED",
    ),
    false,
  );
  const resumeInMs = new Date(paused[0].fields.resumeAt).getTime() - before;
  assert.ok(resumeInMs >= 6 * 60 * 60_000 - 5_000, `resumeInMs=${resumeInMs}`);
  // The pause outlives this process: the next one reads it instead of being
  // refused once more.
  assert.equal(persistedPauses.length, 1);
  assert.equal(persistedPauses[0].workspaceId, "workspace-1");
  assert.equal(
    persistedPauses[0].until.toISOString(),
    paused[0].fields.resumeAt,
  );

  // The same pass, seconds later, must not ask the meter again: the quota has
  // not come back, and asking is what filled the log.
  await runWhatsAppVisionGroupingForGroup({
    ...scope,
    messages,
    mode: "live",
    senderAliases: new Map(),
  });
  assert.equal(meteredCalls, 1);
});

test("an ordinary failed call is still reported as a fault, with its error", async () => {
  const { resetWhatsAppVisionGroupingState } =
    await import("./whatsapp-vision-grouping.ts");
  resetWhatsAppVisionGroupingState();
  warnings.length = 0;
  meteredCalls = 0;
  meteredFailure = new Error("OPENAI_HTTP_429");
  const before = Date.now();

  await runWhatsAppVisionGroupingForGroup({
    ...scope,
    messages,
    mode: "live",
    senderAliases: new Map(),
  });

  const failed = warnings.filter(
    (entry) =>
      entry.event === "WHATSAPP_VISION_GROUPING_FINGERPRINT_CALL_FAILED",
  );
  assert.equal(failed.length, 1);
  assert.equal(failed[0].fields.error, meteredFailure);
  const resumeInMs = new Date(failed[0].fields.resumeAt).getTime() - before;
  assert.ok(resumeInMs >= 15 * 60_000 - 5_000, `resumeInMs=${resumeInMs}`);
  assert.equal(
    warnings.some(
      (entry) =>
        entry.event === "WHATSAPP_VISION_GROUPING_FINGERPRINT_QUOTA_PAUSED",
    ),
    false,
  );
});

test("a pause recorded by an earlier process is honoured before the meter is asked", async () => {
  const { resetWhatsAppVisionGroupingState } =
    await import("./whatsapp-vision-grouping.ts");
  resetWhatsAppVisionGroupingState();
  state.media = [mediaRow];
  warnings.length = 0;
  persistedPauses.length = 0;
  meteredCalls = 0;
  meteredFailure = quotaRefusal();
  // What the previous process wrote before it was replaced by a deploy.
  storedPause = new Date(Date.now() + 60 * 60_000);

  const result = await runWhatsAppVisionGroupingForGroup({
    ...scope,
    messages,
    mode: "live",
    senderAliases: new Map(),
  });

  assert.equal(result.read, 0);
  // The whole point of the stored pause: no refused call, so no quota line.
  assert.equal(meteredCalls, 0);
  assert.equal(warnings.length, 0);
  assert.equal(persistedPauses.length, 0);

  // An expired pause is not a pause: the meter is asked again.
  resetWhatsAppVisionGroupingState();
  storedPause = new Date(Date.now() - 1_000);
  await runWhatsAppVisionGroupingForGroup({
    ...scope,
    messages,
    mode: "live",
    senderAliases: new Map(),
  });
  assert.equal(meteredCalls, 1);
});

test("an unreadable photo is reported once, not once per pass", async () => {
  const { resetWhatsAppVisionGroupingState } =
    await import("./whatsapp-vision-grouping.ts");
  resetWhatsAppVisionGroupingState();
  state.media = [mediaRow];
  warnings.length = 0;
  meteredCalls = 0;
  storedPause = null;
  // The row still says "stored", so the pass keeps trying it.
  mediaReadError = new Error("ENOENT: no such file");

  for (let pass = 0; pass < 3; pass += 1) {
    await runWhatsAppVisionGroupingForGroup({
      ...scope,
      messages,
      mode: "live",
      senderAliases: new Map(),
    });
  }

  const readFailures = warnings.filter(
    (entry) => entry.event === "WHATSAPP_VISION_GROUPING_IMAGE_READ_FAILED",
  );
  assert.equal(readFailures.length, 1);
  assert.equal(readFailures[0].fields.mediaId, "media-1");
  // A photo that cannot be read is never sent to the meter.
  assert.equal(meteredCalls, 0);
  mediaReadError = null;
});

test("a share the counters say is spent is paused before the meter is asked", async () => {
  const { resetWhatsAppVisionGroupingState } =
    await import("./whatsapp-vision-grouping.ts");
  resetWhatsAppVisionGroupingState();
  state.media = [mediaRow];
  warnings.length = 0;
  meteredCalls = 0;
  mediaReads = 0;
  headroomReads.length = 0;
  persistedPauses.length = 0;
  storedPause = null;
  // The buyer-facing features spent the share after the last pause expired:
  // no vision call was refused, so nothing was recorded — only the counters
  // know. 210 of a growth plan is past vision's 100, with 290 still left for
  // everything buyer-facing.
  storedHeadroom = { used: 210, shareLimit: 100 };
  const budget = { remainingCalls: 4 };

  const result = await runWhatsAppVisionGroupingForGroup({
    ...scope,
    messages,
    mode: "live",
    senderAliases: new Map(),
    budget,
  });

  assert.equal(result.read, 0);
  assert.equal(meteredCalls, 0);
  assert.equal(budget.remainingCalls, 4);
  const paused = warnings.filter(
    (entry) =>
      entry.event === "WHATSAPP_VISION_GROUPING_FINGERPRINT_QUOTA_PAUSED",
  );
  assert.equal(paused.length, 1);
  assert.equal(paused[0].fields.quotaSource, "counters");
  assert.equal(paused[0].fields.aiGenerationsUsed, 210);
  assert.equal(paused[0].fields.visionShareLimit, 100);
  assert.equal(paused[0].fields.images, 1);
  assert.equal("error" in paused[0].fields, false);
  // Recorded for the next process exactly as a refusal would be.
  assert.equal(persistedPauses.length, 1);
  // Decided at the once-per-process read: the photo was not even read for the
  // model, and the read before the first call never ran.
  assert.equal(mediaReads, 0);
  assert.equal(headroomReads.length, 0);

  await runWhatsAppVisionGroupingForGroup({
    ...scope,
    messages,
    mode: "live",
    senderAliases: new Map(),
  });
  assert.equal(meteredCalls, 0);
  assert.equal(
    warnings.filter(
      (entry) =>
        entry.event === "WHATSAPP_VISION_GROUPING_FINGERPRINT_QUOTA_PAUSED",
    ).length,
    1,
  );
});

test("when a pause has expired and the counters still say spent, the meter is not asked", async () => {
  const { resetWhatsAppVisionGroupingState } =
    await import("./whatsapp-vision-grouping.ts");
  resetWhatsAppVisionGroupingState();
  state.media = [mediaRow];
  warnings.length = 0;
  meteredCalls = 0;
  meteredFailure = quotaRefusal();
  mediaReads = 0;
  headroomReads.length = 0;
  persistedPauses.length = 0;
  storedPause = null;
  // Room when this process first looked; spent by the time a photo was ready.
  storedHeadroom = { used: 5, shareLimit: 100 };
  preCallHeadroom = { used: 100, shareLimit: 100 };
  const budget = { remainingCalls: 4 };

  await runWhatsAppVisionGroupingForGroup({
    ...scope,
    messages,
    mode: "live",
    senderAliases: new Map(),
    budget,
  });

  assert.equal(headroomReads.length, 1);
  // A spent share stops even the storage read and image conversion.
  assert.equal(mediaReads, 0);
  assert.equal(meteredCalls, 0);
  assert.equal(budget.remainingCalls, 4);
  const paused = warnings.filter(
    (entry) =>
      entry.event === "WHATSAPP_VISION_GROUPING_FINGERPRINT_QUOTA_PAUSED",
  );
  assert.equal(paused.length, 1);
  assert.equal(paused[0].fields.quotaSource, "counters");
  assert.equal(paused[0].fields.aiGenerationsUsed, 100);
  assert.equal(paused[0].fields.visionShareLimit, 100);
  assert.equal(persistedPauses.length, 1);
  assert.equal(
    warnings.some(
      (entry) =>
        entry.event === "WHATSAPP_VISION_GROUPING_FINGERPRINT_CALL_FAILED",
    ),
    false,
  );
  preCallHeadroom = null;
});

test("counters that cannot be read leave the decision to the meter", async () => {
  const { resetWhatsAppVisionGroupingState } =
    await import("./whatsapp-vision-grouping.ts");
  resetWhatsAppVisionGroupingState();
  state.media = [mediaRow];
  warnings.length = 0;
  meteredCalls = 0;
  meteredFailure = quotaRefusal();
  storedHeadroom = { used: 210, shareLimit: 100 };
  // Both reads fail: a failed read must never be read as «spent».
  stateReadError = new Error("ECONNRESET");
  headroomReadError = new Error("ECONNRESET");

  await runWhatsAppVisionGroupingForGroup({
    ...scope,
    messages,
    mode: "live",
    senderAliases: new Map(),
  });

  // The meter is the authority when the counters cannot say.
  assert.equal(meteredCalls, 1);
  const paused = warnings.filter(
    (entry) =>
      entry.event === "WHATSAPP_VISION_GROUPING_FINGERPRINT_QUOTA_PAUSED",
  );
  assert.equal(paused.length, 1);
  assert.equal(paused[0].fields.quotaSource, "meter");
  // The failure to read is a debug line, not a warning about the group.
  assert.equal(
    warnings.some(
      (entry) => entry.event === "WHATSAPP_VISION_GROUPING_GROUP_FAILED",
    ),
    false,
  );
  stateReadError = null;
  headroomReadError = null;
  storedHeadroom = null;
});

test("historical context never spends a new model call or downloads an old photo", async () => {
  const { resetWhatsAppVisionGroupingState } =
    await import("./whatsapp-vision-grouping.ts");
  resetWhatsAppVisionGroupingState();
  state.media = [mediaRow];
  state.fingerprints = [];
  mediaReads = meteredCalls = 0;
  storedPause = storedHeadroom = preCallHeadroom = null;
  await runWhatsAppVisionGroupingForGroup({
    ...scope,
    messages,
    mode: "live",
    senderAliases: new Map(),
    cacheOnlyIds: new Set([mediaRow.messageId]),
  });
  assert.equal(meteredCalls, 0);
  assert.equal(mediaReads, 0);
});

test("identical stored images in one pass use one read and one model slot", async () => {
  const { resetWhatsAppVisionGroupingState } =
    await import("./whatsapp-vision-grouping.ts");
  resetWhatsAppVisionGroupingState();
  savedReadings.length = 0;
  state.media = [mediaRow, { ...mediaRow, id: "copy", mediaIndex: 1 }];
  state.fingerprints = [];
  mediaReads = meteredCalls = 0;
  meteredFailure = storedPause = storedHeadroom = preCallHeadroom = null;
  const result = await runWhatsAppVisionGroupingForGroup({
    ...scope,
    messages,
    mode: "live",
    senderAliases: new Map(),
  });
  assert.equal(mediaReads, 1);
  assert.equal(meteredCalls, 1);
  assert.equal(result.read, 1);
  assert.equal(result.reused, 1);
  assert.deepEqual(
    savedReadings.map((r) => r.origin),
    ["provider", "cache"],
  );
  assert.ok(savedReadings[0].batchId);
  assert.equal(savedReadings[0].batchSize, 1);
  assert.equal(savedReadings[1].batchSize, undefined);
  assert.equal(savedReadings[1].batchId, undefined);
});

test("a refunded vision unit unblocks the running worker on the next quota recheck", async (t) => {
  const { resetWhatsAppVisionGroupingState } =
    await import("./whatsapp-vision-grouping.ts");
  resetWhatsAppVisionGroupingState();
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  state.media = [mediaRow];
  state.fingerprints = [];
  mediaReads = meteredCalls = 0;
  meteredFailure = storedPause = preCallHeadroom = null;
  storedHeadroom = { used: 100, shareLimit: 100 };
  const run = () =>
    runWhatsAppVisionGroupingForGroup({
      ...scope,
      messages,
      mode: "live",
      senderAliases: new Map(),
    });
  await run();
  assert.equal(meteredCalls, 0);
  storedHeadroom = { used: 99, shareLimit: 100 };
  clock += 5 * 60_000;
  await run();
  assert.equal(meteredCalls, 1);
});

test("shadow has no media reads, quota reservations or provider calls for uncached images", async () => {
  const { resetWhatsAppVisionGroupingState } =
    await import("./whatsapp-vision-grouping.ts");
  resetWhatsAppVisionGroupingState();
  state.media = [mediaRow];
  state.fingerprints = [];
  const before = [mediaReads, meteredCalls];
  const result = await runWhatsAppVisionGroupingForGroup({
    ...scope,
    messages,
    mode: "shadow",
    senderAliases: new Map(),
  });
  assert.deepEqual([mediaReads, meteredCalls], before);
  assert.deepEqual(result.linked, []);
});

test("concurrent passes cannot both buy a fingerprint for one hash", async () => {
  const { resetWhatsAppVisionGroupingState } =
    await import("./whatsapp-vision-grouping.ts");
  resetWhatsAppVisionGroupingState();
  state.media = [mediaRow];
  state.fingerprints = [];
  meteredCalls = 0;
  meteredFailure = storedPause = storedHeadroom = preCallHeadroom = null;
  const pass = () =>
    runWhatsAppVisionGroupingForGroup({
      ...scope,
      messages,
      mode: "live",
      senderAliases: new Map(),
    });
  await Promise.all([pass(), pass(), pass()]);
  assert.equal(meteredCalls, 1);
});

test("buyer and muted images do not consume storage reads or paid grouping calls", async () => {
  for (const policy of [{ role: "buyer" }, { trust: "muted" }]) {
    state.media = [
      {
        ...mediaRow,
        workspaceId: "blocked-user",
        sha256: "5".repeat(64),
        id: "blocked-media",
      },
    ];
    const before = [mediaReads, meteredCalls];
    const budget = { remainingCalls: 4 };
    const result = await runWhatsAppVisionGroupingForGroup({
      ...scope,
      workspaceId: "blocked-user",
      messages,
      mode: "live",
      senderAliases: new Map(),
      senderPolicies: new Map([["seller", policy]]),
      budget,
    });
    assert.equal(result.images, 1);
    assert.deepEqual(
      [mediaReads, meteredCalls, budget.remainingCalls],
      [...before, 4],
    );
  }
});

test("one large album cannot crowd a second active supplier out of a paid batch", async () => {
  const { resetWhatsAppVisionGroupingState } =
    await import("./whatsapp-vision-grouping.ts");
  resetWhatsAppVisionGroupingState();
  readIds.length = 0;
  mediaReadError =
    meteredFailure =
    storedPause =
    storedHeadroom =
    preCallHeadroom =
      null;
  state.fingerprints = [];
  const photos = Array.from({ length: 7 }, (_, i) => ({
    ...messages[1],
    id: `m${i}`,
    messageTimestamp: new Date(Date.now() - 10000 + i),
    senderId: i < 6 ? "supplier-a" : "supplier-b",
  }));
  state.media = photos.map((m, i) => ({
    ...mediaRow,
    id: `row-${i}`,
    messageId: m.id,
    sha256: String(i).repeat(64),
  }));
  await runWhatsAppVisionGroupingForGroup({
    ...scope,
    messages: photos,
    mode: "live",
    senderAliases: new Map(),
    budget: { remainingCalls: 1 },
  });
  assert.deepEqual(readIds, ["m0", "m6", "m1", "m2"]);
});

test("informational review notes reach persisted candidates without entering reviewOnlyIds or demoting auto matches", async () => {
  const { resetWhatsAppVisionGroupingState } =
    await import("./whatsapp-vision-grouping.ts");
  const { WHATSAPP_IMAGE_FINGERPRINT_PROMPT_VERSION } =
    await import("./whatsapp-image-fingerprint.ts");
  const baseMs = Date.now() - 60_000;
  const iso = (offsetMs) => new Date(baseMs + offsetMs).toISOString();
  const makeMsg = (id, overrides = {}) => ({
    id,
    remoteMessageId: `r-${id}`,
    senderId: "seller",
    textBody: null,
    caption: null,
    mediaAvailable: false,
    mediaGroupId: null,
    mediaGroupSource: null,
    messageTimestamp: iso(0),
    createdAt: iso(0),
    replyToRemoteId: null,
    mediaCount: 0,
    storedMediaCount: 0,
    pendingMediaCount: 0,
    failedMediaCount: 0,
    expiredMediaCount: 0,
    workspaceId: scope.workspaceId,
    instanceName: scope.instanceName,
    groupId: scope.groupId,
    groupJid: "group@g.us",
    ...overrides,
  });
  const runCase = async (caseMessages, fingerprint, extra = {}) => {
    resetWhatsAppVisionGroupingState();
    acceptedLinks.length = 0;
    persistedCandidates.length = 0;
    mediaReadError =
      meteredFailure =
      storedPause =
      storedHeadroom =
      preCallHeadroom =
        null;
    const sha = (extra.shaChar ?? "b").repeat(64);
    state.media = [
      { ...mediaRow, id: "m-case", messageId: "img-1", sha256: sha },
    ];
    state.fingerprints = [
      {
        mediaId: "m-case",
        hash: sha,
        imageSha256: sha,
        workspaceId: scope.workspaceId,
        promptVersion: WHATSAPP_IMAGE_FINGERPRINT_PROMPT_VERSION,
        provider: "test",
        model: "stub",
        fingerprint: {
          isProduct: true,
          isLogoOnly: false,
          colors: [],
          ...fingerprint,
        },
      },
    ];
    const result = await runWhatsAppVisionGroupingForGroup({
      ...scope,
      messages: caseMessages,
      mode: "live",
      senderAliases: new Map(),
      budget: { remainingCalls: 0 },
    });
    const notes = persistedCandidates.flatMap((call) =>
      [...call.suggestionsByMessage.values()]
        .flat()
        .map((item) => item.evidence.note),
    );
    return { result, notes, accepted: acceptedLinks.length };
  };
  const photo = makeMsg("img-1", {
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
    messageTimestamp: iso(30_000),
    createdAt: iso(30_000),
  });

  const ambiguous = await runCase(
    [
      makeMsg("t1", { textBody: "خلاط DSP موديل KM-100 بسعر 12000 ريال" }),
      makeMsg("t2", { textBody: "خلاط DSP موديل KM-100 بسعر 13000 ريال" }),
      photo,
    ],
    {
      category: "خلاط",
      brand: "DSP",
      model: "KM-100",
      visibleText: "DSP KM-100",
    },
  );
  assert.deepEqual(ambiguous.notes, ["ambiguous_match"]);
  assert.equal(ambiguous.result.reviewOnlyIds?.has("img-1"), false);
  assert.equal(ambiguous.accepted, 0);

  const weak = await runCase(
    [makeMsg("t1", { textBody: "سخان مياه فوري بسعر 8000 ريال" }), photo],
    { category: "سخان", brand: null, model: null, visibleText: "سخان" },
  );
  assert.deepEqual(weak.notes, ["weak_match"]);
  assert.equal(weak.result.reviewOnlyIds?.has("img-1"), false);

  const reviewBrand = await runCase(
    [
      makeMsg("t1", { textBody: "خلاط مطحنة بهارات Orion بسعر 9000 ريال" }),
      photo,
    ],
    {
      category: "خلاط",
      brand: "AlexFirst",
      model: null,
      visibleText: "خلاط مطحنة AlexFirst",
    },
  );
  assert.deepEqual(reviewBrand.notes, ["brand_not_in_text"]);
  assert.equal(reviewBrand.result.reviewOnlyIds?.has("img-1"), false);
  assert.equal(reviewBrand.accepted, 0);

  const autoBrand = await runCase(
    [
      makeMsg("t1", { textBody: "خلاط مطحنة بهارات ستانلس بسعر 9000 ريال" }),
      photo,
    ],
    {
      category: "خلاط",
      brand: "AlexFirst",
      model: null,
      visibleText: "خلاط مطحنة بهارات ستانلس AlexFirst",
    },
  );
  assert.equal(autoBrand.result.auto, 1);
  assert.equal(autoBrand.accepted, 1);
  assert.deepEqual(autoBrand.notes, []);

  // A blocking album note still overrides an informational note and vetoes auto-linking.
  const incompleteAlbumPhoto = {
    ...photo,
    mediaGroupId: "alb-1",
    mediaGroupSource: "protocol_association",
    mediaGroupExpectedCount: 2,
  };
  const incomplete = await runCase(
    [
      makeMsg("t1", { textBody: "سخان مياه فوري بسعر 8000 ريال" }),
      incompleteAlbumPhoto,
    ],
    { category: "سخان", brand: null, model: null, visibleText: "سخان" },
  );
  assert.deepEqual(incomplete.notes, ["incomplete_album"]);
  assert.equal(incomplete.result.reviewOnlyIds?.has("img-1"), true);
});

test("empty vision answers are rejected by the meter and never cached", async (t) => {
  const { resetWhatsAppVisionGroupingState } =
    await import("./whatsapp-vision-grouping.ts");
  resetWhatsAppVisionGroupingState();
  t.after(() => {
    visionContent = null;
    resetWhatsAppVisionGroupingState();
  });
  state.media = [mediaRow];
  state.fingerprints = [];
  savedReadings.length = warnings.length = meteredCalls = 0;
  mediaReadError =
    meteredFailure =
    storedPause =
    storedHeadroom =
    preCallHeadroom =
      null;
  visionContent = '{"images":[{"index":0}]}';
  const result = await runWhatsAppVisionGroupingForGroup({
    ...scope,
    messages,
    mode: "live",
    senderAliases: new Map(),
  });
  assert.equal(meteredCalls, 1);
  assert.equal(result.read, 0);
  assert.equal(savedReadings.length, 0);
  assert.ok(
    warnings.some(
      (row) =>
        row.fields.error?.message ===
        "WHATSAPP_VISION_EMPTY_FINGERPRINT_RESPONSE",
    ),
  );
});
