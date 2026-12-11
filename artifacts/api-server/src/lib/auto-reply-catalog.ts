import { and, desc, eq, isNotNull, or, sql } from "drizzle-orm";
import { db, products } from "@workspace/db";
import {
  formatMetaAutoReplyPrice,
  isMetaCatalogBrowseQuery,
  isMetaNewArrivalsQuery,
  resolveMetaAutoReplyProductMatch,
  type AutoReplyCatalogSummaryItem,
  type MetaAutoReplyProductContext,
} from "./meta-auto-reply.ts";
import {
  availableProductQuantity,
  escapeLikePattern,
  extractProductLookupStems,
  foldedArabicSql,
} from "./order-product-lookup.ts";
import { extractLookupSkuCandidates } from "./order-intake-policy.ts";
import { verifiedProductFactValues } from "./product-facts.ts";
import type { WhatsAppAutoReplyProductContext } from "./whatsapp-auto-reply.ts";

export type AutoReplyCatalogRow = typeof products.$inferSelect;

const FUZZY_CANDIDATE_CAP = 200;
const SKU_CANDIDATE_CAP = 20;
const BROWSE_SUMMARY_LIMIT = 12;
const BROWSE_QUERY_FETCH_LIMIT = 24;
const TIED_CANDIDATE_LIMIT = 5;
const PROMPT_FACTS_PER_KIND_LIMIT = 12;

function summaryDedupeKey(
  product: Pick<
    AutoReplyCatalogRow,
    "name" | "normalizedName" | "price" | "currency" | "availability"
  >,
): string {
  const nameKey = (product.normalizedName || product.name)
    .trim()
    .toLocaleLowerCase()
    .replace(/\s+/g, " ");
  return JSON.stringify([
    nameKey,
    formatMetaAutoReplyPrice(product.price),
    product.currency ?? null,
    product.availability,
  ]);
}

export function toCatalogSummaryItems(
  rows: ReadonlyArray<
    Pick<
      AutoReplyCatalogRow,
      | "sku"
      | "name"
      | "normalizedName"
      | "price"
      | "currency"
      | "availability"
      | "inventoryTracked"
      | "stockOnHand"
      | "stockReserved"
    >
  >,
  limit = BROWSE_SUMMARY_LIMIT,
): AutoReplyCatalogSummaryItem[] {
  const items: AutoReplyCatalogSummaryItem[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const key = summaryDedupeKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    const availableQuantity = availableProductQuantity(row);
    items.push({
      sku: row.sku,
      name: row.name,
      price: formatMetaAutoReplyPrice(row.price),
      currency: row.currency,
      availability: effectiveProductAvailability(row),
      ...(availableQuantity !== null ? { availableQuantity } : {}),
    });
    if (items.length >= limit) break;
  }
  return items;
}

export function toMetaAutoReplyProductContext(
  product: AutoReplyCatalogRow,
): MetaAutoReplyProductContext {
  const features = verifiedProductFactValues(
    product.features,
    PROMPT_FACTS_PER_KIND_LIMIT,
  );
  const specifications = verifiedProductFactValues(
    product.specifications,
    PROMPT_FACTS_PER_KIND_LIMIT,
  );
  const accessories = verifiedProductFactValues(
    product.accessories,
    PROMPT_FACTS_PER_KIND_LIMIT,
  );
  const availableQuantity = availableProductQuantity(product);
  return {
    sku: product.sku,
    name: product.name,
    aliases: product.aliases,
    description: product.description,
    ...(features.length > 0 ? { features } : {}),
    ...(specifications.length > 0 ? { specifications } : {}),
    ...(accessories.length > 0 ? { accessories } : {}),
    price: formatMetaAutoReplyPrice(product.price),
    currency: product.currency,
    availability: effectiveProductAvailability(product),
    ...(availableQuantity !== null ? { availableQuantity } : {}),
    verifiedAt: product.verifiedAt?.toISOString() ?? "",
  };
}

export function toWhatsAppAutoReplyProductContext(
  product: AutoReplyCatalogRow,
): WhatsAppAutoReplyProductContext {
  const features = verifiedProductFactValues(
    product.features,
    PROMPT_FACTS_PER_KIND_LIMIT,
  );
  const specifications = verifiedProductFactValues(
    product.specifications,
    PROMPT_FACTS_PER_KIND_LIMIT,
  );
  const accessories = verifiedProductFactValues(
    product.accessories,
    PROMPT_FACTS_PER_KIND_LIMIT,
  );
  const availableQuantity = availableProductQuantity(product);
  return {
    name: product.name,
    sku: product.sku,
    aliases: product.aliases,
    price: formatMetaAutoReplyPrice(product.price),
    currency: product.currency,
    availability: effectiveProductAvailability(product),
    ...(availableQuantity !== null ? { availableQuantity } : {}),
    description: product.description,
    ...(features.length > 0 ? { features } : {}),
    ...(specifications.length > 0 ? { specifications } : {}),
    ...(accessories.length > 0 ? { accessories } : {}),
    verifiedAt: product.verifiedAt?.toISOString() ?? "",
  };
}

