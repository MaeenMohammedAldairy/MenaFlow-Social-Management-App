/**
 * Bounded `whatsapp-media` lifecycle rules (Finding 12).
 * Pure helpers for retention windows and shared-hash safety.
 */

export const DEFAULT_GROUP_MEDIA_RETENTION_DAYS = 180;
export const MIN_GROUP_MEDIA_RETENTION_DAYS = 30;
export const MEDIA_RETENTION_ERROR = "WHATSAPP_MEDIA_RETENTION_EXPIRED";

export function resolveGroupMediaRetentionDays(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.WHATSAPP_GROUP_MEDIA_RETENTION_DAYS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_GROUP_MEDIA_RETENTION_DAYS;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < MIN_GROUP_MEDIA_RETENTION_DAYS) {
    return DEFAULT_GROUP_MEDIA_RETENTION_DAYS;
  }
  return Math.min(3650, parsed);
}

/**
 * Filters out storage paths still referenced by surviving rows (content-
 * addressed objects are shared by every forwarded copy of the same photo).
 */
export function unreferencedStoragePaths(
  candidates: readonly (string | null | undefined)[],
  survivingPaths: ReadonlySet<string>,
): string[] {
  const unique = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate || candidate === "failed") continue;
    if (!survivingPaths.has(candidate)) unique.add(candidate);
  }
  return [...unique];
}
