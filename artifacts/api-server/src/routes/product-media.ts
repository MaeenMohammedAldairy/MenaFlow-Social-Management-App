import { createReadStream } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";

import express, { Router } from "express";

import { logger } from "../lib/logger";
import { metaString } from "../lib/meta-inbox-utils";

import {
  signedMediaCacheMaxAgeSeconds,
  signedProductMediaUrl,
  verifySignedMediaRequest,
} from "../lib/public-media-url";
import {
  createMediaJpeg,
  createSignedMediaUrl,
  instagramJpegObjectPath,
  readMediaObject,
  resolveWhatsAppMediaStorageRoot,
  storeMediaObject,
  thumbnailObjectPath,
} from "../lib/whatsapp-media-storage";
import { requireOwnerId } from "../lib/owner-access";
import {
  PRODUCT_MEDIA_TYPES,
  storeProductMedia,
} from "../lib/product-media-storage";

import {
  parseProductMediaId,
  productMediaInfo,
  productMediaStoragePath,
} from "../lib/product-utils.ts";

import { requireWorkspace, requestWorkspaceId } from "../lib/workspace-context";

const router = Router();
const inFlightInstagramJpeg = new Map<string, Promise<Buffer>>();

function deduplicateInstagramJpeg(
  key: string,
  produce: () => Promise<Buffer>,
): Promise<Buffer> {
  const existing = inFlightInstagramJpeg.get(key);
  if (existing) return existing;
  const task = produce().finally(() => {
    if (inFlightInstagramJpeg.get(key) === task) {
      inFlightInstagramJpeg.delete(key);
    }
  });
  inFlightInstagramJpeg.set(key, task);
  return task;
}
import {
  mediaRequestOrigin,
  productMediaPreviews,
} from "./product-route-helpers";

