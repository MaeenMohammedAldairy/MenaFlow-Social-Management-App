import assert from "node:assert/strict";
import test from "node:test";
import {
  PRODUCT_MEDIA_LIMIT,
  availableDraftStock,
  canWriteProducts,
  changedDraftFacts,
  diffProductDraft,
  draftReadiness,
  effectiveDraftAvailability,
  isValidMoneyAmount,
  mergeDraftMedia,
  moveDraftMedia,
  normalizeMoneyDraftInput,
  productDraftIssues,
  productDraftStorageKey,
  reconcileDraftPreviews,
  resolveProductSaveAction,
  postTextMismatchNotice,
} from "./product-editor.ts";
import {
  clearProductEditorSeed,
  readProductEditorSeed,
  stageProductEditorSeed,
} from "./product-editor-handoff.ts";

const base = {
  sku: "MF-1",
  name: "مرش الرش اللاسلكي",
  aliases: ["مرش", "بخاخ"],
  description: "مرش احترافي للحدائق",
  price: "12500",
  currency: "YER",
  costPrice: "9000",
  availability: "in_stock",
  status: "active",
  mediaUrls: ["m1", "m2"],
  inventoryTracked: false,
  stockOnHand: 0,
  lowStockThreshold: 0,
  inventoryReason: "",
};

test("money input mirrors server normalization and accepts a leading decimal point", () => {
  assert.equal(normalizeMoneyDraftInput("١٢٬٥٠٠"), "12500");
  assert.equal(normalizeMoneyDraftInput("12,500.50"), "12500.50");
  assert.equal(normalizeMoneyDraftInput(".5"), "0.5");
  assert.equal(normalizeMoneyDraftInput("١٢٫٥"), "12.5");
  assert.ok(isValidMoneyAmount("12."));
  assert.ok(isValidMoneyAmount("0"));
  assert.equal(isValidMoneyAmount("12.345"), false);
  assert.equal(isValidMoneyAmount("-5"), false);
  assert.equal(isValidMoneyAmount("abc"), false);
});

test("fact comparison ignores decimal formatting but catches media order and aliases", () => {
  assert.deepEqual(
    changedDraftFacts(
      { value: base },
      { ...base, price: "12500.00", name: "  مرش الرش اللاسلكي  " },
    ),
    [],
  );
  assert.deepEqual(
    changedDraftFacts({ value: base }, { ...base, mediaUrls: ["m2", "m1"] }),
    ["mediaUrls"],
  );
  assert.deepEqual(
    changedDraftFacts({ value: base }, { ...base, costPrice: "10000" }),
    [],
    "cost is not a verified fact on the server",
  );
  assert.deepEqual(
    changedDraftFacts({ value: base }, { ...base, aliases: ["بخاخ", "مرش"] }),
    ["aliases"],
  );
  assert.deepEqual(changedDraftFacts(null, base), []);
});

test("tracked stock derives availability and detects crossing the reserved boundary", () => {
  const tracked = { ...base, inventoryTracked: true, stockOnHand: 5 };
  assert.equal(effectiveDraftAvailability(tracked, 2), "in_stock");
  assert.equal(
    effectiveDraftAvailability({ ...tracked, stockOnHand: 2 }, 2),
    "out_of_stock",
  );
  assert.equal(availableDraftStock(tracked, 2), 3);
  assert.equal(availableDraftStock({ ...tracked, stockOnHand: 1 }, 3), 0);
  assert.deepEqual(
    changedDraftFacts(
      { value: tracked, stockReserved: 2 },
      { ...tracked, stockOnHand: 2 },
      2,
    ),
    ["availability"],
  );
  assert.deepEqual(
    changedDraftFacts(
      { value: tracked, stockReserved: 2 },
      { ...tracked, stockOnHand: 4 },
      2,
    ),
    [],
  );
});