/**
 * Catalog-size-independent candidate loader shared across Meta & WhatsApp
 * automatic replies (live queues and settings test endpoints).
 *
 * Replaces the old `LIMIT 100` / `LIMIT 500` full-table fetches, folds Arabic
 * orthography in SQL (`ة/ه`, `أإآٱ/ا`, `ى/ي`, diacritics), and searches
 * structured facts (`features`, `specifications`, `accessories`) alongside
 * name, SKU, aliases, and description.
 */
export async function loadAutoReplyProductCandidates(input: {
  workspaceId: string;
  text: string;
  priorityText?: string;
  maxStems?: number;
  client?: Pick<typeof db, "select">;
}): Promise<AutoReplyCatalogRow[]> {
  const combinedText = input.priorityText
    ? `${input.priorityText}\n${input.text}`
    : input.text;
  if (!combinedText.trim()) return [];
  const reader = input.client ?? db;
  const baseWhere = and(
    eq(products.workspaceId, input.workspaceId),
    eq(products.status, "active"),
    isNotNull(products.verifiedAt),
  );

  const skuCandidates = input.priorityText
    ? []
    : extractLookupSkuCandidates(combinedText);
  const skuLower = sql`lower(${products.sku})`;
  if (skuCandidates.length > 0) {
    const exactRows = await reader
      .select()
      .from(products)
      .where(
        and(
          baseWhere,
          or(...skuCandidates.map((sku) => eq(skuLower, sku))),
        ),
      )
      .orderBy(desc(products.updatedAt))
      .limit(SKU_CANDIDATE_CAP);
    if (exactRows.length > 0) return exactRows;

    const variantRows = await reader
      .select()
      .from(products)
      .where(
        and(
          baseWhere,
          or(
            ...skuCandidates.map(
              (sku) =>
                sql`${skuLower} LIKE ${`${escapeLikePattern(sku)}-%`} ESCAPE '\\'`,
            ),
          ),
        ),
      )
      .orderBy(desc(products.updatedAt))
      .limit(SKU_CANDIDATE_CAP);
    if (variantRows.length > 0) return variantRows;
  }

  const maxStems = input.maxStems ?? 4;
  const stemSet = new Set<string>();
  if (input.priorityText) {
    for (const stem of extractProductLookupStems(input.priorityText, maxStems)) {
      stemSet.add(stem);
    }
  }
  for (const stem of extractProductLookupStems(input.text, maxStems)) {
    if (stemSet.size >= maxStems) break;
    stemSet.add(stem);
  }
  const stems = [...stemSet];
  if (stems.length === 0) return [];

  const termPredicate = or(
    ...stems.flatMap((stem) => {
      const pattern = `%${escapeLikePattern(stem)}%`;
      return [
        sql`${foldedArabicSql(products.name)} ILIKE ${pattern} ESCAPE '\\'`,
        sql`${products.sku} ILIKE ${pattern} ESCAPE '\\'`,
        sql`${foldedArabicSql(sql`${products.aliases}::text`)} ILIKE ${pattern} ESCAPE '\\'`,
        sql`${foldedArabicSql(products.description)} ILIKE ${pattern} ESCAPE '\\'`,
        sql`${foldedArabicSql(sql`${products.features}::text`)} ILIKE ${pattern} ESCAPE '\\'`,
        sql`${foldedArabicSql(sql`${products.specifications}::text`)} ILIKE ${pattern} ESCAPE '\\'`,
        sql`${foldedArabicSql(sql`${products.accessories}::text`)} ILIKE ${pattern} ESCAPE '\\'`,
      ];
    }),
  );

  return reader
    .select()
    .from(products)
    .where(and(baseWhere, termPredicate))
    .orderBy(desc(products.updatedAt))
    .limit(FUZZY_CANDIDATE_CAP);
}

export function effectiveProductAvailability(
  product: Pick<
    AutoReplyCatalogRow,
    "availability" | "inventoryTracked" | "stockOnHand" | "stockReserved"
  >,
): AutoReplyCatalogRow["availability"] {
  // A merchant may have flipped to in_stock while the stock was zeroed since
  // (reservation, write-off, sync drift). If the product is tracked and there
  // is nothing available, the truthful display — and the facts handed to the
  // model — say out_of_stock, not in_stock.
  if (
    product.availability === "in_stock" &&
    availableProductQuantity(product) === 0
  ) {
    return "out_of_stock";
  }
  return product.availability;
}

