/**
 * The two real advertisements the extraction overhaul was written against.
 *
 * Both texts are the merchant's own messages, copied verbatim. The model
 * answers are simulated — no AI call happens here — because what is under test
 * is the server's contract with a model: whatever the model writes, the product
 * that comes out must be the merchant's words, the merchant's numbers, and an
 * honest statement of what is still unknown.
 *
 * - the children's wardrobe: four photos, two sizes with two prices, a rial
 *   written «رياال» on one line and «ريال» on the next;
 * - the 12-piece kitchen set: one price with no currency and no availability.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { normalizeProductExtractionResponse } from "./product-extraction.ts";
import {
  distinctCurrencyFamilies,
  findPriceMentions,
  normalizePriceTextPreservingLines,
} from "./product-price-parsing.ts";
import { resolveCurrencyFromEvidence } from "./product-currency-resolution.ts";
import {
  MAX_VISION_IMAGES,
  selectVisionMedia,
} from "./product-vision-extraction.ts";
import { decideWhatsAppExtractionMediaState } from "./product-extraction-media-policy.ts";

const wardrobeText = `*🔥الكل يبحث عن هذا المنتج الجميل والرائع وصل لدينا من جديد وبدفعه ✌🏻ثانيه  واسعار مغريه🔥 **

*🛑-جميع الالوان متوفره كما هي بالصور 👆🏻👆🏻👆🏻👆🏻👆🏻👆🏻*

*دواليب تخزين ملابس الاطفال البلاستيك المتين المزود باطار من الحديد الفولاذ ويتوفر لدينا بحجمين 6فتحات و8 فتحات  وبالوان جذابه ومختلفه ورسومات متنوعه😍 **

*🛑+ملاحظه :الدولاب طربال قوي قابل للفك والتركيب*

*أفضل خزانة ملابس أطفال ذات تصميم جديد: سيستمتع الأطفال بترتيب غرفهم بعد استخدام هذا ، وتعليق ملابس الأطفال بشكل أنيق في التخزين.😍*

  *وسوف يتيح لك مساحة كبيرة لتخزين كل تلك الأشياء الصغيرة وتعليق ملابس الأطفال.😍*

*مصنوع من مواد صديقة لصحة الأطفال: الأبواب الأمامية والألواح الخلفية الجانبية مصنوعة من مادة البولي بروبيلين الجديدة الصديقة للأطفال والنساء للحوامل تم بناؤه بإطار فولاذي قوي شديدالتحمل*😉

*يتوفر بالوان ورسومات متعدده ولاديه ويناتي*😍

*💫وياتي بتصميم رائع جانب لتعليق الملابس مع درج اسفل الدولاب وجه الاخرى بارفوف متعدده*😌

*🛑متوفر لدينا بحجمين 6فتحات و8فتحات*

*❤️ فقط ب ابو 6 خانات ب 9000 رياال*

*فقط ابو 8 خانات 10500 ريال*🔥`;

/** What the model transcribed from the four photos. */
const wardrobeVisibleText = [
  "111cm 76cm 37cm",
  "42 inch 28 inch 14 inch",
  "Statue of liberty France Triumphal Arch Tower Bridge",
  "I like you!",
  "AM",
].join("\n");

