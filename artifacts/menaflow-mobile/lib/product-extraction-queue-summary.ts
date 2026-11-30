/** Pending includes jobs paused by quota; do not show them twice as active. */
export function productExtractionQueueSummary(counts: {
  pending: number;
  processing: number;
  quotaPaused: number;
  waitingMedia: number;
  waitingAssociation: number;
  failed: number;
}) {
  return {
    queued: Math.max(0, counts.pending - counts.quotaPaused),
    processing: counts.processing,
    waiting: counts.waitingMedia + counts.waitingAssociation + counts.quotaPaused,
    needsSourceAction: counts.waitingAssociation > 0 || counts.failed > 0,
  };
}
