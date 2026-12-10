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
  // Only a confirmed source may own an album id.
  //
  // The client marker (`mediaGroupMarker`) is whatever the sending app happened
  // to put in a `groupedId`-shaped field. Nothing verifies it, no code groups on
  // it, and `mediaGroupSource` stays null for it — yet it used to be written into
  // `media_group_id` and flip `mediaGroupIsAlbum`, so the row claimed to be part
  // of an album that no confirmed evidence ever described. Both confirmed sources
  // (a protocol association, a provider album container) carry their own parent
  // key, so the marker is never needed to name a real album; when it is the only
  // signal, the honest answer is «not confirmed» — leave the columns null rather
  // than store a claim the rest of the system will refuse to read.
  const parentMessageId = input.association?.parentMessageId ??
    (input.isAlbumContainer && input.mediaItemCount === 0
      ? input.remoteMessageId
      : null);
  const hasConfirmedEvidence = Boolean(parentMessageId);
  const mediaGroupId = !hasConfirmedEvidence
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
