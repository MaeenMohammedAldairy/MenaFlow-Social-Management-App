import {
  foldArabicLetters,
  stripArabicDiacritics,
  stripEmoji,
  stripFormattingMarkers,
} from "./arabic-text.ts";
import { formatProductPrice } from "./product-price-format.ts";
import { findPriceMentions } from "./product-price-parsing.ts";

export type ProductPublishChannel = "facebook" | "instagram";

export type ProductPublicationTarget = {
  channel: ProductPublishChannel;
  accountId: string;
};

export function isVerifiedActiveProduct(product: {
  status: string;
  verifiedAt: Date | null;
} | null): boolean {
  return product?.status === "active" && product.verifiedAt !== null;
}

export function buildProductPublicationMatrix(
  productIds: readonly string[],
  targets: readonly ProductPublicationTarget[],
): Array<{
  productId: string;
  channel: ProductPublishChannel;
  accountId: string;
}> {
  const products = [...new Set(productIds)];
  const accounts = new Map(
    targets.map((target) => [
      `${target.channel}:${target.accountId}`,
      target,
    ]),
  );
  return products.flatMap((productId) =>
    [...accounts.values()].map(({ channel, accountId }) => ({
      productId,
      channel,
      accountId,
    })),
  );
}

/**
 * What one publication job occupies: this product, on this channel, on this
 * account.
 *
 * `requestKey` dedupes a retried *request* — one phone tapping twice. It cannot
 * dedupe the *work*, because it lives in the app's memory: a restart, a second
 * device, or a merchant who tapped «نشر» again produce a new key for the same
 * product, and the queue happily published it twice. This key is derived from
 * the job itself, so the server can see the collision without trusting the
 * caller.
 */
export function publicationPairKey(item: {
  productId: string;
  channel: string;
  accountId: string;
}): string {
  return [item.productId, item.channel, item.accountId].join("\u0000");
}

/**
 * The requested pairs that already have a job in flight. An empty answer means
 * nothing is running and the whole request can be queued.
 */
export function inFlightPublicationPairs(
  matrix: ReadonlyArray<{
    productId: string;
    channel: string;
    accountId: string;
  }>,
  jobs: ReadonlyArray<{
    productId: string;
    channel: string;
    accountId: string;
    status: string;
  }>,
): Array<{ productId: string; channel: string; accountId: string }> {
  const inFlight = new Set(
    jobs
      .filter((job) => job.status === "queued" || job.status === "processing")
      .map(publicationPairKey),
  );
  return matrix
    .filter((item) => inFlight.has(publicationPairKey(item)))
    .map(({ productId, channel, accountId }) => ({
      productId,
      channel,
      accountId,
    }));
}

/**
 * Which products, and on which channels, are already being published.
 *
 * The route refuses the whole request when any pair is in flight, so the answer
 * has to say what to wait for: «هذا المنتج قيد النشر» about a batch of nine tells
 * the merchant nothing. One product on two channels is one clause, not two.
 */
export function describeInFlightPublications(
  pairs: ReadonlyArray<{ productId: string; channel: string }>,
  productNames: ReadonlyMap<string, string>,
): string {
  const byProduct = new Map<string, Set<string>>();
  for (const pair of pairs) {
    const channels = byProduct.get(pair.productId) ?? new Set<string>();
    channels.add(pair.channel === "instagram" ? "إنستغرام" : "فيسبوك");
    byProduct.set(pair.productId, channels);
  }
  return [...byProduct.entries()]
    .map(([productId, channels]) => {
      const name = productNames.get(productId) ?? "منتج";
      return `«${name}» على ${[...channels].join(" و")}`;
    })
    .join("، و");
}

function foldedWithoutSpacing(value: string): string {
  return foldArabicLetters(
    stripArabicDiacritics(
      stripEmoji(stripFormattingMarkers(value.normalize("NFKC"))),
    ),
  ).replace(/\s+/g, "");
}

