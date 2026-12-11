/** Avoids displaying a known-expired capability URL when a draft is restored. */
export function mediaPreviewNeedsRefresh(
  previewUrl: string | null | undefined,
  now = Date.now(),
  safetyWindowMs = 5 * 60 * 1000,
): boolean {
  if (!previewUrl) return true;
  try {
    const url = new URL(previewUrl);
    const expires = url.searchParams.get("expires");
    if (!expires) return false;
    const expiresAt = Number(expires) * 1000;
    return !Number.isFinite(expiresAt) || expiresAt <= now + safetyWindowMs;
  } catch {
    // App-relative URLs do not carry expiring signatures; a bare stored media
    // id is not a display URL and must be re-signed before use.
    return !previewUrl.startsWith("/") && !/^(?:data|blob):/i.test(previewUrl);
  }
}
