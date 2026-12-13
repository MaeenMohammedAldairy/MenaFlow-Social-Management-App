import type { WhatsAppLinkReviewPageSummaryProcessing } from "@workspace/api-client-react";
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
  type WhatsAppLinkReviewItem,
  type WhatsAppMessage,
} from "@workspace/api-client-react";
import {
  saveLinkWork,
  type PlannedLink,
  type LinkWork,
} from "@/lib/whatsapp-link-review-work";
import { WhatsAppWorkspaceNotice } from "./WhatsAppWorkspaceNotice";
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
  reviewTier,
  canAcceptReviews,
  reviewPhotoSelection,
  buildAcceptLinkDecisions,
  describeLinkReviewBatchOutcome,
  describeLinkReviewMergeNotice,
  formatSenderIdentity,
  isUndoWindowOpen,
  linkAutomationDescriptionAr,
  linkAutomationLabelAr,
  linkEvidenceChips,
  linkActionLabel,
  undirectedMessagePairKey,
  LINK_REVIEW_UNDO_WINDOW_MS,
  describeLinkSuccess,
  type LinkAutomationMode,
} from "@/lib/whatsapp-link-review-copy";
import {
  WhatsAppMessageGroupCard,
  WhatsAppBundleEditor,
  type InlineSuggestionDecisionInput,
  type LightboxMediaItem,
  LinkEvidence,
  RejectLinkButton,
} from "./WhatsAppMessageGroupCard";
import {
  WhatsAppMediaLightbox,
  type WhatsAppLightboxState,
} from "./WhatsAppMediaLightbox";
import { WhatsAppProductReviewCard } from "./WhatsAppProductReviewCard";
import { WhatsAppOlderMessagesFooter } from "./WhatsAppOlderMessagesFooter";
import { WhatsAppMessageSearchRow } from "./WhatsAppMessageSearchRow";

