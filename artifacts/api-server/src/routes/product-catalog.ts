import { and, desc, eq, ilike, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { Router } from "express";
import {
  db,
  posts,
  productPosts,
  productPublicationJobs,
  products,
} from "@workspace/db";

import { requireOwnerId } from "../lib/owner-access";
import {
  DEFAULT_UNPAGINATED_PRODUCT_CAP,
  encodeProductCatalogCursor,
  parseProductCatalogQuery,
} from "../lib/product-catalog-query";

import { GetCatalogProductResponse } from "@workspace/api-zod";
import { metaString } from "../lib/meta-inbox-utils";
import { requireWorkspace, requestWorkspaceId } from "../lib/workspace-context";

const router = Router();
import {
  mediaUrls,
  mediaRequestOrigin,
  productMediaPreviews,
  catalogProductResponse,
} from "./product-route-helpers";

router.get("/social/products", requireWorkspace, async (req, res) => {
  if (!requireOwnerId(req, res)) return;
  const workspaceId = requestWorkspaceId(req);
  const requestOrigin = mediaRequestOrigin(req);
  const parsedQuery = parseProductCatalogQuery(
    req.query as Record<string, unknown>,
  );
  if (!parsedQuery) {
    res.status(400).json({ error: "مرشحات الكتالوج غير صالحة." });
    return;
  }

  const conditions = [eq(products.workspaceId, workspaceId)];
  if (parsedQuery.status) {
    conditions.push(eq(products.status, parsedQuery.status));
  } else if (!parsedQuery.includeArchived) {
    conditions.push(ne(products.status, "archived"));
  }
  if (parsedQuery.search) {
    const pattern = `%${parsedQuery.search.replace(/[\\%_]/g, "\\$&")}%`;
    const asciiPattern = `%${parsedQuery.asciiSearch.replace(/[\\%_]/g, "\\$&")}%`;
    const searchCondition =
      parsedQuery.asciiSearch !== parsedQuery.search
        ? or(
            ilike(products.name, pattern),
            ilike(products.name, asciiPattern),
            ilike(products.sku, pattern),
            ilike(products.sku, asciiPattern),
            ilike(products.description, pattern),
            ilike(products.description, asciiPattern),
          )
        : or(
            ilike(products.name, pattern),
            ilike(products.sku, pattern),
            ilike(products.description, pattern),
          );
    if (searchCondition) conditions.push(searchCondition);
  }
  if (parsedQuery.cursor) {
    const cursorCondition = or(
      lt(products.updatedAt, parsedQuery.cursor.updatedAt),
      and(
        eq(products.updatedAt, parsedQuery.cursor.updatedAt),
        lt(products.id, parsedQuery.cursor.id),
      ),
    );
    if (cursorCondition) conditions.push(cursorCondition);
  }

  const pageSize = parsedQuery.limit ?? DEFAULT_UNPAGINATED_PRODUCT_CAP;
  const productRows = await db
    .select()
    .from(products)
    .where(and(...conditions))
    .orderBy(desc(products.updatedAt), desc(products.id))
    .limit(pageSize + 1);
  const hasMore = productRows.length > pageSize;
  const pageProducts = hasMore ? productRows.slice(0, pageSize) : productRows;
  const productIds = pageProducts.map((product) => product.id);
  const [linkedPostRows, publicationRows] = productIds.length
    ? await Promise.all([
        db
          .select({
            productId: productPosts.productId,
            postId: productPosts.postId,
          })
          .from(productPosts)
          .where(
            and(
              eq(productPosts.workspaceId, workspaceId),
              inArray(productPosts.productId, productIds),
            ),
          ),
        db
          .selectDistinctOn(
            [
              productPublicationJobs.productId,
              productPublicationJobs.channel,
              productPublicationJobs.accountId,
            ],
            {
              productId: productPublicationJobs.productId,
              channel: productPublicationJobs.channel,
              accountId: productPublicationJobs.accountId,
              permalink: productPublicationJobs.permalink,
              createdAt: productPublicationJobs.createdAt,
              completedAt: productPublicationJobs.completedAt,
            },
          )
          .from(productPublicationJobs)
          .where(
            and(
              eq(productPublicationJobs.workspaceId, workspaceId),
              inArray(productPublicationJobs.productId, productIds),
              eq(productPublicationJobs.status, "published"),
            ),
          )
          .orderBy(
            productPublicationJobs.productId,
            productPublicationJobs.channel,
            productPublicationJobs.accountId,
            desc(productPublicationJobs.createdAt),
          ),
      ])
    : [[], []];
  const postIdsByProduct = new Map<string, string[]>();
  for (const row of linkedPostRows) {
    const list = postIdsByProduct.get(row.productId) ?? [];
    list.push(row.postId);
    postIdsByProduct.set(row.productId, list);
  }
  const publicationHistoryByProduct = new Map<string, typeof publicationRows>();
  for (const publication of publicationRows) {
    const history =
      publicationHistoryByProduct.get(publication.productId) ?? [];
    history.push(publication);
    publicationHistoryByProduct.set(publication.productId, history);
  }
  for (const history of publicationHistoryByProduct.values()) {
    history.sort(
      (a, b) =>
        (b.completedAt ?? b.createdAt).getTime() -
        (a.completedAt ?? a.createdAt).getTime(),
    );
  }
  const lastProduct = pageProducts.at(-1);
  res.json({
    products: await Promise.all(
      pageProducts.map(async (product) => ({
        ...(await catalogProductResponse(
          product,
          workspaceId,
          postIdsByProduct.get(product.id) ?? [],
          requestOrigin,
        )),
        publicationHistory: publicationHistoryByProduct.get(product.id) ?? [],
      })),
    ),
    hasMore,
    nextCursor:
      hasMore && lastProduct ? encodeProductCatalogCursor(lastProduct) : null,
  });
});

router.get(
  "/social/products/post-candidates",
  requireWorkspace,
  async (req, res) => {
    if (!requireOwnerId(req, res)) return;
    const workspaceId = requestWorkspaceId(req);
    const offset = Number(req.query.offset ?? 0);
    const limit = Number(req.query.limit ?? 50);
    const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if ((req.query.q !== undefined && typeof req.query.q !== "string") || query.length > 200) {
      res.status(400).json({ error: "عبارة البحث غير صالحة." });
      return;
    }
    const pattern = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 50) {
      res.status(400).json({ error: "معلمات الصفحة غير صالحة." });
      return;
    }
    const candidates = await db
      .select({
        id: posts.id,
        title: posts.title,
        body: posts.body,
        mediaUrls: posts.mediaUrls,
        updatedAt: posts.updatedAt,
      })
      .from(posts)
      .leftJoin(
        productPosts,
        and(
          eq(productPosts.workspaceId, posts.workspaceId),
          eq(productPosts.postId, posts.id),
        ),
      )
      .where(
        and(
          eq(posts.workspaceId, workspaceId),
          or(
            eq(posts.status, "published"),
            sql`${posts.publishResults}->'facebook'->>'status' = 'published'`,
            sql`${posts.publishResults}->'instagram'->>'status' = 'published'`,
          ),
          isNull(productPosts.productId),
          sql`not exists (
            select 1
            from ${productPublicationJobs}
            where ${productPublicationJobs.workspaceId} = ${posts.workspaceId}
              and ${productPublicationJobs.postId} = ${posts.id}
          )`,
          ...(query ? [or(ilike(posts.title, pattern), ilike(posts.body, pattern))] : []),
          sql`(length(btrim(coalesce(${posts.title}, ''))) > 0 or length(btrim(coalesce(${posts.body}, ''))) > 0)`,
        ),
      )
      .orderBy(desc(posts.updatedAt), desc(posts.id))
      .limit(limit + 1)
      .offset(offset);
    const requestOrigin = mediaRequestOrigin(req);
    res.json({
      nextOffset: candidates.length > limit ? offset + limit : null,
      candidates: await Promise.all(
        candidates.slice(0, limit)
          .map(async (post) => {
            const postMediaUrls = mediaUrls(post.mediaUrls);
            return {
              ...post,
              mediaUrls: postMediaUrls,
              mediaPreviews: await productMediaPreviews(
                workspaceId,
                postMediaUrls,
                requestOrigin,
              ),
              updatedAt: post.updatedAt.toISOString(),
            };
          }),
      ),
    });
  },
);