test("save action verifies only on explicit verification, not on stock-only edits", () => {
  const stockOnly = resolveProductSaveAction({
    isNew: false,
    draft: { ...base, inventoryTracked: true, stockOnHand: 9 },
    verifiedAt: "2026-12-01T00:00:00.000Z",
    currentStatus: "active",
    changedFacts: [],
  });
  assert.deepEqual(stockOnly, {
    verify: false,
    label: "حفظ التعديلات",
    resealsVerification: false,
  });

  const priceEdit = resolveProductSaveAction({
    isNew: false,
    draft: { ...base, price: "13000" },
    verifiedAt: "2026-12-01T00:00:00.000Z",
    currentStatus: "active",
    changedFacts: ["price"],
  });
  assert.deepEqual(priceEdit, {
    verify: true,
    label: "حفظ واعتماد للرد الآلي",
    resealsVerification: true,
  });

  const unverified = resolveProductSaveAction({
    isNew: false,
    draft: base,
    verifiedAt: null,
    currentStatus: "active",
    changedFacts: [],
  });
  assert.equal(unverified.verify, true);

  const newActive = resolveProductSaveAction({
    isNew: true,
    draft: base,
    verifiedAt: null,
    changedFacts: [],
  });
  assert.equal(newActive.verify, true);

  const newDraft = resolveProductSaveAction({
    isNew: true,
    draft: { ...base, status: "draft" },
    verifiedAt: null,
    changedFacts: [],
  });
  assert.deepEqual(newDraft, {
    verify: false,
    label: "إنشاء المسودة",
    resealsVerification: false,
  });

  const extraction = resolveProductSaveAction({
    isNew: true,
    extractionDraft: true,
    draft: { ...base, status: "active" },
    verifiedAt: null,
    changedFacts: [],
  });
  assert.deepEqual(extraction, {
    verify: false,
    label: "حفظ المسودة",
    resealsVerification: false,
  });
});

test("local issues name the field: currency, cost without price, reserved stock, duplicate reason", () => {
  const issues = productDraftIssues(
    {
      ...base,
      name: "  ",
      currency: null,
      inventoryTracked: true,
      stockOnHand: 1,
    },
    { stockReserved: 3, possibleDuplicate: true, overrideReason: " " },
  );
  assert.deepEqual(
    issues.map((issue) => issue.field),
    ["name", "currency", "stockOnHand", "overrideReason"],
  );

  assert.deepEqual(
    productDraftIssues({ ...base, price: null, costPrice: "500" }).map(
      (issue) => issue.field,
    ),
    ["costPrice"],
  );
  assert.deepEqual(
    productDraftIssues(
      { ...base, inventoryTracked: false },
      { stockReserved: 2 },
    ).map((issue) => issue.field),
    ["inventoryTracked"],
  );
  assert.deepEqual(
    productDraftIssues({
      ...base,
      mediaUrls: Array.from(
        { length: PRODUCT_MEDIA_LIMIT + 2 },
        (_, i) => `m${i}`,
      ),
    }).map((issue) => issue.field),
    ["media"],
  );
  assert.deepEqual(
    productDraftIssues({
      ...base,
      price: null,
      currency: null,
      costPrice: null,
    }),
    [],
    "an unpriced draft with name is saveable",
  );
});

