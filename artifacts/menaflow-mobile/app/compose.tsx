import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams, usePreventRemove } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { showAppNotice } from "@/components/AppFeedback";
import { Image } from "expo-image";
import {
  CairoText as Text,
  CairoTextInput as TextInput,
} from "@/components/CairoTypography";
import {
  LucideIcon as Icon,
  type LucideIconName,
} from "@/components/LucideIcon";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { KeyboardAwareScrollViewCompat } from "@/components/KeyboardAwareScrollViewCompat";
import { isLocalAuthDisabled } from "@/constants/auth";
import {
  ActionButton,
  BrandHeader,
  confirmDiscardChanges,
  navigateBack,
  Panel,
  SectionTitle,
} from "@/components/Ui";
import {
  useStudio,
  useStudioActions,
  type Channel,
} from "@/context/StudioContext";
import { useWorkspace } from "@/context/WorkspaceContext";
import { useAuth } from "@clerk/expo";
import { useColors } from "@/hooks/useColors";
import {
  composeDraftStorageKey,
  hasMeaningfulComposeDraft,
  parseSavedComposeDraft,
} from "@/lib/compose-draft-storage";
import { canonicalPostMediaId } from "@/lib/post-edit-draft-storage";
import { formatArabicNumber } from "@/lib/formatting";
import {
  localScheduleFields,
  parseLocalSchedule,
} from "@/lib/scheduling-input";
import { pickAndUploadMedia } from "@/lib/media-library-upload";
import {
  mediaPreviewNeedsRefresh,
  refreshStoredMediaPreview,
} from "@/lib/post-media-preview";
import { MEDIA_ATTACHMENT_LIMIT } from "@/lib/media-upload-policy";
import { publishingAvailability, publishingBlocked } from "@/lib/setup-flow";
import { postMediaType } from "@/lib/content-utils";
import { formatUserErrorMessage } from "@/lib/user-error-message";
import {
  getGetSocialConnectionsQueryKey as getSocialConnectionsQueryKey,
  getSocialConnections,
  useGenerateAiContent,
} from "@workspace/api-client-react";
import { useQuery } from "@tanstack/react-query";
import { hasEligibleSocialConnection } from "@workspace/api-zod";

type SelectedMedia = { id: string; url: string; mediaType: string };

async function refreshComposeMediaPreviews(
  items: SelectedMedia[],
): Promise<SelectedMedia[]> {
  return Promise.all(
    items.map(async (item) => {
      if (!mediaPreviewNeedsRefresh(item.url)) return item;
      try {
        const url = await refreshStoredMediaPreview(
          item.id,
          item.mediaType === "image" ? "thumbnail" : "original",
        );
        return url ? { ...item, url } : item;
      } catch {
        // A preview failure must not discard the stable media id or draft.
        return item;
      }
    }),
  );
}

const channelOptions: { key: Channel; label: string; icon: LucideIconName }[] =
  [
    { key: "instagram", label: "إنستغرام", icon: "instagram" },
    { key: "facebook", label: "فيسبوك", icon: "facebook" },
  ];

export default function ComposeScreen() {
  if (isLocalAuthDisabled) {
    return <ComposeContent userId={null} />;
  }
  return <AuthenticatedComposeScreen />;
}

function AuthenticatedComposeScreen() {
  const { userId } = useAuth();
  return <ComposeContent userId={userId ?? null} />;
}

