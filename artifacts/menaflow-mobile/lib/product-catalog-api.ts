/**
 * The mobile app's product API.
 *
 * A thin adapter over the client generated from `lib/api-spec/openapi.yaml`. The
 * shapes live in the contract now; what is left here is the mapping between the
 * contract's names and the positional signatures the screens already call:
 *
 *  - `publishableAccountsFrom` flattens `/social/connections`, which returns
 *    facebook/instagram slots rather than a list, into the list the publish
 *    dialog selects from. It is a pure function of the response the product
 *    screen already holds: the dialog used to run a second query for the same
 *    endpoint under its own cache key, so opening it always issued a duplicate
 *    request for data the screen had.
 *  - `uploadProductMedia` used to be hand-written too: the contract declared the
 *    body as `image/*`, which a code generator pins as a literal content type
 *    and the server's `express.raw` filter rejects. The contract now declares
 *    `application/octet-stream` plus a `mediaType` query parameter, so the
 *    endpoint goes through the generated client like the rest.
 */
import {
  createCatalogProduct as generatedCreateCatalogProduct,
  createProductExtractionDraft,
  decideProductChangeProposal as generatedDecideProductChangeProposal,
  dismissProductExtractionSuggestion,
  extractScannedPostProduct as generatedExtractScannedPostProduct,
  generateProductPostText as generatedGenerateProductPostText,
  extractWhatsAppProductMessages,
  getCatalogProduct as generatedGetCatalogProduct,
  getProductExtractionMetrics as generatedGetProductExtractionMetrics,
  getProductPublicationJobs as generatedGetProductPublicationJobs,
  getWhatsAppProductExtractions as generatedGetWhatsAppProductExtractions,
  importPostAsProduct,
  listCatalogProducts,
  listInventoryMovements,
  listProductCandidates,
  listProductChangeProposals,
  listProductChanges,
  proposeProductUpdate as generatedProposeProductUpdate,
  mergeProductExtraction as generatedMergeProductExtraction,
  publishCatalogProducts as generatedPublishCatalogProducts,
  reprocessProductExtraction as generatedReprocessProductExtraction,
  restoreProductExtractionSuggestion,
  retryProductPublicationJobs as generatedRetryProductPublicationJobs,
  reviewProductExtractionSuggestion,
  setProductPostText as generatedSetProductPostText,
  setSupplierPreferredPriceLabel as generatedSetSupplierPreferredPriceLabel,
  updateCatalogProduct as generatedUpdateCatalogProduct,
  updateWhatsAppBundleMembers as generatedUpdateWhatsAppBundleMembers,
  uploadProductMedia as generatedUploadProductMedia,
  verifyCatalogProduct as generatedVerifyCatalogProduct,
  type CatalogProduct as GeneratedCatalogProduct,
  type GetWhatsAppProductExtractionsStatusItem,
  type ImportedMetaPost as GeneratedImportedMetaPost,
  type InventoryMovement,
  type ProductCandidate,
  type ProductChangeDecisionResponse,
  type ProductPostTextResult,
  type ProductChangeDiff,
  type ProductChangeProposal,
  type SocialAccountStatus,
  type SocialConnectionsResponse,
  type WhatsAppBundleMembersResult,
  type ProductChangeRecord,
  type ProductExtractionListResponse,
  type ProductExtractionMetrics,
  type ProductExtractionPagination,
  type ProductExtractionQueueCounts,
  type ProductExtractionReprocessResponse,
  type ProductExtractionReviewInputField,
  type ProductExtractionSuggestion,
  type ProductExtractionSuggestionCounts,
  type ProductFieldKey,
  type ProductMatchCandidate,
  type ProductSupplierOffer,
  type ProductSupplierOfferSummary,
  type ProductSupplierSummary,
  type SupplierPreferredPriceLabelResponse,
  type ProductPublicationHistory,
  type ProductPublicationJob,
  type ProductPublicationRetryResponse,
  type ProductPublicationSnapshot,
  type ProductUpdateProposalResponse,
  type ProductExtractionMergeResponse,
  type ScannedPostExtraction,
  type ScannedPostExtractionInput,
} from "@workspace/api-client-react";
import {
  chunkWhatsAppExtractionMessageIds,
  submitWhatsAppExtractionBatches,
  WHATSAPP_EXTRACTION_REQUEST_MAX_IDS,
} from "./whatsapp-extraction-batches";

