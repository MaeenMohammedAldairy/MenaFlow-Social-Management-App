/**
 * whatsapp-album-vision-folding.ts
 *
 * Pure album-level visual grouping for product extraction.
 *
 * A WhatsApp album can contain 10+ photos, while vision requests only attach a
 * bounded sample (`MAX_VISION_IMAGES`). Sending every unseen empty-text photo
 * to the model as a separate message id forces the model to dump unseen photos
 * into `nonProductMessageIds`, producing up to a dozen false `not_product`
 * review cards and detaching those photos from the product.
 *
 * Instead:
 * 1. Empty `albumMessage` container rows (no text, no media) are excluded from
 *    the AI request entirely.
 * 2. When a confirmed album has empty-text photos that were not attached to the
 *    vision call, those sibling ids are folded under that album's sampled
 *    anchor photos (the photos that WERE sent to AI).
 * 3. After extraction returns, every folded sibling id is expanded back into
 *    the `product` candidate that claimed the most sampled photos of that
 *    album (falling back to a `not_product` candidate only if NO product
 *    candidate claimed any photo from that album). That ensures a blurry first
 *    photo can never pull the rest of the album into `not_product`.
 */

import { isConfirmedWhatsAppMediaGroupSource } from "./whatsapp-album-relations.ts";
import { isEmptyWhatsAppAlbumContainer } from "./whatsapp-product-bundle-settle.ts";
import type {
  ProductExtractionCandidate,
  ProductExtractionSource,
} from "./product-extraction.ts";

export type AlbumFoldMessageMeta = {
  id: string;
  textBody?: string | null;
  caption?: string | null;
  mediaAvailable?: boolean | null;
  mediaGroupId?: string | null;
  mediaGroupSource?: string | null;
};

export type AlbumFoldGroup = {
  mediaGroupId: string;
  /** All sampled / text-bearing members of this confirmed album that were sent to AI. */
  anchorIds: string[];
  /** Unseen empty-text sibling photos of the same confirmed album omitted from AI. */
  siblingIds: string[];
};

export type PreparedAlbumExtractionSources = {
  /** Sources actually sent to the AI model. */
  aiSources: ProductExtractionSource[];
  /** Per-album fold descriptors linking sampled anchor photos to unseen siblings. */
  albumFolds: AlbumFoldGroup[];
  /** Convenience lookup: primary anchor id -> unseen sibling ids. */
  foldedSiblingsByAnchorId: Map<string, string[]>;
  /** Empty album container ids omitted from AI classification. */
  excludedContainerIds: string[];
};

