import { Router } from "express";
import { and, eq } from "drizzle-orm";

import { db, products, workspaces, type ProductFactRecord } from "@workspace/db";

import { requireWorkspace, requestWorkspaceId } from "../lib/workspace-context";
import { requireOwnerId } from "../lib/owner-access";
import { requireProductWriter } from "../lib/product-intake-service.ts";
import {
  missingProductFieldMessages,
  productPublicationBlockers,
} from "../lib/product-draft-policy";
import { formatProductPrice } from "../lib/product-price-format.ts";
import {
  finalizeProductPostText,
  INSTAGRAM_CAPTION_LIMIT,
  productPostText,
  validateProductPostText,
  type ProductPostTextProblem,
} from "../lib/product-post-text.ts";
import {
  callMeteredAiProvider,
  SubscriptionAiQuotaError,
  textAiProviderOptions,
} from "../lib/metered-ai-provider.ts";
import {
  classifyAiRouteError,
  sanitizeAiGeneratedPostDraft,
} from "../lib/ai-route-error.ts";
import {
  errorPayload,
  errorStatus,
  subscriptionDenial,
} from "../lib/subscription-denial.ts";
import { logger } from "../lib/logger.ts";

/**
 * The text of a product post: generated, written, or cleared — three small
 * operations that all end in the same column.
 *
 * Why they are their own endpoints instead of fields on `PUT /social/products/:id`:
 * that endpoint replaces every field it knows, and the product editor sends the
 * fields it renders. A text living there would be erased by any save that did
 * not happen to carry it — including saves made by the extraction screen that
 * has never heard of it. Here the text is only ever written by the two calls
 * below, and `parseProductInput` does not know the column at all.
 */
const router = Router();

/**
 * Raised inside the metered call when the model's answer is not usable. Because
 * it is thrown before the metered helper returns, the unit it consumed is
 * refunded there; the caller only has to answer the merchant.
 */
class ProductPostTextRejected extends Error {
  readonly problem: ProductPostTextProblem;

  constructor(verdict: { code: ProductPostTextProblem; message: string }) {
    // `message` carries the merchant-facing sentence; the code goes in `problem`.
    super(verdict.message);
    this.name = "ProductPostTextRejected";
    this.problem = verdict.code;
  }
}

const TONE_LABELS: Record<string, string> = {
  professional: "احترافية وواضحة",
  friendly: "ودودة وقريبة من الجمهور",
  promotional: "تسويقية من دون مبالغة",
  concise: "مختصرة ومباشرة",
};

const PROMPT_VERSION = "product-post-v1";

function isTone(value: unknown): value is keyof typeof TONE_LABELS {
  return typeof value === "string" && Object.hasOwn(TONE_LABELS, value);
}

function isChannel(value: unknown): value is "facebook" | "instagram" {
  return value === "facebook" || value === "instagram";
}

/**
 * The prompt is written here and not in the app: the facts a post must not
 * change (price, availability) are only trustworthy if the server states them,
 * and a wording fix should not require shipping a new build.
 */
