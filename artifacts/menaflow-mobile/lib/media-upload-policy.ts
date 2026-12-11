export const MEDIA_ATTACHMENT_LIMIT = 20;
export const MEDIA_FILE_MAX_BYTES = 20 * 1024 * 1024;

export type PickedMediaMetadata = {
  fileSize?: number | null;
  mimeType?: string | null;
  type?: string | null;
};

export function mediaCapacityError(
  currentCount: number,
  maxItems = MEDIA_ATTACHMENT_LIMIT,
): string | null {
  return currentCount >= maxItems
    ? `يمكن إرفاق ${maxItems} وسيطًا كحد أقصى.`
    : null;
}

export function mediaSelectionOverflowMessage(
  selectedCount: number,
  availableSlots: number,
  maxItems = MEDIA_ATTACHMENT_LIMIT,
): string | null {
  return selectedCount > availableSlots
    ? `يمكن إضافة ${availableSlots} وسيطًا إضافيًا فقط؛ الحد الأقصى ${maxItems}.`
    : null;
}

export function pickedMediaValidationError(
  asset: PickedMediaMetadata,
): string | null {
  if (
    typeof asset.fileSize === "number" &&
    asset.fileSize > MEDIA_FILE_MAX_BYTES
  ) {
    return "حجم كل ملف يجب ألا يتجاوز 20 ميغابايت.";
  }
  const mimeType = asset.mimeType?.trim();
  const supportedType =
    mimeType?.startsWith("image/") ||
    mimeType?.startsWith("video/") ||
    asset.type === "image" ||
    asset.type === "video";
  return supportedType ? null : "تعذّر تحديد نوع أحد الملفات المختارة.";
}

export function pickedMediaMimeType(asset: PickedMediaMetadata): string | null {
  const mimeType = asset.mimeType?.trim();
  if (mimeType) return mimeType;
  if (asset.type === "video") return "video/mp4";
  if (asset.type === "image") return "image/jpeg";
  return null;
}
