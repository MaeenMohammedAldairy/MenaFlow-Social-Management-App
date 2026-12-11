import type { Dispatch, SetStateAction } from "react";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  View,
} from "react-native";
import { showAppNotice } from "@/components/AppFeedback";
import { Image } from "expo-image";
import {
  CairoText as Text,
  CairoTextInput,
} from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { SocialPlatformIcon } from "@/components/SocialPlatformIcon";
import { confirmDiscardChanges } from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import type { Channel, Post } from "@/context/StudioContext";
import {
  mediaPreviewUrl,
  platformLabel,
  publishReasonLabel,
  postMediaType,
} from "@/lib/content-utils";
import { formatUserErrorMessage } from "@/lib/user-error-message";
import { styles } from "./content-styles";

type MetaChannel = Extract<Channel, "facebook" | "instagram">;
type PublishOutcome = "success" | "partial" | "uncertain" | "failed";
type PublishChannelResult = {
  channel: MetaChannel;
  status: string;
  url?: string | null;
  reason?: string;
};
type PublishingWorkflow = {
  publishDialogPostId: string | null;
  setPublishDialogPostId: Dispatch<SetStateAction<string | null>>;
  publishing: boolean;
  publishMessage: string | null;
  setPublishMessage: Dispatch<SetStateAction<string | null>>;
  publishOutcome: PublishOutcome | null;
  setPublishOutcome: Dispatch<SetStateAction<PublishOutcome | null>>;
  publishChannelResults: PublishChannelResult[];
  setPublishChannelResults: Dispatch<SetStateAction<PublishChannelResult[]>>;
  selectedPublishChannels: MetaChannel[];
  setSelectedPublishChannels: Dispatch<SetStateAction<MetaChannel[]>>;
  resumingPartial: boolean;
  retryChannels: MetaChannel[];
  setRetryChannels: Dispatch<SetStateAction<MetaChannel[]>>;
  retryConfirmationVisible: boolean;
  setRetryConfirmationVisible: Dispatch<SetStateAction<boolean>>;
  togglePublishChannel: (channel: MetaChannel) => void;
  publishAndShowResult: (
    postId: string,
    channels: MetaChannel[],
    retryUncertain?: boolean,
  ) => Promise<void>;
};
type ContentPostDialogsProps = {
  posts: Post[];
  mediaPreviewUrls: Record<string, string>;
  editingPostId: string | null;
  setEditingPostId: Dispatch<SetStateAction<string | null>>;
  editingBody: string;
  setEditingBody: Dispatch<SetStateAction<string>>;
  editingMediaUrls: string[];
  setEditingMediaUrls: Dispatch<SetStateAction<string[]>>;
  updatePost: (
    id: string,
    patch: Partial<Omit<Post, "id" | "createdAt">>,
  ) => Promise<void>;
  workflow: PublishingWorkflow;
  connectedChannels: MetaChannel[];
  connectionsLoaded: boolean;
};

