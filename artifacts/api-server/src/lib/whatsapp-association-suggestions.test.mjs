import assert from "node:assert/strict";
import test from "node:test";
import {
  extractProductIdentifiers,
  findWhatsAppAssociationSuggestions,
  findWhatsAppProductBundleSuggestions,
  hasConflictingProductModels,
  hasPendingWhatsAppSuggestionMedia,
  hasWhatsAppSuggestionMedia,
  incompleteWhatsAppAlbumMembers,
  MAX_AMBIGUOUS_NAME_SUGGESTIONS_PER_MESSAGE,
  MAX_PROXIMITY_FALLBACK_CANDIDATES_PER_MESSAGE,
  MAX_TEXT_ANCHORED_AMBIGUOUS_MEDIA_PER_RUN,
  selectAutoAcceptableProductBundleSuggestions,
  WHATSAPP_BUNDLE_REASON,
  whatsAppBundleReasonStrength,
} from "./whatsapp-association-suggestions.ts";

function message(overrides) {
  return {
    remoteMessageId: `remote-${overrides.id}`,
    senderId: "967770000001@s.whatsapp.net",
    textBody: null,
    caption: null,
    mediaAvailable: false,
    mediaGroupId: null,
    mediaGroupSource: null,
    messageTimestamp: "2026-12-08T10:00:00.000Z",
    createdAt: "2026-12-08T10:00:00.000Z",
    replyToRemoteId: null,
    mediaCount: 0,
    workspaceId: "ws-1",
    instanceName: "inst-1",
    groupId: "grp-1",
    groupJid: "120363000000000001@g.us",
    ...overrides,
  };
}

test("hasWhatsAppSuggestionMedia ignores pending/failed rows when storedMediaCount is tracked", () => {
  assert.equal(
    hasWhatsAppSuggestionMedia(
      message({
        id: "m1",
        mediaAvailable: true,
        mediaCount: 2,
        storedMediaCount: 0,
        pendingMediaCount: 2,
      }),
    ),
    false,
  );
  assert.equal(
    hasPendingWhatsAppSuggestionMedia(
      message({
        id: "m1",
        mediaAvailable: true,
        mediaCount: 2,
        storedMediaCount: 0,
        pendingMediaCount: 2,
      }),
    ),
    true,
  );
  assert.equal(
    hasWhatsAppSuggestionMedia(
      message({
        id: "m2",
        mediaAvailable: true,
        mediaCount: 2,
        storedMediaCount: 1,
      }),
    ),
    true,
  );
  assert.equal(
    hasWhatsAppSuggestionMedia(
      message({ id: "m3", mediaAvailable: true, mediaCount: 1 }),
    ),
    true,
  );
});

test("findWhatsAppAssociationSuggestions links same-sender reply within window and isolates DMs/groups", () => {
  const source = message({
    id: "text-1",
    remoteMessageId: "wa-text-1",
    textBody: "ساعة ذكية مقاومة للماء السعر 15000 ريال",
    messageTimestamp: "2026-12-08T10:00:00.000Z",
  });
  const replyPhoto = message({
    id: "photo-1",
    remoteMessageId: "wa-photo-1",
    replyToRemoteId: "wa-text-1",
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
    messageTimestamp: "2026-12-08T10:00:05.000Z",
  });
  const dmPhoto = message({
    id: "photo-dm",
    remoteMessageId: "wa-photo-dm",
    replyToRemoteId: "wa-text-1",
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
    groupId: null,
  });
  const unstoredPhoto = message({
    id: "photo-pending",
    remoteMessageId: "wa-photo-pending",
    replyToRemoteId: "wa-text-1",
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 0,
    pendingMediaCount: 1,
  });

  const suggestionsMap = findWhatsAppAssociationSuggestions([
    source,
    replyPhoto,
    dmPhoto,
    unstoredPhoto,
  ]);
  const suggestions = suggestionsMap.get("text-1") ?? [];
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0]?.sourceMessageId, "text-1");
  assert.equal(suggestions[0]?.candidateMessageId, "photo-1");
  assert.equal(suggestions[0]?.candidateMediaCount, 1);
});

