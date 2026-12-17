import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

async function loadPersistFixture({
  existingRows = [],
  ownerId = "owner-1",
} = {}) {
  const ops = { inserts: [], updates: [] };
  globalThis.__linkCandTest = { existingRows, ownerId, ops };

  const stubs = {
    "@workspace/db": `
      const table = (name) => new Proxy({ __table: name }, { get: (t, k) => t[k] ?? name + "." + String(k) });
      const menaWhatsAppMessages = table("menaWhatsAppMessages");
      const menaWhatsAppLinkCandidates = table("menaWhatsAppLinkCandidates");
      const menaWhatsAppContentAssociations = table("menaWhatsAppContentAssociations");
      const menaWhatsAppSenders = table("menaWhatsAppSenders");
      const db = {
        execute: async () => ({ rows: [{ present: true }] }),
        select: () => {
          let tbl = "";
          const chain = {
            from: (t) => { tbl = t.__table; return chain; },
            where: () => chain,
            then: (resolve) => {
              if (tbl === "menaWhatsAppMessages") return resolve([{ id: "t1", ownerId: globalThis.__linkCandTest.ownerId }]);
              if (tbl === "menaWhatsAppLinkCandidates") return resolve(globalThis.__linkCandTest.existingRows);
              return resolve([]);
            },
          };
          return chain;
        },
        insert: (t) => ({
          values: (batch) => {
            globalThis.__linkCandTest.ops.inserts.push({ table: t.__table, batch });
            return { onConflictDoUpdate: async () => undefined };
          },
        }),
        update: (t) => ({
          set: (values) => {
            globalThis.__linkCandTest.ops.updates.push({ table: t.__table, values });
            return { where: async () => undefined };
          },
        }),
      };
      export { db, menaWhatsAppMessages, menaWhatsAppLinkCandidates, menaWhatsAppContentAssociations, menaWhatsAppSenders };
    `,
    "@workspace/db/schema": `
      const table = (name) => new Proxy({ __table: name }, { get: (t, k) => t[k] ?? name + "." + String(k) });
      export const menaWhatsAppLinkCandidates = table("menaWhatsAppLinkCandidates");
      export const menaWhatsAppContentAssociations = table("menaWhatsAppContentAssociations");
      export const menaWhatsAppMessages = table("menaWhatsAppMessages");
      export const menaWhatsAppSenders = table("menaWhatsAppSenders");
    `,
    "./whatsapp-sender-registry.ts": `
      export const getWhatsAppSenderPolicies = async () => new Map();
      export const senderPolicyBlocksAutoLink = () => false;
    `,
    "whatsapp-sender-registry.ts": `
      export const getWhatsAppSenderPolicies = async () => new Map();
      export const senderPolicyBlocksAutoLink = () => false;
    `,
  };

  const result = await build({
    entryPoints: [
      new URL("./whatsapp-link-candidates.ts", import.meta.url).pathname,
    ],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "link-cand-stub",
        setup(builder) {
          builder.onResolve({ filter: /.*/ }, (args) => {
            const tail = args.path.split("/").at(-1);
            const hit = stubs[args.path]
              ? args.path
              : stubs[tail]
                ? tail
                : null;
            return hit ? { path: hit, namespace: "lc-stub" } : undefined;
          });
          builder.onLoad({ filter: /.*/, namespace: "lc-stub" }, (args) => ({
            contents: stubs[args.path],
            loader: "js",
          }));
        },
      },
    ],
  });
  const mod = await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}#${Math.random()}`
  );
  return { mod, ops };
}

function makeMsg(id, overrides = {}) {
  return {
    id,
    remoteMessageId: `r-${id}`,
    senderId: "967777000001@s.whatsapp.net",
    textBody: null,
    caption: null,
    mediaAvailable: false,
    mediaGroupId: null,
    mediaGroupSource: null,
    messageTimestamp: "2026-12-09T10:00:00.000Z",
    createdAt: "2026-12-09T10:00:00.000Z",
    replyToRemoteId: null,
    mediaCount: 0,
    ...overrides,
  };
}

