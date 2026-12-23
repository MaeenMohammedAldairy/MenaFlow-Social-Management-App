/**
 * How many of a product a merchant can actually sell.
 *
 * `stockOnHand - stockReserved` was written out in four places and three of them
 * clamped at zero. The fourth rendered the raw difference, so a product with two
 * units on hand and three reserved — possible when an order is placed as stock is
 * adjusted — showed «متاح -1» to the merchant taking the order.
 *
 * Negative availability is not a state worth showing. The database refuses to
 * reserve more than is on hand, so a negative number means the ledger is mid-fix,
 * and the useful answer until it is fixed is "none available", not an arithmetic
 * result the merchant has to interpret.
 */

export function availableStock(product: {
  inventoryTracked?: boolean | null;
  stockOnHand?: number | null;
  stockReserved?: number | null;
}): number {
  if (!product.inventoryTracked) return 0;
  const onHand = product.stockOnHand ?? 0;
  const reserved = product.stockReserved ?? 0;
  const available = onHand - reserved;
  return Number.isFinite(available) ? Math.max(0, available) : 0;
}

/**
 * Whether the stock is low enough to warn about.
 *
 * A threshold of zero means "no warning configured", not "warn when empty": a
 * merchant who has not set one should not get an alert the first time he sells
 * his last unit.
 */
export function isLowStock(
  product: {
    inventoryTracked?: boolean | null;
    stockOnHand?: number | null;
    stockReserved?: number | null;
    lowStockThreshold?: number | null;
  },
  available = availableStock(product),
): boolean {
  const threshold = product.lowStockThreshold ?? 0;
  return (
    Boolean(product.inventoryTracked) && threshold > 0 && available <= threshold
  );
}

export type DraftSelection = {
  name: string;
  price: string | null;
  currency: string | null;
  quantity: number;
};

// Compare with the full orderable catalog, never the filtered search results.
export function reviewDraftSelection(
  selection: DraftSelection,
  product?: Omit<DraftSelection, "quantity"> &
    Parameters<typeof availableStock>[0],
) {
  if (!product) return "unavailable";
  if (
    product.inventoryTracked &&
    selection.quantity > availableStock(product)
  ) {
    return "shortage";
  }
  if (
    selection.currency !== product.currency ||
    Number(selection.price) !== Number(product.price)
  ) {
    return "price_changed";
  }
  return null;
}