function buildPrompt(input: {
  product: typeof products.$inferSelect;
  businessName: string | null;
  tone: string;
  channel: "facebook" | "instagram";
}): string {
  const { product } = input;
  const priceLabel = formatProductPrice(product.price, product.currency);
  const availability =
    product.availability === "in_stock"
      ? "متوفر"
      : product.availability === "out_of_stock"
        ? "غير متوفر"
        : product.availability === "preorder"
          ? "متاح للطلب المسبق"
          : null;
  // Features, specifications and accessories are the facts the merchant
  // actually verified, and they were the one part of the product the prompt
  // never saw: the model was asked to describe a product from its name and a
  // paragraph while the details sat unread in three jsonb columns. Verified
  // facts only — an unverified extraction is a guess, and a guess in an
  // advertisement is a claim the shop has to honour.
  const verifiedValues = (records: readonly ProductFactRecord[], limit: number) =>
    records
      .filter((record) => record.verified && record.value.trim())
      .map((record) => record.value.trim())
      .slice(0, limit);
  const features = verifiedValues(product.features, 6);
  const specifications = verifiedValues(product.specifications, 6);
  const accessories = verifiedValues(product.accessories, 4);

  const facts = [
    `اسم المنتج: ${product.name}`,
    product.description.trim()
      ? `وصف التاجر: ${product.description.trim().slice(0, 900)}`
      : "",
    priceLabel ? `السعر: ${priceLabel}` : "",
    availability ? `التوفر: ${availability}` : "",
    features.length > 0 ? `المزايا: ${features.join(" · ")}` : "",
    specifications.length > 0
      ? `المواصفات: ${specifications.join(" · ")}`
      : "",
    accessories.length > 0 ? `الملحقات: ${accessories.join(" · ")}` : "",
    input.businessName?.trim() ? `اسم النشاط: ${input.businessName.trim()}` : "",
  ].filter(Boolean);

  return [
    `اكتب منشوراً تسويقياً واحداً بالعربية الفصحى السهلة لمنتج، لجمهور في اليمن والمنطقة العربية، مناسباً لـ${input.channel === "instagram" ? "إنستغرام" : "فيسبوك"}.`,
    "ابدأ بفائدة يلمسها العميل في سطر واحد، ثم سطر إلى سطرين من التفاصيل المذكورة فقط.",
    "اذكر السعر والتوفر إن ذُكرا هنا، كما هما حرفياً، مرة واحدة.",
    "لا تختلق خصماً أو شحناً أو ضماناً أو رابطاً أو رقم تواصل أو مواصفات غير مذكورة.",
    // Without this the model lists every specification it is given, and the post
    // reads as a spec sheet. Three or four details sell; twelve read like a
    // manual, and Instagram truncates the caption before the price.
    "اختر من المزايا والمواصفات والملحقات أهم ما يهم العميل — ثلاثة تفاصيل على الأكثر — واترك الباقي.",
    "اختم بدعوة قصيرة للطلب عبر الرسائل.",
    "اكتب النص فقط، بلا عناوين ولا مقدمات ولا علامات تنسيق، وبأقل من 600 حرف.",
    `النبرة: ${TONE_LABELS[input.tone] ?? TONE_LABELS.promotional}.`,
    "حقائق المنتج:",
    ...facts,
  ].join("\n");
}

