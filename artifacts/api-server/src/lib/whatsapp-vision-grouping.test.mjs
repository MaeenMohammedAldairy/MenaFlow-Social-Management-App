import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { lightStemArabic } from "./arabic-text.ts";
import {
  imageFingerprintKey,
  normalizeWhatsAppImageFingerprints,
  parseStoredWhatsAppImageFingerprint,
  visionGroupingMode,
  WHATSAPP_IMAGE_FINGERPRINT_PROMPT_VERSION,
} from "./whatsapp-image-fingerprint.ts";
import {
  buildVisionMatchInputs,
  groupVisionMatchDecisions,
  shadowVisionRank,
  matchWhatsAppImagesToTexts,
  visionLinkBlockReason,
  visionReviewSuggestions,
} from "./whatsapp-vision-matching.ts";
import {
  selectAutoAcceptableProductBundleSuggestions,
  WHATSAPP_BUNDLE_REASON,
} from "./whatsapp-association-suggestions.ts";

// ---------------------------------------------------------------------------
// The merchant's own batch: five ads and eight photos, grouped by hand. The
// photos are described here as they were read off the files, so the matcher is
// tested against the decision the merchant made, not against a model's mood.
// ---------------------------------------------------------------------------

const brush = `*🌹مشط كهربائي ماركة dSP مع علبه زيت الاصلي على ضمان*🤩👍🏻

*-- يعمل على الطاقه والكهرباء بقدرة  37 وات  ودرجة حرارة 450f*

*-- يعمل على تسريح الشعر وتنعيمه خصوصا الشعر المجعد والمتشابك*👍🏻

*-- درجة الحرارة 450 تعمل على تنعيم الشعر بشكل ممتاز *

*-- مشط خفيف الوزن وسهل الاستخدام يسخن بسرعةوخلال  30 ثانيه ويقوم بالفصل بشكل تلقائي عند وصول الحرارة 450 درجة*

*-- ياتي بجانب المشط هدية وهي عباره عن  سيروم شعر من ماركة dSP الذي يستخدم بعد تمشيط الشعر حيث يقوم السيروم  حماية الشعر من التقصفمن خلال تقوية الشعيرات وتعزيز قوة الجذور*

*➖موضح اكثر عن المنتج اسفل الفيديو👇🏻*

*فقط ب 6300 ريااال*🤩

*فقط ب 45 ريال سعودي*🤩`;

const containers = `طقم حافظات طعام حرارية للاحتفاظ بالاطعمة الساخنة 3 حبات من الاستنالس استيل♨️

حافظات طعام هندي مصنوعة من الاستالس استيل غير قابل لصدا

➖ ذات جودة عالية جدا و صناعة هندية ممتازة وصحية 100%

➖ غطاء محكم الاغلاق يتم إغلاق الغطاء بسهولة وأمان بنظام قفل فريد😉

➖ طقم 3 حبات مميزة متوفر بمقاسات مختلفة تناسب إحتياجاتك اليومية تتكون من طبقتين من الإستانلس إستيل غير ممغنط

➖ يأتي مع طبقة عازلة للحرارة من الاستانلس استيل المقاوم للصدا و الذحل يحفظ طعامك آمن وصحي غير ملوث بالميكروبات و البكتيريا😍

*➖يتكون الطقم من 3 حافظات حسب المقاسات :--

*--الحجم الصغير:- (1000 ملي )

*-- الحجم الوسط :- (1500 ملي)

*-- الحجم الكبير :-  (  2500 ملي )

*السعر للطقم كامل 3 حبات  6500يال فقط🔥*

بالسعودي 47`;

const kitchen = `*🔶عروضاااات خااااااصه*😇👇🏻

*🌹سهلنا لكل من يرغب في الزواج بتاثيث مطبخ متكامل👰🏼👰🏻‍♀️👨🏻‍⚖️🤵‍♂️*

🥳🥳🥳🥳🥳🥳🥳🥳🥳🥳

*🔹عرض مكون من 19 صنف متعدد ومكتمل*👇🏻🤩

*--تنور  وسط نوعيه ممتاز مضمون ومجرب لدينا*

*--عصاره كهرباء اقتصادي في الكهرباء وتشتغل على محول طاقه شمسيه قلصين مكينه نحاس*

*--شوله غاز 3عيون نوع ممتاز ومضمون ماتصدي اقتصادي في استهلاك الغاز*

*-- طقم قدور معدن مكون من 5 مقاسات مختلفه نوعيه ممتاز بقاسات مناسبه*

*--سله حضروات مدور مكون من اربعه دور*

*--طقم بالدي مع المغرق بلون موحد بمنظر جميل*

*--طاوه دباخه تيفال حجم متوسط*

*--عصاره سحاوق ومكسرات بلاستيك*

*--ثلاجه شاهي ابو قلص نوع رسمي مضمون من التبريد*

*--6 قلاصات شاهي نوع رسمي بحجم مناسب لمنزلك*

*--6كاسات عصير نوع ممتاز*

*--صحن تقديم الكاسات ملامين*

*--جاك عصير بلاستيك مع 6كاسات بلاستيك*

*--15صحون ميلامين بأشكال مختلفه*

*--طقم علب بهارات مكون من 6 حبات مع الملاعق*

*--جزوه معدن حجم كبير*

*--ملعقه دباخه المنيوم*

*--2سكاكين تقطيع شرمه وساده*

*--6ملاعق اكل استيل  نوع ممتاز*

🎈🎈🎈🎈🎈🎈🎈🎈🎈

*الكل يعرض والاصناف متكامله*📸

*فقط ب 49000 ريااال*🔥😁

*السعر بالعمله السعودي 350 ريال*`;

const massager = `*توفر من جديد الاصلي احذروو التقليدددد😍🔥🔥🔥*

*: جهاز مساج ريلاكس اند تون للمساج وشد الترهلات والتخسيس Relax Tone Spin Body Massagerجهاز مساج Relax & Spin Tone مثالي للفخذين والأرداف والظهر والمعدة والذراعين والساقين.يوفر تدليكًا عميقًا تحت الجلد واحترافيًا مع تأثير إعادة التشكيل ، وذلك بفضل سرعة الاهتزاز العالية وحركاته الدورانية التي تخلق تقلصات عضلية شديدة 45 مرة في الثانية.*

*يساعد جهاز Pro Cellulite Massager أيضًا على تحسين الدورة الدموية وإزالة السموم ويساعد على تقليل ظهور السيلوليت بشكل أسرع بكثير من الطرق التقليدية.*

*كما أنه مثالي لتخفيف الألم وتخفيف التوتر - بضع دقائق فقط كل يوم في المنزل!*

*مع مدلك Relax & Spin Tone ، يمكنك الحصول على جسم منحوت بشكل مثالي في بضع دقائق فقط في اليوم! في المنزل ، أثناء مشاهدة التلفزيون ، والاستماع إلى الموسيقى أو عندما تحصل على قسط من الراحة لم تعد بحاجة إلى الذهاب إلى صالة الألعاب الرياضية أو المنتجع الصحي ستوفر الكثير من المال!*

*جهاز مساج الجسم Relax & Spin 

*يسمح الرأس الأملس بتدليك مريح لتقليل التوتر*

*السعر 5500 رياال *

*السعر ب العمله السعودي 40 ريااال`;