function ComposeContent({ userId }: { userId: string | null }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { addPost } = useStudioActions();
  const { activeWorkspaceId, scopeReady } = useWorkspace();
  const { posts } = useStudio();
  const { channel: initialChannel, duplicate: duplicatePostIdParam } =
    useLocalSearchParams<{
      channel?: string;
      duplicate?: string;
    }>();
  const duplicatePostId =
    typeof duplicatePostIdParam === "string" ? duplicatePostIdParam.trim() : "";
  const duplicatePost =
    posts.find((post) => post.id === duplicatePostId) ?? null;
  const draftKey = composeDraftStorageKey(
    activeWorkspaceId,
    duplicatePostId ? `copy:${duplicatePostId}` : undefined,
  );
  const initialSelected: Channel[] =
    initialChannel === "facebook" || initialChannel === "instagram"
      ? [initialChannel]
      : ["instagram"];
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [aiGeneratedAt, setAiGeneratedAt] = useState<string | null>(null);
  const [aiProviderUsed, setAiProviderUsed] = useState<
    "gemini" | "openai" | null
  >(null);
  const [selected, setSelected] = useState<Channel[]>(initialSelected);
  const [idea, setIdea] = useState("");
  const [businessContext, setBusinessContext] = useState("");
  const [tone, setTone] = useState<
    "professional" | "friendly" | "promotional" | "concise"
  >("friendly");
  const [aiError, setAiError] = useState("");
  const [refiningAction, setRefiningAction] = useState<
    "shorten" | "promotional" | "add_cta" | null
  >(null);
  const [previousBodyBeforeRefine, setPreviousBodyBeforeRefine] = useState<
    string | null
  >(null);
  const [mode, setMode] = useState<"manual" | "ai">("manual");
  const [media, setMedia] = useState<SelectedMedia[]>([]);
  const [mediaError, setMediaError] = useState("");
  const [mediaUploading, setMediaUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [draftRestored, setDraftRestored] = useState(false);
  const [draftSaveStatus, setDraftSaveStatus] = useState<
    "idle" | "saving" | "saved" | "error"
  >("idle");
  const [copySourceTitle, setCopySourceTitle] = useState<string | null>(null);
  const draftHydratedRef = useRef(false);
  const hydratedDraftKeyRef = useRef<string | null>(null);
  const draftSaveAttemptRef = useRef(0);
  // Scheduling (§4.7): the merchant picks a local wall-clock time; it travels
  // to the server as an absolute ISO instant, so no timezone guessing.
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleDate, setScheduleDate] = useState("");
  const [scheduleTime, setScheduleTime] = useState("");
  const [scheduleError, setScheduleError] = useState("");
  const allowRemovalRef = useRef(false);
  const aiGeneration = useGenerateAiContent({
    request: { timeoutMs: 45_000 },
  });

  // Whether publishing is possible at all. The funnel used to keep a merchant
  // who had not linked a platform out of `/compose`; since that wall was removed
  // (it also blocked Settings and every other tab), this screen let them write a
  // post, pick القنوات and submit — and the server then refused every channel,
  // one failure per platform. The answer is not a wall but a truthful state:
  // say what is missing, keep the draft (مسودة needs no connection), and keep
  // إرسال/جدولة disabled instead of promising a publish that cannot happen.
  //
  // Same key shape as every other connections reader (SourcesScreen, dashboard,
  // reports): the signed-in user, not the workspace id, because the root layout
  // clears the whole cache when the workspace changes. Sharing the entry means
  // this costs no extra request and cannot disagree with the screens the merchant
  // just came from.
  const connectionsQuery = useQuery({
    queryKey: [...getSocialConnectionsQueryKey(), userId ?? "local"],
    queryFn: () => getSocialConnections(),
    enabled: scopeReady,
    staleTime: 30_000,
  });
  // The rule lives in `lib/setup-flow.ts`, where the "unknown is not a negative"
  // distinction is asserted: a loading or failed query must not disable the
  // buttons for a merchant who is in fact connected.
  const publishingUnavailable = publishingBlocked(
    publishingAvailability({
      known: connectionsQuery.isSuccess,
      hasEligibleConnection: connectionsQuery.isSuccess
        ? hasEligibleSocialConnection(connectionsQuery.data)
        : false,
    }),
  );
  const instagramTextTooLong =
    selected.includes("instagram") && body.length > 2200;

  useEffect(() => {
    let active = true;
    if (draftHydratedRef.current && hydratedDraftKeyRef.current === draftKey) {
      return () => {
        active = false;
      };
    }
    draftHydratedRef.current = false;
    hydratedDraftKeyRef.current = null;
    let didHydrate = false;
    void AsyncStorage.getItem(draftKey)
      .then(async (raw) => {
        if (!active) return;
        const saved = parseSavedComposeDraft(raw);
        if (saved) {
          setTitle(saved.title);
          setBody(saved.body);
          setIdea(saved.idea);
          setBusinessContext(saved.businessContext);
          setTone(saved.tone);
          if (!initialChannel) setSelected(saved.selected);
          const savedMedia = (saved.media ?? []).map((item) => ({
            id: canonicalPostMediaId(item.id),
            url: item.url,
            mediaType: item.mediaType,
          }));
          const freshSavedMedia = await refreshComposeMediaPreviews(savedMedia);
          if (!active) return;
          setMedia(freshSavedMedia);
          setScheduleOpen(saved.scheduleOpen ?? false);
          setScheduleDate(saved.scheduleDate ?? "");
          setScheduleTime(saved.scheduleTime ?? "");
          setCopySourceTitle(
            duplicatePostId ? duplicatePost?.title || "منشور سابق" : null,
          );
          setHasUnsavedChanges(true);
          setDraftRestored(true);
          didHydrate = true;
          return;
        }
        if (duplicatePost) {
          const copiedChannels = duplicatePost.channels.filter(
            (channel): channel is "facebook" | "instagram" =>
              channel === "facebook" || channel === "instagram",
          );
          setTitle(duplicatePost.title);
          setBody(duplicatePost.body);
          setIdea("");
          setBusinessContext("");
          setTone("friendly");
          setMode("manual");
          setSelected(copiedChannels);
          const copiedMedia = (duplicatePost.mediaUrls ?? []).map(
            (url, index) => ({
              id: canonicalPostMediaId(url),
              url: duplicatePost.mediaPreviewUrls?.[index] ?? url,
              mediaType: postMediaType(duplicatePost, url),
            }),
          );
          const freshCopiedMedia =
            await refreshComposeMediaPreviews(copiedMedia);
          if (!active) return;
          setMedia(freshCopiedMedia);
          setScheduleOpen(false);
          setScheduleDate("");
          setScheduleTime("");
          setCopySourceTitle(duplicatePost.title || "منشور سابق");
          setHasUnsavedChanges(true);
          setDraftRestored(true);
          didHydrate = true;
          return;
        }
        // A route opened before its source post has reached the local cache. Keep
        // hydration pending so the source can seed the copy when it arrives.
        didHydrate = !duplicatePostId;
      })
      .catch(() => {
        didHydrate = !duplicatePostId;
      })
      .finally(() => {
        if (active && didHydrate) {
          draftHydratedRef.current = true;
          hydratedDraftKeyRef.current = draftKey;
        }
      });
    return () => {
      active = false;
    };
  }, [draftKey, initialChannel, duplicatePost, duplicatePostId]);

  useEffect(() => {
    if (!draftHydratedRef.current) return;
    const payload = {
      title,
      body,
      idea,
      businessContext,
      tone,
      selected,
      media: media.map((item) => ({
        id: canonicalPostMediaId(item.id),
        url: item.url,
        mediaType: item.mediaType,
      })),
      scheduleOpen,
      scheduleDate,
      scheduleTime,
      savedAt: new Date().toISOString(),
    };
    if (!hasMeaningfulComposeDraft(payload)) {
      draftSaveAttemptRef.current += 1;
      setDraftSaveStatus("idle");
      void AsyncStorage.removeItem(draftKey).catch(() => undefined);
      return;
    }
    const timer = setTimeout(() => {
      const attempt = ++draftSaveAttemptRef.current;
      setDraftSaveStatus("saving");
      void AsyncStorage.setItem(draftKey, JSON.stringify(payload))
        .then(() => {
          if (draftSaveAttemptRef.current === attempt)
            setDraftSaveStatus("saved");
        })
        .catch(() => {
          if (draftSaveAttemptRef.current === attempt)
            setDraftSaveStatus("error");
        });
    }, 500);
    return () => clearTimeout(timer);
  }, [
    body,
    businessContext,
    draftKey,
    idea,
    media,
    scheduleDate,
    scheduleOpen,
    scheduleTime,
    selected,
    title,
    tone,
  ]);

  const clearRestoredDraft = () => {
    setTitle("");
    setBody("");
    setIdea("");
    setBusinessContext("");
    setTone("friendly");
    setSelected(initialSelected);
    setMedia([]);
    setScheduleOpen(false);
    setScheduleDate("");
    setScheduleTime("");
    setCopySourceTitle(null);
    setHasUnsavedChanges(false);
    setDraftRestored(false);
    void AsyncStorage.removeItem(draftKey).catch(() => undefined);
  };

  const applySchedulePreset = (preset: Date) => {
    const parts = localScheduleFields(preset);
    setHasUnsavedChanges(true);
    setScheduleOpen(true);
    setScheduleDate(parts.date);
    setScheduleTime(parts.time);
    setScheduleError("");
  };
  const scheduledInstant = (): Date | null =>
    parseLocalSchedule(scheduleDate, scheduleTime);

  usePreventRemove(hasUnsavedChanges, ({ repeat }) => {
    if (allowRemovalRef.current) {
      allowRemovalRef.current = false;
      repeat();
      return;
    }
    confirmDiscardChanges(() => {
      allowRemovalRef.current = true;
      setHasUnsavedChanges(false);
      void AsyncStorage.removeItem(draftKey).catch(() => undefined);
      repeat();
    });
  });

  const toggleChannel = (channel: Channel) => {
    setHasUnsavedChanges(true);
    setSelected((current) =>
      current.includes(channel)
        ? current.filter((item) => item !== channel)
        : [...current, channel],
    );
  };

  const submit = async (status: "draft" | "review" | "scheduled") => {
    if (saving || mediaUploading) return;
    // مسودة is device-local and needs no platform — that is what makes it the
    // one thing an unconnected merchant can usefully do here. Anything that
    // promises a publish waits for a connected account, with the reason stated.
    if (status !== "draft" && publishingUnavailable) {
      showAppNotice({
        title: "اربط حسابًا للنشر",
        message:
          "لا يوجد حساب فيسبوك أو إنستغرام مفوَّض بعد. اربط حسابًا أولًا، أو احفظ المحتوى كمسودة.",
        tone: "error",
      });
      return;
    }
    if (!body.trim()) {
      showAppNotice({
        title: "أضف نص المنشور",
        message: "اكتب محتوى قبل حفظ المسودة.",
        tone: "error",
      });
      return;
    }
    if (selected.length === 0) {
      showAppNotice({
        title: "اختر قناة",
        message: "حدد قناة واحدة على الأقل لتوضيح وجهة المحتوى.",
        tone: "error",
      });
      return;
    }
    if (status !== "draft" && instagramTextTooLong) {
      showAppNotice({
        title: "اختصر النص للنشر على إنستغرام",
        message:
          "تجاوز نص المنشور الحد المسموح لإنستغرام. اختصره أو أزل اختيار إنستغرام للمتابعة.",
        tone: "error",
      });
      return;
    }
    if (
      (status === "review" || status === "scheduled") &&
      selected.some(
        (channel) => channel === "instagram" || channel === "facebook",
      ) &&
      media.length === 0
    ) {
      showAppNotice({
        title: "أرفق وسائط",
        message:
          "أرفق صورة أو فيديو قبل إرسال منشور إنستغرام أو فيسبوك للمراجعة.",
        tone: "error",
      });
      return;
    }
    let scheduledAt: string | undefined;
    if (status === "scheduled") {
      const instant = scheduledInstant();
      if (!instant) {
        setScheduleOpen(true);
        setScheduleError("أدخل تاريخًا ووقتًا صالحين للجدولة.");
        return;
      }
      if (instant.getTime() <= Date.now()) {
        setScheduleOpen(true);
        setScheduleError(
          "اختر موعدًا في المستقبل؛ المواعيد الماضية لا يمكن جدولتها.",
        );
        return;
      }
      scheduledAt = instant.toISOString();
      setScheduleError("");
    }
    setSaving(true);
    try {
      await addPost({
        title: title.trim(),
        body: body.trim(),
        channels: selected,
        mediaUrls: media.map((item) => item.id),
        status,
        ...(scheduledAt ? { scheduledAt } : {}),
        ...(aiGeneratedAt
          ? {
              metadata: {
                aiGenerated: true,
                aiProvider: aiProviderUsed,
                aiGeneratedAt,
              },
            }
          : {}),
      });
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void AsyncStorage.removeItem(draftKey).catch(() => undefined);
      allowRemovalRef.current = true;
      setHasUnsavedChanges(false);
      setDraftRestored(false);
      navigateBack("/(tabs)/content");
    } catch (error) {
      showAppNotice({
        title: "تعذّر حفظ المنشور",
        message: formatUserErrorMessage(
          error,
          "تعذّر حفظ المنشور حاليًا. تحقق من اتصالك ثم حاول مرة أخرى.",
        ),
        tone: "error",
      });
    } finally {
      setSaving(false);
    }
  };

  const addMedia = async () => {
    if (mediaUploading || media.length >= MEDIA_ATTACHMENT_LIMIT) return;
    setMediaError("");
    setMediaUploading(true);
    try {
      const result = await pickAndUploadMedia({
        currentCount: media.length,
        onUploaded: ({ id, mediaType, preview }) => {
          setHasUnsavedChanges(true);
          setMedia((current) => [
            ...current,
            { id, url: preview.url, mediaType },
          ]);
        },
      });
      if (result.errors.length) setMediaError(result.errors.join(" "));
    } catch (error) {
      setMediaError(
        formatUserErrorMessage(
          error,
          "تعذّر رفع الوسائط المحددة. تحقق من اتصالك ثم أعد المحاولة.",
        ),
      );
    } finally {
      setMediaUploading(false);
    }
  };

  const removeMedia = (mediaId: string) => {
    setMedia((current) => current.filter((item) => item.id !== mediaId));
    setHasUnsavedChanges(true);
  };

  const refineDraft = async (action: "shorten" | "promotional" | "add_cta") => {
    const trimmedBody = body.trim();
    if (trimmedBody.length < 10 || aiGeneration.isPending) return;
    const config: Record<
      "shorten" | "promotional" | "add_cta",
      {
        instruction: string;
        tone: "professional" | "friendly" | "promotional" | "concise";
      }
    > = {
      shorten: {
        instruction:
          "اختصر هذا المنشور واجعله أكثر إيجازاً ووضوحاً مع الحفاظ على نفس المعلومات فقط دون إضافة أي تفاصيل غير موجودة:",
        tone: "concise",
      },
      promotional: {
        instruction:
          "أعد صياغة هذا المنشور بنبرة تسويقية جذابة دون مبالغة ودون اختلاق أسعار أو خصومات غير مذكورة:",
        tone: "promotional",
      },
      add_cta: {
        instruction:
          "أعد صياغة هذا المنشور مع إضافة دعوة واضحة ولطيفة للتواصل أو الطلب في النهاية دون اختلاق روابط أو أرقام أو أسعار:",
        tone: "friendly",
      },
    };
    const { instruction, tone: refineTone } = config[action];
    const promptIdea = `${instruction}\n${trimmedBody}`.slice(0, 1200);
    setAiError("");
    setRefiningAction(action);
    try {
      const result = await aiGeneration.mutateAsync({
        data: {
          idea: promptIdea,
          businessContext: businessContext.trim() || undefined,
          provider: "gemini",
          tone: refineTone,
          channel: selected[0] ?? "instagram",
        },
      });
      setPreviousBodyBeforeRefine(body);
      setBody(result.content);
      setHasUnsavedChanges(true);
      setAiGeneratedAt(new Date().toISOString());
      setAiProviderUsed("gemini");
      await Haptics.selectionAsync();
    } catch (error) {
      setAiError(
        formatUserErrorMessage(error, "تعذّر تحسين النص الآن. حاول مرة أخرى."),
      );
    } finally {
      setRefiningAction(null);
    }
  };

  const generateDraft = async () => {
    if (idea.trim().length < 3) {
      setAiError("اكتب فكرة قصيرة من ثلاثة أحرف على الأقل.");
      return;
    }
    setAiError("");
    try {
      const result = await aiGeneration.mutateAsync({
        data: {
          idea: idea.trim(),
          businessContext: businessContext.trim() || undefined,
          provider: "gemini",
          tone,
          channel: selected[0] ?? "instagram",
        },
      });
      setBody(result.content);
      setAiGeneratedAt(new Date().toISOString());
      setAiProviderUsed("gemini");
      if (!title.trim()) setTitle(idea.trim().slice(0, 60));
      await Haptics.selectionAsync();
    } catch (error) {
      setAiError(
        formatUserErrorMessage(error, "تعذر إنشاء المسودة. حاول مرة أخرى."),
      );
    }
  };

  return (
    <KeyboardAwareScrollViewCompat
      style={[styles.root, { backgroundColor: colors.background }]}
      contentContainerStyle={[
        styles.content,
        {
          paddingTop:
            Platform.OS === "web"
              ? Math.max(insets.top, 67) + 8
              : insets.top + 8,
          paddingBottom: Math.max(insets.bottom, 20),
        },
      ]}
      bottomOffset={72}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      <BrandHeader
        title="منشور جديد"
        subtitle="اكتب المحتوى وحدد القنوات المقصودة."
        action={
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="إغلاق"
            onPress={() => navigateBack("/(tabs)/content")}
            style={({ pressed }) => [
              styles.closeButton,
              {
                backgroundColor: colors.secondary,
                opacity: pressed ? 0.72 : 1,
              },
            ]}
          >
            <Icon name="x" size={19} color={colors.foreground} />
          </Pressable>
        }
      />
      {draftRestored ? (
        <View
          style={[
            styles.restoredBanner,
            { backgroundColor: colors.accent, borderColor: colors.border },
          ]}
        >
          <Icon name="clock" size={16} color={colors.primary} />
          <Text style={[styles.restoredText, { color: colors.foreground }]}>
            {copySourceTitle
              ? `نسخة جديدة من «${copySourceTitle}»؛ لن يتغير المنشور الأصلي.`
              : "تمت استعادة مسودة غير محفوظة"}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="مسح المسودة المستعادة"
            onPress={clearRestoredDraft}
            hitSlop={8}
          >
            <Text
              style={[styles.restoredClear, { color: colors.accentForeground }]}
            >
              مسح
            </Text>
          </Pressable>
        </View>
      ) : null}
      <View
        style={[styles.modeTabs, { backgroundColor: colors.secondary }]}
        accessibilityRole="tablist"
      >
        {(
          [
            ["manual", "إنشاء يدوي"],
            ["ai", "إنشاء بالذكاء الاصطناعي"],
          ] as const
        ).map(([value, label]) => {
          const active = mode === value;
          return (
            <Pressable
              key={value}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              onPress={() => setMode(value)}
              style={[
                styles.modeTab,
                { backgroundColor: active ? colors.background : "transparent" },
              ]}
            >
              <Text
                style={[
                  styles.modeTabLabel,
                  { color: active ? colors.primary : colors.mutedForeground },
                ]}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {mode === "ai" ? (
        <Panel style={styles.aiPanel}>
          <View style={styles.sectionHeading}>
            <View
              style={[styles.sectionIcon, { backgroundColor: colors.accent }]}
            >
              <Icon name="zap" size={17} color={colors.primary} />
            </View>
            <SectionTitle title="اكتبها بالذكاء الاصطناعي" />
          </View>
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            أدخل فكرة بسيطة، وسيُنشئ لك مسودة عربية قابلة للتعديل.
          </Text>
          <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
            فكرة المنشور
          </Text>
          <TextInput
            value={idea}
            onChangeText={(value) => {
              setIdea(value);
              setHasUnsavedChanges(true);
            }}
            placeholder="مثال: عرض نهاية الأسبوع على منتجاتنا الجديدة"
            placeholderTextColor={colors.mutedForeground}
            style={[
              styles.input,
              {
                backgroundColor: colors.background,
                borderColor: colors.controlBorder,
                color: colors.foreground,
              },
            ]}
            textAlign="right"
            accessibilityLabel="فكرة المنشور"
          />
          <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
            سياق إضافي{" "}
            <Text style={{ color: colors.mutedForeground, fontWeight: "400" }}>
              (اختياري)
            </Text>
          </Text>
          <TextInput
            value={businessContext}
            onChangeText={(value) => {
              setBusinessContext(value);
              setHasUnsavedChanges(true);
            }}
            placeholder="معلومة اختيارية عن النشاط أو العرض"
            placeholderTextColor={colors.mutedForeground}
            style={[
              styles.input,
              {
                backgroundColor: colors.background,
                borderColor: colors.controlBorder,
                color: colors.foreground,
              },
            ]}
            textAlign="right"
            accessibilityLabel="معلومات إضافية عن النشاط"
          />
          <View style={styles.optionHeading}>
            <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
              نبرة الكتابة
            </Text>
            <Text
              style={[styles.optionHint, { color: colors.mutedForeground }]}
            >
              كيف يبدو أسلوب المنشور؟
            </Text>
          </View>
          <View style={styles.channelChips}>
            {(
              [
                ["friendly", "ودودة"],
                ["professional", "احترافية"],
                ["promotional", "تسويقية"],
                ["concise", "مختصرة"],
              ] as const
            ).map(([value, label]) => {
              const active = tone === value;
              return (
                <Pressable
                  key={value}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => setTone(value)}
                  style={[
                    styles.channelChip,
                    {
                      backgroundColor: active
                        ? colors.accent
                        : colors.background,
                      borderColor: active ? colors.primary : colors.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.chipLabel,
                      {
                        color: active
                          ? colors.accentForeground
                          : colors.mutedForeground,
                      },
                    ]}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          {aiError ? (
            <View
              accessibilityRole="alert"
              style={[
                styles.aiErrorBox,
                {
                  backgroundColor: colors.secondary,
                  borderColor: colors.destructive,
                },
              ]}
            >
              <Icon name="alert-circle" size={17} color={colors.destructive} />
              <Text style={[styles.aiError, { color: colors.destructive }]}>
                {aiError}
              </Text>
            </View>
          ) : null}
          <ActionButton
            label={aiGeneration.isPending ? "جارٍ إنشاء المسودة…" : "أنشئ مسودة"}
            icon="zap"
            onPress={generateDraft}
            disabled={idea.trim().length < 3 || aiGeneration.isPending}
            busy={aiGeneration.isPending}
          />
          {idea.trim().length > 0 && idea.trim().length < 3 ? (
            <Text style={[styles.helper, { color: colors.mutedForeground }]}>
              اكتب 3 أحرف على الأقل لفكرة المنشور حتى يتفعّل الإنشاء.
            </Text>
          ) : null}
        </Panel>
      ) : null}
      <Panel style={styles.contentPanel}>
        <View style={styles.sectionHeading}>
          <View
            style={[styles.sectionIcon, { backgroundColor: colors.accent }]}
          >
            <Icon name="file-text" size={17} color={colors.primary} />
          </View>
          <SectionTitle title="محتوى المنشور" />
        </View>
        <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
          عنوان المنشور{" "}
          <Text style={{ color: colors.mutedForeground, fontWeight: "400" }}>
            (اختياري)
          </Text>
        </Text>
        <TextInput
          value={title}
          onChangeText={(value) => {
            setTitle(value);
            setHasUnsavedChanges(true);
          }}
          placeholder="عنوان اختياري"
          placeholderTextColor={colors.mutedForeground}
          accessibilityLabel="عنوان المنشور"
          style={[
            styles.input,
            {
              backgroundColor: colors.background,
              borderColor: colors.controlBorder,
              color: colors.foreground,
            },
          ]}
          textAlign="right"
          returnKeyType="next"
        />
        <View style={styles.bodyField}>
          <View style={styles.bodyFieldHeading}>
            <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
              نص المنشور
            </Text>
            <Text
              accessibilityLiveRegion="polite"
              style={[
                styles.characterCount,
                {
                  color:
                    selected.includes("instagram") && body.length > 2200
                      ? colors.destructive
                      : selected.includes("instagram") && body.length >= 2000
                        ? colors.warning
                        : colors.mutedForeground,
                },
              ]}
            >
              {selected.includes("instagram")
                ? `${formatArabicNumber(body.length)} / ${formatArabicNumber(2200)} حرف`
                : `${formatArabicNumber(body.length)} حرف`}
            </Text>
          </View>
          <TextInput
            value={body}
            onChangeText={(value) => {
              setBody(value);
              setHasUnsavedChanges(true);
            }}
            placeholder="اكتب فكرة منشورك هنا..."
            placeholderTextColor={colors.mutedForeground}
            accessibilityLabel="نص المنشور"
            multiline
            textAlignVertical="top"
            style={[
              styles.bodyInput,
              {
                backgroundColor: colors.background,
                borderColor: colors.controlBorder,
                color: colors.foreground,
              },
            ]}
            textAlign="right"
            testID="post-body-input"
          />
          {selected.includes("instagram") && body.length > 2200 ? (
            <Text
              accessibilityRole="alert"
              style={[styles.mediaError, { color: colors.destructive }]}
            >
              تجاوز النص حد إنستغرام المسموح ({formatArabicNumber(2200)} حرف).
              اختصر النص قبل النشر على إنستغرام.
            </Text>
          ) : null}
          {body.trim().length >= 10 ? (
            <View style={styles.refineStrip}>
              <View style={styles.refineHeader}>
                <Icon name="sparkles" size={14} color={colors.primary} />
                <Text
                  style={[
                    styles.refineTitle,
                    { color: colors.mutedForeground },
                  ]}
                >
                  تحسين سريع للنص
                </Text>
              </View>
              <View style={styles.refineChips}>
                {(
                  [
                    ["shorten", "تقصير"],
                    ["promotional", "نبرة تسويقية"],
                    ["add_cta", "إضافة دعوة للشراء"],
                  ] as const
                ).map(([action, label]) => {
                  const busy = refiningAction === action;
                  return (
                    <Pressable
                      key={action}
                      accessibilityRole="button"
                      accessibilityLabel={`تحسين النص: ${label}`}
                      hitSlop={6}
                      accessibilityState={{
                        disabled: aiGeneration.isPending,
                        busy,
                      }}
                      disabled={aiGeneration.isPending}
                      onPress={() => void refineDraft(action)}
                      style={({ pressed }) => [
                        styles.refineChip,
                        {
                          backgroundColor: colors.secondary,
                          borderColor: busy ? colors.primary : colors.border,
                          opacity:
                            aiGeneration.isPending && !busy
                              ? 0.55
                              : pressed
                                ? 0.78
                                : 1,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.refineChipLabel,
                          { color: busy ? colors.primary : colors.foreground },
                        ]}
                      >
                        {busy ? "جارٍ التحسين…" : label}
                      </Text>
                    </Pressable>
                  );
                })}
                {previousBodyBeforeRefine !== null ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="التراجع عن آخر تحسين"
                    hitSlop={6}
                    disabled={aiGeneration.isPending}
                    onPress={() => {
                      setBody(previousBodyBeforeRefine);
                      setPreviousBodyBeforeRefine(null);
                    }}
                    style={({ pressed }) => [
                      styles.refineChip,
                      {
                        backgroundColor: colors.background,
                        borderColor: colors.controlBorder,
                        opacity: pressed ? 0.76 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.refineChipLabel,
                        { color: colors.primary },
                      ]}
                    >
                      تراجع
                    </Text>
                  </Pressable>
                ) : null}
              </View>
              {mode === "manual" && aiError ? (
                <Text
                  accessibilityRole="alert"
                  style={[styles.mediaError, { color: colors.destructive }]}
                >
                  {aiError}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>
        <View style={styles.channelsHeading}>
          <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
            القنوات المستهدفة
          </Text>
          <View
            style={[styles.selectionBadge, { backgroundColor: colors.accent }]}
          >
            <Text
              style={[
                styles.selectionBadgeText,
                { color: colors.accentForeground },
              ]}
            >
              {formatArabicNumber(selected.length)} محددة
            </Text>
          </View>
        </View>
        {publishingUnavailable ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="اربط حسابًا للنشر"
            onPress={() => router.push("/(tabs)/more/accounts")}
            style={({ pressed }) => [
              styles.connectNotice,
              {
                backgroundColor: colors.secondary,
                borderColor: colors.controlBorder,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <Icon name="link-2" size={17} color={colors.primary} />
            <View style={styles.connectNoticeCopy}>
              <Text
                style={[
                  styles.connectNoticeTitle,
                  { color: colors.foreground },
                ]}
              >
                اربط حسابًا لتتمكن من النشر
              </Text>
              <Text
                style={[
                  styles.connectNoticeBody,
                  { color: colors.mutedForeground },
                ]}
              >
                لا يوجد حساب فيسبوك أو إنستغرام مفوَّض. يمكنك الحفظ كمسودة الآن،
                والنشر بعد الربط.
              </Text>
            </View>
            <Icon name="chevron-left" size={17} color={colors.primary} />
          </Pressable>
        ) : null}
        <View style={styles.channelChips}>
          {channelOptions.map((channel) => {
            const active = selected.includes(channel.key);
            return (
              <Pressable
                key={channel.key}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => toggleChannel(channel.key)}
                style={[
                  styles.channelChip,
                  {
                    backgroundColor: active ? colors.accent : colors.background,
                    borderColor: active ? colors.primary : colors.border,
                  },
                ]}
              >
                <Icon
                  name={channel.icon}
                  size={15}
                  color={
                    active ? colors.accentForeground : colors.mutedForeground
                  }
                />
                <Text
                  style={[
                    styles.chipLabel,
                    {
                      color: active
                        ? colors.accentForeground
                        : colors.mutedForeground,
                    },
                  ]}
                >
                  {channel.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <View style={styles.mediaSection}>
          <View style={styles.channelsHeading}>
            <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
              الوسائط
            </Text>
            <Text
              style={[styles.optionHint, { color: colors.mutedForeground }]}
            >
              {formatArabicNumber(media.length)} /{" "}
              {formatArabicNumber(MEDIA_ATTACHMENT_LIMIT)}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="اختيار صور أو فيديو"
            disabled={mediaUploading || media.length >= MEDIA_ATTACHMENT_LIMIT}
            onPress={addMedia}
            style={({ pressed }) => [
              styles.addMediaButton,
              {
                borderColor: colors.controlBorder,
                backgroundColor: colors.background,
                opacity: pressed || mediaUploading ? 0.65 : 1,
              },
            ]}
          >
            <Icon name="image" size={17} color={colors.primary} />
            <Text style={[styles.addMediaLabel, { color: colors.primary }]}>
              {mediaUploading ? "جارٍ رفع الوسائط…" : "إضافة صور أو فيديو"}
            </Text>
          </Pressable>
          {mediaError ? (
            <Text
              accessibilityRole="alert"
              style={[styles.mediaError, { color: colors.destructive }]}
            >
              {mediaError}
            </Text>
          ) : null}
          {media.length ? (
            <View style={styles.mediaList}>
              {media.map((item) => (
                <View key={item.id} style={styles.mediaPreview}>
                  {item.mediaType === "image" ? (
                    <Image
                      source={{ uri: item.url }}
                      contentFit="cover"
                      style={styles.mediaImage}
                    />
                  ) : (
                    <View
                      style={[
                        styles.mediaPlaceholder,
                        { backgroundColor: colors.accent },
                      ]}
                    >
                      <Icon
                        name="play"
                        size={20}
                        color={colors.accentForeground}
                      />
                      <Text
                        style={[
                          styles.mediaTypeLabel,
                          { color: colors.accentForeground },
                        ]}
                      >
                        فيديو
                      </Text>
                    </View>
                  )}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="إزالة الوسيط"
                    onPress={() => removeMedia(item.id)}
                    hitSlop={10}
                    style={[
                      styles.removeMediaButton,
                      { backgroundColor: colors.background },
                    ]}
                  >
                    <Icon name="x" size={14} color={colors.foreground} />
                  </Pressable>
                </View>
              ))}
            </View>
          ) : null}
        </View>
        <View style={styles.scheduleSection}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: scheduleOpen }}
            onPress={() => {
              setHasUnsavedChanges(true);
              setScheduleOpen((open) => !open);
              setScheduleError("");
            }}
            style={[
              styles.scheduleToggle,
              {
                backgroundColor: scheduleOpen
                  ? colors.accent
                  : colors.background,
                borderColor: scheduleOpen ? colors.primary : colors.border,
              },
            ]}
          >
            <Icon
              name="clock"
              size={16}
              color={
                scheduleOpen ? colors.accentForeground : colors.mutedForeground
              }
            />
            <Text
              style={[
                styles.chipLabel,
                {
                  color: scheduleOpen
                    ? colors.accentForeground
                    : colors.foreground,
                },
              ]}
            >
              جدولة النشر
            </Text>
            <Icon
              name={scheduleOpen ? "chevron-up" : "chevron-down"}
              size={15}
              color={colors.mutedForeground}
            />
          </Pressable>
          {scheduleOpen ? (
            <View style={styles.scheduleBody}>
              <View style={styles.channelChips}>
                {(
                  [
                    ["بعد ساعة", () => new Date(Date.now() + 60 * 60 * 1000)],
                    [
                      "اليوم 8:00 م",
                      () => {
                        const at = new Date();
                        at.setHours(20, 0, 0, 0);
                        if (at.getTime() <= Date.now())
                          at.setDate(at.getDate() + 1);
                        return at;
                      },
                    ],
                    [
                      "غدًا 9:00 ص",
                      () => {
                        const at = new Date();
                        at.setDate(at.getDate() + 1);
                        at.setHours(9, 0, 0, 0);
                        return at;
                      },
                    ],
                  ] as const
                ).map(([label, preset]) => (
                  <Pressable
                    key={label}
                    accessibilityRole="button"
                    onPress={() => applySchedulePreset(preset())}
                    style={[
                      styles.channelChip,
                      {
                        backgroundColor: colors.background,
                        borderColor: colors.controlBorder,
                      },
                    ]}
                  >
                    <Text style={[styles.chipLabel, { color: colors.primary }]}>
                      {label}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <View style={styles.scheduleFields}>
                <View style={styles.scheduleField}>
                  <Text
                    style={[styles.fieldLabel, { color: colors.foreground }]}
                  >
                    التاريخ
                  </Text>
                  <TextInput
                    value={scheduleDate}
                    onChangeText={(value) => {
                      setHasUnsavedChanges(true);
                      setScheduleDate(value);
                      setScheduleError("");
                    }}
                    placeholder="مثال: 2026-12-05"
                    placeholderTextColor={colors.mutedForeground}
                    autoCapitalize="none"
                    keyboardType={
                      Platform.OS === "web"
                        ? "default"
                        : "numbers-and-punctuation"
                    }
                    returnKeyType="next"
                    accessibilityLabel="تاريخ النشر المجدول"
                    style={[
                      styles.input,
                      styles.scheduleInput,
                      {
                        backgroundColor: colors.background,
                        borderColor: colors.controlBorder,
                        color: colors.foreground,
                      },
                    ]}
                    textAlign="right"
                  />
                </View>
                <View style={styles.scheduleField}>
                  <Text
                    style={[styles.fieldLabel, { color: colors.foreground }]}
                  >
                    الوقت
                  </Text>
                  <TextInput
                    value={scheduleTime}
                    onChangeText={(value) => {
                      setHasUnsavedChanges(true);
                      setScheduleTime(value);
                      setScheduleError("");
                    }}
                    placeholder="مثال: 20:00"
                    placeholderTextColor={colors.mutedForeground}
                    autoCapitalize="none"
                    keyboardType={
                      Platform.OS === "web" ? "default" : "number-pad"
                    }
                    returnKeyType="done"
                    accessibilityLabel="وقت النشر المجدول"
                    style={[
                      styles.input,
                      styles.scheduleInput,
                      {
                        backgroundColor: colors.background,
                        borderColor: colors.controlBorder,
                        color: colors.foreground,
                      },
                    ]}
                    textAlign="right"
                  />
                </View>
              </View>
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                الوقت بتوقيت جهازك الحالي. سيُنشر المنشور تلقائيًا عند مرور
                الموعد.
              </Text>
              {scheduleError ? (
                <Text
                  accessibilityRole="alert"
                  style={[styles.mediaError, { color: colors.destructive }]}
                >
                  {scheduleError}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>
        {draftSaveStatus !== "idle" ? (
          <Text
            accessibilityLiveRegion="polite"
            style={[
              styles.draftSaveStatus,
              {
                color:
                  draftSaveStatus === "error"
                    ? colors.destructive
                    : colors.mutedForeground,
              },
            ]}
          >
            {draftSaveStatus === "saving"
              ? "جارٍ حفظ التغييرات على هذا الجهاز…"
              : draftSaveStatus === "saved"
                ? "تم حفظ التغييرات تلقائيًا على هذا الجهاز"
                : "تعذّر حفظ نسخة تلقائية. انسخ النص قبل مغادرة الصفحة."}
          </Text>
        ) : null}
        <View style={styles.formActions}>
          <ActionButton
            label={saving ? "جارٍ الحفظ…" : "حفظ كمسودة"}
            icon="save"
            secondary
            onPress={() => submit("draft")}
            disabled={!body.trim() || saving || mediaUploading}
            busy={saving}
          />
          <ActionButton
            label={saving ? "جارٍ الحفظ…" : "إرسال للمراجعة"}
            icon="check"
            secondary={scheduleOpen}
            onPress={() => submit("review")}
            disabled={
              !body.trim() ||
              saving ||
              mediaUploading ||
              publishingUnavailable ||
              instagramTextTooLong
            }
            busy={saving}
          />
          <ActionButton
            label={
              saving
                ? "جارٍ الحفظ…"
                : scheduleOpen
                  ? "تأكيد الجدولة"
                  : "اختيار موعد للجدولة"
            }
            icon="clock"
            secondary={!scheduleOpen}
            onPress={() => {
              if (!scheduleOpen) {
                setHasUnsavedChanges(true);
                setScheduleOpen(true);
                setScheduleError("");
                return;
              }
              void submit("scheduled");
            }}
            disabled={
              !body.trim() ||
              saving ||
              mediaUploading ||
              publishingUnavailable ||
              (scheduleOpen && instagramTextTooLong)
            }
            busy={saving}
          />
        </View>
        <View
          style={[styles.disclaimerBox, { backgroundColor: colors.secondary }]}
        >
          <Icon name="info" size={15} color={colors.mutedForeground} />
          <Text style={[styles.disclaimer, { color: colors.mutedForeground }]}>
            تُحفظ المسودات على هذا الجهاز. النشر إلى المنصات غير متاح قبل اكتمال
            الربط والتفويض.
          </Text>
        </View>
      </Panel>
    </KeyboardAwareScrollViewCompat>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  aiPanel: { gap: 12 },
  contentPanel: { gap: 13 },
  content: { flexGrow: 1, paddingHorizontal: 18, gap: 18 },
  modeTabs: { flexDirection: "row", gap: 4, padding: 4, borderRadius: 13 },
  modeTab: {
    flex: 1,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    paddingHorizontal: 8,
  },
  modeTabLabel: { fontSize: 14, fontWeight: "800", textAlign: "center" },
  closeButton: {
    width: 44,
    height: 44,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  restoredBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  restoredText: {
    flex: 1,
    fontSize: 14,
    fontWeight: "600",
    textAlign: "right",
  },
  restoredClear: { fontSize: 14, fontWeight: "800" },
  sectionHeading: { flexDirection: "row", alignItems: "center", gap: 9 },
  sectionIcon: {
    width: 35,
    height: 35,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 13,
    fontSize: 14,
  },
  bodyField: { gap: 7 },
  bodyFieldHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  bodyInput: {
    minHeight: 175,
    borderWidth: 1,
    borderRadius: 15,
    padding: 14,
    fontSize: 15,
    lineHeight: 24,
  },
  refineStrip: { gap: 7, marginTop: 2 },
  refineHeader: { flexDirection: "row", alignItems: "center", gap: 5 },
  refineTitle: { fontSize: 12, fontWeight: "700", textAlign: "right" },
  refineChips: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  refineChip: {
    minHeight: 36,
    justifyContent: "center",
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  refineChipLabel: { fontSize: 12, fontWeight: "700" },
  fieldLabel: {
    fontSize: 14,
    fontWeight: "800",
    textAlign: "right",
    marginTop: 2,
  },
  optionHeading: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    marginTop: 2,
  },
  optionHint: { fontSize: 13, textAlign: "right" },
  characterCount: { fontSize: 12, textAlign: "right" },
  channelsHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  mediaSection: { gap: 9 },
  addMediaButton: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderWidth: 1,
    borderStyle: "dashed",
    borderRadius: 12,
    paddingHorizontal: 12,
  },
  addMediaLabel: { fontSize: 14, fontWeight: "700" },
  mediaError: { fontSize: 14, textAlign: "right", lineHeight: 20 },
  mediaList: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  mediaPreview: {
    width: 82,
    height: 82,
    position: "relative",
    borderRadius: 11,
    overflow: "hidden",
  },
  mediaImage: { width: "100%", height: "100%" },
  mediaPlaceholder: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
  },
  mediaTypeLabel: { fontSize: 12, fontWeight: "700" },
  removeMediaButton: {
    position: "absolute",
    top: 4,
    right: 4,
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  selectionBadge: {
    minHeight: 26,
    justifyContent: "center",
    borderRadius: 9,
    paddingHorizontal: 8,
  },
  selectionBadgeText: { fontSize: 12, fontWeight: "700" },
  channelChips: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  channelChip: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    borderWidth: 1,
    borderRadius: 13,
    paddingHorizontal: 13,
    paddingVertical: 8,
  },
  chipLabel: { fontSize: 14, fontWeight: "700" },
  scheduleSection: { gap: 8 },
  scheduleToggle: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 13,
    paddingHorizontal: 13,
  },
  scheduleBody: { gap: 9 },
  scheduleFields: { flexDirection: "row", gap: 8 },
  scheduleField: { flex: 1, gap: 6 },
  scheduleInput: { minHeight: 44, fontSize: 14 },
  draftSaveStatus: { fontSize: 12, lineHeight: 18, textAlign: "right" },
  formActions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  connectNotice: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderRadius: 13,
    padding: 12,
  },
  connectNoticeCopy: { flex: 1, gap: 3 },
  connectNoticeTitle: { fontSize: 14, fontWeight: "800", textAlign: "right" },
  connectNoticeBody: { fontSize: 12, lineHeight: 19, textAlign: "right" },
  disclaimerBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    borderRadius: 12,
    padding: 11,
  },
  disclaimer: { flex: 1, fontSize: 13, textAlign: "right", lineHeight: 20 },
  helper: { fontSize: 14, lineHeight: 20, textAlign: "right" },
  aiErrorBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
  },
  aiError: { flex: 1, fontSize: 14, lineHeight: 20, textAlign: "right" },
});