test("extractProductIdentifiers & hasConflictingProductModels distinguish model codes", () => {
  const ids = extractProductIdentifiers("هاتف iPhone 15 Pro Max كود DL-5420");
  assert.ok(ids.models.has("family:iphone:15:max:pro"));
  assert.ok(ids.skus.has("code:dl-5420"));
  assert.equal(
    hasConflictingProductModels("iPhone 15 Pro Max", "iPhone 14 Pro"),
    true,
  );
  assert.equal(
    hasConflictingProductModels("iPhone 15 Pro", "iPhone 15 Pro شاحن أصلي"),
    false,
  );
});

test("findWhatsAppProductBundleSuggestions matches confirmed albums and blocks conflicting models", () => {
  const albumText = message({
    id: "m-text",
    remoteMessageId: "wa-1",
    textBody:
      "هاتف سامسونج Galaxy S24 Ultra ذاكرة 256GB ضمان الوكيل السعر 220000 ريال",
    messageTimestamp: "2026-12-08T10:00:00.000Z",
    mediaGroupId: null,
    mediaGroupSource: null,
  });
  const albumImage = message({
    id: "m-img",
    remoteMessageId: "wa-2",
    replyToRemoteId: "wa-1",
    mediaAvailable: true,
    mediaCount: 2,
    storedMediaCount: 2,
    messageTimestamp: "2026-12-08T10:00:02.000Z",
    mediaGroupId: "album-1",
    mediaGroupSource: "whatsapp_album",
  });
  const conflictingImage = message({
    id: "m-conflict",
    remoteMessageId: "wa-3",
    caption: "Galaxy S23 مستعمل 150000 ريال",
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
    messageTimestamp: "2026-12-08T10:00:04.000Z",
  });

  const bundlesMap = findWhatsAppProductBundleSuggestions([
    albumText,
    albumImage,
    conflictingImage,
  ]);
  const bundleList = bundlesMap.get("m-text") ?? [];
  assert.ok(bundleList.some((s) => s.candidateMessageId === "m-img"));
  assert.equal(
    bundleList.some((s) => s.candidateMessageId === "m-conflict"),
    false,
  );

  const autoAccepted = selectAutoAcceptableProductBundleSuggestions(bundlesMap);
  assert.ok(autoAccepted.some((s) => s.candidateMessageId === "m-img"));
});

const offerPart = (id, seconds, fields) =>
  message({
    id,
    messageTimestamp: new Date(1700000000000 + seconds * 1000).toISOString(),
    ...fields,
  });
const storedPhoto = {
  mediaAvailable: true,
  mediaCount: 1,
  storedMediaCount: 1,
};
const albumPhoto = {
  ...storedPhoto,
  mediaGroupId: "confirmed",
  mediaGroupSource: "protocol_association",
};
const offer = offerPart("offer", 0, {
  textBody: "قاعدة ثلاجة عمودين بسعر 4000 ريال",
});

test("a closed offer detail can bridge an album; another product or question cannot", () => {
  for (const [textBody, expected] of [
    ["متوفر بالجملة", 1],
    ["ضمان سنة", 1],
    ["السعر 5000 ريال", 0],
    ["متوفر جهاز تبريد آخر", 0],
    ["متوفر؟", 0],
  ]) {
    const proposals = findWhatsAppProductBundleSuggestions([
      offer,
      offerPart("detail", 10, { textBody }),
      offerPart("photo", 30, albumPhoto),
    ]);
    const accepted = selectAutoAcceptableProductBundleSuggestions(proposals);
    assert.equal(accepted.length, expected, textBody);
    if (expected) assert.equal(accepted[0].candidateMessageId, "photo");
  }
});

test("a visual veto on any album sibling also stops the proximity worker", () => {
  const proposals = findWhatsAppProductBundleSuggestions(
    [offer, offerPart("p1", 20, albumPhoto), offerPart("p2", 21, albumPhoto)],
    undefined,
    new Set(["p2"]),
  );
  assert.equal(proposals.get("offer")[0].evidence.note, "vision_conflict");
  assert.deepEqual(selectAutoAcceptableProductBundleSuggestions(proposals), []);
});