const threader = `*جديد وحصري لدينا فقط* 😎

*ضروريه في كل بيت اكيد كل واحد فينا قد مر بالموقف هاذا تدخيل الخيط للابره اليوم جبنا لكم الحل الامثل لهاذه المشكله* 😜

*اله الخياطه العجيبه والسريعه اله لتدخيل الخيط للابره* 🪡

*حلوه وجميله لكبار السن والذي لديهم ضعف في النظر وتساعد علئ العمل السريع سهله ومريحه* 😌

*لا حاجه للتركيز لثقب الابره مع الاله العجيبه* 👁️

*مصنوعه من البلاستيك القوي* 💪🏻

*هديه جميله للامهات* 🤭

*سيتم توضيح اكثر عن المنتج في الفيديو* 👇🏻

*فقط ب 300 ريال* 💃🏻`;

const baseTime = Date.parse("2026-12-02T10:00:00.000Z");
const at = (seconds) => baseTime + seconds * 1000;

const batchTexts = [
  { id: "brush", text: brush, timestampMs: at(0) },
  { id: "containers", text: containers, timestampMs: at(180) },
  { id: "kitchen", text: kitchen, timestampMs: at(360) },
  { id: "massager", text: massager, timestampMs: at(540) },
  { id: "threader", text: threader, timestampMs: at(720) },
];

const photo = (id, seconds, fingerprint) => ({
  id,
  timestampMs: at(seconds),
  fingerprint,
});

const batchImages = [
  photo("WA0029", 20, {
    brand: "dSP",
    model: null,
    visibleText: "dSP",
    category: "مشط كهربائي للشعر",
    colors: [],
    isLogoOnly: true,
    isProduct: true,
  }),
  photo("WA0031", 21, {
    brand: "dSP",
    model: "G-10028",
    visibleText: "dSP G-10028 Salon high heat 450°F Modell F-10028",
    category: "",
    colors: [],
    isLogoOnly: false,
    isProduct: true,
  }),
  photo("WA0064", 200, {
    brand: "ALMAEDA",
    model: null,
    visibleText:
      "طقم حافظات استيل حراريه 3 ALMAEDA حافظات حرارية ستانليس استيل المقاوم للصدأ 3 PC SET 1L 1.5L MADE IN INDIA",
    category: "حافظات طعام ستانلس",
    colors: [],
    isLogoOnly: false,
    isProduct: true,
  }),
  photo("WA0066", 560, {
    brand: null,
    model: null,
    visibleText:
      "جهاز تدليك العضلات متناسق كامل الجسم تحت الإبط الأكتاف البطن الأقدام",
    category: "جهاز مساج للجسم",
    colors: [],
    isLogoOnly: false,
    isProduct: true,
  }),
  photo("WA0067", 561, {
    brand: null,
    model: null,
    visibleText:
      "صورة تحدد نقاط المساج التي تساعد على ازالة العضلات والاسرخاء سرعات مختلفة يمكنك تحدي السرعة التي تناسبك قياس المنتج 27cm 18cm 11cm السوق المفتوح",
    category: "جهاز مساج للجسم",
    colors: [],
    isLogoOnly: false,
    isProduct: true,
  }),
  photo("WA0069", 562, {
    brand: "Alex First",
    model: null,
    visibleText:
      "Alex First ريلاكس اسبين اند تون يأتي مع 4 رؤوس ملحقات لتخفيف الجسم وبناء العضلات والاسرخاء تم تصميمه بشكل يناسب منحنيات الجسم",
    category: "جهاز مساج للجسم",
    colors: [],
    isLogoOnly: false,
    isProduct: true,
  }),
  photo("WA0070", 563, {
    brand: "Spin & Tone",
    model: null,
    visibleText:
      "ريلاكس اسبين اند تون Spin & Tone خصومات مساج القدمين مساج الأرداف اسفل الظهر مساج الذراعين مساج الكتف مساج البطن",
    category: "جهاز مساج للجسم",
    colors: [],
    isLogoOnly: false,
    isProduct: true,
  }),
  photo("WA0034", 900, {
    brand: null,
    model: null,
    visibleText: "42 inch 28 inch 14 inch",
    category: "خزانة ملابس اطفال",
    colors: [],
    isLogoOnly: false,
    isProduct: true,
  }),
];

const decisionFor = (decisions, imageId) => {
  const decision = decisions.find((item) => item.imageId === imageId);
  assert.ok(decision, `no decision for ${imageId}`);
  return decision;
};

test("the batch: every ad photo is linked to its own ad and to nothing else", () => {
  const decisions = matchWhatsAppImagesToTexts(batchTexts, batchImages);
  const expected = {
    WA0029: "brush",
    WA0031: "brush",
    WA0064: "containers",
    WA0066: "massager",
    WA0067: "massager",
    WA0069: "massager",
    WA0070: "massager",
  };
  for (const [imageId, textId] of Object.entries(expected)) {
    const decision = decisionFor(decisions, imageId);
    assert.equal(
      decision.textId,
      textId,
      `${imageId} should belong to ${textId}`,
    );
    // WA0031 has a printed brand but no category or model in common with the ad.
    assert.equal(
      decision.decision,
      imageId === "WA0031" ? "review" : "auto",
      imageId,
    );
  }
  // The two ads without a photo of their own are never given one.
  const linkedTexts = new Set(
    decisions
      .filter((item) => item.decision !== "orphan")
      .map((item) => item.textId),
  );
  assert.ok(!linkedTexts.has("kitchen"));
  assert.ok(!linkedTexts.has("threader"));
});

test("the batch: the wardrobe photo matches no ad and is left alone", () => {
  const decision = decisionFor(
    matchWhatsAppImagesToTexts(batchTexts, batchImages),
    "WA0034",
  );
  assert.equal(decision.decision, "orphan");
  assert.equal(decision.textId, null, "an orphan is offered to nobody");
  assert.equal(decision.score, 0.5, "only the clock speaks for it");
});

test("the batch: a brand the ad does not name is linked with the difference noted", () => {
  const decision = decisionFor(
    matchWhatsAppImagesToTexts(batchTexts, batchImages),
    "WA0069",
  );
  assert.equal(decision.decision, "auto");
  assert.equal(decision.note, "brand_not_in_text");
  assert.equal(
    decisionFor(matchWhatsAppImagesToTexts(batchTexts, batchImages), "WA0070")
      .note,
    null,
  );
});

test("a screenshot or price list is never linked to an ad", () => {
  const decisions = matchWhatsAppImagesToTexts(batchTexts, [
    photo("shot", 30, {
      brand: "dSP",
      model: null,
      visibleText: "dSP",
      category: "محادثة",
      colors: [],
      isLogoOnly: false,
      isProduct: false,
    }),
  ]);
  assert.equal(decisions[0].decision, "orphan");
  assert.equal(decisions[0].note, "not_product");
  assert.equal(decisions[0].textId, null);
  assert.equal(decisions[0].closestTextId, null);
});