/**
 * The wire shape, generated from `lib/api-spec/openapi.yaml`. It used to be a
 * hand-written copy that had drifted: it marked `sourceTrust`, `updatedBy` and
 * `updatedReason` optional and omitted `ownerId`, `workspaceId`,
 * `normalizedName` and `lastExtractionSuggestionId`, all of which the server
 * always sends.
 */
export type CatalogProduct = GeneratedCatalogProduct;

export type {
  ProductFieldKey,
  ProductPublicationHistory,
  ProductPublicationJob,
  ProductPublicationSnapshot,
  InventoryMovement,
  ProductCandidate,
  ProductChangeDiff,
  ProductChangeRecord,
  ProductChangeProposal,
  ProductExtractionMetrics,
  ProductExtractionSuggestion,
  ProductExtractionQueueCounts,
  ProductExtractionSuggestionCounts,
  ProductExtractionPagination,
  ProductMatchCandidate,
  ProductSupplierOffer,
  ProductSupplierOfferSummary,
  ProductSupplierSummary,
  SupplierPreferredPriceLabelResponse,
  ProductExtractionReviewInputField,
};

/** The statuses the review queue can be filtered by. */
export type ProductExtractionListStatus =
  GetWhatsAppProductExtractionsStatusItem;

/**
 * A Meta post turned into a product. The contract requires every field, but the
 * editor builds this from a screen that only knows some of them, so the mobile
 * type keeps them optional and `createCatalogProduct` fills the rest.
 */
export type ImportedMetaPost = {
  platform: "facebook" | "instagram";
  id: string;
  text: string;
  publishedAt: string | null;
  url: string | null;
  imageUrl: string | null;
  mediaType?: string | null;
};

export type ProductInput = Omit<
  CatalogProduct,
  // Server-assigned identity and bookkeeping. These are on the wire, so they
  // belong on CatalogProduct, but a merchant never sends them back.
  | "id"
  | "ownerId"
  | "workspaceId"
  | "normalizedName"
  | "sourceTrust"
  | "lastExtractionSuggestionId"
  | "updatedBy"
  | "updatedReason"
  // Derived per read, never stored as the merchant wrote them.
  | "missingFields"
  | "missingFieldMessages"
  | "publicationBlockers"
  | "publicationBlockerMessages"
  | "publicationBlocked"
  | "advisoryFields"
  | "publicationHistory"
  | "priceLabel"
  | "marginLabel"
  | "marginPercent"
  | "publicationText"
  // Optional on the wire: sending it is a deliberate write, omitting it leaves
  // the stored cost alone. Re-typed below for the same reason as the stock
  // fields, whose defaults a product save must not reset either.
  | "costPrice"
  | "priceNorth"
  | "currencyNorth"
  | "priceSouth"
  | "currencySouth"
  | "category"
  | "supplierId"
  // Server-resolved supplier provenance is read-only on the wire: a product
  // save must never send a summary or preferred offer back as if it were input.
  | "supplier"
  | "preferredOffer"
  | "preferredOfferId"
  | "createdAt"
  | "updatedAt"
  | "verifiedAt"
  | "postIds"
  | "mediaPreviews"
  // The post text has its own two endpoints: the editor must never be able to
  // wipe it by saving a product that does not carry it.
  | "postText"
  | "postTextSource"
  | "postTextUpdatedAt"
  | "inventoryTracked"
  | "stockOnHand"
  | "stockReserved"
  | "lowStockThreshold"