const kitchenText = `*تخفيضات. كبرئ.اقل من سعرالصين* 😁

المقاااس الكبير ركز 



 *فقط  ب🔥(3500)*🔥💪😎



*مجموعه ملاعق طبخ مع العلبه 12قطعه حراري 100%*🤩🤩



*-منتج مضمون ومجرب لدينا انت تختار الجوده*😌😌

مجموعة ادوات مطبخ من 12 قطعة مصنوعة من السيليكون بمقابض خشبية مقاومة للحرارة غير لاصقة لاواني الطبخ👍🏻👍🏻

*-أدوات مطبخ لسنوات طويلة:---* طقم أدوات المطبخ المتينة هذه مصنوع من قسمين، مقبض خشبي *(توصيل حراري ضعيف، مضاد للحرق) + رأس من السيليكون الممتاز (سيليكون مخصص للأطعمة، مضاد للحرارة)*😱😱



*-مضادة للخدوش:-----------*

تمنع مادة السيليكون الخاص مع المرونة الرائعة والسطح الناعم تعرض المقالي القيّمة للخدوش والضرر😉

*-سهل التنظيف وصحيه في نفس الوقت100%*👍🏻👍🏻



*- مواد آمنة وصحيه وذات جوه عاليه:----*

خالية من البيسفينول، جميع أدوات المطبخ هنا تحتوي على رؤوس سيليكون عالية الجودة ومقاومة للحرارة، مصممة لحماية سطح أواني الطبخ الثمينة غير اللاصقة. خصائص 😎

*- يتضمن مقبض خشب مريح لتمتع بالطبخ وخفيف الوزن ومتينه وغير موصله للحراره*😍😍



*-تتضمن مجموعة أدوات الطبخ هذه المكونة من 12 قطعة ما يلي:----------------*

1- علبه حامل للمجموعه

2-ملعقه طبخ سيلكون

3-ملعقه غرف سيلكون

4-ملعقه شوك غرف مكرونه سيلكون

5-ملعقه غرف مشن سيلكون

6-ملقاط لرفع الطعام ستيل مع راس سيلكون

7-مربشه سيلكون

8-فرشه تمليس سيلكون

9-ملعقه قلب مسطحه سيلكون

10-ملعقه قلب مشققه سيلكون

11-ملعقه تمليس سيلكون

12-ملعقه طبخ مشققه سيلكون



*الطقم. مكون. من 12قطعه*😇🩷`;

function source(id, text) {
  return {
    id,
    groupId: "group-1",
    messageTimestamp: "2026-12-03T10:00:00.000Z",
    replyToMessageId: null,
    text,
  };
}

/** Every digit run in a snippet has to be a whole number the merchant wrote. */
function assertNoCutNumbers(context, sourceText) {
  const normalized = normalizePriceTextPreservingLines(sourceText);
  for (const run of context.match(/\d+/g) ?? []) {
    assert.match(
      normalized,
      new RegExp(`(^|[^\\d])${run}([^\\d]|$)`),
      `«${context}» shows «${run}», which is not a whole number in the message`,
    );
  }
}

function wardrobeResponse() {
  return {
    visibleText: wardrobeVisibleText,
    products: [
      {
        sourceMessageIds: ["m1"],
        evidence_spans: {},
        data: {
          // A display name: every word is a word of the literal title below.
          name: "دواليب تخزين ملابس الاطفال",
          sku: null,
          aliases: ["دولاب ملابس أطفال", "خزانة ملابس اطفال"],
          // A cleaned description. Three sentences are the merchant's; the
          // fourth is the model's own and must not survive.
          description: [
            "دواليب تخزين ملابس الاطفال البلاستيك المتين المزود باطار من الحديد الفولاذ.",
            "الدولاب طربال قوي قابل للفك والتركيب.",
            "مصنوع من مواد صديقة لصحة الأطفال.",
            "خزانة مريحة وأنيقة لكل منزل.",
          ].join("\n"),
          // No single price: each size has its own.
          price: null,
          currency: null,
          availability: "in_stock",
          variants: [
            {
              label: "6 فتحات",
              price: 9000,
              evidence: "ابو 6 خانات ب 9000 رياال",
            },
            {
              label: "8 فتحات",
              price: 10500,
              evidence: "ابو 8 خانات 10500 ريال",
            },
            // A size and a price the merchant never wrote.
            {
              label: "10 فتحات",
              price: 12000,
              evidence: "ابو 10 خانات 12000 ريال",
            },
          ],
          features: [
            { value: "قابل للفك والتركيب", evidence: "قابل للفك والتركيب" },
            { value: "إطار فولاذي قوي", evidence: "إطار فولاذي قوي" },
            { value: "مادة البولي بروبيلين", evidence: "مادة البولي بروبيلين" },
          ],
          specifications: [
            { value: "6 فتحات", evidence: "6فتحات" },
            { value: "8 فتحات", evidence: "8 فتحات" },
            { value: "111cm", evidence: "111cm" },
            { value: "42 inch", evidence: "42 inch" },
          ],
          accessories: [],
        },
        evidence: {
          name: "دواليب تخزين ملابس الاطفال البلاستيك المتين المزود باطار من الحديد الفولاذ",
          sku: null,
          aliases: "دواليب تخزين ملابس الاطفال",
          description: wardrobeText,
          price: null,
          currency: "ريال",
          availability: "متوفر لدينا بحجمين 6فتحات و8فتحات",
        },
        confidence: {
          name: 0.95,
          sku: 0,
          aliases: 0.8,
          description: 0.9,
          price: 0,
          currency: 0.8,
          availability: 0.9,
        },
      },
    ],
    nonProductMessageIds: [],
  };
}