test("five loose photos followed by a description form a reviewable star, not a chain", () => {
  const photos = Array.from({ length: 5 }, (_, i) =>
    offerPart(`p${i}`, i - 7, storedPhoto),
  );
  const proposals = findWhatsAppProductBundleSuggestions([offer, ...photos]);
  assert.deepEqual([...proposals.keys()], ["offer"]);
  assert.deepEqual(
    proposals
      .get("offer")
      .map((s) => s.candidateMessageId)
      .sort(),
    photos.map((m) => m.id),
  );
  assert.deepEqual(selectAutoAcceptableProductBundleSuggestions(proposals), []);
});

test("review score decays and only a matching identifier extends descriptive context", () => {
  const score = (s) =>
    findWhatsAppProductBundleSuggestions([
      offer,
      offerPart("photo", s, storedPhoto),
    ]).get("offer")[0].evidence.confidence;
  assert.ok(score(20) > score(120));
  assert.equal(
    findWhatsAppProductBundleSuggestions([
      offer,
      offerPart("photo", 500, storedPhoto),
    ]).size,
    0,
  );
  const followUp = (seconds, code) =>
    findWhatsAppProductBundleSuggestions([
      offerPart("first", 0, {
        textBody: "مشط كهربائي ماركة dSP موديل DSP-450 بقدرة 37 وات",
      }),
      offerPart("second", seconds, {
        textBody: `متوفر الآن بلون جديد كود ${code}`,
      }),
    ]);
  assert.equal(
    followUp(4000, "DSP-450").get("first")[0].evidence.autoAcceptable,
    false,
  );
  assert.equal(followUp(4000, "DSP-451").size, 0);
  assert.equal(followUp(7201, "DSP-450").size, 0);
});

test("Yemeni price corrections block auto-linking across number and currency spellings", async () => {
  const { conflictingOfferPrices } =
    await import("./whatsapp-association-suggestions.ts");
  for (const price of [
    "4000 YER",
    "٤٠٠٠ ر.ي",
    "٤٬٠٠٠ ريال يمني",
    "4 ألف",
    "4000 يمني",
    "4000 yer",
  ]) {
    assert.equal(
      conflictingOfferPrices([price, "السعر 5000 ريال"]),
      true,
      price,
    );
    assert.equal(
      conflictingOfferPrices([price, "السعر 4000 ريال"]),
      false,
      price,
    );
    const rows = [
      message({ id: "a", textBody: `قاعدة ثلاجة عمودين بسعر ${price}` }),
      message({ id: "b", textBody: "السعر 5000 ريال" }),
      message({
        id: "c",
        mediaAvailable: true,
        mediaCount: 1,
        mediaGroupId: "alb",
        mediaGroupSource: "protocol_association",
      }),
    ];
    assert.equal(
      selectAutoAcceptableProductBundleSuggestions(
        findWhatsAppProductBundleSuggestions(rows),
      ).length,
      0,
    );
  }
  assert.equal(conflictingOfferPrices(["4000 YER", "السعر 25 SAR"]), false);
});

test("twenty loose images stay review-only and bounded under one ad in either order", () => {
  const photos = Array.from({ length: 20 }, (_, i) =>
    message({ id: `img-${i}`, mediaAvailable: true, mediaCount: 1 }),
  );
  for (const id of ["a", "z"]) {
    const results = findWhatsAppProductBundleSuggestions([
      ...photos,
      message({ id, textBody: "قاعدة ثلاجة عمودين بسعر 4000 ريال" }),
    ]);
    assert.equal(
      results.get(id).length,
      1 + MAX_TEXT_ANCHORED_AMBIGUOUS_MEDIA_PER_RUN,
    );
    assert.equal(
      selectAutoAcceptableProductBundleSuggestions(results).length,
      0,
    );
  }
});