router.get("/social/products/public-media/:mediaId", async (req, res) => {
  const mediaId = metaString(req.params.mediaId);
  const parsed = mediaId ? parseProductMediaId(mediaId) : null;
  const expires =
    typeof req.query.expires === "string" ? req.query.expires : "";
  const signature =
    typeof req.query.signature === "string" ? req.query.signature : "";
  const variant =
    req.query.variant === "thumbnail" || req.query.variant === "instagram-jpeg"
      ? req.query.variant
      : "original";
  if (
    !mediaId ||
    !parsed ||
    !verifySignedMediaRequest(mediaId, expires, signature, variant, "product") ||
    (variant !== "original" && parsed.mediaType !== "image")
  ) {
    res.status(403).json({ error: "رابط الوسائط غير صالح أو منتهي الصلاحية." });
    return;
  }

  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");

  const relativePath = productMediaStoragePath(mediaId);
  if (!relativePath) {
    res.status(404).json({ error: "ملف الوسائط غير متاح." });
    return;
  }
  const storagePath =
    variant === "thumbnail" ? thumbnailObjectPath(relativePath) : relativePath;
  const mimeType =
    variant !== "original"
      ? variant === "thumbnail"
        ? "image/webp"
        : "image/jpeg"
      : (Object.entries(PRODUCT_MEDIA_TYPES).find(
          ([, value]) => value.extension === parsed.extension,
        )?.[0] ?? "application/octet-stream");

  const objectStorageConfigured = Boolean(
    process.env.SUPABASE_URL ||
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      (process.env.R2_ACCESS_KEY_ID?.trim() &&
        process.env.R2_SECRET_ACCESS_KEY?.trim() &&
        (process.env.R2_ACCOUNT_ID?.trim() || process.env.R2_ENDPOINT?.trim())),
  );
  if (objectStorageConfigured) {
    try {
      if (variant === "instagram-jpeg") {
        const cachedPath = instagramJpegObjectPath(storagePath);
        try {
          const signedUrl = await createSignedMediaUrl(cachedPath);
          res.setHeader("Cache-Control", "private, max-age=300");
          res.setHeader("Location", signedUrl);
          res.status(302).end();
          return;
        } catch (cacheError) {
          if (
            !(
              cacheError instanceof Error &&
              (cacheError.message === "SUPABASE_STORAGE_READ_HTTP_404" ||
                cacheError.message === "SUPABASE_STORAGE_READ_HTTP_400")
            )
          ) {
            throw cacheError;
          }
        }
        const jpeg = await deduplicateInstagramJpeg(
          `supabase:${storagePath}`,
          async () => {
            const derived = await createMediaJpeg(
              await readMediaObject(storagePath),
            );
            void storeMediaObject(cachedPath, derived, "image/jpeg").catch(
              (storeError) => {
                logger.warn(
                  { err: storeError, mediaId },
                  "Failed to cache derived instagram-jpeg product image",
                );
              },
            );
            return derived;
          },
        );
        res.setHeader("Content-Type", mimeType);
        res.setHeader("Cache-Control", "private, max-age=300");
        res.send(jpeg);
        return;
      }
      // Thumbnails get a day-long signed URL and a matching cache window:
      // clients re-requesting the same preview every few minutes was a
      // steady egress leak against the storage org quota.
      const signedUrl = await createSignedMediaUrl(
        storagePath,
        variant === "thumbnail" ? 86_400 : 3600,
      );
      res.setHeader(
        "Cache-Control",
        `private, max-age=${signedMediaCacheMaxAgeSeconds(variant)}`,
      );
      res.setHeader("Location", signedUrl);
      res.status(302).end();
      return;
    } catch (error) {
      if (
        error instanceof Error &&
        (error.message === "SUPABASE_STORAGE_READ_HTTP_404" ||
          error.message === "SUPABASE_STORAGE_READ_HTTP_400")
      ) {
        if (!res.headersSent) {
          res.status(404).json({ error: "ملف الوسائط غير متاح." });
          return;
        }
      }
      if (!res.headersSent) {
        throw error;
      }
      logger.error({ error, mediaId }, "Error redirecting public product media");
      res.destroy(error instanceof Error ? error : undefined);
      return;
    }
  }

  const root = resolveWhatsAppMediaStorageRoot();
  const resolvedPath = path.resolve(root, storagePath);
  if (!resolvedPath.startsWith(`${root}${path.sep}`)) {
    throw new Error("INVALID_PRODUCT_MEDIA_PATH");
  }
  try {
    if (variant === "instagram-jpeg") {
      const cachedPath = path.resolve(root, instagramJpegObjectPath(storagePath));
      if (!cachedPath.startsWith(`${root}${path.sep}`)) {
        throw new Error("INVALID_PRODUCT_MEDIA_PATH");
      }
      try {
        const cachedStat = await stat(cachedPath);
        res.setHeader("Content-Type", mimeType);
        res.setHeader("Content-Length", String(cachedStat.size));
        res.setHeader("Cache-Control", "private, max-age=300");
        await pipeline(createReadStream(cachedPath), res);
        return;
      } catch (cacheError) {
        if (
          !(
            cacheError &&
            typeof cacheError === "object" &&
            "code" in cacheError &&
            cacheError.code === "ENOENT"
          )
        ) {
          throw cacheError;
        }
      }
      const jpeg = await deduplicateInstagramJpeg(
        `local:${resolvedPath}`,
        async () => {
          const source = await readFile(resolvedPath);
          const derived = await createMediaJpeg(source);
          void writeFile(cachedPath, derived).catch((writeError) => {
            logger.warn(
              { err: writeError, mediaId },
              "Failed to cache local instagram-jpeg product image",
            );
          });
          return derived;
        },
      );
      res.setHeader("Content-Type", mimeType);
      res.setHeader("Cache-Control", "private, max-age=300");
      res.send(jpeg);
      return;
    }
    const fileStat = await stat(resolvedPath);
    res.setHeader("Content-Type", mimeType);
    res.setHeader("Content-Length", String(fileStat.size));
    res.setHeader(
      "Cache-Control",
      `private, max-age=${signedMediaCacheMaxAgeSeconds(variant)}`,
    );
    await pipeline(createReadStream(resolvedPath), res);
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      if (!res.headersSent) {
        res.status(404).json({ error: "ملف الوسائط غير متاح." });
      }
      return;
    }
    if (res.headersSent || res.destroyed) {
      if (!res.destroyed) {
        res.destroy(error instanceof Error ? error : undefined);
      }
      return;
    }
    throw error;
  }
});