test("wardrobe ad: the two prices are the merchant's, and the door counts are not prices", () => {
  const mentions = findPriceMentions(wardrobeText);
  assert.deepEqual(
    mentions.map((mention) => mention.value),
    ["9000", "10500"],
  );
  assert.deepEqual(distinctCurrencyFamilies(wardrobeText), ["riyal"]);
});

test("wardrobe ad: a held-down key is still the currency word", () => {
  // The price parser has always read «رياال»; the currency resolver did not,
  // so the same ad had a currency token and no currency.
  assert.deepEqual(
    resolveCurrencyFromEvidence({ evidence: "رياال", country: "YE" }),
    {
      code: "YER",
      derivedFromCountry: true,
    },
  );
  assert.deepEqual(
    resolveCurrencyFromEvidence({ evidence: "رياال", country: "SA" }),
    {
      code: "SAR",
      derivedFromCountry: true,
    },
  );
  assert.deepEqual(
    resolveCurrencyFromEvidence({ evidence: "رياال", country: null }),
    {
      code: null,
      derivedFromCountry: false,
    },
  );
});

test("wardrobe ad: a price option shows its amount whole, never cut in the middle", () => {
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(
    JSON.stringify(wardrobeResponse()),
    [source("m1", wardrobeText)],
    { workspaceCountry: "YE", imageSourceIds: ["m1"] },
  );
  const options = candidate.data.priceOptions ?? [];
  assert.equal(options.length, 2);
  // The snippet is taken from what the reading saw: the message and the text
  // transcribed from its photos.
  const groundingText = `${wardrobeText}\n${wardrobeVisibleText}`;
  for (const option of options) {
    assert.ok(
      new RegExp(`(^|\\s)${option.raw}(\\s|$)`).test(option.context),
      `«${option.context}» does not show ${option.raw} as a whole number`,
    );
    assertNoCutNumbers(option.context, groundingText);
  }
});

test("wardrobe ad: each size keeps its own price and the product has none", () => {
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(
    JSON.stringify(wardrobeResponse()),
    [source("m1", wardrobeText)],
    { workspaceCountry: "YE", imageSourceIds: ["m1"] },
  );

  assert.equal(candidate.classification, "product");
  assert.deepEqual(candidate.data.variants, [
    {
      label: "6 فتحات",
      price: "9000",
      rawPriceText: "9000",
      quote: "ابو 6 خانات ب 9000 رياال",
    },
    {
      label: "8 فتحات",
      price: "10500",
      rawPriceText: "10500",
      quote: "ابو 8 خانات 10500 ريال",
    },
  ]);
  assert.equal(candidate.data.price, null);
  assert.equal(candidate.data.priceStatus, "ambiguous");
  assert.equal(candidate.complete, false);
});

test("wardrobe ad: the display name and the cleaned description keep the merchant's words", () => {
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(
    JSON.stringify(wardrobeResponse()),
    [source("m1", wardrobeText)],
    { workspaceCountry: "YE", imageSourceIds: ["m1"] },
  );

  assert.equal(candidate.data.name, "دواليب تخزين ملابس الاطفال");
  assert.equal(
    candidate.data.originalName,
    "دواليب تخزين ملابس الاطفال البلاستيك المتين المزود باطار من الحديد الفولاذ",
  );
  assert.deepEqual(candidate.data.aliases, [
    "دولاب ملابس أطفال",
    "خزانة ملابس اطفال",
  ]);
  // The three sentences the merchant wrote, and not the model's fourth.
  assert.equal(
    candidate.data.description,
    "دواليب تخزين ملابس الاطفال البلاستيك المتين المزود باطار من الحديد الفولاذ. الدولاب طربال قوي قابل للفك والتركيب. مصنوع من مواد صديقة لصحة الأطفال.",
  );
  assert.equal(candidate.data.originalDescription, wardrobeText);
});