test("one ordinary word in common is a question for the merchant, not a link", () => {
  const decisions = matchWhatsAppImagesToTexts(
    [{ id: "ad", text: "خلاط كهربائي منزلي بسعة 2 لتر", timestampMs: at(0) }],
    [
      photo("p", 20, {
        brand: null,
        model: null,
        visibleText: "كهربائي",
        category: "جهاز",
        colors: [],
        isLogoOnly: false,
        isProduct: true,
      }),
    ],
  );
  assert.equal(decisions[0].decision, "review");
  assert.equal(decisions[0].lexical, 1);
});

test("a brand plus a matching category can support auto-linking", () => {
  const decisions = matchWhatsAppImagesToTexts(
    [{ id: "ad", text: "شاحن dSP سريع للسيارة", timestampMs: at(0) }],
    [
      photo("p", 20, {
        brand: "dSP",
        model: null,
        visibleText: "dSP",
        category: "شاحن سيارة",
        colors: [],
        isLogoOnly: false,
        isProduct: true,
      }),
    ],
  );
  assert.equal(decisions[0].decision, "auto");
  assert.equal(decisions[0].identity, 3);
});

test("two ads of the same brand are not told apart by the brand alone", () => {
  const decisions = matchWhatsAppImagesToTexts(
    [
      { id: "first", text: "شاحن dSP للسيارة", timestampMs: at(0) },
      { id: "second", text: "سماعة dSP لاسلكية", timestampMs: at(180) },
    ],
    [
      photo("p", 200, {
        brand: "dSP",
        model: null,
        visibleText: "dSP",
        category: "ملحقات",
        colors: [],
        isLogoOnly: false,
        isProduct: true,
      }),
    ],
  );
  assert.equal(decisions[0].decision, "review");
  assert.equal(decisions[0].score, decisions[0].runnerUpScore);
});

test("the clock alone never links a photo", () => {
  const decisions = matchWhatsAppImagesToTexts(
    [{ id: "ad", text: "مشط حراري للشعر الجاف", timestampMs: at(0) }],
    [
      photo("p", 20, {
        brand: null,
        model: null,
        visibleText: "",
        category: "",
        colors: [],
        isLogoOnly: false,
        isProduct: true,
      }),
    ],
  );
  assert.equal(decisions[0].decision, "orphan");
  assert.equal(decisions[0].score, 0.5);
});

test("a word two ads share is batch vocabulary, not evidence", () => {
  const decisions = matchWhatsAppImagesToTexts(
    [
      { id: "first", text: "حذاء جبلي مريح للمشي", timestampMs: at(0) },
      { id: "second", text: "حقيبة جبلي متينة للسفر", timestampMs: at(180) },
    ],
    [
      photo("p", 200, {
        brand: null,
        model: null,
        visibleText: "جبلي",
        category: "مستلزمات",
        colors: [],
        isLogoOnly: false,
        isProduct: true,
      }),
    ],
  );
  assert.equal(decisions[0].decision, "orphan");
});

test("vision grouping needs no configuration, and two flags can still change it", () => {
  // No environment variable at all: grouping is part of the product.
  assert.equal(visionGroupingMode({}), "live");
  assert.equal(
    visionGroupingMode({ WHATSAPP_VISION_GROUPING_ENABLED: "true" }),
    "live",
  );
  assert.equal(
    visionGroupingMode({ WHATSAPP_VISION_GROUPING_ENABLED: "false" }),
    "off",
  );
  assert.equal(
    visionGroupingMode({ WHATSAPP_VISION_GROUPING_ENABLED: "0" }),
    "off",
  );
  assert.equal(
    visionGroupingMode({ WHATSAPP_VISION_GROUPING_ENABLED: "no" }),
    "off",
  );
  assert.equal(
    visionGroupingMode({ WHATSAPP_VISION_GROUPING_SHADOW: "yes" }),
    "shadow",
  );
  assert.equal(
    visionGroupingMode({
      WHATSAPP_VISION_GROUPING_ENABLED: "false",
      WHATSAPP_VISION_GROUPING_SHADOW: "true",
    }),
    "shadow",
    "a dry run never depends on the other flag",
  );
});

test("a model answer becomes one fingerprint per image, in the order sent", () => {
  const content =
    "```json\n" +
    JSON.stringify({
      images: [
        {
          index: 1,
          brand: "  dSP  ",
          model: null,
          visibleText: "G-10028",
          category: "مشط",
          colors: ["اسود", "اسود"],
          isLogoOnly: false,
          isProduct: true,
        },
        {
          index: 0,
          brand: null,
          model: null,
          visibleText: "",
          category: "شعار",
          colors: [],
          isLogoOnly: true,
        },
      ],
    }) +
    "\n```";
  const parsed = normalizeWhatsAppImageFingerprints(content, 2);
  assert.equal(parsed[0].isLogoOnly, true);
  assert.equal(parsed[0].isProduct, true, "a missing flag is not a refusal");
  assert.equal(parsed[1].brand, "dSP");
  assert.equal(parsed[1].model, null);
  assert.deepEqual(parsed[1].colors, ["اسود"]);
});

test("a partial or malformed answer never shifts a reading onto the wrong photo", () => {
  assert.deepEqual(normalizeWhatsAppImageFingerprints("not json", 2), [
    null,
    null,
  ]);
  assert.deepEqual(normalizeWhatsAppImageFingerprints("{}", 2), [null, null]);
  const partial = normalizeWhatsAppImageFingerprints(
    JSON.stringify({ images: [{ index: 1, visibleText: "الثانية" }] }),
    2,
  );
  assert.equal(partial[0], null);
  assert.equal(partial[1].visibleText, "الثانية");
  // An index the call never sent is dropped; an item without an index keeps
  // its position, which is the order the images were sent in.
  const outOfRange = normalizeWhatsAppImageFingerprints(
    JSON.stringify({
      images: [
        { index: 7, visibleText: "بعيدة" },
        { index: 0, visibleText: "اول" },
      ],
    }),
    2,
  );
  assert.equal(outOfRange[0].visibleText, "اول");
  assert.equal(outOfRange[1], null);
  assert.deepEqual(normalizeWhatsAppImageFingerprints("[]", 0), []);
});

test("a long transcription is kept, but bounded", () => {
  const [fingerprint] = normalizeWhatsAppImageFingerprints(
    JSON.stringify({
      images: [{ visibleText: "ا".repeat(900), category: "ب".repeat(80) }],
    }),
    1,
  );
  assert.equal(fingerprint.visibleText.length, 600);
  assert.equal(fingerprint.category.length, 40);
});

test("a stored row is read back as a fingerprint, and anything else is refused", () => {
  assert.equal(
    parseStoredWhatsAppImageFingerprint(["not", "an", "object"]),
    null,
  );
  assert.equal(parseStoredWhatsAppImageFingerprint(null), null);
  assert.deepEqual(
    parseStoredWhatsAppImageFingerprint({ brand: 42, visibleText: " نص " }),
    {
      brand: null,
      model: null,
      visibleText: "نص",
      category: "",
      colors: [],
      isLogoOnly: false,
      isProduct: true,
    },
  );
});

