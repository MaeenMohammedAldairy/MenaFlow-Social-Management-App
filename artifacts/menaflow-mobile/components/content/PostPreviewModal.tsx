/**
 * Platform preview for one post: how the text renders on Facebook vs
 * Instagram, its media, and the same approve/publish/edit actions the
 * details screen offers.
 *
 * Moved here from `ContentPostList` when the card lost its "المزيد" menu:
 * preview, edit, and the full record now live on `/post/[id]` instead of
 * being duplicated on every card. `postReadinessMessage` and
 * `videoThumbnailUrl` are exported because the card still needs them for
 * its readiness chips and video thumbnails.
 */
import { useState } from "react";
import {
  AccessibilityInfo,
  Modal,
  Pressable,
  ScrollView,
  View,
} from "react-native";
import { Image } from "expo-image";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { SocialPlatformIcon } from "@/components/SocialPlatformIcon";
import { ActionButton, StatusPill } from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import { formatArabicDateTime, formatArabicNumber } from "@/lib/formatting";
import type { Post } from "@/context/StudioContext";
import {
  displayPostTitle,
  mediaPreviewUrl,
  mediaUrlForApp,
  platformLabel,
  postMediaType,
  postReadiness,
  statusInfo,
  whatsappMediaIdFromUrl,
} from "@/lib/content-utils";
import { styles } from "./content-styles";

type MetaChannel = Extract<Post["channels"][number], "facebook" | "instagram">;

function previewChannels(post: Post): MetaChannel[] {
  const configuredChannels = post.channels.filter(
    (channel): channel is MetaChannel =>
      channel === "facebook" || channel === "instagram",
  );
  return configuredChannels.length > 0
    ? configuredChannels
    : ["facebook", "instagram"];
}

function previewText(post: Post, channel: MetaChannel): string {
  if (
    channel === "instagram" &&
    typeof post.metadata?.instagramBody === "string" &&
    post.metadata.instagramBody.trim()
  ) {
    return post.metadata.instagramBody;
  }
  return post.body || post.title || "لا يوجد نص للمنشور";
}

function formatPreviewText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/^\s*\*+\s*$/gm, "")
    .replace(/\*/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function previewTextLines(text: string) {
  return formatPreviewText(text)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const bullet = line.match(/^[•\-]\s*(.+)$/);
      return {
        text: bullet?.[1] ?? line,
        isBullet: Boolean(bullet),
        isHeading: !bullet && /[:：]\s*$/.test(line),
      };
    });
}

export function postReadinessMessage(post: Post): string | null {
  const { hasText, hasMedia } = postReadiness(post);
  if (!hasText && !hasMedia) {
    return "أضف نصاً وأرفق وسيطاً واحداً على الأقل قبل الاعتماد أو النشر.";
  }
  if (!hasText) {
    return "أضف نصاً للمنشور قبل اعتماده أو نشره.";
  }
  if (!hasMedia) {
    return "أرفق وسيطاً واحداً على الأقل قبل اعتماد المنشور أو نشره.";
  }
  return null;
}

// A real thumbnail when one was already generated for a video. Falls back to
// null (icon placeholder) rather than the raw video file, which <Image>
// cannot render and would flip into a permanent error state.
export function videoThumbnailUrl(
  post: Post,
  mediaUrl: string,
  index: number,
  mediaPreviewUrls: Record<string, string>,
): string | null {
  const mediaId = whatsappMediaIdFromUrl(mediaUrl);
  const thumbnail =
    (mediaId ? mediaPreviewUrls[`${mediaId}:thumbnail`] : undefined) ??
    post.mediaPreviewUrls?.[index] ??
    null;
  return thumbnail ? mediaUrlForApp(thumbnail) : null;
}

type PostPreviewModalProps = {
  post: Post;
  autoPublish: boolean;
  mediaPreviewUrls: Record<string, string>;
  failedMediaUrls: Set<string>;
  markMediaFailed: (mediaUrl: string) => void;
  approving: boolean;
  onApprove: (post: Post) => Promise<boolean>;
  onPublish: (post: Post) => void;
  onEdit: (post: Post) => void;
  onClose: () => void;
};