/** True when the description's first line already opens with the product name. */
function opensWithName(line: string, name: string): boolean {
  const right = foldedWithoutSpacing(name);
  if (!right || !foldedWithoutSpacing(line).startsWith(right)) return false;
  // The name is a word: «رف» opening «رفوف الحمّام» shares letters, not the
  // title, and dropping the title there would publish a post with no name. The
  // boundary is checked on the raw line because folding removes the spaces that
  // separate a name from the sentence that continues it.
  const rawName = name.trim();
  const rawLine = line.trimStart();
  if (!rawName || !rawLine.startsWith(rawName)) return true;
  const rest = rawLine.slice(rawName.length);
  return rest === "" || !/[\p{L}\p{N}]/u.test(rest[0]!);
}

/**
 * True when the description already states this price as a price — «9000 ريال»
 * or «25 ألف» — so appending the price line would say it twice.
 */
function descriptionStatesPrice(
  description: string,
  price: string | null,
): boolean {
  const amount = Number(String(price ?? "").replace(/[٬,]/g, ""));
  if (!Number.isFinite(amount)) return false;
  return findPriceMentions(description).some(
    (mention) => Number(mention.value) === amount,
  );
}

/**
 * The text of a product post: the name, the description, the price, the
 * availability — each said once.
 *
 * The description used to be a literal quote of the whole advertisement, so the
 * name was written by the composer on top of the title the quote already opened
 * with, and the price was appended under the price line the quote already ended
 * with. Both are checked here instead of assumed: the name is not prepended to a
 * description that opens with it, and the price line is not appended to a
 * description that already states that price.
 */
export function composeProductPostBody(product: {
  name: string;
  description: string;
  price: string | null;
  currency: string | null;
  availability: string;
}): string {
  const name = product.name.trim();
  const descriptionLines = product.description
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const priceLine = formatProductPrice(product.price, product.currency) ?? "";
  const lines = [
    // Title once.
    ...(descriptionLines.length > 0 && opensWithName(descriptionLines[0], name)
      ? []
      : [name]),
    ...descriptionLines,
    // Price once.
    ...(priceLine && !descriptionStatesPrice(product.description, product.price)
      ? [priceLine]
      : []),
    product.availability === "unknown"
      ? ""
      : product.availability === "in_stock"
        ? "متوفر"
        : product.availability === "out_of_stock"
          ? "غير متوفر"
          : "متاح للطلب المسبق",
  ];
  return [...new Set(lines.filter(Boolean))].join("\n");
}

export function isProductPublicationActionRequired(reason: string): boolean {
  return (
    /^META_PUBLISH_PERMISSION_MISSING:/.test(reason) ||
    /^(?:INSTAGRAM_(?:MEDIA_REQUIRED|CAROUSEL_REQUIRES_2_TO_10_ITEMS|MEDIA_TYPE_UNSUPPORTED|IMAGE_JPEG_REQUIRED|VIDEO_MP4_REQUIRED|CAPTION_TOO_LONG|ACCOUNT_NOT_CONNECTED)|FACEBOOK_NO_SUPPORTED_MEDIA|WHATSAPP_POST_MEDIA_UNAVAILABLE|WHATSAPP_BUNDLE_REVIEW_REQUIRED|PRODUCT_(?:NOT_AVAILABLE|FIELDS_INCOMPLETE|POST_SOURCE_UNAVAILABLE|MEDIA_UNAVAILABLE|EXTERNAL_MEDIA_NOT_SUPPORTED|POST_TEXT_(?:REQUIRED|TOO_LONG|PRICE_MISMATCH|AVAILABILITY_MISMATCH))|META_(?:ACCOUNT_NOT_CONNECTED|ACCESS_TOKEN_EXPIRED|PERMISSIONS_UNVERIFIED)|SUBSCRIPTION_LIMIT_REACHED:posts|PUBLISH_RESULT_UNCERTAIN)$/.test(
      reason,
    )
  );
}

