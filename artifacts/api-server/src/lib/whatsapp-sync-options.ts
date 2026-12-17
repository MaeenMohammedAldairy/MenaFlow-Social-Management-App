export interface WhatsAppSyncOptions {
  syncMessagesEnabled: boolean;
  syncImagesEnabled: boolean;
  syncVideosEnabled: boolean;
}

export function hasEnabledWhatsAppSyncType(
  options: WhatsAppSyncOptions,
): boolean {
  return (
    options.syncMessagesEnabled ||
    options.syncImagesEnabled ||
    options.syncVideosEnabled
  );
}

export interface WhatsAppMediaItem {
  mediaType?: unknown;
  mimeType?: unknown;
}

export type WhatsAppMediaScope = "group" | "direct";

function baseMimeType(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.split(";", 1)[0].trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

export function filterWhatsAppMediaItems<T extends WhatsAppMediaItem>(
  items: T[],
  options: WhatsAppSyncOptions,
  scope: WhatsAppMediaScope = "group",
): T[] {
  return items.filter((item) => {
    const mediaType =
      typeof item.mediaType === "string"
        ? item.mediaType.toLowerCase()
        : "unknown";
    if (mediaType === "image") return options.syncImagesEnabled;
    if (mediaType === "video") return options.syncVideosEnabled;
    if (scope === "direct" && options.syncMessagesEnabled) {
      if (mediaType === "audio") return true;
      if (mediaType === "document") {
        // Direct Inbox permits PDF documents only (missing MIME is deferred to
        // download-time MIME + magic-byte validation).
        const mime = baseMimeType(item.mimeType);
        return mime === null || mime === "application/pdf";
      }
    }
    // Merchant groups (and default scope) block audio, documents, stickers, and
    // unknown/unsupported media types from download.
    return false;
  });
}

export function shouldSyncWhatsAppMessage(
  syncMessagesEnabled: boolean,
  hasTextContent: boolean,
  hasMediaContent: boolean,
  selectedMediaCount: number,
  hasAlbumStructure = false,
): boolean {
  return (
    selectedMediaCount > 0 ||
    hasAlbumStructure ||
    (syncMessagesEnabled && (hasTextContent || hasMediaContent))
  );
}
