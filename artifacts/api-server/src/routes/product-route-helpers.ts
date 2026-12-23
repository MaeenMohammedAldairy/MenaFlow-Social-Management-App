import { and, eq, inArray } from "drizzle-orm";

import {
  db,
  menaProductSupplierOffers,
  menaProductSuppliers,
  menaWhatsAppMessageMedia,
  products,
} from "@workspace/db";

import {
  PublicMediaUrlError,
  signedProductMediaUrl,
  signedWhatsAppMediaUrl,
} from "../lib/public-media-url.ts";

import { productMediaInfo } from "../lib/product-utils.ts";
import { formatProductPrice } from "../lib/product-price-format.ts";
import {
  productMarginLabel,
  productMarginPercent,
} from "../lib/product-margin.ts";
import { productPostText } from "../lib/product-post-text.ts";
import {
  missingProductFieldMessages,
  missingProductFields,
  productAdvisoryFields,
  productPublicationBlockers,
} from "../lib/product-draft-policy.ts";

export function mediaUrls(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((url): url is string => typeof url === "string")
    : [];
}

export function mediaRequestOrigin(req: {
  protocol: string;
  get(name: string): string | undefined;
}): string | undefined {
  const host = req.get("host");
  return host ? `${req.protocol}://${host}` : undefined;
}

export type ProductMediaPreview = {
  id: string;
  url: string;
  mediaType: string;
};

export function productMediaUrl(
  mediaId: string,
  mediaType: string,
  requestOrigin?: string,
): string | null {
  try {
    return signedWhatsAppMediaUrl(
      mediaId,
      true,
      mediaType === "image" ? "thumbnail" : "original",
      requestOrigin,
    );
  } catch (error) {
    if (error instanceof PublicMediaUrlError) return null;
    throw error;
  }
}

export function externalMediaPreview(url: string): ProductMediaPreview | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return null;
    const mediaType = /\.(?:mp4|mov|webm)$/i.test(parsed.pathname)
      ? "video"
      : "image";
    return { id: url, url, mediaType };
  } catch {
    return null;
  }
}