test("persistWhatsAppLinkCandidates skips unchanged/decided rows and batches new/changed inserts", async () => {
  const t1 = makeMsg("t1", { textBody: "ساعة ذكية 25000 ريال" });
  const pUnchanged = makeMsg("p-same", {
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
  });
  const pDecided = makeMsg("p-dec", {
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
  });
  const pChanged = makeMsg("p-chg", {
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
  });
  const pNew = makeMsg("p-new", {
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
  });
  const messagesById = new Map([
    ["t1", t1],
    ["p-same", pUnchanged],
    ["p-dec", pDecided],
    ["p-chg", pChanged],
    ["p-new", pNew],
  ]);

  const makeSuggestion = (photoId, confidence = 0.7) => ({
    sourceMessageId: "t1",
    candidateMessageId: photoId,
    candidateGroupKey: `message:${photoId}`,
    candidateMediaGroupId: null,
    sourceText: "ساعة ذكية 25000 ريال",
    candidateText: null,
    candidateMediaCount: 1,
    reason: "WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR",
    evidence: { rule: "proximity", confidence, autoAcceptable: false },
  });

  const fixture = await loadPersistFixture();
  const baseRow = (photoId, confidence = 0.7) =>
    fixture.mod.toLinkCandidateRecord({
      suggestion: makeSuggestion(photoId, confidence),
      sourceMessage: t1,
      candidateMessage: messagesById.get(photoId),
      allMessages: [...messagesById.values()],
    });

  const unchangedRow = baseRow("p-same", 0.7);
  // Reverse top-level key order to prove canonical JSON comparison ignores ordering.
  const reorderedEvidence = Object.fromEntries(
    Object.entries(unchangedRow.evidence).reverse(),
  );

  const { mod, ops } = await loadPersistFixture({
    existingRows: [
      {
        id: "cand-same",
        sourceMessageId: "t1",
        candidateMessageId: unchangedRow.candidateMessageId,
        candidateGroupKey: unchangedRow.candidateGroupKey,
        reason: unchangedRow.reason,
        status: "pending",
        evidence: reorderedEvidence,
      },
      {
        id: "cand-dec",
        sourceMessageId: "t1",
        candidateMessageId: "p-dec",
        candidateGroupKey: "message:p-dec",
        reason: "WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR",
        status: "accepted",
        evidence: { changed: true },
      },
      {
        id: "cand-chg",
        sourceMessageId: "t1",
        candidateMessageId: "p-chg",
        candidateGroupKey: "message:p-chg",
        reason: "WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR",
        status: "pending",
        evidence: { rule: "proximity", confidence: 0.4 },
      },
    ],
  });

  const result = await mod.persistWhatsAppLinkCandidates({
    workspaceId: "ws-1",
    instanceName: "inst-1",
    groupId: "g-1",
    suggestionsByMessage: new Map([
      [
        "t1",
        [
          makeSuggestion("p-same", 0.7),
          makeSuggestion("p-dec", 0.8),
          makeSuggestion("p-chg", 0.75),
          makeSuggestion("p-new", 0.65),
        ],
      ],
    ]),
    messagesById,
    decisions: new Map(),
  });

  assert.equal(result.upserted, 2);
  assert.equal(
    ops.inserts.length,
    1,
    "changed and new rows must be written in one batched insert",
  );
  assert.deepEqual(
    ops.inserts[0].batch.map((row) => row.candidateMessageId).sort(),
    ["p-chg", "p-new"],
  );
});

test("persistWhatsAppLinkCandidates never downgrades a pending vision match to proximity, but upgrades proximity to vision", async () => {
  const t1 = makeMsg("t1", { textBody: "خلاط كهربائي 12000 ريال" });
  const pVision = makeMsg("p-vis", {
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
  });
  const pProx = makeMsg("p-prox", {
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
  });
  const messagesById = new Map([
    ["t1", t1],
    ["p-vis", pVision],
    ["p-prox", pProx],
  ]);
  const { mod, ops } = await loadPersistFixture({
    existingRows: [
      {
        id: "cand-vis",
        sourceMessageId: "t1",
        candidateMessageId: "p-vis",
        candidateGroupKey: "message:p-vis",
        reason: "WHATSAPP_VISION_MATCH_REQUIRES_REVIEW",
        status: "pending",
        evidence: { rule: "vision", visionScore: 3.5, matchedWords: ["خلاط"] },
      },
      {
        id: "cand-prox",
        sourceMessageId: "t1",
        candidateMessageId: "p-prox",
        candidateGroupKey: "message:p-prox",
        reason: "WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR",
        status: "pending",
        evidence: { rule: "proximity", confidence: 0.4 },
      },
    ],
  });

  const result = await mod.persistWhatsAppLinkCandidates({
    workspaceId: "ws-1",
    instanceName: "inst-1",
    groupId: "g-1",
    suggestionsByMessage: new Map([
      [
        "t1",
        [
          {
            sourceMessageId: "t1",
            candidateMessageId: "p-vis",
            candidateGroupKey: "message:p-vis",
            candidateMediaGroupId: null,
            sourceText: t1.textBody,
            candidateText: null,
            candidateMediaCount: 1,
            reason: "WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR",
            evidence: {
              rule: "proximity",
              confidence: 0.4,
              autoAcceptable: false,
            },
          },
          {
            sourceMessageId: "t1",
            candidateMessageId: "p-prox",
            candidateGroupKey: "message:p-prox",
            candidateMediaGroupId: null,
            sourceText: t1.textBody,
            candidateText: null,
            candidateMediaCount: 1,
            reason: "WHATSAPP_VISION_MATCH_REQUIRES_REVIEW",
            evidence: {
              rule: "vision",
              confidence: 0.75,
              autoAcceptable: false,
              visionScore: 3.5,
            },
          },
        ],
      ],
    ]),
    messagesById,
    decisions: new Map(),
  });

  assert.equal(result.upserted, 1);
  assert.equal(ops.inserts.length, 1);
  assert.deepEqual(
    ops.inserts[0].batch.map((row) => ({
      id: row.candidateMessageId,
      reason: row.reason,
    })),
    [{ id: "p-prox", reason: "WHATSAPP_VISION_MATCH_REQUIRES_REVIEW" }],
  );
});