router.post(
  "/social/products/:id/post-text/generate",
  requireWorkspace,
  requireProductWriter,
  async (req, res) => {
    const ownerId = requireOwnerId(req, res);
    if (!ownerId) return;
    const workspaceId = requestWorkspaceId(req);
    const productId = String(req.params.id ?? "").trim();
    if (!productId) {
      res.status(400).json({ error: "معرّف المنتج غير صالح." });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    if (body.tone !== undefined && !isTone(body.tone)) {
      res.status(400).json({ error: "النبرة المختارة غير معروفة." });
      return;
    }
    const tone = isTone(body.tone) ? body.tone : "promotional";
    const rawChannels = Array.isArray(body.channels) ? body.channels : [];
    if (rawChannels.length > 0 && !rawChannels.every(isChannel)) {
      res.status(400).json({ error: "القنوات المختارة غير صالحة." });
      return;
    }
    // No channels given means «assume the strictest»: a text that cannot go to
    // Instagram is a text the merchant will discover too late.
    const channels = rawChannels.length > 0
      ? rawChannels
      : (["instagram", "facebook"] as const);
    const channel = channels.includes("instagram") ? "instagram" : "facebook";

    const [product] = await db
      .select()
      .from(products)
      .where(
        and(eq(products.id, productId), eq(products.workspaceId, workspaceId)),
      )
      .limit(1);
    if (!product) {
      res.status(404).json({ error: "لم يتم العثور على المنتج." });
      return;
    }

    // A generated post cannot paper over missing data: without a name and a
    // description the model has nothing true to say.
    const blockers = productPublicationBlockers({
      name: product.name,
      description: product.description,
      price: product.price,
      currency: product.currency,
      availability: product.availability,
      mediaUrls: product.mediaUrls,
    });
    if (blockers.length > 0) {
      res.status(409).json({
        error: `أكمل بيانات المنتج قبل توليد النص: ${missingProductFieldMessages(blockers).join(" و")}.`,
        code: "PRODUCT_FIELDS_INCOMPLETE",
        missingFields: blockers,
        missingFieldMessages: missingProductFieldMessages(blockers),
      });
      return;
    }

    const [workspace] = await db
      .select({ name: workspaces.name })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId))
      .limit(1);

    const abortController = new AbortController();
    const handleClose = () => {
      if (!res.writableEnded) abortController.abort();
    };
    res.on("close", handleClose);
    try {
      // Facts the model is not trusted with are put back here, then checked: a
      // draft advertising another price never reaches the product row.
      const draftFrom = (content: string) =>
        finalizeProductPostText(sanitizeAiGeneratedPostDraft(content), product);

      const generated = await callMeteredAiProvider(
        workspaceId,
        {
          preferredProvider: body.provider === "gemini" ? "gemini" : undefined,
          ...textAiProviderOptions({
            system: "أنت كاتب إعلانات لمتجر عربي. التزم بالحقائق المذكورة ولا تضف حقائق جديدة.",
            user: buildPrompt({
              product,
              businessName: workspace?.name ?? null,
              tone,
              channel,
            }),
          }),
          temperature: 0.7,
          maxTokens: 700,
          timeoutMs: 30_000,
          signal: abortController.signal,
        },
        // A draft we refuse is not a draft the merchant paid for. Throwing here
        // refunds the unit; the same pure pair runs again below, on the same
        // content, to produce the text that gets stored.
        (result) => {
          abortController.signal.throwIfAborted();
          const assessed = validateProductPostText({
            text: draftFrom(result.content),
            product,
            channels,
          });
          if (!assessed.ok) throw new ProductPostTextRejected(assessed);
        },
      );

      const text = draftFrom(generated.content);
      const verdict = validateProductPostText({ text, product, channels });
      if (!verdict.ok) {
        res.status(errorStatus(verdict.code)).json(
          errorPayload(verdict.code, verdict.message),
        );
        return;
      }

      const generatedAt = new Date();
      await db
        .update(products)
        .set({
          postText: verdict.text,
          postTextSource: "ai",
          postTextMeta: {
            model: generated.model,
            provider: generated.provider,
            generatedAt: generatedAt.toISOString(),
            promptVersion: PROMPT_VERSION,
          },
          postTextUpdatedAt: generatedAt,
        })
        .where(
          and(eq(products.id, product.id), eq(products.workspaceId, workspaceId)),
        );

      res.json({
        text: verdict.text,
        source: "ai" as const,
        provider: generated.provider,
        model: generated.model,
        generatedAt: generatedAt.toISOString(),
      });
    } catch (error) {
      if (abortController.signal.aborted || res.writableEnded) return;
      if (error instanceof ProductPostTextRejected) {
        // The unit was refunded inside the metered call; all that is left is to
        // tell the merchant which fact the draft contradicted.
        res.status(errorStatus(error.problem)).json(
          errorPayload(error.problem, error.message),
        );
        return;
      }
      if (error instanceof SubscriptionAiQuotaError) {
        const denial = subscriptionDenial("aiGenerations", {
          used: error.used,
          limit: error.limit,
        });
        res.status(denial.status).json(denial.body);
        return;
      }
      const message = error instanceof Error ? error.message : "";
      if (message.startsWith("AI model")) {
        logger.warn(
          { workspaceId, productId, reason: "model_config" },
          "Product post text generation failed",
        );
        res.status(errorStatus("AI_MODEL_NAME_INVALID")).json(
          errorPayload(
            "AI_MODEL_NAME_INVALID",
            "إعداد نموذج الذكاء الاصطناعي غير صالح. راجع إعدادات الخدمة.",
          ),
        );
        return;
      }
      const classified = classifyAiRouteError(
        error,
        "تعذّر توليد نص المنشور الآن. أعد المحاولة بعد قليل.",
      );
      const code = classified.reason.startsWith("MISSING_")
        ? "MISSING_AI_PROVIDER_KEY"
        : "AI_PROVIDER_ERROR";
      logger.warn(
        { workspaceId, productId, reason: classified.reason },
        "Product post text generation failed",
      );
      res
        .status(classified.status)
        .json(errorPayload(code, classified.message));
    } finally {
      res.off("close", handleClose);
    }
  },
);

