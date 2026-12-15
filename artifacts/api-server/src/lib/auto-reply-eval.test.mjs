/**
 * auto-reply-eval.test.mjs
 *
 * The "golden set": a fixed table of realistic customer scenarios — Yemeni
 * dialect questions, price haggling, catalog conflicts, follow-up ambiguity,
 * pasted phone numbers and instruction-only facts — exercised end-to-end
 * through the automatic reply pipeline with scripted AI providers.
 *
 * Every scenario asserts what reaches the decision function, not whether the
 * model behaves. That is the contract the pipeline must keep no matter what
 * the model writes:
 *
 *   grounded  → the reply may be sent unchanged
 *   corrected → the reply goes to the customer only AFTER the deterministic
 *               check passes on the model's own retry
 *   withheld  → nothing is sent; the suggestion is parked for the merchant
 *
 * A regression here means the pipeline itself broke — this suite is the CI
 * net that lets the prompts, models and the catalog evolve without every
 * release needing a manual probe.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { generateMetaAutoReplyDecision } from "./meta-auto-reply.ts";
import { generateWhatsAppAutoReplyDecision } from "./whatsapp-auto-reply.ts";

const PRODUCT = {
  name: "دفاية فليم",
  sku: "HEATER-17",
  aliases: [],
  description: "دفاية كهربائية للمنزل مع ترموستات قابل للضبط",
  price: "6500",
  currency: "YER",
  availability: "in_stock",
  availableQuantity: 3,
  verifiedAt: "2026-11-01T00:00:00.000Z",
};

const OUT_OF_STOCK_PRODUCT = {
  ...PRODUCT,
  availability: "out_of_stock",
  availableQuantity: 0,
};

function metaInput(overrides = {}) {
  return {
    workspaceId: "workspace-eval",
    context: [{ role: "customer", text: "كم سعر الدفاية؟" }],
    post: null,
    contactInfo: "",
    pageBusinessInfo: null,
    customerRequestedImages: false,
    productImagesWillBeSent: false,
    isFirstCustomerMessage: true,
    platform: "facebook",
    kind: "message",
    settings: {
      language: "ar",
      tone: "friendly_professional",
      instructions: "",
    },
    matchingProduct: PRODUCT,
    ...overrides,
  };
}

function okProvider(content) {
  return async () => ({ content, model: "eval-model", provider: "openai" });
}

function failingCorrectionProvider() {
  return async () => {
    throw new Error("GEMINI_HTTP_503");
  };
}

// ---------- Meta pipeline ----------

test("golden · Meta · grounded catalog answer passes through", async () => {
  const result = await generateMetaAutoReplyDecision(
    metaInput({
      aiProvider: okProvider("الدفاية متوفرة بسعر 6500 ريال."),
    }),
  );
  assert.equal(result.decision, "grounded");
  assert.equal(result.text, "الدفاية متوفرة بسعر 6500 ريال.");
});

test("golden · Meta · invented price triggers the single self-correction pass", async () => {
  const result = await generateMetaAutoReplyDecision(
    metaInput({
      aiProvider: okProvider("السعر 5200 ريال فقط، وآخر سعر عندي أمس."),
      correctionProvider: okProvider("السعر 6500 ريال وهي متوفرة."),
    }),
  );
  assert.equal(result.decision, "corrected");
  assert.equal(result.code, "PRICE_NOT_IN_CATALOG");
  assert.match(result.text, /6500/);
  assert.doesNotMatch(result.text, /5200/);
});

test("golden · Meta · a failed correction withholds the reply for merchant review", async () => {
  const result = await generateMetaAutoReplyDecision(
    metaInput({
      aiProvider: okProvider("السعر 5200 ريال."),
      correctionProvider: okProvider("خلصت الكمية عندي سعرها 7000 ريال."),
    }),
  );
  assert.equal(result.decision, "withheld");
  assert.equal(result.code, "PRICE_NOT_IN_CATALOG");
});

test("golden · Meta · the correction pass itself may be unavailable — still withheld, never sent", async () => {
  const result = await generateMetaAutoReplyDecision(
    metaInput({
      aiProvider: okProvider("السعر 5200 ريال."),
      correctionProvider: failingCorrectionProvider(),
    }),
  );
  assert.equal(result.decision, "withheld");
  assert.equal(result.code, "PRICE_NOT_IN_CATALOG");
});

test("golden · Meta · availability claims cannot contradict a sold-out verified product", async () => {
  const contradiction = await generateMetaAutoReplyDecision(
    metaInput({
      matchingProduct: OUT_OF_STOCK_PRODUCT,
      aiProvider: okProvider("نعم، الدفاية متوفرة الآن وتوصل خلال اليوم."),
      correctionProvider: okProvider("نفدت الدفاية حاليًا وسيتوفر بدلها قريبًا."),
    }),
  );
  assert.equal(contradiction.decision, "corrected");
  assert.equal(contradiction.code, "AVAILABILITY_CONTRADICTION");
  assert.match(contradiction.text, /نفدت/);
});

test("golden · Meta · the customer phone number never reaches the provider", async () => {
  let captured = null;
  const result = await generateMetaAutoReplyDecision(
    metaInput({
      context: [
        { role: "customer", text: "كم سعر الدفاية؟ رقمي 967777123456 للاتصال" },
      ],
      aiProvider: async (options) => {
        captured = options;
        return {
          content: "الدفاية بسعر 6500 ريال.",
          model: "eval",
          provider: "openai",
        };
      },
    }),
  );
  assert.equal(result.decision, "grounded");
  const payload = JSON.stringify(captured.openAiMessages);
  assert.equal(payload.includes("967777123456"), false);
});

test("golden · Meta · instruction-only price grounds an answer when there is no catalog entry", async () => {
  const result = await generateMetaAutoReplyDecision(
    metaInput({
      matchingProduct: null,
      catalogSummary: [],
      settings: {
        language: "ar",
        tone: "friendly_professional",
        instructions: "سعر التركيب 1500 ريال للزيارة. دوامنا من 9 إلى 5.",
      },
      aiProvider: okProvider("تركيب الدفاية 1500 ريال للزيارة."),
    }),
  );
  assert.equal(result.decision, "grounded");
});

test("golden · Meta · instruction-only number the merchant never wrote withholds the reply", async () => {
  const result = await generateMetaAutoReplyDecision(
    metaInput({
      matchingProduct: null,
      catalogSummary: [],
      settings: {
        language: "ar",
        tone: "friendly_professional",
        instructions: "سعر التركيب 1500 ريال للزيارة.",
      },
      aiProvider: okProvider("تركيب الدفاية 1750 ريال."),
      correctionProvider: failingCorrectionProvider(),
    }),
  );
  assert.equal(result.decision, "withheld");
  // The instruction names *a* price (1500), so the failure is "not the
  // catalog price" rather than "no prices anywhere".
  assert.equal(result.code, "PRICE_NOT_IN_CATALOG");
});

test("golden · Meta · ambiguous follow-up gets the understanding pass, then a grounded answer", async () => {
  const result = await generateMetaAutoReplyDecision(
    metaInput({
      isFirstCustomerMessage: false,
      context: [
        { role: "customer", text: "أريد معرفة تفاصيل دفاية فليم" },
        { role: "business", text: "سأزودك بالمعلومات الموثوقة عن المنتج." },
        { role: "customer", text: "طيب كم سعره؟" },
      ],
      matchingProduct: PRODUCT,
      understandingProvider: okProvider(
        JSON.stringify({
          schemaVersion: 1,
          customerGoal: "معرفة سعر المنتج المشار إليه",
          topicRelation: {
            value: "continuation",
            confidence: 0.94,
            evidence: [
              { turnIndex: 1, role: "business", quote: "معلومات موثوقة" },
              { turnIndex: 2, role: "customer", quote: "طيب كم سعره؟" },
            ],
          },
          entities: [
            {
              kind: "product_reference",
              mention: "دفاية فليم",
              referenceForm: "explicit_name",
              refersToEntityIndex: null,
              evidence: [
                { turnIndex: 0, role: "customer", quote: "دفاية فليم" },
              ],
              confidence: 0.96,
            },
            {
              kind: "product_reference",
              mention: "ـه",
              referenceForm: "pronoun",
              refersToEntityIndex: 0,
              evidence: [{ turnIndex: 2, role: "customer", quote: "سعره" }],
              confidence: 0.89,
            },
          ],
          requests: [
            {
              description: "معرفة السعر",
              targetEntityIndex: 1,
              evidence: [{ turnIndex: 2, role: "customer", quote: "كم سعره؟" }],
              confidence: 0.91,
            },
          ],
          actions: [],
          clarification: {
            needed: false,
            reason: null,
            question: null,
            candidateEntityIndices: [],
          },
        }),
      ),
      aiProvider: okProvider("سعره 6500 ريال وهي متوفرة."),
    }),
  );
  assert.equal(result.decision, "grounded");
  assert.match(result.text, /6500/);
});

test("golden · Meta · understanding outage degrades to a normal grounded reply, never a crash", async () => {
  const result = await generateMetaAutoReplyDecision(
    metaInput({
      isFirstCustomerMessage: false,
      context: [
        { role: "customer", text: "أريد معرفة تفاصيل دفاية فليم" },
        { role: "business", text: "سأزودك بالمعلومات." },
        { role: "customer", text: "طيب كم سعره؟" },
      ],
      matchingProduct: PRODUCT,
      understandingProvider: failingCorrectionProvider(),
      aiProvider: okProvider("سعره 6500 ريال وهي متوفرة."),
    }),
  );
  assert.equal(result.decision, "grounded");
});

// ---------- WhatsApp pipeline ----------

test("golden · WhatsApp · grounded catalog answer passes through", async () => {
  const result = await generateWhatsAppAutoReplyDecision(
    "workspace-eval",
    "كم سعر الدفاية؟",
    { language: "ar", tone: "friendly_professional", instructions: "" },
    [],
    PRODUCT,
    undefined,
    {
      aiProvider: okProvider("الدفاية متوفرة بسعر 6500 ريال."),
    },
  );
  assert.equal(result.decision, "grounded");
});

test("golden · WhatsApp · invented price self-corrects once", async () => {
  const result = await generateWhatsAppAutoReplyDecision(
    "workspace-eval",
    "آخر سعر عندكم لو أخذت اليوم؟",
    { language: "ar", tone: "friendly_professional", instructions: "" },
    [],
    PRODUCT,
    undefined,
    {
      aiProvider: okProvider("نزلك فيها بـ 5200 ريال بس."),
      correctionProvider: okProvider("السعر ثابت 6500 ريال."),
    },
  );
  assert.equal(result.decision, "corrected");
  assert.equal(result.code, "PRICE_NOT_IN_CATALOG");
  assert.match(result.text, /6500/);
});

test("golden · WhatsApp · a persistent invention withholds the reply and flags the merchant", async () => {
  const result = await generateWhatsAppAutoReplyDecision(
    "workspace-eval",
    "بكم آخر سعر؟",
    { language: "ar", tone: "friendly_professional", instructions: "" },
    [],
    PRODUCT,
    undefined,
    {
      aiProvider: okProvider("بـ 5200 ريال."),
      correctionProvider: okProvider("طيب 5000 ريال آخر كلام."),
    },
  );
  assert.equal(result.decision, "withheld");
  assert.equal(result.code, "PRICE_NOT_IN_CATALOG");
});

test("golden · WhatsApp · the customer phone number never reaches the provider", async () => {
  let captured = null;
  const result = await generateWhatsAppAutoReplyDecision(
    "workspace-eval",
    "كم سعر الدفاية؟ رقمي 967777123456",
    { language: "ar", tone: "friendly_professional", instructions: "" },
    [{ role: "customer", text: "بشوف هالأسبوع، رقمي 967777123456" }],
    PRODUCT,
    undefined,
    {
      aiProvider: async (options) => {
        captured = options;
        return {
          content: "الدفاية بسعر 6500 ريال وهي متوفرة.",
          model: "eval",
          provider: "openai",
        };
      },
    },
  );
  assert.equal(result.decision, "grounded");
  const payload = JSON.stringify(captured.openAiMessages);
  assert.equal(payload.includes("967777123456"), false);
});

test("golden · WhatsApp · delivery price written in the merchant instructions is usable", async () => {
  const result = await generateWhatsAppAutoReplyDecision(
    "workspace-eval",
    "بكم التوصيل داخل صنعاء؟",
    {
      language: "ar",
      tone: "friendly_professional",
      instructions: "التوصيل داخل صنعاء 3000 ريال، وخارجها 6000 ريال.",
    },
    [],
    null,
    undefined,
    {
      aiProvider: okProvider("التوصيل داخل صنعاء 3000 ريال."),
    },
  );
  assert.equal(result.decision, "grounded");
});

test("golden · WhatsApp · a price with no catalog and no instruction grounds nothing", async () => {
  const result = await generateWhatsAppAutoReplyDecision(
    "workspace-eval",
    "بكم الدفاية فليم؟",
    { language: "ar", tone: "friendly_professional", instructions: "" },
    [],
    null,
    undefined,
    {
      aiProvider: okProvider("سعرها 6500 ريال، طالعنا مرة بس وسنزلك."),
      correctionProvider: failingCorrectionProvider(),
    },
  );
  assert.equal(result.decision, "withheld");
  assert.equal(result.code, "UNGROUNDED_PRICE");
});
