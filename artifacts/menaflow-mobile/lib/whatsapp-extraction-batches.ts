/** Maximum number of source message IDs accepted by the extraction API. */
export const WHATSAPP_EXTRACTION_REQUEST_MAX_IDS = 200;

export type WhatsAppExtractionBatchPartialResult = {
  queuedMessages: number;
  groupSourceMessageIds?: string[];
};

/** Carries already-queued work to the UI if a later oversized-batch request fails. */
export class WhatsAppExtractionBatchError extends Error {
  readonly partialResult: WhatsAppExtractionBatchPartialResult;
  readonly originalError: unknown;

  constructor(
    partialResult: WhatsAppExtractionBatchPartialResult,
    originalError: unknown,
  ) {
    super("One or more WhatsApp extraction batches could not be completed.");
    this.name = "WhatsAppExtractionBatchError";
    this.partialResult = partialResult;
    this.originalError = originalError;
  }
}

/**
 * Deduplicate and split a selection into API-sized requests while preserving
 * the user's selection order. The server resolves each selected ID to its
 * complete confirmed album/content bundle, so only source IDs belong here.
 */
export function chunkWhatsAppExtractionMessageIds(
  messageIds: readonly string[],
  maxBatchSize = WHATSAPP_EXTRACTION_REQUEST_MAX_IDS,
): string[][] {
  if (!Number.isInteger(maxBatchSize) || maxBatchSize < 1) {
    throw new RangeError("maxBatchSize must be a positive integer");
  }

  const uniqueMessageIds = [...new Set(messageIds)];
  const chunks: string[][] = [];
  for (
    let offset = 0;
    offset < uniqueMessageIds.length;
    offset += maxBatchSize
  ) {
    chunks.push(uniqueMessageIds.slice(offset, offset + maxBatchSize));
  }
  return chunks;
}

/** Submit all chunks sequentially, preserving a useful result if a later one fails. */
export async function submitWhatsAppExtractionBatches(
  messageIds: readonly string[],
  submitBatch: (
    messageIds: string[],
  ) => Promise<WhatsAppExtractionBatchPartialResult>,
): Promise<WhatsAppExtractionBatchPartialResult> {
  const batches = chunkWhatsAppExtractionMessageIds(messageIds);
  let queuedMessages = 0;
  let completedBatches = 0;
  const groupSourceMessageIds = new Set<string>();

  for (const batch of batches) {
    try {
      const result = await submitBatch(batch);
      completedBatches += 1;
      queuedMessages += result.queuedMessages;
      for (const id of result.groupSourceMessageIds ?? []) {
        groupSourceMessageIds.add(id);
      }
    } catch (error) {
      if (completedBatches === 0) throw error;
      throw new WhatsAppExtractionBatchError(
        {
          queuedMessages,
          ...(groupSourceMessageIds.size > 0
            ? { groupSourceMessageIds: [...groupSourceMessageIds] }
            : {}),
        },
        error,
      );
    }
  }

  return {
    queuedMessages,
    ...(groupSourceMessageIds.size > 0
      ? { groupSourceMessageIds: [...groupSourceMessageIds] }
      : {}),
  };
}