test("the fingerprint key is the stored content hash, or the bytes' own hash", () => {
  const buffer = Buffer.from("image-bytes");
  const hash = createHash("sha256").update(buffer).digest("hex");
  assert.equal(imageFingerprintKey(hash.toUpperCase(), buffer), hash);
  assert.equal(imageFingerprintKey("not-a-hash", buffer), hash);
  assert.equal(imageFingerprintKey(null, buffer), hash);
  assert.equal(imageFingerprintKey(null), null);
  assert.match(
    WHATSAPP_IMAGE_FINGERPRINT_PROMPT_VERSION,
    /^whatsapp-image-fingerprint-v\d+$/,
  );
});

test("lightStemArabic folds the endings two spellings disagree on", () => {
  assert.equal(lightStemArabic("حراريه"), "حرار");
  assert.equal(lightStemArabic("حراره"), "حرار");
  assert.equal(lightStemArabic("يدها"), "يد");
  assert.equal(lightStemArabic("شاي"), "شاي", "a short word is left alone");
  assert.equal(lightStemArabic("جهاز"), "جهاز");
});

test("an album is one unit: linked once, through its best-supported photo", () => {
  const decisions = matchWhatsAppImagesToTexts(batchTexts, batchImages);
  const messages = batchImages.map((image) => ({
    id: image.id,
    mediaGroupId: null,
    mediaGroupSource: null,
  }));
  const album = (id, albumId) => {
    const message = messages.find((item) => item.id === id);
    message.mediaGroupId = albumId;
    message.mediaGroupSource = "provider_album_container";
  };
  ["WA0066", "WA0067", "WA0069", "WA0070"].forEach((id) =>
    album(id, "album-massager"),
  );
  album("WA0064", "album-containers");
  // A photo of the containers album that is still downloading has no decision.
  messages.push({
    id: "WA0065",
    mediaGroupId: "album-containers",
    mediaGroupSource: "provider_album_container",
  });

  const groups = groupVisionMatchDecisions(decisions, messages);
  const massager = groups.find((group) => group.key === "album:album-massager");
  assert.deepEqual([...massager.memberIds].sort(), [
    "WA0066",
    "WA0067",
    "WA0069",
    "WA0070",
  ]);
  assert.equal(massager.decision.textId, "massager");
  assert.equal(massager.decision.decision, "auto");
  assert.equal(
    massager.imageId,
    "WA0070",
    "the link goes through the strongest photo",
  );
  const containers = groups.find(
    (group) => group.key === "album:album-containers",
  );
  assert.deepEqual([...containers.memberIds].sort(), ["WA0064", "WA0065"]);
  assert.equal(
    groups.filter((group) => group.key.startsWith("album:")).length,
    2,
  );
  assert.ok(
    groups.some((group) => group.key === "message:WA0029"),
    "a loose photo stays its own group",
  );
  assert.ok(groups.some((group) => group.key === "message:WA0034"));
});

test("a sure match is still not written over a reply, an existing link, or another ad", () => {
  const base = {
    textId: "ad",
    textRemoteMessageId: "r-ad",
    imageId: "p1",
    imageReplyToRemoteId: null,
    memberIds: ["p1"],
    edges: [],
    textIds: new Set(["ad", "other"]),
  };
  assert.equal(visionLinkBlockReason(base), null);
  assert.equal(
    visionLinkBlockReason({ ...base, imageReplyToRemoteId: "r-other" }),
    "reply",
  );
  assert.equal(
    visionLinkBlockReason({ ...base, imageReplyToRemoteId: "r-ad" }),
    null,
  );
  assert.equal(
    visionLinkBlockReason({
      ...base,
      memberIds: ["p1", "p2"],
      edges: [
        { leftMessageId: "ad", rightMessageId: "p2", decision: "accepted" },
      ],
    }),
    "already_linked",
  );
  assert.equal(
    visionLinkBlockReason({
      ...base,
      edges: [
        { leftMessageId: "other", rightMessageId: "p1", decision: "accepted" },
      ],
    }),
    "competing_text",
  );
  assert.equal(
    visionLinkBlockReason({
      ...base,
      edges: [
        { leftMessageId: "other", rightMessageId: "p1", decision: "rejected" },
      ],
    }),
    null,
    "a rejection is not a link",
  );
});

const suggestionMessage = (overrides = {}) => ({
  id: overrides.id ?? "message-1",
  remoteMessageId:
    overrides.remoteMessageId ?? `remote-${overrides.id ?? "message-1"}`,
  senderId: overrides.senderId ?? "seller-1",
  textBody: overrides.textBody ?? null,
  caption: overrides.caption ?? null,
  mediaAvailable: overrides.mediaAvailable ?? false,
  mediaGroupId: overrides.mediaGroupId ?? null,
  mediaGroupSource: overrides.mediaGroupSource ?? null,
  messageTimestamp: new Date(at(overrides.seconds ?? 0)).toISOString(),
  createdAt: new Date(at(overrides.seconds ?? 0)).toISOString(),
  replyToRemoteId: overrides.replyToRemoteId ?? null,
  mediaCount: overrides.mediaCount ?? 0,
  storedMediaCount: overrides.storedMediaCount,
  workspaceId: "ws-1",
  instanceName: "inst-1",
  groupId: "group-1",
  groupJid: "jid@g.us",
});

test("vision review groups become merchant suggestions, auto and orphan do not", () => {
  const text = suggestionMessage({
    id: "ad",
    textBody: "خلاط كهربائي منزلي بسعة 2 لتر",
    seconds: 0,
  });
  const image = suggestionMessage({
    id: "p",
    seconds: 20,
    storedMediaCount: 1,
    mediaCount: 1,
  });
  const messages = [text, image];
  const fingerprintRows = [
    {
      messageId: "p",
      fingerprint: {
        brand: null,
        model: null,
        visibleText: "كهربائي",
        category: "جهاز",
        colors: [],
        isLogoOnly: false,
        isProduct: true,
      },
    },
  ];
  const { texts, images } = buildVisionMatchInputs(messages, fingerprintRows);
  assert.equal(texts.length, 1);
  assert.equal(images.length, 1);
  const groups = groupVisionMatchDecisions(
    matchWhatsAppImagesToTexts(texts, images),
    messages,
  );
  assert.equal(groups[0].decision.decision, "review");
  const suggestions = visionReviewSuggestions({
    groups,
    messagesById: new Map(messages.map((message) => [message.id, message])),
  });
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0].sourceMessageId, "ad");
  assert.equal(suggestions[0].candidateMessageId, "p");
  assert.equal(suggestions[0].candidateGroupKey, "message:p");
  assert.equal(suggestions[0].candidateMediaGroupId, null);
  assert.equal(suggestions[0].candidateMediaCount, 1);
  assert.equal(suggestions[0].reason, WHATSAPP_BUNDLE_REASON.visionMatch);
  assert.equal(suggestions[0].reason, "WHATSAPP_VISION_MATCH_REQUIRES_REVIEW");
});

