/**
 * product-extraction-live-eval-corpus.ts
 *
 * Golden corpus for LIVE extraction evaluation: merchant messages with
 * independently known answers, scored by `product-extraction-live-eval.ts`
 * against a real model call (see `scripts/eval-product-extraction.mjs`).
 *
 * This complements — not replaces — the deterministic corpus replay in
 * `product-extraction-corpus-eval.ts`, which feeds simulated model answers
 * through the normalizer. Here the model actually reads the messages, so
 * the numbers measure the model + prompt + normalizer together. Until this
 * existed, «is extraction good?» could only be answered by anecdote.
 *
 * Expected values describe the behavior the system intends TODAY (binary
 * product/not-product classification, shipping amounts counted as price
 * options, ...). Where today's behavior is a known gap, the case title
 * says so: the case then documents the gap with a passing score instead
 * of silently encoding an aspiration the system does not meet.
 *
 * Authoring rules that keep the corpus honest:
 * - `descriptionIncludes` fragments must be verbatim substrings of a source
 *   sentence (the simulated-perfect-answer test enforces this).
 * - `priceEvidence` / `currencyEvidence` / `availabilityEvidence` /
 *   `skuEvidence` are verbatim quotes used only to build simulated model
 *   answers offline; the scorer never reads them.
 * - Prices are expected in the normalizer's Latin-digit form ("25000").
 */

export type LiveEvalExpectedProduct = {
  /** Expected display name; authored as a verbatim phrase from the source. */
  name: string;
  sku?: string | null;
  descriptionIncludes?: string[];
  descriptionExcludes?: string[];
  /** Exact expected main price, or null when no price should be claimed. */
  price: string | null;
  /** When the source carries several prices, either may be the claimed one. */
  priceAnyOf?: string[];
  priceStatus?: "confirmed" | "unquoted" | "ambiguous" | "missing";
  currency: string | null;
  availability?: "in_stock" | "out_of_stock" | "preorder" | null;
  /** Expected deterministic price options (all mentions), when relevant. */
  options?: Array<{
    price: string;
    label?: string | null;
    currency?: string | null;
  }>;
  // Verbatim evidence quotes for offline simulation only (not scored):
  priceEvidence?: string | null;
  currencyEvidence?: string | null;
  availabilityEvidence?: string | null;
  skuEvidence?: string | null;
  /** Source the simulated answer cites; default: first source containing `name`. */
  sourceId?: string;
};

export type LiveEvalCase = {
  id: string;
  title: string;
  /** Workspace country for currency resolution; defaults to "YE" in the runner. */
  workspaceCountry?: string | null;
  sources: Array<{ id: string; text: string }>;
  expectedProducts: LiveEvalExpectedProduct[];
  expectedNonProductSourceIds?: string[];
};

const REFERENCE_AD = `2في1

🥚 🐉 جهاز بيض التنين 🐉🥚

يجمع جهاز عرض ضوء المجرة بين جهاز عرض ومصباح إضاءة ليلية ومشغل موسيقى في جهاز واحد.

ويجلب جهاز عرض ضوء النجوم سماء الليل المرصعة بالنجوم إلى الداخل.

يتميز الجهاز بمكبر صوت بلوتوث مدمج. قم بتوصيل جهازك عبر البلوتوث لتشغيل الموسيقى.

جهاز التحكم عن بعد والمؤقت التلقائي سهل الاستخدام.

جهاز عرض فريد من نوعه، هدية رائعة للأولاد والبنات.

السعر 4750 ريال.

السعر فقط للجنوب 14250 ريال.`;