test("a same-supplier reply cannot override conflicting offer data", () => {
  for (const caption of [
    "حذاء رياضي أديداس مقاس 42 السعر 15000 ريال",
    "هاتف سامسونج Galaxy A35 السعر 95000 ريال",
    "السعر ٨٥٠٠ ريال",
  ]) {
    const source = {
      ...offer,
      remoteMessageId: "origin",
      textBody: "هاتف سامسونج Galaxy A55 ذاكرة 256 جيجا السعر 95000 ريال",
    };
    const reply = offerPart("photo", 5, {
      ...storedPhoto,
      replyToRemoteId: "origin",
      caption,
    });
    const item = findWhatsAppProductBundleSuggestions([source, reply]).get(
      "offer",
    )[0];
    assert.equal(item.evidence.autoAcceptable, false);
    assert.ok(item.evidence.note);
  }
});

test("specifications and ambiguous numbers cannot contradict an explicit model", () => {
  for (const value of [
    "6800 RPM",
    "٦٨٠٠ دورة",
    "IPX5",
    "90MIN",
    "2026",
    "600mAh",
    "6800",
    "1500 واط",
    "20×30 سم",
  ]) {
    assert.equal(
      hasConflictingProductModels(value, "DSP موديل 60823"),
      false,
      value,
    );
  }
  assert.equal(
    hasConflictingProductModels("DSP موديل ٦٠٨٢٤", "DSP موديل 60823"),
    true,
  );
  assert.equal(hasConflictingProductModels("SK-7020", "SK-7021"), true);
  assert.equal(hasConflictingProductModels("SK-7020", "SK7020"), false);
  assert.equal(hasConflictingProductModels("DSP 2026", "DSP 60823"), false);
});

test("a supplier correction points to one clear offer for review only", () => {
  const ad = message({
    id: "ad",
    textBody: "شريط لاصق شفاف قوي السعر 900 ريال",
  });
  const correction = message({
    id: "price",
    textBody: "تعديل السعر الأصلي ب1000 العادي 700",
    messageTimestamp: "2026-12-08T10:00:20Z",
  });
  const matches = findWhatsAppProductBundleSuggestions([ad, correction]);
  assert.equal(matches.get("ad")?.[0].evidence.note, "price_conflict");
  assert.deepEqual(selectAutoAcceptableProductBundleSuggestions(matches), []);
  assert.equal(
    findWhatsAppProductBundleSuggestions([
      ad,
      { ...correction, senderId: "967770000002@s.whatsapp.net" },
    ]).size,
    0,
  );
});

test("SHEIN prices do not contradict printed clothing SKU B536", () => {
  assert.equal(
    hasConflictingProductModels(
      "M XL B536",
      "فستان سهره مخمل SHEIN المقاسات في الصوره\nالسعر 3000\n9000 جنوبي\n21 ريال سعودي",
    ),
    false,
  );
});

test("missing declared attachments block proximity even without vision and cannot be filled by another group", () => {
  const first = offerPart("p1", 20, {
    ...albumPhoto,
    mediaGroupExpectedCount: 2,
  });
  const other = offerPart("p2", 21, { ...albumPhoto, groupId: "different" });
  const partial = findWhatsAppProductBundleSuggestions([offer, first, other]);
  assert.equal(partial.get("offer")[0].evidence.note, "incomplete_album");
  assert.deepEqual(selectAutoAcceptableProductBundleSuggestions(partial), []);
  const complete = findWhatsAppProductBundleSuggestions([
    offer,
    first,
    offerPart("p2", 21, albumPhoto),
  ]);
  assert.equal(
    selectAutoAcceptableProductBundleSuggestions(complete).length,
    1,
  );
});

test("skipped videos satisfy album arrival when video sync is disabled, while pending or failed videos still block", () => {
  const photo = offerPart("p1", 10, {
    ...albumPhoto,
    mediaGroupExpectedCount: 2,
  });
  const skippedVideo = offerPart("v1", 11, {
    ...albumPhoto,
    mediaAvailable: false,
    mediaCount: 0,
    storedMediaCount: 0,
    messageType: "videoMessage",
    mediaDownloadStatus: "not_required",
  });
  assert.equal(incompleteWhatsAppAlbumMembers([photo, skippedVideo]).size, 0);
  const autoLinks = selectAutoAcceptableProductBundleSuggestions(
    findWhatsAppProductBundleSuggestions([offer, photo, skippedVideo]),
  );
  assert.equal(autoLinks.length, 1);

  for (const status of ["pending", "failed"]) {
    const blocked = incompleteWhatsAppAlbumMembers([
      photo,
      { ...skippedVideo, mediaDownloadStatus: status },
    ]);
    assert.equal(
      blocked.has("p1"),
      true,
      `${status} video must keep album incomplete`,
    );
  }
});