/**
 * One product, with the publication history the catalog list only loads for a
 * page of items.
 *
 * A detail screen reached by deep link has no list to read, and the list's
 * single-item shape deliberately omits `publicationHistory` — so without this
 * the screen would either fetch the whole catalog or show a product with no
 * history of what actually went live.
 *
 * Readable by any member: the list is, and a product a member can see in the
 * catalog is a product they must be able to open. Writes stay behind
 * `requireProductWriter` (owner or admin) on `PUT`.
 *
 * The path is a regular expression rather than `/:id`, and that is load-bearing.
 * Express matches in registration order, and this router is mounted before
 * `product-extractions` and `product-publishing`: a plain `/:id` here swallowed
 * `change-proposals`, `extraction-metrics`, `whatsapp-extractions` and
 * `publish-jobs` — four GETs that are not ids at all, answered 404. Listing the
 * literal siblings is what lets this route keep its place beside the list it
 * belongs to instead of being moved to a file whose mount order it cannot state.
 * (`path-to-regexp@8` rejects `:id(<regex>)`, and `req.params` keys a bare
 * regex by index, hence `req.params[0]`.)
 */
const productIdPath =
  /^\/social\/products\/(?!(?:post-candidates|change-proposals|extraction-metrics|whatsapp-extractions|publish-jobs)$)([^/]+)$/;