import { WhatsAppGroupSettingsPanel } from "./WhatsAppGroupSettingsPanel";
import {
  WhatsAppMessageFilters,
  selectedMessageFilters,
  withMessageFilters,
  periodLabel,
} from "./WhatsAppMessageFilters";
import { messageDayLabel } from "@/lib/whatsapp-message-days";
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
export type MessageRange = {
  from?: string;
  until?: string;
  senderId?: string;
  additionalFilters?: string;
};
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
      message: string;
      pairs: Array<{ firstMessageId: string; secondMessageId: string }>;
      acceptedAtMs: number;
    }
  | {
      kind: "member";
      destination?: string;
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

function newMessagesLabel(count: number) {
  if (count === 1) return "عرض رسالة جديدة";
  if (count === 2) return "عرض رسالتين جديدتين";
  return `عرض ${formatArabicNumber(count)} ${count % 100 >= 3 && count % 100 <= 10 ? "رسائل جديدة" : "رسالة جديدة"}`;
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
  syncPolicy?: {syncMessagesEnabled?: boolean;syncImagesEnabled?: boolean;syncVideosEnabled?: boolean};
  visible: boolean;
  instanceName?: string | null;
  groupJid: string | null;
  groupName: string;
  availableGroups?: SwitchableWhatsAppGroup[];
  onSelectGroup?: (group: SwitchableWhatsAppGroup) => void;
  onSelectAllGroups?: () => void;
  viewMode: WorkspaceViewMode;
  messageMode?: GroupMessagesFilter;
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

export function WhatsAppGroupWorkspaceModal({
  syncPolicy,
  visible,
  instanceName,
  groupJid,
  groupName,
  availableGroups = [],
  onSelectGroup,
  onSelectAllGroups,
  viewMode,
  messageMode,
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
    bundle: "تعديل الحزمة",
    analysis: "تفاصيل الاقتراحات",
    groups: "المجموعات",
    settings: "إعدادات الربط والمُرسلين",
    filters: "تصفية",
    archive: "استيراد من واتساب",
    dates: "الفترة الزمنية",
    senders: "اختيار المرسل",
  };
  const [tools, setTools] = useState<keyof typeof panelTitles | null>(null);
  const [analysisId, setAnalysisId] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const editBundle = useCallback((id: string) => {
    setEditId(id);
    setTools("bundle");
  }, []);
  const [compact, setCompact] = useState(false);
  const [detailKey, setDetailKey] = useState<string | null>(null);
  const [sellerName, setSellerName] = useState("");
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
    setSellerName("");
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
  const [processing, setProcessing] = useState<WhatsAppLinkReviewPageSummaryProcessing>();
  const [undoPercent, setUndoPercent] = useState<number | null>(null);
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
  const [excludedSuggestions, setExcludedSuggestions] = useState<
    Record<string, true>
  >({});
  useEffect(() => {
    setExcludedSuggestions({});
    setUncheckedReviewPhotos({});
  }, [visible, groupJid, instanceName]);
  const toggleReviewPhoto = useCallback(
    (itemId: string, messageId: string, startAlbum?: string[]) => {
      setUncheckedReviewPhotos((curr) => {
        // Enabling a single tile of a previously excluded album must not
        // silently select the rest of the album.
        if (startAlbum) {
          const omitted = Object.fromEntries(
            startAlbum
              .filter((id) => id !== messageId)
              .map((id) => [id, true as const]),
          );
          return { ...curr, [itemId]: omitted };
        }
        const next = { ...curr[itemId] };
        if (next[messageId]) delete next[messageId];
        else next[messageId] = true;
        return { ...curr, [itemId]: next };
      });
    },
    [],
  );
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
  const [retry, setRetry] = useState<LinkWork | null>(null);
  // A new identity even when the same group is closed and immediately reopened.
  const scope = useMemo(
    () => ({ visible, groupJid, instanceName }),
    [visible, groupJid, instanceName],
  );
  const currentScope = useRef<typeof scope | null>(scope);
  const running = useRef(false);
  React.useLayoutEffect(() => {
    currentScope.current = scope;
    running.current = false;
    setLocalDecisionPending(null);
    setLocalNotice(null);
    setRetry(null);
    setUndoState(null);
    return () => {
      currentScope.current = null;
    };
  }, [scope]);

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

  // Failures and actionable notices remain until dismissed or resolved.
  useEffect(() => {
    if (
      !localNotice ||
      retry ||
      localNotice.tone === "error" ||
      localNotice.onAction
    )
      return;
    const timer = setTimeout(() => setLocalNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [localNotice, retry]);

  // Reset transient overlays when closed
  useEffect(() => {
    if (!visible) {
      setTools(null);
      setSelectionMode(false);
      setSelectedMessageIds({});
      setSelectedLinkIds({});
      setLightbox(null);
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
    setPendingItems([]);
    setHistoryItems([]);
    setPendingCursor(null);
    setHistoryCursor(null);
    setLoadingMoreLinks(false);
    setSummaryPendingTotal(null);
    setProcessing(undefined);
    setUndoPercent(null);
    setAutoUndone24h(0);
    pendingReqRef.current++;
    historyReqRef.current++;
  }, [activeGroupId]);

  useEffect(() => {
    if (!undoState) return;
    const timer = setTimeout(
      () => setUndoState((current) => (current === undoState ? null : current)),
      Math.max(
        0,
        undoState.acceptedAtMs + LINK_REVIEW_UNDO_WINDOW_MS - Date.now(),
      ),
    );
    return () => clearTimeout(timer);
  }, [undoState]);

  const showManualStats = isManualMode && tools === "settings";
  const loadPendingReviews = useCallback(
    async (options?: {
      append?: boolean;
      cursor?: string | null;
      silent?: boolean;
    }) => {
      if (!visible) return;
      const reqId = ++pendingReqRef.current;
      if (isManualMode) {
        setPendingItems([]);
        setPendingCursor(null);
        setPendingError(null);
        setPendingLoading(false);
        setLoadingMoreLinks(false);
        setSummaryPendingTotal(0);
        if (!showManualStats) return;
      }
      // An optimistic mode change must not reload the previous mode's cards.
      if (automationSaving) return;
      const append = Boolean(options?.append && options.cursor);
      if (append) setLoadingMoreLinks(true);
      else if (!options?.silent && !isManualMode) setPendingLoading(true);
      if (!append) setPendingError(null);
      try {
        const res = await listWhatsAppLinkReviews({
          status: "pending",
          limit: isManualMode ? 1 : 40,
          ...(activeGroupId ? { groupId: activeGroupId } : {}),
          ...(append && options?.cursor ? { cursor: options.cursor } : {}),
        });
        if (reqId !== pendingReqRef.current) return;
        setProcessing(res.summary.processing);
        setUndoPercent(res.summary.recentAutoLinkUndoPercent ?? null);
        setAutoUndone24h(res.summary.autoLinksUndoneWithin24h);
        if (isManualMode) return;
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
    [activeGroupId, automationSaving, isManualMode, showManualStats, visible],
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
        setProcessing(res.summary.processing);
        setUndoPercent(res.summary.recentAutoLinkUndoPercent ?? null);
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

  const editing =
    tools === "bundle"
      ? groupedMessages.find((g) => g.contentBundleId === editId)
      : undefined;
  useEffect(() => {
    if (tools === "bundle" && !editing && !bundleMemberPendingKey)
      setTools(null);
  }, [tools, editing, bundleMemberPendingKey]);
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

  const [tier, setTier] = useState<"all" | "strong" | "review" | "conflict">("all");
  useEffect(() => { setTier("all"); }, [activeGroupId,viewMode]);
  const filteredPending = useMemo(() => tier === "all" ? pendingItems : pendingItems.filter(item => reviewTier(item) === tier), [tier,pendingItems]);
  const selectedReviews = useMemo(
    () => filteredPending.filter((item) => selectedLinkIds[item.id]),
    [filteredPending, selectedLinkIds],
  );
  const validSelection = canAcceptReviews(
    selectedReviews,
    uncheckedReviewPhotos,
  );
  const canSubmitSelection = validSelection && !effectiveDecisionPending;

  const inLinkView = isLinkReviewView(viewMode);
  const currentLinkStatus = linkStatusForView(viewMode);

  const showToast = useCallback(
    (
      tone: GroupMessagesInlineNotice["tone"],
      message: string,
      actionLabel?: string,
      onAction?: () => void,
    ) => {
      if (scope !== currentScope.current) return;
      setRetry(null);
      setLocalNotice({ id: Date.now(), tone, message, actionLabel, onAction });
    },
    [scope],
  );

  const refreshActiveReviewsSilently = useCallback(async () => {
    await loadPendingReviews({ silent: true });
    if (viewMode === "links_accepted") {
      await loadHistoryReviews("accepted", { silent: true });
    } else if (viewMode === "links_dismissed") {
      await loadHistoryReviews("dismissed", { silent: true });
    }
  }, [loadHistoryReviews, loadPendingReviews, viewMode]);

  // Keep the exact submitted edges and album exclusions, not the original selection:
  // retrying a partial batch must never replay an already confirmed edge.
  const applyWork = useCallback(
    async (work: LinkWork) => {
      if (
        effectiveDecisionPending ||
        running.current ||
        scope !== currentScope.current ||
        !scope.visible
      )
        return;
      running.current = true;
      setLocalDecisionPending(work.busyKey);
      setLocalNotice(null);
      setRetry(null);
      setUndoState(null);
      const { links } = work;
      const decision = links[0]?.input.decision;
      try {
        const {
          saved,
          failed,
          merged,
          changedIds,
          retry: remaining,
        } = await saveLinkWork(work, {
          single: decideWhatsAppContentAssociation,
          batch: decideWhatsAppContentAssociationsBatch,
          members: updateWhatsAppBundleMembers,
        });
        const current = () => currentScope.current === scope;
        if (current()) {
          const removed = new Set(saved.map((link) => link.reviewKey));
          for (const link of failed) removed.delete(link.reviewKey);
          const removedItems = new Set(
            pendingItems
              .filter((item) => {
                const id =
                  item.candidateMessage?.id ?? item.candidateMessageIds[0];
                return (
                  id &&
                  removed.has(
                    undirectedMessagePairKey(item.sourceMessage.id, id),
                  )
                );
              })
              .map((item) => item.id),
          );
          if (removedItems.size) {
            setPendingItems((curr) =>
              curr.filter((item) => !removedItems.has(item.id)),
            );
            setSummaryPendingTotal((total) =>
              total === null ? null : Math.max(0, total - removedItems.size),
            );
          }
          setSelectedLinkIds({});
          const partial = describeLinkReviewBatchOutcome(
            { succeeded: saved, failed },
            decision === "accepted",
          );
          if (remaining) {
            haptic("warning");
            const message = [
              partial,
              remaining.exclusions.size ? "تعذّر حفظ استبعاد بعض الصور." : null,
            ]
              .filter(Boolean)
              .join(" ");
            showToast(saved.length ? "warning" : "error", message);
            setRetry(remaining);
          } else if (decision === "accepted") {
            haptic("success");
            setUndoState({
              kind: "link",
              pairs: saved.map((link) => link.input),
              acceptedAtMs: Date.now(),
              message:
                describeLinkReviewMergeNotice(merged) ??
                describeLinkSuccess(saved.length),
            });
          } else if (decision === "dismissed") {
            haptic("light");
            showToast(
              "info",
              saved.length === 1
                ? "تم إخفاء الاقتراح. يمكنك إعادة الربط من «مُخفاة»."
                : `تم الإخفاء (${formatArabicNumber(saved.length)}). يمكنك إعادة الربط من «مُخفاة».`,
            );
          } else if (decision === "rejected") {
            haptic("warning");
            showToast("info", "تم استبعاد الاقتراح نهائياً.");
          } else showToast("success", "تم حفظ استبعاد الصور.");
        }
        // Cache refresh is not another decision. A failed refresh must never offer to replay writes.
        void Promise.allSettled([
          onWorkflowMutated({
            changedIds,
            reloadMessages: current() && Boolean(groupJid),
            includeSyncStatus: true,
            includeProducts: true,
          }),
          current() ? refreshActiveReviewsSilently() : undefined,
        ]);
      } finally {
        if (scope === currentScope.current) {
          running.current = false;
          setLocalDecisionPending(null);
        }
      }
    },
    [
      effectiveDecisionPending,
      scope,
      pendingItems,
      showToast,
      onWorkflowMutated,
      groupJid,
      refreshActiveReviewsSilently,
    ],
  );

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
      const links: PlannedLink[] = [];
      for (const target of targets) {
        const item = target.hydratedItem;
        const album = item?.evidence?.candidateMediaGroupId;
        const reviewKey = undirectedMessagePairKey(
          target.sourceMessageId,
          target.candidateMessageId,
        );
        if (decision !== "accepted") {
          links.push({
            reviewKey,
            excluded: [],
            input: {
              firstMessageId: target.sourceMessageId,
              secondMessageId: target.candidateMessageId,
              decision,
            },
          });
          continue;
        }
        const plan = buildAcceptLinkDecisions({
          sourceMessageId: target.sourceMessageId,
          candidateMessageId: target.candidateMessageId,
          candidateMessageIds:
            target.candidatePhotoIds ??
            (item?.candidateMessageIds.length
              ? item.candidateMessageIds
              : item?.candidateMessage?.media?.map((m) => m.messageId)),
          checkedMessageIds: target.checkedPhotoIds,
          isConfirmedAlbum:
            album === undefined ||
            (typeof album === "string" && album.trim().length > 0),
        });
        if (!plan.decisions.length) {
          showToast("warning", "اختر صورة واحدة على الأقل للربط.");
          return;
        }
        for (const input of plan.decisions)
          links.push({ input, excluded: plan.excludedMessageIds, reviewKey });
      }
      if (links.length)
        await applyWork({
          links,
          exclusions: new Map(),
          single: targets.length === 1,
          busyKey,
        });
    },
    [applyWork, showToast],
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
    async (bundleId: string, messageIds: string[], included: boolean,
      choice?: {coverMediaId?:string; primaryAd?:boolean; moveToBundleId?:string}) => {
      if (bundleMemberPendingKey || !messageIds.length) return false;
      const key = `${bundleId}:${messageIds[0]}`;
      setBundleMemberPendingKey(key);
      try {
        await updateWhatsAppBundleMembers(bundleId, {
          ...(choice?.moveToBundleId ? {moveToBundleId:choice.moveToBundleId} : {}),
          updates: messageIds.map((messageId) => ({ messageId, included,
            ...(choice?.primaryAd ? {primaryAd:true} : {}),
            ...(choice?.coverMediaId ? {coverMediaId:choice.coverMediaId} : {}),
          })),
        });
        if (scope !== currentScope.current) return true;
        haptic(included ? "success" : "light");
        if (choice && included) {
          setTools(null);
          showToast("success",choice.coverMediaId ? "حُفظ غلاف الحزمة." : choice.primaryAd ? "حُفظ الإعلان الأساسي." : "أُعيدت الصور إلى الحزمة الأصلية.");
        } else if (!included) {
          setTools((current) => (current === "bundle" ? null : current));
        } else {
          showToast("success", "تمت إعادة تضمين الرسالة ومرفقاتها في الحزمة.");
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
        ]).catch(() => showToast("warning", "حُفظ التغيير. حدّث الرسائل لعرضه."));
        if (!included && scope === currentScope.current)
          setUndoState({
            kind: "member",
            destination:choice?.moveToBundleId,
            bundleId,
            messageIds,
            acceptedAtMs: Date.now(),
          });
        return true;
      } catch (err) {
        haptic("warning");
        // Detach errors stay in the editor, where the selection can be retried.
        if (included) {
          showToast(
            "error",
            formatUserErrorMessage(err, "تعذرت إعادة تضمين الرسالة."),
          );
        }
        return false;
      } finally {
        setBundleMemberPendingKey(null);
      }
    },
    [
      bundleMemberPendingKey,
      scope,
      groupJid,
      onWorkflowMutated,
      refreshActiveReviewsSilently,
      showToast,
    ],
  );

  const handleUndoBannerPress = useCallback(async () => {
    const active = undoState;
    if (
      !active ||
      currentScope.current !== scope ||
      !isUndoWindowOpen(active.acceptedAtMs, Date.now())
    )
      return;
    setUndoState(null);
    if (active.kind === "member") {
      await handleToggleBundleMember(active.bundleId, active.messageIds, true, active.destination ? {moveToBundleId:active.destination} : undefined);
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
      const current = scope === currentScope.current;
      if (current) {
        haptic("light");
        showToast("info", "تم التراجع عن الربط بنجاح.");
      }
      await Promise.allSettled([
        Promise.resolve(
          onWorkflowMutated({
            changedIds: active.pairs.flatMap((p) => [
              p.firstMessageId,
              p.secondMessageId,
            ]),
            reloadMessages: current && Boolean(groupJid),
            includeSyncStatus: true,
            includeProducts: true,
          }),
        ),
        current ? refreshActiveReviewsSilently() : undefined,
      ]);
    } catch (err) {
      showToast("error", formatUserErrorMessage(err, "تعذر التراجع عن الربط."));
    } finally {
      if (scope === currentScope.current) setLocalDecisionPending(null);
    }
  }, [
    scope,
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
      decision: "accepted" | "dismissed" | "rejected",
      group?: WhatsAppLinkReviewItem[],
    ) => {
      const chosen = group ?? selectedReviews;
      if (!chosen.length || effectiveDecisionPending) return;
      if (
        decision === "accepted" &&
        !canAcceptReviews(chosen, uncheckedReviewPhotos)
      ) {
        showToast(
          "warning",
          "اختر صورة واحدة على الأقل من كل ألبوم محدد أو ألغِ تحديد الاقتراح.",
        );
        return;
      }
      const targets = chosen
        .map((item) => {
          const { ids, checked, anchor } = reviewPhotoSelection(
            item,
            uncheckedReviewPhotos[item.id],
          );
          return {
            sourceMessageId: item.sourceMessage.id,
            candidateMessageId: anchor,
            checkedPhotoIds: ids.length > 1 ? checked : undefined,
            candidatePhotoIds: ids.length > 1 ? ids : undefined,
            hydratedItem: item,
          };
        })
        .filter((target) => Boolean(target.candidateMessageId));
      await handleApplyLinkDecisions(targets, decision, `batch:${decision}`);
      if (scope === currentScope.current) setSelectionMode(false);
    },
    [
      scope,
      handleApplyLinkDecisions,
      effectiveDecisionPending,
      showToast,
      selectedReviews,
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

  const shortScreen = height < 500;
  const inlineSearch = shortScreen && width >= 640 && fontScale <= 1.15;
  const denseHeader = shortScreen;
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
                paddingVertical: 4,
              }}
            >
              {dayLabels[index]}
            </Text>
          ) : null}
          <WhatsAppMessageGroupCard
            videosDisabled={syncPolicy?.syncVideosEnabled === false}
            group={item}
            compact={!detail && (split || compact)}
            forceDetails={detail}
            shortDetail={detail && height < 850}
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
            onEditBundle={editBundle}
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
      syncPolicy?.syncVideosEnabled,
      height,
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
      editBundle,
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

  const widePair = width >= 680 && fontScale <= 1.35;
  const renderLinkReviewItem = useCallback(
    ({ item }: { item: WhatsAppLinkReviewItem }) => {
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
      const unchecked = uncheckedReviewPhotos[item.id] ?? {};
      const { ids: distinctPhotoIds, checked: checkedPhotoIds } =
        reviewPhotoSelection(item, unchecked);
      const hasMultiPhotoSelect = isPending && distinctPhotoIds.length >= 2;
      const compactPair =
        !widePair &&
        !candidateMsg?.text &&
        candidateMedia.length === 1 &&
        !hasMultiPhotoSelect;
      const connector = (
        <View style={[styles.pairDivider, { backgroundColor: colors.accent }]}>
          <Icon name="link-2" size={17} color={colors.primary} />
        </View>
      );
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
                    style={[styles.reviewGroupLink, { color: colors.primary }]}
                    numberOfLines={1}
                  >
                    {item.groupSubject}
                  </Text>
                  <Icon name="chevron-left" size={12} color={colors.primary} />
                </Pressable>
              ) : null}
            </View>
            <StatusPill
              label={isAccepted ? "مرتبط" : isDismissed ? "مُخفى" : "مقترح"}
              tone={isAccepted ? "green" : isDismissed ? "muted" : "amber"}
            />
          </View>

          <LinkEvidence chips={chips} evidence={item.evidence} />

          {/* Source & Candidate pair preview */}
          <View
            style={[
              styles.pairBox,
              widePair && { flexDirection: "row", alignItems: "center" },
              {
                backgroundColor: colors.background,
                borderColor: colors.border,
              },
            ]}
          >
            <>
              <View
                style={[
                  styles.pairEndpoint,
                  widePair && { flex: 1, minWidth: 0 },
                ]}
              >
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
                    style={[styles.pairBodyText, { color: colors.foreground }]}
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
                            item.sourceMessage.media.length === 1 &&
                              styles.singleThumb,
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

              {!compactPair && connector}
            </>
            <View
              style={[
                styles.pairEndpoint,
                widePair && { flex: 1, minWidth: 0 },
                compactPair && {
                  flexDirection: "row",
                  alignItems: "center",
                  borderTopWidth: 1,
                  borderTopColor: colors.border,
                  paddingTop: 8,
                },
              ]}
            >
              {compactPair && connector}
              <Text
                style={[
                  styles.pairEndpointLabel,
                  compactPair && { flex: 1 },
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
                            ? toggleReviewPhoto(item.id, media.messageId)
                            : previewAlbum(candidateMedia, index)
                        }
                        style={[
                          styles.reviewThumbWrap,
                          candidateMedia.length === 1 && styles.singleThumb,
                          compactPair && { width: 96, height: 96 },
                          candidateMedia.length === 4 &&
                            !widePair && {
                              width: "23%",
                              aspectRatio: 1,
                              height: undefined,
                              maxWidth: 96,
                            },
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
                          name="link-2"
                          size={14}
                          color={colors.primaryForeground}
                        />
                        <Text
                          style={[
                            styles.reviewPrimaryLabel,
                            {
                              flexShrink: 1,
                              textAlign: "center",
                              color: colors.primaryForeground,
                            },
                          ]}
                        >
                          {linkActionLabel(
                            checkedPhotoIds.length,
                            distinctPhotoIds.length,
                          )}
                        </Text>
                      </>
                    )}
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityHint="يمكن إعادة الربط من مُخفاة"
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
                  <RejectLinkButton
                    disabled={Boolean(effectiveDecisionPending)}
                    source={item.sourceMessage.text || senderLabel}
                    candidate={
                      candidateMsg?.text ||
                      `المرفقات: ${formatArabicNumber(candidateMedia.length)}`
                    }
                    onReject={() =>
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
                      )
                    }
                  />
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
                            {
                              flexShrink: 1,
                              textAlign: "center",
                              color: colors.primaryForeground,
                            },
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
      widePair,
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
      toggleReviewPhoto,
    ],
  );

  const activeLinkItems =
    currentLinkStatus === "pending" ? filteredPending : historyItems;
  const reviewGroups = useMemo(
    () => groupProductReviews(activeLinkItems, currentLinkStatus === "pending"),
    [activeLinkItems, currentLinkStatus],
  );
  const analysisItems =
    tools === "analysis"
      ? reviewGroups.find(
          (items) =>
            items.length > 1 && items.some((item) => item.id === analysisId),
        )
      : undefined;
  useEffect(() => {
    if (tools === "analysis" && !analysisItems) setTools(null);
  }, [tools, analysisItems]);
  const renderProduct = (items: WhatsAppLinkReviewItem[], details = false) => (
    <WhatsAppProductReviewCard
      items={items}
      details={details}
      onDetails={() => {
        setAnalysisId(items[0].id);
        setTools("analysis");
      }}
      onClose={() => setTools(null)}
      busy={Boolean(effectiveDecisionPending)}
      selected={selectionMode ? selectedLinkIds : null}
      excluded={excludedSuggestions}
      unchecked={uncheckedReviewPhotos}
      onOpen={openMultiLightbox}
      onGroup={groupJid ? undefined : handleJumpToGroupById}
      onPhoto={toggleReviewPhoto}
      onToggle={(id) => {
        if (selectionMode) handleToggleSelectLink(id);
        else
          setExcludedSuggestions((curr) => {
            const next = { ...curr };
            if (next[id]) delete next[id];
            else next[id] = true;
            return next;
          });
      }}
      onEdit={(chosen) => {
        setSelectedLinkIds(
          Object.fromEntries(chosen.map((item) => [item.id, true as const])),
        );
        setSelectionMode(true);
      }}
      onDecision={(decision, chosen) => {
        if (details) setTools(null);
        void handleBatchLinkDecision(decision, chosen);
      }}
    />
  );
  const activeLinkLoading =
    currentLinkStatus === "pending" ? pendingLoading : historyLoading;
  const activeLinkError =
    currentLinkStatus === "pending" ? pendingError : historyError;
  const activeLinkCursor =
    currentLinkStatus === "pending" ? pendingCursor : historyCursor;

  const showUndo = undoState && !selectionMode;
  const banner: GroupMessagesInlineNotice | null = showUndo
    ? {
        tone: "success",
        message:
          undoState.kind === "member"
            ? undoState.destination ? "نُقلت الصور إلى الحزمة المختارة." : "تم فصل الرسائل المحددة مع مرفقاتها."
            : undoState.message,
        actionLabel: "تراجع",
        onAction: handleUndoBannerPress,
      }
    : retry && localNotice
      ? {
          ...localNotice,
          actionLabel: "إعادة المحاولة",
          onAction: () => void applyWork(retry),
        }
      : activeNotice;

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
                numberOfLines={tools === "groups" || isCurrent ? undefined : 2}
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
  const clearDates = () => {
    const next = { ...range };
    delete next.from;
    delete next.until;
    onRangeChange(next);
  };
  const clearSender = () => {
    const next = { ...range };
    delete next.senderId;
    onRangeChange(next);
    onSenderFilterChange("all");
    setSellerName("");
  };
  const clearFilters = () => {
    setSellerName("");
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
    const selected =
      viewMode === key || (tab && key === "links_pending" && inLinkView);
    return (
      <Pressable
        key={key}
        accessibilityRole={tab ? "tab" : "radio"}
        accessibilityState={tab ? { selected } : { checked: selected }}
        accessibilityLabel={filterChips.find((c) => c.key === key)?.label}
        onPress={() => {
          if (range.additionalFilters && !isLinkReviewView(key))
            onRangeChange(withMessageFilters([], range).range);
          handleChipPress(key);
        }}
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
  if (inLinkView) {
    if (viewMode !== "links_pending")
      activeFilters.push([
        filterChips.find((c) => c.key === viewMode)!.label,
        () => handleChipPress("links_pending"),
      ]);
  } else {
    const keys = selectedMessageFilters(viewMode, range);
    for (const key of keys) {
      activeFilters.push([
        filterChips.find((c) => c.key === key)!.label,
        () => {
          const next = withMessageFilters(
            keys.filter((k) => k !== key),
            range,
          );
          onRangeChange(next.range);
          handleChipPress(next.mode);
        },
      ]);
    }
    if (range.from) activeFilters.push([periodLabel(range), clearDates]);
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
          if (tools === "bundle" && bundleMemberPendingKey) return;
          setTools(tools === "dates" || tools === "senders" ? "filters" : null);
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
          <View
            style={{
              flex: 1,
              maxWidth: split
                ? 1160
                : inLinkView && reviewGroups.some((items) => items.length > 1)
                  ? 1040
                  : 740,
              minWidth: 0,
            }}
          >
            <View
              style={[
                styles.header,
                denseHeader && { paddingVertical: 3 },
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
                accessibilityLabel={`${headerTitle}، ${headerSubtitle}`}
                onPress={() =>
                  setTools(availableGroups.length ? "groups" : "actions")
                }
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
                {!denseHeader ? (
                  <Text
                    style={[
                      styles.headerSubtitle,
                      { color: colors.mutedForeground },
                    ]}
                    numberOfLines={1}
                  >
                    {headerSubtitle}
                  </Text>
                ) : null}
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
                shortScreen && { paddingVertical: 3, gap: 3 },
                {
                  backgroundColor: colors.card,
                  borderBottomColor: colors.border,
                },
              ]}
            >
              <View
                style={
                  inlineSearch
                    ? { flexDirection: "row", alignItems: "center" }
                    : { gap: 6 }
                }
              >
                {!inLinkView && groupJid ? (
                  <WhatsAppMessageSearchRow
                    search={search}
                    onSearchChange={onSearchChange}
                    compact={compact}
                    onToggleCompact={
                      selectionMode ? undefined : () => setCompact((v) => !v)
                    }
                    inlineSearch={inlineSearch}
                    shortPlaceholder={width < 380 || fontScale > 1.1}
                  />
                ) : null}

                <View
                  style={[
                    styles.searchRow,
                    { gap: 5, paddingHorizontal: 10 },
                    inlineSearch && { flex: 1.25 },
                  ]}
                >
                  {filterChips
                    .slice(0, 3)
                    .map((chip, i) =>
                      button(
                        chip.key,
                        ["الكل", "الربط", "المراجعة"][i],
                        width < 380 || inlineSearch || fontScale > 1.1
                          ? undefined
                          : chip.count,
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
                    ) : width > 480 && !inlineSearch ? (
                      <Text style={{ color: colors.primary }}>تصفية</Text>
                    ) : null}
                  </Pressable>
                </View>
              </View>
              {activeFilters.length || (!inLinkView && search.trim()) ? (
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    paddingHorizontal: 10,
                    gap: 5,
                  }}
                >
                  <ScrollView
                    horizontal
                    persistentScrollbar
                    showsHorizontalScrollIndicator
                    accessibilityHint="مرّر أفقيًا لعرض بقية الفلاتر"
                    style={{ flex: 1 }}
                    contentContainerStyle={[
                      styles.chipsScroll,
                      { paddingHorizontal: 0 },
                    ]}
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
                          style={{
                            color: colors.accentForeground,
                            fontSize: 13,
                          }}
                        >
                          {label} ×
                        </Text>
                      </Pressable>
                    ))}
                  </ScrollView>
                  {activeFilters.length > 2 && width < 600 ? (
                    <Icon
                      name="chevron-left"
                      size={14}
                      color={colors.mutedForeground}
                    />
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      search.trim() ? "مسح الفلاتر والبحث" : "مسح الكل"
                    }
                    onPress={clearFilters}
                    style={[styles.activeTag, { paddingHorizontal: 4 }]}
                  >
                    <Text
                      style={{
                        color: colors.primary,
                        fontWeight: "700",
                        fontSize: 13,
                      }}
                    >
                      {search.trim() ? "مسح الكل والبحث" : "مسح الكل"}
                    </Text>
                  </Pressable>
                </View>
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
                  ListHeaderComponent={currentLinkStatus === "pending" && pendingItems.length > 0 ? (
                    <View style={{flexDirection:"row-reverse",flexWrap:"wrap",gap:6,paddingVertical:8}}>
                      {([ ["all","الكل"], ["strong","الأكثر ثقة"], ["review","تحتاج مراجعة"], ["conflict","تعارضات"] ] as const).map(([key,label]) => (
                        <Pressable key={key} accessibilityRole="tab" accessibilityState={{selected:tier===key}} aria-selected={tier===key}
                          onPress={() => {setTier(key);setSelectedLinkIds({});}}
                          style={{paddingHorizontal:10,minHeight:44,justifyContent:"center",borderRadius:12,backgroundColor:tier===key?colors.primary:colors.accent}}>
                          <Text style={{color:tier===key?colors.primaryForeground:colors.foreground}}>{label}</Text>
                        </Pressable>
                      ))}
                    </View>
                  ) : undefined}
                  keyExtractor={(items) => items[0].id}
                  renderItem={({ item: items }) => {
                    if (items.length === 1)
                      return renderLinkReviewItem({ item: items[0] });
                    return renderProduct(items);
                  }}
                  contentContainerStyle={[
                    styles.listContent,
                    width < 360 && { paddingHorizontal: 5 },
                    { paddingBottom: Math.max(insets.bottom, 16) },
                  ]}
                  onRefresh={handleRefreshAll}
                  refreshing={activeLinkLoading && activeLinkItems.length > 0}
                  ListEmptyComponent={
                    <View style={styles.emptyWrap}>
                      <EmptyState
                        icon="check-circle"
                        title={
                          currentLinkStatus === "pending"
                            ? tier !== "all" ? "لا توجد نتائج ضمن الاقتراحات المحمّلة" : "لا توجد اقتراحات ربط بانتظار المراجعة"
                            : currentLinkStatus === "accepted"
                              ? "لا توجد روابط محفوظة بعد"
                              : "لا توجد اقتراحات مُخفاة"
                        }
                        body={
                          currentLinkStatus === "pending"
                            ? tier !== "all" ? "غيّر التصنيف أو حمّل المزيد من الاقتراحات." : groupJid
                              ? "لا توجد اقتراحات جديدة لهذه المجموعة."
                              : "لا توجد اقتراحات جديدة في المجموعات المحددة."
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
                      { paddingBottom: Math.max(insets.bottom, 16) },
                    ]}
                    onRefresh={handleRefreshAll}
                    refreshing={refreshing}
                    removeClippedSubviews={Platform.OS === "android"}
                    ListHeaderComponent={
                      range.from && !selectionMode ? (
                        <Pressable
                          accessibilityRole="button"
                          onPress={clearDates}
                          style={({ pressed }) => [
                            styles.clearPeriod,
                            {
                              borderColor: colors.controlBorder,
                              backgroundColor: colors.card,
                              opacity: pressed ? 0.75 : 1,
                            },
                          ]}
                        >
                          <Icon
                            name="calendar"
                            size={16}
                            color={colors.primary}
                          />
                          <Text
                            style={[
                              styles.latestLabel,
                              { color: colors.primary },
                            ]}
                          >
                            مسح الفترة وعرض الأحدث
                          </Text>
                        </Pressable>
                      ) : undefined
                    }
                    ListEmptyComponent={
                      <View style={styles.emptyWrap}>
                        <EmptyState
                          icon="message-square"
                          title="لا توجد رسائل مطابقة"
                          body={
                            search.trim() || activeFilters.length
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
                        <WhatsAppOlderMessagesFooter
                          count={hitCount}
                          total={total}
                          oldestDay={dayLabels.at(-1)}
                          filtered={Boolean(
                            search.trim() ||
                            viewMode !== "all" ||
                            senderFilter !== "all" ||
                            Object.keys(range).length,
                          )}
                          hasMore={hasMore}
                          loading={loadingMore || (loading && page > 1)}
                          refreshing={refreshing || (loading && page <= 1)}
                          error={error}
                          onLoadMore={onLoadMore}
                        />
                      ) : undefined
                    }
                  />
                  {/* Dock below the scroll viewport: never cover a card action or move the first visible row. */}
                  {(away || newCount > 0) &&
                  !selectionMode &&
                  !tools &&
                  !lightbox ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityHint={
                        newCount
                          ? "تحديث النتائج دون تغيير التصفية"
                          : "العودة إلى بداية القائمة دون تغيير التصفية"
                      }
                      onPress={() => {
                        messageListRef.current?.scrollToOffset({
                          offset: 0,
                          animated: false,
                        });
                        setAway(false);
                        if (newCount > 0) onLatest();
                      }}
                      style={({ pressed }) => [
                        styles.latestPill,
                        { marginBottom: Math.max(6, insets.bottom) },
                        {
                          backgroundColor: newCount
                            ? colors.primary
                            : colors.card,
                          borderColor: colors.primary,
                          opacity: pressed ? 0.8 : 1,
                        },
                      ]}
                    >
                      <Icon
                        name="chevron-up"
                        size={18}
                        color={
                          newCount ? colors.primaryForeground : colors.primary
                        }
                      />
                      <Text
                        accessibilityLiveRegion="polite"
                        style={[
                          styles.latestLabel,
                          {
                            color: newCount
                              ? colors.primaryForeground
                              : colors.primary,
                          },
                        ]}
                      >
                        {newCount > 0
                          ? newMessagesLabel(newCount)
                          : activeFilters.length || search.trim()
                            ? "العودة لأعلى النتائج"
                            : "أحدث الرسائل"}
                      </Text>
                    </Pressable>
                  ) : (away || newCount > 0) && !selectionMode ? (
                    <View style={{ height: 50 + Math.max(6, insets.bottom) }} />
                  ) : null}
                </View>
                {split && focused ? (
                  <View
                    key={focused.key}
                    style={{
                      flex: 1.28,
                      minWidth: 0,
                      backgroundColor: colors.secondary,
                      paddingHorizontal: 12,
                      paddingBottom: Math.max(insets.bottom, 10),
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
                  </View>
                ) : null}
              </View>
            )}
            {banner && (
              <WhatsAppWorkspaceNotice
                notice={banner}
                bottom={insets.bottom}
                undoStart={showUndo ? undoState.acceptedAtMs : undefined}
                disabled={!!retry && !!effectiveDecisionPending}
                onDismiss={() => {
                  if (showUndo) setUndoState(null);
                  else if (localNotice) {
                    setRetry(null);
                    setLocalNotice(null);
                  } else onDismissNotice?.();
                }}
              />
            )}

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
                    ? `المحدّد ${selectedReviews.length} من ${filteredPending.length} اقتراحات محمّلة`
                    : `البطاقات المحمّلة: ${groupedMessages.length} · المؤهلة: ${convertibleMessageIds.length} · المستبعدة: ${groupedMessages.length - convertibleMessageIds.length}`}
                </Text>
                {inLinkView && selectedReviews.length > 0 && !validSelection ? (
                  <Text style={{ color: colors.destructive, fontSize: 13 }}>
                    اختر صورة من كل ألبوم أو ألغِ تحديد الاقتراح.
                  </Text>
                ) : null}
                <View style={styles.optionRow}>
                  {inLinkView ? (
                    <>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="تحديد كل الاقتراحات أو إلغاء التحديد"
                        onPress={() => {
                          if (selectedReviews.length === filteredPending.length) {
                            setSelectedLinkIds({});
                          } else {
                            const next: Record<string, true> = {};
                            filteredPending.forEach((item) => {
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
                          {selectedReviews.length === filteredPending.length
                            ? "إلغاء الكل"
                            : "تحديد الكل"}
                        </Text>
                      </Pressable>
                      <View style={styles.batchBtnsRow}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{
                            disabled:
                              selectedReviews.length === 0 ||
                              Boolean(effectiveDecisionPending),
                          }}
                          disabled={
                            selectedReviews.length === 0 ||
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
                                selectedReviews.length === 0 ||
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
                            إخفاء ({formatArabicNumber(selectedReviews.length)})
                          </Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ disabled: !canSubmitSelection }}
                          disabled={!canSubmitSelection}
                          onPress={() =>
                            void handleBatchLinkDecision("accepted")
                          }
                          style={[
                            styles.batchPrimaryBtn,
                            {
                              backgroundColor: colors.primary,
                              opacity: canSubmitSelection ? 1 : 0.45,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.reviewPrimaryLabel,
                              { color: colors.primaryForeground },
                            ]}
                          >
                            ربط ({formatArabicNumber(selectedReviews.length)})
                          </Text>
                        </Pressable>
                      </View>
                    </>
                  ) : (
                    <>
                      <Pressable
                        accessibilityRole="button"
                        style={{ minHeight: 44, justifyContent: "center" }}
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
              disabled={tools === "bundle" && Boolean(bundleMemberPendingKey)}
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
                width >= 768 && {
                  width: 430,
                  height:
                    tools === "bundle" || tools === "analysis"
                      ? undefined
                      : "100%",
                },
              ]}
            >
              {tools === "analysis" ? (
                analysisItems ? (
                  renderProduct(analysisItems, true)
                ) : null
              ) : tools === "bundle" ? (
                editing && editId ? (
                  <WhatsAppBundleEditor
                    key={editId}
                    group={editing}
                    onOpenMedia={openMultiLightbox}
                    busy={Boolean(bundleMemberPendingKey)}
                    onCancel={() => setTools(null)}
                    destinations={groupedMessages.flatMap(other =>
                      other.contentBundleId && other.contentBundleId !== editId && other.text.trim() &&
                      editing.messages[0]?.senderId && other.messages[0]?.senderId === editing.messages[0].senderId && !other.postId
                        ? [{id:other.contentBundleId,label:other.text.trim().slice(0,90)}] : [])}
                    onSave={(ids,choice) => choice?.returnTo ?
                      handleToggleBundleMember(choice.returnTo,ids,true,{moveToBundleId:editId}) :
                      handleToggleBundleMember(editId, ids, Boolean(choice?.primaryAd || choice?.coverMediaId),choice)
                    }
                  />
                ) : null
              ) : tools === "filters" ||
                tools === "dates" ||
                tools === "senders" ? (
                <WhatsAppMessageFilters
                  page={tools}
                  messageMode={
                    isLinkReviewView(viewMode)
                      ? (messageMode ?? "all")
                      : viewMode
                  }
                  navigate={setTools}
                  initial={{
                    mode: viewMode,
                    range,
                    sender: senderFilter,
                    name: sellerName,
                  }}
                  options={filterChips}
                  sellers={sellers}
                  search={search}
                  total={loading || error ? undefined : total}
                  hasGroup={!!groupJid}
                  onClear={clearFilters}
                  onClose={() => setTools(null)}
                  onApply={(draft) => {
                    if (!isLinkReviewView(draft.mode)) {
                      if (
                        range.from !== draft.range.from ||
                        range.until !== draft.range.until ||
                        range.senderId !== draft.range.senderId ||
                        range.additionalFilters !==
                          draft.range.additionalFilters
                      )
                        onRangeChange(draft.range);
                      onSenderFilterChange(draft.sender);
                      setSellerName(draft.name);
                    }
                    handleChipPress(draft.mode);
                  }}
                />
              ) : (
                <>
                  <View
                    style={[
                      styles.header,
                      { borderBottomColor: colors.border },
                    ]}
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
                      style={[
                        styles.headerIconBtn,
                        { borderColor: colors.border },
                      ]}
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
                          style={[
                            styles.sheetTitle,
                            { color: colors.foreground },
                          ]}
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
                          ? option(panelTitles.settings, () =>
                              setTools("settings"),
                            )
                          : null}
                        {availableGroups.length
                          ? option("تبديل المجموعة", () => setTools("groups"))
                          : null}
                      </>
                    ) : null}
                    <WhatsAppGroupSettingsPanel
                      syncPolicy={syncPolicy}
                      automaticExtraction={activeGroup?.productAutoExtract}
                      processing={processing}
                      visible={tools === "settings" && Boolean(activeGroupId)}
                      reloadKey={activeGroup?.savedMessageCount ?? 0}
                      groupId={activeGroupId}
                      groupJid={groupJid}
                      instanceName={instanceName}
                      automation={effectiveAutomation}
                      automationSaving={automationSaving}
                      undoPercent={undoPercent}
                      autoUndone24h={autoUndone24h}
                      onAutomationChange={(mode) =>
                        void handleAutomationChange(mode)
                      }
                      onWorkflowMutated={onWorkflowMutated}
                      onRefreshReviews={refreshActiveReviewsSilently}
                      onNotice={showToast}
                    />
                    {tools === "archive" ? (
                      <View
                        style={{
                          paddingHorizontal: 14,
                          paddingVertical: 6,
                          gap: 6,
                        }}
                      >
                        <View style={styles.wrap}>
                          {([1, 3, 7, 30] as const).map((n) => (
                            <Pressable
                              key={n}
                              accessibilityRole="button"
                              accessibilityState={{
                                selected: days === n,
                              }}
                              onPress={() => setDays(n)}
                              style={{
                                padding: 10,
                                width: "48%",
                                alignItems: "center",
                                minHeight: 44,
                                borderRadius: 12,
                                backgroundColor:
                                  days === n
                                    ? colors.primary
                                    : colors.background,
                              }}
                            >
                              <Text
                                style={{
                                  color:
                                    days === n
                                      ? colors.primaryForeground
                                      : colors.foreground,
                                }}
                              >
                                {n === 1
                                  ? "آخر 24 ساعة"
                                  : `آخر ${n} ${n === 30 ? "يومًا" : "أيام"}`}{" "}
                              </Text>
                            </Pressable>
                          ))}
                        </View>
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
                      </View>
                    ) : null}
                  </ScrollView>
                </>
              )}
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