> & {
  costPrice?: string | null;
  priceNorth?: string | null;
  currencyNorth?: string | null;
  priceSouth?: string | null;
  currencySouth?: string | null;

  category?: string | null;
  supplierId?: string | null;
  inventoryTracked?: boolean;
  stockOnHand?: number;
  lowStockThreshold?: number;
  inventoryReason?: string;
};

/**
 * One Meta account the publish dialog can target: the contract's slot plus the
 * channel it came from. `authorizationStatus` is optional in the contract, and
 * the one comparison the screens make (`=== "ready"`) reads correctly when it is
 * absent: an account whose authorization is unknown is not a target.
 */
export type PublishableAccount = SocialAccountStatus & {
  channel: "facebook" | "instagram";
};

/** The contract calls it `ScannedPostExtraction`; the screens call it this. */
export type ScannedPostProductExtraction = ScannedPostExtraction;

export async function getProductCatalog(
  includeArchived = false,
): Promise<CatalogProduct[]> {
  return (await listCatalogProducts({ includeArchived })).products;
}

/**
 * One product, with publication history — what a detail screen needs.
 *
 * The catalog list's single-item reads omit `publicationHistory`, so a screen
 * opened by deep link (no list in memory) had no way to show what actually went
 * live. This returns the list's item shape with that history included, so the
 * screen can seed from a cached list entry and replace it with the same type.
 */
export async function getCatalogProduct(
  productId: string,
): Promise<CatalogProduct> {
  return (await generatedGetCatalogProduct(productId)).product;
}

export async function getInventoryMovements(
  productId: string,
): Promise<InventoryMovement[]> {
  return (await listInventoryMovements(productId)).movements;
}

export function publishableAccountsFrom(
  connections: SocialConnectionsResponse,
): PublishableAccount[] {
  return [
    connections.facebook
      ? { ...connections.facebook, channel: "facebook" }
      : null,
    connections.instagram
      ? { ...connections.instagram, channel: "instagram" }
      : null,
  ].filter((account): account is PublishableAccount => account !== null);
}

export async function publishCatalogProducts(input: {
  requestKey: string;
  productIds: string[];
  targets: Array<{
    channel: PublishableAccount["channel"];
    accountId: string;
  }>;
}): Promise<ProductPublicationSnapshot> {
  return generatedPublishCatalogProducts(input);
}

/**
 * Draft a post text for one product. The server writes the prompt, puts the
 * price and availability back if the model dropped them, and stores the result
 * on the product — so this call both generates and saves.
 */
export type ProductPostTone =
  "professional" | "friendly" | "promotional" | "concise";

export async function generateProductPostText(input: {
  productId: string;
  channels: Array<PublishableAccount["channel"]>;
  tone?: ProductPostTone;
}): Promise<{
  text: string;
  source: "ai";
  provider?: string;
  model?: string;
  generatedAt?: string;
}> {
  return generatedGenerateProductPostText(
    input.productId,
    {
      channels: input.channels,
      ...(input.tone ? { tone: input.tone } : {}),
    },
    { timeoutMs: 45_000 },
  );
}

/** Store the merchant's own text, or `null` to go back to the composed one. */
/**
 * The server narrows `source` to `ai | manual | null`, but the published contract
 * says `string | null` — and the contract is what the generated client types. The
 * wrapper used to re-narrow it by hand, which typecheck rejected (a `string` is
 * not a member of that union). It returns the contract type now; a caller that
 * needs the union must narrow it, which is the honest place to do so.
 */
export async function setProductPostText(
  productId: string,
  text: string | null,
): Promise<ProductPostTextResult> {
  return generatedSetProductPostText(productId, { text });
}

export async function getProductPublicationJobs(
  requestKey: string,
): Promise<ProductPublicationSnapshot> {
  return generatedGetProductPublicationJobs({ requestKey });
}

/**
 * Not a `ProductPublicationSnapshot`: the retry response carries no
 * `requestKey`, because the retried jobs can belong to several requests at once.
 * The previous signature claimed otherwise, so a caller reading `.requestKey` off
 * the result got `undefined` where the type promised a string.
 */
