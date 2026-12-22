import { normalizeArabicMoneyInput } from "./arabic-digits.ts";

export type ProductAvailability =
  "unknown" | "in_stock" | "out_of_stock" | "preorder";
export type ProductStatus = "draft" | "active" | "archived";

export type ProductInput = {
  sku: string | null;
  name: string;
  aliases: string[];
  description: string;
  price: string | null;
  currency: string | null;
  /**
   * Unit cost. Absent means "leave it alone", null means "clear it" — the same
   * convention the other optional fields use, because a PUT that replaces every
   * field must not silently drop a cost the merchant never touched.
   */
  costPrice?: string | null;
  /**
   * Native north/south prices (strict plan Phase 5). Same convention as
   * costPrice: absent means "leave it alone", null clears. A regional price
   * needs its currency, exactly like the main price.
   */
  priceNorth?: string | null;
  currencyNorth?: string | null;
  priceSouth?: string | null;
  currencySouth?: string | null;
  /**

   * Literal category phrase and workspace supplier. Absent means "leave it
   * alone" on update (the costPrice convention); null clears it.
   */
  category?: string | null;
  supplierId?: string | null;
  availability: ProductAvailability;
  status: ProductStatus;
  mediaUrls: string[];
  inventoryTracked?: boolean;
  stockOnHand?: number;
  lowStockThreshold?: number;
  inventoryReason?: string;
  /** Explicit human verification of publish/auto-reply facts. */
  verify?: boolean;
};

export type PublishedPostExtraction = {
  complete: boolean;
  data: {
    name: string | null;
    sku: string | null;
    aliases: string[];
    description: string | null;
    price: string | null;
    currency: string | null;
    availability: Exclude<ProductAvailability, "unknown"> | null;
  };
};

export function publishedPostProductDraft(
  post: {
    title: string;
    body: string;
    mediaUrls: string[];
  },
  extraction?: PublishedPostExtraction,
): ProductInput | null {
  if (!post.title.trim() && !post.body.trim()) return null;
  const data = extraction?.data;
  const hasPriceAndCurrency = Boolean(data?.price && data.currency);
  return {
    sku: data?.sku ?? null,
    name: data?.name ?? "",
    aliases: data?.aliases ?? [],
    description: data?.description ?? "",
    price: hasPriceAndCurrency ? (data?.price ?? null) : null,
    currency: hasPriceAndCurrency ? (data?.currency ?? null) : null,
    availability: data?.availability ?? "unknown",
    status: extraction?.complete ? "active" : "draft",
    mediaUrls: post.mediaUrls,
  };
}

const availabilities = new Set<ProductAvailability>([
  "unknown",
  "in_stock",
  "out_of_stock",
  "preorder",
]);
const statuses = new Set<ProductStatus>(["draft", "active", "archived"]);

