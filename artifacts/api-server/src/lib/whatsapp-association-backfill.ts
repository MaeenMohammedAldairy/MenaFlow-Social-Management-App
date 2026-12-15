/** A mixed batch must not merge old products through a new message. */
export function reviewHistoricalBatch(
  messages: readonly { messageTimestamp: string | null; createdAt: string }[],
  boundary: string | undefined,
): boolean {
  if (!boundary || !boundary.endsWith("Z")) return true;
  const cutoff = Date.parse(boundary);
  return messages.some(
    (row) => !(Date.parse(row.messageTimestamp ?? row.createdAt) > cutoff),
  );
}