test("shared generic words cannot auto-link a tent photo to an oven ad", () => {
  const ovenAd = suggestionMessage({
    id: "oven-ad",
    textBody:
      "تنور الخبز الأرضي قوي وسريع، مصنوع من قماش متين وبحجم كبير، سعر 17000 ريال",
    seconds: 0,
  });
  const tentPhoto = suggestionMessage({
    id: "tent-photo",
    caption: "مخيم عائلي واسع، سعر 17000",
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
    seconds: 17 * 60,
  });
  const messages = [ovenAd, tentPhoto];
  const fingerprints = [
    {
      messageId: tentPhoto.id,
      fingerprint: {
        brand: null,
        model: null,
        visibleText: "خيمة تخييم واسعة من قماش متين وحجم كبير",
        category: "خيمة تخييم",
        colors: [],
        isLogoOnly: false,
        isProduct: true,
      },
    },
  ];
  const { texts, images } = buildVisionMatchInputs(messages, fingerprints);
  assert.equal(
    texts.length,
    1,
    "a media caption is not a second text candidate",
  );
  const decisions = matchWhatsAppImagesToTexts(texts, images);
  assert.equal(decisions[0].identity, 0);
  assert.equal(
    decisions[0].time,
    0,
    "the messages are outside the five-minute window",
  );
  assert.ok(
    decisions[0].lexical >= 2,
    "the generic overlap still scores lexically",
  );
  assert.equal(decisions[0].decision, "review");

  const groups = groupVisionMatchDecisions(decisions, messages);
  const suggestions = visionReviewSuggestions({
    groups,
    messagesById: new Map(messages.map((message) => [message.id, message])),
  });
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0].sourceMessageId, ovenAd.id);
  assert.equal(suggestions[0].candidateMessageId, tentPhoto.id);
  assert.equal(suggestions[0].reason, WHATSAPP_BUNDLE_REASON.visionMatch);

  const compatibleAd = suggestionMessage({
    id: "tent-ad",
    textBody: "خيمة تخييم واسعة من قماش متين وحجم كبير",
    seconds: 0,
  });
  const compatibleMessages = [compatibleAd, tentPhoto];
  const compatibleInputs = buildVisionMatchInputs(
    compatibleMessages,
    fingerprints,
  );
  const compatibleDecision = matchWhatsAppImagesToTexts(
    compatibleInputs.texts,
    compatibleInputs.images,
  )[0];
  assert.equal(
    compatibleDecision.decision,
    "review",
    "lexical-only evidence 17 minutes later stays in review",
  );
  assert.ok(compatibleDecision.lexical >= 2);

  const sameTurnPhoto = suggestionMessage({
    id: "tent-photo-same-turn",
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 1,
    seconds: 60,
  });
  const sameTurnInputs = buildVisionMatchInputs(
    [compatibleAd, sameTurnPhoto],
    [{ messageId: sameTurnPhoto.id, fingerprint: fingerprints[0].fingerprint }],
  );
  assert.equal(
    matchWhatsAppImagesToTexts(sameTurnInputs.texts, sameTurnInputs.images)[0]
      .decision,
    "auto",
    "category-aligned distinctive evidence inside one posting turn remains automatic",
  );
});

test("a vision review keeps a confirmed album together as one candidate", () => {
  const text = suggestionMessage({
    id: "ad",
    textBody: "خلاط كهربائي منزلي بسعة 2 لتر",
    seconds: 0,
  });
  const firstPhoto = suggestionMessage({
    id: "p1",
    seconds: 20,
    storedMediaCount: 1,
    mediaCount: 1,
    mediaGroupId: "album-1",
    mediaGroupSource: "provider_album_container",
  });
  const secondPhoto = suggestionMessage({
    id: "p2",
    seconds: 21,
    storedMediaCount: 1,
    mediaCount: 1,
    mediaGroupId: "album-1",
    mediaGroupSource: "provider_album_container",
  });
  const suggestions = visionReviewSuggestions({
    groups: [
      {
        key: "album:album-1",
        imageId: "p1",
        memberIds: ["p1", "p2"],
        decision: {
          imageId: "p1",
          textId: "ad",
          closestTextId: "ad",
          decision: "review",
          score: 1,
          runnerUpTextId: null,
          runnerUpScore: 0,
          identity: 0,
          lexical: 1,
          time: 0,
          matchedWords: ["كهربائي"],
          note: null,
        },
      },
    ],
    messagesById: new Map([
      [text.id, text],
      [firstPhoto.id, firstPhoto],
      [secondPhoto.id, secondPhoto],
    ]),
  });
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0].candidateMessageId, "p1");
  assert.equal(suggestions[0].candidateGroupKey, "album:album-1");
  assert.equal(suggestions[0].candidateMediaGroupId, "album-1");
  assert.equal(suggestions[0].candidateMediaCount, 2);
});

test("vision auto and orphan groups do not become merchant review suggestions", () => {
  const text = suggestionMessage({
    id: "ad",
    textBody: "خلاط كهربائي",
    seconds: 0,
  });
  const image = suggestionMessage({
    id: "p",
    seconds: 20,
    storedMediaCount: 1,
    mediaCount: 1,
  });
  const messagesById = new Map([
    [text.id, text],
    [image.id, image],
  ]);
  const baseGroup = {
    key: "message:p",
    imageId: "p",
    memberIds: ["p"],
    decision: {
      imageId: "p",
      textId: "ad",
      closestTextId: "ad",
      decision: "review",
      score: 1,
      runnerUpTextId: null,
      runnerUpScore: 0,
      identity: 0,
      lexical: 1,
      time: 0,
      matchedWords: ["كهربائي"],
      note: null,
    },
  };
  assert.deepEqual(
    visionReviewSuggestions({
      groups: [
        { ...baseGroup, decision: { ...baseGroup.decision, decision: "auto" } },
      ],
      messagesById,
    }),
    [],
  );
  assert.deepEqual(
    visionReviewSuggestions({
      groups: [
        {
          ...baseGroup,
          decision: { ...baseGroup.decision, textId: null, decision: "orphan" },
        },
      ],
      messagesById,
    }),
    [],
  );
});

test("vision review suggestions are never auto-acceptable", () => {
  const suggestions = new Map([
    [
      "ad",
      [
        {
          sourceMessageId: "ad",
          candidateMessageId: "p",
          candidateGroupKey: "message:p",
          candidateMediaGroupId: null,
          sourceText: "خلاط كهربائي",
          candidateText: null,
          candidateMediaCount: 1,
          reason: WHATSAPP_BUNDLE_REASON.visionMatch,
        },
      ],
    ],
  ]);
  assert.deepEqual(
    selectAutoAcceptableProductBundleSuggestions(suggestions),
    [],
  );
});

test("already-linked vision suggestions are hidden, but competing-text suggestions stay reviewable", () => {
  const text = suggestionMessage({
    id: "ad",
    textBody: "خلاط كهربائي منزلي بسعة 2 لتر",
    seconds: 0,
  });
  const other = suggestionMessage({
    id: "other",
    textBody: "شاحن سيارة سريع",
    seconds: 5,
  });
  const image = suggestionMessage({
    id: "p",
    seconds: 20,
    storedMediaCount: 1,
    mediaCount: 1,
  });
  const messages = [text, other, image];
  const group = {
    key: "message:p",
    imageId: "p",
    memberIds: ["p"],
    decision: {
      imageId: "p",
      textId: "ad",
      closestTextId: "ad",
      decision: "review",
      score: 1,
      runnerUpTextId: "other",
      runnerUpScore: 0.5,
      identity: 0,
      lexical: 1,
      time: 0,
      matchedWords: ["كهربائي"],
      note: null,
    },
  };
  const messagesById = new Map(
    messages.map((message) => [message.id, message]),
  );
  assert.deepEqual(
    visionReviewSuggestions({
      groups: [group],
      messagesById,
      edges: [
        { leftMessageId: "ad", rightMessageId: "p", decision: "accepted" },
      ],
    }),
    [],
  );
  const competingTextSuggestion = visionReviewSuggestions({
    groups: [group],
    messagesById,
    edges: [
      { leftMessageId: "other", rightMessageId: "p", decision: "accepted" },
    ],
  });
  assert.equal(competingTextSuggestion.length, 1);
  assert.equal(competingTextSuggestion[0].sourceMessageId, "ad");
});

