/**
 * Whether an inbox item still owes a reply.
 *
 * Derived, not stored: Meta reports `replyStatus` only while a reply is in
 * flight (sending/unknown), so a settled conversation is one with no
 * `repliedAt` and no automatic reply marked `sent`. Every surface uses this
 * single definition — the inbox slice and the dashboard board — so their
 * counts cannot disagree.
 *
 * Structurally typed and dependency-free on purpose: plain Node can test it
 * without loading the generated API client.
 */
export type AwaitingItem = {
  repliedAt?: string | null;
  autoReplyStatus?: string | null;
};

export function metaInboxAwaitingReply(item: AwaitingItem): boolean {
  if (item.repliedAt) return false;
  return item.autoReplyStatus !== "sent";
}