test("live readiness mirrors the publish gate and lists missing blockers", () => {
  const incomplete = draftReadiness(
    {
      ...base,
      status: "draft",
      price: null,
      currency: null,
      availability: "unknown",
      mediaUrls: [],
      description: "",
    },
    { verifiedAt: null, currentStatus: "draft" },
  );
  assert.match(incomplete.gate, /فعّل المنتج من حالة السجل/);
  assert.deepEqual(
    incomplete.blockers.map((item) => item.field),
    ["price", "currency", "availability", "media"],
  );
  assert.deepEqual(incomplete.advisory, ["وصف المنتج"]);

  // A unit cost above the selling price warns live without blocking the save.
  const belowCost = draftReadiness(
    { ...base, price: "4500", costPrice: "8000" },
    { verifiedAt: null, currentStatus: "draft" },
  );
  assert.ok(belowCost.advisory.includes("تكلفة الوحدة أعلى من سعر البيع"));
  const aboveWater = draftReadiness(base, {
    verifiedAt: null,
    currentStatus: "draft",
  });
  assert.ok(!aboveWater.advisory.includes("تكلفة الوحدة أعلى من سعر البيع"));

  const activeUnverified = draftReadiness(base, {
    verifiedAt: null,
    currentStatus: "draft",
  });
  assert.match(activeUnverified.gate, /بالاعتماد/);

  const ready = draftReadiness(base, {
    baseline: base,
    verifiedAt: "2026-12-01T00:00:00.000Z",
    currentStatus: "active",
  });
  assert.equal(ready.publishable, true);
  assert.match(ready.gate, /جاهز للنشر/);

  const extraction = draftReadiness(base, { extractionDraft: true });
  assert.equal(extraction.publishable, false);
  assert.match(extraction.gate, /كمسودة غير معتمدة/);
});

test("complete diff includes cost, aliases, media main-image change, tracking and status", () => {
  const rows = diffProductDraft(
    { ...base, price: "12500.00" },
    {
      ...base,
      price: "12500",
      costPrice: "9500",
      aliases: ["مرش"],
      mediaUrls: ["m2", "m1"],
      inventoryTracked: true,
      stockOnHand: 7,
      lowStockThreshold: 2,
      status: "archived",
    },
  );
  const keys = rows.map((row) => row.key);
  assert.ok(!keys.includes("price"), "decimal formatting is not a change");
  for (const key of [
    "costPrice",
    "aliases",
    "mediaUrls",
    "inventoryTracked",
    "stockOnHand",
    "lowStockThreshold",
    "status",
  ]) {
    assert.ok(keys.includes(key), `missing diff row ${key}`);
  }
  const mediaRow = rows.find((row) => row.key === "mediaUrls");
  assert.match(mediaRow.after, /الرئيسية/);
  assert.equal(mediaRow.fact, true);
  assert.equal(rows.find((row) => row.key === "costPrice").fact, false);
  assert.deepEqual(diffProductDraft(null, base), []);
});

test("local draft keys isolate users, workspaces, and creation scopes", () => {
  const key = (overrides = {}) =>
    productDraftStorageKey({
      userId: "u1",
      workspaceId: "w1",
      productId: null,
      ...overrides,
    });
  assert.notEqual(key(), key({ userId: "u2" }));
  assert.notEqual(key(), key({ workspaceId: "w2" }));
  assert.notEqual(key(), key({ newScope: "seed-1" }));
  assert.notEqual(
    key({ productId: "p1" }),
    key({ extractionSuggestionId: "p1" }),
  );
  assert.notEqual(key({ userId: null, workspaceId: null }), key());
  assert.equal(
    key({ userId: null, workspaceId: null }),
    "menaflow.product-editor.v2.local.default.new:manual",
  );
});

test("media merge keeps invisible ids removable and refreshes signed URLs without reordering", () => {
  const current = [{ id: "a", url: "old-a", mediaType: "image" }];
  const merged = mergeDraftMedia(["a", "ghost"], current, [
    { id: "a", url: "fresh-a", mediaType: "image" },
  ]);
  assert.deepEqual(merged, [
    { id: "a", url: "fresh-a", mediaType: "image", missing: false },
    { id: "ghost", url: null, mediaType: null, missing: true },
  ]);
  assert.deepEqual(
    reconcileDraftPreviews(["ghost", "a"], current, [
      { id: "a", url: "fresh-a", mediaType: "image" },
    ]),
    [{ id: "a", url: "fresh-a", mediaType: "image" }],
  );
});