test("a vision review suggestion is hidden when the photo replies to another text", () => {
  const text = suggestionMessage({
    id: "ad",
    textBody: "خلاط كهربائي منزلي بسعة 2 لتر",
    seconds: 0,
  });
  const other = suggestionMessage({
    id: "other",
    textBody: "شاحن سيارة سريع",
    seconds: 5,
  });
  const image = suggestionMessage({
    id: "p",
    seconds: 20,
    storedMediaCount: 1,
    mediaCount: 1,
    replyToRemoteId: "remote-other",
  });
  const messages = [text, other, image];
  const groups = [
    {
      key: "message:p",
      imageId: "p",
      memberIds: ["p"],
      decision: {
        imageId: "p",
        textId: "ad",
        closestTextId: "ad",
        decision: "review",
        score: 1,
        runnerUpTextId: null,
        runnerUpScore: 0,
        identity: 0,
        lexical: 1,
        time: 0,
        matchedWords: ["كهربائي"],
        note: null,
      },
    },
  ];
  const suggestions = visionReviewSuggestions({
    groups,
    messagesById: new Map(messages.map((message) => [message.id, message])),
  });
  assert.deepEqual(suggestions, []);
});

test("vision review does not downgrade an explicit reply to its matched text", () => {
  const text = suggestionMessage({
    id: "ad",
    textBody: "خلاط كهربائي منزلي بسعة 2 لتر",
    seconds: 0,
  });
  const image = suggestionMessage({
    id: "p",
    seconds: 20,
    storedMediaCount: 1,
    mediaCount: 1,
    replyToRemoteId: "remote-ad",
  });
  const suggestions = visionReviewSuggestions({
    groups: [
      {
        key: "message:p",
        imageId: "p",
        memberIds: ["p"],
        decision: {
          imageId: "p",
          textId: "ad",
          closestTextId: "ad",
          decision: "review",
          score: 1,
          runnerUpTextId: null,
          runnerUpScore: 0,
          identity: 0,
          lexical: 1,
          time: 0,
          matchedWords: ["كهربائي"],
          note: null,
        },
      },
    ],
    messagesById: new Map([
      [text.id, text],
      [image.id, image],
    ]),
  });
  assert.deepEqual(suggestions, []);
});

test("a vision review suggestion needs stored candidate media", () => {
  const text = suggestionMessage({
    id: "ad",
    textBody: "خلاط كهربائي منزلي بسعة 2 لتر",
    seconds: 0,
  });
  const image = suggestionMessage({
    id: "p",
    seconds: 20,
    storedMediaCount: 0,
    mediaCount: 0,
  });
  const messages = [text, image];
  const groups = [
    {
      key: "message:p",
      imageId: "p",
      memberIds: ["p"],
      decision: {
        imageId: "p",
        textId: "ad",
        closestTextId: "ad",
        decision: "review",
        score: 1,
        runnerUpTextId: null,
        runnerUpScore: 0,
        identity: 0,
        lexical: 1,
        time: 0,
        matchedWords: ["كهربائي"],
        note: null,
      },
    },
  ];
  const suggestions = visionReviewSuggestions({
    groups,
    messagesById: new Map(messages.map((message) => [message.id, message])),
  });
  assert.deepEqual(suggestions, []);
});

test("token boundaries prevent substring brand false matches, model conflicts block auto-link, and pending media cannot act as text-only ads", () => {
  const prolineAd = suggestionMessage({
    id: "proline-ad",
    textBody: "مكنسة Proline الكهربائية المنزلية بسعر 15000 ريال",
    seconds: 0,
  });
  const proPhoto = suggestionMessage({
    id: "pro-photo",
    storedMediaCount: 1,
    mediaCount: 1,
    seconds: 10,
  });
  const { texts: t1, images: i1 } = buildVisionMatchInputs(
    [prolineAd, proPhoto],
    [
      {
        messageId: proPhoto.id,
        fingerprint: {
          brand: "Pro",
          model: "100",
          visibleText: "Pro 100",
          category: "سماعة",
          colors: [],
          isLogoOnly: false,
          isProduct: true,
        },
      },
    ],
  );
  const d1 = matchWhatsAppImagesToTexts(t1, i1)[0];
  assert.equal(
    d1.identity,
    0,
    '"Pro" must not substring-match inside "Proline"',
  );

  // Explicit model conflict must never auto-link even with shared lexical/brand overlap.
  const s25Ad = suggestionMessage({
    id: "s25-ad",
    textBody: "جوال Samsung Galaxy S25 شاشة اموليد 256 جيجا",
    seconds: 0,
  });
  const a25Photo = suggestionMessage({
    id: "a25-photo",
    storedMediaCount: 1,
    mediaCount: 1,
    seconds: 10,
  });
  const { texts: t2, images: i2 } = buildVisionMatchInputs(
    [s25Ad, a25Photo],
    [
      {
        messageId: a25Photo.id,
        fingerprint: {
          brand: "Samsung",
          model: "A25",
          visibleText: "Samsung Galaxy A25 شاشة اموليد",
          category: "جوال",
          colors: [],
          isLogoOnly: false,
          isProduct: true,
        },
      },
    ],
  );
  const d2 = matchWhatsAppImagesToTexts(t2, i2)[0];
  assert.equal(d2.decision, "review");
  assert.equal(d2.note, "model_conflict");

  // A captioned photo whose download is still pending must not become a text-only candidate.
  const pendingPhotoWithCaption = suggestionMessage({
    id: "pending-caption",
    caption: "سماعة لاسلكية Sony WH1000",
    mediaAvailable: true,
    mediaCount: 1,
    storedMediaCount: 0,
    pendingMediaCount: 1,
    seconds: 0,
  });
  const { texts: t3 } = buildVisionMatchInputs([pendingPhotoWithCaption], []);
  assert.equal(t3.length, 0);
});

test("vision auto-linking refuses >2h gaps and blocks when any album sibling is already linked to a competing text", () => {
  const ad = suggestionMessage({
    id: "late-ad",
    textBody: "جهاز مساج للجسم Relax Tone Spin Body Massager",
    seconds: 3 * 60 * 60,
  });
  const earlyPhoto = suggestionMessage({
    id: "early-photo",
    storedMediaCount: 1,
    mediaCount: 1,
    seconds: 0,
  });
  const { texts, images } = buildVisionMatchInputs(
    [ad, earlyPhoto],
    [
      {
        messageId: earlyPhoto.id,
        fingerprint: {
          brand: "Relax Tone",
          model: null,
          visibleText: "Relax Tone Spin Body Massager جهاز مساج للجسم",
          category: "جهاز مساج للجسم",
          colors: [],
          isLogoOnly: false,
          isProduct: true,
        },
      },
    ],
  );
  const decision = matchWhatsAppImagesToTexts(texts, images)[0];
  assert.equal(
    decision.decision,
    "review",
    "a 3-hour gap must require manual review rather than auto-linking",
  );

  // Sibling p1 in the album is already linked to "other"; matching via p2 must still block as competing_text.
  assert.equal(
    visionLinkBlockReason({
      textId: "ad",
      textRemoteMessageId: "r-ad",
      imageId: "p2",
      imageReplyToRemoteId: null,
      memberIds: ["p1", "p2"],
      edges: [
        { leftMessageId: "other", rightMessageId: "p1", decision: "accepted" },
      ],
      textIds: new Set(["ad", "other"]),
    }),
    "competing_text",
  );
});