export async function retryProductPublicationJobs(
  jobIds: string[],
): Promise<ProductPublicationRetryResponse> {
  return generatedRetryProductPublicationJobs({ jobIds });
}

export async function getProductCandidates(offset = 0, q = "") {
  return listProductCandidates({ limit: 50, offset, ...(q ? { q } : {}) });
}

export const emptyProductExtractionQueueCounts: ProductExtractionQueueCounts = {
  pending: 0,
  processing: 0,
  waitingMedia: 0,
  waitingAssociation: 0,
  failed: 0,
  quotaPaused: 0,
  // Counted apart from `noText` because the fix differs: a covered job needs a
  // wider group or a new version, not a caption.
  alreadyCovered: 0,
  noText: 0,
};

export const emptyProductExtractionSuggestionCounts: ProductExtractionSuggestionCounts =
  {
    total: 0,
    product: 0,
    notProduct: 0,
    pendingReview: 0,
    pendingProductReview: 0,
    pendingProductReviewMissingPrice: 0,
    draftCreated: 0,
    possibleDuplicate: 0,
    updateProposed: 0,
    acceptedUpdate: 0,
    rejectedUpdate: 0,
    superseded: 0,
  };

/** How big a page of the review queue is. The server clamps to the same bound. */
export const PRODUCT_EXTRACTION_PAGE_SIZE = 50;

export const emptyProductExtractionPagination: ProductExtractionPagination = {
  total: 0,
  limit: PRODUCT_EXTRACTION_PAGE_SIZE,
  offset: 0,
  nextOffset: null,
};

export type WhatsAppProductExtractionsQuery = {
  sourceMessageId?: string;
  classification?: "product" | "not_product";
  statuses?: ProductExtractionListStatus[];
  price?: "any" | "missing" | "present";
  senderRole?: "merchant" | "customer" | "unknown";
  limit?: number;
  offset?: number;
};

export type WhatsAppProductExtractions = ProductExtractionListResponse;

/**
 * One page of the WhatsApp product review queue.
 *
 * Filtered and paged server-side: the queue holds one row per imported message,
 * most of them `not_product`, so a client-side page of the fifty newest rows
 * buried the handful of suggestions that actually held a product — and could
 * never reach the rest.
 */
export async function getWhatsAppProductExtractions(
  query: WhatsAppProductExtractionsQuery = {},
): Promise<WhatsAppProductExtractions> {
  return generatedGetWhatsAppProductExtractions({
    sourceMessageId: query.sourceMessageId,
    classification: query.classification,
    status: query.statuses,
    price: query.price,
    senderRole: query.senderRole,
    limit: query.limit,
    offset: query.offset,
  });
}

/** Defined with its merchant copy so the two cannot drift apart. */
export type { ExtractionQuotaEstimate } from "./extraction-quota-copy";
import type { ExtractionQuotaEstimate } from "./extraction-quota-copy";

export async function analyzeWhatsAppProductMessages(
  target?: string | string[],
): Promise<{
  queuedMessages: number;
  groupSourceMessageIds?: string[];
  quota?: ExtractionQuotaEstimate;
}> {
  if (
    !Array.isArray(target) ||
    target.length <= WHATSAPP_EXTRACTION_REQUEST_MAX_IDS
  ) {
    return extractWhatsAppProductMessages(
      Array.isArray(target)
        ? { messageIds: target }
        : target
          ? { messageId: target }
          : {},
    );
  }

  const batches = chunkWhatsAppExtractionMessageIds(target);
  if (batches.length <= 1) {
    return extractWhatsAppProductMessages({ messageIds: batches[0] ?? [] });
  }

  // Quota estimates are snapshots for individual requests and cannot be
  // meaningfully combined across the sequential requests needed for a large selection.
  return submitWhatsAppExtractionBatches(target, (messageIds) =>
    extractWhatsAppProductMessages({ messageIds }),
  );
}