test("wardrobe ad: a fact the model spaced differently is still the merchant's fact", () => {
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(
    JSON.stringify(wardrobeResponse()),
    [source("m1", wardrobeText)],
    { workspaceCountry: "YE", imageSourceIds: ["m1"] },
  );

  assert.deepEqual(
    candidate.facts.features.map((fact) => fact.value),
    ["قابل للفك والتركيب", "إطار فولاذي قوي", "مادة البولي بروبيلين"],
  );
  // «6 فتحات» read off the photo against the merchant's «6فتحات», and the two
  // measurements that exist only in the photos.
  assert.deepEqual(
    candidate.facts.specifications.map((fact) => fact.value),
    ["6 فتحات", "8 فتحات", "111cm", "42 inch"],
  );
  assert.deepEqual(
    candidate.facts.specifications.map((fact) => fact.verified),
    [true, true, false, false],
  );
  assert.deepEqual(candidate.facts.accessories, []);
});

test("wardrobe ad: the currency came from the country, and the card says so", () => {
  const withCountry = normalizeProductExtractionResponse(
    JSON.stringify(wardrobeResponse()),
    [source("m1", wardrobeText)],
    { workspaceCountry: "YE", imageSourceIds: ["m1"] },
  ).candidates[0];
  assert.equal(withCountry.data.currency, "YER");
  assert.equal(withCountry.evidence.currency, "ريال");
  assert.equal(withCountry.currencyDerivedFromCountry, true);

  const withoutCountry = normalizeProductExtractionResponse(
    JSON.stringify(wardrobeResponse()),
    [source("m1", wardrobeText)],
    { imageSourceIds: ["m1"] },
  ).candidates[0];
  // No country, no guess: «ريال» could be Yemeni, Saudi, Qatari or Omani.
  assert.equal(withoutCountry.data.currency, null);
  assert.equal(withoutCountry.currencyDerivedFromCountry, false);
});

test("wardrobe ad: all four photos are read with the text", () => {
  const rows = [0, 1, 2, 3].map((index) => ({
    id: `media-${index + 1}`,
    mediaType: "image",
    mimeType: "image/jpeg",
    sizeBytes: 200_000,
    downloadStatus: "stored",
    storageProvider: "supabase",
    storageKey: `ws/objects/${index + 1}.jpg`,
    storagePath: `ws/objects/${index + 1}.jpg`,
    mediaIndex: index,
  }));
  assert.equal(MAX_VISION_IMAGES, 4);
  assert.equal(selectVisionMedia(rows).length, 4);
  assert.equal(
    decideWhatsAppExtractionMediaState({ sent: 4, stored: 4, used: 4 }),
    "included",
  );
});