test("a stronger image cannot silently claim an album containing a competing product", () => {
  const decisions = ["a", "b"].map((id, i) => ({
    imageId: id,
    textId: `ad-${id}`,
    decision: "auto",
    score: 6 - i,
    note: null,
  }));
  const photos = ["a", "b", "unread"].map((id) => ({
    id,
    mediaGroupId: "album",
    mediaGroupSource: "protocol_association",
  }));
  for (const order of [decisions, [...decisions].reverse()]) {
    const [group] = groupVisionMatchDecisions(order, photos);
    assert.equal(group.decision.decision, "review");
    assert.equal(group.decision.note, "mixed_album");
    assert.equal(group.memberIds.length, 3);
  }
});

test("two distinct printed model numbers veto even a common brand winner", () => {
  const messages = ["a", "b"].map((id) => ({
    id,
    mediaGroupId: "bundle",
    mediaGroupSource: "protocol_association",
  }));
  const decisions = messages.map(({ id }) => ({
    imageId: id,
    textId: "brand",
    decision: "auto",
    score: 3,
  }));
  const photos = messages.map(({ id }, i) => ({
    id,
    fingerprint: { model: `AC-${100 + i}` },
  }));
  const [group] = groupVisionMatchDecisions(decisions, messages, photos);
  assert.equal(group.decision.decision, "review");
  assert.equal(group.decision.note, "mixed_album");
});

test("a SOKANY iron is not a SOKANY blender even when no other ad competes", () => {
  const [decision] = matchWhatsAppImagesToTexts(
    [{ id: "ad", text: "خلاط عصير SOKANY بسعر 4000 ريال", timestampMs: at(0) }],
    [
      photo("iron", 1190, {
        brand: "SOKANY",
        model: null,
        category: "مكواة ملابس",
        visibleText: "SOKANY",
        isProduct: true,
        isLogoOnly: false,
        colors: [],
      }),
    ],
  );
  assert.equal(decision.decision, "review");
  assert.equal(decision.note, "category_conflict");
});

test("five-photo DSP album: speed and battery specs are neutral, a second model vetoes the album", () => {
  const ad = {
    id: "ad",
    timestampMs: at(113),
    text: "ماكينة حلاقة سهلة التنظيف 60823 (DSP) من DSP موديل 60823 السعر فقط 4700 ريال",
  };
  const specs =
    "Flexible Blades Fit Skin magic IPX 5 WATER PROOF Flex & Safe Shave DOUBLE NET PREVENTS CUTS. magic 90 MIN 6800 RPM POWER 90MIN BATTERY FACE/BODY USE";
  const images = [
    "60823 dSP IPX5 90min 6800 RPM 0mm 1mm 2mm",
    "No.:60823 DSP 6800 RPM 90 MINUTES 600MAH",
    "dSP PROFESSIONAL Create a better life magic",
    specs,
    "dSP PROFESSIONAL Create a better life magic",
  ].map((visibleText, i) =>
    photo(`p${i}`, [1, 2, 2, 3, 3][i], {
      brand: i === 3 ? null : "DSP",
      model: i < 2 ? "60823" : null,
      category: "ماكينة حلاقة",
      colors: [],
      isLogoOnly: false,
      isProduct: true,
      visibleText,
    }),
  );
  const refs = images.map(({ id }) => ({
    id,
    mediaGroupId: "album",
    mediaGroupSource: "protocol_association",
  }));
  const replay = () =>
    groupVisionMatchDecisions(
      matchWhatsAppImagesToTexts([ad], images),
      refs,
      images,
    )[0];
  assert.equal(replay().decision.decision, "auto");
  assert.equal(replay().memberIds.length, 5);
  assert.equal(replay().imageRoles.p3, "specs");
  assert.ok(shadowVisionRank(replay(), images[0], ad).points >= 75);
  images[3].fingerprint.category = "خلاط كهربائي";
  assert.equal(replay().decision.note, "mixed_album");
  images[3].fingerprint.category = "ماكينة حلاقة";
  images[3].fingerprint.model = "60824";
  assert.equal(replay().decision.note, "mixed_album");
  assert.notEqual(shadowVisionRank(replay(), images[0], ad).tier, "auto");
  assert.equal(replay().decision.decision, "review");
});

test("local specs and perceptual similarity survive JPEG resizing without inventing identity", async () => {
  const { printedSpecifications, perceptualHash, similarPhoto } =
    await import("./whatsapp-image-fingerprint.ts");
  const { default: sharp } = await import("sharp");
  assert.deepEqual(
    printedSpecifications(
      "DSP 60823 ٦٨٠٠ RPM 600mAh 90 MIN IPX 5 2000W 220V 256GB 50×100 CM 12 PCS 2026",
    ),
    {
      speedRPM: 6800,
      batteryMAh: 600,
      durationMinutes: 90,
      waterResistance: "IPX5",
      powerW: 2000,
      voltageV: 220,
      capacityGB: 256,
      dimensions: "50×100CM",
      quantity: 12,
    },
  );
  assert.deepEqual(printedSpecifications("90 MIN 120 MIN 1.5W"), {});
  assert.equal(
    parseStoredWhatsAppImageFingerprint({
      model: "6800",
      visibleText: "6800 RPM",
    }).model,
    null,
  );
  assert.equal(
    parseStoredWhatsAppImageFingerprint({
      model: "6800",
      visibleText: "Model:6800 6800 RPM",
    }).model,
    "6800",
  );
  const raw = Buffer.from(Array.from({ length: 256 * 256 }, (_, i) => i % 256));
  const src = sharp(raw, { raw: { width: 256, height: 256, channels: 1 } });
  const hash = await perceptualHash(await src.clone().png().toBuffer());
  assert.ok(
    similarPhoto(
      hash,
      await perceptualHash(
        await src.clone().resize(96).jpeg({ quality: 65 }).toBuffer(),
      ),
    ),
  );
  assert.ok(
    !similarPhoto(
      hash,
      await perceptualHash(await src.clone().flop().png().toBuffer()),
    ),
  );
  assert.ok(!similarPhoto(undefined, undefined));
});

