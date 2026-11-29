/** Media selection helpers shared by opening and restoring a review editor. */
type Preview = { id: string; url: string; mediaType: string };

export function reviewSourcePreviews(sources: readonly { mediaPreviews: readonly Preview[] }[]): Preview[] {
  return [...new Map(sources.flatMap((source) => source.mediaPreviews).map((preview) => [preview.id, preview])).values()].slice(0, 20);
}

export function restoreReviewMedia(
  sourceIds: readonly string[],
  sourcePreviews: readonly Preview[],
  savedIds: readonly string[],
  savedPreviews: readonly Preview[],
  version: number | undefined,
): { ids: string[]; previews: Preview[] } {
  if (version === 1) return { ids: [...savedIds], previews: [...savedPreviews] };
  // Old drafts never displayed source media, so an empty list was not a removal.
  // Keep all uploads even if the combined result exceeds 20; the merchant must
  // explicitly choose which items to remove before the server accepts it.
  return {
    ids: [...new Set([...sourceIds, ...savedIds])],
    previews: [...new Map([...sourcePreviews, ...savedPreviews].map((item) => [item.id, item])).values()],
  };
}