export function ContentPostDialogs({
  posts,
  mediaPreviewUrls,
  editingPostId,
  setEditingPostId,
  editingBody,
  setEditingBody,
  editingMediaUrls,
  setEditingMediaUrls,
  updatePost,
  workflow,
  connectedChannels,
  connectionsLoaded,
}: ContentPostDialogsProps) {
  const {
    publishDialogPostId,
    setPublishDialogPostId,
    publishMessage,
    setPublishMessage,
    publishOutcome,
    setPublishOutcome,
    publishChannelResults,
    setPublishChannelResults,
    selectedPublishChannels,
    setSelectedPublishChannels,
    resumingPartial,
    retryChannels,
    setRetryChannels,
    retryConfirmationVisible,
    setRetryConfirmationVisible,
    togglePublishChannel: onTogglePublishChannel,
    publishAndShowResult,
    publishing,
  } = workflow;
  const onRetryFailedChannel = (failedChannel: MetaChannel) => {
    if (!publishDialogPostId) return;
    void publishAndShowResult(publishDialogPostId, [failedChannel]);
  };
  const colors = useColors();
  const publishDialogPost = posts.find(
    (post) => post.id === publishDialogPostId,
  );
  const alreadyPublishedChannels = new Set(
    publishDialogPost?.channels.filter((channel) => {
      const result = publishDialogPost.publishResults?.[channel];
      return (
        result !== null &&
        typeof result === "object" &&
        "status" in result &&
        result.status === "published"
      );
    }) ?? [],
  );
  const selectablePublishChannels = connectedChannels.filter(
    (channel) => !alreadyPublishedChannels.has(channel),
  );
  const [saving, setSaving] = useState(false);
  const editingBaseline = useRef<{
    postId: string;
    body: string;
    mediaUrls: string[];
  } | null>(null);
  // Snapshot when the dialog opens (keyed on editingPostId), NOT on every
  // keystroke — otherwise dirty-checking would always see zero changes.
  const latestEditDraftRef = useRef({ editingBody, editingMediaUrls });
  useEffect(() => {
    latestEditDraftRef.current = { editingBody, editingMediaUrls };
  });
  useEffect(() => {
    const latest = latestEditDraftRef.current;
    editingBaseline.current = editingPostId
      ? {
          postId: editingPostId,
          body: latest.editingBody,
          mediaUrls: latest.editingMediaUrls,
        }
      : null;
  }, [editingPostId]);
  const requestEditClose = () => {
    if (saving) return;
    const baseline = editingBaseline.current;
    const hasChanges =
      baseline?.postId === editingPostId &&
      (baseline.body !== editingBody ||
        JSON.stringify(baseline.mediaUrls) !==
          JSON.stringify(editingMediaUrls));
    if (!hasChanges) {
      setEditingPostId(null);
      return;
    }
    confirmDiscardChanges(
      () => setEditingPostId(null),
      "تعديلات المنشور لم تُحفظ. هل تريد تجاهلها؟",
    );
  };
  const hasPublishResult = Boolean(
    publishMessage || publishChannelResults.length > 0,
  );
  const outcomePresentation = publishOutcome
    ? {
        success: {
          icon: "check-circle" as const,
          title: "تم النشر بنجاح",
          color: colors.green,
        },
        partial: {
          icon: "alert-circle" as const,
          title: "تم النشر على بعض المنصات فقط",
          color: colors.primary,
        },
        uncertain: {
          icon: "alert-circle" as const,
          title: "نتيجة النشر غير مؤكدة",
          color: colors.primary,
        },
        failed: {
          icon: "x-circle" as const,
          title: "تعذر النشر",
          color: colors.destructive,
        },
      }[publishOutcome]
    : null;
  const publishStatusLabel = (status: string) =>
    status === "published"
      ? "تم النشر"
      : status === "unknown"
        ? "غير مؤكدة"
        : status === "publishing"
          ? "جارٍ النشر…"
          : "فشل";
  const publishStatusColor = (status: string) =>
    status === "published"
      ? colors.green
      : status === "unknown" || status === "publishing"
        ? colors.primary
        : colors.destructive;
  return (
    <>
      <Modal
        visible={editingPostId !== null}
        transparent
        animationType="fade"
        onRequestClose={() => {
          requestEditClose();
        }}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={[styles.modalBackdrop, { backgroundColor: colors.overlay }]}
        >
          <View
            accessibilityViewIsModal
            style={[
              styles.editModal,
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
            <View style={styles.modalHeaderRow}>
              <Text style={[styles.modalTitle, { color: colors.foreground }]}>
                تعديل نص المنشور
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="إغلاق التحرير"
                disabled={saving}
                onPress={requestEditClose}
                style={({ pressed }) => [
                  styles.modalCloseButton,
                  {
                    backgroundColor: colors.card,
                    borderColor: colors.border,
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
              >
                <Icon name="x" size={18} color={colors.mutedForeground} />
              </Pressable>
            </View>
            <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 14 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              <CairoTextInput
                value={editingBody}
                onChangeText={setEditingBody}
                multiline
                textAlign="right"
                style={[
                  styles.editInput,
                  {
                    color: colors.foreground,
                    borderColor: colors.controlBorder,
                    backgroundColor: colors.card,
                  },
                ]}
              />
            {editingMediaUrls.length > 0 ? (
              <>
                <Text
                  style={[styles.mediaLabel, { color: colors.mutedForeground }]}
                >
                  ترتيب الوسائط وحذفها
                </Text>
                <ScrollView
                  style={styles.editMediaScroll}
                  contentContainerStyle={styles.editMediaList}
                  nestedScrollEnabled
                >
                  {editingMediaUrls.map((mediaUrl, index) => {
                    const editingPost = posts.find(
                      (post) => post.id === editingPostId,
                    );
                    const mediaType = editingPost
                      ? postMediaType(editingPost, mediaUrl)
                      : "image";
                    return (
                      <View
                        key={`${mediaUrl}-${index}`}
                        style={[
                          styles.editMediaItem,
                          {
                            borderColor: colors.border,
                            backgroundColor: colors.card,
                          },
                        ]}
                      >
                        <View style={styles.editMediaThumbWrap}>
                          {mediaType === "image" ? (
                            <Image
                              source={{
                                uri: mediaPreviewUrl(
                                  mediaUrl,
                                  editingPost?.mediaPreviewUrls?.[index],
                                  mediaPreviewUrls,
                                ),
                              }}
                              style={styles.editMediaThumbnail}
                              contentFit="cover"
                              cachePolicy="disk"
                              priority="low"
                            />
                          ) : (
                            <View
                              style={[
                                styles.editMediaThumbnail,
                                styles.editMediaPlaceholder,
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
                          )}
                          <View
                            style={[
                              styles.editMediaIndexBadge,
                              { backgroundColor: colors.primary },
                            ]}
                          >
                            <Text
                              style={[
                                styles.editMediaIndexText,
                                { color: colors.primaryForeground },
                              ]}
                            >
                              {index + 1}
                            </Text>
                          </View>
                        </View>
                        <View style={styles.editMediaActions}>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="تحريك الوسيط للأعلى"
                            disabled={index === 0}
                            style={({ pressed }) => [
                              styles.editMediaIconButton,
                              {
                                backgroundColor: colors.background,
                                borderColor: colors.border,
                                opacity: index === 0 ? 0.45 : pressed ? 0.8 : 1,
                              },
                            ]}
                            hitSlop={4}
                            onPress={() =>
                              setEditingMediaUrls((current) => {
                                const reordered = [...current];
                                [reordered[index - 1], reordered[index]] = [
                                  reordered[index],
                                  reordered[index - 1],
                                ];
                                return reordered;
                              })
                            }
                          >
                            <Icon
                              name="chevron-up"
                              size={16}
                              color={
                                index === 0
                                  ? colors.mutedForeground
                                  : colors.primary
                              }
                            />
                          </Pressable>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="تحريك الوسيط للأسفل"
                            disabled={index === editingMediaUrls.length - 1}
                            style={({ pressed }) => [
                              styles.editMediaIconButton,
                              {
                                backgroundColor: colors.background,
                                borderColor: colors.border,
                                opacity:
                                  index === editingMediaUrls.length - 1
                                    ? 0.45
                                    : pressed
                                      ? 0.8
                                      : 1,
                              },
                            ]}
                            hitSlop={4}
                            onPress={() =>
                              setEditingMediaUrls((current) => {
                                const reordered = [...current];
                                [reordered[index], reordered[index + 1]] = [
                                  reordered[index + 1],
                                  reordered[index],
                                ];
                                return reordered;
                              })
                            }
                          >
                            <Icon
                              name="chevron-down"
                              size={16}
                              color={
                                index === editingMediaUrls.length - 1
                                  ? colors.mutedForeground
                                  : colors.primary
                              }
                            />
                          </Pressable>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="حذف الوسيط من المنشور"
                            style={({ pressed }) => [
                              styles.editMediaIconButton,
                              {
                                backgroundColor: colors.destructiveSoft,
                                borderColor: colors.border,
                                opacity: pressed ? 0.8 : 1,
                              },
                            ]}
                            hitSlop={4}
                            onPress={() =>
                              setEditingMediaUrls((current) =>
                                current.filter(
                                  (_, itemIndex) => itemIndex !== index,
                                ),
                              )
                            }
                          >
                            <Icon
                              name="trash-2"
                              size={15}
                              color={colors.destructive}
                            />
                          </Pressable>
                        </View>
                      </View>
                    );
                  })}
                </ScrollView>
              </>
            ) : null}
            </ScrollView>
            <View style={styles.modalActionsRow}>
              <Pressable
                accessibilityRole="button"
                disabled={saving}
                onPress={requestEditClose}
                style={({ pressed }) => [
                  styles.modalSecondaryButton,
                  {
                    backgroundColor: colors.card,
                    borderColor: colors.controlBorder,
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.reviewAction,
                    { color: colors.mutedForeground },
                  ]}
                >
                  إلغاء
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="حفظ التعديل"
                testID="post-edit-save"
                accessibilityState={{ disabled: saving, busy: saving }}
                disabled={saving}
                style={({ pressed }) => [
                  styles.modalPrimaryButton,
                  {
                    backgroundColor: saving ? colors.disabled : colors.primary,
                    opacity: pressed && !saving ? 0.88 : 1,
                  },
                ]}
                onPress={async () => {
                  const body = editingBody.trim();
                  const editingPost = posts.find(
                    (post) => post.id === editingPostId,
                  );
                  if (!editingPostId) return;
                  if (
                    !body &&
                    !editingPost?.title.trim() &&
                    editingMediaUrls.length === 0
                  ) {
                    showAppNotice({
                      title: "المنشور فارغ",
                      message: "أضف نصاً أو وسيطاً قبل حفظ التعديل.",
                      tone: "error",
                    });
                    return;
                  }
                  setSaving(true);
                  try {
                    await updatePost(editingPostId, {
                      body,
                      mediaUrls: editingMediaUrls,
                      status:
                        editingPost?.status === "approved" ||
                        editingPost?.status === "failed"
                          ? "review"
                          : (editingPost?.status ?? "review"),
                    });
                    setEditingPostId(null);
                  } catch (error) {
                    showAppNotice({
                      title: "تعذر حفظ التعديل",
                      message: formatUserErrorMessage(
                        error,
                        "تحقق من اتصال الخادم ثم أعد المحاولة.",
                      ),
                      tone: "error",
                    });
                  } finally {
                    setSaving(false);
                  }
                }}
              >
                {saving ? (
                  <ActivityIndicator
                    size="small"
                    color={colors.disabledForeground}
                  />
                ) : (
                  <Icon
                    name="check"
                    size={16}
                    color={colors.primaryForeground}
                  />
                )}
                <Text
                  style={[
                    styles.reviewAction,
                    {
                      color: saving
                        ? colors.disabledForeground
                        : colors.primaryForeground,
                    },
                  ]}
                >
                  {saving ? "جارٍ الحفظ…" : "حفظ التعديل"}
                </Text>
              </Pressable>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
      <Modal
        visible={publishDialogPostId !== null}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!publishing) {
            setPublishDialogPostId(null);
            setPublishMessage(null);
            setPublishOutcome(null);
            setPublishChannelResults([]);
            setSelectedPublishChannels([]);
            setRetryChannels([]);
            setRetryConfirmationVisible(false);
          }
        }}
      >
        <View
          style={[styles.modalBackdrop, { backgroundColor: colors.overlay }]}
        >
          <View
            accessibilityViewIsModal
            style={[
              styles.editModal,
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
            <View style={styles.modalHeaderRow}>
              <Text style={[styles.modalTitle, { color: colors.foreground }]}>
                {hasPublishResult ? "نتيجة النشر" : "النشر اليدوي"}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="إغلاق حوار النشر"
                disabled={publishing}
                onPress={() => {
                  setPublishDialogPostId(null);
                  setPublishMessage(null);
                  setPublishOutcome(null);
                  setPublishChannelResults([]);
                  setSelectedPublishChannels([]);
                  setRetryChannels([]);
                  setRetryConfirmationVisible(false);
                }}
                style={({ pressed }) => [
                  styles.modalCloseButton,
                  {
                    backgroundColor: colors.card,
                    borderColor: colors.border,
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
              >
                <Icon name="x" size={18} color={colors.mutedForeground} />
              </Pressable>
            </View>
            {hasPublishResult ? (
              <>
                {outcomePresentation ? (
                  <View
                    accessibilityRole="alert"
                    accessibilityLiveRegion="polite"
                    style={[
                      styles.publishOutcome,
                      {
                        borderColor: outcomePresentation.color,
                        backgroundColor:
                          publishOutcome === "success"
                            ? colors.greenSoft
                            : publishOutcome === "failed"
                              ? colors.destructiveSoft
                              : publishOutcome === "uncertain"
                                ? colors.warningSoft
                                : colors.accent,
                      },
                    ]}
                  >
                    <Icon
                      name={outcomePresentation.icon}
                      size={20}
                      color={outcomePresentation.color}
                    />
                    <Text
                      style={[
                        styles.reviewAction,
                        { color: outcomePresentation.color },
                      ]}
                    >
                      {outcomePresentation.title}
                    </Text>
                  </View>
                ) : null}
                {publishMessage ? (
                  <Text
                    accessibilityRole="alert"
                    selectable
                    style={[
                      styles.publishMessage,
                      { color: colors.foreground },
                    ]}
                  >
                    {publishMessage}
                  </Text>
                ) : (
                  <ScrollView style={styles.publishChannelResults} contentContainerStyle={{ gap: 8 }} nestedScrollEnabled>
                    {publishChannelResults.map((result) => (
                      <View
                        key={result.channel}
                        style={[
                          styles.publishChannelResult,
                          {
                            borderColor: colors.border,
                            backgroundColor: colors.card,
                          },
                        ]}
                      >
                        <SocialPlatformIcon
                          platform={result.channel}
                          size={22}
                        />
                        <View style={styles.publishChannelResultContent}>
                          <View style={styles.publishChannelResultHeader}>
                            <Text
                              style={[
                                styles.reviewAction,
                                { color: colors.foreground },
                              ]}
                            >
                              {platformLabel(result.channel)}
                            </Text>
                            <View
                              style={[
                                styles.metaChip,
                                {
                                  borderColor: publishStatusColor(
                                    result.status,
                                  ),
                                  backgroundColor:
                                    result.status === "published"
                                      ? colors.greenSoft
                                      : result.status === "unknown" ||
                                          result.status === "publishing"
                                        ? colors.warningSoft
                                        : colors.destructiveSoft,
                                },
                              ]}
                            >
                              <Icon
                                name={
                                  result.status === "published"
                                    ? "check"
                                    : result.status === "publishing"
                                      ? "clock"
                                      : "alert-circle"
                                }
                                size={12}
                                color={publishStatusColor(result.status)}
                              />
                              <Text
                                style={[
                                  styles.publishChannelStatus,
                                  { color: publishStatusColor(result.status) },
                                ]}
                              >
                                {publishStatusLabel(result.status)}
                              </Text>
                            </View>
                          </View>
                          {result.reason ? (
                            <Text
                              style={[
                                styles.publishMessage,
                                { color: colors.mutedForeground },
                              ]}
                            >
                              {publishReasonLabel(result.reason) ??
                                "تعذّر النشر على هذه المنصة. راجع إعدادات الحساب ثم أعد المحاولة."}
                            </Text>
                          ) : null}
                          {result.status === "failed" ? (
                            <View style={styles.publishLinkRow}>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={`إعادة محاولة النشر على ${platformLabel(result.channel)}`}
                                disabled={publishing}
                                accessibilityState={{
                                  busy: publishing,
                                  disabled: publishing,
                                }}
                                onPress={() =>
                                  onRetryFailedChannel(result.channel)
                                }
                                style={({ pressed }) => [
                                  styles.publishLinkButton,
                                  styles.metaChip,
                                  {
                                    backgroundColor: colors.background,
                                    borderColor: colors.primary,
                                    alignSelf: "flex-start",
                                    opacity: pressed ? 0.8 : 1,
                                  },
                                ]}
                              >
                                <Icon
                                  name="refresh-cw"
                                  size={15}
                                  color={colors.primary}
                                />
                                <Text
                                  style={[
                                    styles.reviewAction,
                                    { color: colors.primary },
                                  ]}
                                >
                                  إعادة المحاولة
                                </Text>
                              </Pressable>
                            </View>
                          ) : null}
                        </View>
                      </View>
                    ))}
                  </ScrollView>
                )}
              </>
            ) : (
              <>
                <Text
                  style={[
                    styles.publishMessage,
                    { color: colors.mutedForeground },
                  ]}
                >
                  {!connectionsLoaded
                    ? "جارٍ التحقق من المنصات المرتبطة…"
                    : resumingPartial
                      ? "هذا المنشور وصل إلى منصة بالفعل، فلا تُعاد إليها. المنصات المختارة أدناه هي ما يحتاج محاولة جديدة."
                      : "حدد منصة واحدة أو أكثر. لن يبدأ النشر حتى تضغط زر النشر."}
                </Text>
                <View style={styles.publishOptions}>
                  {selectablePublishChannels.map((channel) => {
                    const selected = selectedPublishChannels.includes(channel);
                    return (
                      <Pressable
                        key={channel}
                        accessibilityRole="button"
                        accessibilityLabel={platformLabel(channel)}
                        accessibilityState={{
                          selected,
                          disabled: publishing || !connectionsLoaded,
                        }}
                        disabled={publishing || !connectionsLoaded}
                        onPress={() => onTogglePublishChannel(channel)}
                        style={({ pressed }) => [
                          styles.publishOption,
                          {
                            backgroundColor: selected
                              ? colors.accent
                              : colors.card,
                            borderColor: selected
                              ? colors.primary
                              : colors.border,
                            borderWidth: selected ? 2 : 1,
                            opacity: pressed ? 0.88 : 1,
                          },
                        ]}
                      >
                        <SocialPlatformIcon platform={channel} size={22} />
                        <Text
                          style={[
                            styles.reviewAction,
                            {
                              // Selected option sits on `accent`; `primary` there
                              // is 4.26:1 in light, under AA for this label.
                              color: selected
                                ? colors.accentForeground
                                : colors.foreground,
                            },
                          ]}
                        >
                          {platformLabel(channel)}
                        </Text>
                        {selected ? (
                          <Icon
                            name="check-circle"
                            size={17}
                            color={colors.accentForeground}
                          />
                        ) : null}
                      </Pressable>
                    );
                  })}
                  {connectionsLoaded &&
                  selectablePublishChannels.length === 0 ? (
                    <Text
                      style={[
                        styles.publishMessage,
                        { color: colors.mutedForeground },
                      ]}
                    >
                      {alreadyPublishedChannels.size > 0
                        ? "سبق نشر المنشور على القنوات الناجحة. لا توجد قنوات أخرى متاحة لإعادة النشر."
                        : "لا توجد منصة ميتا مرتبطة. اربط فيسبوك أو إنستغرام أولاً."}
                    </Text>
                  ) : null}
                </View>
                {(() => {
                  const disabled =
                    publishing ||
                    !connectionsLoaded ||
                    selectedPublishChannels.length === 0;
                  const buttonFg =
                    selectedPublishChannels.length > 0 && !publishing
                      ? colors.primaryForeground
                      : colors.disabledForeground;
                  return (
                    <Pressable
                      accessibilityRole="button"
                      disabled={disabled}
                      accessibilityState={{
                        disabled,
                        busy: publishing,
                      }}
                      onPress={() =>
                        publishDialogPostId &&
                        selectedPublishChannels.length > 0 &&
                        void publishAndShowResult(
                          publishDialogPostId,
                          selectedPublishChannels,
                        )
                      }
                      style={({ pressed }) => [
                        styles.publishNowButton,
                        {
                          backgroundColor:
                            selectedPublishChannels.length > 0 && !publishing
                              ? colors.primary
                              : colors.disabled,
                          opacity: pressed ? 0.88 : 1,
                          transform: [{ scale: pressed ? 0.99 : 1 }],
                        },
                      ]}
                    >
                      {publishing ? (
                        <ActivityIndicator size="small" color={buttonFg} />
                      ) : (
                        <Icon name="send" size={16} color={buttonFg} />
                      )}
                      <Text style={[styles.reviewAction, { color: buttonFg }]}>
                        {publishing
                          ? "جارٍ النشر والتحقق…"
                          : selectedPublishChannels.length > 0
                            ? `نشر على ${selectedPublishChannels.map(platformLabel).join(" و")}`
                            : "اختر منصة للنشر"}
                      </Text>
                    </Pressable>
                  );
                })()}
              </>
            )}
            {retryChannels.length > 0 && !publishing ? (
              retryConfirmationVisible ? (
                <View
                  style={[
                    styles.retryConfirmation,
                    {
                      backgroundColor: colors.warningSoft,
                      borderColor: colors.warning,
                    },
                  ]}
                >
                  <View style={styles.dateChip}>
                    <Icon
                      name="alert-circle"
                      size={16}
                      color={colors.warning}
                    />
                    <Text
                      style={[
                        styles.publishMessage,
                        { color: colors.foreground, flexShrink: 1 },
                      ]}
                    >
                      تحقّق أولاً من أن المنشور غير موجود على الصفحة. قد تظهر نسخة
                      مكررة إذا كانت المحاولة السابقة قد نجحت.
                    </Text>
                  </View>
                  <View style={styles.modalActionsRow}>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setRetryConfirmationVisible(false)}
                      style={({ pressed }) => [
                        styles.modalSecondaryButton,
                        {
                          backgroundColor: colors.card,
                          borderColor: colors.controlBorder,
                          opacity: pressed ? 0.85 : 1,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.reviewAction,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        إلغاء
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      style={({ pressed }) => [
                        styles.modalPrimaryButton,
                        {
                          backgroundColor: colors.primary,
                          opacity: pressed ? 0.88 : 1,
                        },
                      ]}
                      onPress={() => {
                        setRetryConfirmationVisible(false);
                        if (publishDialogPostId) {
                          void publishAndShowResult(
                            publishDialogPostId,
                            retryChannels,
                            true,
                          );
                        }
                      }}
                    >
                      <Icon
                        name="refresh-cw"
                        size={15}
                        color={colors.primaryForeground}
                      />
                      <Text
                        style={[
                          styles.reviewAction,
                          { color: colors.primaryForeground },
                        ]}
                      >
                        تأكيد وإعادة المحاولة
                      </Text>
                    </Pressable>
                  </View>
                </View>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setRetryConfirmationVisible(true)}
                  style={({ pressed }) => [
                    styles.metaChip,
                    {
                      backgroundColor: colors.card,
                      borderColor: colors.primary,
                      alignSelf: "flex-start",
                      minHeight: 44,
                      opacity: pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  <Icon name="help-circle" size={15} color={colors.primary} />
                  <Text
                    style={[styles.reviewAction, { color: colors.primary }]}
                  >
                    لم يظهر على الصفحة؟ أعد المحاولة
                  </Text>
                </Pressable>
              )
            ) : null}
            <View style={styles.modalActionsRow}>
              <Pressable
                accessibilityRole="button"
                disabled={publishing}
                style={({ pressed }) => [
                  styles.modalSecondaryButton,
                  {
                    backgroundColor: colors.card,
                    borderColor: colors.controlBorder,
                    opacity: publishing ? 0.6 : pressed ? 0.85 : 1,
                  },
                ]}
                onPress={() => {
                  setPublishDialogPostId(null);
                  setPublishMessage(null);
                  setPublishOutcome(null);
                  setPublishChannelResults([]);
                  setSelectedPublishChannels([]);
                  setRetryChannels([]);
                  setRetryConfirmationVisible(false);
                }}
              >
                <Icon name="x" size={15} color={colors.mutedForeground} />
                <Text
                  style={[
                    styles.reviewAction,
                    { color: colors.mutedForeground },
                  ]}
                >
                  {hasPublishResult ? "إغلاق" : "إلغاء"}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}
