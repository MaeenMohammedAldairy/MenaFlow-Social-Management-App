/**
 * product-extraction-card-copy.ts
 *
 * The derivations the extraction review card and the reprocess action need for
 * what the run *did*, as opposed to what the model found.
 *
 * Both used to be improvised at the call site. A card said nothing about the
 * group's photos, so a price read from text alone looked identical to a price
 * read from text and three pictures — and an "أُعيد التحليل" notice was shown
 * whether or not anything had been armed, which is how a re-extraction that the
 * server refused as already-covered read as success for days.
 *
 * The wording comes from the server: `reviewReasons` for what is still
 * unanswered, the fact records with their quotes for what was found, and
 * `vision_images` for how many photos were read. This module only turns counts
 * into a line and decides when a line has to be shown. Pure and separate from
 * `product-catalog-api.ts` because that one imports the generated client, so a
 * node test cannot read it.
 */

/** How many of the group's photos the model actually read. */
export type ProductExtractionVisionCounts = {
  sent?: number;
  stored?: number;
  used?: number;
  folded?: number;
  pending?: number;
  unread?: number;
};

/**
 * «قُرئت 4 من 4 صور», or `null` when there were no photos to read.
 *
 * The denominator includes images that never arrived, so a partial download is
 * not presented as a complete reading.
 */
export function productExtractionVisionLine(
  counts: ProductExtractionVisionCounts | null | undefined,
): string | null {
  if (!counts) return null;
  const total = Math.max(0, counts.sent ?? 0, counts.stored ?? 0);
  const used = Math.min(total, Math.max(0, counts.used ?? 0));
  if (total === 0) return null;
  if (used >= total) {
    return total === 1 ? "قُرئت الصورة مع النص." : `قُرئت ${total} من ${total} صور مع النص.`;
  }
  return `قُرئت ${used} من ${total} صورة — قد تنقص معلومة مكتوبة في الباقي.`;
}

/**
 * Why the price line says «غير مستخرج», in one line under it — or `null` when
 * a price was extracted and there is nothing to explain.
 *
 * The two cases lead to different fixes, so they must not read the same: a
 * price missing while photos went unread may simply not have been seen yet,
 * and a re-extraction after those photos land can find it; a price missing
 * from a fully read message was never written, and only the merchant's own
 * typing will supply it.
 */
export function missingPriceHint(extractedData: {
  priceLabel?: string | null;
  price?: string | number | null;
  vision_images?: ProductExtractionVisionCounts | null;
}): string | null {
  const hasPrice =
    (typeof extractedData.priceLabel === "string" &&
      extractedData.priceLabel.trim().length > 0) ||
    (typeof extractedData.price === "string" &&
      extractedData.price.trim().length > 0) ||
    (typeof extractedData.price === "number" &&
      Number.isFinite(extractedData.price) &&
      extractedData.price > 0);
  if (hasPrice) return null;
  if ((extractedData.vision_images?.unread ?? 0) > 0) {
    return "السعر غير مستخرج. قد يكون في الصور التي لم تُقرأ بعد — أعد الاستخراج بعد اكتمال الصور.";
  }
  return "السعر غير مستخرج من هذه الرسالة.";
}

/** One size of an advertisement that lists several, as the card shows it. */
export type ProductExtractionVariantLine = {
  label: string;
  price: string;
  /** The size's price as the server formatted it, when the currency is known. */
  priceLabel: string | null;
  quote: string | null;
};

/**
 * The sizes stored on a suggestion, or `[]`. Malformed entries are dropped
 * rather than shown: a size is a product the merchant will pay for, so it has
 * to be a label and a price the extraction actually stored.
 */
export function productExtractionVariants(
  extractedData: unknown,
): ProductExtractionVariantLine[] {
  const data = (extractedData ?? {}) as { variants?: unknown };
  if (!Array.isArray(data.variants)) return [];
  const variants: ProductExtractionVariantLine[] = [];
  for (const entry of data.variants) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const label = typeof record.label === "string" ? record.label.trim() : "";
    const price = typeof record.price === "string" ? record.price.trim() : "";
    if (!label || !price) continue;
    if (variants.some((variant) => variant.label === label)) continue;
    variants.push({
      label,
      price,
      priceLabel: typeof record.priceLabel === "string" ? record.priceLabel : null,
      quote: typeof record.quote === "string" ? record.quote : null,
    });
  }
  return variants;
}

/** The reprocess endpoint's answer for one suggestion. */
export type ReprocessResult = {
  /** Whether any job of the group was armed for a new run. */
  queued?: boolean;
  /** Members that had a job and got it back. */
  reopened?: number;
  /** Members that had no job at all and got one. */
  created?: number;
  /** Whether the extraction worker is running at all. */
  workerEnabled?: boolean;
};

export type ReprocessNotice = {
  title: string;
  message: string;
  tone: "info" | "success" | "error";
};

/**
 * What to tell the merchant after re-arming one or more groups.
 *
 * Three outcomes, and the difference between them is the whole point: a job
 * that was armed, a group that was already covered at this ruleset version, and
 * a job that is armed but will not run because the worker is switched off. Only
 * the first deserves a green check.
 */