export function prepareAlbumFoldedSources(input: {
  sources: readonly ProductExtractionSource[];
  messageMetaById: ReadonlyMap<string, AlbumFoldMessageMeta>;
  visionImageSourceIds: readonly string[];
}): PreparedAlbumExtractionSources {
  const visionSet = new Set(input.visionImageSourceIds);
  const excludedContainerIds: string[] = [];
  const candidateSources: ProductExtractionSource[] = [];

  for (const source of input.sources) {
    const meta = input.messageMetaById.get(source.id);
    if (meta && isEmptyWhatsAppAlbumContainer(meta) && !visionSet.has(source.id)) {
      excludedContainerIds.push(source.id);
      continue;
    }
    candidateSources.push(source);
  }

  // Group confirmed album members to determine which photos were sent to AI
  // (vision-attached or text-bearing, or the first member if none were attached).
  const albumAnchorsByMediaGroupId = new Map<string, string[]>();
  const albumFirstMemberByMediaGroupId = new Map<string, string>();
  for (const source of candidateSources) {
    const meta = input.messageMetaById.get(source.id);
    if (
      !meta?.mediaGroupId ||
      !isConfirmedWhatsAppMediaGroupSource(meta.mediaGroupSource)
    ) {
      continue;
    }
    if (!albumFirstMemberByMediaGroupId.has(meta.mediaGroupId)) {
      albumFirstMemberByMediaGroupId.set(meta.mediaGroupId, source.id);
    }
    const hasText = Boolean(source.text.trim());
    const hasVisionImage = visionSet.has(source.id);
    if (hasText || hasVisionImage) {
      const anchors = albumAnchorsByMediaGroupId.get(meta.mediaGroupId) ?? [];
      anchors.push(source.id);
      albumAnchorsByMediaGroupId.set(meta.mediaGroupId, anchors);
    }
  }
  for (const [mediaGroupId, firstId] of albumFirstMemberByMediaGroupId) {
    if (!albumAnchorsByMediaGroupId.has(mediaGroupId)) {
      albumAnchorsByMediaGroupId.set(mediaGroupId, [firstId]);
    }
  }

  const foldedSiblingsByAlbumId = new Map<string, string[]>();
  const aiSources: ProductExtractionSource[] = [];
  for (const source of candidateSources) {
    const meta = input.messageMetaById.get(source.id);
    const mediaGroupId =
      meta?.mediaGroupId &&
      isConfirmedWhatsAppMediaGroupSource(meta.mediaGroupSource)
        ? meta.mediaGroupId
        : null;
    const anchors = mediaGroupId
      ? albumAnchorsByMediaGroupId.get(mediaGroupId)
      : undefined;
    const isAnchor = anchors ? anchors.includes(source.id) : false;

    if (mediaGroupId && anchors && !isAnchor) {
      const siblings = foldedSiblingsByAlbumId.get(mediaGroupId) ?? [];
      siblings.push(source.id);
      foldedSiblingsByAlbumId.set(mediaGroupId, siblings);
      continue;
    }
    aiSources.push(source);
  }

  const albumFolds: AlbumFoldGroup[] = [];
  const foldedSiblingsByAnchorId = new Map<string, string[]>();
  for (const [mediaGroupId, siblingIds] of foldedSiblingsByAlbumId) {
    const anchorIds = albumAnchorsByMediaGroupId.get(mediaGroupId) ?? [];
    if (anchorIds.length === 0 || siblingIds.length === 0) continue;
    albumFolds.push({ mediaGroupId, anchorIds, siblingIds });
    foldedSiblingsByAnchorId.set(anchorIds[0]!, siblingIds);
  }

  return {
    aiSources,
    albumFolds,
    foldedSiblingsByAnchorId,
    excludedContainerIds,
  };
}

/**
 * Expands folded unseen album sibling ids onto the winning candidate for each
 * album — preferring the `product` candidate that claimed the most sampled
 * photos of that album so a single blurry/non-product photo never hijacks the
 * remaining album photos into `not_product`.
 */
export function expandFoldedAlbumCandidates(
  candidates: readonly ProductExtractionCandidate[],
  albumFolds: readonly AlbumFoldGroup[],
): ProductExtractionCandidate[] {
  if (albumFolds.length === 0) return [...candidates];
  const expandedIdsByIndex = candidates.map(
    (candidate) => new Set(candidate.sourceMessageIds),
  );

  for (const fold of albumFolds) {
    const anchorSet = new Set(fold.anchorIds);
    let bestProductIndex = -1;
    let bestProductOverlap = 0;
    let fallbackIndex = -1;

    candidates.forEach((candidate, index) => {
      const overlap = candidate.sourceMessageIds.filter((id) =>
        anchorSet.has(id),
      ).length;
      if (overlap === 0) return;
      if (candidate.classification === "product") {
        if (overlap > bestProductOverlap) {
          bestProductOverlap = overlap;
          bestProductIndex = index;
        }
      } else if (fallbackIndex === -1) {
        fallbackIndex = index;
      }
    });

    const targetIndex = bestProductIndex >= 0 ? bestProductIndex : fallbackIndex;
    if (targetIndex < 0) continue;
    for (const siblingId of fold.siblingIds) {
      expandedIdsByIndex[targetIndex]!.add(siblingId);
    }
  }

  return candidates.map((candidate, index) => {
    const expanded = expandedIdsByIndex[index]!;
    if (expanded.size === candidate.sourceMessageIds.length) return candidate;
    return {
      ...candidate,
      sourceMessageIds: [...expanded],
    };
  });
}
