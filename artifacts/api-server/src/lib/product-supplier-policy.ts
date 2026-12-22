/**
 * Pure rules for workspace-level product suppliers and their offers.
 *
 * The database stores the durable rows; this module owns the decisions that
 * must agree everywhere: when an offer stops being current, which offer a
 * product prefers, and how the prices found by one extraction become offer
 * drafts before a human creates the catalog product.
 */

export type ProductSupplierOfferStatus = "active" | "superseded" | "expired";

export type SupplierOfferLike = {
  id: string;
  supplierId?: string | null;
  productId?: string | null;
  suggestionId?: string | null;
  label?: string | null;
  price?: string | number | null;
  currency?: string | null;
  rawPriceText?: string | null;
  status?: string | null;
  confidence?: string | number | null;
  observedAt?: Date | string | number | null;
  expiresAt?: Date | string | number | null;
};

export type SupplierOfferDraft = {
  supplierId: string;
  suggestionId: string;
  productId: null;
  label: string | null;
  price: string | null;
  currency: string | null;
  rawPriceText: string | null;
  status: "active";
  confidence: string | null;
  observedAt: Date;
  expiresAt: Date;
};

/** How long a supplier offer remains current without a newer observation. */
export const SUPPLIER_OFFER_TTL_MS = 30 * 24 * 60 * 60_000;

export const SUPPLIER_PREFERRED_PRICE_LABEL_MAX_LENGTH = 120;

function timestampMs(
  value: Date | string | number | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  const time =
    value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

export function supplierOfferExpiresAt(
  observedAt: Date | string | number,
  ttlMs: number = SUPPLIER_OFFER_TTL_MS,
): Date {
  const observed = timestampMs(observedAt);
  const base = observed === null ? Date.now() : observed;
  const ttl =
    Number.isFinite(ttlMs) && ttlMs >= 0 ? ttlMs : SUPPLIER_OFFER_TTL_MS;
  return new Date(base + ttl);
}

/**
 * The status a stored row effectively has now. An `active` row whose expiry
 * has passed is expired even if no worker has rewritten it yet; a superseded
 * row never becomes current again merely because its clock has not run out.
 */
export function effectiveSupplierOfferStatus(
  offer: SupplierOfferLike,
  now: Date = new Date(),
): ProductSupplierOfferStatus {
  if (offer.status === "superseded" || offer.status === "expired") {
    return offer.status;
  }
  const expiresAt = timestampMs(offer.expiresAt);
  if (expiresAt !== null && expiresAt <= now.getTime()) return "expired";
  return "active";
}

export function isSupplierOfferCurrent(
  offer: SupplierOfferLike,
  now: Date = new Date(),
): boolean {
  return effectiveSupplierOfferStatus(offer, now) === "active";
}

/** Normalizes a merchant-selected price label for storage/comparison. */
export function normalizePreferredPriceLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/\s+/g, " ").trim();
  if (
    !normalized ||
    normalized.length > SUPPLIER_PREFERRED_PRICE_LABEL_MAX_LENGTH
  ) {
    return null;
  }
  return normalized;
}