router.put(
  "/social/products/:id/post-text",
  requireWorkspace,
  requireProductWriter,
  async (req, res) => {
    const ownerId = requireOwnerId(req, res);
    if (!ownerId) return;
    const workspaceId = requestWorkspaceId(req);
    const productId = String(req.params.id ?? "").trim();
    if (!productId) {
      res.status(400).json({ error: "معرّف المنتج غير صالح." });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    if (body.text !== undefined && body.text !== null && typeof body.text !== "string") {
      res.status(400).json({ error: "نص المنشور غير صالح." });
      return;
    }

    const [product] = await db
      .select()
      .from(products)
      .where(
        and(eq(products.id, productId), eq(products.workspaceId, workspaceId)),
      )
      .limit(1);
    if (!product) {
      res.status(404).json({ error: "لم يتم العثور على المنتج." });
      return;
    }

    const requested = typeof body.text === "string" ? body.text.trim() : "";

    if (!requested) {
      // «استعادة النص التلقائي»: the column goes back to null, and the answer
      // carries the composed text so the screen has something to show.
      await db
        .update(products)
        .set({
          postText: null,
          postTextSource: null,
          postTextMeta: null,
          postTextUpdatedAt: new Date(),
        })
        .where(
          and(eq(products.id, product.id), eq(products.workspaceId, workspaceId)),
        );
      res.json({
        text: productPostText({ ...product, postText: null }),
        source: null,
        updatedAt: new Date().toISOString(),
      });
      return;
    }

    if (product.postText === requested) {
      // Re-saving what is already stored keeps its source and its timestamp: a
      // client that saves before publishing must not turn an accepted AI draft
      // into «the merchant wrote this».
      res.json({
        text: requested,
        source: product.postTextSource,
        ...(product.postTextUpdatedAt
          ? { updatedAt: product.postTextUpdatedAt.toISOString() }
          : {}),
      });
      return;
    }

    if (requested.length > INSTAGRAM_CAPTION_LIMIT) {
      res.status(409).json(
        errorPayload(
          "PRODUCT_POST_TEXT_TOO_LONG",
          `أقصى طول لنص المنشور ${INSTAGRAM_CAPTION_LIMIT} حرفاً (حد إنستغرام)، ونصك ${requested.length}. اختصره.`,
        ),
      );
      return;
    }

    // The merchant's own words are published as written — no line is appended
    // for him — but a text that contradicts the product's price is refused.
    const verdict = validateProductPostText({
      text: requested,
      product,
      channels: ["instagram", "facebook"],
    });
    if (!verdict.ok) {
      res
        .status(errorStatus(verdict.code))
        .json(errorPayload(verdict.code, verdict.message));
      return;
    }

    const updatedAt = new Date();
    await db
      .update(products)
      .set({
        postText: verdict.text,
        postTextSource: "manual",
        postTextMeta: null,
        postTextUpdatedAt: updatedAt,
      })
      .where(
        and(eq(products.id, product.id), eq(products.workspaceId, workspaceId)),
      );

    res.json({
      text: verdict.text,
      source: "manual" as const,
      updatedAt: updatedAt.toISOString(),
    });
  },
);

export default router;
