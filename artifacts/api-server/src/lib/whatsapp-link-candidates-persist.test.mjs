import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

async function loadPersistFixture({
  existingRows = [],
  ownerId = "owner-1",
} = {}) {
  const ops = { inserts: [], updates: [], conflicts: [] };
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
            return {
              onConflictDoUpdate: async (config) => {
                globalThis.__linkCandTest.ops.conflicts.push(config);
              },
            };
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

test("persistWhatsAppLinkCandidates lets visionMatch refresh only incomplete_album unambiguousProductAlbum without hiding other block reasons or ping-ponging", async () => {
  const t1 = makeMsg("t1", { textBody: "فرامة لحم SOKANY SK-7020 بسعر 4000" });
  const ids = [
    "p-blocked-incomplete",
    "p-blocked-incomplete-padded",
    "p-blocked-incomplete-auto-true",
    "p-blocked-price-conflict",
    "p-blocked-reply-issue",
    "p-blocked-vision-conflict",
    "p-blocked-auto-no-note",
    "p-unblocked",
    "p-unblocked-blank-note",
    "p-blocked-vs-prox",
    "p-vis-vs-prox",
    "p-vis-vs-incomplete-unamb",
    "p-vis-vs-price-conflict-unamb",
    "p-vis-vs-unblocked-unamb",
    "p-reply-vs-vis",
    "p-decided-blocked",
    "p-accepted-blocked",
  ];
  const messagesById = new Map([["t1", t1]]);
  for (const id of ids) {
    messagesById.set(
      id,
      makeMsg(id, { mediaAvailable: true, mediaCount: 1, storedMediaCount: 1 }),
    );
  }

  const UNAMBIGUOUS = "WHATSAPP_UNAMBIGUOUS_PRODUCT_ALBUM";
  const VISION = "WHATSAPP_VISION_MATCH_REQUIRES_REVIEW";
  const PROX = "WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR";
  const REPLY = "WHATSAPP_REPLY_REFERENCE";

  const existingRow = (
    id,
    reason,
    autoAcceptable,
    evidence,
    status = "pending",
  ) => ({
    id: `cand-${id}`,
    sourceMessageId: "t1",
    candidateMessageId: id,
    candidateGroupKey: `message:${id}`,
    reason,
    autoAcceptable,
    status,
    evidence,
  });

  const { mod, ops } = await loadPersistFixture({
    existingRows: [
      existingRow("p-blocked-incomplete", UNAMBIGUOUS, false, {
        rule: "vision",
        autoAcceptable: false,
        note: "incomplete_album",
        expectedImages: 20,
        analyzedImages: 0,
      }),
      existingRow("p-blocked-incomplete-padded", UNAMBIGUOUS, false, {
        rule: "vision",
        autoAcceptable: false,
        note: " \tincomplete_album\r\n",
      }),
      existingRow("p-blocked-incomplete-auto-true", UNAMBIGUOUS, true, {
        rule: "vision",
        autoAcceptable: true,
        note: "incomplete_album",
      }),
      existingRow("p-blocked-price-conflict", UNAMBIGUOUS, false, {
        rule: "continuation",
        autoAcceptable: false,
        note: "price_conflict",
      }),
      existingRow("p-blocked-reply-issue", UNAMBIGUOUS, false, {
        rule: "reply",
        autoAcceptable: false,
        note: "reply_target_mismatch",
      }),
      existingRow("p-blocked-vision-conflict", UNAMBIGUOUS, false, {
        rule: "vision",
        autoAcceptable: false,
        note: "vision_conflict",
      }),
      existingRow("p-blocked-auto-no-note", UNAMBIGUOUS, false, {
        rule: "unambiguous_album",
        autoAcceptable: false,
      }),
      existingRow("p-unblocked", UNAMBIGUOUS, true, {
        rule: "unambiguous_album",
        autoAcceptable: true,
      }),
      existingRow("p-unblocked-blank-note", UNAMBIGUOUS, true, {
        rule: "unambiguous_album",
        autoAcceptable: true,
        note: " \t\r\n",
      }),
      existingRow("p-blocked-vs-prox", UNAMBIGUOUS, false, {
        rule: "vision",
        autoAcceptable: false,
        note: "incomplete_album",
      }),
      existingRow("p-vis-vs-prox", VISION, false, {
        rule: "vision",
        autoAcceptable: false,
        note: "mixed_album",
        visionScore: 4,
      }),
      existingRow("p-vis-vs-incomplete-unamb", VISION, false, {
        rule: "vision",
        autoAcceptable: false,
        note: "incomplete_album",
        visionScore: 4,
        analyzedImages: 20,
        expectedImages: 21,
      }),
      existingRow("p-vis-vs-price-conflict-unamb", VISION, false, {
        rule: "vision",
        autoAcceptable: false,
        note: "mixed_album",
        visionScore: 4,
      }),
      existingRow("p-vis-vs-unblocked-unamb", VISION, false, {
        rule: "vision",
        autoAcceptable: false,
        visionScore: 4,
      }),
      existingRow("p-reply-vs-vis", REPLY, false, {
        rule: "reply",
        autoAcceptable: false,
        note: "time_gap",
      }),
      existingRow(
        "p-decided-blocked",
        UNAMBIGUOUS,
        false,
        { rule: "vision", autoAcceptable: false, note: "incomplete_album" },
        "dismissed",
      ),
      existingRow(
        "p-accepted-blocked",
        UNAMBIGUOUS,
        false,
        { rule: "vision", autoAcceptable: false, note: "incomplete_album" },
        "accepted",
      ),
    ],
  });

  const suggestion = (id, reason, evidence) => ({
    sourceMessageId: "t1",
    candidateMessageId: id,
    candidateGroupKey: `message:${id}`,
    candidateMediaGroupId: null,
    sourceText: t1.textBody,
    candidateText: null,
    candidateMediaCount: 1,
    reason,
    evidence,
  });

  const visionMixed = {
    rule: "vision",
    confidence: 0.35,
    autoAcceptable: false,
    note: "mixed_album",
    expectedImages: 20,
    analyzedImages: 20,
  };
  const proxEvidence = {
    rule: "proximity",
    confidence: 0.4,
    autoAcceptable: false,
  };

  const result = await mod.persistWhatsAppLinkCandidates({
    workspaceId: "ws-1",
    instanceName: "inst-1",
    groupId: "g-1",
    suggestionsByMessage: new Map([
      [
        "t1",
        [
          suggestion("p-blocked-incomplete", VISION, visionMixed),
          suggestion("p-blocked-incomplete-padded", VISION, visionMixed),
          suggestion("p-blocked-incomplete-auto-true", VISION, visionMixed),
          suggestion("p-blocked-price-conflict", VISION, visionMixed),
          suggestion("p-blocked-reply-issue", VISION, visionMixed),
          suggestion("p-blocked-vision-conflict", VISION, visionMixed),
          suggestion("p-blocked-auto-no-note", VISION, visionMixed),
          suggestion("p-unblocked", VISION, visionMixed),
          suggestion("p-unblocked-blank-note", VISION, visionMixed),
          suggestion("p-blocked-vs-prox", PROX, {
            ...proxEvidence,
            note: "price_conflict",
          }),
          suggestion("p-vis-vs-prox", PROX, proxEvidence),
          suggestion("p-vis-vs-incomplete-unamb", UNAMBIGUOUS, {
            rule: "vision",
            confidence: 0.35,
            autoAcceptable: false,
            note: "incomplete_album",
          }),
          suggestion("p-vis-vs-price-conflict-unamb", UNAMBIGUOUS, {
            rule: "continuation",
            confidence: 0.35,
            autoAcceptable: false,
            note: "price_conflict",
          }),
          suggestion("p-vis-vs-unblocked-unamb", UNAMBIGUOUS, {
            rule: "unambiguous_album",
            confidence: 0.9,
            autoAcceptable: true,
          }),
          suggestion("p-reply-vs-vis", VISION, visionMixed),
          suggestion("p-decided-blocked", VISION, visionMixed),
          suggestion("p-accepted-blocked", VISION, visionMixed),
        ],
      ],
    ]),
    messagesById,
    decisions: new Map(),
  });

  assert.equal(result.upserted, 5);
  assert.equal(ops.inserts.length, 1);
  assert.deepEqual(
    ops.inserts[0].batch
      .map((row) => ({
        id: row.candidateMessageId,
        reason: row.reason,
        note: row.evidence.note ?? null,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: "p-blocked-incomplete", reason: VISION, note: "mixed_album" },
      {
        id: "p-blocked-incomplete-auto-true",
        reason: VISION,
        note: "mixed_album",
      },
      {
        id: "p-blocked-incomplete-padded",
        reason: VISION,
        note: "mixed_album",
      },
      {
        id: "p-vis-vs-price-conflict-unamb",
        reason: UNAMBIGUOUS,
        note: "price_conflict",
      },
      { id: "p-vis-vs-unblocked-unamb", reason: UNAMBIGUOUS, note: null },
    ],
  );

  // Confirm the upsert `setWhere` carries the matching SQL exception and guards.
  assert.equal(ops.conflicts.length, 1);
  const fragments = [];
  const params = [];
  const walk = (node) => {
    if (!node || typeof node !== "object") {
      params.push(node);
      return;
    }
    if (Array.isArray(node.queryChunks)) {
      for (const chunk of node.queryChunks) walk(chunk);
    } else if (Array.isArray(node.value)) {
      fragments.push(node.value.join(""));
    } else {
      params.push(node);
    }
  };
  walk(ops.conflicts[0].setWhere);
  const sqlText = fragments.join("?");
  assert.doesNotMatch(sqlText, /is false/i);
  assert.match(sqlText, /jsonb_typeof/i);
  assert.match(sqlText, /btrim\(/i);
  assert.ok(params.includes(VISION));
  assert.ok(params.includes(UNAMBIGUOUS));
  assert.ok(params.includes("incomplete_album"));
  assert.ok(params.includes(" \t\r\n"));
});

test("canReplacePendingLinkCandidate preserves global ordering and restricts the visionMatch override to incomplete_album without cycles", async () => {
  const { mod } = await loadPersistFixture();
  const { canReplacePendingLinkCandidate } = mod;
  const UNAMBIGUOUS = "WHATSAPP_UNAMBIGUOUS_PRODUCT_ALBUM";
  const VISION = "WHATSAPP_VISION_MATCH_REQUIRES_REVIEW";
  const REPLY = "WHATSAPP_REPLY_REFERENCE";
  const NAME = "WHATSAPP_PRODUCT_NAME_REFERENCE";
  const CONT = "WHATSAPP_PRODUCT_CONTINUATION";
  const PROX = "WHATSAPP_MEDIA_FOLLOWS_PRODUCT_ANCHOR";
  const AMBIG = "WHATSAPP_MEDIA_SEQUENCE_REQUIRES_REVIEW";

  const states = [
    { reason: REPLY, autoAcceptable: true, evidence: {} }, // 0
    { reason: UNAMBIGUOUS, autoAcceptable: true, evidence: {} }, // 1
    { reason: UNAMBIGUOUS, autoAcceptable: true, evidence: { note: null } }, // 2
    { reason: UNAMBIGUOUS, autoAcceptable: true, evidence: { note: "" } }, // 3
    {
      reason: UNAMBIGUOUS,
      autoAcceptable: true,
      evidence: { note: " \t\r\n" },
    }, // 4
    { reason: UNAMBIGUOUS, autoAcceptable: true, evidence: { note: 123 } }, // 5
    { reason: UNAMBIGUOUS, autoAcceptable: true, evidence: [] }, // 6
    { reason: UNAMBIGUOUS, autoAcceptable: false, evidence: {} }, // 7
    {
      reason: UNAMBIGUOUS,
      autoAcceptable: false,
      evidence: { note: "price_conflict" },
    }, // 8
    {
      reason: UNAMBIGUOUS,
      autoAcceptable: false,
      evidence: { note: "reply_target_mismatch" },
    }, // 9
    {
      reason: UNAMBIGUOUS,
      autoAcceptable: false,
      evidence: { note: "vision_conflict" },
    }, // 10
    {
      reason: UNAMBIGUOUS,
      autoAcceptable: false,
      evidence: { note: "INCOMPLETE_ALBUM" },
    }, // 11 (case-sensitive)
    {
      reason: VISION,
      autoAcceptable: false,
      evidence: { note: "mixed_album" },
    }, // 12
    {
      reason: UNAMBIGUOUS,
      autoAcceptable: false,
      evidence: { note: "incomplete_album" },
    }, // 13
    {
      reason: UNAMBIGUOUS,
      autoAcceptable: true,
      evidence: { note: " \tincomplete_album\r\n" },
    }, // 14
    { reason: NAME, autoAcceptable: false, evidence: {} }, // 15
    { reason: CONT, autoAcceptable: false, evidence: {} }, // 16
    { reason: PROX, autoAcceptable: false, evidence: {} }, // 17
    { reason: AMBIG, autoAcceptable: false, evidence: {} }, // 18
  ];

  // Unblocked and non-incomplete_album unambiguous rows (1..11) stay strictly above vision (12).
  for (const higherIdx of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) {
    assert.equal(
      canReplacePendingLinkCandidate(states[12], states[higherIdx]),
      false,
      `visionMatch must not overwrite state[${higherIdx}]`,
    );
    assert.equal(
      canReplacePendingLinkCandidate(states[higherIdx], states[12]),
      true,
      `state[${higherIdx}] must still upgrade above visionMatch`,
    );
  }
  // Only incomplete_album unambiguous rows (13, 14) sit strictly below vision (12)
  // and strictly above productName (15).
  for (const incompleteIdx of [13, 14]) {
    assert.equal(
      canReplacePendingLinkCandidate(states[12], states[incompleteIdx]),
      true,
    );
    assert.equal(
      canReplacePendingLinkCandidate(states[incompleteIdx], states[12]),
      false,
    );
    assert.equal(
      canReplacePendingLinkCandidate(states[15], states[incompleteIdx]),
      false,
    );
    assert.equal(
      canReplacePendingLinkCandidate(states[incompleteIdx], states[15]),
      true,
    );
  }
  // Global chain stays intact: reply > unambiguous > vision > name > cont > prox > ambig.
  const chain = [0, 1, 12, 15, 16, 17, 18];
  for (let i = 0; i < chain.length; i += 1) {
    for (let j = 0; j < chain.length; j += 1) {
      assert.equal(
        canReplacePendingLinkCandidate(states[chain[i]], states[chain[j]]),
        i <= j,
        `expected chain[${i}] vs chain[${j}] to be ${i <= j}`,
      );
    }
  }
});
