/** Immutable selection helpers shared by the product catalog bulk actions. */
export function toggleSelectedId<T>(
  selected: ReadonlySet<T>,
  id: T,
  limit = Number.POSITIVE_INFINITY,
): Set<T> | null {
  const next = new Set(selected);
  if (next.has(id)) {
    next.delete(id);
    return next;
  }
  if (next.size >= Math.max(0, Math.floor(limit))) return null;
  next.add(id);
  return next;
}

/**
 * Toggle the currently visible selectable IDs without exceeding the catalog's
 * selection cap. Unchecking always removes the visible IDs; checking adds as
 * many as fit and reports whether some were left out.
 */
export function toggleVisibleIds<T>(
  selected: ReadonlySet<T>,
  visibleIds: readonly T[],
  allVisibleSelected: boolean,
  limit: number,
): { selected: Set<T>; limitReached: boolean } {
  const next = new Set(selected);
  const maximum = Math.max(0, Math.floor(limit));
  let limitReached = false;

  if (allVisibleSelected) {
    for (const id of visibleIds) next.delete(id);
  } else {
    for (const id of visibleIds) {
      if (next.has(id)) continue;
      if (next.size >= maximum) {
        limitReached = true;
        continue;
      }
      next.add(id);
    }
  }

  return { selected: next, limitReached };
}