export const PRODUCT_PUBLICATION_MAX_AUTO_ATTEMPTS = 3;

/**
 * Transient failures that failed *before* an uncertain publish may have gone
 * live. Never auto-retry `unknown` results: a post whose send timed out may
 * already be on Meta, so only `verifyFacebookPost` / human review may release it.
 */
export function isProductPublicationTransient(result: {
  status: string;
  reason?: string | null;
  transient?: boolean;
}): boolean {
  if (result.status !== "failed") return false;
  return (
    result.transient === true ||
    result.reason === "INSTAGRAM_MEDIA_PROCESSING_TIMEOUT"
  );
}

export function productPublicationBackoffMs(attempts: number): number {
  const exponent = Math.min(Math.max(attempts - 1, 0), 5);
  return 30_000 * 2 ** exponent;
}

/**
 * `action_required` may be retried after the merchant fixes the cause (reconnects
 * Meta, grants scopes, edits fields) — except when the previous send's outcome is
 * uncertain, where a blind retry can publish a duplicate.
 */
export function isProductPublicationRetryable(job: {
  status: string;
  lastError?: string | null;
}): boolean {
  if (job.status !== "failed" && job.status !== "action_required") return false;
  return (
    job.lastError !== "PUBLISH_RESULT_UNCERTAIN" &&
    job.lastError !== "PRODUCT_PUBLICATION_DUPLICATE_IN_FLIGHT" &&
    job.lastError !== "SUBSCRIPTION_LIMIT_REACHED:posts"
  );
}

/** An idempotency key identifies one exact product/account matrix, in any order. */
export function samePublicationMatrix(
  expected: readonly { productId: string; channel: string; accountId: string }[],
  existing: readonly { productId: string; channel: string; accountId: string }[],
): boolean {
  const key = (item: { productId: string; channel: string; accountId: string }) =>
    JSON.stringify([item.productId, item.channel, item.accountId]);
  const left = new Set(expected.map(key));
  const right = new Set(existing.map(key));
  return left.size === expected.length && right.size === existing.length &&
    left.size === right.size && [...left].every((item) => right.has(item));
}

/** Keep the durable job marker independent of a provider-specific failure reason. */
export function publicationJobFailureReason(result: { status: string; reason?: string | null }): string {
  return result.status === "unknown" || result.status === "publishing"
    ? "PUBLISH_RESULT_UNCERTAIN"
    : result.reason ?? result.status;
}

/** Legacy jobs retain provider-specific reasons; the stored channel status is authoritative. */
export function publicationOutcomeUncertain(input: { lastError: string | null; channel: string; publishResults: unknown }): boolean {
  const results = input.publishResults;
  const record = results && typeof results === "object" && !Array.isArray(results) ? results as Record<string, unknown> : {};
  const channel = record[input.channel];
  const status = channel && typeof channel === "object" && !Array.isArray(channel) ? (channel as { status?: unknown }).status : undefined;
  if (status === "unknown" || status === "publishing") return true;
  if (status === "published" || status === "failed" || status === "skipped") return false;
  // A deleted or missing post no longer carries channel status. These legacy
  // codes are themselves evidence of an uncertain send; do not guess it failed.
  return Boolean(input.lastError && (
    /^(?:PUBLISH_RESULT_UNCERTAIN|PREVIOUS_RESULT_UNCERTAIN|PUBLISH_RESULT_PENDING|PUBLISH_INTERRUPTED|META_PUBLISH_RESULT_MISSING|META_GRAPH_RESPONSE_MISSING|META_RESPONSE_MISSING_POST_ID|META_RESPONSE_MISSING_CONTAINER_ID|META_RESPONSE_MISSING_ALBUM_PHOTO_ID|META_RESPONSE_MISSING_CAROUSEL_ITEM_ID|META_RESPONSE_MISSING_FEED_DATA)(?::|$)/.test(input.lastError) ||
    /^META_GRAPH_NETWORK_FAILED(?::|$)/.test(input.lastError)
  ));
}
