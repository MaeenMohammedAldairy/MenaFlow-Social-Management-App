import type { MetaInboxItem } from "@workspace/api-client-react";

/** The same identity used to group Meta rows in the inbox. */
export function metaInboxPersonId(item: MetaInboxItem): string {
  return (
    item.actorId ||
    (item.kind === "message"
      ? item.conversationId || item.externalId
      : item.externalId)
  );
}

/** Count the first loaded Meta page and the direct WhatsApp inbox rows. */
export function countLoadedConversations(
  items: MetaInboxItem[],
  whatsappCount: number,
): number {
  return (
    new Set(
      items.map((item) => `${item.platform}:person:${metaInboxPersonId(item)}`),
    ).size + whatsappCount
  );
}