test("a two-appliance offer remains review-only even with repeated mixer readings", () => {
  const ad = {
    id: "ad",
    timestampMs: at(0),
    text: "عرض جهازين في جهاز واحد من العربي الخلاط العصارة قوة 450 وات سعة 1500 مل والمضرب اليدوي قوة 500 وات",
  };
  const images = [
    ["مضرب يدوي", null, "150watt 7 سرعات"],
    ["خلاط ومضرب يدوي", "SC-133", "العربي"],
    ["خلاط يدوي", "SC-133", "HAND MIXER Model:SC-133 7 SPEEDS"],
    ["خلاط كهربائي", null, "SKOEDI"],
    ["خلاط كهربائي", "ST-999", "450W 220V-240V 50Hz/60Hz 1500ml"],
    ["خلاط يدوي", "SC-133", "HAND MIXER Model:SC-133"],
  ].map(([category, model, visibleText], i) =>
    photo(`p${i}`, [79, 80, 82, 83, 84, 85][i], {
      brand: i === 3 ? "SKOEDI" : "العربي",
      model,
      visibleText,
      category,
      isProduct: true,
      isLogoOnly: false,
      colors: [],
    }),
  );
  const refs = images.map(({ id }) => ({
    id,
    mediaGroupId: "kitchen",
    mediaGroupSource: "protocol_association",
  }));
  const [group] = groupVisionMatchDecisions(
    matchWhatsAppImagesToTexts([ad], images),
    refs,
    images,
  );
  assert.equal(group.memberIds.length, 6);
  assert.equal(group.decision.decision, "review");
  assert.equal(group.decision.note, "mixed_album");
});

test("one perfume label and three anonymous shots need review without claiming a conflict", () => {
  const ad = {
    id: "ad",
    timestampMs: at(266),
    text: "أجمل عطور ديموند من إبراق 8 قطع يجنن هدية فخمة 8 روائح مختلفة السعر 6750 فقط السعر للجنوب 20200 فقط",
  };
  const images = [1, 2, 2, 3].map((t, i) =>
    photo(`p${i}`, t, {
      brand: i === 1 ? "ابراق" : null,
      model: null,
      category: i < 2 ? "صندوق عطور" : "مجموعة عطور",
      visibleText:
        i === 1
          ? "اجمل عطور ديموند من ابراق 8 قطع يجنن هدية فخمة 8 روائح مختلفة"
          : "",
      isLogoOnly: false,
      isProduct: true,
      colors: [],
    }),
  );
  const refs = images.map(({ id }) => ({
    id,
    mediaGroupId: "perfume",
    mediaGroupSource: "protocol_association",
  }));
  const [group] = groupVisionMatchDecisions(
    matchWhatsAppImagesToTexts([ad], images),
    refs,
    images,
  );
  assert.equal(group.decision.decision, "review");
  assert.equal(group.decision.note, "weak_album_identity");
  assert.equal(group.memberIds.length, 4);
});

test("a competing supplier turn blocks lexical links, but another sender does not", () => {
  const senderId = "phone:967777000001";
  const ad = {
    id: "a",
    text: "ماكينة حلاقة سهلة التنظيف DSP السعر 4700 ريال",
    senderId,
    timestampMs: at(0),
  };
  const other = {
    id: "b",
    text: "خلاط كهربائي للعصائر السعر 7000 ريال",
    senderId,
    timestampMs: at(10),
  };
  const image = {
    ...photo("p", 20, {
      brand: "DSP",
      model: null,
      category: "ماكينة حلاقة",
      visibleText: "DSP ماكينة حلاقة سهلة التنظيف",
      isProduct: true,
      isLogoOnly: false,
      colors: [],
    }),
    senderId,
  };
  assert.equal(
    matchWhatsAppImagesToTexts([ad, other], [image])[0].note,
    "nearer_offer",
  );
  assert.equal(
    matchWhatsAppImagesToTexts(
      [ad, { ...other, senderId: "phone:967777000002" }],
      [image],
    )[0].decision,
    "auto",
  );
});

test("an index alone is not a paid fingerprint; explicit non-product readings retain their slot", () => {
  assert.deepEqual(
    normalizeWhatsAppImageFingerprints(
      '{"images":[{"index":"1","category":"حقيبة"}]}',
      2,
    ),
    [null, null],
  );
  const readings = normalizeWhatsAppImageFingerprints(
    JSON.stringify([
      { index: 0 },
      { index: 1, isProduct: false },
      { index: 2, category: "حقيبة" },
    ]),
    3,
  );
  assert.equal(readings[0], null);
  assert.equal(readings[1].isProduct, false);
  assert.equal(readings[2].category, "حقيبة");
});

test("a mixed album records which condition made it mixed", () => {
  // The note alone cannot tell four different problems apart: photos split
  // across two ads needs the merchant to pick an ad, two categories needs a
  // per-photo look, and a logo insert is neither. The cause says which.
  const ad = {
    id: "ad",
    timestampMs: at(100),
    text: "عرض خاص فرن غاز متنقل مع ملحقات كامل السعر 27000 ريال",
  };
  const images = [
    ["فرن متنقل", "البيت الراقي"],
    ["فرن متنقل", "البيت الراقي"],
    ["مكنسة كهربائية", "البيت الراقي"],
  ].map(([category, brand], i) =>
    photo(`p${i}`, 100, {
      brand,
      model: null,
      visibleText: `${brand} ${category}`,
      category,
      isProduct: true,
      isLogoOnly: false,
      colors: [],
    }),
  );
  const refs = images.map(({ id }) => ({
    id,
    mediaGroupId: "ovens",
    mediaGroupSource: "protocol_association",
  }));
  const [group] = groupVisionMatchDecisions(
    matchWhatsAppImagesToTexts([ad], images),
    refs,
    images,
  );
  assert.equal(group.decision.note, "mixed_album");
  assert.match(String(group.decision.cause), /categories/);
});

test("an album whose photos point at two ads names the targets, not the categories", () => {
  // One upload, two adverts. Half the photos print the first code, half the
  // second, so the album cannot vouch for one ad -- and the fix is for the
  // merchant to pick the ad, which is nothing like an album holding two
  // products. A Latin code is used because colour words are generic tokens.
  const first = {
    id: "ad-1",
    timestampMs: at(100),
    text: "فرن غاز متنقل مع ملحقات البيبت الراقي الحديث موديل AX200 السعر 27000 ريال",
  };
  const second = {
    id: "ad-2",
    timestampMs: at(101),
    text: "فرن غاز متنقل مع ملحقات البيبت الراقي الحديث موديل BX300 السعر 29000 ريال",
  };
  const images = [
    "البيت الراقي الحديث فرن متنقل ملحقات AX200",
    "البيت الراقي الحديث فرن متنقل ملحقات AX200",
    "البيت الراقي الحديث فرن متنقل ملحقات BX300",
    "البيت الراقي الحديث فرن متنقل ملحقات BX300",
  ].map((visibleText, i) =>
    photo(`p${i}`, 100, {
      brand: null,
      model: null,
      visibleText,
      category: "فرن متنقل",
      isProduct: true,
      isLogoOnly: false,
      colors: [],
    }),
  );
  const refs = images.map(({ id }) => ({
    id,
    mediaGroupId: "ovens",
    mediaGroupSource: "protocol_association",
  }));
  const [group] = groupVisionMatchDecisions(
    matchWhatsAppImagesToTexts([first, second], images),
    refs,
    images,
  );
  assert.equal(group.decision.note, "mixed_album");
  assert.match(String(group.decision.cause), /targets/);
});
