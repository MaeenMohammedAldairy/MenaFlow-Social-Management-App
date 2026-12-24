import type { Dispatch, SetStateAction } from "react";
import { useEffect, useRef, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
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
import type { Post } from "@/context/StudioContext";
import { useWorkspace } from "@/context/WorkspaceContext";
import { canEditPostContent } from "@/lib/post-content-policy";
import {
  canonicalPostMediaId,
  canonicalPostMediaUrls,
  createPostEditDraft,
  mediaTypeFromProductId,
  parsePostEditDraft,
  postEditDraftChanged,
  postEditDraftStorageKey,
  type PostEditChannel,
  type PostEditDraft,
} from "@/lib/post-edit-draft-storage";
import { localScheduleFields, parseLocalSchedule } from "@/lib/scheduling-input";
import { pickAndUploadMedia } from "@/lib/media-library-upload";
import { formatArabicDateTime, formatArabicNumber } from "@/lib/formatting";
import {
  mediaPreviewNeedsRefresh,
  refreshStoredMediaPreview,
} from "@/lib/post-media-preview";
import {
  platformLabel,
  publishReasonLabel,
  postMediaType,
} from "@/lib/content-utils";
import { formatUserErrorMessage } from "@/lib/user-error-message";
import { styles } from "./content-styles";

type MetaChannel = PostEditChannel;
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
  updatePost: (
    id: string,
    patch: Partial<Omit<Post, "id" | "createdAt">>,
  ) => Promise<void>;
  workflow: PublishingWorkflow;
  connectedChannels: MetaChannel[];
  connectionsLoaded: boolean;
};

function editDraftFromPost(post: Post): PostEditDraft {
  const schedule = localScheduleFields(post.scheduledAt);
  const mediaUrls = canonicalPostMediaUrls(post.mediaUrls ?? []);
  const mediaTypes: Record<string, string> = {};
  for (const url of post.mediaUrls ?? []) {
    const id = canonicalPostMediaId(url);
    if (id) mediaTypes[id] = postMediaType(post, url);
  }
  return createPostEditDraft(post, {
    channels: post.channels.filter(
      (channel): channel is MetaChannel =>
        channel === "facebook" || channel === "instagram",
    ),
    mediaUrls,
    mediaTypes,
    scheduleDate: schedule.date,
    scheduleTime: schedule.time,
  });
}

function editMediaPreviewsFromPost(post: Post): Record<string, string> {
  const previews: Record<string, string> = {};
  for (const [index, url] of (post.mediaUrls ?? []).entries()) {
    const id = canonicalPostMediaId(url);
    const preview = post.mediaPreviewUrls?.[index] ?? url;
    if (id && preview) previews[id] = preview;
  }
  return previews;
}