test("kitchen ad: a price with no currency and no availability is kept, and nothing is guessed", () => {
  const response = {
    products: [
      {
        sourceMessageIds: ["m1"],
        evidence_spans: {},
        data: {
          name: "مجموعة أدوات مطبخ من 12 قطعة",
          sku: null,
          aliases: ["طقم أدوات مطبخ", "ملاعق سيليكون"],
          description: [
            "طقم أدوات مطبخ من 12 قطعة مصنوعة من السيليكون بمقابض خشبية مقاومة للحرارة غير لاصقة لأواني الطبخ.",
            "أدوات مطبخ لسنوات طويلة.",
            "مضادة للخدوش.",
            "سهل التنظيف وصحية.",
            "خالية من البيسفينول.",
          ].join("\n"),
          price: 3500,
          currency: null,
          availability: null,
          variants: [],
          features: [
            {
              value: "مقابض خشبية مقاومة للحرارة",
              evidence: "مقابض خشبية مقاومة للحرارة",
            },
            { value: "مضادة للخدوش", evidence: "مضادة للخدوش" },
            { value: "سهل التنظيف", evidence: "سهل التنظيف" },
            { value: "خالية من البيسفينول", evidence: "خالية من البيسفينول" },
          ],
          specifications: [
            { value: "12 قطعة", evidence: "المكونة من 12 قطعة" },
            { value: "سيليكون مخصص للأطعمة", evidence: "سيليكون مخصص للأطعمة" },
          ],
          accessories: [
            { value: "علبه حامل للمجموعه", evidence: "علبه حامل للمجموعه" },
            { value: "ملعقه طبخ سيلكون", evidence: "ملعقه طبخ سيلكون" },
            { value: "ملعقه غرف سيلكون", evidence: "ملعقه غرف سيلكون" },
            {
              value: "ملعقه شوك غرف مكرونه سيلكون",
              evidence: "ملعقه شوك غرف مكرونه سيلكون",
            },
            { value: "ملعقه غرف مشن سيلكون", evidence: "ملعقه غرف مشن سيلكون" },
            {
              value: "ملقاط لرفع الطعام ستيل مع راس سيلكون",
              evidence: "ملقاط لرفع الطعام ستيل مع راس سيلكون",
            },
            { value: "مربشه سيلكون", evidence: "مربشه سيلكون" },
            { value: "فرشه تمليس سيلكون", evidence: "فرشه تمليس سيلكون" },
            {
              value: "ملعقه قلب مسطحه سيلكون",
              evidence: "ملعقه قلب مسطحه سيلكون",
            },
            {
              value: "ملعقه قلب مشققه سيلكون",
              evidence: "ملعقه قلب مشققه سيلكون",
            },
            { value: "ملعقه تمليس سيلكون", evidence: "ملعقه تمليس سيلكون" },
            {
              value: "ملعقه طبخ مشققه سيلكون",
              evidence: "ملعقه طبخ مشققه سيلكون",
            },
          ],
        },
        evidence: {
          name: "مجموعة ادوات مطبخ من 12 قطعة مصنوعة من السيليكون",
          sku: null,
          aliases: "مجموعة ادوات مطبخ من 12 قطعة",
          description: kitchenText,
          price: "3500",
          currency: null,
          availability: null,
        },
        confidence: {
          name: 0.95,
          sku: 0,
          aliases: 0.8,
          description: 0.9,
          price: 0.9,
          currency: 0,
          availability: 0,
        },
      },
    ],
    nonProductMessageIds: [],
  };
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(
    JSON.stringify(response),
    [source("m1", kitchenText)],
    { workspaceCountry: "YE" },
  );

  assert.equal(candidate.classification, "product");
  // The number is written, but nothing around it says «price» and no currency
  // is named: kept for the merchant, never a draft on its own.
  assert.equal(candidate.data.price, "3500");
  assert.equal(candidate.data.priceStatus, "unquoted");
  assert.equal(candidate.data.currency, null);
  assert.equal(candidate.data.availability, null);
  assert.equal(candidate.data.variants, undefined);
  assert.equal(candidate.complete, false);

  assert.equal(candidate.data.name, "مجموعة أدوات مطبخ من 12 قطعة");
  assert.equal(
    candidate.data.originalName,
    "مجموعة ادوات مطبخ من 12 قطعة مصنوعة من السيليكون",
  );
  // «طقم» is the model's word for the merchant's «مجموعة»: that sentence goes,
  // the four the merchant wrote stay.
  assert.equal(
    candidate.data.description,
    "أدوات مطبخ لسنوات طويلة. مضادة للخدوش. سهل التنظيف وصحية. خالية من البيسفينول.",
  );
  assert.equal(candidate.data.originalDescription, kitchenText);

  assert.equal(candidate.facts.features.length, 4);
  assert.equal(candidate.facts.specifications.length, 2);
  assert.equal(candidate.facts.accessories.length, 12);
  assert.ok(
    [
      ...candidate.facts.features,
      ...candidate.facts.specifications,
      ...candidate.facts.accessories,
    ].every((fact) => fact.verified),
  );
});