export type ResolvedAutoReplyCatalogContext = {
  matchingProduct: AutoReplyCatalogRow | null;
  matchingProductCandidates: AutoReplyCatalogSummaryItem[];
  catalogSummary: AutoReplyCatalogSummaryItem[];
  totalVerifiedProducts: number | null;
  isBrowseQuery: boolean;
  isNewArrivalsQuery: boolean;
};

export async function loadAutoReplyCatalogBrowseSummary(input: {
  workspaceId: string;
  isNewArrivalsQuery: boolean;
  limit?: number;
  client?: Pick<typeof db, "select">;
}): Promise<{
  catalogSummary: AutoReplyCatalogSummaryItem[];
  totalVerifiedProducts: number;
}> {
  const reader = input.client ?? db;
  const baseWhere = and(
    eq(products.workspaceId, input.workspaceId),
    eq(products.status, "active"),
    isNotNull(products.verifiedAt),
  );
  const availabilityRank = sql<number>`CASE ${products.availability}
    WHEN 'in_stock' THEN 0
    WHEN 'preorder' THEN 1
    WHEN 'unknown' THEN 2
    ELSE 3
  END`;

  const [countResult, rows] = await Promise.all([
    reader
      .select({ count: sql<number>`count(*)::int` })
      .from(products)
      .where(baseWhere),
    reader
      .select({
        sku: products.sku,
        name: products.name,
        normalizedName: products.normalizedName,
        price: products.price,
        currency: products.currency,
        availability: products.availability,
        inventoryTracked: products.inventoryTracked,
        stockOnHand: products.stockOnHand,
        stockReserved: products.stockReserved,
      })
      .from(products)
      .where(baseWhere)
      .orderBy(
        ...(input.isNewArrivalsQuery
          ? [desc(products.verifiedAt), desc(products.updatedAt), desc(products.id)]
          : [
              availabilityRank,
              desc(products.verifiedAt),
              desc(products.updatedAt),
              desc(products.id),
            ]),
      )
      .limit(BROWSE_QUERY_FETCH_LIMIT),
  ]);

  const limit = input.limit ?? BROWSE_SUMMARY_LIMIT;
  const dedupedRows = toCatalogSummaryItems(rows, rows.length);
  const rawTotal = Number(countResult[0]?.count ?? 0);
  const totalVerifiedProducts =
    rows.length < BROWSE_QUERY_FETCH_LIMIT
      ? dedupedRows.length
      : Math.max(rawTotal, dedupedRows.length);

  return {
    catalogSummary: dedupedRows.slice(0, limit),
    totalVerifiedProducts,
  };
}

export async function resolveAutoReplyCatalogContext(input: {
  workspaceId: string;
  currentMessage: string;
  searchText: string;
  allowBrowseSummary?: boolean;
  client?: Pick<typeof db, "select">;
}): Promise<ResolvedAutoReplyCatalogContext> {
  const isNewArrivalsQuery = isMetaNewArrivalsQuery(input.currentMessage);
  const isBrowseQuery =
    isNewArrivalsQuery || isMetaCatalogBrowseQuery(input.currentMessage);

  if (isBrowseQuery) {
    if (input.allowBrowseSummary === false) {
      return {
        matchingProduct: null,
        matchingProductCandidates: [],
        catalogSummary: [],
        totalVerifiedProducts: null,
        isBrowseQuery: true,
        isNewArrivalsQuery,
      };
    }
    const { catalogSummary, totalVerifiedProducts } =
      await loadAutoReplyCatalogBrowseSummary({
        workspaceId: input.workspaceId,
        isNewArrivalsQuery,
        client: input.client,
      });
    return {
      matchingProduct: null,
      matchingProductCandidates: [],
      catalogSummary,
      totalVerifiedProducts,
      isBrowseQuery: true,
      isNewArrivalsQuery,
    };
  }

  if (!input.searchText.trim()) {
    return {
      matchingProduct: null,
      matchingProductCandidates: [],
      catalogSummary: [],
      totalVerifiedProducts: null,
      isBrowseQuery: false,
      isNewArrivalsQuery: false,
    };
  }

  const candidates = await loadAutoReplyProductCandidates({
    workspaceId: input.workspaceId,
    text: input.searchText,
    client: input.client,
  });
  const match = resolveMetaAutoReplyProductMatch(candidates, input.searchText);
  return {
    matchingProduct: match.product,
    matchingProductCandidates:
      match.tiedCandidates.length > 0
        ? toCatalogSummaryItems(match.tiedCandidates, TIED_CANDIDATE_LIMIT)
        : [],
    catalogSummary: [],
    totalVerifiedProducts: null,
    isBrowseQuery: false,
    isNewArrivalsQuery: false,
  };
}