export async function productMediaPreviews(
  workspaceId: string,
  mediaIds: string[],
  requestOrigin?: string,
): Promise<ProductMediaPreview[]> {
  const productMediaPreviews = mediaIds.flatMap((id) => {
    const parsed = productMediaInfo(id, workspaceId);
    if (!parsed) return [];
    const url = signedProductMediaUrl(
      id,
      parsed.mediaType === "image" ? "thumbnail" : "original",
      requestOrigin,
    );
    return url ? [{ id, url, mediaType: parsed.mediaType }] : [];
  });
  const externalPreviews = mediaIds.flatMap((id) => {
    if (!/^https?:\/\//i.test(id)) return [];
    const preview = externalMediaPreview(id);
    return preview ? [preview] : [];
  });
  const storedIds = mediaIds.filter((id) => !/^https?:\/\//i.test(id));
  const storedMedia = storedIds.length
    ? await db
        .select({
          id: menaWhatsAppMessageMedia.id,
          mediaType: menaWhatsAppMessageMedia.mediaType,
        })
        .from(menaWhatsAppMessageMedia)
        .where(
          and(
            eq(menaWhatsAppMessageMedia.workspaceId, workspaceId),
            eq(menaWhatsAppMessageMedia.downloadStatus, "stored"),
            inArray(menaWhatsAppMessageMedia.id, storedIds),
          ),
        )
    : [];
  const storedPreviews = storedMedia.flatMap((media) => {
    const url = productMediaUrl(media.id, media.mediaType, requestOrigin);
    return url ? [{ id: media.id, url, mediaType: media.mediaType }] : [];
  });
  const previewById = new Map(
    [...externalPreviews, ...storedPreviews, ...productMediaPreviews].map(
      (preview) => [preview.id, preview],
    ),
  );
  return mediaIds.flatMap((id) => {
    const preview = previewById.get(id);
    return preview ? [preview] : [];
  });
}

/** The workspace supplier behind a product, as the catalog shows it. */
export async function productSupplierSummary(
  workspaceId: string,
  supplierId: string | null | undefined,
) {
  if (!supplierId) return null;
  const [supplier] = await db
    .select({
      id: menaProductSuppliers.id,
      displayName: menaProductSuppliers.displayName,
      preferredPriceLabel: menaProductSuppliers.preferredPriceLabel,
      role: menaProductSuppliers.role,
      trust: menaProductSuppliers.trust,
      productMessageCount: menaProductSuppliers.productMessageCount,
      lastSeenAt: menaProductSuppliers.lastSeenAt,
    })
    .from(menaProductSuppliers)
    .where(
      and(
        eq(menaProductSuppliers.workspaceId, workspaceId),
        eq(menaProductSuppliers.id, supplierId),
      ),
    )
    .limit(1);
  return supplier ?? null;
}

/** The offer a product currently prefers, with its provenance. */
export async function preferredOfferSummary(
  workspaceId: string,
  offerId: string | null | undefined,
) {
  if (!offerId) return null;
  const [offer] = await db
    .select({
      id: menaProductSupplierOffers.id,
      supplierId: menaProductSupplierOffers.supplierId,
      productId: menaProductSupplierOffers.productId,
      suggestionId: menaProductSupplierOffers.suggestionId,
      label: menaProductSupplierOffers.label,
      price: menaProductSupplierOffers.price,
      currency: menaProductSupplierOffers.currency,
      rawPriceText: menaProductSupplierOffers.rawPriceText,
      status: menaProductSupplierOffers.status,
      confidence: menaProductSupplierOffers.confidence,
      observedAt: menaProductSupplierOffers.observedAt,
      expiresAt: menaProductSupplierOffers.expiresAt,
    })
    .from(menaProductSupplierOffers)
    .where(
      and(
        eq(menaProductSupplierOffers.workspaceId, workspaceId),
        eq(menaProductSupplierOffers.id, offerId),
      ),
    )
    .limit(1);
  return offer ?? null;
}

function buildProductResponseFields(
  product: typeof products.$inferSelect,
  productMediaUrls: string[],
  mediaPreviews: ProductMediaPreview[],
  postIds: string[],
  supplier: Awaited<ReturnType<typeof productSupplierSummary>>,
  preferredOffer: Awaited<ReturnType<typeof preferredOfferSummary>>,
) {
  const fields = {
    name: product.name,
    description: product.description,
    price: product.price,
    currency: product.currency,
    availability: product.availability,
    mediaUrls: productMediaUrls,
  };
  const missingFields = missingProductFields(fields);
  const publicationBlockers = productPublicationBlockers(fields);
  return {
    ...product,
    mediaUrls: productMediaUrls,
    mediaPreviews,
    postIds,
    /** Every empty field, so the catalog can badge an incomplete product. */
    missingFields,
    /** Arabic labels for the empty fields, ready to show. */
    missingFieldMessages: missingProductFieldMessages(missingFields),
    /** Missing fields that stop publication. */
    publicationBlockers,
    publicationBlockerMessages:
      missingProductFieldMessages(publicationBlockers),
    publicationBlocked: publicationBlockers.length > 0,
    /** Worth completing, but not enforced. */
    advisoryFields: productAdvisoryFields(fields),
    /** The price as a merchant reads it: «9,000 ريال يمني». */
    priceLabel: formatProductPrice(product.price, product.currency),
    /**
     * Margin, computed here so the card, the detail screen and the export cannot
     * disagree — and so the "no cost yet" decision is made once.
     */
    marginLabel: productMarginLabel(product),
    marginPercent: productMarginPercent(product),
    /**
     * The text a post of this product will carry, composed by the server. The
     * publish dialog and the share action show this instead of composing their
     * own, so what the merchant previews is what gets published.
     */
    publicationText: productPostText(product),
    /** Who supplies this product, when extraction or the editor recorded one. */
    supplier,
    /** The supplier offer this product's price came from, when one is linked. */
    preferredOffer,
  };
}

export async function catalogProductResponse(
  product: typeof products.$inferSelect,
  workspaceId: string,
  postIds: string[] = [],
  requestOrigin?: string,
) {
  const productMediaUrls = [...new Set(mediaUrls(product.mediaUrls))].slice(
    0,
    20,
  );
  const [previews, supplier, preferredOffer] = await Promise.all([
    productMediaPreviews(workspaceId, productMediaUrls, requestOrigin),
    productSupplierSummary(workspaceId, product.supplierId),
    preferredOfferSummary(workspaceId, product.preferredOfferId),
  ]);
  return buildProductResponseFields(
    product,
    productMediaUrls,
    previews,
    postIds,
    supplier,
    preferredOffer,
  );
}

/**
 * Batched catalog serialization: loads stored WhatsApp media previews,
 * suppliers, and preferred offers across all page rows in 3 parallel queries
 * instead of firing up to 3 × N queries simultaneously against the pool.
 */
export async function catalogProductResponses(
  pageProducts: ReadonlyArray<typeof products.$inferSelect>,
  workspaceId: string,
  postIdsByProduct: ReadonlyMap<string, string[]>,
  requestOrigin?: string,
) {
  if (pageProducts.length === 0) return [];
  const mediaUrlsByProduct = new Map<string, string[]>();
  const storedMediaIds = new Set<string>();
  const supplierIds = new Set<string>();
  const offerIds = new Set<string>();
  for (const product of pageProducts) {
    const urls = [...new Set(mediaUrls(product.mediaUrls))].slice(0, 20);
    mediaUrlsByProduct.set(product.id, urls);
    for (const id of urls) {
      if (!/^https?:\/\//i.test(id) && !productMediaInfo(id, workspaceId)) {
        storedMediaIds.add(id);
      }
    }
    if (product.supplierId) supplierIds.add(product.supplierId);
    if (product.preferredOfferId) offerIds.add(product.preferredOfferId);
  }
  const [storedMediaResult, supplierRowsResult, offerRowsResult] =
    await Promise.all([
      storedMediaIds.size
        ? db
            .select({
              id: menaWhatsAppMessageMedia.id,
              mediaType: menaWhatsAppMessageMedia.mediaType,
            })
            .from(menaWhatsAppMessageMedia)
            .where(
              and(
                eq(menaWhatsAppMessageMedia.workspaceId, workspaceId),
                eq(menaWhatsAppMessageMedia.downloadStatus, "stored"),
                inArray(menaWhatsAppMessageMedia.id, [...storedMediaIds]),
              ),
            )
        : null,
      supplierIds.size
        ? db
            .select({
              id: menaProductSuppliers.id,
              displayName: menaProductSuppliers.displayName,
              preferredPriceLabel: menaProductSuppliers.preferredPriceLabel,
              role: menaProductSuppliers.role,
              trust: menaProductSuppliers.trust,
              productMessageCount: menaProductSuppliers.productMessageCount,
              lastSeenAt: menaProductSuppliers.lastSeenAt,
            })
            .from(menaProductSuppliers)
            .where(
              and(
                eq(menaProductSuppliers.workspaceId, workspaceId),
                inArray(menaProductSuppliers.id, [...supplierIds]),
              ),
            )
        : null,
      offerIds.size
        ? db
            .select({
              id: menaProductSupplierOffers.id,
              supplierId: menaProductSupplierOffers.supplierId,
              productId: menaProductSupplierOffers.productId,
              suggestionId: menaProductSupplierOffers.suggestionId,
              label: menaProductSupplierOffers.label,
              price: menaProductSupplierOffers.price,
              currency: menaProductSupplierOffers.currency,
              rawPriceText: menaProductSupplierOffers.rawPriceText,
              status: menaProductSupplierOffers.status,
              confidence: menaProductSupplierOffers.confidence,
              observedAt: menaProductSupplierOffers.observedAt,
              expiresAt: menaProductSupplierOffers.expiresAt,
            })
            .from(menaProductSupplierOffers)
            .where(
              and(
                eq(menaProductSupplierOffers.workspaceId, workspaceId),
                inArray(menaProductSupplierOffers.id, [...offerIds]),
              ),
            )
        : null,
    ]);
  const storedMediaRows = storedMediaResult ?? [];
  const supplierRows = supplierRowsResult ?? [];
  const offerRows = offerRowsResult ?? [];
  const storedPreviewById = new Map<string, ProductMediaPreview>();
  for (const media of storedMediaRows) {
    const url = productMediaUrl(media.id, media.mediaType, requestOrigin);
    if (url) storedPreviewById.set(media.id, { id: media.id, url, mediaType: media.mediaType });
  }
  const supplierById = new Map(supplierRows.map((row) => [row.id, row]));
  const offerById = new Map(offerRows.map((row) => [row.id, row]));

  return pageProducts.map((product) => {
    const urls = mediaUrlsByProduct.get(product.id) ?? [];
    const previews = urls.flatMap((id) => {
      const parsed = productMediaInfo(id, workspaceId);
      if (parsed) {
        const url = signedProductMediaUrl(
          id,
          parsed.mediaType === "image" ? "thumbnail" : "original",
          requestOrigin,
        );
        return url ? [{ id, url, mediaType: parsed.mediaType }] : [];
      }
      if (/^https?:\/\//i.test(id)) {
        const preview = externalMediaPreview(id);
        return preview ? [preview] : [];
      }
      const stored = storedPreviewById.get(id);
      return stored ? [stored] : [];
    });
    return buildProductResponseFields(
      product,
      urls,
      previews,
      postIdsByProduct.get(product.id) ?? [],
      product.supplierId ? (supplierById.get(product.supplierId) ?? null) : null,
      product.preferredOfferId
        ? (offerById.get(product.preferredOfferId) ?? null)
        : null,
    );
  });
}