test("kitchen ad: a guessed currency, a guessed availability and a paraphrased name are refused", () => {
  const response = {
    products: [
      {
        sourceMessageIds: ["m1"],
        evidence_spans: {},
        data: {
          name: "طقم أدوات مطبخ سيليكون 12 قطعة",
          sku: null,
          aliases: [],
          description: kitchenText,
          price: 3500,
          currency: "YER",
          availability: "in_stock",
          variants: [],
          features: [],
          specifications: [],
          accessories: [],
        },
        evidence: {
          name: "مجموعة ادوات مطبخ من 12 قطعة مصنوعة من السيليكون",
          sku: null,
          aliases: null,
          description: kitchenText,
          price: "فقط  ب🔥(3500)",
          currency: null,
          availability: null,
        },
        confidence: {
          name: 0.9,
          sku: 0,
          aliases: 0,
          description: 0.9,
          price: 0.95,
          currency: 0.9,
          availability: 0.9,
        },
      },
    ],
    nonProductMessageIds: [],
  };
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(
    JSON.stringify(response),
    [source("m1", kitchenText)],
    { workspaceCountry: "YE" },
  );

  // «طقم» is not a word of the merchant's title.
  assert.equal(candidate.data.name, null);
  assert.equal(candidate.data.currency, null);
  assert.equal(candidate.data.availability, null);
  assert.equal(candidate.data.price, "3500");
  assert.equal(candidate.data.priceStatus, "unquoted");
  assert.equal(candidate.complete, false);
});

test("a currency quote from another number cannot be lent to this price", () => {
  // «بـ 3,000 او 21 ريال سعودي»: the rial belongs to the 21. The model's quote
  // is grounded in the message, but it is not the phrase beside the 3,000.
  const text = "كبير (XL): 34×24 سم — بـ 3,000 او 21 ريال سعودي";
  const {
    candidates: [candidate],
  } = normalizeProductExtractionResponse(
    JSON.stringify({
      products: [
        {
          sourceMessageIds: ["m1"],
          evidence_spans: {},
          data: {
            name: "كبير (XL)",
            sku: null,
            aliases: [],
            description: "كبير (XL): 34×24 سم — بـ 3,000 او 21 ريال سعودي",
            price: "3000",
            currency: "SAR",
            availability: null,
            variants: [],
            features: [],
            specifications: [],
            accessories: [],
          },
          evidence: {
            name: "كبير (XL)",
            sku: null,
            aliases: null,
            description: text,
            price: "3,000",
            currency: "ريال سعودي",
            availability: null,
          },
          confidence: {
            name: 0.9,
            sku: 0,
            aliases: 0,
            description: 0.9,
            price: 0.9,
            currency: 0.9,
            availability: 0,
          },
        },
      ],
      nonProductMessageIds: [],
    }),
    [source("m1", text)],
    { workspaceCountry: "YE" },
  );

  assert.equal(candidate.data.price, "3000");
  assert.equal(candidate.data.currency, null);
  assert.equal(candidate.evidence.currency, null);
  assert.equal(candidate.confidence.currency, 0);
});

test("retain both correction and wholesale price tiers without guessing a preferred price", async () => {
  const { resolveExtractedPrice } = await import("./product-price-parsing.ts");
  for (const [sourceText, expected] of [
    [
      "قديم 5.500\nجديد 16.000\nسعودي 39",
      [
        ["قديم", "5500"],
        ["جديد", "16000"],
        ["سعودي", "39"],
      ],
    ],
    [
      "تعديل السعر الأصلي ب1000 العادي 700",
      [
        ["الأصلي", "1000"],
        ["العادي", "700"],
      ],
    ],
    [
      "سعر الجملة 5500\nسعر القطاعي 6700",
      [
        ["الجملة", "5500"],
        ["القطاعي", "6700"],
      ],
    ],
  ]) {
    const result = resolveExtractedPrice({
      sourceText,
      claimed: null,
      evidenceQuote: null,
    });
    assert.deepEqual(
      result.options.map((o) => [o.label, o.price]),
      expected,
    );
    assert.equal(result.status, "ambiguous");
    assert.equal(result.price, null);
  }
});