test("autosave restore keeps API previews when stored previews are absent or stale", () => {
  const apiPreviews = [
    { id: "a", url: "fresh-signed-a", mediaType: "image" },
    { id: "b", url: "fresh-signed-b", mediaType: "video" },
  ];
  // A stored draft with no mediaPreviews (`parsed.mediaPreviews ?? []`) still
  // gets every saved preview from the API.
  assert.deepEqual(reconcileDraftPreviews(["a", "b"], [], apiPreviews), [
    { id: "a", url: "fresh-signed-a", mediaType: "image" },
    { id: "b", url: "fresh-signed-b", mediaType: "video" },
  ]);
  // Fresh API signed URLs win per id while an unsaved device pick survives in
  // the draft's media order.
  const stored = [
    { id: "a", url: "expired-signed-a", mediaType: "image" },
    { id: "local", url: "file:///device-pick.jpg", mediaType: "image" },
  ];
  assert.deepEqual(
    reconcileDraftPreviews(["local", "a", "b"], stored, apiPreviews),
    [
      { id: "local", url: "file:///device-pick.jpg", mediaType: "image" },
      { id: "a", url: "fresh-signed-a", mediaType: "image" },
      { id: "b", url: "fresh-signed-b", mediaType: "video" },
    ],
  );
});

test("media reorder supports main, earlier and later without out-of-bounds moves", () => {
  const ids = ["a", "b", "c"];
  assert.deepEqual(moveDraftMedia(ids, "c", "main"), ["c", "a", "b"]);
  assert.deepEqual(moveDraftMedia(ids, "c", "earlier"), ["a", "c", "b"]);
  assert.deepEqual(moveDraftMedia(ids, "a", "later"), ["b", "a", "c"]);
  assert.deepEqual(moveDraftMedia(ids, "a", "earlier"), ids);
  assert.deepEqual(moveDraftMedia(ids, "c", "later"), ids);
  assert.deepEqual(moveDraftMedia(ids, "missing", "main"), ids);
});

test("product write permission matches owner/admin and local dev bypass", () => {
  assert.equal(canWriteProducts("owner"), true);
  assert.equal(canWriteProducts("admin"), true);
  assert.equal(canWriteProducts("member"), false);
  assert.equal(canWriteProducts(undefined), false);
  assert.equal(canWriteProducts(undefined, true), true);
});

test("editor seed handoff is non-consuming until cleared, bounded, and expires", () => {
  const now = Date.now();
  const token = stageProductEditorSeed(
    { id: null, value: base, mediaPreviews: [] },
    now,
  );
  assert.equal(readProductEditorSeed(token, now + 10)?.value.name, base.name);
  assert.equal(readProductEditorSeed(token, now + 20)?.value.name, base.name);
  clearProductEditorSeed(token);
  assert.equal(readProductEditorSeed(token, now + 30), null);

  const expiring = stageProductEditorSeed(
    { id: null, value: base, mediaPreviews: [] },
    now,
  );
  assert.equal(readProductEditorSeed(expiring, now + 16 * 60 * 1000), null);

  let last = null;
  for (let index = 0; index < 20; index += 1) {
    last = stageProductEditorSeed(
      { id: null, value: base, mediaPreviews: [] },
      now + index,
    );
  }
  assert.ok(readProductEditorSeed(last, now + 100));
});

test("readiness lists cleared blockers alongside verification without hiding either", () => {
  const verifiedBaseline = {
    ...base,
    status: "active",
    price: "12500",
    currency: "YER",
    availability: "in_stock",
    mediaUrls: ["a"],
  };
  const cleared = { ...verifiedBaseline, price: "", currency: null };
  const readiness = draftReadiness(cleared, {
    baseline: verifiedBaseline,
    verifiedAt: "2026-12-01T00:00:00.000Z",
    currentStatus: "active",
  });
  assert.deepEqual(
    readiness.blockers.map((item) => item.field),
    ["price", "currency"],
  );
  assert.match(readiness.gate, /راجع بيانات المنتج واحفظها بالاعتماد/);
  assert.match(readiness.gate, /ينقصه الآن: السعر والعملة/);
  assert.equal(readiness.publishable, false);
});