export function ContentPostDialogs({
  posts,
  mediaPreviewUrls,
  editingPostId,
  setEditingPostId,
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
  const { activeWorkspaceId } = useWorkspace();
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
  const [mediaUploading, setMediaUploading] = useState(false);
  const [mediaError, setMediaError] = useState("");
  const [scheduleError, setScheduleError] = useState("");
  const [draftRestored, setDraftRestored] = useState(false);
  const [hydratedPostId, setHydratedPostId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState<PostEditDraft | null>(null);
  const [editingDraftPostId, setEditingDraftPostId] = useState<string | null>(null);
  const [editingMediaPreviews, setEditingMediaPreviews] = useState<Record<string, string>>({});
  const editingPost = posts.find((post) => post.id === editingPostId) ?? null;
  const editingBaseline = useRef<PostEditDraft | null>(null);
  const defaultEditDraft = editingPost ? editDraftFromPost(editingPost) : null;
  const editDraft =
    editingDraftPostId === editingPostId && editingDraft
      ? editingDraft
      : defaultEditDraft;
  const editChannelOptions = editDraft
    ? [...new Set([...editDraft.channels, ...(connectionsLoaded ? connectedChannels : [])])]
    : [];
  const immutableEdit = editingPost ? !canEditPostContent(editingPost) : true;
  const editDirty = Boolean(
    editingBaseline.current &&
      editDraft &&
      editingBaseline.current.postId === editingPostId &&
      postEditDraftChanged(editingBaseline.current, editDraft),
  );

  useEffect(() => {
    let active = true;
    if (!editingPostId) {
      editingBaseline.current = null;
      setEditingDraft(null);
      setEditingDraftPostId(null);
      setEditingMediaPreviews({});
      setDraftRestored(false);
      setHydratedPostId(null);
      setMediaError("");
      setScheduleError("");
      return () => {
        active = false;
      };
    }
    if (!editingPost) return;
    // Ignore optimistic post-object replacements from the save request; an
    // actual server revision changes updatedAt and is initialized below.
    if (
      editingBaseline.current?.postId === editingPostId &&
      editingBaseline.current.baseUpdatedAt === (editingPost.updatedAt ?? null)
    ) {
      return;
    }

    const baseline = editDraftFromPost(editingPost);
    editingBaseline.current = baseline;
    setEditingDraft(baseline);
    setEditingDraftPostId(editingPostId);
    setEditingMediaPreviews(editMediaPreviewsFromPost(editingPost));
    setDraftRestored(false);
    setHydratedPostId(null);
    setMediaError("");
    setScheduleError("");
    const storageKey = postEditDraftStorageKey(activeWorkspaceId, editingPostId);

    void AsyncStorage.getItem(storageKey)
      .then(async (raw) => {
        if (!active) return;
        const saved = parsePostEditDraft(raw, editingPostId);
        if (!saved) return;
        if (
          saved.baseUpdatedAt &&
          editingPost.updatedAt &&
          saved.baseUpdatedAt !== editingPost.updatedAt
        ) {
          await AsyncStorage.removeItem(storageKey).catch(() => undefined);
          showAppNotice({
            title: "مسودة التحرير قديمة",
            message: "تغيّر المنشور على الخادم منذ حفظ المسودة المحلية؛ حُذفت لتجنب الكتابة فوق التحديث الأحدث.",
            tone: "info",
          });
          return;
        }
        if (!postEditDraftChanged(baseline, saved)) return;

        const previews = editMediaPreviewsFromPost(editingPost);
        await Promise.all(
          saved.mediaUrls.map(async (mediaId) => {
            const currentPreview = previews[mediaId];
            if (!mediaPreviewNeedsRefresh(currentPreview)) return;
            delete previews[mediaId];
            try {
              const fresh = await refreshStoredMediaPreview(mediaId, "thumbnail");
              if (fresh) previews[mediaId] = fresh;
            } catch {
              // The saved media id remains editable/saveable; only its preview failed.
            }
          }),
        );
        if (!active) return;
        setEditingDraft({ ...saved, mediaUrls: canonicalPostMediaUrls(saved.mediaUrls) });
        setEditingDraftPostId(editingPostId);
        setEditingMediaPreviews(previews);
        setDraftRestored(true);
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setHydratedPostId(editingPostId);
      });
    return () => {
      active = false;
    };
  }, [activeWorkspaceId, editingPost, editingPostId]);

  useEffect(() => {
    if (
      !editingPostId ||
      !editDraft ||
      hydratedPostId !== editingPostId ||
      editingDraftPostId !== editingPostId
    ) {
      return;
    }
    const baseline = editingBaseline.current;
    const storageKey = postEditDraftStorageKey(activeWorkspaceId, editingPostId);
    if (!baseline || !postEditDraftChanged(baseline, editDraft)) {
      void AsyncStorage.removeItem(storageKey).catch(() => undefined);
      return;
    }
    const timer = setTimeout(() => {
      const persisted: PostEditDraft = {
        ...editDraft,
        mediaUrls: canonicalPostMediaUrls(editDraft.mediaUrls),
        savedAt: new Date().toISOString(),
      };
      void AsyncStorage.setItem(storageKey, JSON.stringify(persisted)).catch(() => undefined);
    }, 450);
    return () => clearTimeout(timer);
  }, [activeWorkspaceId, editDraft, editingDraftPostId, editingPostId, hydratedPostId]);

  const updateEditDraft = (patch: Partial<PostEditDraft>) => {
    setEditingDraft((current) =>
      current ? { ...current, ...patch, savedAt: new Date().toISOString() } : current,
    );
  };
  const closeEdit = () => {
    if (editingPostId) {
      void AsyncStorage.removeItem(
        postEditDraftStorageKey(activeWorkspaceId, editingPostId),
      ).catch(() => undefined);
    }
    setEditingPostId(null);
  };
  const requestEditClose = () => {
    if (saving || mediaUploading) return;
    if (!editDirty) {
      closeEdit();
      return;
    }
    confirmDiscardChanges(
      closeEdit,
      "تعديلات المنشور لم تُحفظ. هل تريد تجاهلها؟",
    );
  };

  const addEditMedia = async () => {
    if (!editDraft || !editingPostId || mediaUploading || immutableEdit) return;
    setMediaError("");
    setMediaUploading(true);
    try {
      const result = await pickAndUploadMedia({
        currentCount: editDraft.mediaUrls.length,
        onUploaded: ({ id, mediaType, preview }) => {
          const mediaId = canonicalPostMediaId(id);
          setEditingDraftPostId(editingPostId);
          setEditingDraft((current) =>
            current
              ? {
                  ...current,
                  mediaUrls: [...current.mediaUrls, mediaId],
                  mediaTypes: { ...current.mediaTypes, [mediaId]: mediaType },
                  savedAt: new Date().toISOString(),
                }
              : current,
          );
          setEditingMediaPreviews((current) => ({
            ...current,
            [mediaId]: preview.url,
          }));
        },
      });
      if (result.errors.length) setMediaError(result.errors.join(" "));
    } catch (error) {
      setMediaError(
        formatUserErrorMessage(error, "تعذّر رفع الوسائط المحددة. تحقق من الاتصال ثم أعد المحاولة."),
      );
    } finally {
      setMediaUploading(false);
    }
  };

  const moveEditMedia = (index: number, direction: -1 | 1) => {
    setEditingDraftPostId(editingPostId);
    setEditingDraft((current) => {
      if (!current) return current;
      const nextIndex = index + direction;
      if (nextIndex < 0 || nextIndex >= current.mediaUrls.length) return current;
      const mediaUrls = [...current.mediaUrls];
      [mediaUrls[index], mediaUrls[nextIndex]] = [mediaUrls[nextIndex]!, mediaUrls[index]!];
      return { ...current, mediaUrls, savedAt: new Date().toISOString() };
    });
  };

  const removeEditMedia = (mediaId: string) => {
    setEditingDraftPostId(editingPostId);
    setEditingDraft((current) =>
      current
        ? {
            ...current,
            mediaUrls: current.mediaUrls.filter((item) => item !== mediaId),
            savedAt: new Date().toISOString(),
          }
        : current,
    );
  };

  const saveEdit = async () => {
    if (
      saving ||
      mediaUploading ||
      !editingPostId ||
      !editingPost ||
      !editDraft ||
      immutableEdit
    ) return;
    const baseline = editingBaseline.current;
    if (!baseline || !postEditDraftChanged(baseline, editDraft)) return;

    const title = editDraft.title.trim();
    const body = editDraft.body.trim();
    if (!title && !body && editDraft.mediaUrls.length === 0) {
      showAppNotice({
        title: "المنشور فارغ",
        message: "أضف عنواناً أو نصاً أو وسيطاً قبل حفظ التعديل.",
        tone: "error",
      });
      return;
    }
    const channelsChanged =
      JSON.stringify(baseline.channels) !== JSON.stringify(editDraft.channels);
    if (channelsChanged && editDraft.channels.length === 0) {
      showAppNotice({
        title: "اختر قناة",
        message: "حدد فيسبوك أو إنستغرام، أو ألغِ تغيير القنوات.",
        tone: "error",
      });
      return;
    }

    const patch: Partial<Omit<Post, "id" | "createdAt">> = {};
    if (title !== baseline.title.trim()) patch.title = title;
    if (body !== baseline.body.trim()) patch.body = body;
    if (channelsChanged) patch.channels = [...editDraft.channels];
    const mediaUrls = canonicalPostMediaUrls(editDraft.mediaUrls);
    if (JSON.stringify(baseline.mediaUrls) !== JSON.stringify(mediaUrls)) {
      patch.mediaUrls = mediaUrls;
    }
    const contentChanged =
      patch.title !== undefined ||
      patch.body !== undefined ||
      patch.channels !== undefined ||
      patch.mediaUrls !== undefined;

    const scheduleChanged =
      baseline.scheduleEnabled !== editDraft.scheduleEnabled ||
      baseline.scheduleDate !== editDraft.scheduleDate ||
      baseline.scheduleTime !== editDraft.scheduleTime;
    if (
      editDraft.scheduleEnabled &&
      (scheduleChanged || editingPost.status !== "scheduled")
    ) {
      const scheduled = parseLocalSchedule(editDraft.scheduleDate, editDraft.scheduleTime);
      if (!scheduled) {
        setScheduleError("أدخل تاريخاً ووقتاً صالحين للجدولة.");
        return;
      }
      if (scheduled.getTime() <= Date.now()) {
        setScheduleError("اختر موعداً مستقبلياً صالحاً.");
        return;
      }
      setScheduleError("");
      const scheduledAt = scheduled.toISOString();
      if (
        editingPost.status !== "scheduled" ||
        editingPost.scheduledAt !== scheduledAt
      ) {
        patch.status = "scheduled";
        patch.scheduledAt = scheduledAt;
      }
    } else if (editingPost.status === "scheduled") {
      patch.status = "review";
      patch.scheduledAt = null;
    } else if (
      contentChanged &&
      (editingPost.status === "approved" || editingPost.status === "failed")
    ) {
      patch.status = "review";
    }

    if (Object.keys(patch).length === 0) {
      closeEdit();
      return;
    }
    const returnedToReview =
      contentChanged &&
      (editingPost.status === "approved" || editingPost.status === "failed") &&
      patch.status === "review";
    const unscheduled = editingPost.status === "scheduled" && patch.status === "review";
    setSaving(true);
    try {
      await updatePost(editingPostId, patch);
      closeEdit();
      showAppNotice({
        title: "تم حفظ تعديلات المنشور",
        message: returnedToReview
          ? "أُعيد المنشور إلى المراجعة بعد تعديل محتواه. الحفظ لا يبدأ النشر."
          : unscheduled
            ? "حُفظ التعديل وأُلغي موعد النشر؛ أصبح المنشور بانتظار المراجعة."
            : patch.status === "scheduled"
              ? "حُفظت التعديلات وبقي المنشور مجدولاً للموعد المحدد."
              : "حُفظت التعديلات. لم يُنشر المنشور تلقائياً بسبب هذا الحفظ.",
        tone: "success",
      });
    } catch (error) {
      showAppNotice({
        title: "تعذر حفظ التعديل",
        message: formatUserErrorMessage(
          error,
          "تحقق من اتصال الخادم وحالة المنشور ثم أعد المحاولة.",
        ),
        tone: "error",
      });
    } finally {
      setSaving(false);
    }
  };

  const saveEditRef = useRef(saveEdit);
  saveEditRef.current = saveEdit;
  useEffect(() => {
    if (Platform.OS !== "web" || !editingPostId) return;
    const handleShortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveEditRef.current();
      }
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [editingPostId]);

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
        onRequestClose={requestEditClose}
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
                تعديل المنشور
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="إغلاق التحرير"
                disabled={saving || mediaUploading}
                onPress={requestEditClose}
                style={({ pressed }) => [
                  styles.modalCloseButton,
                  {
                    backgroundColor: colors.card,
                    borderColor: colors.controlBorder,
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
              >
                <Icon name="x" size={18} color={colors.mutedForeground} />
              </Pressable>
            </View>
            {draftRestored ? (
              <View
                accessibilityLiveRegion="polite"
                style={[styles.editDraftNotice, { backgroundColor: colors.accent, borderColor: colors.border }]}
              >
                <Icon name="clock" size={15} color={colors.primary} />
                <Text style={[styles.editDraftNoticeText, { color: colors.foreground }]}>
                  استُعيدت مسودة التعديل من هذا الجهاز؛ لم تُرسل إلى الخادم بعد.
                </Text>
              </View>
            ) : null}
            {immutableEdit ? (
              <View
                accessibilityRole="alert"
                style={[styles.editDraftNotice, { backgroundColor: colors.warningSoft, borderColor: colors.warning }]}
              >
                <Icon name="alert-circle" size={15} color={colors.warning} />
                <Text style={[styles.editDraftNoticeText, { color: colors.foreground }]}>
                  وصل المنشور إلى منصة أو بدأ إرساله؛ لا يمكن تعديل محتواه. أنشئ نسخة جديدة بدلاً من تغيير السجل المنشور.
                </Text>
              </View>
            ) : null}
            <ScrollView
              style={{ flexShrink: 1 }}
              contentContainerStyle={{ gap: 12, paddingBottom: 4 }}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              {editDraft ? (
                <>
                  <View style={styles.editFieldGroup}>
                    <Text style={[styles.editFieldLabel, { color: colors.foreground }]}>العنوان</Text>
                    <CairoTextInput
                      value={editDraft.title}
                      onChangeText={(value) => updateEditDraft({ title: value })}
                      editable={!immutableEdit && !saving}
                      textAlign="right"
                      accessibilityLabel="عنوان المنشور"
                      style={[
                        styles.editShortInput,
                        { color: colors.foreground, borderColor: colors.controlBorder, backgroundColor: colors.card },
                        immutableEdit || saving ? { opacity: 0.6 } : null,
                      ]}
                    />
                  </View>
                  <View style={styles.editFieldGroup}>
                    <Text style={[styles.editFieldLabel, { color: colors.foreground }]}>نص المنشور</Text>
                    <CairoTextInput
                      value={editDraft.body}
                      onChangeText={(value) => updateEditDraft({ body: value })}
                      multiline
                      editable={!immutableEdit && !saving}
                      textAlign="right"
                      accessibilityLabel="نص المنشور"
                      style={[
                        styles.editInput,
                        { color: colors.foreground, borderColor: colors.controlBorder, backgroundColor: colors.card },
                        immutableEdit || saving ? { opacity: 0.6 } : null,
                      ]}
                    />
                  </View>

                  <View style={styles.editFieldGroup}>
                    <Text style={[styles.editFieldLabel, { color: colors.foreground }]}>قنوات النشر</Text>
                    <View style={styles.publishOptions}>
                      {editChannelOptions.map((channel) => {
                        const selected = editDraft.channels.includes(channel);
                        const channelUnavailable = !connectedChannels.includes(channel);
                        const disabled =
                          immutableEdit ||
                          saving ||
                          (!selected && (!connectionsLoaded || channelUnavailable));
                        return (
                          <Pressable
                            key={channel}
                            accessibilityRole="button"
                            accessibilityLabel={
                              selected && channelUnavailable
                                ? `${platformLabel(channel)}، غير متصل`
                                : platformLabel(channel)
                            }
                            accessibilityState={{ selected, disabled }}
                            disabled={disabled}
                            onPress={() =>
                              updateEditDraft({
                                channels: selected
                                  ? editDraft.channels.filter((item) => item !== channel)
                                  : [...editDraft.channels, channel],
                              })
                            }
                            style={({ pressed }) => [
                              styles.publishOption,
                              {
                                backgroundColor: selected ? colors.accent : colors.card,
                                borderColor: selected ? colors.primary : colors.border,
                                borderWidth: selected ? 2 : 1,
                                opacity: disabled ? 0.55 : pressed ? 0.84 : 1,
                              },
                            ]}
                          >
                            <SocialPlatformIcon platform={channel} size={21} />
                            <Text style={[styles.reviewAction, { color: selected ? colors.accentForeground : colors.foreground }]}>
                              {platformLabel(channel)}
                            </Text>
                            {selected ? <Icon name="check-circle" size={16} color={colors.accentForeground} /> : null}
                          </Pressable>
                        );
                      })}
                    </View>
                    {editDraft.channels.some((channel) => !connectedChannels.includes(channel)) ? (
                      <Text style={[styles.editHelper, { color: colors.warning }]}>
                        توجد قناة محددة غير متصلة. أزلها أو أعد ربطها قبل اعتماد المنشور.
                      </Text>
                    ) : null}
                    {!connectionsLoaded ? (
                      <Text style={[styles.editHelper, { color: colors.mutedForeground }]}>جارٍ التحقق من القنوات المتصلة…</Text>
                    ) : null}
                    {editingPost?.channels.includes("whatsapp") ? (
                      <Text style={[styles.editHelper, { color: colors.mutedForeground }]}>
                        واتساب مصدر للمحتوى هنا، وليس قناة نشر مباشر؛ اختيار قناة جديدة يقتصر على فيسبوك وإنستغرام.
                      </Text>
                    ) : null}
                  </View>

                  <View style={styles.editFieldGroup}>
                    <View style={styles.editMediaHeader}>
                      <Text style={[styles.editFieldLabel, { color: colors.foreground }]}>الوسائط</Text>
                      <Text style={[styles.editHelper, { color: colors.mutedForeground }]}>
                        {formatArabicNumber(editDraft.mediaUrls.length)} / 20
                      </Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="إضافة صور أو فيديو للمنشور"
                      disabled={immutableEdit || saving || mediaUploading || editDraft.mediaUrls.length >= 20}
                      onPress={() => void addEditMedia()}
                      style={({ pressed }) => [
                        styles.editAddMediaButton,
                        { backgroundColor: colors.card, borderColor: colors.controlBorder, opacity: immutableEdit || saving || mediaUploading || editDraft.mediaUrls.length >= 20 ? 0.55 : pressed ? 0.82 : 1 },
                      ]}
                    >
                      {mediaUploading ? <ActivityIndicator size="small" color={colors.primary} /> : <Icon name="image" size={16} color={colors.primary} />}
                      <Text style={[styles.reviewAction, { color: colors.primary }]}>
                        {mediaUploading ? "جارٍ رفع الوسائط…" : "إضافة صور أو فيديو"}
                      </Text>
                    </Pressable>
                    {mediaError ? (
                      <Text accessibilityRole="alert" style={[styles.editHelper, { color: colors.destructive }]}>
                        {mediaError}
                      </Text>
                    ) : null}
                    {editDraft.mediaUrls.length > 0 ? (
                      <ScrollView
                        style={styles.editMediaScroll}
                        contentContainerStyle={styles.editMediaList}
                        nestedScrollEnabled
                      >
                        {editDraft.mediaUrls.map((mediaId, index) => {
                          const mediaType = editDraft.mediaTypes[mediaId] ?? mediaTypeFromProductId(mediaId) ?? "image";
                          const previewUri =
                            editingMediaPreviews[mediaId] ??
                            mediaPreviewUrls[`${mediaId}:thumbnail`] ??
                            mediaPreviewUrls[mediaId] ??
                            (/^https?:\/\//i.test(mediaId) ? mediaId : null);
                          return (
                            <View
                              key={`${mediaId}-${index}`}
                              style={[styles.editMediaItem, { borderColor: colors.border, backgroundColor: colors.card }]}
                            >
                              <View style={styles.editMediaThumbWrap}>
                                {mediaType === "image" && previewUri ? (
                                  <Image
                                    source={{ uri: previewUri }}
                                    style={styles.editMediaThumbnail}
                                    contentFit="cover"
                                    cachePolicy="disk"
                                    priority="low"
                                  />
                                ) : (
                                  <View style={[styles.editMediaThumbnail, styles.editMediaPlaceholder, { backgroundColor: colors.accent }]}>
                                    <Icon name={mediaType === "video" ? "play" : mediaType === "image" ? "image" : "file-text"} size={18} color={colors.accentForeground} />
                                    <Text style={[styles.mediaVideoLabel, { color: colors.accentForeground }]}>
                                      {mediaType === "video" ? "فيديو" : mediaType === "image" ? "لا تتوفر معاينة" : "مستند"}
                                    </Text>
                                  </View>
                                )}
                                <View style={[styles.editMediaIndexBadge, { backgroundColor: colors.primary }]}>
                                  <Text style={[styles.editMediaIndexText, { color: colors.primaryForeground }]}>{index + 1}</Text>
                                </View>
                              </View>
                              <View style={styles.editMediaActions}>
                                <Pressable
                                  accessibilityRole="button"
                                  accessibilityLabel="تحريك الوسيط للأعلى"
                                  disabled={index === 0 || immutableEdit || saving || mediaUploading}
                                  onPress={() => moveEditMedia(index, -1)}
                                  style={({ pressed }) => [styles.editMediaIconButton, { backgroundColor: colors.background, borderColor: colors.controlBorder, opacity: index === 0 || immutableEdit || saving || mediaUploading ? 0.45 : pressed ? 0.8 : 1 }]}
                                >
                                  <Icon name="chevron-up" size={16} color={index === 0 ? colors.mutedForeground : colors.primary} />
                                </Pressable>
                                <Pressable
                                  accessibilityRole="button"
                                  accessibilityLabel="تحريك الوسيط للأسفل"
                                  disabled={index === editDraft.mediaUrls.length - 1 || immutableEdit || saving || mediaUploading}
                                  onPress={() => moveEditMedia(index, 1)}
                                  style={({ pressed }) => [styles.editMediaIconButton, { backgroundColor: colors.background, borderColor: colors.controlBorder, opacity: index === editDraft.mediaUrls.length - 1 || immutableEdit || saving || mediaUploading ? 0.45 : pressed ? 0.8 : 1 }]}
                                >
                                  <Icon name="chevron-down" size={16} color={index === editDraft.mediaUrls.length - 1 ? colors.mutedForeground : colors.primary} />
                                </Pressable>
                                <Pressable
                                  accessibilityRole="button"
                                  accessibilityLabel="حذف الوسيط من المنشور"
                                  disabled={immutableEdit || saving || mediaUploading}
                                  onPress={() => removeEditMedia(mediaId)}
                                  style={({ pressed }) => [styles.editMediaIconButton, { backgroundColor: colors.destructiveSoft, borderColor: colors.controlBorder, opacity: immutableEdit || saving || mediaUploading ? 0.5 : pressed ? 0.8 : 1 }]}
                                >
                                  <Icon name="trash-2" size={15} color={colors.destructive} />
                                </Pressable>
                              </View>
                            </View>
                          );
                        })}
                      </ScrollView>
                    ) : null}
                  </View>

                  <View style={styles.editFieldGroup}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: editDraft.scheduleEnabled, disabled: immutableEdit || saving }}
                      disabled={immutableEdit || saving}
                      onPress={() => {
                        updateEditDraft({ scheduleEnabled: !editDraft.scheduleEnabled });
                        setScheduleError("");
                      }}
                      style={({ pressed }) => [
                        styles.editScheduleToggle,
                        { backgroundColor: editDraft.scheduleEnabled ? colors.accent : colors.card, borderColor: editDraft.scheduleEnabled ? colors.primary : colors.border, opacity: immutableEdit || saving ? 0.55 : pressed ? 0.85 : 1 },
                      ]}
                    >
                      <Icon name="clock" size={16} color={editDraft.scheduleEnabled ? colors.accentForeground : colors.primary} />
                      <Text style={[styles.reviewAction, { color: editDraft.scheduleEnabled ? colors.accentForeground : colors.foreground }]}>
                        {editDraft.scheduleEnabled ? "تعديل موعد النشر المجدول" : "جدولة المنشور"}
                      </Text>
                      <Icon name={editDraft.scheduleEnabled ? "check-circle" : "plus"} size={16} color={editDraft.scheduleEnabled ? colors.accentForeground : colors.mutedForeground} />
                    </Pressable>
                    {editDraft.scheduleEnabled ? (
                      <>
                        <View style={styles.editScheduleFields}>
                          <View style={styles.editScheduleField}>
                            <Text style={[styles.editFieldLabel, { color: colors.foreground }]}>التاريخ</Text>
                            <CairoTextInput
                              value={editDraft.scheduleDate}
                              onChangeText={(value) => {
                                updateEditDraft({ scheduleDate: value });
                                setScheduleError("");
                              }}
                              accessibilityLabel="تاريخ النشر المجدول"
                              placeholder="مثال: 2026-12-20"
                              placeholderTextColor={colors.mutedForeground}
                              keyboardType={Platform.OS === "web" ? "default" : "numbers-and-punctuation"}
                              autoCapitalize="none"
                              editable={!immutableEdit && !saving}
                              textAlign="right"
                              style={[styles.editShortInput, { color: colors.foreground, borderColor: colors.controlBorder, backgroundColor: colors.card }]}
                            />
                          </View>
                          <View style={styles.editScheduleField}>
                            <Text style={[styles.editFieldLabel, { color: colors.foreground }]}>الوقت</Text>
                            <CairoTextInput
                              value={editDraft.scheduleTime}
                              onChangeText={(value) => {
                                updateEditDraft({ scheduleTime: value });
                                setScheduleError("");
                              }}
                              accessibilityLabel="وقت النشر المجدول"
                              placeholder="مثال: 20:00"
                              placeholderTextColor={colors.mutedForeground}
                              keyboardType={Platform.OS === "web" ? "default" : "number-pad"}
                              autoCapitalize="none"
                              editable={!immutableEdit && !saving}
                              textAlign="right"
                              style={[styles.editShortInput, { color: colors.foreground, borderColor: colors.controlBorder, backgroundColor: colors.card }]}
                            />
                          </View>
                        </View>
                        <Text style={[styles.editHelper, { color: colors.mutedForeground }]}>الوقت بتوقيت الجهاز. حفظ التعديل لا ينشر الآن؛ يحتفظ بالموعد أو يحدّثه.</Text>
                      </>
                    ) : editingPost?.status === "scheduled" ? (
                      <Text style={[styles.editHelper, { color: colors.mutedForeground }]}>إلغاء الموعد يعيد المنشور إلى المراجعة.</Text>
                    ) : null}
                    {scheduleError ? <Text accessibilityRole="alert" style={[styles.editHelper, { color: colors.destructive }]}>{scheduleError}</Text> : null}
                  </View>
                  <Text style={[styles.editHelper, { color: colors.mutedForeground }]}>
                    تُحفظ المسودة على هذا الجهاز أثناء التحرير. الحفظ لا يبدأ النشر؛ تعديل منشور معتمد أو فاشل يعيده للمراجعة.
                  </Text>
                </>
              ) : (
                <View style={styles.editLoading}>
                  <ActivityIndicator color={colors.primary} />
                  <Text style={[styles.editHelper, { color: colors.mutedForeground }]}>جارٍ تجهيز محرر المنشور…</Text>
                </View>
              )}
            </ScrollView>
            <View style={styles.modalActionsRow}>
              <Pressable
                accessibilityRole="button"
                disabled={saving || mediaUploading}
                onPress={requestEditClose}
                style={({ pressed }) => [
                  styles.modalSecondaryButton,
                  { backgroundColor: colors.card, borderColor: colors.controlBorder, opacity: saving || mediaUploading ? 0.6 : pressed ? 0.85 : 1 },
                ]}
              >
                <Text style={[styles.reviewAction, { color: colors.mutedForeground }]}>إلغاء</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="حفظ التعديل"
                testID="post-edit-save"
                accessibilityState={{ disabled: saving || mediaUploading || !editDirty || immutableEdit, busy: saving }}
                disabled={saving || mediaUploading || !editDirty || immutableEdit}
                onPress={() => void saveEdit()}
                style={({ pressed }) => [
                  styles.modalPrimaryButton,
                  { backgroundColor: saving ? colors.disabled : colors.primary, opacity: pressed && !saving ? 0.88 : 1 },
                ]}
              >
                {saving ? <ActivityIndicator size="small" color={colors.disabledForeground} /> : <Icon name="check" size={16} color={colors.primaryForeground} />}
                <Text style={[styles.reviewAction, { color: saving ? colors.disabledForeground : colors.primaryForeground }]}>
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
                    borderColor: colors.controlBorder,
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
