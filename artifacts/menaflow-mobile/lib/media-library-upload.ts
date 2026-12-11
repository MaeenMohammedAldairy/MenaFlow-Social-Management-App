import * as ImagePicker from "expo-image-picker";
import {
  mediaCapacityError,
  mediaSelectionOverflowMessage,
  pickedMediaMimeType,
  pickedMediaValidationError,
  MEDIA_ATTACHMENT_LIMIT,
  type PickedMediaMetadata,
} from "./media-upload-policy";
import { uploadProductMedia } from "./product-catalog-api";
import type { MediaPreviewItem } from "./product-editor";

export type UploadedLibraryMedia = {
  id: string;
  mediaType: string;
  preview: MediaPreviewItem;
};

export type PickAndUploadMediaResult = {
  canceled: boolean;
  uploaded: number;
  errors: string[];
};

/** Shared picker/upload loop used by product, compose, and post editing. */
export async function pickAndUploadMedia(input: {
  currentCount: number;
  maxItems?: number;
  onUploaded: (media: UploadedLibraryMedia) => void;
}): Promise<PickAndUploadMediaResult> {
  const maxItems = input.maxItems ?? MEDIA_ATTACHMENT_LIMIT;
  const capacityError = mediaCapacityError(input.currentCount, maxItems);
  if (capacityError)
    return { canceled: false, uploaded: 0, errors: [capacityError] };

  const selection = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images", "videos"],
    allowsMultipleSelection: true,
    quality: 0.9,
  });
  if (selection.canceled) return { canceled: true, uploaded: 0, errors: [] };

  const availableSlots = Math.max(0, maxItems - input.currentCount);
  const errors = [
    mediaSelectionOverflowMessage(
      selection.assets.length,
      availableSlots,
      maxItems,
    ),
  ].filter((message): message is string => Boolean(message));
  let uploadedCount = 0;

  for (const asset of selection.assets.slice(0, availableSlots)) {
    const metadata: PickedMediaMetadata = {
      fileSize: asset.fileSize,
      mimeType: asset.mimeType,
      type: asset.type,
    };
    const validationError = pickedMediaValidationError(metadata);
    if (validationError) {
      errors.push(validationError);
      continue;
    }
    const mimeType = pickedMediaMimeType(metadata);
    if (!mimeType) {
      errors.push("تعذّر تحديد نوع أحد الملفات المختارة.");
      continue;
    }

    const uploaded = await uploadProductMedia({ uri: asset.uri, mimeType });
    const preview = uploaded.mediaPreview;
    if (!preview) throw new Error("تم رفع الوسيط لكن تعذّر إنشاء معاينته.");
    input.onUploaded({
      id: uploaded.id,
      mediaType: uploaded.mediaType,
      preview,
    });
    uploadedCount += 1;
  }

  return { canceled: false, uploaded: uploadedCount, errors };
}