test("post text mismatch warns for manual/AI captions and detects the quoted old price", () => {
  const before = { ...base, price: "12500", currency: "YER" };
  const after = { ...base, price: "14000", availability: "out_of_stock" };
  const changes = diffProductDraft(before, after);
  assert.equal(
    postTextMismatchNotice({
      changes,
      postTextSource: null,
      publicationText: "12500",
    }),
    null,
  );
  const quoted = postTextMismatchNotice({
    changes,
    postTextSource: "manual",
    publicationText: "حقيبة جلد بسعر 12,500 ريال",
  });
  assert.match(quoted ?? "", /السعر السابق \(12500\)/);
  const generic = postTextMismatchNotice({
    changes,
    postTextSource: "ai",
    publicationText: "قطعة مميزة تصلك حتى باب البيت",
  });
  assert.match(generic ?? "", /لا يتحدّث تلقائيًا/);
  assert.equal(
    postTextMismatchNotice({
      changes: diffProductDraft(before, { ...before, costPrice: "8000" }),
      postTextSource: "manual",
      publicationText: "12500",
    }),
    null,
  );
});

test("extraction card answers seed name, variant price, currency and availability without double-suffixing", async () => {
  const { applyExtractionCardAnswers } = await import("./product-editor.ts");
  const seeded = applyExtractionCardAnswers(
    { ...base, name: "منظم أدراج", price: null, currency: null },
    {
      variant: { label: "8 فتحات", price: "10500" },
      currency: "YER",
      availability: "in_stock",
    },
  );
  assert.equal(seeded.name, "منظم أدراج — 8 فتحات");
  assert.equal(seeded.price, "10500");
  assert.equal(seeded.currency, "YER");
  assert.equal(seeded.availability, "in_stock");

  const alreadyNamed = applyExtractionCardAnswers(seeded, {
    variant: { label: "8 فتحات", price: "10500" },
    overridePrice: "11000",
  });
  assert.equal(alreadyNamed.name, "منظم أدراج — 8 فتحات");
  assert.equal(alreadyNamed.price, "11000");
});

test("an update omits an untouched stock count so shipped orders are not undone", async () => {
  const { withoutUntouchedStock } = await import("./product-editor.ts");
  const baseline = { ...base, inventoryTracked: true, stockOnHand: 10 };

  // Description-only edit: the stale count must not be sent back.
  const descriptionEdit = withoutUntouchedStock(
    { ...baseline, description: "وصف جديد" },
    baseline,
  );
  assert.equal("stockOnHand" in descriptionEdit, false);
  assert.equal(descriptionEdit.description, "وصف جديد");

  // An intentional quantity change is sent as typed.
  assert.equal(
    withoutUntouchedStock({ ...baseline, stockOnHand: 15 }, baseline)
      .stockOnHand,
    15,
  );
  // Turning tracking on sends the opening count even when it equals the old value.
  assert.equal(
    withoutUntouchedStock(
      { ...baseline, inventoryTracked: true, stockOnHand: 0 },
      { ...baseline, inventoryTracked: false, stockOnHand: 0 },
    ).stockOnHand,
    0,
  );
  // Creation has no baseline and always sends the opening balance.
  assert.equal(withoutUntouchedStock(baseline, null).stockOnHand, 10);
});

test("selecting an unlabeled price clears a prior SAR; an explicit unit follows its own amount", async () => {
  const { applyExtractionCardAnswers } = await import("./product-editor.ts");
  const draft = { name: "ساعة", currency: "SAR", price: "37" };
  assert.deepEqual(
    applyExtractionCardAnswers(draft, { overridePrice: "5000", currency: "" }),
    { ...draft, price: "5000", currency: "" },
  );
  assert.equal(
    applyExtractionCardAnswers(draft, {
      overridePrice: "5000",
      currency: "YER",
    }).currency,
    "YER",
  );
});