function normalizeLabel(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

function normalizeCurrency(value: string | null | undefined): string | null {
  const currency = value?.trim().toUpperCase() ?? "";
  return /^[A-Z]{3}$/.test(currency) ? currency : null;
}

function normalizeDecimal(
  value: string | number | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  const trimmedFraction = fraction.replace(/0+$/, "");
  return `${whole.replace(/^0+(?=\d)/, "")}${
    trimmedFraction ? `.${trimmedFraction}` : ""
  }`;
}

function decimalEqual(
  left: string | number | null | undefined,
  right: string | number | null | undefined,
): boolean {
  const a = normalizeDecimal(left);
  const b = normalizeDecimal(right);
  return a !== null && b !== null && a === b;
}

function confidenceValue(value: string | number | null | undefined): number {
  const numeric = typeof value === "string" ? Number(value) : value;
  return typeof numeric === "number" && Number.isFinite(numeric)
    ? Math.min(1, Math.max(0, numeric))
    : -1;
}

function compareOfferRecency(
  a: SupplierOfferLike,
  b: SupplierOfferLike,
): number {
  const aObserved = timestampMs(a.observedAt) ?? Number.NEGATIVE_INFINITY;
  const bObserved = timestampMs(b.observedAt) ?? Number.NEGATIVE_INFINITY;
  if (bObserved !== aObserved) return bObserved - aObserved;
  const confidenceDelta =
    confidenceValue(b.confidence) - confidenceValue(a.confidence);
  if (confidenceDelta !== 0) return confidenceDelta;
  return a.id.localeCompare(b.id);
}

/**
 * Chooses the offer that belongs to a product price.
 *
 * Exact label+amount wins, then exact amount+currency, then label. This lets a
 * variant product keep its own variant offer instead of whichever supplier
 * price happened to be observed last for the same catalog row.
 */
export function selectSupplierOfferForProduct(
  offers: readonly SupplierOfferLike[],
  criteria: {
    price?: string | number | null;
    currency?: string | null;
    label?: string | null;
  },
  now: Date = new Date(),
): SupplierOfferLike | null {
  const current = offers.filter((offer) => isSupplierOfferCurrent(offer, now));
  if (current.length === 0) return null;
  const wantedLabel = normalizeLabel(criteria.label);
  const wantedCurrency = normalizeCurrency(criteria.currency);
  const matchesPrice = (offer: SupplierOfferLike) =>
    criteria.price !== null &&
    criteria.price !== undefined &&
    decimalEqual(criteria.price, offer.price) &&
    wantedCurrency !== null &&
    normalizeCurrency(offer.currency) === wantedCurrency;
  const matchesLabel = (offer: SupplierOfferLike) =>
    wantedLabel.length > 0 && normalizeLabel(offer.label) === wantedLabel;

  const ranked = [...current].sort((a, b) => {
    const rank = (offer: SupplierOfferLike) => {
      if (matchesLabel(offer) && matchesPrice(offer)) return 0;
      if (matchesPrice(offer)) return 1;
      if (matchesLabel(offer)) return 2;
      return 3;
    };
    const rankDelta = rank(a) - rank(b);
    return rankDelta !== 0 ? rankDelta : compareOfferRecency(a, b);
  });
  return ranked[0] ?? null;
}

/** The supplier's preferred current offer, falling back to the newest current offer. */
export function selectPreferredSupplierOffer(
  offers: readonly SupplierOfferLike[],
  preferredPriceLabel: string | null | undefined,
  now: Date = new Date(),
): SupplierOfferLike | null {
  const preferredLabel = normalizePreferredPriceLabel(preferredPriceLabel);
  if (preferredLabel) {
    const byLabel = selectSupplierOfferForProduct(
      offers,
      { label: preferredLabel },
      now,
    );
    // `selectSupplierOfferForProduct` falls back to newest overall; only accept
    // that fallback when the newest really carries the preferred label.
    if (
      byLabel &&
      normalizeLabel(byLabel.label) === normalizeLabel(preferredLabel)
    ) {
      return byLabel;
    }
    const labeled = offers.filter(
      (offer) =>
        isSupplierOfferCurrent(offer, now) &&
        normalizeLabel(offer.label) === normalizeLabel(preferredLabel),
    );
    if (labeled.length > 0)
      return [...labeled].sort(compareOfferRecency)[0] ?? null;
    return null;
  }
  return selectSupplierOfferForProduct(offers, {}, now);
}

type ExtractionPriceOptionLike = {
  label?: string | null;
  price?: string | number | null;
  currency?: string | null;
  raw?: string | null;
  rawPriceText?: string | null;
};

type ExtractionVariantLike = {
  label?: string | null;
  price?: string | number | null;
  evidence?: string | null;
  rawPriceText?: string | null;
};

function offerPriceText(
  value: string | number | null | undefined,
): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function confidenceText(value: number | null | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(1, Math.max(0, value)).toFixed(4);
}

/**
 * Turns one extraction into supplier offer drafts.
 *
 * Verified variants are distinct offers. Otherwise every selectable price
 * option is kept; a single-price offer uses the product price itself. Duplicate
 * label+amount+currency rows collapse so a repeated mention does not create a
 * second current offer for the same observation.
 */
export function buildSupplierOfferDrafts(input: {
  supplierId: string;
  suggestionId: string;
  observedAt: Date;
  confidence?: number | null;
  data: {
    price?: string | number | null;
    currency?: string | null;
    rawPriceText?: string | null;
    priceOptions?: readonly ExtractionPriceOptionLike[] | null;
    variants?: readonly ExtractionVariantLike[] | null;
  };
}): SupplierOfferDraft[] {
  const expiresAt = supplierOfferExpiresAt(input.observedAt);
  const confidence = confidenceText(input.confidence ?? null);
  const drafts: SupplierOfferDraft[] = [];
  const seen = new Set<string>();
  const push = (
    draft: Omit<
      SupplierOfferDraft,
      | "supplierId"
      | "suggestionId"
      | "productId"
      | "status"
      | "confidence"
      | "observedAt"
      | "expiresAt"
    >,
  ) => {
    const key = JSON.stringify([
      normalizeLabel(draft.label),
      normalizeDecimal(draft.price),
      normalizeCurrency(draft.currency),
    ]);
    if (seen.has(key)) return;
    seen.add(key);
    drafts.push({
      supplierId: input.supplierId,
      suggestionId: input.suggestionId,
      productId: null,
      ...draft,
      status: "active",
      confidence,
      observedAt: input.observedAt,
      expiresAt,
    });
  };

  const variants = (input.data.variants ?? []).filter(
    (variant) => offerPriceText(variant.price) !== null,
  );
  if (variants.length > 0) {
    for (const variant of variants) {
      push({
        label: normalizePreferredPriceLabel(variant.label),
        price: offerPriceText(variant.price),
        currency: normalizeCurrency(input.data.currency),
        rawPriceText:
          offerPriceText(variant.rawPriceText) ??
          offerPriceText(variant.evidence) ??
          offerPriceText(input.data.rawPriceText),
      });
    }
    return drafts;
  }

  const options = (input.data.priceOptions ?? []).filter(
    (option) => offerPriceText(option.price) !== null,
  );
  if (options.length > 0) {
    for (const option of options) {
      push({
        label: normalizePreferredPriceLabel(option.label),
        price: offerPriceText(option.price),
        currency: normalizeCurrency(option.currency ?? input.data.currency),
        rawPriceText:
          offerPriceText(option.rawPriceText) ??
          offerPriceText(option.raw) ??
          offerPriceText(input.data.rawPriceText),
      });
    }
    return drafts;
  }

  const mainPrice = offerPriceText(input.data.price);
  if (mainPrice !== null) {
    push({
      label: null,
      price: mainPrice,
      currency: normalizeCurrency(input.data.currency),
      rawPriceText: offerPriceText(input.data.rawPriceText),
    });
  }
  return drafts;
}

/**
 * Stable workspace identity for a WhatsApp sender observation.
 *
 * Phone identity is preferred because a LID is only a routing alias; keeping
 * the LID in memberships preserves the twin that proved the merge in a group.
 */
export function supplierIdentityKeyFromSender(input: {
  phoneDigits?: string | null;
  lidId?: string | null;
  senderKey?: string | null;
  senderId?: string | null;
}): string | null {
  const phone = input.phoneDigits?.replace(/\D/g, "") ?? "";
  if (phone) return `phone:${phone}`;
  const lid = input.lidId?.trim() ?? "";
  if (lid) return `lid:${lid}`;
  const senderKey = input.senderKey?.trim() ?? "";
  if (senderKey.startsWith("phone:")) {
    const digits = senderKey.slice("phone:".length).replace(/\D/g, "");
    return digits ? `phone:${digits}` : senderKey;
  }
  if (senderKey.startsWith("lid:")) return senderKey;
  const senderId = input.senderId?.trim() ?? "";
  if (senderId) {
    const digits = senderId.replace(/\D/g, "");
    const isPhoneLike = digits.length >= 7 && /^[\d+@\s.-]+$/.test(senderId);
    return isPhoneLike ? `phone:${digits}` : `sender:${senderId}`;
  }
  return senderKey ? `sender:${senderKey}` : null;
}
