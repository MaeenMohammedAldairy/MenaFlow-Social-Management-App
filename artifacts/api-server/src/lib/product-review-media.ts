import { stat } from "node:fs/promises";
import path from "node:path";
import { productMediaInfo } from "./product-utils.ts";
import { hasMediaObject, resolveWhatsAppMediaStorageRoot } from "./whatsapp-media-storage.ts";

/** Validate merchant uploads without holding the suggestion's database lock. */
export async function existingWorkspaceProductMediaIds(
  ids: readonly string[],
  workspaceId: string,
): Promise<Set<string>> {
  const uploads = [...new Set(ids)].flatMap((id) => {
    const info = productMediaInfo(id, workspaceId);
    // An ID's type also controls preview/transcoding. Do not accept a forged
    // image label for a real video object (or vice versa) at the same path.
    const isVideoExtension = info?.extension === "mp4" || info?.extension === "mov";
    return info && (info.mediaType === "video") === isVideoExtension
      ? [{ id, path: info.storagePath }]
      : [];
  });
  const exists = await Promise.all(uploads.map(async (upload) => {
    if (process.env.SUPABASE_URL || process.env.SUPABASE_SERVICE_ROLE_KEY) {
      return hasMediaObject(upload.path);
    }
    const root = resolveWhatsAppMediaStorageRoot();
    const resolved = path.resolve(root, upload.path);
    if (!resolved.startsWith(`${root}${path.sep}`)) return false;
    try { return (await stat(resolved)).isFile(); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }));
  return new Set(uploads.filter((_, index) => exists[index]).map(({ id }) => id));
}

export function selectedReviewMedia(
  requested: readonly string[],
  allowedSources: readonly string[],
  existingUploads: ReadonlySet<string>,
): string[] | null {
  const sourceSet = new Set(allowedSources);
  if (requested.some((id) => !sourceSet.has(id) && !existingUploads.has(id))) return null;
  return [...new Set(requested)];
}
