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
};

export type WhatsAppAssociationMediaSummary = {
  /** All tracked media rows, regardless of whether they can be read. */
  mediaCount: number;
  storedMediaCount: number;
  pendingMediaCount: number;
  /** Includes expired failures; expiredMediaCount is a subset. */
  failedMediaCount: number;
  expiredMediaCount: number;
};

export const EMPTY_WHATSAPP_ASSOCIATION_MEDIA_SUMMARY: WhatsAppAssociationMediaSummary = {
  mediaCount: 0,
  storedMediaCount: 0,
  pendingMediaCount: 0,
  failedMediaCount: 0,
  expiredMediaCount: 0,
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
  for (const row of rows) {
    summary.mediaCount += 1;
    if (row.downloadStatus === "stored") {
      summary.storedMediaCount += 1;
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
  return summary;
}