router.get(productIdPath, requireWorkspace, async (req, res) => {
  if (!requireOwnerId(req, res)) return;
  const workspaceId = requestWorkspaceId(req);
  const productId = metaString(req.params[0]);
  if (!productId) {
    res.status(400).json({ error: "معرّف المنتج غير صالح." });
    return;
  }

  const [product] = await db
    .select()
    .from(products)
    .where(and(eq(products.id, productId), eq(products.workspaceId, workspaceId)))
    .limit(1);
  if (!product) {
    res.status(404).json({ error: "المنتج غير موجود." });
    return;
  }

  const [linkedPostRows, publicationRows] = await Promise.all([
    db
      .select({ postId: productPosts.postId })
      .from(productPosts)
      .where(
        and(
          eq(productPosts.workspaceId, workspaceId),
          eq(productPosts.productId, productId)
        )
      ),
    db
      .selectDistinctOn(
        [
          productPublicationJobs.channel,
          productPublicationJobs.accountId
        ],
        {
          productId: productPublicationJobs.productId,
          channel: productPublicationJobs.channel,
          accountId: productPublicationJobs.accountId,
          permalink: productPublicationJobs.permalink,
          createdAt: productPublicationJobs.createdAt,
          completedAt: productPublicationJobs.completedAt
        }
      )
      .from(productPublicationJobs)
      .where(
        and(
          eq(productPublicationJobs.workspaceId, workspaceId),
          eq(productPublicationJobs.productId, productId),
          eq(productPublicationJobs.status, "published")
        )
      )
      .orderBy(
        productPublicationJobs.channel,
        productPublicationJobs.accountId,
        desc(productPublicationJobs.createdAt)
      )
  ]);

  // Same newest-first ordering the list applies, so a screen that seeds from a
  // cached list entry and replaces it with this never reorders under the user.
  const publicationHistory = [...publicationRows].sort(
    (a, b) =>
      (b.completedAt ?? b.createdAt).getTime() -
      (a.completedAt ?? a.createdAt).getTime()
  );

  res.json(
    // Validate the wire representation: Drizzle returns Date objects, while
    // the API schema describes their serialized ISO strings.
    GetCatalogProductResponse.parse(JSON.parse(JSON.stringify({
      product: {
        ...(await catalogProductResponse(
          product,
          workspaceId,
          linkedPostRows.map((row) => row.postId),
          mediaRequestOrigin(req)
        )),
        publicationHistory
      }
    })))
  );
});


export default router;