export function parseProductInput(value: unknown): ProductInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (
    (input.sku !== undefined &&
      input.sku !== null &&
      typeof input.sku !== "string") ||
    (input.description !== undefined &&
      typeof input.description !== "string") ||
    (input.currency !== undefined &&
      input.currency !== null &&
      typeof input.currency !== "string") ||
    (input.category !== undefined &&
      input.category !== null &&
      typeof input.category !== "string") ||
    (input.supplierId !== undefined &&
      input.supplierId !== null &&
      typeof input.supplierId !== "string") ||
    (input.price !== undefined &&
      input.price !== null &&
      input.price !== "" &&
      typeof input.price !== "string" &&
      typeof input.price !== "number")
  ) {
    return null;
  }
  const sku =
    typeof input.sku === "string" && input.sku.trim() ? input.sku.trim() : null;
  const description =
    typeof input.description === "string" ? input.description.trim() : "";
  const priceValue = input.price;
  const price =
    priceValue === null || priceValue === "" || priceValue === undefined
      ? null
      : typeof priceValue === "string" || typeof priceValue === "number"
        ? normalizeArabicMoneyInput(String(priceValue).trim())
        : null;
  const costValue = input.costPrice;
  const costPrice =
    costValue === null
      ? null
      : costValue === undefined
        ? undefined
        : typeof costValue === "string" || typeof costValue === "number"
          ? normalizeArabicMoneyInput(String(costValue).trim())
          : null;
  const currencyValue = input.currency;
  const currency =
    typeof currencyValue === "string" && currencyValue.trim()
      ? currencyValue.trim().toUpperCase()
      : null;
  // Regional prices mirror the main price/cost parsing exactly, including
  // the absent-vs-null convention for optional fields.
  const parseOptionalMoney = (value: unknown) =>
    value === null || value === ""
      ? null
      : value === undefined
        ? undefined
        : typeof value === "string" || typeof value === "number"
          ? normalizeArabicMoneyInput(String(value).trim()) || null
          : null;
  const parseOptionalCurrency = (value: unknown) =>
    value === null
      ? null
      : value === undefined
        ? undefined
        : typeof value === "string" && value.trim()
          ? value.trim().toUpperCase()
          : null;
  const priceNorth = parseOptionalMoney(input.priceNorth);
  const currencyNorth = parseOptionalCurrency(input.currencyNorth);
  const priceSouth = parseOptionalMoney(input.priceSouth);
  const currencySouth = parseOptionalCurrency(input.currencySouth);

  const category =
    input.category === undefined
      ? undefined
      : typeof input.category === "string" && input.category.trim()
        ? input.category.trim()
        : null;
  const supplierId =
    input.supplierId === undefined
      ? undefined
      : typeof input.supplierId === "string" && input.supplierId.trim()
        ? input.supplierId.trim()
        : null;
  const availability = input.availability;
  const status = input.status;
  const inventoryTracked = input.inventoryTracked;
  const stockOnHand = input.stockOnHand;
  const lowStockThreshold = input.lowStockThreshold;
  const inventoryReason = input.inventoryReason;
  // The explicit human verification flag. It used to be declared on
  // `ProductInput` but never read here, so every route saw `verify` as
  // undefined: "حفظ واعتماد" saved the product as active and left
  // `verifiedAt` null, which kept it "غير معتمد" and unpublishable.
  const verify = input.verify;
  const aliases = Array.isArray(input.aliases) ? input.aliases : [];
  const mediaUrls = Array.isArray(input.mediaUrls) ? input.mediaUrls : [];

  if (
    !name ||
    name.length > 200 ||
    (sku !== null && sku.length > 100) ||
    description.length > 3000 ||
    (price !== null && !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(price)) ||
    (currency !== null && !/^[A-Z]{3}$/.test(currency)) ||
    (category !== undefined && category !== null && category.length > 120) ||
    (supplierId !== undefined &&
      supplierId !== null &&
      supplierId.length > 120) ||
    (price !== null && currency === null) ||
    (costValue !== undefined &&
      costValue !== null &&
      typeof costValue !== "string" &&
      typeof costValue !== "number") ||
    (costPrice !== undefined &&
      costPrice !== null &&
      !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(costPrice)) ||
    // A cost with no price can never produce a margin: the row would hold a
    // number nothing can use, and the database refuses it too.
    (costPrice !== undefined && costPrice !== null && price === null) ||
    (priceNorth !== undefined &&
      priceNorth !== null &&
      !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(priceNorth)) ||
    (priceSouth !== undefined &&
      priceSouth !== null &&
      !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(priceSouth)) ||
    (currencyNorth !== undefined &&
      currencyNorth !== null &&
      !/^[A-Z]{3}$/.test(currencyNorth)) ||
    (currencySouth !== undefined &&
      currencySouth !== null &&
      !/^[A-Z]{3}$/.test(currencySouth)) ||
    // A regional price without its currency is the same half-written state
    // the main price+currency pair refuses (and the database CHECK enforces).
    (priceNorth !== undefined &&
      priceNorth !== null &&
      !currencyNorth) ||
    (priceSouth !== undefined &&
      priceSouth !== null &&
      !currencySouth) ||
    (input.priceNorth !== undefined &&
      input.priceNorth !== null &&
      input.priceNorth !== "" &&
      typeof input.priceNorth !== "string" &&
      typeof input.priceNorth !== "number") ||
    (input.priceSouth !== undefined &&
      input.priceSouth !== null &&
      input.priceSouth !== "" &&
      typeof input.priceSouth !== "string" &&
      typeof input.priceSouth !== "number") ||
    (input.currencyNorth !== undefined &&
      input.currencyNorth !== null &&
      typeof input.currencyNorth !== "string") ||
    (input.currencySouth !== undefined &&
      input.currencySouth !== null &&
      typeof input.currencySouth !== "string") ||
    !availabilities.has(availability as ProductAvailability) ||
    !statuses.has(status as ProductStatus) ||
    (inventoryTracked !== undefined && typeof inventoryTracked !== "boolean") ||
    (stockOnHand !== undefined &&
      (!Number.isInteger(stockOnHand) ||
        (stockOnHand as number) < 0 ||
        (stockOnHand as number) > 2_000_000_000)) ||
    (lowStockThreshold !== undefined &&
      (!Number.isInteger(lowStockThreshold) ||
        (lowStockThreshold as number) < 0 ||
        (lowStockThreshold as number) > 2_000_000_000)) ||
    (verify !== undefined && typeof verify !== "boolean") ||
    (inventoryReason !== undefined &&
      (typeof inventoryReason !== "string" ||
        inventoryReason.trim().length > 240)) ||
    aliases.length > 20 ||
    aliases.some(
      (alias) =>
        typeof alias !== "string" || !alias.trim() || alias.trim().length > 80,
    ) ||
    mediaUrls.length > 20 ||
    mediaUrls.some(
      (url) =>
        typeof url !== "string" || !url.trim() || url.trim().length > 2048,
    ) ||
    (input.aliases !== undefined && !Array.isArray(input.aliases)) ||
    (input.mediaUrls !== undefined && !Array.isArray(input.mediaUrls))
  ) {
    return null;
  }

  return {
    sku,
    name,
    aliases: [...new Set(aliases.map((alias) => alias.trim()))],
    description,
    price,
    currency,
    availability: availability as ProductAvailability,
    status: status as ProductStatus,
    mediaUrls: [...new Set(mediaUrls.map((url) => url.trim()))],
    ...(costPrice !== undefined ? { costPrice } : {}),
    ...(priceNorth !== undefined ? { priceNorth } : {}),
    ...(currencyNorth !== undefined ? { currencyNorth } : {}),
    ...(priceSouth !== undefined ? { priceSouth } : {}),
    ...(currencySouth !== undefined ? { currencySouth } : {}),

    ...(category !== undefined ? { category } : {}),
    ...(supplierId !== undefined ? { supplierId } : {}),
    ...(inventoryTracked !== undefined ? { inventoryTracked } : {}),
    ...(stockOnHand !== undefined
      ? { stockOnHand: stockOnHand as number }
      : {}),
    ...(lowStockThreshold !== undefined
      ? { lowStockThreshold: lowStockThreshold as number }
      : {}),
    ...(typeof inventoryReason === "string"
      ? { inventoryReason: inventoryReason.trim() }
      : {}),
    ...(verify === true ? { verify: true } : {}),
  };
}

