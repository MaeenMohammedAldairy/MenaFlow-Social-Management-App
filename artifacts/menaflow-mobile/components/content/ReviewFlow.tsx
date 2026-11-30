import { useEffect, useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { Image } from "expo-image";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { SocialPlatformIcon } from "@/components/SocialPlatformIcon";
import { useColors } from "@/hooks/useColors";
import type { Post } from "@/context/StudioContext";
import {
  displayPostTitle,
  mediaPreviewUrl,
  platformLabel,
  postMediaType,
} from "@/lib/content-utils";
import {
  blockingIssues,
  preflightIssues,
  type MetaChannel,
} from "@/lib/preflight";
import { styles } from "./content-styles";

type ReviewFlowProps = {
  queue: Post[];
  index: number;
  /** Decisions already made in this sitting; drives the "N of M" header. */
  handled?: number;
  /** Decisions this sitting started with. */
  total?: number;
  mediaPreviewUrls: Record<string, string>;
  pendingPostId: string | null;
  onClose: () => void;
  onApproveAndPublish: (post: Post) => void;
  onApproveAndSchedule: (post: Post) => void;
  onSkip: () => void;
  onSaveEdit: (post: Post, text: string, channel: MetaChannel) => void;
  onEdit: (post: Post) => void;
  /** Re-checks Facebook for an uncertain publish before any retry. */
  onVerify?: (postId: string) => void;
  verifying?: boolean;
  verificationNote?: string | null;
};

function metaChannelsOf(post: Post): MetaChannel[] {
  const configured = post.channels.filter(
    (channel): channel is MetaChannel =>
      channel === "facebook" || channel === "instagram",
  );
  return configured.length > 0 ? configured : ["facebook", "instagram"];
}

function channelText(post: Post, channel: MetaChannel): string {
  if (
    channel === "instagram" &&
    typeof post.metadata?.instagramBody === "string" &&
    post.metadata.instagramBody.trim()
  ) {
    return post.metadata.instagramBody;
  }
  return post.body || post.title || "";
}

/**
 * "راجع التالي" — a full-screen decision flow, not a modal sheet.
 * Reviewing is repeated work (WhatsApp batches arrive 4–10 posts at a time),
 * so the queue gets the whole screen: platform preview, editable text per
 * channel, pre-flight fixes, and a fixed decision bar. Approving advances to
 * the next post; skipping keeps it in the queue.
 */
export function ReviewFlow({
  queue,
  index,
  handled = 0,
  total,
  mediaPreviewUrls,
  pendingPostId,
  onClose,
  onApproveAndPublish,
  onApproveAndSchedule,
  onSkip,
  onSaveEdit,
  onEdit,
  onVerify,
  verifying,
  verificationNote,
}: ReviewFlowProps) {
  const colors = useColors();
  const post = queue[index] ?? null;
  const [tab, setTab] = useState<MetaChannel>("facebook");
  const [edit, setEdit] = useState<{ id: string; text: string } | null>(null);

  useEffect(() => {
    if (post) setTab(metaChannelsOf(post)[0] ?? "facebook");
    setEdit(null);
  }, [post?.id]);

  if (!post) return null;

  const channels = metaChannelsOf(post);
  const issues = preflightIssues(post, channels);
  const blocked = blockingIssues(issues);
  const pending = pendingPostId === post.id;
  const text = edit?.id === post.id ? edit.text : channelText(post, tab);
  const edited = edit?.id === post.id;
  const firstMediaUrl = post.mediaUrls?.[0] ?? null;
  const firstMediaType = firstMediaUrl
    ? postMediaType(post, firstMediaUrl)
    : null;
  const firstPreviewUrl = firstMediaUrl
    ? mediaPreviewUrl(
        firstMediaUrl,
        post.mediaPreviewUrls?.[0],
        mediaPreviewUrls,
      )
    : null;
  const totalCount = total ?? queue.length + handled;
  const progress =
    totalCount > 0 ? Math.min(1, (handled + 1) / totalCount) : 0;
  // An "unknown" result means Facebook may or may not have the post. Retrying
  // blind risks a duplicate, so the honest next step is to look first.
  const unknownResults = channels.filter((channel) => {
    const result = post.publishResults?.[channel];
    return (
      result !== null &&
      typeof result === "object" &&
      (result as Record<string, unknown>).status === "unknown"
    );
  });

  return (
    <Modal
      visible
      animationType="slide"
      onRequestClose={pending ? undefined : onClose}
    >
      <View style={[styles.reviewFlow, { backgroundColor: colors.background }]}>
        <View
          style={[
            styles.reviewFlowHeader,
            {
              backgroundColor: colors.card,
              borderBottomColor: colors.border,
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="إغلاق المراجعة"
            disabled={pending}
            onPress={onClose}
            style={[
              styles.iconActionButton,
              { borderColor: colors.controlBorder },
            ]}
          >
            <Icon name="x" size={17} color={colors.foreground} />
          </Pressable>
          <View style={{ flex: 1 }}>
            <Text
              style={[styles.reviewFlowTitle, { color: colors.foreground }]}
            >
              راجع التالي
            </Text>
            <Text
              style={[
                styles.reviewFlowSubtitle,
                { color: colors.mutedForeground },
              ]}
            >
              {`${Math.min(handled + 1, totalCount)} من ${totalCount} · ${post.sourceGroupName ?? displayPostTitle(post)}`}
            </Text>
          </View>
          <View
            accessibilityRole="progressbar"
            accessibilityValue={{ min: 0, max: totalCount, now: handled + 1 }}
            style={[
              styles.reviewFlowProgress,
              { backgroundColor: colors.secondary },
            ]}
          >
            <View
              style={[
                styles.reviewFlowProgressFill,
                {
                  width: `${Math.round(progress * 100)}%`,
                  backgroundColor: colors.primary,
                },
              ]}
            />
          </View>
        </View>

        <ScrollView
          style={styles.reviewFlowBody}
          contentContainerStyle={{ gap: 10, paddingBottom: 16 }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View
            style={[
              styles.platformFrame,
              {
                backgroundColor: colors.card,
                borderColor: colors.border,
              },
            ]}
          >
            <View style={styles.platformFrameHeader}>
              <View
                style={[
                  styles.platformFrameAvatar,
                  { borderColor: colors.border },
                ]}
              >
                <SocialPlatformIcon platform={tab} size={30} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text
                  style={[
                    styles.platformFrameName,
                    { color: colors.foreground },
                  ]}
                >
                  {tab === "instagram" ? "حساب إنستغرام" : "صفحة فيسبوك"}
                </Text>
                <Text
                  style={[
                    styles.platformFrameMeta,
                    { color: colors.mutedForeground },
                  ]}
                >
                  {platformLabel(tab)} · معاينة
                </Text>
              </View>
              <View
                style={[
                  styles.platformFrameBadge,
                  { borderColor: colors.controlBorder },
                ]}
              >
                <Text
                  style={[
                    styles.platformFrameBadgeText,
                    { color: colors.mutedForeground },
                  ]}
                >
                  معاينة
                </Text>
              </View>
            </View>
            {firstPreviewUrl && firstMediaType === "image" ? (
              <Image
                source={{ uri: firstPreviewUrl }}
                style={styles.platformFrameMedia}
                contentFit="cover"
                cachePolicy="disk"
                accessibilityLabel="وسيط المنشور كما سيظهر على المنصة"
              />
            ) : firstMediaUrl ? (
              <View
                style={[
                  styles.platformFrameMedia,
                  {
                    backgroundColor: colors.accent,
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 6,
                  },
                ]}
              >
                <Icon name="play" size={28} color={colors.primary} />
                <Text
                  style={[
                    styles.mediaVideoLabel,
                    { color: colors.primary },
                  ]}
                >
                  فيديو
                </Text>
              </View>
            ) : (
              <View
                style={[
                  styles.platformFrameMedia,
                  {
                    backgroundColor: colors.warningSoft,
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 6,
                  },
                ]}
              >
                <Icon name="image-off" size={24} color={colors.warning} />
                <Text
                  style={[
                    styles.mediaVideoLabel,
                    { color: colors.warning },
                  ]}
                >
                  لا توجد وسائط — إنستغرام لن ينشر
                </Text>
              </View>
            )}
            <View
              style={[
                styles.platformFrameActions,
                { borderTopColor: colors.border },
              ]}
            >
              <Icon name="heart" size={16} color={colors.mutedForeground} />
              <Icon
                name="message-circle"
                size={16}
                color={colors.mutedForeground}
              />
              <Icon name="send" size={16} color={colors.mutedForeground} />
              <View style={{ flex: 1 }} />
              <Text
                style={[
                  styles.platformFrameActionLabel,
                  { color: colors.mutedForeground },
                ]}
              >
                {platformLabel(tab)}
              </Text>
            </View>
          </View>

          <View style={styles.previewPlatformTabs}>
            {channels.map((channel) => {
              const selected = tab === channel;
              return (
                <Pressable
                  key={channel}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => setTab(channel)}
                  style={[
                    styles.previewPlatformTab,
                    {
                      borderColor: selected
                        ? colors.primary
                        : colors.controlBorder,
                      backgroundColor: selected
                        ? colors.accent
                        : colors.card,
                    },
                  ]}
                >
                  <SocialPlatformIcon platform={channel} size={18} />
                  <Text
                    style={[
                      styles.reviewAction,
                      {
                        color: selected
                          ? colors.primary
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

          <View style={{ gap: 6 }}>
            <Text
              style={[
                styles.reviewFlowSubtitle,
                { color: colors.mutedForeground, fontWeight: "800" },
              ]}
            >
              {`النص على ${platformLabel(tab)} — عدّل هنا مباشرة`}
            </Text>
            <TextInput
              value={text}
              onChangeText={(value) => setEdit({ id: post.id, text: value })}
              multiline
              textAlign="right"
              accessibilityLabel={`نص المنشور على ${platformLabel(tab)}`}
              style={[
                styles.editInput,
                {
                  color: colors.foreground,
                  borderColor: colors.controlBorder,
                  backgroundColor: colors.card,
                },
              ]}
            />
            {tab === "instagram" ? (
              <Text
                style={[
                  styles.reviewFlowSubtitle,
                  { color: colors.mutedForeground },
                ]}
              >
                {`${text.length} / 2200 حرف`}
              </Text>
            ) : null}
          </View>

          {unknownResults.length > 0 ? (
            <View
              style={[
                styles.preflightLine,
                { backgroundColor: colors.warningSoft, alignItems: "center" },
              ]}
            >
              <Icon name="help-circle" size={15} color={colors.warning} />
              <Text style={[styles.preflightText, { color: colors.warning }]}>
                {`لم يتأكد نشر المنشور على ${unknownResults.map(platformLabel).join(" و")} — تحقّق أولاً لتجنب نسخة مكررة`}
              </Text>
              {onVerify ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="تحقق من حالة النشر على المنصة"
                  accessibilityState={{ busy: Boolean(verifying), disabled: Boolean(verifying) }}
                  disabled={Boolean(verifying)}
                  onPress={() => onVerify(post.id)}
                  style={styles.preflightReview}
                >
                  <Text style={[styles.preflightReviewText, { color: colors.warning }]}>
                    {verifying ? "جارٍ التحقق…" : "تحقّق"}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
          {verificationNote ? (
            <Text
              accessibilityLiveRegion="polite"
              style={[styles.reviewFlowSubtitle, { color: colors.mutedForeground }]}
            >
              {verificationNote}
            </Text>
          ) : null}
          {issues.length > 0 ? (
            <View style={{ gap: 8 }}>
              {issues.map((issue) => (
                <View
                  key={`${issue.id}-${issue.channel}`}
                  style={[
                    styles.preflightLine,
                    {
                      backgroundColor:
                        issue.severity === "block"
                          ? colors.destructiveSoft
                          : colors.warningSoft,
                    },
                  ]}
                >
                  <Icon
                    name="alert-circle"
                    size={15}
                    color={
                      issue.severity === "block"
                        ? colors.destructive
                        : colors.warning
                    }
                  />
                  <Text
                    style={[
                      styles.preflightText,
                      {
                        color:
                          issue.severity === "block"
                            ? colors.destructive
                            : colors.warning,
                      },
                    ]}
                  >
                    {issue.title}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </ScrollView>

        <View
          style={[
            styles.reviewFlowFooter,
            {
              backgroundColor: colors.card,
              borderTopColor: colors.border,
            },
          ]}
        >
          <View style={styles.reviewFlowFooterRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="اعتمد المنشور وانشره الآن"
              disabled={blocked.length > 0 || pending}
              accessibilityState={{
                disabled: blocked.length > 0 || pending,
                busy: pending,
              }}
              onPress={() => onApproveAndPublish(post)}
              style={[
                styles.primaryPostAction,
                {
                  flex: 1,
                  backgroundColor:
                    blocked.length > 0 || pending
                      ? colors.disabled
                      : colors.primary,
                },
              ]}
            >
              <Icon
                name={pending ? "clock" : "check-check"}
                size={16}
                color={
                  blocked.length > 0 || pending
                    ? colors.disabledForeground
                    : colors.primaryForeground
                }
              />
              <Text
                style={[
                  styles.reviewAction,
                  {
                    color:
                      blocked.length > 0 || pending
                        ? colors.disabledForeground
                        : colors.primaryForeground,
                  },
                ]}
              >
                {pending
                  ? "جارٍ النشر…"
                  : blocked.length > 0
                    ? `${blocked.length} مانع — أصلحه`
                    : "اعتمد ونشر الآن"}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={pending}
              onPress={() => onApproveAndSchedule(post)}
              style={[
                styles.postActionButton,
                {
                  borderColor: colors.controlBorder,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                },
              ]}
            >
              <Icon
                name="calendar-clock"
                size={15}
                color={colors.foreground}
              />
              <Text
                style={[
                  styles.reviewAction,
                  { color: colors.foreground },
                ]}
              >
                اعتمد وجدولة
              </Text>
            </Pressable>
          </View>
          <View style={styles.reviewFlowFooterRow}>
            <Pressable
              accessibilityRole="button"
              disabled={pending}
              onPress={onSkip}
              style={[
                styles.postActionButton,
                {
                  borderColor: colors.controlBorder,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                },
              ]}
            >
              <Icon
                name="chevron-right"
                size={15}
                color={colors.foreground}
              />
              <Text
                style={[
                  styles.reviewAction,
                  { color: colors.foreground },
                ]}
              >
                تخطي
              </Text>
            </Pressable>
            {edited ? (
              <Pressable
                accessibilityRole="button"
                disabled={pending}
                onPress={() => {
                  onSaveEdit(post, text, tab);
                  setEdit(null);
                }}
                style={[
                  styles.postActionButton,
                  {
                    borderColor: colors.controlBorder,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                  },
                ]}
              >
                <Icon name="check" size={15} color={colors.foreground} />
                <Text
                  style={[
                    styles.reviewAction,
                    { color: colors.foreground },
                  ]}
                >
                  احفظ التعديل
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              disabled={pending}
              onPress={() => onEdit(post)}
              style={[
                styles.postActionButton,
                {
                  borderColor: colors.controlBorder,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 6,
                },
              ]}
            >
              <Icon name="edit-3" size={15} color={colors.foreground} />
              <Text
                style={[
                  styles.reviewAction,
                  { color: colors.foreground },
                ]}
              >
                تعديل كامل
              </Text>
            </Pressable>
            <View style={{ flex: 1 }} />
            <Text
              accessibilityLiveRegion="polite"
              style={[
                styles.reviewFlowFooterNote,
                { color: colors.mutedForeground },
              ]}
            >
              {pending
                ? `يتم الإرسال إلى ${channels.map(platformLabel).join(" و")}…`
                : blocked.length > 0
                  ? "لا يمكن النشر قبل إصلاح المانع"
                  : channels.map(platformLabel).join(" و")}
            </Text>
          </View>
        </View>
      </View>
    </Modal>
  );
}