export function PostPreviewModal({
  post,
  autoPublish,
  mediaPreviewUrls,
  failedMediaUrls,
  markMediaFailed,
  approving,
  onApprove,
  onPublish,
  onEdit,
  onClose,
}: PostPreviewModalProps) {
  const colors = useColors();
  const [previewChannel, setPreviewChannel] = useState<MetaChannel>(
    () => previewChannels(post)[0] ?? "facebook",
  );
  const activePreviewChannels = previewChannels(post);
  return (
  <Modal
    visible
    transparent
    animationType="fade"
    onRequestClose={onClose}
  >
    <View
      style={[styles.modalBackdrop, { backgroundColor: colors.overlay }]}
    >
      <View
        accessibilityViewIsModal
        style={[
          styles.previewModal,
          {
            backgroundColor: colors.background,
            borderColor: colors.border,
            shadowColor: colors.shadow,
            shadowOpacity: 0.18,
            shadowRadius: 24,
            shadowOffset: { width: 0, height: 10 },
            elevation: 8,
          },
        ]}
      >
        <>
            <View style={styles.previewHeader}>
              <View style={styles.previewHeading}>
                <Text
                  style={[styles.postTitle, { color: colors.foreground }]}
                >
                  معاينة المنشور
                </Text>
                <Text
                  numberOfLines={2}
                  style={[
                    styles.previewTitle,
                    { color: colors.mutedForeground },
                  ]}
                >
                  {displayPostTitle(post)}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="إغلاق معاينة المنشور"
                onPress={() => onClose()}
                style={({ pressed }) => [
                  styles.previewCloseButton,
                  {
                    backgroundColor: colors.card,
                    borderColor: colors.border,
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
              >
                <Icon name="x" size={19} color={colors.mutedForeground} />
              </Pressable>
            </View>
            <View style={styles.previewStatusRow}>
              <StatusPill
                label={statusInfo(post.status, { autoPublish }).label}
                tone={statusInfo(post.status, { autoPublish }).tone}
              />
              <View style={styles.dateChip}>
                <Icon name="clock" size={13} color={colors.mutedForeground} />
                <Text
                  style={[styles.postDate, { color: colors.mutedForeground }]}
                >
                  {formatArabicDateTime(
                    post.sourceMessageDate ?? post.createdAt,
                  ) ?? "غير محدد"}
                </Text>
              </View>
            </View>
            <View style={styles.previewPlatformTabs}>
              {activePreviewChannels.map((channel) => {
                const selected = previewChannel === channel;
                return (
                  <Pressable
                    key={channel}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => setPreviewChannel(channel)}
                    style={({ pressed }) => [
                      styles.previewPlatformTab,
                      {
                        borderColor: selected
                          ? colors.primary
                          : colors.border,
                        backgroundColor: selected
                          ? colors.primary
                          : colors.card,
                        opacity: pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    <SocialPlatformIcon platform={channel} size={18} />
                    <Text
                      style={[
                        styles.reviewAction,
                        {
                          color: selected
                            ? colors.primaryForeground
                            : colors.mutedForeground,
                        },
                      ]}
                    >
                      {platformLabel(channel)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <ScrollView
              style={styles.previewScroll}
              contentContainerStyle={styles.previewScrollContent}
            >
              <View
                style={[
                  styles.previewBodyCard,
                  {
                    backgroundColor: colors.card,
                    borderColor: colors.border,
                    borderStartColor: colors.primary,
                    borderStartWidth: 4,
                  },
                ]}
              >
                {previewTextLines(
                  previewText(post, previewChannel),
                ).map(({ text, isBullet, isHeading }, index) => (
                  <View
                    key={`${index}-${text}`}
                    style={[
                      isBullet
                        ? styles.previewBulletRow
                        : styles.previewLine,
                      isHeading && styles.previewSectionHeading,
                    ]}
                  >
                    {isBullet ? (
                      <Text
                        style={[
                          styles.previewBullet,
                          { color: colors.primary },
                        ]}
                      >
                        •
                      </Text>
                    ) : null}
                    <Text
                      selectable
                      style={[
                        styles.previewBody,
                        { color: colors.foreground },
                        isHeading && styles.previewHeadingText,
                      ]}
                    >
                      {text}
                    </Text>
                  </View>
                ))}
              </View>
              {post.mediaUrls?.length ? (
                <View style={styles.previewMediaSection}>
                  <View style={styles.dateChip}>
                    <Icon name="image" size={15} color={colors.primary} />
                    <Text
                      style={[styles.mediaLabel, { color: colors.primary }]}
                    >
                      الوسائط
                    </Text>
                    <View
                      style={[
                        styles.groupCountPill,
                        { backgroundColor: colors.accent },
                      ]}
                    >
                      <Text
                        style={[
                          styles.groupCountText,
                          { color: colors.accentForeground },
                        ]}
                      >
                        {formatArabicNumber(post.mediaUrls.length)}
                      </Text>
                    </View>
                  </View>
                  <View style={styles.previewMediaList}>
                    {post.mediaUrls.map((mediaUrl, index) => {
                      const mediaType = postMediaType(
                        post,
                        mediaUrl,
                      );
                      const videoThumb =
                        mediaType === "video"
                          ? videoThumbnailUrl(
                              post,
                              mediaUrl,
                              index,
                              mediaPreviewUrls,
                            )
                          : null;
                      return mediaType === "image" ? (
                        <Image
                          key={`${mediaUrl}-${index}`}
                          source={{
                            uri: mediaPreviewUrl(
                              mediaUrl,
                              post.mediaPreviewUrls?.[index],
                              mediaPreviewUrls,
                            ),
                          }}
                          style={styles.mediaImage}
                          contentFit="cover"
                          cachePolicy="disk"
                          accessibilityLabel={`وسيط ${index + 1} للمنشور`}
                        />
                      ) : mediaType === "video" &&
                        videoThumb != null &&
                        !failedMediaUrls.has(videoThumb) ? (
                        <View key={`${mediaUrl}-${index}`}>
                          <Image
                            source={{ uri: videoThumb }}
                            style={styles.mediaImage}
                            contentFit="cover"
                            cachePolicy="disk"
                            accessibilityLabel={`مصغّر فيديو ${index + 1} للمنشور`}
                            onError={() => markMediaFailed(videoThumb)}
                          />
                          <View
                            style={[
                              styles.mediaVideoBadge,
                              { backgroundColor: colors.primary },
                            ]}
                          >
                            <Icon
                              name="play"
                              size={12}
                              color={colors.primaryForeground}
                            />
                            <Text
                              style={[
                                styles.mediaVideoLabel,
                                { color: colors.primaryForeground },
                              ]}
                            >
                              فيديو
                            </Text>
                          </View>
                        </View>
                      ) : (
                        <View
                          key={`${mediaUrl}-${index}`}
                          style={[
                            styles.previewMediaPlaceholder,
                            { backgroundColor: colors.accent },
                          ]}
                        >
                          <Icon
                            name={
                              mediaType === "video" ? "play" : "file-text"
                            }
                            size={18}
                            color={colors.accentForeground}
                          />
                          <Text
                            style={[
                              styles.mediaVideoLabel,
                              { color: colors.accentForeground },
                            ]}
                          >
                            {mediaType === "video" ? "فيديو" : "مستند"}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                </View>
              ) : null}
            </ScrollView>
            <View
              style={[
                styles.previewActionBar,
                { borderTopColor: colors.border },
              ]}
            >
              {post.status === "review" ? (
                <ActionButton
                  compact
                  label={
                    approving
                      ? "جارٍ الاعتماد…"
                      : "اعتماد"
                  }
                  icon="check"
                  disabled={
                    Boolean(postReadinessMessage(post)) ||
                    approving
                  }
                  onPress={() => {
                    void onApprove(post).then(() => {
                      AccessibilityInfo.announceForAccessibility(
                        "تم اعتماد المنشور للنشر التلقائي",
                      );
                      onClose();
                    });
                  }}
                />
              ) : null}
              {["review", "approved", "scheduled", "failed"].includes(
                post.status,
              ) ? (
                <ActionButton
                  compact
                  secondary
                  label={
                    post.status === "failed"
                      ? "إعادة المحاولة"
                      : "نشر الآن"
                  }
                  icon={
                    post.status === "failed"
                      ? "refresh-cw"
                      : "send"
                  }
                  disabled={Boolean(postReadinessMessage(post))}
                  onPress={() => {
                    onClose();
                    onPublish(post);
                  }}
                />
              ) : null}
              <ActionButton
                compact
                secondary
                label="تعديل"
                icon="edit-3"
                onPress={() => {
                  onClose();
                  onEdit(post);
                }}
              />
              <ActionButton
                compact
                secondary
                label="إغلاق"
                icon="x"
                onPress={() => onClose()}
              />
            </View>
</>
      </View>
    </View>
  </Modal>
  );
}