export function productExtractionReprocessNotice(
  results: readonly ReprocessResult[],
): ReprocessNotice {
  const armed = results.reduce(
    (total, result) => total + (result.reopened ?? 0) + (result.created ?? 0),
    0,
  );
  const queuedCount = results.filter((result) => result.queued).length;
  if (results.some((result) => result.workerEnabled === false)) {
    return {
      title: "أُعيد الإدخال إلى الطابور، لكن خادم التحليل متوقف",
      message:
        "لن تبدأ نسخة جديدة حتى يُشغَّل عامل الاستخراج (WHATSAPP_PRODUCT_EXTRACTION_WORKER_ENABLED).",
      tone: "info",
    };
  }
  if (queuedCount === 0 || armed === 0) {
    return {
      title: "لم تبدأ نسخة جديدة",
      message:
        "مجموعة هذه الرسائل حُلِّلت سابقًا بنفس القواعد، فلا شيء يُعاد قراءته. أضف رسالة أو صورة إلى المجموعة، أو اختر إعادة التحليل من نسخة أقدم.",
      tone: "info",
    };
  }
  return {
    // Singular for one message, plural for a selection: the same string for both
    // is how a bulk action and a single row become indistinguishable at a glance.
    title: armed === 1 ? "أُعيدت الرسالة إلى التحليل" : "أُعيدت الرسائل إلى التحليل",
    message:
      armed === 1
        ? "سُجِّلت هذه الرسالة في الطابور، وستظهر نسخة جديدة من اقتراحها بعد اكتمال التحليل."
        : `سُجِّلت ${armed} رسالة في الطابور، وستظهر نسخة جديدة من اقتراح كل مجموعة بعد اكتمال التحليل.`,
    tone: "success",
  };
}

/** One fact as the extraction stored it: a value plus the words that prove it. */
export type ProductExtractionFactSignal = {
  value?: string | null;
  /** The literal phrase in the source message the value was taken from. */
  quote?: string | null;
  /** False when the value appeared in no quote: a lead, not a fact. */
  verified?: boolean;
};

const FACT_GROUPS: ReadonlyArray<readonly [string, string]> = [
  ["features", "مزايا"],
  ["specifications", "مواصفات"],
  ["accessories", "ملحقات"],
];

export type ProductExtractionFactLine = {
  key: string;
  /** The group label and the value, e.g. «مزايا: 12 رأس تدليك». */
  text: string;
  /** False when nothing in the message backs the value. */
  verified: boolean;
};

/**
 * The structured parts of the offer, one line each, unverified ones marked.
 *
 * A fact is worth a line because it is the merchant's own wording with a
 * location in the message; it is worth marking because a value the model produced
 * without a quote is exactly the kind of line a publication should not repeat.
 */
export function productExtractionFactLines(extractedData: unknown): ProductExtractionFactLine[] {
  const data = (extractedData ?? {}) as Record<string, unknown>;
  const lines: ProductExtractionFactLine[] = [];
  for (const [field, label] of FACT_GROUPS) {
    const facts = data[field];
    if (!Array.isArray(facts)) continue;
    for (const [index, fact] of facts.entries()) {
      const record = (fact ?? {}) as ProductExtractionFactSignal;
      const value = typeof record.value === "string" ? record.value.trim() : "";
      if (!value) continue;
      lines.push({
        key: `${field}-${index}`,
        text: `${label}: ${value}`,
        verified: record.verified !== false,
      });
    }
  }
  return lines;
}

// Compare loaded sources, never join them. A generated catalog SKU, an
// unattributed sender, a customer quote or a name alone is not evidence.
export function comparableOffers(rows: readonly {
  id: string; classification: string; status: string; senderRole: string;
  sources: readonly {text:string; supplierKey?:string; groupName?:string|null; senderName?:string|null}[];
  extractedData: {sku?:string|null; name?:string|null; priceLabel?:string|null};
}[]) {
  const index = new Map<string, Map<string,string>>();
  const offers = new Map<string, {key:string; source:string}>();
  for (const row of rows) {
    const source = row.sources[0];
    const scope = source?.supplierKey;
    const {sku,name,priceLabel} = row.extractedData;
    if (!scope || !name?.trim() || !priceLabel || !sku || !/^(?=.*\d)[a-z\d-]{4,24}$/i.test(sku) ||
        row.senderRole === 'customer' || row.status === 'dismissed' || row.classification !== 'product' ||
        row.sources.some(s => s.supplierKey !== scope) ||
        !row.sources.some(s => s.text.toUpperCase().split(/[^A-Z0-9-]+/).includes(sku.toUpperCase()))) continue;
    const key = JSON.stringify([name.trim().replace(/\s+/g,' ').toLowerCase(),sku.toUpperCase()]);
    const prices = index.get(key) ?? new Map<string,string>();
    const label = [source.groupName,source.senderName].filter(Boolean).join(' · ');
    if (!prices.has(scope)) prices.set(scope,`${label || 'مصدر آخر'}: ${priceLabel}`);
    index.set(key,prices);
    offers.set(row.id,{key,source:scope});
  }
  const comparisons = new Map<string,string[]>();
  for (const [id,{key,source}] of offers) {
    const prices = index.get(key)!;
    if (prices.size > 1) comparisons.set(id,[...prices].filter(([scope])=>scope!==source).slice(0,3).map(([,line])=>line));
  }
  return comparisons;
}
