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
        ),
      )
      .orderBy(desc(posts.updatedAt))
      .limit(50);
    const requestOrigin = mediaRequestOrigin(req);
    res.json({
      candidates: await Promise.all(
        candidates
          .filter((post) => post.title.trim() || post.body.trim())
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

export default router;
