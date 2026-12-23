/**
 * public-media-url.ts
 *
 * How a stored media file — a WhatsApp attachment or a product image — is
 * exposed to the merchant's app over HTTPS without making the bucket public.
 *
 * Two halves. The base URL is resolved from configuration (`MENA_PUBLIC_MEDIA_BASE_URL`,
 * then the app domain, then — as a last resort — the request's own public
 * HTTPS origin, so one missing variable cannot silently blank every image;
 * loopback origins stay a development-only exception) and every caller that
 * builds a URL has to agree on it or images render on one screen and not the
 * next. The URL is then signed: an HMAC over the media id, the
 * expiry and the variant, verified by the two public-media routes before any
 * byte is read.
 *
 * This is not Meta-specific, and it used to sit inside `meta-publishing.ts`,
 * the Graph publishing module — so the WhatsApp message routes, the product
 * routes and the post serializer all imported the whole publisher (and ran its
 * import-time media-root resolution) to sign a URL. It lives here now, next to
 * the base-URL resolution it builds on.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import {
  metaTokenEncryptionKey,
  metaTokenVerificationKeys,
} from "./meta-token-crypto.ts";

export type PublicMediaUrlReason =
  | "PUBLIC_MEDIA_BASE_URL_REQUIRED"
  | "PUBLIC_MEDIA_BASE_URL_INVALID"
  | "PUBLIC_MEDIA_URL_MUST_USE_HTTPS";

export class PublicMediaUrlError extends Error {
  readonly reason: PublicMediaUrlReason;

  constructor(reason: PublicMediaUrlReason) {
    super(reason);
    this.reason = reason;
  }
}

function resolveLoopbackRequestOrigin(requestOrigin?: string): string | null {
  if (!requestOrigin) return null;
  try {
    const url = new URL(requestOrigin);
    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username ||
      url.password ||
      !["localhost", "127.0.0.1", "::1"].includes(hostname)
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Last-resort base: the public HTTPS origin a request arrived on. The HMAC
 * signature — not the host — is the access gate, so minting a URL on the
 * request's own origin cannot widen access; it only keeps media display
 * working when `MENA_PUBLIC_MEDIA_BASE_URL` was never configured, which
 * would otherwise null out every signed URL. Plain-HTTP public origins and
 * credentialed origins are never accepted here, and loopback previews stay
 * on the development-only `resolveLoopbackRequestOrigin` path above.
 */
