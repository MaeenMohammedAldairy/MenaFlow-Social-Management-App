import {
  getProductMediaUrl,
  getWhatsAppMediaUrl,
} from "@workspace/api-client-react";
import {
  canonicalPostMediaId,
  isProductMediaId,
} from "./post-edit-draft-storage.ts";
export { mediaPreviewNeedsRefresh } from "./media-preview-policy.ts";
export type StoredMediaPreviewVariant = "original" | "thumbnail";

/** Mint a fresh workspace-scoped URL for stored media without copying bytes. */
export async function refreshStoredMediaPreview(
  mediaReference: string,
  variant: StoredMediaPreviewVariant = "thumbnail",
): Promise<string | null> {
  const mediaId = canonicalPostMediaId(mediaReference);
  if (!mediaId || /^https?:\/\//i.test(mediaId)) return null;
  const result = isProductMediaId(mediaId)
    ? await getProductMediaUrl(mediaId, { variant })
    : await getWhatsAppMediaUrl(mediaId, { variant });
  return typeof result.url === "string" && result.url ? result.url : null;
}