export const GOLDEN_EXTRACTION_CASES: LiveEvalCase[] = [
  {
    id: "reference-dragon-egg",
    title:
      "Reference ad from the 2026-12-21 audit: two prices, a regional label, prose description",
    sources: [{ id: "ref-1", text: REFERENCE_AD }],
    expectedProducts: [
      {
        name: "جهاز بيض التنين",
        descriptionIncludes: [
          "يجمع جهاز عرض ضوء المجرة بين جهاز عرض ومصباح إضاءة ليلية ومشغل موسيقى في جهاز واحد",
          "يتميز الجهاز بمكبر صوت بلوتوث مدمج",
          "هدية رائعة للأولاد والبنات",
        ],
        descriptionExcludes: ["4750", "14250"],
        price: null,
        priceAnyOf: ["4750", "14250"],
        priceStatus: "ambiguous",
        currency: "YER",
        options: [
          { price: "4750", currency: "YER" },
          { price: "14250", label: "للجنوب", currency: "YER" },
        ],
        priceEvidence: "السعر 4750 ريال.",
        currencyEvidence: "ريال",
      },
    ],
  },
  {
    id: "sar-single-price",
    title: "Single explicit Saudi-riyal price with Arabic-Indic digits",
    workspaceCountry: "SA",
    sources: [
      {
        id: "sar-1",
        text: [
          "زيت أفغاني أصلي للشعر",
          "خامة طبيعية 100% بدون مواد كيميائية",
          "السعر ١٢٥ ريال سعودي",
          "متوفر الآن، للطلب راسلنا واتساب",
        ].join("\n"),
      },
    ],
    expectedProducts: [
      {
        name: "زيت أفغاني",
        descriptionIncludes: ["خامة طبيعية 100% بدون مواد كيميائية"],
        descriptionExcludes: ["125"],
        price: "125",
        priceStatus: "confirmed",
        currency: "SAR",
        availability: "in_stock",
        priceEvidence: "السعر ١٢٥ ريال سعودي",
        currencyEvidence: "ريال سعودي",
        availabilityEvidence: "متوفر الآن",
      },
    ],
  },
  {
    id: "thousands-word-price",
    title: "«25 ألف ريال» must read as 25000 with a country-derived currency",
    sources: [
      {
        id: "thousands-1",
        text: [
          "عطر عود ملكي فاخر",
          "ثبات يدوم طوال اليوم",
          "السعر 25 ألف ريال",
        ].join("\n"),
      },
    ],
    expectedProducts: [
      {
        name: "عطر عود ملكي",
        descriptionIncludes: ["ثبات يدوم طوال اليوم"],
        descriptionExcludes: ["25000"],
        price: "25000",
        priceStatus: "confirmed",
        currency: "YER",
        priceEvidence: "السعر 25 ألف ريال",
        currencyEvidence: "ريال",
      },
    ],
  },
  {
    id: "no-price-inquiry",
    title: "Product offered with contact only: no price may be invented",
    sources: [
      {
        id: "inquiry-1",
        text: [
          "حقيبة جلد طبيعي إيطالي",
          "بطانة داخلية وقفل مغناطيسي",
          "للاستفسار والسعر راسلنا واتساب 7701234567",
        ].join("\n"),
      },
    ],
    expectedProducts: [
      {
        name: "حقيبة جلد طبيعي",
        descriptionIncludes: ["بطانة داخلية وقفل مغناطيسي"],
        descriptionExcludes: ["7701234567"],
        price: null,
        currency: null,
      },
    ],
  },
  {
    id: "out-of-stock",
    title: "«غير متوفر حالياً» grounds out_of_stock, price still extracted",
    sources: [
      {
        id: "oos-1",
        text: [
          "دفاية كهربائية 2000 واط",
          "حجم مناسب للغرف الصغيرة",
          "السعر 8500 ريال",
          "غير متوفر حالياً، نستقبل حجوزات",
        ].join("\n"),
      },
    ],
    expectedProducts: [
      {
        name: "دفاية كهربائية",
        descriptionIncludes: ["حجم مناسب للغرف الصغيرة"],
        price: "8500",
        priceStatus: "confirmed",
        currency: "YER",
        availability: "out_of_stock",
        priceEvidence: "السعر 8500 ريال",
        currencyEvidence: "ريال",
        availabilityEvidence: "غير متوفر حالياً",
      },
    ],
  },
  {
    id: "greeting-not-product",
    title: "Plain greeting and small talk must not become a product",
    sources: [
      {
        id: "greet-1",
        text: "السلام عليكم ورحمة الله\nكيف حالكم اليوم؟",
      },
    ],
    expectedProducts: [],
    expectedNonProductSourceIds: ["greet-1"],
  },
  {
    id: "purchase-request",
    title:
      "Purchase request («أبحث عن») — not an offer; binary classification today (known intent gap)",
    sources: [
      {
        id: "buy-1",
        text: "أبحث عن دفاية كهربائية بسعر مناسب\nمن يعرف مكاناً يبيعها؟",
      },
    ],
    expectedProducts: [],
    expectedNonProductSourceIds: ["buy-1"],
  },
  {
    id: "price-drop-announcement",
    title: "Price-drop announcement carries both the new and the old price",
    sources: [
      {
        id: "drop-1",
        text: "تخفيض خاص!\nحقيبة سفر كبيرة الآن بـ 100 ريال بدلاً من 125 ريال",
      },
    ],
    expectedProducts: [
      {
        name: "حقيبة سفر كبيرة",
        descriptionIncludes: ["تخفيض خاص"],
        price: null,
        priceAnyOf: ["100", "125"],
        priceStatus: "ambiguous",
        currency: "YER",
        options: [{ price: "100" }, { price: "125" }],
        priceEvidence: "الآن بـ 100 ريال",
        currencyEvidence: "ريال",
      },
    ],
  },
  {
    id: "two-products-two-messages",
    title: "Two products in two consecutive messages of one bundle",
    workspaceCountry: "SA",
    sources: [
      { id: "multi-1", text: "حقيبة سفر كبيرة\nالسعر 125 ريال سعودي" },
      { id: "multi-2", text: "معطف صوف شتوي\nالسعر 300 ريال سعودي" },
    ],
    expectedProducts: [
      {
        name: "حقيبة سفر كبيرة",
        price: "125",
        priceStatus: "confirmed",
        currency: "SAR",
        sourceId: "multi-1",
        priceEvidence: "السعر 125 ريال سعودي",
        currencyEvidence: "ريال سعودي",
      },
      {
        name: "معطف صوف",
        descriptionExcludes: ["300"],
        price: "300",
        priceStatus: "confirmed",
        currency: "SAR",
        sourceId: "multi-2",
        priceEvidence: "السعر 300 ريال سعودي",
        currencyEvidence: "ريال سعودي",
      },
    ],
  },
  {
    id: "grounded-sku",
    title: "Explicit SKU line grounds the SKU instead of generating one",
    workspaceCountry: "SA",
    sources: [
      {
        id: "sku-1",
        text: [
          "حقيبة ظهر عصرية",
          "رقم المنتج BAG-125",
          "السعر 200 ريال سعودي",
        ].join("\n"),
      },
    ],
    expectedProducts: [
      {
        name: "حقيبة ظهر عصرية",
        sku: "BAG-125",
        price: "200",
        priceStatus: "confirmed",
        currency: "SAR",
        priceEvidence: "السعر 200 ريال سعودي",
        currencyEvidence: "ريال سعودي",
        skuEvidence: "رقم المنتج BAG-125",
      },
    ],
  },
  {
    id: "bare-number-no-currency",
    title:
      "«السعر 3000 فقط» with no currency word: price kept, currency stays null",
    sources: [
      {
        id: "bare-1",
        text: "خلاط كهربائي قوي\nالسعر 3000 فقط بدون وصف العملة",
      },
    ],
    expectedProducts: [
      {
        name: "خلاط كهربائي",
        descriptionIncludes: ["خلاط كهربائي قوي"],
        price: "3000",
        currency: null,
        priceEvidence: "السعر 3000 فقط",
        currencyEvidence: null,
      },
    ],
  },
  {
    id: "marketing-not-product",
    title: "Bare store-wide discount banner is not a product extraction",
    sources: [
      {
        id: "promo-1",
        text: "خصم 50% على كل منتجاتنا!\nزوروا فرعنا اليوم في صنعاء",
      },
    ],
    expectedProducts: [],
    expectedNonProductSourceIds: ["promo-1"],
  },
  {
    id: "shipping-counted-as-option",
    title:
      "Delivery fee is counted as a price option today (known gap: shipping exclusion deferred)",
    sources: [
      {
        id: "ship-1",
        text: [
          "مكنسة كهربائية قوية",
          "السعر 6000 ريال",
          "سعر التوصيل داخل المدينة 500 ريال",
        ].join("\n"),
      },
    ],
    expectedProducts: [
      {
        name: "مكنسة كهربائية",
        price: "6000",
        priceAnyOf: ["6000", "500"],
        priceStatus: "ambiguous",
        currency: "YER",
        options: [{ price: "6000" }, { price: "500" }],
        priceEvidence: "السعر 6000 ريال",
        currencyEvidence: "ريال",
      },
    ],
  },
];
