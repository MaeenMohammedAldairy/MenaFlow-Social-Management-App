import { and, eq, inArray, or, desc } from "drizzle-orm";
import * as schema from "@workspace/db";
import {
  memberConflict,
  extractProductIdentifiers,
  explicitCategory,
  printedModelCode,
  hasConflictingProductModels,
  type LinkConflict,
  type OfferMember,
} from "./whatsapp-association-suggestions.ts";
import {
  imageFingerprintKey,
  parseStoredWhatsAppImageFingerprint,
  WHATSAPP_IMAGE_FINGERPRINT_PROMPT_VERSION,
} from "./whatsapp-image-fingerprint.ts";
import { isOptionalWhatsAppTableUnavailable } from "./whatsapp-content-association-logic.ts";

type Photo = { category: string; model: string | null };
type Reader = Pick<typeof schema.db, "select">;
type Member = OfferMember & { id: string; mediaGroupId?: string | null };

// Reuse validated, current readings without invoking vision or writing on GET.
export async function storedPhotoEvidence(
  reader: Reader,
  workspaceId: string,
  ids: string[],
) {
  const result = new Map<string, Photo[]>();
  const media = schema.menaWhatsAppMessageMedia,
    fp = schema.menaWhatsAppImageFingerprints;
  if (!ids.length || !fp || !media) return result;
  const images = await reader
    .select({ id: media.id, messageId: media.messageId, sha: media.sha256 })
    .from(media)
    .where(
      and(
        eq(media.workspaceId, workspaceId),
        inArray(media.messageId, ids),
        eq(media.mediaType, "image"),
        eq(media.downloadStatus, "stored"),
      ),
    );
  if (!images.length) return result;
  const hashes = [
    ...new Set(images.flatMap((i) => imageFingerprintKey(i.sha) ?? [])),
  ];
  try {
    const rows = await reader
      .select({ id: fp.mediaId, hash: fp.imageSha256, value: fp.fingerprint })
      .from(fp)
      .where(
        and(
          eq(fp.workspaceId, workspaceId),
          eq(fp.promptVersion, WHATSAPP_IMAGE_FINGERPRINT_PROMPT_VERSION),
          or(
            inArray(
              fp.mediaId,
              images.map((i) => i.id),
            ),
            inArray(fp.imageSha256, hashes),
          ),
        ),
      )
      .orderBy(desc(fp.updatedAt), desc(fp.id));
    const byHash = new Map<string, Photo>(),
      direct = new Map<string, { hash: string; photo: Photo }>();
    for (const row of rows) {
      const value = parseStoredWhatsAppImageFingerprint(row.value);
      if (
        !value?.isProduct ||
        value.isLogoOnly ||
        (!value.category && !value.model)
      )
        continue;
      const photo = { category: value.category, model: value.model };
      direct.set(row.id, { hash: row.hash, photo });
      if (!byHash.has(row.hash)) byHash.set(row.hash, photo);
    }
    for (const image of images) {
      const hash = imageFingerprintKey(image.sha);
      const own = direct.get(image.id);
      const photo =
        own && (!hash || hash === own.hash)
          ? own.photo
          : hash && byHash.get(hash);
      if (photo)
        result.set(image.messageId, [
          ...(result.get(image.messageId) ?? []),
          photo,
        ]);
    }
  } catch (error) {
    if (!isOptionalWhatsAppTableUnavailable(error)) throw error;
  }
  return result;
}

export function bundleConflict(
  members: Member[],
  categories: ReadonlyMap<string, Photo[]>,
  automatic: boolean,
): LinkConflict | null {
  const expanded: Member[] = [];
  const seenModels = new Set<string>();
  for (const member of members) {
    expanded.push(member);
    for (const photo of categories.get(member.id) ?? []) {
      const code = printedModelCode(photo.model);
      if (code) {
        seenModels.add(code);
        if (
          seenModels.size > 1 ||
          members.some((m) =>
            hasConflictingProductModels(
              `model ${photo.model}`,
              m.textBody || m.caption,
            ),
          )
        )
          return "model_conflict";
      }
      if (photo.category)
        expanded.push({
          ...member,
          textBody: null,
          caption: null,
          category: photo.category,
        });
    }
  }
  let warning: LinkConflict | null = null;
  for (let i = 0; i < expanded.length; i++)
    for (let j = 0; j < i; j++) {
      const reason = memberConflict(expanded[i], expanded[j], automatic);
      if (reason && reason !== "time_gap") return reason;
      warning ??= reason;
    }
  // A star of independent albums must be grounded in ONE ad, not in a
  // chain of similar categories. Missing identity remains review-only.
  const albums = new Set(
    members.flatMap((m) => (m.mediaGroupId ? [m.mediaGroupId] : [])),
  );
  if (automatic && albums.size > 1) {
    const anchor = members.some((m) => {
      const text = m.textBody || m.caption;
      if (!text) return false;
      const category = explicitCategory(text);
      const codes = [...extractProductIdentifiers(text).skus].map((value) =>
        value.split(":")[1].replaceAll("-", ""),
      );
      if (!category || codes.length !== 1) return false;
      return [...albums].every((album) =>
        members.some(
          (member) =>
            member.mediaGroupId === album &&
            categories
              .get(member.id)
              ?.some(
                (photo) =>
                  explicitCategory(photo.category) === category &&
                  printedModelCode(photo.model) === codes[0],
              ),
        ),
      );
    });
    if (!anchor) return "separate_offers";
  }
  return warning;
}

// Check the sources that actually produced this listing, not unrelated offers
// from subsequent imports or proposed price updates for the same product.
export async function publicationSourceConflict(
  workspaceId: string,
  productId: string,
  verifiedAt: Date | null,
) {
  const {
    db,
    productExtractionSources: source,
    productExtractionSuggestions: suggestion,
    menaWhatsAppMessages: m,
    productPublicationJobs: jobs,
  } = schema;
  const rows = await db
    .select({
      id: m.id,
      textBody: m.textBody,
      caption: m.caption,
      messageTimestamp: m.messageTimestamp,
      createdAt: m.createdAt,
    })
    .from(suggestion)
    .innerJoin(
      source,
      and(
        eq(source.workspaceId, workspaceId),
        eq(source.suggestionId, suggestion.id),
      ),
    )
    .innerJoin(
      m,
      and(eq(m.workspaceId, workspaceId), eq(m.id, source.messageId)),
    )
    .where(
      and(
        eq(suggestion.workspaceId, workspaceId),
        eq(suggestion.productId, productId),
        eq(suggestion.status, "draft_created"),
      ),
    );
  if (!rows.length) return false;
  const categories = await storedPhotoEvidence(
    db,
    workspaceId,
    rows.map((row) => row.id),
  );
  if (!bundleConflict(rows, categories, false)) return false;
  // An explicit re-verification after this warning releases a corrected listing.
  const [warning] = await db
    .select({ at: jobs.completedAt })
    .from(jobs)
    .where(
      and(
        eq(jobs.workspaceId, workspaceId),
        eq(jobs.productId, productId),
        eq(jobs.lastError, "WHATSAPP_BUNDLE_REVIEW_REQUIRED"),
      ),
    )
    .orderBy(desc(jobs.completedAt))
    .limit(1);
  return !verifiedAt || !warning?.at || verifiedAt <= warning.at;
}