test("visionMatch ranks strictly above proximity and productName in reason strength", () => {
  assert.ok(
    whatsAppBundleReasonStrength(WHATSAPP_BUNDLE_REASON.reply) >
      whatsAppBundleReasonStrength(
        WHATSAPP_BUNDLE_REASON.unambiguousProductAlbum,
      ),
  );
  assert.ok(
    whatsAppBundleReasonStrength(
      WHATSAPP_BUNDLE_REASON.unambiguousProductAlbum,
    ) > whatsAppBundleReasonStrength(WHATSAPP_BUNDLE_REASON.visionMatch),
  );
  assert.ok(
    whatsAppBundleReasonStrength(WHATSAPP_BUNDLE_REASON.visionMatch) >
      whatsAppBundleReasonStrength(WHATSAPP_BUNDLE_REASON.productName),
  );
  assert.ok(
    whatsAppBundleReasonStrength(WHATSAPP_BUNDLE_REASON.productName) >
      whatsAppBundleReasonStrength(WHATSAPP_BUNDLE_REASON.mediaAfterProduct),
  );
});

test("ten-second proximity fallback caps non-reply candidates per message while keeping explicit replies", () => {
  const anchor = message({
    id: "txt",
    textBody: "طقم أواني ستانلس 12 قطعة بسعر 18000 ريال",
  });
  const photos = Array.from({ length: 12 }, (_, i) =>
    message({
      id: `p-${i}`,
      mediaAvailable: true,
      mediaCount: 1,
      messageTimestamp: `2026-12-08T10:00:0${Math.min(i, 9)}.000Z`,
      createdAt: `2026-12-08T10:00:0${Math.min(i, 9)}.000Z`,
    }),
  );
  const replyPhoto = message({
    id: "p-reply",
    mediaAvailable: true,
    mediaCount: 1,
    replyToRemoteId: "remote-txt",
    messageTimestamp: "2026-12-08T10:00:09.500Z",
    createdAt: "2026-12-08T10:00:09.500Z",
  });
  const items = findWhatsAppAssociationSuggestions([
    anchor,
    ...photos,
    replyPhoto,
  ]).get("txt");
  assert.equal(items.length, MAX_PROXIMITY_FALLBACK_CANDIDATES_PER_MESSAGE + 1);
  assert.ok(items.some((item) => item.candidateMessageId === "p-reply"));
});

test("ambiguousName ignores single generic shared tokens and caps matches per message", () => {
  const ads = Array.from({ length: 8 }, (_, i) =>
    message({
      id: `ad-${i}`,
      textBody: `مضخة برونزية غاطسة إصدار ${i + 1} بسعر ${5000 + i * 100} ريال`,
      messageTimestamp: `2026-12-08T10:0${i}:00.000Z`,
      createdAt: `2026-12-08T10:0${i}:00.000Z`,
    }),
  );
  const followUp = message({
    id: "fu",
    caption: "مضخة برونزية غاطسة",
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
    messageTimestamp: "2026-12-08T10:08:30.000Z",
    createdAt: "2026-12-08T10:08:30.000Z",
  });
  const results = findWhatsAppProductBundleSuggestions([...ads, followUp]);
  const ambiguous = [...results.values()]
    .flat()
    .filter(
      (item) =>
        item.candidateMessageId === "fu" &&
        item.reason === WHATSAPP_BUNDLE_REASON.ambiguousName,
    );
  assert.ok(
    ambiguous.length > 0 &&
      ambiguous.length <= MAX_AMBIGUOUS_NAME_SUGGESTIONS_PER_MESSAGE,
  );

  const singleWordAds = [
    message({ id: "s1", textBody: "ثلاجة منزلية بابين 90000 ريال" }),
    message({
      id: "s2",
      textBody: "ثلاجة رحلات صغيرة 25000 ريال",
      messageTimestamp: "2026-12-08T10:01:00.000Z",
      createdAt: "2026-12-08T10:01:00.000Z",
    }),
    message({
      id: "s3",
      textBody: "ثلاجة ممتازة",
      mediaAvailable: true,
      mediaCount: 1,
      messageTimestamp: "2026-12-08T10:02:00.000Z",
      createdAt: "2026-12-08T10:02:00.000Z",
    }),
  ];
  const singleTokenResults =
    findWhatsAppProductBundleSuggestions(singleWordAds);
  const singleAmbiguous = [...singleTokenResults.values()]
    .flat()
    .filter(
      (item) =>
        item.candidateMessageId === "s3" &&
        item.reason === WHATSAPP_BUNDLE_REASON.ambiguousName,
    );
  assert.equal(singleAmbiguous.length, 0);
});