function resolvePublicRequestOrigin(requestOrigin?: string): string | null {
  if (!requestOrigin) return null;
  try {
    const url = new URL(requestOrigin);
    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (
      url.protocol !== "https:" ||
      !hostname ||
      url.username ||
      url.password ||
      hostname === "localhost" ||
      hostname === "::1" ||
      /^127(?:\.\d{1,3}){3}$/.test(hostname)
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

export function resolvePublicMediaBaseUrl(input: {
  configuredBase?: string;
  expoPublicDomain?: string;
  requestOrigin?: string;
  allowDeploymentFallbacks?: boolean;
}): string | null {
  const loopbackRequestOrigin = resolveLoopbackRequestOrigin(input.requestOrigin);
  if (loopbackRequestOrigin) return loopbackRequestOrigin;

  const configuredBase = input.configuredBase?.trim();
  const allowDeploymentFallbacks = input.allowDeploymentFallbacks !== false;
  let candidate = configuredBase;
  if (!candidate) {
    const expoPublicDomain = allowDeploymentFallbacks
      ? input.expoPublicDomain?.trim()
      : undefined;
    if (!expoPublicDomain) {
      // Nothing configured: fall back to the request's own public origin.
      return resolvePublicRequestOrigin(input.requestOrigin);
    }
    try {
      const normalized = /^[a-z][a-z\d+.-]*:\/\//i.test(expoPublicDomain)
        ? expoPublicDomain
        : `https://${expoPublicDomain}`;
      const url = new URL(normalized);
      const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
      if (
        hostname === "localhost" ||
        hostname === "::1" ||
        /^127(?:\.\d{1,3}){3}$/.test(hostname)
      ) return null;
      candidate = expoPublicDomain;
    } catch {
      throw new PublicMediaUrlError("PUBLIC_MEDIA_BASE_URL_INVALID");
    }
  }
  if (!candidate) return null;

  try {
    const normalized = /^[a-z][a-z\d+.-]*:\/\//i.test(candidate)
      ? candidate
      : `https://${candidate}`;
    const url = new URL(normalized);
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      !url.hostname ||
      url.username ||
      url.password
    ) {
      throw new Error("invalid public media URL");
    }
    return url.origin;
  } catch {
    throw new PublicMediaUrlError("PUBLIC_MEDIA_BASE_URL_INVALID");
  }
}

const SIGNED_MEDIA_URL_TTL_SECONDS = 3600;
const SIGNED_MEDIA_URL_BUCKET_SECONDS = 1800;
/**
 * Thumbnails live a day, quantized into 6-hour buckets. The signed URL is
 * part of the client's cache key, so the hourly rotation of the original
 * variant forced every device to re-download the same previews from storage
 * (egress) many times a day. A thumbnail is a low-resolution derivative of
 * an already-authorized media row; a day of bearer validity buys a ~12x
 * longer stable URL, which is what makes the on-device disk cache and the
 * route Cache-Control below actually hit. Originals keep the short TTL.
 */
const THUMBNAIL_SIGNED_MEDIA_URL_TTL_SECONDS = 86_400;
const THUMBNAIL_SIGNED_MEDIA_URL_BUCKET_SECONDS = 21_600;

/** HTTP cache lifetime the media routes may promise for a signed variant. */
export function signedMediaCacheMaxAgeSeconds(
  variant: SignedMediaVariant,
): number {
  return variant === "thumbnail"
    ? THUMBNAIL_SIGNED_MEDIA_URL_BUCKET_SECONDS
    : 300;
}

export type SignedMediaScope = "whatsapp" | "product";
export type SignedMediaVariant = "original" | "thumbnail" | "instagram-jpeg";

function deriveSignedMediaKey(rootKey: Buffer, scope: SignedMediaScope): Buffer {
  return createHmac("sha256", rootKey)
    .update(`menaflow:public-media:${scope}`)
    .digest();
}

function buildSignedMediaUrl(input: {
  scope: SignedMediaScope;
  mediaId: string;
  pathname: string;
  allowLocalHttp: boolean;
  variant: SignedMediaVariant;
  requestOrigin?: string;
}): string {
  const development = process.env.NODE_ENV === "development";
  const publicBase = resolvePublicMediaBaseUrl({
    configuredBase: process.env.MENA_PUBLIC_MEDIA_BASE_URL,
    allowDeploymentFallbacks: development,
    // Offer the request origin in every environment: loopback previews use
    // it in development, and a public HTTPS origin is the last-resort base
    // when nothing is configured. Development callers that forbid local
    // URLs (allowLocalHttp=false) keep the previous behavior.
    ...(input.requestOrigin && (input.allowLocalHttp || !development)
      ? { requestOrigin: input.requestOrigin }
      : {}),
    ...(development
      ? { expoPublicDomain: process.env.EXPO_PUBLIC_DOMAIN }
      : {}),
  });
  const localBase = process.env.EXPO_PUBLIC_DOMAIN?.trim();
  const base =
    publicBase ||
    (input.allowLocalHttp && development && localBase
      ? `${/^https?:\/\//i.test(localBase) ? "" : "http://"}${localBase}`
      : "");
  if (!base) throw new PublicMediaUrlError("PUBLIC_MEDIA_BASE_URL_REQUIRED");
  // Quantize expiry into buckets so repeated refetches emit identical signed
  // URLs for disk and HTTP caches: 30-minute buckets (60–90 minute TTL) for
  // originals, 6-hour buckets (24–30 hour TTL) for thumbnails.
  const ttlSeconds =
    input.variant === "thumbnail"
      ? THUMBNAIL_SIGNED_MEDIA_URL_TTL_SECONDS
      : SIGNED_MEDIA_URL_TTL_SECONDS;
  const bucketSeconds =
    input.variant === "thumbnail"
      ? THUMBNAIL_SIGNED_MEDIA_URL_BUCKET_SECONDS
      : SIGNED_MEDIA_URL_BUCKET_SECONDS;
  const nowSeconds = Math.floor(Date.now() / 1000);
  const expires =
    Math.ceil((nowSeconds + ttlSeconds) / bucketSeconds) * bucketSeconds;
  const signingKey = deriveSignedMediaKey(metaTokenEncryptionKey(), input.scope);
  const signature = createHmac("sha256", signingKey)
    .update(`${input.scope}:${input.mediaId}:${expires}:${input.variant}`)
    .digest("hex");
  const url = new URL(input.pathname, base);
  url.searchParams.set("expires", String(expires));
  url.searchParams.set("signature", signature);
  if (input.variant !== "original") url.searchParams.set("variant", input.variant);
  if (url.protocol !== "https:") {
    const isLocalHost = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
    if (
      !input.allowLocalHttp ||
      process.env.NODE_ENV !== "development" ||
      !isLocalHost
    ) {
      throw new PublicMediaUrlError("PUBLIC_MEDIA_URL_MUST_USE_HTTPS");
    }
  }
  return url.toString();
}

export function signedWhatsAppMediaUrl(
  mediaId: string,
  allowLocalHttp = false,
  variant: SignedMediaVariant = "original",
  requestOrigin?: string,
): string {
  return buildSignedMediaUrl({
    scope: "whatsapp",
    mediaId,
    pathname: `/api/social/whatsapp/public-media/${encodeURIComponent(mediaId)}`,
    allowLocalHttp,
    variant,
    requestOrigin,
  });
}

/** True when a media row has a generated thumbnail ready to serve. */
export function hasReadyWhatsAppThumbnail(thumbnailPath: string | null | undefined): boolean {
  return Boolean(thumbnailPath && !["failed", "unavailable"].includes(thumbnailPath));
}

/**
 * Signed public-media URL wrapper shared by `GET /messages` and
 * `GET /link-reviews`. Returns `accessError` when public signing is unavailable
 * instead of throwing `PublicMediaUrlError`.
 */
export function resolveSignedWhatsAppMediaUrl(
  mediaId: string,
  requestOrigin?: string,
  variant: "original" | "thumbnail" = "original",
): { url: string | null; accessError: string | null } {
  try {
    return {
      url: signedWhatsAppMediaUrl(mediaId, true, variant, requestOrigin),
      accessError: null,
    };
  } catch (error) {
    if (!(error instanceof PublicMediaUrlError)) throw error;
    return { url: null, accessError: error.reason };
  }
}

export function signedProductMediaUrl(
  mediaId: string,
  variant: SignedMediaVariant,
  requestOrigin?: string,
  allowLocalHttp = true,
): string | null {
  try {
    return buildSignedMediaUrl({
      scope: "product",
      mediaId,
      pathname: `/api/social/products/public-media/${encodeURIComponent(mediaId)}`,
      allowLocalHttp,
      variant,
      requestOrigin,
    });
  } catch (error) {
    if (error instanceof PublicMediaUrlError) return null;
    throw error;
  }
}

export function verifySignedMediaRequest(
  mediaId: string,
  expiresValue: string,
  signature: string,
  variant: SignedMediaVariant = "original",
  scope: SignedMediaScope = "whatsapp",
): boolean {
  const expires = Number(expiresValue);
  if (!Number.isSafeInteger(expires) || expires <= Math.floor(Date.now() / 1000)) return false;
  if (!/^[0-9a-f]{64}$/i.test(signature)) return false;
  const supplied = Buffer.from(signature, "hex");
  const payload = `${scope}:${mediaId}:${expires}:${variant}`;
  const verificationKeys = metaTokenVerificationKeys();
  return verificationKeys.some((key) => {
    const expected = createHmac("sha256", deriveSignedMediaKey(key, scope))
      .update(payload)
      .digest();
    return (
      supplied.length === expected.length &&
      timingSafeEqual(expected, supplied)
    );
  });
}
