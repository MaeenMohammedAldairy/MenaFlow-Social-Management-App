import type { MetaInboxItem } from "@workspace/api-client-react";
import { metaInboxPersonId } from "./inbox-count.ts";

export type MetaInboxFilter = "all" | MetaInboxItem["kind"];
export type InboxPlatformSelection =
  "all" | MetaInboxItem["platform"] | "whatsapp";

/**
 * Counts *grouped conversations* per interaction filter (`all`, `message`,
 * `comment`) so the filter chip badges match the conversation rows rendered
 * below them instead of summing raw Meta items with grouped WhatsApp threads.
 */
export function countInboxFilterConversations(input: {
  items: readonly MetaInboxItem[];
  platform: InboxPlatformSelection;
  showsWhatsApp: boolean;
  whatsappConversationCount: number;
}): Record<MetaInboxFilter, number> {
  const { items, platform, showsWhatsApp, whatsappConversationCount } = input;
  const allGroups = new Set<string>();
  const messageGroups = new Set<string>();
  const commentGroups = new Set<string>();

  for (const item of items) {
    if (platform !== "all" && item.platform !== platform) continue;
    const key = `${item.platform}:person:${metaInboxPersonId(item)}`;
    allGroups.add(key);
    if (item.kind === "message") {
      messageGroups.add(key);
    } else if (item.kind === "comment") {
      commentGroups.add(key);
    }
  }

  const whatsappExtra = showsWhatsApp ? whatsappConversationCount : 0;
  return {
    all: allGroups.size + whatsappExtra,
    message: messageGroups.size + whatsappExtra,
    comment: commentGroups.size,
  };
}

/**
 * Applies a partial update to a Meta inbox item across older paginated pages,
 * keeping older loaded items synchronized when the merchant replies, confirms
 * an unknown send, or retries an automatic reply without waiting on a full reset.
 */
export function patchOlderMetaInboxPages<
  TPage extends { items: MetaInboxItem[] },
>(
  pages: readonly TPage[],
  itemId: string,
  patch: Partial<MetaInboxItem>,
): TPage[] {
  let changed = false;
  const next = pages.map((page) => {
    let pageChanged = false;
    const items = page.items.map((item) => {
      if (item.id !== itemId) return item;
      pageChanged = true;
      changed = true;
      return { ...item, ...patch };
    });
    return pageChanged ? { ...page, items } : page;
  });
  return changed ? next : [...pages];
}

/**
 * Whether a failed WhatsApp direct-conversations request should be treated as
 * "no WhatsApp connected" rather than an error banner.
 */
export function isWhatsAppUnlinkedError(error: unknown): boolean {
  if (
    error instanceof Error &&
    error.name === "ApiError" &&
    "status" in error &&
    error.status === 404
  ) {
    return true;
  }
  return false;
}
