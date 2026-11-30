import { createHash } from "node:crypto";
import type { WhatsAppAlbumAssociation } from "./whatsapp-message-scope";

/** Album identity helpers — the only parts of the album module still used. */
export function whatsappAlbumId(input: {
  ownerId: string;
  instanceName: string;
  groupJid: string;
  parentMessageId: string;
}): string {
  const sourceKey = JSON.stringify([
    input.ownerId,
    input.instanceName,
    input.groupJid,
    input.parentMessageId,
  ]);
  return `album:${createHash("sha256").update(sourceKey).digest("hex")}`;
}

export function resolveWhatsAppAlbumSource(input: {
  ownerId: string;
  instanceName: string;
  groupJid: string;
  remoteMessageId: string;
  mediaItemCount: number;
  mediaGroupMarker: string | null;
  advertisedMediaCount: number | null;
  isAlbumContainer: boolean;
  association: WhatsAppAlbumAssociation | null;
}): { mediaGroupId: string | null; mediaGroupExpectedCount: number | null; mediaGroupIndex: number | null } {
  const parentMessageId = input.association?.parentMessageId ??
    (input.isAlbumContainer && input.mediaItemCount === 0
      ? input.remoteMessageId
      : input.mediaGroupMarker);
  const hasGroupEvidence = Boolean(
    parentMessageId || input.mediaGroupMarker || input.association || input.isAlbumContainer,
  );
  const mediaGroupId = !hasGroupEvidence
    ? null
    : whatsappAlbumId({
        ownerId: input.ownerId,
        instanceName: input.instanceName,
        groupJid: input.groupJid,
        parentMessageId: parentMessageId ?? input.remoteMessageId,
      });
  return {
    mediaGroupId,
    mediaGroupExpectedCount: input.mediaItemCount > 1
      ? Math.max(input.mediaItemCount, input.advertisedMediaCount ?? 0)
      : input.advertisedMediaCount,
    mediaGroupIndex: input.association?.messageIndex ?? null,
  };
}
