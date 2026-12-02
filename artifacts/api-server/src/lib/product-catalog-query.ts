import { normalizeArabicDigits } from "./arabic-digits.ts";

export type ProductCatalogStatusFilter = "draft" | "active" | "archived";

export type ProductCatalogCursor = {
  updatedAt: Date;
  id: string;
};

export type ParsedProductCatalogQuery = {
  includeArchived: boolean;
  status: ProductCatalogStatusFilter | null;
  search: string;
  asciiSearch: string;
  limit: number | null;
  cursor: ProductCatalogCursor | null;
};

const VALID_STATUSES = new Set<ProductCatalogStatusFilter>([
  "draft",
  "active",
  "archived",
]);
export const MAX_PRODUCT_CATALOG_PAGE_SIZE = 200;
export const DEFAULT_UNPAGINATED_PRODUCT_CAP = 500;

export function parseProductCatalogCursor(
  value: string,
): ProductCatalogCursor | null {
  if (value.length > 1000) return null;
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    );
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !("updatedAt" in parsed) ||
      !("id" in parsed) ||
      typeof parsed.updatedAt !== "string" ||
      typeof parsed.id !== "string" ||
      !parsed.id.trim() ||
      parsed.id.length > 200
    ) {
      return null;
    }
    const updatedAt = new Date(parsed.updatedAt);
    if (!Number.isFinite(updatedAt.getTime())) return null;
    return { updatedAt, id: parsed.id };
  } catch {
    return null;
  }
}

export function encodeProductCatalogCursor(product: {
  updatedAt: Date;
  id: string;
}): string {
  return Buffer.from(
    JSON.stringify({
      updatedAt: product.updatedAt.toISOString(),
      id: product.id,
    }),
  ).toString("base64url");
}

export function parseProductCatalogQuery(
  query: Record<string, unknown>,
): ParsedProductCatalogQuery | null {
  const includeArchived = query.includeArchived === "true";

  let status: ProductCatalogStatusFilter | null = null;
  if (query.status !== undefined && query.status !== "all" && query.status !== "") {
    if (
      typeof query.status !== "string" ||
      !VALID_STATUSES.has(query.status as ProductCatalogStatusFilter)
    ) {
      return null;
    }
    status = query.status as ProductCatalogStatusFilter;
  }

  let search = "";
  if (query.search !== undefined) {
    if (typeof query.search !== "string") return null;
    search = query.search.trim();
    if (search.length > 100) return null;
  }
  const asciiSearch = normalizeArabicDigits(search);

  let limit: number | null = null;
  if (query.limit !== undefined && query.limit !== "") {
    if (typeof query.limit !== "string" && typeof query.limit !== "number") {
      return null;
    }
    const parsed = Number(query.limit);
    if (
      !Number.isInteger(parsed) ||
      parsed < 1 ||
      parsed > MAX_PRODUCT_CATALOG_PAGE_SIZE
    ) {
      return null;
    }
    limit = parsed;
  }

  let cursor: ProductCatalogCursor | null = null;
  if (query.cursor !== undefined && query.cursor !== "") {
    if (typeof query.cursor !== "string") return null;
    cursor = parseProductCatalogCursor(query.cursor);
    if (!cursor) return null;
  }

  return {
    includeArchived,
    status,
    search,
    asciiSearch,
    limit,
    cursor,
  };
}
