import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  or,
  sql,
  type SQLWrapper,
} from "drizzle-orm";
import { db, products } from "@workspace/db";
import { metaPostSearchTerms } from "./meta-auto-reply.ts";
import { extractLookupSkuCandidates } from "./order-intake-policy.ts";

const ARABIC_FOLD_FROM =
  "أإآٱىة\u064B\u064C\u064D\u064E\u064F\u0650\u0651\u0652\u0653\u0654\u0655\u0656\u0657\u0658\u0659\u065A\u065B\u065C\u065D\u065E\u065F\u0670\u0640";
const ARABIC_FOLD_TO = "اااايه";

/**
 * Mirrors `metaPostSearchTerms` Arabic normalization in PostgreSQL so stems
 * like «ولاعه» and «حمام» pre-filter rows stored as «ولاعة» and «الحمّام».
 */
export function foldedArabicSql(expression: SQLWrapper) {
  return sql`translate(coalesce(${expression}, ''), ${ARABIC_FOLD_FROM}, ${ARABIC_FOLD_TO})`;
}

export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/gu, "\\$&");
}

export function extractProductLookupStems(text: string, limit = 3): string[] {
  const allTerms = metaPostSearchTerms(text);
  const stems = new Set<string>();
  for (const term of allTerms) {
    const bare = term.startsWith("ال") ? term.slice(2) : term;
    const candidate = bare && allTerms.has(bare) ? bare : term;
    if (candidate.length >= 3 || /^[\u0621-\u064A]{2}$/u.test(candidate)) {
      stems.add(candidate);
    }
  }
  return [...stems]
    .sort((a, b) => b.length - a.length || a.localeCompare(b))
    .slice(0, limit);
}

export type OrderProductLookupRow = {
  id: string;
  sku: string | null;
  name: string;
  aliases: string[];
  description: string;
  mediaUrls: string[];
  inventoryTracked?: boolean;
  stockOnHand?: number;
  stockReserved?: number;
};

export function availableProductQuantity(
  product: Pick<OrderProductLookupRow, "inventoryTracked" | "stockOnHand" | "stockReserved"> | null | undefined,
): number | null {
  if (!product?.inventoryTracked) return null;
  return Math.max(0, (product.stockOnHand ?? 0) - (product.stockReserved ?? 0));
}

const FUZZY_CANDIDATE_CAP = 200;
const VARIANT_CANDIDATE_CAP = 20;

/**
 * Catalog-size-independent candidate loader (Finding 13).
 *
 * The old intake loaded the newest 200 (WhatsApp) / 500 (Meta) products, so any
 * product older than that could never match. Here:
 * 1. Exact SKU codes in the message (`23505`, `HC-01`, `كود: 42`) are looked up
 *    directly by `lower(sku)` regardless of catalog size or `updated_at`.
 * 2. Variant families (`23505-40`, `23505-42`) are fetched by SKU prefix.
 * 3. Free-text name/alias/description candidates are pre-filtered in SQL with
 *    `ILIKE` on up to three distinctive search terms, then ranked in JS by the
 *    same deterministic scorer as before.
 */
export async function loadOrderProductCandidates(input: {
  workspaceId: string;
  text: string;
  /**
   * Product IDs already stored on a multi-turn intake (Finding 13 / A5).
   * On turn 2+ the buyer sends a name/phone/address, so filtering candidates by
   * `text` alone drops the chosen product and `productsList.find(id)` fails.
   * Stored products are always unioned in (first) regardless of catalog size.
   */
  productIds?: readonly string[];
  client?: Pick<typeof db, "select">;
}): Promise<OrderProductLookupRow[]> {
  const reader = input.client ?? db;
  const baseWhere = and(
    eq(products.workspaceId, input.workspaceId),
    eq(products.status, "active"),
    isNotNull(products.verifiedAt),
  );
  const selection = {
    id: products.id,
    sku: products.sku,
    name: products.name,
    aliases: products.aliases,
    description: products.description,
    mediaUrls: products.mediaUrls,
    inventoryTracked: products.inventoryTracked,
    stockOnHand: products.stockOnHand,
    stockReserved: products.stockReserved,
  };

  const pinnedIds = [...new Set((input.productIds ?? []).filter(Boolean))];
  const pinnedRows: OrderProductLookupRow[] = pinnedIds.length
    ? await reader
        .select(selection)
        .from(products)
        .where(and(baseWhere, inArray(products.id, pinnedIds)))
    : [];
  const withPinned = (rows: OrderProductLookupRow[]): OrderProductLookupRow[] => {
    if (pinnedRows.length === 0) return rows;
    const seen = new Set(pinnedRows.map((row) => row.id));
    return [...pinnedRows, ...rows.filter((row) => !seen.has(row.id))];
  };
  // A name/phone/address turn with no text has no product terms.
  if (!input.text.trim()) return pinnedRows;

  const skuCandidates = extractLookupSkuCandidates(input.text);
  const skuLower = sql`lower(${products.sku})`;

  if (skuCandidates.length > 0) {
    const exactRows = await reader
      .select(selection)
      .from(products)
      .where(
        and(
          baseWhere,
          or(...skuCandidates.map((sku) => eq(skuLower, sku))),
        ),
      )
      .orderBy(desc(products.updatedAt))
      .limit(VARIANT_CANDIDATE_CAP);
    if (exactRows.length > 0) return withPinned(exactRows);

    // Prefix variants (e.g. buyer typed family SKU `23505` for `23505-42`).
    const variantRows = await reader
      .select(selection)
      .from(products)
      .where(
        and(
          baseWhere,
          or(
            ...skuCandidates.map(
              (sku) => sql`${skuLower} LIKE ${`${escapeLikePattern(sku)}-%`} ESCAPE '\\'`,
            ),
          ),
        ),
      )
      .orderBy(desc(products.updatedAt))
      .limit(VARIANT_CANDIDATE_CAP);
    if (variantRows.length > 0) return withPinned(variantRows);
  }

  // `%حراري%` matches both «حراري» and «الحراري», whereas `%الحراري%` misses a
  // bare noun in the product name. Strip the article (when safe) and dedupe
  // stems before picking the three longest distinctive terms.
  const terms = extractProductLookupStems(input.text, 3);

  const termPredicate = terms.length
    ? or(
        ...terms.flatMap((term) => {
          const pattern = `%${escapeLikePattern(term)}%`;
          return [
            sql`${foldedArabicSql(products.name)} ILIKE ${pattern} ESCAPE '\\'`,
            sql`${products.sku} ILIKE ${pattern} ESCAPE '\\'`,
            sql`${foldedArabicSql(sql`${products.aliases}::text`)} ILIKE ${pattern} ESCAPE '\\'`,
            sql`${foldedArabicSql(products.description)} ILIKE ${pattern} ESCAPE '\\'`,
          ];
        }),
      )
    : undefined;

  // Pure contact/address turns have no product stems: do not load 200 unrelated
  // newest products that could hijack `matchMetaAutoReplyProduct` on a name.
  if (!termPredicate) return pinnedRows;

  const fuzzyRows = await reader
    .select(selection)
    .from(products)
    .where(and(baseWhere, termPredicate))
    .orderBy(desc(products.updatedAt))
    .limit(FUZZY_CANDIDATE_CAP);
  return withPinned(fuzzyRows);
}