test("isOfferDetail accepts conservative closed forms with diacritics, tatweel, emoji, and edge punctuation", async () => {
  const { isOfferDetail } =
    await import("./whatsapp-association-suggestions.ts");
  const cases = [
    // Availability
    "متوفر",
    "متوفرة",
    "متوفر بالجملة",
    "متوفر بالجملة والقطاعي",
    "متوفر بالتجزئة",
    "متوفر الآن",
    "متوفر حالياً",
    "متوفر تسليم فوري",
    "متوفر بكمية محدودة",
    "الكمية محدودة",
    "متاح لدينا",
    "موجود في المخزن",
    "Available now",
    "in stock",
    // Warranty
    "ضمان سنة",
    "ضمان سنة وكالة",
    "ضمان 6 أشهر",
    "ضمان 12 شهر رسمي",
    "ضمان سنتين",
    "ضمان فحص",
    "مع ضمان تشغيل",
    "1 year warranty",
    "warranty 6 months",
    // Price
    "السعر: 5000 ريال",
    "السعر 15,000 ريال يمني فقط",
    "بسعر 2500 ريال",
    "سعر الحبة 150 ريال سعودي",
    "سعر الجملة 25 دولار",
    "السعر الجديد 12000",
    "السعر ٥٠٠٠ ريال",
    "2500 ريال",
    "150 SAR",
    "$25",
    "25$",
    "5 ألف ريال",
    // Common colors
    "اللون أسود",
    "باللون الأبيض",
    "متوفر باللون الأزرق",
    "الألوان: أسود، أبيض، رمادي",
    "الألوان المتوفرة: وردي وبني وبنفسجي",
    "ألوان: برتقالي / ذهبي / فضي / تيتانيوم",
    "متوفر بجميع الألوان",
    "كل الألوان",
    "Colors: black, white, blue",
    // Diacritics, tatweel, formatting, emoji, edge punctuation
    "مُتَوَفِّرٌ بِالجُملَة",
    "ســـعر 150 دولار",
    "*متوفر الآن* 🔥✨",
    "— «السعر: 3,500 ريال!» —",
  ];
  for (const textBody of cases) {
    assert.equal(
      isOfferDetail(message({ id: `ok-${textBody}`, textBody })),
      true,
      `expected isOfferDetail=true for ${JSON.stringify(textBody)}`,
    );
  }
});

