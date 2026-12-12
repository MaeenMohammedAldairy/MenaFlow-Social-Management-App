import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  useWindowDimensions,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  decideWhatsAppContentAssociation,
  decideWhatsAppContentAssociationsBatch,
  listWhatsAppLinkReviews,
  undoWhatsAppContentAssociation,
  updateWhatsAppBundleMembers,
  updateWhatsAppGroupLinkAutomation,
  type WhatsAppContentAssociationInput,
  type WhatsAppLinkReviewItem,
  type WhatsAppMessage,
} from "@workspace/api-client-react";
import { AppAlert } from "@/components/AppFeedback";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { AppSwitch, EmptyState, StatusPill } from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import { formatArabicNumber, formatArabicRelativeTime } from "@/lib/formatting";
import {
  canConvertWhatsAppMessageGroup,
  groupWhatsAppMessages,
  sortDisplayedWhatsAppMessageGroupsByRecency,
  type DisplayedWhatsAppMessageGroup,
} from "@/lib/source-message-groups";
import { formatUserErrorMessage } from "@/lib/user-error-message";
import {
  absoluteLinkReviewMediaUrl,
  groupProductReviews,
  buildAcceptLinkDecisions,
  describeLinkReviewBatchOutcome,
  describeLinkReviewMergeNotice,
  formatSenderIdentity,
  isUndoWindowOpen,
  linkAutomationDescriptionAr,
  linkAutomationLabelAr,
  linkEvidenceChips,
  runLinkReviewDecisionBatches,
  undirectedMessagePairKey,
  undoSecondsRemaining,
  type LinkAutomationMode,
} from "@/lib/whatsapp-link-review-copy";
import {
  WhatsAppMessageGroupCard,
  type InlineSuggestionDecisionInput,
  type LightboxMediaItem,
  LinkEvidence,
  confirmLinkRejection,
} from "./WhatsAppMessageGroupCard";
import {
  WhatsAppMediaLightbox,
  type WhatsAppLightboxState,
} from "./WhatsAppMediaLightbox";
import { WhatsAppGroupSettingsPanel } from "./WhatsAppGroupSettingsPanel";
import { messageDays, messageDayLabel } from "@/lib/whatsapp-message-days";
import { workspaceStyles as styles } from "./whatsapp-group-workspace-styles";

export type GroupMessagesFilter =
  | "all"
  | "actionable"
  | "media"
  | "image"
  | "video"
  | "album"
  | "text"
  | "processing"
  | "processed"
  | "issues"
  | "offers"
  | "unlinked"
  | "text_only"
  | "extracted"
  | "unanalyzed"
  | "failed"
  | "paused"
  | "waiting";
export type MessageRange = { from?: string; until?: string; senderId?: string };
export type HistoryImport = {
  days: 1 | 3 | 7 | 30;
  limit: number;
  media: boolean;
  automation: boolean;
};

export type WorkspaceViewMode =
  GroupMessagesFilter | "links_pending" | "links_accepted" | "links_dismissed";

export type GroupMessagesSenderFilter = "all" | "merchant" | "customer";

export type GroupMessagesInlineNotice = {
  id?: number;
  tone: "info" | "success" | "warning" | "error";
  message: string;
  actionLabel?: string;
  onAction?: () => void;
};

export type SwitchableWhatsAppGroup = {
  groupId?: string;
  groupJid: string;
  groupName: string;
  savedMessageCount: number;
  actionableMessageCount: number;
  status: string;
  linkAutomation?: LinkAutomationMode;
  productAutoExtract?: boolean;
  importedCount?: number;
  startedAt?: string | null;
};

type LinkReviewTabStatus = "pending" | "accepted" | "dismissed";

type UndoState =
  | {
      kind: "link";
      pairs: Array<{ firstMessageId: string; secondMessageId: string }>;
      acceptedAtMs: number;
    }
  | {
      kind: "member";
      bundleId: string;
      messageIds: string[];
      acceptedAtMs: number;
    };

function isLinkReviewView(
  mode: WorkspaceViewMode,
): mode is `links_${LinkReviewTabStatus}` {
  return (
    mode === "links_pending" ||
    mode === "links_accepted" ||
    mode === "links_dismissed"
  );
}

function linkStatusForView(mode: WorkspaceViewMode): LinkReviewTabStatus {
  if (mode === "links_accepted") return "accepted";
  if (mode === "links_dismissed") return "dismissed";
  return "pending";
}

function haptic(kind: "light" | "success" | "warning" = "light"): void {
  if (Platform.OS === "web") return;
  if (kind === "success") {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  } else if (kind === "warning") {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
  } else {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }
}

interface WhatsAppGroupWorkspaceModalProps {
  visible: boolean;
  instanceName?: string | null;
  groupJid: string | null;
  groupName: string;
  availableGroups?: SwitchableWhatsAppGroup[];
  onSelectGroup?: (group: SwitchableWhatsAppGroup) => void;
  onSelectAllGroups?: () => void;
  viewMode: WorkspaceViewMode;
  onViewModeChange: (mode: WorkspaceViewMode) => void;
  messages: WhatsAppMessage[];
  hitCount: number;
  newCount: number;
  restoreOffset: number;
  onOffset: (offset: number) => void;
  onLatest: () => void;
  range: MessageRange;
  onRangeChange: (range: MessageRange) => void;
  onImport?: (archive: HistoryImport) => void;
  onCancelSync: () => void;
  loading: boolean;
  loadingMore?: boolean;
  refreshing?: boolean;
  syncRunning?: boolean;
  error?: string | null;
  total: number;
  allTotal?: number;
  actionableTotal?: number;
  issuesTotal?: number;
  pendingLinkReviewCount?: number;
  page: number;
  hasMore: boolean;
  search: string;
  onSearchChange: (value: string) => void;
  senderFilter: GroupMessagesSenderFilter;
  onSenderFilterChange: (value: GroupMessagesSenderFilter) => void;
  notice?: GroupMessagesInlineNotice | null;
  onDismissNotice?: () => void;
  onClose: () => void;
  onRefresh: () => void;
  onShowQuota?: () => Promise<void>;
  onResync?: () => void;
  onLoadMore: () => void;
  convertingMessageIds: Record<string, boolean>;
  batchConverting?: boolean;
  associationDecisionPending: string | null;
  onAddToProductReview: (messageId: string) => void;
  onBatchAddToProductReview?: (messageIds: string[]) => Promise<void> | void;
  onOpenLinkedProducts?: (messageId: string) => void;
  onUndoAssociation: (
    firstMessageId: string,
    secondMessageId: string,
  ) => Promise<void> | void;
  onUndoAssociationPairs?: (
    pairs: ReadonlyArray<{ firstMessageId: string; secondMessageId: string }>,
    actionKey: string,
  ) => Promise<void> | void;
  onWorkflowMutated: (options?: {
    reloadMessages?: boolean;
    changedIds?: string[];
    includeSenders?: boolean;
    includeSyncStatus?: boolean;
    includeProducts?: boolean;
    notice?: GroupMessagesInlineNotice;
  }) => Promise<void> | void;
}