/** Partial unique index on `(workspace_id, sku)` for non-null SKUs. */
export const PRODUCT_SKU_UNIQUE_CONSTRAINT = "mena_products_workspace_sku_key";

export const PRODUCT_SKU_CONFLICT_MESSAGE =
  "رقم المنتج مستخدم بالفعل في مساحة العمل.";

/**
 * True when a write failed on the workspace SKU unique index.
 *
 * The routes check the SKU before writing, but that read happens outside the
 * write's transaction, so two concurrent saves (or a path that skipped the
 * check) still reach the index. Drizzle wraps the driver error, so both the
 * error and its `cause` are inspected.
 */
export function isProductSkuConflict(error: unknown): boolean {
  const candidates: unknown[] = [error];
  if (error && typeof error === "object" && "cause" in error) {
    candidates.push((error as { cause?: unknown }).cause);
  }
  return candidates.some((candidate) => {
    if (!candidate || typeof candidate !== "object") return false;
    const record = candidate as { code?: unknown; constraint?: unknown };
    return (
      record.code === "23505" &&
      record.constraint === PRODUCT_SKU_UNIQUE_CONSTRAINT
    );
  });
}

/** Fields quoted to customers by auto-replies/orders and published to Meta. */
export const VERIFIED_PRODUCT_FACT_FIELDS = [
  "name",
  "aliases",
  "description",
  "price",
  "currency",
  "availability",
  "mediaUrls",
] as const;

type ProductFactRow = Partial<
  Record<(typeof VERIFIED_PRODUCT_FACT_FIELDS)[number], unknown>
>;

function normalizeFact(
  key: (typeof VERIFIED_PRODUCT_FACT_FIELDS)[number],
  value: unknown,
): unknown {
  if (Array.isArray(value)) return [...value];
  if (typeof value === "string") {
    const trimmed = value.trim();
    // Numeric strings from decimal columns may arrive as "15.00" while form input sends "15".
    if (key === "price" && trimmed !== "" && Number.isFinite(Number(trimmed))) {
      return String(Number(trimmed));
    }
    return trimmed === "" && (key === "price" || key === "currency")
      ? null
      : trimmed;
  }
  return value ?? null;
}

export function productFactsChanged(
  before: ProductFactRow,
  after: ProductFactRow,
): boolean {
  return VERIFIED_PRODUCT_FACT_FIELDS.some(
    (key) =>
      JSON.stringify(normalizeFact(key, before[key])) !==
      JSON.stringify(normalizeFact(key, after[key])),
  );
}

/**
 * `verifiedAt` means a human reviewed the product facts. Saving with
 * `status: "active"` alone is not verification: the request must either leave
 * an already-verified product's facts untouched, or explicitly ask to verify.
 */
export function resolveVerifiedAt(input: {
  nextStatus: string;
  factsChanged: boolean;
  explicitVerify: boolean;
  now: Date;
  currentStatus?: string;
  currentVerifiedAt?: Date | null;
}): Date | null {
  if (input.nextStatus !== "active") return null;
  if (input.explicitVerify) return input.now;
  if (!input.factsChanged && input.currentStatus === "active") {
    return input.currentVerifiedAt ?? null;
  }
  return null;
}