test("isOfferDetail rejects open sentences, product names/models, phone numbers, plain numbers, links, multiline, media, replies, and overly long text", async () => {
  const { isOfferDetail } =
    await import("./whatsapp-association-suggestions.ts");
  const rejected = [
    "",
    "   ",
    // Plain numbers (could be model/code)
    "2500",
    "15",
    "2026",
    // Phone numbers (local, international, spaced, zero-prefixed)
    "771234567",
    "+967 771 234 567",
    "00967771234567",
    "0501234567",
    "السعر 771234567",
    "السعر 0501234567",
    // Links & handles
    "https://wa.me/967771234567",
    "wa.me/967771234567",
    "تواصل @shop",
    // Open sentences / cross-product bridges / product names & models
    "متوفر آيفون 15 برو ماكس",
    "متوفر أيضاً شاحن سامسونج",
    "متوفر لدينا ثلاجة رحلات جديدة",
    "ضمان على شاشة سامسونج S24",
    "سعر سماعة ايربودز 5000 ريال",
    "اللون أسود لهاتف شاومي نوت 13",
    "أسود",
    "المنتج الأول انتهى وهذا الثاني",
    "متوفر ولكن بموديل مختلف تماماً عن السابق",
    // Multiline
    "السعر 5000 ريال\nمتوفر الآن",
    // Too long (> 60 chars)
    "الألوان المتوفرة: أبيض، أسود، أحمر، أزرق، أخضر، أصفر، رمادي، بنفسجي، برتقالي",
    // Question / not a detail
    "متوفر؟",
    "السعر 5000 ريال؟",
    "كم السعر؟",
    "هل متوفر؟",
  ];
  for (const textBody of rejected) {
    assert.equal(
      isOfferDetail(message({ id: `no-${textBody.slice(0, 12)}`, textBody })),
      false,
      `expected isOfferDetail=false for ${JSON.stringify(textBody)}`,
    );
  }
  // Media, pending media, and replies are always rejected.
  assert.equal(
    isOfferDetail(
      message({ id: "m-media", textBody: "متوفر الآن", mediaAvailable: true }),
    ),
    false,
  );
  assert.equal(
    isOfferDetail(
      message({
        id: "m-pending",
        textBody: "متوفر الآن",
        pendingMediaCount: 1,
      }),
    ),
    false,
  );
  assert.equal(
    isOfferDetail(
      message({
        id: "m-reply",
        textBody: "متوفر الآن",
        replyToRemoteId: "OTHER_1",
      }),
    ),
    false,
  );
});

test("M4-1: isOfferDetail rejects formatted phone numbers, zero/malformed amounts, and zero warranties while preserving valid Latin and Arabic prices", async () => {
  const { isOfferDetail } =
    await import("./whatsapp-association-suggestions.ts");
  const rejected = [
    // Phone numbers (dot/comma/dash/space/parens/international/Arabic-Indic)
    "771.234.567",
    "السعر 771.234.567",
    "771,234,567 ريال",
    "price 771.234.567",
    "price 771,234,567",
    "771-234-567",
    "771 234 567",
    "050.123.4567",
    "السعر 050.123.4567",
    "050-123-4567",
    "price 050-123-4567",
    "(050) 123-4567",
    "00967 771 234 567",
    "+967-771-234-567",
    "967.771.234.567",
    "01-234-567",
    "010 1234 5678",
    "السعر 771.234.56",
    "12,345,678 ريال",
    "٧٧١.٢٣٤.٥٦٧ ريال",
    "السعر ٧٧١٬٢٣٤٬٥٦٧",
    // Zero and malformed amounts
    "0.00",
    "السعر 0.00",
    "السعر 0.0",
    "السعر 0,00",
    "$0.00",
    "0 ريال",
    "السعر ٠٫٠٠",
    "1,2,3",
    "السعر 1,2,3",
    "1.2.3 ريال",
    "1,23 ريال",
    "1،234,567 ريال",
    "السعر 0500 ريال",
    // Zero warranty durations
    "ضمان 0 أشهر",
    "ضمان 00 يوم",
    "ضمان 0 سنة",
    "0 months warranty",
    "warranty 0 years",
    // Bare numbers without price label or currency
    "3,500",
    "1,250,000",
    "25.50",
    "٢٥٠٠",
  ];
  for (const textBody of rejected) {
    assert.equal(
      isOfferDetail(message({ id: `m4-no-${textBody}`, textBody })),
      false,
      `expected isOfferDetail=false for ${JSON.stringify(textBody)}`,
    );
  }

  const accepted = [
    "2500 ريال",
    "3,500 ريال",
    "$25",
    "$25.99",
    "$0.50",
    "25.00 ريال",
    "1,250.50 ريال",
    "1,500,000 ريال",
    "1,500,000.50 ريال",
    "4.500 ريال",
    "price 3,500 SAR",
    "السعر 15,000 ريال",
    "السعر 0.75 دولار",
    // Arabic-Indic digits and separators
    "٢٥٠٠ ريال",
    "٣٬٥٠٠ ريال",
    "١٥،٠٠٠ ريال",
    "٢٥٫٥٠ دولار",
    "السعر ٠٫٥٠ دولار",
    "١٬٢٥٠٬٠٠٠ ريال",
    "السعر ٥٠٠٠ ريال سعودي",
    // Positive warranty
    "ضمان 1 شهر",
    "ضمان 6 أشهر",
    "warranty 12 months",
  ];
  for (const textBody of accepted) {
    assert.equal(
      isOfferDetail(message({ id: `m4-ok-${textBody}`, textBody })),
      true,
      `expected isOfferDetail=true for ${JSON.stringify(textBody)}`,
    );
  }
});