function MessageCalendar({
  month,
  setMonth,
  onPick,
}: {
  month: Date;
  setMonth: (month: Date) => void;
  onPick: (day: string) => void;
}) {
  const colors = useColors();
  const year = month.getFullYear(),
    index = month.getMonth();
  const first = new Date(year, index, 1).getDay();
  const count = new Date(year, index + 1, 0).getDate();
  return (
    <View style={{ gap: 4 }}>
      <View style={styles.optionRow}>
        {[-1, 0, 1].map((step) => {
          const target = new Date(year, index + step, 1);
          const disabled = target > new Date() || target.getFullYear() < 1970;
          return step === 0 ? (
            <Text key={step} style={{ color: colors.foreground }}>
              {month.toLocaleDateString("ar-EG", {
                month: "long",
                year: "numeric",
              })}
            </Text>
          ) : (
            <Pressable
              key={step}
              accessibilityRole="button"
              disabled={disabled}
              style={[
                styles.headerIconBtn,
                {
                  borderColor: colors.border,
                  opacity: disabled ? 0.4 : 1,
                },
              ]}
              accessibilityLabel={step === 1 ? "الشهر التالي" : "الشهر السابق"}
              onPress={() => setMonth(target)}
            >
              <Icon
                name={step === 1 ? "chevron-left" : "chevron-right"}
                size={18}
                color={colors.primary}
              />
            </Pressable>
          );
        })}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
        {["أحد", "إثن", "ثلا", "أرب", "خمي", "جمع", "سبت"].map((d) => (
          <Text
            key={d}
            style={{
              width: "14.28%",
              textAlign: "center",
              fontSize: 12,
              color: colors.mutedForeground,
            }}
          >
            {d}
          </Text>
        ))}
        {Array.from({ length: first + count }, (_, i) => {
          const day = i + 1 - first;
          if (day < 1) return <View key={i} style={{ width: "14.28%" }} />;
          const value = [
            year,
            String(index + 1).padStart(2, "0"),
            String(day).padStart(2, "0"),
          ].join("-");
          const disabled = !messageDays(value);
          return (
            <Pressable
              key={i}
              accessibilityLabel={value}
              accessibilityRole="button"
              disabled={disabled}
              onPress={() => onPick(value)}
              style={{
                width: "14.28%",
                minHeight: 44,
                alignItems: "center",
                justifyContent: "center",
                opacity: disabled ? 0.4 : 1,
              }}
            >
              <Text style={{ color: colors.foreground }}>
                {formatArabicNumber(day)}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function WhatsAppGroupWorkspaceModal({
  visible,
  instanceName,
  groupJid,
  groupName,
  availableGroups = [],
  onSelectGroup,
  onSelectAllGroups,
  viewMode,
  onViewModeChange,
  messages,
  hitCount,
  newCount,
  restoreOffset,
  onOffset,
  onLatest,
  range,
  onRangeChange,
  onShowQuota,
  onResync,
  onImport,
  onCancelSync,
  loading,
  loadingMore = false,
  refreshing = false,
  syncRunning = false,
  error,
  total,
  allTotal,
  actionableTotal,
  issuesTotal,
  pendingLinkReviewCount = 0,
  page,
  hasMore,
  search,
  onSearchChange,
  senderFilter,
  onSenderFilterChange,
  notice,
  onDismissNotice,
  onClose,
  onRefresh,
  onLoadMore,
  convertingMessageIds,
  batchConverting = false,
  associationDecisionPending,
  onAddToProductReview,
  onBatchAddToProductReview,
  onOpenLinkedProducts,
  onUndoAssociation,
  onUndoAssociationPairs,
  onWorkflowMutated,
}: WhatsAppGroupWorkspaceModalProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();

  const activeGroup = useMemo(
    () =>
      groupJid
        ? (availableGroups.find((entry) => entry.groupJid === groupJid) ?? null)
        : null,
    [availableGroups, groupJid],
  );
  const { width, height, fontScale } = useWindowDimensions();
  const panelTitles = {
    actions: "إجراءات المجموعة",
    groups: "المجموعات",
    settings: "إعدادات الربط والمُرسلين",
    filters: "تصفية",
    archive: "استيراد من واتساب",
    dates: "الفترة الزمنية",
    senders: "اختيار المرسل",
  };
  const [tools, setTools] = useState<keyof typeof panelTitles | null>(null);
  const [compact, setCompact] = useState(false);
  const [detailKey, setDetailKey] = useState<string | null>(null);
  const [pickingEnd, setPickingEnd] = useState<boolean | null>(null);
  const [calendar, setCalendar] = useState(() => new Date());
  const [customEnd, setCustomEnd] = useState("");
  const [sellerQuery, setSellerQuery] = useState("");
  const [sellerName, setSellerName] = useState("");
  const [customDate, setCustomDate] = useState("");
  const [dateError, setDateError] = useState(false);
  const [days, setDays] = useState<HistoryImport["days"]>(7);
  const [media, setMedia] = useState(true);
  const [automation, setAutomation] = useState(false);
  const [away, setAway] = useState(false);
  const pendingOffset = useRef(0);
  const canAutoLoad = useRef(false);
  const lastAutoCount = useRef(-1);
  const sellers = useMemo(
    () =>
      new Map(
        messages.flatMap((m) =>
          m.senderId && !m.fromMe
            ? [[m.senderId, m.senderName || m.senderId] as const]
            : [],
        ),
      ),
    [messages],
  );
  useEffect(() => {
    setTools(null);
    setAutomation(false);
    setMedia(true);
    setDateError(false);
    setCustomDate("");
    setCustomEnd("");
    setSellerName("");
    setSellerQuery("");
  }, [groupJid, visible]);
  useEffect(() => {
    pendingOffset.current = restoreOffset;
    canAutoLoad.current = false;
    lastAutoCount.current = -1;
    setAway(restoreOffset > 300);
  }, [visible, groupJid, restoreOffset, range, viewMode, senderFilter, search]);
  const activeGroupId = activeGroup?.groupId ?? null;
  const activeGroupAutomation: LinkAutomationMode =
    activeGroup?.linkAutomation ?? "auto";
  const [localAutomationByGroupId, setLocalAutomationByGroupId] = useState<
    Record<string, LinkAutomationMode>
  >({});
  const effectiveAutomation: LinkAutomationMode =
    (activeGroupId && localAutomationByGroupId[activeGroupId]) ||
    activeGroupAutomation;
  const isManualMode = Boolean(
    activeGroupId && effectiveAutomation === "manual",
  );

  const [automationSaving, setAutomationSaving] = useState(false);

  // Selection state (shared across message batch convert & link-review batch actions)
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedMessageIds, setSelectedMessageIds] = useState<
    Record<string, boolean>
  >({});
  const [selectedLinkIds, setSelectedLinkIds] = useState<Record<string, true>>(
    {},
  );

  // Embedded lightbox overlay (never nested <Modal>)
  const [lightbox, setLightbox] = useState<WhatsAppLightboxState | null>(null);

  // Hydrated pending link suggestions (used inline inside message cards AND in `links_pending` view)
  const [pendingItems, setPendingItems] = useState<WhatsAppLinkReviewItem[]>(
    [],
  );
  const [pendingCursor, setPendingCursor] = useState<string | null>(null);
  const [pendingLoading, setPendingLoading] = useState(false);
  const [pendingError, setPendingError] = useState<string | null>(null);
  const [summaryPendingTotal, setSummaryPendingTotal] = useState<number | null>(
    null,
  );
  const [autoUndone24h, setAutoUndone24h] = useState(0);

  // History link review slices (`links_accepted` / `links_dismissed`)
  const [historyItems, setHistoryItems] = useState<WhatsAppLinkReviewItem[]>(
    [],
  );
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [loadingMoreLinks, setLoadingMoreLinks] = useState(false);

  // Per-photo unchecked checkboxes on dedicated `links_pending` cards
  const [uncheckedReviewPhotos, setUncheckedReviewPhotos] = useState<
    Record<string, Record<string, true>>
  >({});

  // Local action feedback & busy keys
  const [localDecisionPending, setLocalDecisionPending] = useState<
    string | null
  >(null);
  const [bundleMemberPendingKey, setBundleMemberPendingKey] = useState<
    string | null
  >(null);
  const [localNotice, setLocalNotice] =
    useState<GroupMessagesInlineNotice | null>(null);
  const [undoState, setUndoState] = useState<UndoState | null>(null);
  const [undoNowMs, setUndoNowMs] = useState(() => Date.now());

  const messageListRef = useRef<FlatList<DisplayedWhatsAppMessageGroup> | null>(
    null,
  );
  const pendingReqRef = useRef(0);
  const historyReqRef = useRef(0);

  const effectiveDecisionPending =
    localDecisionPending ?? associationDecisionPending;
  const activeNotice = localNotice ?? notice ?? null;

  // Clear local automation override once sync status propagates the new mode
  useEffect(() => {
    if (!activeGroupId) return;
    setLocalAutomationByGroupId((current) => {
      if (current[activeGroupId] === activeGroupAutomation) {
        const next = { ...current };
        delete next[activeGroupId];
        return next;
      }
      return current;
    });
  }, [activeGroupAutomation, activeGroupId]);

  // Auto-dismiss local toast notices after 4s
  useEffect(() => {
    if (!localNotice) return;
    const timer = setTimeout(() => setLocalNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [localNotice]);

  // Reset transient overlays when closed
  useEffect(() => {
    if (!visible) {
      setTools(null);
      setSelectionMode(false);
      setSelectedMessageIds({});
      setSelectedLinkIds({});
      setLightbox(null);
      setLocalNotice(null);
    }
  }, [visible]);

  // Clear selection when switching group or view mode
  useEffect(() => {
    setSelectionMode(false);
    setSelectedMessageIds({});
    setSelectedLinkIds({});
    setDetailKey(null);
  }, [groupJid, viewMode, range, senderFilter, search]);

  // Reset scope-local drawer and pending total when switching groups
  useEffect(() => {
    setSummaryPendingTotal(null);
  }, [activeGroupId]);

  // 5-second countdown timer for the Undo banner
  useEffect(() => {
    if (!undoState) return;
    setUndoNowMs(Date.now());
    const interval = setInterval(() => {
      const now = Date.now();
      setUndoNowMs(now);
      if (!isUndoWindowOpen(undoState.acceptedAtMs, now)) {
        setUndoState(null);
      }
    }, 250);
    return () => clearInterval(interval);
  }, [undoState]);

  const loadPendingReviews = useCallback(
    async (options?: {
      append?: boolean;
      cursor?: string | null;
      silent?: boolean;
    }) => {
      if (!visible) return;
      if (activeGroupId && effectiveAutomation === "manual") {
        setPendingItems([]);
        setPendingCursor(null);
        setPendingError(null);
        setPendingLoading(false);
        return;
      }
      const reqId = ++pendingReqRef.current;
      const append = Boolean(options?.append && options.cursor);
      if (append) setLoadingMoreLinks(true);
      else if (!options?.silent) setPendingLoading(true);
      if (!append) setPendingError(null);
      try {
        const res = await listWhatsAppLinkReviews({
          status: "pending",
          limit: 40,
          ...(activeGroupId ? { groupId: activeGroupId } : {}),
          ...(append && options?.cursor ? { cursor: options.cursor } : {}),
        });
        if (reqId !== pendingReqRef.current) return;
        setPendingItems((curr) =>
          append
            ? [
                ...curr,
                ...res.items.filter(
                  (item) => !curr.some((existing) => existing.id === item.id),
                ),
              ]
            : res.items,
        );
        setPendingCursor(res.nextCursor ?? null);
        setSummaryPendingTotal(res.summary.pendingCount);
        setAutoUndone24h(res.summary.autoLinksUndoneWithin24h);
      } catch (err) {
        if (reqId !== pendingReqRef.current) return;
        setPendingError(
          formatUserErrorMessage(err, "تعذر تحميل اقتراحات الربط حالياً."),
        );
      } finally {
        if (reqId === pendingReqRef.current) {
          setPendingLoading(false);
          setLoadingMoreLinks(false);
        }
      }
    },
    [activeGroupId, effectiveAutomation, visible],
  );

  const loadHistoryReviews = useCallback(
    async (
      status: "accepted" | "dismissed",
      options?: { append?: boolean; cursor?: string | null; silent?: boolean },
    ) => {
      if (!visible) return;
      const reqId = ++historyReqRef.current;
      const append = Boolean(options?.append && options.cursor);
      if (append) setLoadingMoreLinks(true);
      else if (!options?.silent) setHistoryLoading(true);
      if (!append) setHistoryError(null);
      try {
        const res = await listWhatsAppLinkReviews({
          status,
          limit: 40,
          ...(activeGroupId ? { groupId: activeGroupId } : {}),
          ...(append && options?.cursor ? { cursor: options.cursor } : {}),
        });
        if (reqId !== historyReqRef.current) return;
        setHistoryItems((curr) =>
          append
            ? [
                ...curr,
                ...res.items.filter(
                  (item) => !curr.some((existing) => existing.id === item.id),
                ),
              ]
            : res.items,
        );
        setHistoryCursor(res.nextCursor ?? null);
        setSummaryPendingTotal(res.summary.pendingCount);
        setAutoUndone24h(res.summary.autoLinksUndoneWithin24h);
      } catch (err) {
        if (reqId !== historyReqRef.current) return;
        setHistoryError(
          formatUserErrorMessage(err, "تعذر تحميل سجل الروابط حالياً."),
        );
      } finally {
        if (reqId === historyReqRef.current) {
          setHistoryLoading(false);
          setLoadingMoreLinks(false);
        }
      }
    },
    [activeGroupId, visible],
  );

  // Keep pending link suggestions hydrated whenever the unified screen opens or switches group
  useEffect(() => {
    if (!visible) return;
    void loadPendingReviews();
  }, [visible, activeGroupId, effectiveAutomation, loadPendingReviews]);

  // Load accepted/dismissed slices when those chips are selected
  useEffect(() => {
    if (!visible) return;
    if (viewMode === "links_accepted") {
      void loadHistoryReviews("accepted");
    } else if (viewMode === "links_dismissed") {
      void loadHistoryReviews("dismissed");
    }
  }, [visible, viewMode, activeGroupId, loadHistoryReviews]);

  const groupedMessages = useMemo(
    () =>
      sortDisplayedWhatsAppMessageGroupsByRecency(
        groupWhatsAppMessages(messages),
      ),
    [messages],
  );

  // Hydrated lookup map keyed by canonical undirected pair key (A<->B)
  const hydratedLinkReviewsByPair = useMemo(() => {
    const map = new Map<string, WhatsAppLinkReviewItem>();
    for (const item of pendingItems) {
      const candidateId =
        item.candidateMessage?.id ?? item.candidateMessageIds[0];
      if (!candidateId) continue;
      map.set(
        undirectedMessagePairKey(item.sourceMessage.id, candidateId),
        item,
      );
    }
    return map;
  }, [pendingItems]);

  const pendingBadgeCount = useMemo(() => {
    if (isManualMode) return 0;
    if (activeGroupId) {
      return summaryPendingTotal ?? pendingItems.length;
    }
    return summaryPendingTotal ?? pendingLinkReviewCount;
  }, [
    activeGroupId,
    isManualMode,
    pendingItems.length,
    pendingLinkReviewCount,
    summaryPendingTotal,
  ]);

  const convertibleMessageIds = useMemo(
    () =>
      groupedMessages
        .filter((group) => canConvertWhatsAppMessageGroup(group))
        .map((group) => {
          const anchor =
            group.messages.find((m) =>
              Boolean(m.textBody?.trim() || m.caption?.trim()),
            ) ?? group.messages[0];
          return anchor?.id ?? null;
        })
        .filter((id): id is string => Boolean(id)),
    [groupedMessages],
  );

  const selectedMessageIdList = useMemo(
    () => convertibleMessageIds.filter((id) => selectedMessageIds[id]),
    [convertibleMessageIds, selectedMessageIds],
  );

  const selectedLinkIdList = useMemo(
    () =>
      pendingItems
        .filter((item) => Boolean(selectedLinkIds[item.id]))
        .map((item) => item.id),
    [pendingItems, selectedLinkIds],
  );

  const inLinkView = isLinkReviewView(viewMode);
  const currentLinkStatus = linkStatusForView(viewMode);

  const showToast = useCallback(
    (
      tone: GroupMessagesInlineNotice["tone"],
      message: string,
      actionLabel?: string,
      onAction?: () => void,
    ) => {
      setLocalNotice({ id: Date.now(), tone, message, actionLabel, onAction });
    },
    [],
  );

  const refreshActiveReviewsSilently = useCallback(async () => {
    await loadPendingReviews({ silent: true });
    if (viewMode === "links_accepted") {
      await loadHistoryReviews("accepted", { silent: true });
    } else if (viewMode === "links_dismissed") {
      await loadHistoryReviews("dismissed", { silent: true });
    }
  }, [loadHistoryReviews, loadPendingReviews, viewMode]);

  const handleApplyLinkDecisions = useCallback(
    async (
      targets: Array<{
        sourceMessageId: string;
        candidateMessageId: string;
        checkedPhotoIds?: string[];
        candidatePhotoIds?: string[];
        hydratedItem?: WhatsAppLinkReviewItem | null;
      }>,
      decision: "accepted" | "dismissed" | "rejected",
      busyKey: string,
    ) => {
      if (targets.length === 0 || effectiveDecisionPending) return;
      setLocalDecisionPending(busyKey);
      const removedPairKeys = new Set<string>();
      const acceptedPairs: Array<{
        firstMessageId: string;
        secondMessageId: string;
      }> = [];
      const excludedByBundleId = new Map<string, Set<string>>();
      // Per-pair feedback so a single-target accept reports its own failure and
      // never inflates the "saved" count with decisions that belonged to no item.
      const pendingItemKeys = new Set(
        pendingItems
          .map((item) => {
            const candidateId =
              item.candidateMessage?.id ?? item.candidateMessageIds[0];
            return candidateId
              ? undirectedMessagePairKey(item.sourceMessage.id, candidateId)
              : null;
          })
          .filter((key): key is string => Boolean(key)),
      );
      let failedDecisionCount = 0;
      let appliedDecisionCount = 0;
      // How many other product cards this action folded into the surviving ones.
      let mergedCardsByThisAction = 0;

      try {
        const isTargetConfirmedAlbum = (
          item?: WhatsAppLinkReviewItem | null,
        ): boolean => {
          const rawAlbumId = item?.evidence?.candidateMediaGroupId;
          if (rawAlbumId === undefined) return true;
          return typeof rawAlbumId === "string" && rawAlbumId.trim().length > 0;
        };

        if (targets.length === 1) {
          const target = targets[0];
          const pairKey = undirectedMessagePairKey(
            target.sourceMessageId,
            target.candidateMessageId,
          );
          const candidatePhotoIds =
            target.candidatePhotoIds ??
            (target.hydratedItem &&
            target.hydratedItem.candidateMessageIds.length > 0
              ? target.hydratedItem.candidateMessageIds
              : [
                  ...new Set(
                    (target.hydratedItem?.candidateMessage?.media ?? []).map(
                      (m) => m.messageId,
                    ),
                  ),
                ]);
          const acceptPlan =
            decision === "accepted"
              ? buildAcceptLinkDecisions({
                  sourceMessageId: target.sourceMessageId,
                  candidateMessageId: target.candidateMessageId,
                  candidateMessageIds: candidatePhotoIds,
                  checkedMessageIds: target.checkedPhotoIds,
                  isConfirmedAlbum: isTargetConfirmedAlbum(target.hydratedItem),
                })
              : null;
          const excluded = acceptPlan?.excludedMessageIds ?? [];
          const decisions: WhatsAppContentAssociationInput[] = acceptPlan
            ? acceptPlan.decisions
            : [
                {
                  firstMessageId: target.sourceMessageId,
                  secondMessageId: target.candidateMessageId,
                  decision,
                },
              ];

          if (decisions.length === 0) {
            showToast("warning", "اختر صورة واحدة على الأقل للربط.");
            return;
          }

          const first = decisions[0];
          const firstResult = await decideWhatsAppContentAssociation(first);
          removedPairKeys.add(pairKey);
          if (decision === "accepted") {
            acceptedPairs.push({
              firstMessageId: first.firstMessageId,
              secondMessageId: first.secondMessageId,
            });
            if (firstResult.contentBundleId && excluded.length > 0) {
              excludedByBundleId.set(
                firstResult.contentBundleId,
                new Set(excluded),
              );
            }
          }
          if (decisions.length > 1) {
            const restOutcome = await runLinkReviewDecisionBatches(
              decisions.slice(1),
              (chunk) =>
                decideWhatsAppContentAssociationsBatch({ decisions: chunk }),
            );
            appliedDecisionCount += restOutcome.succeeded.length;
            for (const entry of restOutcome.succeeded) {
              if (decision !== "accepted") continue;
              acceptedPairs.push({
                firstMessageId: entry.decision.firstMessageId,
                secondMessageId: entry.decision.secondMessageId,
              });
            }
            failedDecisionCount += restOutcome.failed.length;
            // The primary edge did save, so the pair still leaves the list even
            // if a sibling-chunk failed; the partial toast names the rest.
          }
        } else {
          const decisions: WhatsAppContentAssociationInput[] = [];
          const excludedByPairKey = new Map<string, string[]>();
          for (const target of targets) {
            const pairKey = undirectedMessagePairKey(
              target.sourceMessageId,
              target.candidateMessageId,
            );
            const candidatePhotoIds =
              target.candidatePhotoIds ??
              (target.hydratedItem &&
              target.hydratedItem.candidateMessageIds.length > 0
                ? target.hydratedItem.candidateMessageIds
                : [
                    ...new Set(
                      (target.hydratedItem?.candidateMessage?.media ?? []).map(
                        (m) => m.messageId,
                      ),
                    ),
                  ]);
            if (decision === "accepted") {
              const plan = buildAcceptLinkDecisions({
                sourceMessageId: target.sourceMessageId,
                candidateMessageId: target.candidateMessageId,
                candidateMessageIds: candidatePhotoIds,
                checkedMessageIds: target.checkedPhotoIds,
                isConfirmedAlbum: isTargetConfirmedAlbum(target.hydratedItem),
              });
              decisions.push(...plan.decisions);
              if (plan.excludedMessageIds.length > 0) {
                for (const built of plan.decisions) {
                  excludedByPairKey.set(
                    undirectedMessagePairKey(
                      built.firstMessageId,
                      built.secondMessageId,
                    ),
                    plan.excludedMessageIds,
                  );
                }
              }
            } else {
              decisions.push({
                firstMessageId: target.sourceMessageId,
                secondMessageId: target.candidateMessageId,
                decision,
              });
            }
            removedPairKeys.add(pairKey);
          }

          // Every request stays within the server's documented cap. Each chunk
          // is recorded on its own: a pair that was already saved is never
          // resubmitted, and a chunk that fails is reported instead of being
          // mistaken for a silent success.
          const batchOutcome = await runLinkReviewDecisionBatches(
            decisions,
            (chunk) =>
              decideWhatsAppContentAssociationsBatch({ decisions: chunk }),
          );
          for (const entry of batchOutcome.succeeded) {
            // An accept that folded another card into this one: counted here so
            // the merchant is told while the undo window is still open, instead
            // of just noticing fewer rows in the list.
            mergedCardsByThisAction += entry.result?.mergedBundleCount ?? 0;
            const pair = entry.decision;
            if (decision !== "accepted") continue;
            acceptedPairs.push({
              firstMessageId: pair.firstMessageId,
              secondMessageId: pair.secondMessageId,
            });
            const pKey = undirectedMessagePairKey(
              pair.firstMessageId,
              pair.secondMessageId,
            );
            const excl = excludedByPairKey.get(pKey);
            const bundleId = entry.result?.contentBundleId ?? null;
            if (bundleId && excl && excl.length > 0) {
              const set = excludedByBundleId.get(bundleId) ?? new Set<string>();
              excl.forEach((id) => set.add(id));
              excludedByBundleId.set(bundleId, set);
            }
          }
          // A pair whose decision did not reach the server stays in the list,
          // so the merchant can retry exactly what is missing.
          for (const entry of batchOutcome.failed) {
            removedPairKeys.delete(
              undirectedMessagePairKey(
                entry.decision.firstMessageId,
                entry.decision.secondMessageId,
              ),
            );
          }
          failedDecisionCount = batchOutcome.failed.length;
          appliedDecisionCount += batchOutcome.succeeded.length;
        }
        for (const pairKey of removedPairKeys) {
          if (pendingItemKeys.has(pairKey)) appliedDecisionCount += 1;
        }
        // Persist unchecked sibling album photo exclusions (A7)
        for (const [bundleId, excludedIds] of excludedByBundleId.entries()) {
          await updateWhatsAppBundleMembers(bundleId, {
            updates: [...excludedIds].map((messageId) => ({
              messageId,
              included: false,
            })),
          });
        }

        // Optimistic immediate removal from pending list & badge counter
        setPendingItems((curr) =>
          curr.filter((item) => {
            const candidateId =
              item.candidateMessage?.id ?? item.candidateMessageIds[0];
            if (!candidateId) return true;
            return !removedPairKeys.has(
              undirectedMessagePairKey(item.sourceMessage.id, candidateId),
            );
          }),
        );
        if (removedPairKeys.size > 0) {
          setSummaryPendingTotal((total) =>
            total === null ? null : Math.max(0, total - removedPairKeys.size),
          );
        }
        setSelectedLinkIds({});

        // A partial failure is never reported as success: the toast names both
        // counts, and the list is re-fetched so unsaved pairs remain visible.
        const savedCount =
          decision === "accepted" ? acceptedPairs.length : appliedDecisionCount;
        const partialMessage = describeLinkReviewBatchOutcome({
          succeeded: new Array(savedCount).fill(null),
          failed: new Array(failedDecisionCount).fill(null),
        });
        if (partialMessage) {
          haptic("warning");
          showToast(savedCount > 0 ? "warning" : "error", partialMessage);
        } else if (decision === "accepted" && acceptedPairs.length > 0) {
          haptic("success");
          setUndoState({
            kind: "link",
            pairs: acceptedPairs,
            acceptedAtMs: Date.now(),
          });
          const mergeNotice = describeLinkReviewMergeNotice(
            mergedCardsByThisAction,
          );
          showToast(
            "success",
            mergeNotice ??
              (acceptedPairs.length === 1
                ? "تم ربط الرسالتين في حزمة واحدة."
                : `تم ربط ${formatArabicNumber(acceptedPairs.length)} أزواج بنجاح.`),
          );
        } else if (decision === "dismissed") {
          haptic("light");
          showToast(
            "info",
            targets.length === 1
              ? "تم إخفاء الاقتراح."
              : `تم إخفاء ${formatArabicNumber(targets.length)} اقتراحات.`,
          );
        } else if (decision === "rejected") {
          haptic("warning");
          showToast("info", "تم استبعاد الاقتراح نهائياً.");
        }

        await Promise.all([
          Promise.resolve(
            onWorkflowMutated({
              changedIds: targets.flatMap((t) => [
                t.sourceMessageId,
                t.candidateMessageId,
                ...(t.candidatePhotoIds ?? []),
              ]),
              reloadMessages: Boolean(groupJid),
              includeSyncStatus: true,
              includeProducts: true,
            }),
          ),
          refreshActiveReviewsSilently(),
        ]);
      } catch (err) {
        haptic("warning");
        showToast(
          "error",
          formatUserErrorMessage(err, "تعذر حفظ قرار الربط. حاول مرة أخرى."),
        );
        // Some pairs may have committed before the failing request; re-read so
        // the list stops offering decisions that are already stored.
        await Promise.all([
          Promise.resolve(
            onWorkflowMutated({
              changedIds: targets.flatMap((t) => [
                t.sourceMessageId,
                t.candidateMessageId,
                ...(t.candidatePhotoIds ?? []),
              ]),
              reloadMessages: Boolean(groupJid),
              includeSyncStatus: true,
              includeProducts: true,
            }),
          ),
          refreshActiveReviewsSilently(),
        ]).catch(() => undefined);
      } finally {
        setLocalDecisionPending(null);
      }
    },
    [
      effectiveDecisionPending,
      groupJid,
      onWorkflowMutated,
      pendingItems,
      refreshActiveReviewsSilently,
      showToast,
    ],
  );

  const handleInlineSuggestionDecision = useCallback(
    (input: InlineSuggestionDecisionInput) => {
      const pairKey = undirectedMessagePairKey(
        input.sourceMessageId,
        input.candidateMessageId,
      );
      void handleApplyLinkDecisions(
        [
          {
            sourceMessageId: input.sourceMessageId,
            candidateMessageId: input.candidateMessageId,
            checkedPhotoIds: input.checkedPhotoIds,
            candidatePhotoIds: input.candidatePhotoIds,
            hydratedItem: input.hydratedItem,
          },
        ],
        input.decision,
        `decide:${pairKey}`,
      );
    },
    [handleApplyLinkDecisions],
  );

  const handleToggleBundleMember = useCallback(
    async (bundleId: string, messageIds: string[], included: boolean) => {
      if (bundleMemberPendingKey || !messageIds.length) return false;
      const key = `${bundleId}:${messageIds[0]}`;
      setBundleMemberPendingKey(key);
      try {
        await updateWhatsAppBundleMembers(bundleId, {
          updates: messageIds.map((messageId) => ({ messageId, included })),
        });
        haptic(included ? "success" : "light");
        if (!included) {
          setUndoState({
            kind: "member",
            bundleId,
            messageIds,
            acceptedAtMs: Date.now(),
          });
          showToast("info", "تم فصل الوسائط المحددة.");
        } else {
          showToast("success", "تمت إعادة تضمين الوسائط في الحزمة.");
        }
        await Promise.all([
          Promise.resolve(
            onWorkflowMutated({
              changedIds: messageIds,
              reloadMessages: Boolean(groupJid),
              includeSyncStatus: false,
              includeProducts: true,
            }),
          ),
          refreshActiveReviewsSilently(),
        ]);
        return true;
      } catch (err) {
        haptic("warning");
        showToast(
          "error",
          formatUserErrorMessage(
            err,
            included
              ? "تعذرت إعادة تضمين الصورة."
              : "تعذر فصل الصورة من الحزمة.",
          ),
        );
        return false;
      } finally {
        setBundleMemberPendingKey(null);
      }
    },
    [
      bundleMemberPendingKey,
      groupJid,
      onWorkflowMutated,
      refreshActiveReviewsSilently,
      showToast,
    ],
  );

  const handleUndoBannerPress = useCallback(async () => {
    const active = undoState;
    if (!active) return;
    setUndoState(null);
    if (active.kind === "member") {
      await handleToggleBundleMember(active.bundleId, active.messageIds, true);
      return;
    }
    setLocalDecisionPending("undo:banner");
    try {
      for (const pair of active.pairs) {
        await undoWhatsAppContentAssociation({
          firstMessageId: pair.firstMessageId,
          secondMessageId: pair.secondMessageId,
          mode: "reset",
        });
      }
      haptic("light");
      showToast("info", "تم التراجع عن الربط.");
      await Promise.all([
        Promise.resolve(
          onWorkflowMutated({
            changedIds: active.pairs.flatMap((p) => [
              p.firstMessageId,
              p.secondMessageId,
            ]),
            reloadMessages: Boolean(groupJid),
            includeSyncStatus: true,
            includeProducts: true,
          }),
        ),
        refreshActiveReviewsSilently(),
      ]);
    } catch (err) {
      showToast("error", formatUserErrorMessage(err, "تعذر التراجع عن الربط."));
    } finally {
      setLocalDecisionPending(null);
    }
  }, [
    groupJid,
    handleToggleBundleMember,
    onWorkflowMutated,
    refreshActiveReviewsSilently,
    showToast,
    undoState,
  ]);

  const handleUndoSavedAssociation = useCallback(
    async (firstMessageId: string, secondMessageId: string) => {
      await Promise.resolve(onUndoAssociation(firstMessageId, secondMessageId));
      await refreshActiveReviewsSilently();
    },
    [onUndoAssociation, refreshActiveReviewsSilently],
  );

  const handleUndoSavedAssociationPairs = useCallback(
    async (
      pairs: ReadonlyArray<{ firstMessageId: string; secondMessageId: string }>,
      actionKey: string,
    ) => {
      if (pairs.length === 0) return;
      if (onUndoAssociationPairs) {
        await Promise.resolve(onUndoAssociationPairs(pairs, actionKey));
      } else {
        for (const pair of pairs) {
          await Promise.resolve(
            onUndoAssociation(pair.firstMessageId, pair.secondMessageId),
          );
        }
      }
      await refreshActiveReviewsSilently();
    },
    [onUndoAssociation, onUndoAssociationPairs, refreshActiveReviewsSilently],
  );

  const handleAutomationChange = useCallback(
    async (mode: LinkAutomationMode) => {
      if (!activeGroupId || automationSaving || mode === effectiveAutomation) {
        return;
      }
      setAutomationSaving(true);
      setLocalAutomationByGroupId((curr) => ({
        ...curr,
        [activeGroupId]: mode,
      }));
      try {
        await updateWhatsAppGroupLinkAutomation(activeGroupId, {
          linkAutomation: mode,
          ...(instanceName ? { instanceName } : {}),
        });
        haptic("success");
        if (mode === "manual") {
          setPendingItems([]);
          setPendingCursor(null);
        }
        showToast(
          "success",
          `تم ضبط الربط على: ${linkAutomationLabelAr(mode)}.`,
        );
        await onWorkflowMutated({
          reloadMessages: Boolean(groupJid),
          includeSyncStatus: true,
          includeProducts: false,
        });
        if (mode !== "manual") {
          await loadPendingReviews({ silent: true });
        }
      } catch (err) {
        setLocalAutomationByGroupId((curr) => {
          const next = { ...curr };
          delete next[activeGroupId];
          return next;
        });
        showToast(
          "error",
          formatUserErrorMessage(err, "تعذر تحديث وضع الربط للمجموعة."),
        );
      } finally {
        setAutomationSaving(false);
      }
    },
    [
      activeGroupId,
      automationSaving,
      effectiveAutomation,
      groupJid,
      instanceName,
      loadPendingReviews,
      onWorkflowMutated,
      showToast,
    ],
  );

  const handleChipPress = useCallback(
    (nextMode: WorkspaceViewMode) => {
      setTools(null);
      if (!isLinkReviewView(nextMode) && !groupJid) {
        const firstGroup = availableGroups[0];
        if (firstGroup && onSelectGroup) {
          onSelectGroup(firstGroup);
        }
      }
      onViewModeChange(nextMode);
    },
    [availableGroups, groupJid, onSelectGroup, onViewModeChange],
  );

  const handleJumpToGroupById = useCallback(
    (targetGroupId: string) => {
      const target = availableGroups.find((g) => g.groupId === targetGroupId);
      if (!target || !onSelectGroup) return;
      onSelectGroup(target);
      onViewModeChange("all");
    },
    [availableGroups, onSelectGroup, onViewModeChange],
  );

  const handleRefreshAll = useCallback(() => {
    if (groupJid) onRefresh();
    void loadPendingReviews();
    if (viewMode === "links_accepted") {
      void loadHistoryReviews("accepted");
    } else if (viewMode === "links_dismissed") {
      void loadHistoryReviews("dismissed");
    }
  }, [groupJid, loadHistoryReviews, loadPendingReviews, onRefresh, viewMode]);

  const handleToggleSelectMessage = useCallback((messageId: string) => {
    setSelectedMessageIds((curr) => ({
      ...curr,
      [messageId]: !curr[messageId],
    }));
  }, []);

  const handleToggleSelectLink = useCallback((itemId: string) => {
    setSelectedLinkIds((curr) => {
      const next = { ...curr };
      if (next[itemId]) delete next[itemId];
      else next[itemId] = true;
      return next;
    });
  }, []);

  const handleBatchConvert = useCallback(async () => {
    if (!onBatchAddToProductReview || selectedMessageIdList.length === 0)
      return;
    await onBatchAddToProductReview(selectedMessageIdList);
    setSelectedMessageIds({});
    setSelectionMode(false);
  }, [onBatchAddToProductReview, selectedMessageIdList]);

  const handleBatchLinkDecision = useCallback(
    async (
      decision: "accepted" | "dismissed",
      group?: WhatsAppLinkReviewItem[],
    ) => {
      const chosen =
        group ??
        pendingItems.filter((item) => Boolean(selectedLinkIds[item.id]));
      if (chosen.length === 0) return;
      const targets = chosen
        .map((item) => {
          const candidateId =
            item.candidateMessage?.id ?? item.candidateMessageIds[0];
          if (!candidateId) return null;
          const distinctPhotoIds =
            item.candidateMessageIds.length > 0
              ? item.candidateMessageIds
              : [
                  ...new Set(
                    (item.candidateMessage?.media ?? []).map(
                      (m) => m.messageId,
                    ),
                  ),
                ];
          const unchecked = uncheckedReviewPhotos[item.id] ?? {};
          const checkedPhotoIds = distinctPhotoIds.filter(
            (id) => !unchecked[id],
          );
          return {
            sourceMessageId: item.sourceMessage.id,
            candidateMessageId: candidateId,
            checkedPhotoIds:
              distinctPhotoIds.length >= 2 ? checkedPhotoIds : undefined,
            candidatePhotoIds:
              distinctPhotoIds.length >= 2 ? distinctPhotoIds : undefined,
            hydratedItem: item,
          };
        })
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
      await handleApplyLinkDecisions(targets, decision, `batch:${decision}`);
      setSelectionMode(false);
    },
    [
      handleApplyLinkDecisions,
      pendingItems,
      selectedLinkIds,
      uncheckedReviewPhotos,
    ],
  );

  const openSinglePreview = useCallback((url: string) => {
    if (!url) return;
    setLightbox({
      items: [{ id: url, mediaType: "image", url }],
      index: 0,
    });
  }, []);

  const openMultiLightbox = useCallback(
    (items: LightboxMediaItem[], initialIndex: number) => {
      if (items.length === 0) return;
      setLightbox({
        items,
        index: Math.max(0, Math.min(initialIndex, items.length - 1)),
      });
    },
    [],
  );

  const filterChips: Array<{
    key: WorkspaceViewMode;
    label: string;
    count?: number;
    tone?: "warning" | "primary";
  }> = [
    { key: "all", label: "الكل", count: allTotal },
    {
      key: "links_pending",
      label: "اقتراحات الربط",
      count: pendingBadgeCount > 0 ? pendingBadgeCount : undefined,
      tone: "warning",
    },
    {
      key: "actionable",
      label: "جاهزة للمراجعة",
      count:
        actionableTotal && actionableTotal > 0 ? actionableTotal : undefined,
      tone: "primary",
    },
    {
      key: "issues",
      label: "تحتاج انتباه",
      count: issuesTotal && issuesTotal > 0 ? issuesTotal : undefined,
      tone: "warning",
    },
    { key: "offers", label: "عروض محتملة" },
    { key: "image", label: "صور" },
    { key: "video", label: "فيديو" },
    { key: "text", label: "نصوص" },
    { key: "album", label: "ألبومات مؤكدة" },
    { key: "processing", label: "جارٍ التحليل" },
    { key: "media", label: "ذات وسائط" },
    { key: "unlinked", label: "صور منفردة غير مرتبطة" },
    { key: "text_only", label: "عروض نصية بلا صور" },
    { key: "waiting", label: "بانتظار الربط" },
    { key: "extracted", label: "مصادر الاستخراج" },
    { key: "unanalyzed", label: "لم تُحلّل بعد" },
    { key: "failed", label: "فشل التحليل" },
    { key: "paused", label: "متوقّفة للحصة" },
    { key: "processed", label: "تمت معالجتها" },
    { key: "links_accepted", label: "روابط محفوظة" },
    { key: "links_dismissed", label: "مُخفاة" },
  ];

  const canMultiSelect = inLinkView
    ? viewMode === "links_pending" && pendingItems.length > 0
    : Boolean(onBatchAddToProductReview) && convertibleMessageIds.length > 0;

  const senderFilterLabel =
    senderFilter === "merchant"
      ? "من رقمي"
      : senderFilter === "customer"
        ? "مشاركون آخرون"
        : "كل المُرسلين";

  const headerTitle = groupJid ? groupName || "مجموعة واتساب" : "كل المجموعات";
  const headerSubtitle = groupJid
    ? [
        `${formatArabicNumber(allTotal ?? total)} رسالة`,
        linkAutomationLabelAr(effectiveAutomation),
      ]
        .filter(Boolean)
        .join(" · ")
    : `${formatArabicNumber(availableGroups.length)} مجموعة · ${formatArabicNumber(pendingBadgeCount)} اقتراح ربط`;

  const sidebar = width >= 1160 && availableGroups.length > 0;
  const split =
    width >= 760 &&
    height >= 570 &&
    !inLinkView &&
    !selectionMode &&
    !compact &&
    groupedMessages.length > 0 &&
    fontScale <= 1.4;
  const detailIndex = Math.max(
    0,
    groupedMessages.findIndex((item) => item.key === detailKey),
  );
  const focused = groupedMessages[detailIndex];
  const dayLabels = useMemo(
    () =>
      groupedMessages.map((g) =>
        messageDayLabel(g.messageTimestamp ?? g.messages[0]?.createdAt),
      ),
    [groupedMessages],
  );
  const renderMessageGroup = useCallback(
    ({
      item,
      index,
      detail = false,
    }: {
      item: DisplayedWhatsAppMessageGroup;
      index: number;
      detail?: boolean;
    }) => {
      const anchor =
        item.messages.find((m) =>
          Boolean(m.textBody?.trim() || m.caption?.trim()),
        ) ?? item.messages[0];
      const anchorId = anchor?.id ?? "";
      return (
        <>
          {!detail &&
          dayLabels[index] &&
          dayLabels[index] !== dayLabels[index - 1] ? (
            <Text
              style={{
                color: colors.mutedForeground,
                textAlign: "center",
                paddingVertical: 8,
              }}
            >
              {dayLabels[index]}
            </Text>
          ) : null}
          <WhatsAppMessageGroupCard
            group={item}
            compact={!detail && (split || compact)}
            forceDetails={detail}
            search={search}
            onInspect={
              split && !detail ? () => setDetailKey(item.key) : undefined
            }
            focused={split && !detail && focused?.key === item.key}
            onShowQuota={onShowQuota}
            onRetryMedia={syncRunning ? undefined : onResync}
            convertingMessageIds={convertingMessageIds}
            selectionMode={selectionMode}
            selected={Boolean(anchorId && selectedMessageIds[anchorId])}
            onToggleSelect={handleToggleSelectMessage}
            onPreview={openSinglePreview}
            onOpenMedia={openMultiLightbox}
            onAddToProductReview={onAddToProductReview}
            onOpenLinkedProducts={onOpenLinkedProducts}
            associationDecisionPending={effectiveDecisionPending}
            hydratedLinkReviewsByPair={hydratedLinkReviewsByPair}
            onDecideSuggestion={handleInlineSuggestionDecision}
            onToggleBundleMember={handleToggleBundleMember}
            bundleMemberPendingKey={bundleMemberPendingKey}
            onUndoAssociation={(firstId, secondId) => {
              void handleUndoSavedAssociation(firstId, secondId);
            }}
            onUndoAssociationPairs={(pairs, actionKey) => {
              void handleUndoSavedAssociationPairs(pairs, actionKey);
            }}
          />
        </>
      );
    },
    [
      colors.mutedForeground,
      split,
      compact,
      search,
      focused?.key,
      onShowQuota,
      onResync,
      syncRunning,
      dayLabels,
      bundleMemberPendingKey,
      convertingMessageIds,
      effectiveDecisionPending,
      handleInlineSuggestionDecision,
      handleToggleBundleMember,
      handleToggleSelectMessage,
      handleUndoSavedAssociation,
      handleUndoSavedAssociationPairs,
      hydratedLinkReviewsByPair,
      onAddToProductReview,
      onOpenLinkedProducts,
      openMultiLightbox,
      openSinglePreview,
      selectedMessageIds,
      selectionMode,
    ],
  );

  const renderLinkReviewItem = useCallback(
    ({
      item,
      sibling = false,
    }: {
      item: WhatsAppLinkReviewItem;
      sibling?: boolean;
    }) => {
      const isPending = currentLinkStatus === "pending";
      const isAccepted = currentLinkStatus === "accepted";
      const isDismissed = currentLinkStatus === "dismissed";
      const candidateMsg = item.candidateMessage;
      const candidateId = candidateMsg?.id ?? item.candidateMessageIds[0] ?? "";
      const candidateMedia = candidateMsg?.media ?? [];
      const previewAlbum = (media: typeof candidateMedia, index = 0) =>
        openMultiLightbox(
          media.map((m) => ({
            ...m,
            url: absoluteLinkReviewMediaUrl(m.url),
            mediaType: m.mimeType?.startsWith("video/") ? "video" : "image",
          })),
          index,
        );
      const pairKey = undirectedMessagePairKey(
        item.sourceMessage.id,
        candidateId,
      );
      const chips = linkEvidenceChips({
        rule: item.rule,
        reason: item.reason,
        confidence: item.confidence,
        evidence: item.evidence,
      });
      const distinctPhotoIds =
        item.candidateMessageIds.length > 0
          ? item.candidateMessageIds
          : [...new Set(candidateMedia.map((m) => m.messageId))];
      const hasMultiPhotoSelect = isPending && distinctPhotoIds.length >= 2;
      const unchecked = uncheckedReviewPhotos[item.id] ?? {};
      const checkedPhotoIds = distinctPhotoIds.filter((id) => !unchecked[id]);
      const isSelected = Boolean(selectedLinkIds[item.id]);
      const isBusy =
        effectiveDecisionPending === `decide:${pairKey}` ||
        effectiveDecisionPending ===
          `undo:${item.sourceMessage.id}:${candidateId}`;
      const convertingSource = Boolean(
        convertingMessageIds[item.sourceMessage.id],
      );
      const timeLabel = formatArabicRelativeTime(item.sourceMessage.timestamp);
      const senderLabel = formatSenderIdentity({
        displayName: item.sourceMessage.senderName,
        senderKey: item.sourceMessage.senderId ?? "unknown",
      });

      const togglePhoto = (photoMessageId: string) => {
        setUncheckedReviewPhotos((curr) => {
          const nextItem = { ...(curr[item.id] ?? {}) };
          if (nextItem[photoMessageId]) delete nextItem[photoMessageId];
          else nextItem[photoMessageId] = true;
          return { ...curr, [item.id]: nextItem };
        });
      };

      return (
        <View
          style={[
            styles.reviewCard,
            {
              backgroundColor: colors.card,
              borderColor:
                selectionMode && isSelected ? colors.primary : colors.border,
            },
          ]}
        >
          {!sibling || selectionMode ? (
            <View style={styles.reviewCardHeader}>
              <View style={styles.reviewMetaCol}>
                <View style={styles.reviewTitleRow}>
                  {selectionMode && isPending ? (
                    <Pressable
                      accessibilityRole="checkbox"
                      hitSlop={10}
                      accessibilityLabel={`تحديد اقتراح ${senderLabel}`}
                      accessibilityState={{ checked: isSelected }}
                      onPress={() => handleToggleSelectLink(item.id)}
                      style={[
                        styles.selectCircle,
                        {
                          backgroundColor: isSelected
                            ? colors.primary
                            : colors.card,
                          borderColor: isSelected
                            ? colors.primary
                            : colors.controlBorder,
                        },
                      ]}
                    >
                      {isSelected ? (
                        <Icon
                          name="check"
                          size={12}
                          color={colors.primaryForeground}
                        />
                      ) : null}
                    </Pressable>
                  ) : null}
                  <Text
                    style={[
                      styles.reviewSenderText,
                      { color: colors.foreground },
                    ]}
                    numberOfLines={1}
                  >
                    {senderLabel}
                  </Text>
                  {timeLabel ? (
                    <Text
                      style={[
                        styles.reviewTimeText,
                        { color: colors.mutedForeground },
                      ]}
                    >
                      · {timeLabel}
                    </Text>
                  ) : null}
                </View>
                {!groupJid && item.groupSubject ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => handleJumpToGroupById(item.groupId)}
                    style={styles.reviewGroupLinkRow}
                  >
                    <Text
                      style={[
                        styles.reviewGroupLink,
                        { color: colors.primary },
                      ]}
                      numberOfLines={1}
                    >
                      {item.groupSubject}
                    </Text>
                    <Icon
                      name="chevron-left"
                      size={12}
                      color={colors.primary}
                    />
                  </Pressable>
                ) : null}
              </View>
              <StatusPill
                label={isAccepted ? "مرتبط" : isDismissed ? "مُخفى" : "مقترح"}
                tone={isAccepted ? "green" : isDismissed ? "muted" : "amber"}
              />
            </View>
          ) : null}

          <LinkEvidence chips={chips} evidence={item.evidence} />

          {/* Source & Candidate pair preview */}
          <View
            style={[
              styles.pairBox,
              {
                backgroundColor: colors.background,
                borderColor: colors.border,
              },
            ]}
          >
            {!sibling ? (
              <>
                <View style={styles.pairEndpoint}>
                  <Text
                    style={[
                      styles.pairEndpointLabel,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    الرسالة الأساسية
                  </Text>
                  {item.sourceMessage.text ? (
                    <Text
                      style={[
                        styles.pairBodyText,
                        { color: colors.foreground },
                      ]}
                      numberOfLines={3}
                    >
                      {item.sourceMessage.text}
                    </Text>
                  ) : null}
                  {item.sourceMessage.media.length > 0 ? (
                    <View style={styles.reviewThumbRow}>
                      {item.sourceMessage.media
                        .slice(0, 4)
                        .map((media, index) => (
                          <Pressable
                            key={`${media.messageId}:${media.id}`}
                            accessibilityRole="button"
                            accessibilityLabel="معاينة الصورة المرفقة"
                            onPress={() =>
                              previewAlbum(item.sourceMessage.media, index)
                            }
                            style={[
                              styles.reviewThumbWrap,
                              { borderColor: colors.border },
                            ]}
                          >
                            <Image
                              source={{
                                uri: absoluteLinkReviewMediaUrl(media.url),
                              }}
                              style={styles.reviewThumbImg}
                              contentFit="contain"
                              cachePolicy="memory-disk"
                            />
                          </Pressable>
                        ))}
                    </View>
                  ) : null}
                  {!item.sourceMessage.text &&
                  item.sourceMessage.media.length === 0 ? (
                    <Text
                      style={[
                        styles.reviewTimeText,
                        { color: colors.mutedForeground },
                      ]}
                    >
                      رسالة بلا نص
                    </Text>
                  ) : null}
                </View>

                <View
                  style={[
                    styles.pairDivider,
                    { borderTopColor: colors.border },
                  ]}
                >
                  <Icon name="link-2" size={13} color={colors.primary} />
                </View>
              </>
            ) : null}

            <View style={styles.pairEndpoint}>
              <Text
                style={[
                  styles.pairEndpointLabel,
                  { color: colors.mutedForeground },
                ]}
              >
                {hasMultiPhotoSelect
                  ? `الوسائط المقترحة (${formatArabicNumber(checkedPhotoIds.length)}/${formatArabicNumber(distinctPhotoIds.length)} محددة)`
                  : "الرسالة المقترحة"}
              </Text>
              {candidateMsg?.text ? (
                <Text
                  style={[styles.pairBodyText, { color: colors.foreground }]}
                  numberOfLines={3}
                >
                  {candidateMsg.text}
                </Text>
              ) : null}
              {candidateMedia.length > 0 ? (
                <View style={styles.reviewThumbRow}>
                  {candidateMedia.map((media, index) => {
                    const checked = !unchecked[media.messageId];
                    return (
                      <Pressable
                        key={`${media.messageId}:${media.id}`}
                        accessibilityRole={
                          hasMultiPhotoSelect ? "checkbox" : "button"
                        }
                        accessibilityState={
                          hasMultiPhotoSelect ? { checked } : undefined
                        }
                        accessibilityLabel={
                          hasMultiPhotoSelect
                            ? `تحديد الصورة المرفقة بالرسالة${checked ? " (محددة)" : ""}`
                            : "معاينة الصورة المرفقة"
                        }
                        onPress={() =>
                          hasMultiPhotoSelect
                            ? togglePhoto(media.messageId)
                            : previewAlbum(candidateMedia, index)
                        }
                        style={[
                          styles.reviewThumbWrap,
                          {
                            borderColor:
                              hasMultiPhotoSelect && checked
                                ? colors.primary
                                : colors.border,
                            opacity: hasMultiPhotoSelect && !checked ? 0.4 : 1,
                          },
                        ]}
                      >
                        <Image
                          source={{
                            uri: absoluteLinkReviewMediaUrl(media.url),
                          }}
                          style={styles.reviewThumbImg}
                          contentFit="contain"
                          cachePolicy="memory-disk"
                        />
                        {hasMultiPhotoSelect ? (
                          <View
                            style={[
                              styles.reviewThumbCheck,
                              {
                                backgroundColor: checked
                                  ? colors.primary
                                  : colors.card,
                                borderColor: checked
                                  ? colors.primary
                                  : colors.controlBorder,
                              },
                            ]}
                          >
                            {checked ? (
                              <Icon
                                name="check"
                                size={10}
                                color={colors.primaryForeground}
                              />
                            ) : null}
                          </View>
                        ) : null}
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}
              {hasMultiPhotoSelect && candidateMedia.length ? (
                <Pressable
                  accessibilityRole="button"
                  style={{ minHeight: 44, justifyContent: "center" }}
                  onPress={() => previewAlbum(candidateMedia)}
                >
                  <Text style={{ color: colors.primary }}>
                    معاينة الألبوم ({candidateMedia.length})
                  </Text>
                </Pressable>
              ) : null}
              {!candidateMsg?.text && candidateMedia.length === 0 ? (
                <Text
                  style={[
                    styles.reviewTimeText,
                    { color: colors.mutedForeground },
                  ]}
                >
                  رسالة بلا نص
                </Text>
              ) : null}
            </View>
          </View>

          {!selectionMode && candidateId ? (
            <View style={styles.reviewActionsRow}>
              {isPending ? (
                <>
                  <Pressable
                    accessibilityRole="button"
                    disabled={
                      Boolean(effectiveDecisionPending) ||
                      (hasMultiPhotoSelect && checkedPhotoIds.length === 0)
                    }
                    onPress={() =>
                      void handleApplyLinkDecisions(
                        [
                          {
                            sourceMessageId: item.sourceMessage.id,
                            candidateMessageId: candidateId,
                            checkedPhotoIds: hasMultiPhotoSelect
                              ? checkedPhotoIds
                              : undefined,
                            candidatePhotoIds: hasMultiPhotoSelect
                              ? distinctPhotoIds
                              : undefined,
                            hydratedItem: item,
                          },
                        ],
                        "accepted",
                        `decide:${pairKey}`,
                      )
                    }
                    style={({ pressed }) => [
                      styles.reviewPrimaryBtn,
                      {
                        backgroundColor: colors.primary,
                        opacity:
                          effectiveDecisionPending ||
                          (hasMultiPhotoSelect && checkedPhotoIds.length === 0)
                            ? 0.5
                            : pressed
                              ? 0.85
                              : 1,
                      },
                    ]}
                  >
                    {isBusy ? (
                      <ActivityIndicator
                        size="small"
                        color={colors.primaryForeground}
                      />
                    ) : (
                      <>
                        <Icon
                          name="check"
                          size={14}
                          color={colors.primaryForeground}
                        />
                        <Text
                          style={[
                            styles.reviewPrimaryLabel,
                            { color: colors.primaryForeground },
                          ]}
                        >
                          {hasMultiPhotoSelect &&
                          checkedPhotoIds.length < distinctPhotoIds.length
                            ? `ربط (${formatArabicNumber(checkedPhotoIds.length)}/${formatArabicNumber(distinctPhotoIds.length)})`
                            : "ربط الرسالتين"}
                        </Text>
                      </>
                    )}
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    disabled={Boolean(effectiveDecisionPending)}
                    onPress={() =>
                      void handleApplyLinkDecisions(
                        [
                          {
                            sourceMessageId: item.sourceMessage.id,
                            candidateMessageId: candidateId,
                            hydratedItem: item,
                          },
                        ],
                        "dismissed",
                        `decide:${pairKey}`,
                      )
                    }
                    style={({ pressed }) => [
                      styles.reviewSecondaryBtn,
                      {
                        backgroundColor: colors.card,
                        borderColor: colors.controlBorder,
                        opacity: effectiveDecisionPending
                          ? 0.5
                          : pressed
                            ? 0.82
                            : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.reviewSecondaryLabel,
                        { color: colors.foreground },
                      ]}
                    >
                      إخفاء
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="مزيد من خيارات الربط"
                    disabled={Boolean(effectiveDecisionPending)}
                    onPress={() =>
                      confirmLinkRejection(
                        () =>
                          void handleApplyLinkDecisions(
                            [
                              {
                                sourceMessageId: item.sourceMessage.id,
                                candidateMessageId: candidateId,
                                hydratedItem: item,
                              },
                            ],
                            "rejected",
                            `decide:${pairKey}`,
                          ),
                      )
                    }
                    style={({ pressed }) => [
                      styles.reviewIconBtn,
                      {
                        backgroundColor: colors.card,
                        borderColor: colors.controlBorder,
                        opacity: effectiveDecisionPending
                          ? 0.5
                          : pressed
                            ? 0.82
                            : 1,
                      },
                    ]}
                  >
                    <Icon
                      name="more-horizontal"
                      size={19}
                      color={colors.foreground}
                    />
                  </Pressable>
                </>
              ) : isAccepted ? (
                <>
                  <Pressable
                    accessibilityRole="button"
                    disabled={convertingSource}
                    onPress={() => onAddToProductReview(item.sourceMessage.id)}
                    style={({ pressed }) => [
                      styles.reviewPrimaryBtn,
                      {
                        backgroundColor: colors.primary,
                        opacity: convertingSource ? 0.55 : pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    {convertingSource ? (
                      <ActivityIndicator
                        size="small"
                        color={colors.primaryForeground}
                      />
                    ) : (
                      <>
                        <Icon
                          name="sparkles"
                          size={14}
                          color={colors.primaryForeground}
                        />
                        <Text
                          style={[
                            styles.reviewPrimaryLabel,
                            { color: colors.primaryForeground },
                          ]}
                        >
                          إضافة للمراجعة
                        </Text>
                      </>
                    )}
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    disabled={Boolean(effectiveDecisionPending)}
                    onPress={() =>
                      AppAlert.alert(
                        "إلغاء هذا الارتباط؟",
                        "سيتم فصل الرسالتين وحفظ الفصل حتى لا يُعاد الربط تلقائياً.",
                        [
                          { text: "إبقاء", style: "cancel" },
                          {
                            text: "فصل الربط",
                            style: "destructive",
                            onPress: () =>
                              void handleUndoSavedAssociation(
                                item.sourceMessage.id,
                                candidateId,
                              ),
                          },
                        ],
                      )
                    }
                    style={({ pressed }) => [
                      styles.reviewSecondaryBtn,
                      {
                        backgroundColor: colors.destructiveSoft,
                        borderColor: colors.destructive,
                        opacity: effectiveDecisionPending
                          ? 0.5
                          : pressed
                            ? 0.82
                            : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.reviewSecondaryLabel,
                        { color: colors.destructive },
                      ]}
                    >
                      فصل الربط
                    </Text>
                  </Pressable>
                </>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  disabled={Boolean(effectiveDecisionPending)}
                  onPress={() =>
                    void handleApplyLinkDecisions(
                      [
                        {
                          sourceMessageId: item.sourceMessage.id,
                          candidateMessageId: candidateId,
                          hydratedItem: item,
                        },
                      ],
                      "accepted",
                      `decide:${pairKey}`,
                    )
                  }
                  style={({ pressed }) => [
                    styles.reviewSecondaryBtn,
                    {
                      flex: 1,
                      backgroundColor: colors.card,
                      borderColor: colors.primary,
                      opacity: effectiveDecisionPending
                        ? 0.5
                        : pressed
                          ? 0.82
                          : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.reviewSecondaryLabel,
                      { color: colors.primary },
                    ]}
                  >
                    إعادة الربط
                  </Text>
                </Pressable>
              )}
            </View>
          ) : null}
        </View>
      );
    },
    [
      colors,
      convertingMessageIds,
      currentLinkStatus,
      effectiveDecisionPending,
      groupJid,
      handleApplyLinkDecisions,
      handleJumpToGroupById,
      handleToggleSelectLink,
      handleUndoSavedAssociation,
      onAddToProductReview,
      openMultiLightbox,
      selectedLinkIds,
      selectionMode,
      uncheckedReviewPhotos,
    ],
  );

  const activeLinkItems =
    currentLinkStatus === "pending" ? pendingItems : historyItems;
  const reviewGroups = useMemo(
    () => groupProductReviews(activeLinkItems, currentLinkStatus === "pending"),
    [activeLinkItems, currentLinkStatus],
  );
  const activeLinkLoading =
    currentLinkStatus === "pending" ? pendingLoading : historyLoading;
  const activeLinkError =
    currentLinkStatus === "pending" ? pendingError : historyError;
  const activeLinkCursor =
    currentLinkStatus === "pending" ? pendingCursor : historyCursor;

  const undoRemaining = undoState
    ? undoSecondsRemaining(undoState.acceptedAtMs, undoNowMs)
    : 0;

  const groupList = (
    <>
      {" "}
      {onSelectAllGroups ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            onSelectAllGroups();
            if (!isLinkReviewView(viewMode)) {
              onViewModeChange("links_pending");
            }
            setTools(null);
          }}
          style={[
            styles.dropdownItem,
            {
              borderBottomColor: colors.border,
              backgroundColor: !groupJid ? colors.accent : "transparent",
            },
          ]}
        >
          <View style={styles.dropdownItemCopy}>
            <Text
              style={[styles.dropdownItemTitle, { color: colors.foreground }]}
            >
              كل المجموعات (اقتراحات الربط)
            </Text>
            <Text
              style={[
                styles.dropdownItemSub,
                { color: colors.mutedForeground },
              ]}
            >
              {formatArabicNumber(availableGroups.length)} مجموعة مزامَنة
            </Text>
          </View>
          {!groupJid ? (
            <Icon name="check" size={16} color={colors.primary} />
          ) : null}
        </Pressable>
      ) : null}
      {availableGroups.map((entry) => {
        const isCurrent = entry.groupJid === groupJid;
        return (
          <Pressable
            key={entry.groupJid}
            accessibilityRole="button"
            onPress={() => {
              onSelectGroup?.(entry);
              setTools(null);
            }}
            style={[
              styles.dropdownItem,
              {
                borderBottomColor: colors.border,
                backgroundColor: isCurrent ? colors.accent : "transparent",
              },
            ]}
          >
            <View style={styles.dropdownItemCopy}>
              <Text
                style={[styles.dropdownItemTitle, { color: colors.foreground }]}
                numberOfLines={1}
              >
                {entry.groupName}
              </Text>
              <Text
                style={[
                  styles.dropdownItemSub,
                  { color: colors.mutedForeground },
                ]}
                numberOfLines={1}
              >
                {[
                  `${formatArabicNumber(entry.savedMessageCount)} رسالة`,
                  entry.actionableMessageCount > 0
                    ? `${formatArabicNumber(entry.actionableMessageCount)} جاهزة`
                    : null,
                  entry.linkAutomation && entry.linkAutomation !== "auto"
                    ? linkAutomationLabelAr(entry.linkAutomation)
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            </View>
            {isCurrent ? (
              <Icon name="check" size={16} color={colors.primary} />
            ) : null}
          </Pressable>
        );
      })}
    </>
  );
  const categories: [string, WorkspaceViewMode[]][] = [
    ["المراجعة", ["all", "actionable", "issues", "offers"]],
    [
      "نوع المحتوى",
      ["media", "image", "video", "album", "text", "text_only", "unlinked"],
    ],
    [
      "الروابط",
      ["links_pending", "waiting", "links_accepted", "links_dismissed"],
    ],
    [
      "التحليل",
      [
        "unanalyzed",
        "processing",
        "failed",
        "paused",
        "processed",
        "extracted",
      ],
    ],
  ];
  const clearDates = () => {
    setCustomDate("");
    setCustomEnd("");
    setDateError(false);
    onRangeChange(range.senderId ? { senderId: range.senderId } : {});
    setTools(null);
  };
  const clearSender = () => {
    onRangeChange(range.from ? { from: range.from, until: range.until } : {});
    onSenderFilterChange("all");
  };
  const clearFilters = () => {
    setCustomDate("");
    setCustomEnd("");
    setDateError(false);
    onRangeChange({});
    onSenderFilterChange("all");
    onSearchChange("");
    handleChipPress(groupJid ? "all" : "links_pending");
  };
  const option = (
    label: string,
    action: () => void,
    active = false,
    disabled = false,
  ) => (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={action}
      style={({ pressed }) => [
        styles.menuOption,
        {
          borderColor: active ? colors.primary : colors.border,
          opacity: disabled ? 0.5 : pressed ? 0.7 : 1,
          backgroundColor: active ? colors.accent : colors.background,
        },
      ]}
    >
      <Text
        style={{
          color: active ? colors.accentForeground : colors.foreground,
          fontSize: 15,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
  const button = (
    key: WorkspaceViewMode,
    label: string,
    count?: number,
    tab = false,
  ) => {
    const selected = viewMode === key;
    return (
      <Pressable
        key={key}
        accessibilityRole={tab ? "tab" : "radio"}
        accessibilityState={tab ? { selected } : { checked: selected }}
        accessibilityLabel={filterChips.find((c) => c.key === key)?.label}
        onPress={() => handleChipPress(key)}
        style={[
          styles.filterChip,
          tab && { flex: 1, minWidth: 0, paddingHorizontal: 2, gap: 3 },
          {
            backgroundColor: selected ? colors.primary : colors.background,
            borderColor: selected ? colors.primary : colors.border,
          },
        ]}
      >
        <Text
          style={{
            fontSize: 13,
            fontWeight: "700",
            textAlign: "center",
            color: selected ? colors.primaryForeground : colors.foreground,
          }}
        >
          {label}
          {typeof count === "number" ? ` ${formatArabicNumber(count)}` : ""}
        </Text>
      </Pressable>
    );
  };
  const activeFilters: [string, () => void][] = [];
  if (!["all", "links_pending", "actionable"].includes(viewMode))
    activeFilters.push([
      filterChips.find((c) => c.key === viewMode)!.label,
      () => handleChipPress(inLinkView ? "links_pending" : "all"),
    ]);
  if (!inLinkView) {
    if (range.from) {
      const last = range.until ? new Date(Date.parse(range.until) - 1) : null;
      const first = new Date(range.from);
      activeFilters.push([
        messageDayLabel(range.from) +
          (last && last.toDateString() !== first.toDateString()
            ? ` – ${messageDayLabel(last.toISOString())}`
            : ""),
        clearDates,
      ]);
    }
    if (range.senderId || senderFilter !== "all")
      activeFilters.push([
        range.senderId
          ? sellers.get(range.senderId) || sellerName || "مرسل محدد"
          : senderFilterLabel,
        clearSender,
      ]);
  }
  const skeleton = (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel="جارٍ تحميل الرسائل"
      style={{ flex: 1, overflow: "hidden", padding: 14, gap: 12 }}
    >
      {[0, 1].map((i) => (
        <View
          key={i}
          style={{
            padding: 16,
            gap: 12,
            borderRadius: 16,
            backgroundColor: colors.card,
          }}
        >
          {["42%", "100%", "80%", "56%"].map((w, j) => (
            <View
              key={j}
              style={{
                height: j === 1 ? 120 : 14,
                width: w as `${number}%`,
                borderRadius: 8,
                backgroundColor: colors.secondary,
              }}
            />
          ))}
        </View>
      ))}
    </View>
  );
  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={() => {
        if (tools && !lightbox) {
          setTools(null);
          return;
        }
        if (lightbox) {
          setLightbox(null);
          return;
        }
        onClose();
      }}
    >
      <View
        accessibilityViewIsModal
        style={[
          styles.root,
          {
            backgroundColor: colors.background,
            paddingTop: Math.max(insets.top, 8),
          },
        ]}
      >
        <View
          style={{ flexDirection: "row", flex: 1, justifyContent: "center" }}
          accessibilityElementsHidden={Boolean(tools || lightbox)}
          importantForAccessibility={
            tools || lightbox ? "no-hide-descendants" : "auto"
          }
        >
          {sidebar ? (
            <ScrollView
              style={{ width: 248, flexGrow: 0, backgroundColor: colors.card }}
              contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}
            >
              <Text
                style={[
                  styles.sheetTitle,
                  { color: colors.foreground, paddingVertical: 18 },
                ]}
              >
                المجموعات
              </Text>
              {groupList}
            </ScrollView>
          ) : null}
          <View style={{ flex: 1, maxWidth: split ? 1160 : 740, minWidth: 0 }}>
            <View
              style={[
                styles.header,
                {
                  backgroundColor: colors.card,
                  borderBottomColor: colors.border,
                },
              ]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="إغلاق مساحة عمل واتساب"
                onPress={onClose}
                style={({ pressed }) => [
                  styles.headerIconBtn,
                  {
                    backgroundColor: colors.background,
                    borderColor: colors.border,
                    opacity: pressed ? 0.78 : 1,
                  },
                ]}
              >
                <Icon name="arrow-right" size={18} color={colors.foreground} />
              </Pressable>

              <Pressable
                accessibilityRole="button"
                disabled={availableGroups.length === 0}
                onPress={() => setTools("groups")}
                style={styles.headerTitlePressable}
              >
                <View style={styles.headerTitleRow}>
                  <Text
                    style={[styles.headerTitle, { color: colors.foreground }]}
                    numberOfLines={1}
                  >
                    {headerTitle}
                  </Text>
                  {availableGroups.length > 0 ? (
                    <Icon
                      name={tools === "groups" ? "chevron-up" : "chevron-down"}
                      size={15}
                      color={colors.mutedForeground}
                    />
                  ) : null}
                </View>
                <Text
                  style={[
                    styles.headerSubtitle,
                    { color: colors.mutedForeground },
                  ]}
                  numberOfLines={1}
                >
                  {headerSubtitle}
                </Text>
              </Pressable>

              <View style={styles.headerActions}>
                {canMultiSelect || selectionMode ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      setTools(null);
                      setSelectionMode((curr) => !curr);
                      setSelectedMessageIds({});
                      setSelectedLinkIds({});
                    }}
                    style={({ pressed }) => [
                      styles.selectToggleBtn,
                      {
                        backgroundColor: selectionMode
                          ? colors.primary
                          : colors.background,
                        borderColor: selectionMode
                          ? colors.primary
                          : colors.border,
                        opacity: pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.selectToggleLabel,
                        {
                          color: selectionMode
                            ? colors.primaryForeground
                            : colors.foreground,
                        },
                      ]}
                    >
                      {selectionMode ? "إلغاء" : "تحديد"}
                    </Text>
                  </Pressable>
                ) : null}

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="إجراءات المجموعة"
                  onPress={() => setTools("actions")}
                  style={[styles.headerIconBtn, { borderColor: colors.border }]}
                >
                  {refreshing ? (
                    <ActivityIndicator color={colors.primary} />
                  ) : (
                    <Icon
                      name="more-horizontal"
                      size={20}
                      color={colors.foreground}
                    />
                  )}
                </Pressable>
              </View>
            </View>

            <View
              style={[
                styles.toolbar,
                {
                  backgroundColor: colors.card,
                  borderBottomColor: colors.border,
                },
              ]}
            >
              {!inLinkView && groupJid ? (
                <View style={styles.searchRow}>
                  <View
                    style={[
                      styles.searchBox,
                      {
                        backgroundColor: colors.background,
                        borderColor: colors.controlBorder,
                      },
                    ]}
                  >
                    <Icon
                      name="search"
                      size={15}
                      color={colors.mutedForeground}
                    />
                    <TextInput
                      accessibilityLabel="البحث في رسائل المجموعة"
                      value={search}
                      maxLength={120}
                      onChangeText={onSearchChange}
                      placeholder="بحث في الرسائل والمرسلين"
                      placeholderTextColor={colors.mutedForeground}
                      style={[styles.searchInput, { color: colors.foreground }]}
                      returnKeyType="search"
                      textAlign="right"
                    />
                    {search.length > 0 ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="مسح البحث"
                        hitSlop={12}
                        onPress={() => onSearchChange("")}
                      >
                        <Icon
                          name="x"
                          size={15}
                          color={colors.mutedForeground}
                        />
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              ) : null}

              <View
                style={[styles.searchRow, { gap: 5, paddingHorizontal: 10 }]}
              >
                {filterChips
                  .slice(0, 3)
                  .map((chip, i) =>
                    button(
                      chip.key,
                      ["الكل", "الربط", "المراجعة"][i],
                      width < 380 || fontScale > 1.1 ? undefined : chip.count,
                      true,
                    ),
                  )}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="تصفية"
                  onPress={() => setTools("filters")}
                  style={[
                    styles.filterChip,
                    {
                      minWidth: 44,
                      paddingHorizontal: 8,
                      borderColor: activeFilters.length
                        ? colors.primary
                        : colors.controlBorder,
                    },
                  ]}
                >
                  <Icon name="filter" size={16} color={colors.primary} />
                  {activeFilters.length ? (
                    <Text style={{ color: colors.primary }}>
                      {formatArabicNumber(activeFilters.length)}
                    </Text>
                  ) : width > 480 ? (
                    <Text style={{ color: colors.primary }}>تصفية</Text>
                  ) : null}
                </Pressable>
              </View>
              {activeFilters.length || (!inLinkView && search.trim()) ? (
                <ScrollView
                  horizontal
                  style={{ flexGrow: 0 }}
                  contentContainerStyle={styles.chipsScroll}
                >
                  {!inLinkView ? (
                    <Text
                      accessibilityLiveRegion="polite"
                      style={{ color: colors.mutedForeground }}
                    >
                      {formatArabicNumber(total)} نتيجة
                    </Text>
                  ) : null}
                  {activeFilters.map(([label, clear], i) => (
                    <Pressable
                      key={i}
                      accessibilityRole="button"
                      accessibilityLabel={`إزالة ${label}`}
                      onPress={clear}
                      style={[
                        styles.activeTag,
                        { backgroundColor: colors.accent },
                      ]}
                    >
                      <Text
                        numberOfLines={1}
                        style={{ color: colors.accentForeground, fontSize: 13 }}
                      >
                        {label} ×
                      </Text>
                    </Pressable>
                  ))}
                  {activeFilters.length > 1 ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={clearFilters}
                      style={styles.activeTag}
                    >
                      <Text style={{ color: colors.primary }}>مسح الكل</Text>
                    </Pressable>
                  ) : null}
                </ScrollView>
              ) : null}
            </View>

            {/* Active sync strip */}
            {syncRunning ? (
              <View
                style={[
                  styles.syncStrip,
                  {
                    backgroundColor: colors.accent,
                    borderBottomColor: colors.border,
                  },
                ]}
              >
                <ActivityIndicator
                  size="small"
                  color={colors.accentForeground}
                />
                <Text
                  style={[
                    styles.syncStripText,
                    { color: colors.accentForeground },
                  ]}
                >
                  جارٍ المزامنة ·{" "}
                  {formatArabicNumber(activeGroup?.importedCount ?? 0)} رسالة
                </Text>
                {activeGroup?.startedAt && activeGroup.status === "running" ? (
                  <Pressable
                    accessibilityRole="button"
                    hitSlop={8}
                    onPress={onCancelSync}
                  >
                    <Text style={{ color: colors.accentForeground }}>
                      إيقاف
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}

            {/* Main Content Stream (preserves scroll position across in-place mutations) */}
            {inLinkView ? (
              isManualMode && currentLinkStatus === "pending" ? (
                <ScrollView contentContainerStyle={styles.emptyWrap}>
                  <EmptyState
                    icon="link-2"
                    title="الربط اليدوي مفعّل"
                    body="تم إيقاف اقتراحات الربط التلقائية لهذه المجموعة. يمكنك التبديل إلى «ربط تلقائي» أو «اقتراحات فقط» من الإعدادات في الأعلى."
                  />
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setTools("settings")}
                    style={[
                      styles.emptyActionBtn,
                      { backgroundColor: colors.primary },
                    ]}
                  >
                    <Text
                      style={[
                        styles.reviewPrimaryLabel,
                        { color: colors.primaryForeground },
                      ]}
                    >
                      تعديل وضع الربط
                    </Text>
                  </Pressable>
                </ScrollView>
              ) : activeLinkLoading && activeLinkItems.length === 0 ? (
                skeleton
              ) : activeLinkError && activeLinkItems.length === 0 ? (
                <ScrollView contentContainerStyle={styles.emptyWrap}>
                  <EmptyState
                    icon="alert-circle"
                    title="تعذر تحميل الروابط"
                    body={activeLinkError}
                  />
                  <Pressable
                    accessibilityRole="button"
                    onPress={handleRefreshAll}
                    style={[
                      styles.emptyActionBtn,
                      { backgroundColor: colors.primary },
                    ]}
                  >
                    <Text
                      style={[
                        styles.reviewPrimaryLabel,
                        { color: colors.primaryForeground },
                      ]}
                    >
                      إعادة المحاولة
                    </Text>
                  </Pressable>
                </ScrollView>
              ) : (
                <FlatList
                  data={reviewGroups}
                  keyExtractor={(items) => items[0].id}
                  renderItem={({ item: items }) => {
                    if (items.length === 1)
                      return renderLinkReviewItem({ item: items[0] });
                    const disabled =
                      Boolean(effectiveDecisionPending) ||
                      items.some(
                        (item) =>
                          item.candidateMessageIds.length > 1 &&
                          item.candidateMessageIds.every(
                            (id) => uncheckedReviewPhotos[item.id]?.[id],
                          ),
                      );
                    return (
                      <View
                        style={[
                          styles.reviewCard,
                          {
                            backgroundColor: colors.background,
                            borderColor: colors.primary,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.reviewSenderText,
                            { color: colors.foreground },
                          ]}
                        >
                          تجميع منتج · {formatArabicNumber(items.length)}{" "}
                          اقتراحات
                        </Text>
                        {items.map((item, index) => (
                          <View key={item.id}>
                            {renderLinkReviewItem({ item, sibling: index > 0 })}
                          </View>
                        ))}
                        {!selectionMode ? (
                          <View style={styles.reviewActionsRow}>
                            <Pressable
                              accessibilityRole="button"
                              disabled={disabled}
                              onPress={() =>
                                void handleBatchLinkDecision("accepted", items)
                              }
                              style={[
                                styles.reviewPrimaryBtn,
                                {
                                  backgroundColor: colors.primary,
                                  opacity: disabled ? 0.5 : 1,
                                },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.reviewPrimaryLabel,
                                  { color: colors.primaryForeground },
                                ]}
                              >
                                اعتماد التجميع المعروض
                              </Text>
                            </Pressable>
                            <Pressable
                              accessibilityRole="button"
                              disabled={Boolean(effectiveDecisionPending)}
                              onPress={() => {
                                setSelectedLinkIds(
                                  Object.fromEntries(
                                    items.map((item) => [
                                      item.id,
                                      true as const,
                                    ]),
                                  ),
                                );
                                setSelectionMode(true);
                              }}
                              style={[
                                styles.reviewSecondaryBtn,
                                { borderColor: colors.border },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.reviewSecondaryLabel,
                                  { color: colors.primary },
                                ]}
                              >
                                تعديل التحديد
                              </Text>
                            </Pressable>
                          </View>
                        ) : null}
                      </View>
                    );
                  }}
                  contentContainerStyle={[
                    styles.listContent,
                    { paddingBottom: Math.max(insets.bottom, 16) + 84 },
                  ]}
                  onRefresh={handleRefreshAll}
                  refreshing={activeLinkLoading && activeLinkItems.length > 0}
                  ListEmptyComponent={
                    <View style={styles.emptyWrap}>
                      <EmptyState
                        icon="check-circle"
                        title={
                          currentLinkStatus === "pending"
                            ? "لا توجد اقتراحات ربط بانتظار المراجعة"
                            : currentLinkStatus === "accepted"
                              ? "لا توجد روابط محفوظة بعد"
                              : "لا توجد اقتراحات مُخفاة"
                        }
                        body={
                          currentLinkStatus === "pending"
                            ? "كل الرسائل والصور في هذا النطاق مرتّبة الآن."
                            : currentLinkStatus === "accepted"
                              ? "عند قبول أي اقتراح ربط سيظهر هنا مع إمكانية فصله أو تحويله إلى منتج."
                              : "الاقتراحات التي تُخفيها تظهر هنا لإعادة ربطها لاحقاً عند الحاجة."
                        }
                      />
                      {groupJid && currentLinkStatus === "pending" ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => onViewModeChange("all")}
                          style={[
                            styles.emptyActionBtn,
                            { backgroundColor: colors.primary },
                          ]}
                        >
                          <Text
                            style={[
                              styles.reviewPrimaryLabel,
                              { color: colors.primaryForeground },
                            ]}
                          >
                            عرض كل الرسائل
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  }
                  ListFooterComponent={
                    activeLinkCursor ? (
                      <Pressable
                        accessibilityRole="button"
                        disabled={loadingMoreLinks}
                        onPress={() => {
                          if (currentLinkStatus === "pending") {
                            void loadPendingReviews({
                              append: true,
                              cursor: activeLinkCursor,
                            });
                          } else {
                            void loadHistoryReviews(currentLinkStatus, {
                              append: true,
                              cursor: activeLinkCursor,
                            });
                          }
                        }}
                        style={[
                          styles.loadMoreBtn,
                          {
                            backgroundColor: colors.card,
                            borderColor: colors.border,
                          },
                        ]}
                      >
                        {loadingMoreLinks ? (
                          <ActivityIndicator
                            size="small"
                            color={colors.primary}
                          />
                        ) : (
                          <Text
                            style={[
                              styles.loadMoreLabel,
                              { color: colors.foreground },
                            ]}
                          >
                            تحميل المزيد
                          </Text>
                        )}
                      </Pressable>
                    ) : undefined
                  }
                />
              )
            ) : loading && groupedMessages.length === 0 ? (
              skeleton
            ) : error && groupedMessages.length === 0 ? (
              <ScrollView contentContainerStyle={styles.emptyWrap}>
                <EmptyState
                  icon="alert-circle"
                  title="تعذر تحميل رسائل المجموعة"
                  body={error}
                />
                <Pressable
                  accessibilityRole="button"
                  onPress={onRefresh}
                  style={[
                    styles.emptyActionBtn,
                    { backgroundColor: colors.primary },
                  ]}
                >
                  <Text
                    style={[
                      styles.reviewPrimaryLabel,
                      { color: colors.primaryForeground },
                    ]}
                  >
                    إعادة المحاولة
                  </Text>
                </Pressable>
              </ScrollView>
            ) : (
              <View style={{ flex: 1, flexDirection: "row" }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <FlatList
                    key={JSON.stringify([
                      groupJid,
                      range,
                      viewMode,
                      senderFilter,
                    ])}
                    ref={messageListRef}
                    maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
                    windowSize={7}
                    initialNumToRender={
                      restoreOffset ? Math.min(groupedMessages.length, 200) : 6
                    }
                    maxToRenderPerBatch={6}
                    scrollEventThrottle={100}
                    onContentSizeChange={(_, height) => {
                      if (
                        pendingOffset.current > 0 &&
                        height > pendingOffset.current
                      ) {
                        messageListRef.current?.scrollToOffset({
                          offset: pendingOffset.current,
                          animated: false,
                        });
                        pendingOffset.current = 0;
                      }
                    }}
                    onScroll={({ nativeEvent }) => {
                      const y = Math.max(0, nativeEvent.contentOffset.y);
                      onOffset(y);
                      setAway(y > 300);
                      if (y > 0) canAutoLoad.current = true;
                    }}
                    onEndReachedThreshold={0.45}
                    onEndReached={() => {
                      if (
                        !canAutoLoad.current ||
                        !hasMore ||
                        error ||
                        loading ||
                        loadingMore ||
                        refreshing ||
                        lastAutoCount.current === hitCount
                      )
                        return;
                      lastAutoCount.current = hitCount;
                      canAutoLoad.current = false;
                      onLoadMore();
                    }}
                    data={groupedMessages}
                    keyExtractor={(item) => item.key}
                    renderItem={renderMessageGroup}
                    contentContainerStyle={[
                      styles.listContent,
                      {
                        paddingBottom:
                          Math.max(insets.bottom, 16) +
                          (selectionMode ? 132 : 84),
                      },
                    ]}
                    onRefresh={handleRefreshAll}
                    refreshing={refreshing}
                    removeClippedSubviews={Platform.OS === "android"}
                    ListEmptyComponent={
                      <View style={styles.emptyWrap}>
                        <EmptyState
                          icon="message-square"
                          title="لا توجد رسائل مطابقة"
                          body={
                            search.trim()
                              ? "جرّب كلمات بحث أخرى أو مسح التصفية."
                              : viewMode === "actionable"
                                ? "لا توجد عروض جديدة بانتظار المراجعة في هذه المجموعة حالياً."
                                : "ستظهر رسائل المجموعة هنا فور اكتمال المزامنة."
                          }
                        />
                        {search.trim() ||
                        viewMode !== "all" ||
                        Object.keys(range).length ||
                        senderFilter !== "all" ? (
                          <Pressable
                            accessibilityRole="button"
                            onPress={() => {
                              onSearchChange("");
                              onRangeChange({});
                              onSenderFilterChange("all");
                              onViewModeChange("all");
                            }}
                            style={[
                              styles.emptyActionBtn,
                              { backgroundColor: colors.primary },
                            ]}
                          >
                            <Text
                              style={[
                                styles.reviewPrimaryLabel,
                                { color: colors.primaryForeground },
                              ]}
                            >
                              عرض كل الرسائل
                            </Text>
                          </Pressable>
                        ) : null}
                      </View>
                    }
                    ListFooterComponent={
                      hitCount || hasMore ? (
                        <View
                          style={{ gap: 6, alignItems: "center", padding: 12 }}
                        >
                          <Text
                            style={{ color: colors.mutedForeground }}
                          >{`تم تحميل ${formatArabicNumber(hitCount)} من ${formatArabicNumber(total)} · المتبقي ${formatArabicNumber(Math.max(0, total - hitCount))}`}</Text>
                          {total > 0 && hasMore ? (
                            <>
                              <View
                                accessibilityRole="progressbar"
                                accessibilityValue={{
                                  min: 0,
                                  max: total,
                                  now: Math.min(hitCount, total),
                                }}
                                style={{
                                  height: 5,
                                  width: "90%",
                                  backgroundColor: colors.border,
                                  borderRadius: 3,
                                }}
                              >
                                <View
                                  style={{
                                    height: 5,
                                    width: `${Math.min(100, (hitCount / total) * 100)}%`,
                                    backgroundColor: colors.primary,
                                    borderRadius: 3,
                                  }}
                                />
                              </View>
                              <Text style={{ color: colors.mutedForeground }}>
                                أقدم رسالة معروضة: {dayLabels.at(-1)}
                              </Text>
                            </>
                          ) : null}
                          {error ? (
                            <Text
                              accessibilityRole="alert"
                              style={{ color: colors.destructive }}
                            >
                              {error}
                            </Text>
                          ) : null}
                          {hasMore ? (
                            <Pressable
                              accessibilityRole="button"
                              disabled={loading || loadingMore}
                              onPress={onLoadMore}
                              style={[
                                styles.loadMoreBtn,
                                {
                                  backgroundColor: colors.card,
                                  borderColor: colors.border,
                                },
                              ]}
                            >
                              {loadingMore || (loading && page > 1) ? (
                                <ActivityIndicator color={colors.primary} />
                              ) : (
                                <Text
                                  style={[
                                    styles.loadMoreLabel,
                                    { color: colors.foreground },
                                  ]}
                                >
                                  {error
                                    ? "إعادة المحاولة"
                                    : `تحميل رسائل أقدم (${formatArabicNumber(Math.min(20, Math.max(0, total - hitCount)))})`}
                                </Text>
                              )}
                            </Pressable>
                          ) : (
                            <Text style={{ color: colors.mutedForeground }}>
                              {search ||
                              viewMode !== "all" ||
                              senderFilter !== "all" ||
                              Object.keys(range).length
                                ? "نهاية النتائج"
                                : "وصلت إلى بداية السجل المحفوظ"}{" "}
                              · {dayLabels.at(-1)}
                            </Text>
                          )}
                        </View>
                      ) : undefined
                    }
                  />
                </View>
                {split && focused ? (
                  <ScrollView
                    key={focused.key}
                    style={{
                      flex: 1.28,
                      minWidth: 0,
                      backgroundColor: colors.secondary,
                    }}
                    contentContainerStyle={{
                      paddingHorizontal: 14,
                      paddingBottom: 100,
                    }}
                  >
                    <Text
                      style={[
                        styles.sheetTitle,
                        { color: colors.foreground, paddingVertical: 12 },
                      ]}
                    >
                      تفاصيل الرسالة · {dayLabels[detailIndex]}
                    </Text>
                    {renderMessageGroup({
                      item: focused,
                      index: detailIndex,
                      detail: true,
                    })}
                  </ScrollView>
                ) : null}
              </View>
            )}
            {!inLinkView &&
            (away || newCount > 0 || range.from) &&
            !selectionMode &&
            !activeNotice ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  messageListRef.current?.scrollToOffset({
                    offset: 0,
                    animated: false,
                  });
                  setAway(false);
                  if (newCount || range.from) {
                    if (range.from)
                      onRangeChange(
                        range.senderId ? { senderId: range.senderId } : {},
                      );
                    else onLatest();
                  }
                }}
                style={{
                  position: "absolute",
                  bottom: Math.max(insets.bottom, 16) + 14,
                  alignSelf: "center",
                  backgroundColor: colors.primary,
                  borderRadius: 22,
                  paddingHorizontal: 18,
                  paddingVertical: 10,
                }}
              >
                <Text style={{ color: colors.primaryForeground }}>
                  {newCount
                    ? `↑ ${formatArabicNumber(newCount)} رسالة جديدة`
                    : "↑ أحدث الرسائل"}
                </Text>
              </Pressable>
            ) : null}

            {/* Floating Notice Toast */}
            {activeNotice ? (
              <View
                style={[
                  styles.toastBanner,
                  {
                    bottom:
                      Math.max(insets.bottom, 12) +
                      (selectionMode || undoRemaining > 0 ? 116 : 10),
                    backgroundColor:
                      activeNotice.tone === "error"
                        ? colors.destructiveSoft
                        : activeNotice.tone === "warning"
                          ? colors.warningSoft
                          : activeNotice.tone === "success"
                            ? colors.accent
                            : colors.blueSoft,
                    borderColor:
                      activeNotice.tone === "error"
                        ? colors.destructive
                        : activeNotice.tone === "warning"
                          ? colors.warning
                          : activeNotice.tone === "success"
                            ? colors.primary
                            : colors.blue,
                  },
                ]}
              >
                <Text
                  style={[styles.toastText, { color: colors.foreground }]}
                  numberOfLines={2}
                >
                  {activeNotice.message}
                </Text>
                {activeNotice.actionLabel && activeNotice.onAction ? (
                  <Pressable
                    accessibilityRole="button"
                    hitSlop={8}
                    onPress={activeNotice.onAction}
                  >
                    {/* The toast surface is one of the soft tints (`accent`,
                    `warningSoft`, `blueSoft`) where `primary` only clears AA in
                    the dark palette; `accentForeground` is the token for tinted
                    surfaces. */}
                    <Text
                      style={[
                        styles.toastAction,
                        { color: colors.accentForeground },
                      ]}
                    >
                      {activeNotice.actionLabel}
                    </Text>
                  </Pressable>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="إخفاء الإشعار"
                  hitSlop={8}
                  onPress={() => {
                    setLocalNotice(null);
                    onDismissNotice?.();
                  }}
                >
                  <Icon name="x" size={14} color={colors.mutedForeground} />
                </Pressable>
              </View>
            ) : null}

            {/* Contextual Bottom Bar: 5s Undo OR Batch Action */}
            {undoState && undoRemaining > 0 && !selectionMode ? (
              <View
                style={[
                  styles.bottomBar,
                  {
                    backgroundColor: colors.foreground,
                    paddingBottom: Math.max(insets.bottom, 12),
                  },
                ]}
              >
                <Text style={[styles.undoText, { color: colors.background }]}>
                  {undoState.kind === "member"
                    ? `تم فصل الوسائط (${formatArabicNumber(undoRemaining)} ث)`
                    : `تم حفظ الربط (${formatArabicNumber(undoRemaining)} ث)`}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void handleUndoBannerPress()}
                  style={[styles.undoBtn, { backgroundColor: colors.primary }]}
                >
                  <Text
                    style={[
                      styles.undoBtnLabel,
                      { color: colors.primaryForeground },
                    ]}
                  >
                    تراجع
                  </Text>
                </Pressable>
              </View>
            ) : null}

            {selectionMode ? (
              <View
                style={[
                  styles.bottomBar,
                  {
                    backgroundColor: colors.card,
                    borderTopColor: colors.border,
                    borderTopWidth: 1,
                    paddingBottom: Math.max(insets.bottom, 10),
                  },
                ]}
              >
                <Text
                  accessibilityLiveRegion="polite"
                  style={{ color: colors.foreground, fontSize: 13 }}
                >
                  {inLinkView
                    ? `المحدّد ${selectedLinkIdList.length} من ${pendingItems.length} اقتراحات محمّلة`
                    : `البطاقات المحمّلة: ${groupedMessages.length} · المؤهلة: ${convertibleMessageIds.length} · المستبعدة: ${groupedMessages.length - convertibleMessageIds.length}`}
                </Text>
                <View style={styles.optionRow}>
                  {inLinkView ? (
                    <>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="تحديد كل الاقتراحات أو إلغاء التحديد"
                        onPress={() => {
                          if (
                            selectedLinkIdList.length === pendingItems.length
                          ) {
                            setSelectedLinkIds({});
                          } else {
                            const next: Record<string, true> = {};
                            pendingItems.forEach((item) => {
                              next[item.id] = true;
                            });
                            setSelectedLinkIds(next);
                          }
                        }}
                      >
                        <Text
                          style={[
                            styles.selectAllLink,
                            { color: colors.primary },
                          ]}
                        >
                          {selectedLinkIdList.length === pendingItems.length
                            ? "إلغاء الكل"
                            : "تحديد الكل"}
                        </Text>
                      </Pressable>
                      <View style={styles.batchBtnsRow}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{
                            disabled:
                              selectedLinkIdList.length === 0 ||
                              Boolean(effectiveDecisionPending),
                          }}
                          disabled={
                            selectedLinkIdList.length === 0 ||
                            Boolean(effectiveDecisionPending)
                          }
                          onPress={() =>
                            void handleBatchLinkDecision("dismissed")
                          }
                          style={[
                            styles.reviewSecondaryBtn,
                            {
                              borderColor: colors.controlBorder,
                              opacity:
                                selectedLinkIdList.length === 0 ||
                                effectiveDecisionPending
                                  ? 0.45
                                  : 1,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.reviewSecondaryLabel,
                              { color: colors.foreground },
                            ]}
                          >
                            إخفاء (
                            {formatArabicNumber(selectedLinkIdList.length)})
                          </Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{
                            disabled:
                              selectedLinkIdList.length === 0 ||
                              Boolean(effectiveDecisionPending),
                          }}
                          disabled={
                            selectedLinkIdList.length === 0 ||
                            Boolean(effectiveDecisionPending)
                          }
                          onPress={() =>
                            void handleBatchLinkDecision("accepted")
                          }
                          style={[
                            styles.batchPrimaryBtn,
                            {
                              backgroundColor: colors.primary,
                              opacity:
                                selectedLinkIdList.length === 0 ||
                                effectiveDecisionPending
                                  ? 0.45
                                  : 1,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.reviewPrimaryLabel,
                              { color: colors.primaryForeground },
                            ]}
                          >
                            ربط ({formatArabicNumber(selectedLinkIdList.length)}
                            )
                          </Text>
                        </Pressable>
                      </View>
                    </>
                  ) : (
                    <>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="تحديد كل الرسائل القابلة للتحويل أو إلغاء التحديد"
                        onPress={() => {
                          if (
                            selectedMessageIdList.length ===
                            convertibleMessageIds.length
                          ) {
                            setSelectedMessageIds({});
                          } else {
                            const next: Record<string, boolean> = {};
                            convertibleMessageIds.forEach((id) => {
                              next[id] = true;
                            });
                            setSelectedMessageIds(next);
                          }
                        }}
                      >
                        <Text
                          style={[
                            styles.selectAllLink,
                            { color: colors.primary },
                          ]}
                        >
                          {selectedMessageIdList.length ===
                          convertibleMessageIds.length
                            ? "إلغاء الكل"
                            : "تحديد الكل"}
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{
                          disabled:
                            selectedMessageIdList.length === 0 ||
                            batchConverting,
                        }}
                        disabled={
                          selectedMessageIdList.length === 0 || batchConverting
                        }
                        onPress={() => void handleBatchConvert()}
                        style={[
                          styles.batchPrimaryBtn,
                          {
                            backgroundColor: colors.primary,
                            opacity:
                              selectedMessageIdList.length === 0 ||
                              batchConverting
                                ? 0.5
                                : 1,
                          },
                        ]}
                      >
                        {batchConverting ? (
                          <ActivityIndicator
                            size="small"
                            color={colors.primaryForeground}
                          />
                        ) : (
                          <>
                            <Icon
                              name="sparkles"
                              size={14}
                              color={colors.primaryForeground}
                            />
                            <Text
                              style={[
                                styles.reviewPrimaryLabel,
                                { color: colors.primaryForeground },
                              ]}
                            >
                              إضافة للمراجعة (
                              {formatArabicNumber(selectedMessageIdList.length)}
                              )
                            </Text>
                          </>
                        )}
                      </Pressable>
                    </>
                  )}
                </View>
              </View>
            ) : null}
          </View>
        </View>
        {tools ? (
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : undefined}
            style={[
              StyleSheet.absoluteFill,
              {
                justifyContent: "flex-end",
                alignItems: width >= 768 ? "flex-end" : "stretch",
                paddingTop: Math.max(12, insets.top),
              },
            ]}
            accessibilityViewIsModal
          >
            <Pressable
              accessibilityLabel="إغلاق اللوحة"
              accessibilityRole="button"
              onPress={() => setTools(null)}
              style={[
                StyleSheet.absoluteFill,
                { backgroundColor: "rgba(0,0,0,0.44)" },
              ]}
            />
            <View
              style={[
                styles.sheet,
                {
                  backgroundColor: colors.card,
                  paddingBottom: Math.max(12, insets.bottom),
                  maxHeight: height < 500 ? "100%" : "92%",
                },
                width >= 768 && { width: 430, height: "100%" },
              ]}
            >
              <View
                style={[styles.header, { borderBottomColor: colors.border }]}
              >
                <Text
                  accessibilityRole="header"
                  style={[
                    styles.headerTitle,
                    { flex: 1, color: colors.foreground },
                  ]}
                >
                  {panelTitles[tools]}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="إغلاق"
                  onPress={() => setTools(null)}
                  style={[styles.headerIconBtn, { borderColor: colors.border }]}
                >
                  <Icon name="x" color={colors.foreground} size={20} />
                </Pressable>
              </View>
              <ScrollView
                key={tools}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{ paddingVertical: 12, gap: 8 }}
              >
                {tools === "settings" && activeNotice ? (
                  <Text
                    accessibilityLiveRegion="polite"
                    style={[
                      styles.sheetTitle,
                      {
                        color:
                          activeNotice.tone === "error"
                            ? colors.destructive
                            : colors.foreground,
                      },
                    ]}
                  >
                    {activeNotice.message}
                  </Text>
                ) : null}
                {tools === "groups" ? groupList : null}
                {tools === "actions" ? (
                  <>
                    <Text
                      style={[styles.sheetTitle, { color: colors.foreground }]}
                    >
                      {headerTitle}
                    </Text>
                    {option(
                      "تحديث الرسائل",
                      () => {
                        setTools(null);
                        handleRefreshAll();
                      },
                      false,
                      refreshing || loading || pendingLoading,
                    )}
                    {!inLinkView
                      ? option(
                          compact ? "العرض التفصيلي" : "العرض المختصر",
                          () => {
                            setCompact(!compact);
                            setTools(null);
                          },
                        )
                      : null}
                    {onImport && groupJid
                      ? option("استيراد السجل من واتساب", () => {
                          setAutomation(false);
                          setTools("archive");
                        })
                      : null}
                    {activeGroupId
                      ? option(panelTitles.settings, () => setTools("settings"))
                      : null}
                    {availableGroups.length
                      ? option("تبديل المجموعة", () => setTools("groups"))
                      : null}
                  </>
                ) : null}
                {tools === "filters" ? (
                  <>
                    {!inLinkView && groupJid ? (
                      <>
                        {option(
                          "الفترة الزمنية",
                          () => {
                            setPickingEnd(null);
                            setDateError(false);
                            setTools("dates");
                          },
                          Boolean(range.from),
                        )}
                        {option(
                          "اختيار المرسل",
                          () => {
                            setSellerQuery("");
                            setTools("senders");
                          },
                          Boolean(range.senderId || senderFilter !== "all"),
                        )}
                      </>
                    ) : null}
                    {categories.map(([title, keys]) => (
                      <View key={title} style={{ gap: 6 }}>
                        <Text
                          style={[
                            styles.sheetTitle,
                            { color: colors.foreground },
                          ]}
                        >
                          {title}
                        </Text>
                        <View style={styles.senderMenuRow}>
                          {filterChips
                            .filter((c) => keys.includes(c.key))
                            .map((c) => button(c.key, c.label, c.count))}
                        </View>
                      </View>
                    ))}
                    {option("مسح التصفية", clearFilters)}
                  </>
                ) : null}
                <WhatsAppGroupSettingsPanel
                  visible={tools === "settings" && Boolean(activeGroupId)}
                  reloadKey={activeGroup?.savedMessageCount ?? 0}
                  groupId={activeGroupId}
                  groupJid={groupJid}
                  instanceName={instanceName}
                  automation={effectiveAutomation}
                  automationSaving={automationSaving}
                  autoUndone24h={autoUndone24h}
                  onAutomationChange={(mode) =>
                    void handleAutomationChange(mode)
                  }
                  onWorkflowMutated={onWorkflowMutated}
                  onRefreshReviews={refreshActiveReviewsSilently}
                  onNotice={showToast}
                />
                {tools === "dates" || tools === "archive" ? (
                  <View
                    style={{
                      paddingHorizontal: 14,
                      paddingVertical: 6,
                      gap: 6,
                    }}
                  >
                    <View style={styles.wrap}>
                      {(tools === "archive"
                        ? ([1, 3, 7, 30] as const)
                        : ([0, 1, 7, 30] as const)
                      ).map((n) => (
                        <Pressable
                          key={n}
                          accessibilityRole="button"
                          accessibilityState={{
                            selected: tools === "archive" && days === n,
                          }}
                          onPress={() => {
                            if (tools === "archive" && n !== 0) setDays(n);
                            else if (n !== 3) {
                              setCustomDate("");
                              setCustomEnd("");
                              onRangeChange({ ...range, ...messageDays(n) });
                              setTools(null);
                            }
                          }}
                          style={{
                            padding: 10,
                            width: "48%",
                            alignItems: "center",
                            minHeight: 44,
                            borderRadius: 12,
                            backgroundColor:
                              tools === "archive" && days === n
                                ? colors.primary
                                : colors.background,
                          }}
                        >
                          <Text
                            style={{
                              color:
                                tools === "archive" && days === n
                                  ? colors.primaryForeground
                                  : colors.foreground,
                            }}
                          >
                            {n === 0
                              ? "اليوم"
                              : n === 1
                                ? tools === "archive"
                                  ? "آخر 24 ساعة"
                                  : "أمس"
                                : `آخر ${n} ${n === 30 ? "يومًا" : "أيام"}`}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                    {tools === "dates" ? (
                      <>
                        <Text style={{ color: colors.foreground }}>
                          اختر يومًا أو حدّد بداية الفترة ونهايتها
                        </Text>
                        {[false, true].map((end) => (
                          <View
                            key={String(end)}
                            style={[styles.optionRow, { marginHorizontal: 14 }]}
                          >
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={
                                end ? "تقويم النهاية" : "تقويم البداية"
                              }
                              accessibilityState={{
                                expanded: pickingEnd === end,
                              }}
                              onPress={() => {
                                const chosen = messageDays(
                                  end ? customEnd : customDate,
                                );
                                setCalendar(
                                  chosen ? new Date(chosen.from) : new Date(),
                                );
                                setPickingEnd(pickingEnd === end ? null : end);
                              }}
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                minHeight: 44,
                                gap: 6,
                              }}
                            >
                              <Icon
                                name="calendar"
                                size={18}
                                color={colors.primary}
                              />
                              <Text style={{ color: colors.primary }}>
                                {end ? "إلى (اختياري)" : "من"}
                              </Text>
                            </Pressable>
                            <TextInput
                              onFocus={() => setPickingEnd(null)}
                              accessibilityLabel={
                                end ? "تاريخ النهاية" : "تاريخ الرسائل"
                              }
                              placeholder="YYYY-MM-DD"
                              placeholderTextColor={colors.mutedForeground}
                              value={end ? customEnd : customDate}
                              onChangeText={(v) => {
                                (end ? setCustomEnd : setCustomDate)(v);
                                setDateError(false);
                              }}
                              maxLength={10}
                              style={[
                                styles.dateField,
                                { flex: 1, marginHorizontal: 0 },
                                {
                                  color: colors.foreground,
                                  borderColor: colors.controlBorder,
                                },
                              ]}
                            />
                          </View>
                        ))}
                        {pickingEnd !== null ? (
                          <MessageCalendar
                            month={calendar}
                            setMonth={setCalendar}
                            onPick={(value) => {
                              (pickingEnd ? setCustomEnd : setCustomDate)(
                                value,
                              );
                              setPickingEnd(null);
                              setDateError(false);
                            }}
                          />
                        ) : null}
                        {dateError ? (
                          <Text
                            accessibilityRole="alert"
                            style={{ color: colors.destructive }}
                          >
                            أدخل تاريخًا صحيحًا غير مستقبلي بصيغة سنة-شهر-يوم،
                            والنهاية لا تسبق البداية.
                          </Text>
                        ) : null}
                        {option(
                          "تطبيق الفترة",
                          () => {
                            const start = messageDays(customDate),
                              end = customEnd.trim()
                                ? messageDays(customEnd)
                                : start;
                            if (!start || !end || end.from < start.from) {
                              setDateError(true);
                              return;
                            }
                            onRangeChange({
                              ...range,
                              from: start.from,
                              until: end.until,
                            });
                            setTools(null);
                          },
                          true,
                        )}
                        {option("مسح التاريخ", clearDates)}
                      </>
                    ) : (
                      <>
                        <Text style={{ color: colors.mutedForeground }}>
                          السجل المتاح لدى واتساب فقط · حتى 500 رسالة جديدة. أعد
                          الاستيراد لمتابعة ما تبقّى.
                        </Text>
                        {[false, true].map((auto) => (
                          <View key={String(auto)} style={styles.optionRow}>
                            <Text style={{ flex: 1, color: colors.foreground }}>
                              {auto
                                ? "السماح بأتمتة المجموعة"
                                : "تنزيل الوسائط المفعّلة في المزامنة"}
                            </Text>
                            <AppSwitch
                              accessibilityLabel={
                                auto
                                  ? "السماح بأتمتة المجموعة"
                                  : "تنزيل الوسائط"
                              }
                              value={auto ? automation : media}
                              onValueChange={auto ? setAutomation : setMedia}
                            />
                          </View>
                        ))}
                        <Text
                          style={{
                            color: automation
                              ? colors.warning
                              : colors.mutedForeground,
                          }}
                        >
                          {automation
                            ? "قد تستهلك الأتمتة من حصة الذكاء الاصطناعي."
                            : "الاستيراد دون أتمتة لا يبدأ التحليل."}
                        </Text>
                        <Pressable
                          accessibilityRole="button"
                          disabled={!onImport}
                          style={{
                            backgroundColor: colors.primary,
                            padding: 10,
                            borderRadius: 12,
                          }}
                          onPress={() => {
                            onImport?.({ days, media, automation, limit: 500 });
                            setTools(null);
                            setAutomation(false);
                          }}
                        >
                          <Text
                            style={{
                              textAlign: "center",
                              color: colors.primaryForeground,
                            }}
                          >
                            بدء استيراد سجل هذه المجموعة
                          </Text>
                        </Pressable>
                      </>
                    )}
                  </View>
                ) : null}
                {tools === "senders" && !inLinkView ? (
                  <>
                    <TextInput
                      accessibilityLabel="بحث عن مرسل"
                      placeholder="بحث في مرسلي الرسائل المحمّلة"
                      placeholderTextColor={colors.mutedForeground}
                      style={[
                        styles.dateField,
                        {
                          color: colors.foreground,
                          borderColor: colors.controlBorder,
                          writingDirection: "rtl",
                          textAlign: "right",
                        },
                      ]}
                      value={sellerQuery}
                      onChangeText={setSellerQuery}
                    />
                    <View style={styles.senderMenuRow}>
                      {(
                        [
                          ["all", "كل المُرسلين"],
                          ["merchant", "من رقمي"],
                          ["customer", "مشاركون آخرون"],
                        ] as const
                      ).map(([value, label]) => {
                        const active =
                          !range.senderId && senderFilter === value;
                        return (
                          <Pressable
                            key={value}
                            accessibilityRole="radio"
                            accessibilityState={{ checked: active }}
                            onPress={() => {
                              onRangeChange(
                                range.from
                                  ? { from: range.from, until: range.until }
                                  : {},
                              );
                              onSenderFilterChange(value);
                              setTools(null);
                            }}
                            style={[
                              styles.miniPill,
                              {
                                backgroundColor: active
                                  ? colors.primary
                                  : colors.background,
                                borderColor: active
                                  ? colors.primary
                                  : colors.controlBorder,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.miniPillText,
                                {
                                  color: active
                                    ? colors.primaryForeground
                                    : colors.foreground,
                                },
                              ]}
                            >
                              {label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                    <View style={styles.senderMenuRow}>
                      {[...sellers]
                        .filter(([id, name]) =>
                          `${name} ${id}`
                            .toLowerCase()
                            .includes(sellerQuery.trim().toLowerCase()),
                        )
                        .map(([id, name]) => (
                          <Pressable
                            key={id}
                            accessibilityRole="button"
                            onPress={() => {
                              onSenderFilterChange("all");
                              onRangeChange({ ...range, senderId: id });
                              setSellerName(name);
                              setTools(null);
                            }}
                            style={[
                              styles.filterChip,
                              { borderColor: colors.controlBorder },
                            ]}
                          >
                            <Text
                              numberOfLines={1}
                              style={{ color: colors.primary }}
                            >
                              {name}
                            </Text>
                          </Pressable>
                        ))}
                    </View>
                  </>
                ) : null}
              </ScrollView>
            </View>
          </KeyboardAvoidingView>
        ) : null}
        {/* Embedded lightbox remains inside the group modal to avoid nested iOS modals. */}
        <WhatsAppMediaLightbox
          lightbox={lightbox}
          setLightbox={setLightbox}
          topInset={insets.top}
          bottomInset={insets.bottom}
        />
      </View>
    </Modal>
  );
}