/**
 * Create the draft (or drafts) of a suggestion. `variants` names the sizes to
 * create when the advertisement lists several with their own prices: the server
 * writes one product per size, and the first one is returned here. Every product
 * is a draft — this endpoint never activates or publishes anything.
 */
export async function createExtractionProductDraft(
  suggestionId: string,
  product?: ProductInput,
  overrideReason?: string,
  variants?: readonly string[],
): Promise<CatalogProduct> {
  const created = await createProductExtractionDraft(suggestionId, {
    ...(product ? { product, useProvidedMedia: true } : {}),
    ...(overrideReason ? { overrideReason } : {}),
    ...(variants?.length ? { variants: [...variants] } : {}),
  });
  return created.product;
}

export async function dismissProductExtraction(
  suggestionId: string,
): Promise<void> {
  await dismissProductExtractionSuggestion(suggestionId);
}

export async function reviewProductExtraction(input: {
  suggestionId: string;
  field: ProductExtractionReviewInputField;
  correct: boolean;
}): Promise<void> {
  await reviewProductExtractionSuggestion(input.suggestionId, {
    field: input.field,
    correct: input.correct,
  });
}

export async function reprocessProductExtraction(
  suggestionId: string,
): Promise<ProductExtractionReprocessResponse> {
  return generatedReprocessProductExtraction(suggestionId);
}

/**
 * Detach photos from an accepted bundle through the bundle-member overrides
 * the sources workspace already uses. The server re-extracts both halves, so
 * the review card only owes the merchant the selection.
 */
export async function splitWhatsAppBundleMembers(
  bundleId: string,
  detachedMessageIds: readonly string[],
): Promise<WhatsAppBundleMembersResult> {
  return generatedUpdateWhatsAppBundleMembers(bundleId, {
    updates: detachedMessageIds.map((messageId) => ({
      messageId,
      included: false,
    })),
  });
}

export async function proposeProductUpdate(
  suggestionId: string,
  productId?: string,
): Promise<ProductUpdateProposalResponse> {
  return generatedProposeProductUpdate(
    suggestionId,
    productId ? { productId } : {},
  );
}

export async function mergeProductExtraction(
  suggestionId: string,
  productId?: string,
): Promise<ProductExtractionMergeResponse> {
  return generatedMergeProductExtraction(
    suggestionId,
    productId ? { productId } : {},
  );
}

export async function decideProductChangeProposal(
  proposalId: string,
  decision: "accepted" | "rejected",
): Promise<ProductChangeDecisionResponse> {
  return generatedDecideProductChangeProposal(proposalId, { decision });
}

export async function getProductChanges(
  productId: string,
): Promise<ProductChangeRecord[]> {
  return (await listProductChanges(productId)).changes;
}

export async function getProductExtractionMetrics(): Promise<ProductExtractionMetrics> {
  return generatedGetProductExtractionMetrics();
}

export async function restoreProductExtraction(
  suggestionId: string,
): Promise<{ restored: boolean }> {
  return restoreProductExtractionSuggestion(suggestionId);
}

export async function getProductChangeProposals(
  query: { status?: ProductChangeProposal["status"]; offset?: number } = {},
) {
  return listProductChangeProposals({ ...query, limit: 50 });
}

export async function createCatalogProduct(
  product: ProductInput,
  importedMetaPost?: ImportedMetaPost,
  options?: { verify?: boolean },
): Promise<CatalogProduct> {
  const created = await generatedCreateCatalogProduct({
    ...product,
    ...(options?.verify ? { verify: true } : {}),
    ...(importedMetaPost
      ? { importedMetaPost: toGeneratedImportedMetaPost(importedMetaPost) }
      : {}),
  });
  return created.product;
}

export async function updateCatalogProduct(input: {
  id: string;
  product: ProductInput;
  verify?: boolean;
}): Promise<CatalogProduct> {
  return (
    await generatedUpdateCatalogProduct(input.id, {
      ...input.product,
      ...(input.verify ? { verify: true } : {}),
    })
  ).product;
}