router.get(
  "/social/products/media/:mediaId/url",
  requireWorkspace,
  async (req, res) => {
    const ownerId = requireOwnerId(req, res);
    if (!ownerId) return;
    const workspaceId = requestWorkspaceId(req);
    const mediaId = metaString(req.params.mediaId);
    if (!mediaId) {
      res.status(404).json({ error: "الوسيط غير موجود في مساحة العمل." });
      return;
    }
    const media = productMediaInfo(mediaId, workspaceId);
    if (!media) {
      res.status(404).json({ error: "الوسيط غير موجود في مساحة العمل." });
      return;
    }

    const requestedVariant = req.query.variant === "thumbnail" ? "thumbnail" : "original";
    const variant = media.mediaType === "image" ? requestedVariant : "original";
    const url = signedProductMediaUrl(mediaId, variant, mediaRequestOrigin(req));
    if (!url) {
      res.status(503).json({ error: "تعذّر إنشاء رابط معاينة الوسيط." });
      return;
    }
    res.json({ url });
  },
);

router.post(
  "/social/products/media",
  requireWorkspace,
  // `application/octet-stream` is accepted so a generated client can send the
  // body without having to name the exact type: a code generator has to pin one
  // content type, and pinning a wildcard like `image/*` is rejected by `typeis`
  // as a literal. The caller then says what the file is with `?mediaType=`.
  express.raw({
    type: ["image/*", "video/*", "application/octet-stream"],
    limit: "20mb",
  }),
  async (req, res) => {
    const ownerId = requireOwnerId(req, res);
    if (!ownerId) return;
    const workspaceId = requestWorkspaceId(req);
    const declaredType = typeof req.query.mediaType === "string"
      ? req.query.mediaType.split(";", 1)[0].trim().toLowerCase()
      : "";
    const mimeType =
      declaredType ||
      req.get("content-type")?.split(";", 1)[0].toLowerCase() ||
      "";
    if (!Buffer.isBuffer(req.body) || !mimeType) {
      res.status(400).json({ error: "نوع ملف الوسائط غير مدعوم." });
      return;
    }

    let storedMedia: Awaited<ReturnType<typeof storeProductMedia>>;
    try {
      storedMedia = await storeProductMedia(workspaceId, req.body, mimeType);
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "PRODUCT_MEDIA_IMAGE_INVALID"
      ) {
        res.status(400).json({ error: "تعذّر قراءة ملف الصورة." });
        return;
      }
      if (
        error instanceof Error &&
        error.message === "PRODUCT_MEDIA_VIDEO_INVALID"
      ) {
        res.status(400).json({ error: "ملف الفيديو غير صالح." });
        return;
      }
      if (
        error instanceof Error &&
        error.message === "PRODUCT_MEDIA_TYPE_OR_SIZE_INVALID"
      ) {
        res.status(400).json({ error: "نوع ملف الوسائط غير مدعوم." });
        return;
      }
      throw error;
    }

    res.status(201).json({
      media: {
        id: storedMedia.id,
        mediaType: storedMedia.mediaType,
        mediaPreview:
          (
            await productMediaPreviews(
              workspaceId,
              [storedMedia.id],
              mediaRequestOrigin(req),
            )
          )[0] ?? null,
      },
    });
  },
);

export default router;
