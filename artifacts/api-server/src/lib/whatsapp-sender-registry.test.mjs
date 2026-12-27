/**
 * Who is speaking, and whether their words may be auto-linked to an offer.
 *
 * The merge and dedupe helpers are pure and carry real consequences: trusting a
 * buyer's reply as the supplier links a competitor's price to a product, and
 * splitting one supplier into two people orphans their captions from their own
 * photos. So the ordering rules are tested directly instead of being inferred
 * from a pipeline run.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { mock } from "node:test";

// The registry imports the live pool at module scope. These helpers never touch
// it — they are pure — but the import would still demand a DATABASE_URL, so the
// connection module is replaced with the minimum the file's types need.
let mockedSenderRows = [];
mock.module("@workspace/db", {
  namedExports: {
    db: {
      select: () => ({
        from: () => ({
          where: async () => mockedSenderRows,
        }),
      }),
    },
    menaWhatsAppSenders: {
      senderKey: "sender_key",
      phoneDigits: "phone_digits",
      workspaceId: "workspace_id",
      instanceName: "instance_name",
      groupId: "group_id",
      lidId: "lid_id",
    },
  },
});
mock.module("@workspace/db/schema", {
  namedExports: { menaWhatsAppMessages: {}, menaWhatsAppSenders: {} },
});

const {
  dedupeWhatsAppSenderRows,
  resolveWhatsAppSenderByNumericLid,
  resolveWhatsAppSenderByNumericLidIdentity,
  senderPolicyBlocksAutoLink,
  whatsAppRegistryDisplayName,
} = await import("./whatsapp-sender-registry.ts");

const t = (iso) => new Date(iso);

function row(overrides) {
  return {
    senderKey: "phone:967777000001",
    phoneDigits: "967777000001",
    lidId: null,
    displayName: null,
    role: "unknown",
    trust: "normal",
    lastSeenAt: t("2026-12-01T00:00:00.000Z"),
    updatedAt: t("2026-12-01T00:00:00.000Z"),
    ...overrides,
  };
}

test("a sender with no known policy never blocks auto-link", () => {
  // Absence of a policy is not suspicion: the whole queue would stop if an
  // unknown sender counted as a reason to refuse.
  assert.equal(
    senderPolicyBlocksAutoLink("967777000001@s.whatsapp.net", new Map()),
    false,
  );
  assert.equal(
    senderPolicyBlocksAutoLink("967777000001@s.whatsapp.net", undefined),
    false,
  );
  assert.equal(
    senderPolicyBlocksAutoLink(
      null,
      new Map([
        [
          "phone:967777000001",
          { senderKey: "phone:967777000001", role: "buyer", trust: "normal" },
        ],
      ]),
    ),
    false,
  );
  assert.equal(
    senderPolicyBlocksAutoLink(
      "   ",
      new Map([
        [
          "phone:967777000001",
          { senderKey: "phone:967777000001", role: "buyer", trust: "normal" },
        ],
      ]),
    ),
    false,
  );
});

test("a buyer or a muted sender blocks auto-link under every spelling", () => {
  const buyer = new Map([
    [
      "phone:967777000001",
      {
        senderKey: "phone:967777000001",
        role: "buyer",
        trust: "normal",
      },
    ],
  ]);
  const muted = new Map([
    [
      "phone:967777000001",
      {
        senderKey: "phone:967777000001",
        role: "supplier",
        trust: "muted",
      },
    ],
  ]);
  // The message carries a provider JID, with and without a device suffix: both
  // have to resolve to the same policy row or a buyer can slip through.
  for (const raw of [
    "967777000001@s.whatsapp.net",
    "967777000001:12@s.whatsapp.net",
    "phone:967777000001",
    "+967777000001",
    "00967777000001",
    "967777000001",
  ]) {
    assert.equal(
      senderPolicyBlocksAutoLink(raw, buyer),
      true,
      `buyer via ${raw}`,
    );
    assert.equal(
      senderPolicyBlocksAutoLink(raw, muted),
      true,
      `muted via ${raw}`,
    );
  }
  // A supplier in good standing is exactly who auto-link is for.
  const supplier = new Map([
    [
      "phone:967777000001",
      {
        senderKey: "phone:967777000001",
        role: "supplier",
        trust: "trusted",
      },
    ],
  ]);
  assert.equal(
    senderPolicyBlocksAutoLink("967777000001@s.whatsapp.net", supplier),
    false,
  );
  // An unknown role with normal trust is not a veto either.
  assert.equal(
    senderPolicyBlocksAutoLink(
      "967777000001@s.whatsapp.net",
      new Map([
        [
          "phone:967777000001",
          {
            senderKey: "phone:967777000001",
            role: "unknown",
            trust: "normal",
          },
        ],
      ]),
    ),
    false,
  );
});

test("the same human under a phone and a LID collapses into one row", () => {
  // WhatsApp sends the phone JID on one webhook and the LID on another; both
  // belong to one supplier, so one entry must come out.
  const rows = dedupeWhatsAppSenderRows([
    row({
      senderKey: "lid:184920173645",
      phoneDigits: null,
      lidId: "184920173645",
      displayName: "أبو محمد",
      updatedAt: t("2026-12-02T00:00:00.000Z"),
    }),
    row({
      senderKey: "phone:967777000001",
      phoneDigits: "967777000001",
      lidId: "184920173645",
      displayName: null,
    }),
  ]);
  assert.equal(rows.length, 1);
  const merged = rows[0];
  // The phone key wins: it is the one a human can read and search for.
  assert.equal(merged.senderKey, "phone:967777000001");
  assert.equal(merged.lidId, "184920173645");
  // A name that exists beats a blank one, from either side.
  assert.equal(merged.displayName, "أبو محمد");
});

test("collapsing never loses the stricter policy", () => {
  // One row says buyer, the other says supplier: the conservative answer wins,
  // because auto-linking a buyer's text to the supplier's product is the error
  // that matters.
  const [merged] = dedupeWhatsAppSenderRows([
    row({ senderKey: "phone:967777000001", role: "supplier", trust: "normal" }),
    row({
      senderKey: "lid:555",
      phoneDigits: "967777000001",
      lidId: "555",
      role: "buyer",
      trust: "muted",
    }),
  ]);
  assert.equal(merged.role, "buyer");
  assert.equal(merged.trust, "muted");
});

test("collapsing keeps the newest contact facts", () => {
  const [merged] = dedupeWhatsAppSenderRows([
    row({
      lastSeenAt: t("2026-11-01T00:00:00.000Z"),
      updatedAt: t("2026-11-01T00:00:00.000Z"),
    }),
    row({
      lastSeenAt: t("2026-12-05T00:00:00.000Z"),
      updatedAt: t("2026-12-05T00:00:00.000Z"),
    }),
  ]);
  assert.deepEqual(merged.lastSeenAt, t("2026-12-05T00:00:00.000Z"));
  assert.deepEqual(merged.updatedAt, t("2026-12-05T00:00:00.000Z"));
  // A missing timestamp never overwrites a real one.
  const [kept] = dedupeWhatsAppSenderRows([
    row({ lastSeenAt: null, updatedAt: t("2026-12-01T00:00:00.000Z") }),
    row({
      lastSeenAt: t("2026-12-05T00:00:00.000Z"),
      updatedAt: t("2026-12-05T00:00:00.000Z"),
    }),
  ]);
  assert.deepEqual(kept.lastSeenAt, t("2026-12-05T00:00:00.000Z"));
});

test("distinct senders stay distinct, and the result is ordered", () => {
  const rows = dedupeWhatsAppSenderRows([
    row({ senderKey: "phone:967777000002", phoneDigits: "967777000002" }),
    row({ senderKey: "lid:999", phoneDigits: null, lidId: "999" }),
    row({ senderKey: "phone:967777000001", phoneDigits: "967777000001" }),
  ]);
  assert.equal(rows.length, 3, "three different people must not collapse");
  // Stable order, so a table does not jump between renders.
  assert.deepEqual(
    rows.map((entry) => entry.senderKey),
    ["lid:999", "phone:967777000001", "phone:967777000002"],
  );
  // The input is not mutated.
  assert.equal(rows[0] === undefined, false);
});

test("a LID row whose phone is known elsewhere is folded, not duplicated", () => {
  // The twin arrives with no phone of its own and lands under `lid:<id>`; once
  // another row proves that LID belongs to a phone, both must be one entry.
  const rows = dedupeWhatsAppSenderRows([
    row({
      senderKey: "phone:967777000001",
      phoneDigits: "967777000001",
      lidId: "777",
    }),
    row({
      senderKey: "lid:777",
      phoneDigits: null,
      lidId: "777",
      role: "supplier",
    }),
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].senderKey, "phone:967777000001");
});

test("resolveWhatsAppSenderByNumericLid resolves unambiguous 14-15 digit LIDs and refuses ambiguity", async () => {
  const base = { workspaceId: "ws-1", instanceName: "inst", groupId: "g-1" };
  mockedSenderRows = [
    { senderKey: "phone:967777000001", phoneDigits: "967777000001" },
    { senderKey: "lid:123456789012345", phoneDigits: "967777000001" },
  ];
  assert.equal(
    await resolveWhatsAppSenderByNumericLid({
      ...base,
      numericLid: "123456789012345",
    }),
    "phone:967777000001",
  );
  // Short numbers or display names are rejected without matching.
  assert.equal(
    await resolveWhatsAppSenderByNumericLid({
      ...base,
      numericLid: "967777000001",
    }),
    null,
  );
  assert.equal(
    await resolveWhatsAppSenderByNumericLid({
      ...base,
      numericLid: "أبو محمد",
    }),
    null,
  );
  // Two distinct phones for the same LID fail closed.
  mockedSenderRows = [
    { senderKey: "phone:967777000001", phoneDigits: "967777000001" },
    { senderKey: "phone:967777000002", phoneDigits: "967777000002" },
  ];
  assert.equal(
    await resolveWhatsAppSenderByNumericLid({
      ...base,
      numericLid: "123456789012345",
    }),
    null,
  );
  // LID-only entry falls back to canonical `lid:` key.
  mockedSenderRows = [{ senderKey: "lid:12345678901234", phoneDigits: null }];
  assert.equal(
    await resolveWhatsAppSenderByNumericLid({
      ...base,
      numericLid: "12345678901234",
    }),
    "lid:12345678901234",
  );
});

test("a resolved LID brings its name with it, so no number stays on the row", async () => {
  // The defect this covers: the identity was resolved from the LID and the LID
  // itself stayed in `sender_name`, so 984 messages showed a merchant a number.
  const base = { workspaceId: "ws-1", instanceName: "inst", groupId: "g-1" };
  mockedSenderRows = [
    {
      senderKey: "phone:967777000001",
      phoneDigits: "967777000001",
      displayName: "ابو محمد",
    },
  ];
  assert.deepEqual(
    await resolveWhatsAppSenderByNumericLidIdentity({
      ...base,
      numericLid: "123456789012345",
    }),
    { senderId: "phone:967777000001", displayName: "ابو محمد" },
  );
  // The id alone is what existing callers need, and it does not change.
  assert.equal(
    await resolveWhatsAppSenderByNumericLid({
      ...base,
      numericLid: "123456789012345",
    }),
    "phone:967777000001",
  );
});

test("an ambiguous phone still yields the name the registry agrees on", async () => {
  const base = { workspaceId: "ws-1", instanceName: "inst", groupId: "g-1" };
  mockedSenderRows = [
    {
      senderKey: "phone:967777000001",
      phoneDigits: "967777000001",
      displayName: "ابو محمد",
    },
    {
      senderKey: "phone:967777000002",
      phoneDigits: "967777000002",
      displayName: "ابو محمد",
    },
  ];
  assert.deepEqual(
    await resolveWhatsAppSenderByNumericLidIdentity({
      ...base,
      numericLid: "123456789012345",
    }),
    // Who is who fails closed; what they are called is not a guess, because both
    // rows say the same thing.
    { senderId: null, displayName: "ابو محمد" },
  );
});

test("two different names are ambiguity, and the number stays", async () => {
  const base = { workspaceId: "ws-1", instanceName: "inst", groupId: "g-1" };
  mockedSenderRows = [
    {
      senderKey: "phone:967777000001",
      phoneDigits: "967777000001",
      displayName: "ابو محمد",
    },
    {
      senderKey: "lid:123456789012345",
      phoneDigits: null,
      displayName: "أبو أحمد",
    },
  ];
  assert.deepEqual(
    await resolveWhatsAppSenderByNumericLidIdentity({
      ...base,
      numericLid: "123456789012345",
    }),
    { senderId: "phone:967777000001", displayName: null },
  );
});

test("a numeric name in the registry is not a name", async () => {
  const base = { workspaceId: "ws-1", instanceName: "inst", groupId: "g-1" };
  mockedSenderRows = [
    {
      senderKey: "phone:967777000001",
      phoneDigits: "967777000001",
      displayName: "123456789012345",
    },
  ];
  assert.deepEqual(
    await resolveWhatsAppSenderByNumericLidIdentity({
      ...base,
      numericLid: "123456789012345",
    }),
    { senderId: "phone:967777000001", displayName: null },
  );
});

test("a LID nobody has recorded resolves to nothing at all", async () => {
  mockedSenderRows = [];
  assert.equal(
    await resolveWhatsAppSenderByNumericLidIdentity({
      workspaceId: "ws-1",
      instanceName: "inst",
      groupId: "g-1",
      numericLid: "123456789012345",
    }),
    null,
  );
});

test("the registry's display name is chosen only when it is one real name", () => {
  assert.equal(
    whatsAppRegistryDisplayName([
      { displayName: "  ابو محمد " },
      { displayName: "ابو محمد" },
      { displayName: null },
      { displayName: "123456789012345" },
    ]),
    "ابو محمد",
  );
  assert.equal(
    whatsAppRegistryDisplayName([
      { displayName: "ابو محمد" },
      { displayName: "أبو أحمد" },
    ]),
    null,
  );
  assert.equal(whatsAppRegistryDisplayName([{ displayName: "   " }]), null);
  assert.equal(whatsAppRegistryDisplayName([]), null);
});