/**
 * Explicit human verification of a product's saved facts, without editing.
 * The server activates the product and stamps `verifiedAt`.
 */
export async function verifyCatalogProduct(
  productId: string,
): Promise<CatalogProduct> {
  return (await generatedVerifyCatalogProduct(productId)).product;
}

/**
 * Stores the merchant's preferred supplier price label on the server. The
 * catalog screen keeps the same choice locally as a fallback for older
 * suggestions that arrived before a supplier identity was resolved.
 */
export async function setSupplierPreferredPriceLabel(
  supplierId: string,
  preferredPriceLabel: string | null,
): Promise<SupplierPreferredPriceLabelResponse> {
  return generatedSetSupplierPreferredPriceLabel(supplierId, {
    preferredPriceLabel,
  });
}

export async function importProductCandidate(
  postId: string,
): Promise<CatalogProduct> {
  return (await importPostAsProduct(postId)).product;
}

export async function extractScannedPostProduct(
  input: ScannedPostExtractionInput,
): Promise<ScannedPostProductExtraction> {
  return generatedExtractScannedPostProduct(input);
}

/**
 * Where each extracted value came from, as character offsets into a source
 * message.
 *
 * The server writes these inside `extractedData.evidence_spans`, not as a
 * top-level field — the review card used to read a top-level `evidenceSpans`
 * that nothing ever sent, so the highlighting silently never fired.
 */
export function productExtractionEvidenceSpans(
  suggestion: ProductExtractionSuggestion,
): Array<{ sourceId: string; start: number; end: number }> {
  const raw = suggestion.extractedData.evidence_spans;
  if (!raw) return [];
  const spans: Array<{ sourceId: string; start: number; end: number }> = [];
  for (const value of Object.values(raw)) {
    const sourceId =
      typeof value?.sourceId === "string"
        ? value.sourceId
        : typeof value?.source_id === "string"
          ? value.source_id
          : null;
    const start = value?.start;
    const end = value?.end;
    if (
      sourceId &&
      typeof start === "number" &&
      typeof end === "number" &&
      Number.isInteger(start) &&
      Number.isInteger(end) &&
      start >= 0 &&
      end > start
    ) {
      spans.push({ sourceId, start, end });
    }
  }
  return spans;
}

/**
 * Why the extractor scored a suggestion the way it did, in words.
 *
 * The server writes these into `extractedData.confidence_reasons`. The review
 * card used to read a top-level `confidenceReasons` that nothing ever sent, so
 * the list never rendered — the merchant saw a bare score with no explanation.
 */
export function productExtractionConfidenceReasons(
  suggestion: ProductExtractionSuggestion,
): string[] {
  return suggestion.extractedData.confidence_reasons ?? [];
}

export async function uploadProductMedia(asset: {
  uri: string;
  mimeType: string;
}): Promise<{
  id: string;
  mediaType: string;
  mediaPreview: CatalogProduct["mediaPreviews"][number] | null;
}> {
  const fileResponse = await fetch(asset.uri);
  if (!fileResponse.ok) throw new Error("تعذّر قراءة ملف الوسائط المحدد.");
  const file = await fileResponse.blob();
  // The generated function sends `application/octet-stream`, which the server
  // accepts alongside the file's own content type, and names the real type in the
  // query. Pinning `image/*` instead — what the contract used to say — was
  // rejected by the server's `express.raw` filter, because a wildcard is not a
  // content type.
  return (
    await generatedUploadProductMedia(file, { mediaType: asset.mimeType })
  ).media;
}

function toGeneratedImportedMetaPost(
  post: ImportedMetaPost,
): GeneratedImportedMetaPost {
  return {
    platform: post.platform,
    id: post.id,
    text: post.text,
    publishedAt: post.publishedAt,
    url: post.url,
    imageUrl: post.imageUrl,
    mediaType: post.mediaType ?? null,
  };
}
