/** Avoid repeatedly refetching a growing offset-based infinite list. */
export function shouldAutoRefreshReviewPages(data: { pages: readonly unknown[] } | undefined): boolean {
  return (data?.pages.length ?? 0) <= 1;
}
