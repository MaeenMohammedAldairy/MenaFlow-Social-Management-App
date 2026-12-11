import assert from "node:assert/strict";
import test from "node:test";
import {
  auditActorLabel,
  beforeAfterText,
  changeRows,
  detailNotes,
  matchesProductId,
  movementRows,
  productStatusLabel,
  publicationRows,
} from "./product-detail.ts";

test("advisory omissions subtract the blockers instead of repeating them", () => {
  const notes = detailNotes({
    publicationBlockerMessages: ["السعر مطلوب"],
    missingFieldMessages: ["السعر مطلوب", "الوصف ناقص"],
  });
  assert.deepEqual(notes.advisory, ["الوصف ناقص"]);
});

test("a product with no omissions has nothing to advise", () => {
  assert.deepEqual(detailNotes({}), { advisory: [], review: [] });
});

test("a customer-supplied price is flagged for review, never as a blocker", () => {
  // The gate is the catalog's `productPublicationDisabledReason`; this module
  // must not grow a second, disagreeing opinion about whether publishing works.
  const notes = detailNotes({ sourceTrust: "customer" });
  assert.equal(notes.advisory.length, 0);
  assert.equal(notes.review.length, 1);
  assert.match(notes.review[0], /زبون/);
});

test("merchant-supplied data is not flagged", () => {
  for (const sourceTrust of ["merchant", "unknown", null, undefined]) {
    assert.deepEqual(
      detailNotes({ sourceTrust }).review,
      [],
      String(sourceTrust),
    );
  }
});

test("change rows are newest first and name their fields", () => {
  const rows = changeRows([
    {
      id: "a",
      field: "price",
      beforeValue: "9000",
      afterValue: "9500",
      sourceType: "ai",
      actorId: "user-1",
      createdAt: "2026-12-01T00:00:00.000Z",
    },
    {
      id: "b",
      field: "name",
      beforeValue: "قميص",
      afterValue: "قميص قطني",
      sourceType: "merchant",
      actorId: "user-1",
      createdAt: "2026-12-03T00:00:00.000Z",
    },
  ]);
  assert.deepEqual(
    rows.map((row) => row.id),
    ["b", "a"],
    "newest first",
  );
  assert.equal(rows[0].label, "الاسم");
  assert.equal(rows[1].label, "السعر");
  assert.equal(rows[0].sourceLabel, "تعديل يدوي");
  assert.equal(rows[1].sourceLabel, "الذكاء الاصطناعي");
  assert.equal(rows[0].actorLabel, "عضو مساحة العمل");
  assert.equal(rows[1].actorLabel, "عضو مساحة العمل");
});

test("audit actors are named by role without exposing internal user ids", () => {
  assert.equal(auditActorLabel("user-1", { currentUserId: "user-1" }), "أنت");
  assert.equal(
    auditActorLabel("owner-1", { productOwnerId: "owner-1" }),
    "منشئ المنتج",
  );
  assert.equal(auditActorLabel("system:auto-publish"), "النظام");
  assert.equal(auditActorLabel(null), "غير معروف");
  const [row] = changeRows([
    {
      id: "change-1",
      field: "price",
      beforeValue: "10",
      afterValue: "12",
      actorId: "secret-clerk-user-id",
      createdAt: "2026-12-01T00:00:00.000Z",
    },
  ]);
  assert.equal(row.actorLabel, "عضو مساحة العمل");
  assert.doesNotMatch(JSON.stringify(row), /secret-clerk-user-id/);
});

test("an unknown field falls back to its key rather than disappearing", () => {
  const rows = changeRows([
    {
      id: "a",
      field: "someNewColumn",
      beforeValue: null,
      afterValue: null,
      createdAt: "2026-12-01T00:00:00.000Z",
    },
  ]);
  assert.equal(rows[0].label, "someNewColumn");
  assert.equal(rows[0].sourceLabel, "النظام", "no sourceType means the system");
});

test("a cleared value reads as an em dash, not as null", () => {
  const rows = changeRows([
    {
      id: "a",
      field: "price",
      beforeValue: "9000",
      afterValue: null,
      createdAt: "2026-12-01T00:00:00.000Z",
    },
  ]);
  assert.equal(
    rows[0].before,
    "9,000",
    "amounts are grouped like the price label",
  );
  assert.equal(rows[0].after, "—");
  assert.equal(rows[0].opaque, false, "clearing a field is readable");
});

