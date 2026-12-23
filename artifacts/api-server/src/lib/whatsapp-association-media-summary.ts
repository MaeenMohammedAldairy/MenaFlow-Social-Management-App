/**
 * Small, status-aware media summary for WhatsApp association candidates.
 *
 * A database row only proves that a media item was announced, not that it can
 * be previewed. Association rules should use stored items as media evidence;
 * pending downloads and settled failures remain visible as separate states but
 * must not masquerade as an available photo.
 */
import { isExpiredWhatsAppMediaFailure } from "./whatsapp-media-expiry-policy.ts";

export type WhatsAppAssociationMediaStatusRow = {
  downloadStatus?: string | null;
  failureReason?: string | null;
  /** Content fingerprint; only meaningful for stored images (identity). */
  sha256?: string | null;
  mediaType?: string | null;
};

export type WhatsAppAssociationMediaSummary = {
  /** All tracked media rows, regardless of whether they can be read. */
  mediaCount: number;
  storedMediaCount: number;
  pendingMediaCount: number;
  /** Includes expired failures; expiredMediaCount is a subset. */
  failedMediaCount: number;
  expiredMediaCount: number;
  /**
   * Sorted, de-duplicated fingerprints of the stored images on the message.
   * Feeds content identity (whatsapp-content-identity.ts): identical photo
   * sets across re-posts must resolve to one content, not many.
   */
  imageSha256s: string[];
};

export const EMPTY_WHATSAPP_ASSOCIATION_MEDIA_SUMMARY: WhatsAppAssociationMediaSummary = {
  mediaCount: 0,
  storedMediaCount: 0,
  pendingMediaCount: 0,
  failedMediaCount: 0,
  expiredMediaCount: 0,
  imageSha256s: [],
};

/** Summarize attachment states without treating an old, failed row as pending. */
export function summarizeWhatsAppAssociationMediaRows(
  rows: readonly WhatsAppAssociationMediaStatusRow[],
  messageTimestamp: Date | string | null | undefined,
  now: Date = new Date(),
): WhatsAppAssociationMediaSummary {
  const summary: WhatsAppAssociationMediaSummary = {
    ...EMPTY_WHATSAPP_ASSOCIATION_MEDIA_SUMMARY,
  };
  const imageSha256s = new Set<string>();
  for (const row of rows) {
    summary.mediaCount += 1;
    if (row.downloadStatus === "stored") {
      summary.storedMediaCount += 1;
      if (row.mediaType === "image" && row.sha256) {
        imageSha256s.add(row.sha256.toLowerCase());
      }
    } else if (row.downloadStatus === "pending") {
      summary.pendingMediaCount += 1;
    } else if (row.downloadStatus === "failed") {
      summary.failedMediaCount += 1;
      if (isExpiredWhatsAppMediaFailure({
        downloadStatus: row.downloadStatus,
        failureReason: row.failureReason,
        messageTimestamp,
        now,
      })) {
        summary.expiredMediaCount += 1;
      }
    }
  }
  summary.imageSha256s = [...imageSha256s].sort();
  return summary;
}