test("content occurrences auto-join: a re-posted offer does not spawn a competing suggestion", async () => {
  const { computeWhatsAppContentKey } = await import(
    "./whatsapp-content-identity.ts"
  );
  const offerText = "قاعدة ثلاجة عمودين بسعر 4000 ريال";
  const textKey = computeWhatsAppContentKey({ text: offerText });
  const photoKeyA = computeWhatsAppContentKey({
    imageSha256s: ["a".repeat(64)],
  });
  const photo = (id, seconds, groupId, key) =>
    offerPart(id, seconds, {
      ...albumPhoto,
      mediaGroupId: groupId,
      contentKey: key,
      imageSha256s: [key === photoKeyA ? "a".repeat(64) : "b".repeat(64)],
    });
  const repostedOffer = offerPart("offer2", 3600, {
    textBody: offerText,
    contentKey: textKey,
  });
  const first = offerPart("offer", 0, {
    textBody: offerText,
    contentKey: textKey,
  });

  const proposals = findWhatsAppProductBundleSuggestions([
    first,
    photo("photo1", 30, "album-a", photoKeyA),
    repostedOffer,
    photo("photo2", 3630, "album-b", photoKeyA),
  ]);
  const firstItems = proposals.get("offer") ?? [];
  assert.ok(
    firstItems.some((s) => s.candidateMessageId === "photo1"),
    "the anchor offer must keep its suggestion",
  );
  const annotated = firstItems.find((s) => s.candidateMessageId === "photo1");
  assert.equal(annotated.evidence.sourceOccurrences, 2);
  assert.equal(annotated.evidence.candidateOccurrences, 2);
  const repostItems = proposals.get("offer2") ?? [];
  assert.equal(
    repostItems.some((s) => s.candidateMessageId === "photo2"),
    false,
    "the re-post must not compete with the anchor for the same photos",
  );
});

test("content occurrences: same words with genuinely new photos stay reviewable", async () => {
  const { computeWhatsAppContentKey } = await import(
    "./whatsapp-content-identity.ts"
  );
  const offerText = "قاعدة ثلاجة عمودين بسعر 4000 ريال";
  const textKey = computeWhatsAppContentKey({ text: offerText });
  const photoKeyA = computeWhatsAppContentKey({
    imageSha256s: ["a".repeat(64)],
  });
  const photoKeyB = computeWhatsAppContentKey({
    imageSha256s: ["b".repeat(64)],
  });
  const photo = (id, seconds, groupId, key, sha) =>
    offerPart(id, seconds, {
      ...albumPhoto,
      mediaGroupId: groupId,
      contentKey: key,
      imageSha256s: [sha],
    });
  const proposals = findWhatsAppProductBundleSuggestions([
    offerPart("offer", 0, { textBody: offerText, contentKey: textKey }),
    photo("photo1", 30, "album-a", photoKeyA, "a".repeat(64)),
    offerPart("offer2", 3600, { textBody: offerText, contentKey: textKey }),
    photo("photo2", 3630, "album-b", photoKeyB, "b".repeat(64)),
  ]);
  const repostItems = proposals.get("offer2") ?? [];
  assert.ok(
    repostItems.some((s) => s.candidateMessageId === "photo2"),
    "new photos under a repeated caption are new content and must be kept",
  );
});