test("a media list is a count, never storage ids", () => {
  const rows = changeRows([
    {
      id: "a",
      field: "mediaUrls",
      beforeValue: ["a.jpg", "b.jpg", "c.jpg", "d.jpg"],
      afterValue: ["a.jpg"],
      createdAt: "2026-12-01T00:00:00.000Z",
    },
  ]);
  assert.equal(rows[0].before, "4 وسائط");
  assert.equal(rows[0].after, "وسيط واحد");
  assert.equal(rows[0].opaque, false);
});

test("a long non-media list is a count, not a JSON dump", () => {
  const rows = changeRows([
    {
      id: "a",
      field: "aliases",
      beforeValue: ["a", "b", "c", "d"],
      afterValue: ["a"],
      createdAt: "2026-12-01T00:00:00.000Z",
    },
  ]);
  assert.equal(rows[0].before, "4 عناصر");
  assert.equal(rows[0].opaque, true);
  assert.equal(rows[0].after, "a", "a short list is still readable");
});

test("a structured value is described, never printed", () => {
  const rows = changeRows([
    {
      id: "a",
      field: "price",
      beforeValue: { amount: 1 },
      afterValue: { amount: 2 },
      createdAt: "2026-12-01T00:00:00.000Z",
    },
  ]);
  assert.equal(rows[0].before, "قيمة مركّبة");
  assert.doesNotMatch(rows[0].before, /object|amount|\{/);
});

test("an unparseable timestamp sorts last instead of throwing", () => {
  const rows = changeRows([
    {
      id: "bad",
      field: "name",
      beforeValue: "a",
      afterValue: "b",
      createdAt: "not-a-date",
    },
    {
      id: "good",
      field: "name",
      beforeValue: "a",
      afterValue: "b",
      createdAt: "2026-12-01T00:00:00.000Z",
    },
  ]);
  assert.equal(rows[0].id, "good");
});

test("publications are newest first with channel names in Arabic", () => {
  const rows = publicationRows([
    {
      channel: "facebook",
      accountId: "page-1",
      permalink: "https://facebook.com/p/1",
      createdAt: "2026-12-01T00:00:00.000Z",
      completedAt: "2026-12-01T00:05:00.000Z",
    },
    {
      channel: "instagram",
      accountId: "ig-1",
      permalink: null,
      createdAt: "2026-12-02T00:00:00.000Z",
      completedAt: "2026-12-02T00:05:00.000Z",
    },
  ]);
  assert.deepEqual(
    rows.map((row) => row.channelLabel),
    ["إنستغرام", "فيسبوك"],
  );
  assert.equal(rows[0].openable, false, "no permalink, no link");
  assert.equal(rows[1].openable, true);
});

test("a non-http permalink is not treated as openable", () => {
  // A permalink is whatever Meta returned; the screen turns it into a real
  // link, so the scheme is checked here rather than at press time.
  for (const permalink of ["javascript:alert(1)", "/relative", "  "]) {
    const rows = publicationRows([
      {
        channel: "facebook",
        accountId: "p",
        permalink,
        createdAt: "2026-12-01T00:00:00.000Z",
        completedAt: null,
      },
    ]);
    assert.equal(rows[0].openable, false, permalink);
  }
});

test("no history is an empty list, not a crash", () => {
  assert.deepEqual(publicationRows(null), []);
  assert.deepEqual(publicationRows(undefined), []);
});

test("movements label their direction from the stock delta, not the reservation", () => {
  const rows = movementRows([
    {
      id: "reserve",
      type: "reservation",
      stockDelta: 0,
      reservedDelta: 2,
      reason: "طلب #12",
      createdAt: "2026-12-01T00:00:00.000Z",
    },
    {
      id: "in",
      type: "opening_balance",
      stockDelta: 10,
      reservedDelta: 0,
      reason: "رصيد افتتاحي",
      createdAt: "2026-11-30T00:00:00.000Z",
    },
    {
      id: "out",
      type: "adjustment",
      stockDelta: -3,
      reservedDelta: 0,
      reason: "تالف",
      createdAt: "2026-12-02T00:00:00.000Z",
    },
  ]);
  const byId = new Map(rows.map((row) => [row.id, row]));
  assert.equal(byId.get("in").direction, "in");
  assert.equal(byId.get("out").direction, "out");
  // Reserving stock does not change what is on hand; calling it "in" would be
  // a lie the merchant could act on.
  assert.equal(byId.get("reserve").direction, "none");
  assert.match(byId.get("reserve").deltaLabel, /محجوز/);
  assert.doesNotMatch(byId.get("reserve").deltaLabel, /0 مخزون/);
});

test("movements are newest first and name their type", () => {
  const rows = movementRows([
    {
      id: "old",
      type: "opening_balance",
      stockDelta: 1,
      reservedDelta: 0,
      reason: "",
      createdAt: "2026-11-01T00:00:00.000Z",
    },
    {
      id: "new",
      type: "shipment",
      stockDelta: -1,
      reservedDelta: -1,
      reason: "",
      createdAt: "2026-12-01T00:00:00.000Z",
    },
  ]);
  assert.deepEqual(
    rows.map((row) => row.id),
    ["new", "old"],
  );
  assert.equal(rows[0].label, "شحن");
});

test("an unknown movement type keeps its raw name", () => {
  const rows = movementRows([
    {
      id: "x",
      type: "some_new_movement",
      stockDelta: 0,
      reservedDelta: 0,
      reason: "",
      createdAt: "2026-12-01T00:00:00.000Z",
    },
  ]);
  assert.equal(rows[0].label, "some_new_movement");
  assert.equal(rows[0].deltaLabel, "بلا تغيير في الرصيد");
});

test("status labels cover the three states and an unknown one", () => {
  assert.equal(productStatusLabel("active"), "مفعّل");
  assert.equal(productStatusLabel("draft"), "مسودة");
  assert.equal(productStatusLabel("archived"), "مؤرشف");
  assert.equal(productStatusLabel(null), "غير محدد");
  assert.equal(productStatusLabel("something-else"), "غير محدد");
});

test("a cached product for another id is rejected", () => {
  // After a workspace switch the catalog cache can hand back a product whose id
  // is not the one in the URL; painting it shows the wrong product.
  assert.equal(matchesProductId({ id: "a" }, "a"), true);
  assert.equal(matchesProductId({ id: "a" }, "b"), false);
  assert.equal(matchesProductId(null, "a"), false);
  assert.equal(matchesProductId(undefined, "a"), false);
});

test("change values are shown in Arabic, never as stored enums", () => {
  const rows = changeRows([
    {
      id: "s",
      field: "status",
      beforeValue: "draft",
      afterValue: "active",
      createdAt: "2026-12-06T23:29:00.000Z",
    },
    {
      id: "v",
      field: "availability",
      beforeValue: "unknown",
      afterValue: "in_stock",
      createdAt: "2026-12-06T23:28:00.000Z",
    },
    {
      id: "p",
      field: "price",
      beforeValue: "2500.00",
      afterValue: "3500",
      createdAt: "2026-12-06T23:27:00.000Z",
    },
    {
      id: "a",
      field: "aliases",
      beforeValue: [],
      afterValue: ["نسائي"],
      createdAt: "2026-12-06T23:26:00.000Z",
    },
    {
      id: "t",
      field: "inventoryTracked",
      beforeValue: false,
      afterValue: true,
      createdAt: "2026-12-06T23:25:00.000Z",
    },
    {
      id: "f",
      field: "verifiedAt",
      beforeValue: null,
      afterValue: "2026-12-06T23:24:00.000Z",
      createdAt: "2026-12-06T23:24:00.000Z",
    },
  ]);
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
  assert.equal(byId.s.label, "حالة السجل");
  assert.deepEqual([byId.s.before, byId.s.after], ["مسودة", "مفعّل"]);
  assert.deepEqual([byId.v.before, byId.v.after], ["غير محدد", "متوفر"]);
  assert.deepEqual([byId.p.before, byId.p.after], ["2,500", "3,500"]);
  // An empty list was "" and collapsed one side of the arrow.
  assert.deepEqual([byId.a.before, byId.a.after], ["—", "نسائي"]);
  assert.deepEqual([byId.t.before, byId.t.after], ["متوقف", "مفعّل"]);
  assert.equal(byId.f.label, "الاعتماد");
  assert.deepEqual([byId.f.before, byId.f.after], ["غير معتمد", "معتمد"]);
  for (const row of rows) {
    assert.doesNotMatch(
      row.transition,
      /draft|active|in_stock|unknown|true|false/,
    );
  }
});

test("before ← after keeps its order in a right-to-left paragraph", () => {
  const text = beforeAfterText("draft", "active");
  // RLM forces RTL; each value is isolated so Latin text cannot flip the arrow.
  assert.equal(text, "\u200F\u2068draft\u2069 ← \u2068active\u2069");
  assert.ok(text.indexOf("draft") < text.indexOf("←"));
  assert.ok(text.indexOf("←") < text.indexOf("active"));
});
