export const WHATSAPP_SYNC_GROUP_PAGE_SIZE = 25;

export type WhatsAppSyncGroupPage<T> = {
  items: T[];
  page: number;
  pageCount: number;
  startIndex: number;
  endIndex: number;
};

/** Keep the sync-status view bounded even when a workspace selects hundreds of groups. */
export function whatsappSyncGroupPage<T>(
  items: readonly T[],
  requestedPage: number,
  requestedPageSize = WHATSAPP_SYNC_GROUP_PAGE_SIZE,
): WhatsAppSyncGroupPage<T> {
  const pageSize = Number.isFinite(requestedPageSize)
    ? Math.max(1, Math.trunc(requestedPageSize))
    : WHATSAPP_SYNC_GROUP_PAGE_SIZE;
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  const page = Number.isFinite(requestedPage)
    ? Math.min(Math.max(0, Math.trunc(requestedPage)), pageCount - 1)
    : 0;
  const startIndex = page * pageSize;
  const endIndex = Math.min(startIndex + pageSize, items.length);

  return {
    items: items.slice(startIndex, endIndex),
    page,
    pageCount,
    startIndex,
    endIndex,
  };
}
