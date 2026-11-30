import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock3,
  Copy,
  Eye,
  FilePlus2,
  FileText,
  Filter,
  HelpCircle,
  Home,
  Image as ImageIcon,
  Layers,
  Link2,
  Loader2,
  LogOut,
  MessageCircle,
  Moon,
  MoreHorizontal,
  Package,
  Pause,
  Phone,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Sparkles,
  Sun,
  UserRound,
  Users,
  Volume2,
  WifiOff,
  X,
} from "lucide-react";
import {
  createFailedGroupRecoveredMessages,
  createGenericGroupImportedMessages,
  createInitialGroups,
  createInitialMessages,
  createShoeGroupImportedMessages,
  describeAssociationReason,
  formatArabicGroupsGenitive,
  formatArabicMessagesCount,
  isShortTextInquiry,
  mediaHasExpired,
  mediaHasRetryableFailure,
  MENA_COLORS,
  POST_STATUS_AR,
  type AssociationSuggestion,
  type DemoMessageGroup,
  type DemoSyncGroup,
  type MediaItem,
  type MenaColors,
  type ThemeMode,
} from "./_menaflowGroupSyncData";
import { CurrentModalComparison } from "./_CurrentModalComparison";
import {
  CurrentManageGroupsComparison,
  CurrentSourcesSyncComparison,
} from "./_CurrentSourcesComparison";
import {
  AppSwitch,
  GroupsManagerView,
  type DraftGroupSelection,
  type ManageFooterMode,
} from "./_GroupsManagerSheet";

type FilterChipId = "all" | "actionable" | "media" | "processed" | "issues";
type SenderFilterId = "all" | "merchant" | "customer";
type SortOrder = "desc" | "asc";
type ScreenView = "sync-hub" | "manage-groups" | "messages";
type PreviewMode = "proposed" | "current";

type ToastState = {
  id: number;
  message: string;
  tone: "success" | "info" | "warning";
  actionLabel?: string;
  onAction?: () => void;
};

type LightboxState = {
  images: Array<{
    id: string;
    url: string;
    mediaType: "image" | "video";
    durationLabel?: string;
  }>;
  index: number;
  senderName: string;
  caption: string;
};

type DetailSheetState =
  | { kind: "review"; title: string; subtitle: string; queuedCount: number }
  | { kind: "post"; title: string; statusLabel: string; body: string; mediaUrl?: string }
  | { kind: "media"; media: MediaItem; senderName: string; caption: string };

const BASE_PATH = import.meta.env.BASE_URL.replace(/\/$/, "");
function assetUrl(path?: string): string | undefined {
  if (!path) return undefined;
  if (path.startsWith("http") || path.startsWith("data:")) return path;
  return `${BASE_PATH}${path}`;
}

export function WhatsAppGroupMessagesPreview() {
  const [theme, setTheme] = useState<ThemeMode>("dark");
  const [previewMode, setPreviewMode] = useState<PreviewMode>("proposed");
  const [screen, setScreen] = useState<ScreenView>("sync-hub");

  const [groups, setGroups] = useState<DemoSyncGroup[]>(createInitialGroups);
  const [messages, setMessages] = useState<DemoMessageGroup[]>(createInitialMessages);
  const [activeGroupJid, setActiveGroupJid] = useState<string>("12036304111@g.us");

  // Messages screen state
  const [searchQuery, setSearchQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [filterChip, setFilterChip] = useState<FilterChipId>("all");
  const [onlySuggestionsBanner, setOnlySuggestionsBanner] = useState(false);
  const [senderFilter, setSenderFilter] = useState<SenderFilterId>("all");
  const [hideShortInquiries, setHideShortInquiries] = useState(false);
  const [sortOrder, setSortOrder] = useState<SortOrder>("desc");
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const [groupSwitcherOpen, setGroupSwitcherOpen] = useState(false);
  const [mobileGuideOpen, setMobileGuideOpen] = useState(false);
  const [whatsappConnected, setWhatsappConnected] = useState(true);
  const [connectionSheetOpen, setConnectionSheetOpen] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [checkingConnection, setCheckingConnection] = useState(false);
  const [studioBarCollapsed, setStudioBarCollapsed] = useState(false);
  const [manageOnboardingPreview, setManageOnboardingPreview] = useState(false);
  const [manageFooterMode, setManageFooterMode] =
    useState<ManageFooterMode>("footnote");
  const lightboxTouchStartXRef = useRef<number | null>(null);

  // Multi-select state
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [aiQuotaRemaining, setAiQuotaRemaining] = useState(42);

  // Card UI helpers
  const [expandedTextIds, setExpandedTextIds] = useState<Set<string>>(() => new Set());
  const [expandedCustomerIds, setExpandedCustomerIds] = useState<Set<string>>(() => new Set());
  const [retryingMediaIds, setRetryingMediaIds] = useState<Set<string>>(() => new Set());
  const [cardActionMsg, setCardActionMsg] = useState<DemoMessageGroup | null>(null);

  // Live sync simulation state (supports single group OR sequential Sync-All!)
  const [liveSyncProgress, setLiveSyncProgress] = useState<{
    groupJid: string;
    groupName?: string;
    imported: number;
    skipped: number;
    stepIndex?: number;
    stepTotal?: number;
  } | null>(null);
  const syncTimersRef = useRef<number[]>([]);

  // Sync Hub collapsible settings
  const [settingsExpanded, setSettingsExpanded] = useState(false);
  const [syncSettings, setSyncSettings] = useState({
    autoSyncEnabled: true,
    syncMessagesEnabled: true,
    syncImagesEnabled: true,
    syncVideosEnabled: false,
    syncHistory: false,
    historyLimit: "500",
  });

  // Overlays inside phone viewport (never nested native modals!)
  const [lightbox, setLightbox] = useState<LightboxState | null>(null);
  const [lightboxCaptionVisible, setLightboxCaptionVisible] = useState(true);
  const [detailSheet, setDetailSheet] = useState<DetailSheetState | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);

  const colors = MENA_COLORS[theme];
  const fallbackEmptyGroup: DemoSyncGroup = {
    groupJid: "",
    groupName: "لا توجد مجموعة محددة",
    status: "idle",
    savedMessageCount: 0,
    importedCount: 0,
    skippedCount: 0,
    failedCount: 0,
    lastSyncedLabel: "—",
    lastError: null,
    productAutoExtract: false,
  };
  // Keep every group's displayed message count 100% consistent with actual loaded messages!
  const messageCountByGroup = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of messages) {
      map.set(m.groupJid, (map.get(m.groupJid) ?? 0) + 1);
    }
    return map;
  }, [messages]);

  const syncedGroups = useMemo(
    () =>
      groups.map((g) => ({
        ...g,
        savedMessageCount: messageCountByGroup.get(g.groupJid) ?? 0,
      })),
    [groups, messageCountByGroup],
  );

  const activeGroup = useMemo(
    () =>
      syncedGroups.find((g) => g.groupJid === activeGroupJid) ??
      syncedGroups[0] ??
      fallbackEmptyGroup,
    [syncedGroups, activeGroupJid],
  );

  useEffect(() => {
    return () => {
      syncTimersRef.current.forEach((id) => window.clearTimeout(id));
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Keyboard Escape closes the topmost open overlay cleanly; ArrowLeft/ArrowRight navigate Lightbox slides
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (lightbox && lightbox.images.length > 1) {
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          setLightbox((cur) =>
            cur
              ? { ...cur, index: (cur.index + 1) % cur.images.length }
              : null,
          );
          return;
        }
        if (e.key === "ArrowRight") {
          e.preventDefault();
          setLightbox((cur) =>
            cur
              ? {
                  ...cur,
                  index:
                    (cur.index - 1 + cur.images.length) % cur.images.length,
                }
              : null,
          );
          return;
        }
      }
      if (e.key !== "Escape") return;
      if (lightbox) {
        setLightbox(null);
      } else if (detailSheet) {
        setDetailSheet(null);
      } else if (cardActionMsg) {
        setCardActionMsg(null);
      } else if (connectionSheetOpen) {
        setConfirmDisconnect(false);
        setConnectionSheetOpen(false);
      } else if (filterSheetOpen) {
        setFilterSheetOpen(false);
      } else if (groupSwitcherOpen) {
        setGroupSwitcherOpen(false);
      } else if (mobileGuideOpen) {
        setMobileGuideOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    lightbox,
    detailSheet,
    cardActionMsg,
    connectionSheetOpen,
    filterSheetOpen,
    groupSwitcherOpen,
    mobileGuideOpen,
  ]);

  const showToast = (next: Omit<ToastState, "id">) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast({ ...next, id: Date.now() });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 5200);
  };

  const resetDemo = () => {
    syncTimersRef.current.forEach((id) => window.clearTimeout(id));
    syncTimersRef.current = [];
    setGroups(createInitialGroups());
    setMessages(createInitialMessages());
    setActiveGroupJid("12036304111@g.us");
    setSearchQuery("");
    setSearchOpen(false);
    setFilterChip("all");
    setOnlySuggestionsBanner(false);
    setSenderFilter("all");
    setHideShortInquiries(false);
    setSortOrder("desc");
    setSelectMode(false);
    setSelectedIds(new Set());
    setAiQuotaRemaining(42);
    setExpandedCustomerIds(new Set());
    setRetryingMediaIds(new Set());
    setCardActionMsg(null);
    setMobileGuideOpen(false);
    setWhatsappConnected(true);
    setConnectionSheetOpen(false);
    setConfirmDisconnect(false);
    setStudioBarCollapsed(false);
    setLiveSyncProgress(null);
    setLightbox(null);
    setDetailSheet(null);
    setPlayingAudioId(null);
    setPreviewMode("proposed");
    setScreen("sync-hub");
    showToast({ message: "تمت إعادة ضبط بيانات المعاينة التفاعلية", tone: "info" });
  };

  const switchToGroup = (jid: string) => {
    setActiveGroupJid(jid);
    // Fixes real bug in current modal: filters/search/selection reset cleanly per group
    setFilterChip("all");
    setOnlySuggestionsBanner(false);
    setSearchQuery("");
    setSearchOpen(false);
    setSenderFilter("all");
    setHideShortInquiries(false);
    setSelectMode(false);
    setSelectedIds(new Set());
    setExpandedCustomerIds(new Set());
    setCardActionMsg(null);
    setPlayingAudioId(null);
    setGroupSwitcherOpen(false);
    setScreen("messages");
  };

  const groupMessages = useMemo(
    () => messages.filter((m) => m.groupJid === activeGroup.groupJid),
    [messages, activeGroup.groupJid],
  );

  // Accurate category membership helpers — works for BOTH store groups AND supplier/wholesale groups!
  const isActionableMessage = (m: DemoMessageGroup) => {
    if (m.associationSuggestion) return true;
    const isEligible =
      !isShortTextInquiry(m) &&
      !m.postId &&
      !m.extractionJobStatus &&
      m.extractionCoverage !== "current" &&
      Boolean(m.text.trim() || m.media.some((item) => item.mediaType === "image"));
    return isEligible || m.extractionCoverage === "changed";
  };

  // FIXED logic: ONLY true media items actually belonging to this message/bundle!
  const hasRealMedia = (m: DemoMessageGroup) => m.media.length > 0;

  const isProcessedMessage = (m: DemoMessageGroup) =>
    Boolean(
      m.postId ||
        m.extractionCoverage === "current" ||
        m.extractionJobStatus === "pending" ||
        m.extractionJobStatus === "processing" ||
        m.extractionJobStatus === "waiting_media",
    );

  // Supplier offers (with photos/pricing from another number) ARE batch-eligible; short text inquiries are not!
  const isBatchEligible = (m: DemoMessageGroup) =>
    !isShortTextInquiry(m) &&
    !m.extractionJobStatus &&
    m.extractionCoverage !== "current";

  const hasMediaIssue = (m: DemoMessageGroup) =>
    m.media.some((item) => item.downloadStatus === "failed");

  const shortInquiryCountInGroup = useMemo(
    () => groupMessages.filter(isShortTextInquiry).length,
    [groupMessages],
  );

  const pendingSuggestionsCount = useMemo(
    () => groupMessages.filter((m) => Boolean(m.associationSuggestion)).length,
    [groupMessages],
  );

  const chipCounts = useMemo(
    () => ({
      all: groupMessages.length,
      actionable: groupMessages.filter(isActionableMessage).length,
      media: groupMessages.filter(hasRealMedia).length,
      processed: groupMessages.filter(isProcessedMessage).length,
      issues: groupMessages.filter(hasMediaIssue).length,
    }),
    [groupMessages],
  );

  const visibleMessages = useMemo(() => {
    const q = searchQuery.trim().toLocaleLowerCase("ar");
    const list = groupMessages.filter((m) => {
      if (onlySuggestionsBanner && !m.associationSuggestion) return false;
      if (hideShortInquiries && isShortTextInquiry(m)) return false;
      if (senderFilter !== "all" && m.senderRole !== senderFilter) return false;
      if (filterChip === "actionable" && !isActionableMessage(m)) return false;
      if (filterChip === "media" && !hasRealMedia(m)) return false;
      if (filterChip === "processed" && !isProcessedMessage(m)) return false;
      if (filterChip === "issues" && !hasMediaIssue(m)) return false;
      if (q) {
        const haystack = `${m.text} ${m.senderName} ${
          m.extractedProductName ?? ""
        } ${m.associationSuggestion?.candidateText ?? ""}`.toLocaleLowerCase("ar");
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) =>
      sortOrder === "desc"
        ? b.timestampOrder - a.timestampOrder
        : a.timestampOrder - b.timestampOrder,
    );
  }, [
    groupMessages,
    onlySuggestionsBanner,
    hideShortInquiries,
    senderFilter,
    filterChip,
    searchQuery,
    sortOrder,
  ]);

  // Group messages by date bucket for WhatsApp-style date dividers
  const groupedByDate = useMemo(() => {
    const sections: Array<{ bucket: string; items: DemoMessageGroup[] }> = [];
    for (const item of visibleMessages) {
      const last = sections[sections.length - 1];
      if (last && last.bucket === item.dateBucket) {
        last.items.push(item);
      } else {
        sections.push({ bucket: item.dateBucket, items: [item] });
      }
    }
    return sections;
  }, [visibleMessages]);

  const activeAdvancedFilterCount =
    (senderFilter !== "all" ? 1 : 0) +
    (hideShortInquiries ? 1 : 0) +
    (sortOrder !== "desc" ? 1 : 0);

  const hasAnyActiveFilterPill =
    onlySuggestionsBanner ||
    senderFilter !== "all" ||
    hideShortInquiries ||
    sortOrder !== "desc" ||
    Boolean(searchQuery.trim());

  const clearAllActiveFilters = () => {
    setOnlySuggestionsBanner(false);
    setSenderFilter("all");
    setHideShortInquiries(false);
    setSortOrder("desc");
    setSearchQuery("");
    setFilterChip("all");
  };

  const eligibleVisibleIds = useMemo(
    () => visibleMessages.filter(isBatchEligible).map((m) => m.id),
    [visibleMessages],
  );

  const toggleSelectAllEligible = () => {
    const allSelected =
      eligibleVisibleIds.length > 0 &&
      eligibleVisibleIds.every((id) => selectedIds.has(id));
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(eligibleVisibleIds.slice(0, aiQuotaRemaining)));
    }
  };

  // ── Interactive Actions ──────────────────────────────────────────────────

  const handleQueueSingle = (msg: DemoMessageGroup, isReanalyze = false) => {
    setCardActionMsg(null);
    if (aiQuotaRemaining <= 0) {
      showToast({
        message: "نفد رصيد التحليل المتبقي لهذه الفترة",
        tone: "warning",
      });
      return;
    }
    setMessages((prev) =>
      prev.map((item) =>
        item.id === msg.id
          ? {
              ...item,
              extractionJobStatus: "pending",
              extractionCoverage: isReanalyze ? "not_analyzed" : item.extractionCoverage,
            }
          : item,
      ),
    );
    setAiQuotaRemaining((q) => Math.max(0, q - 1));

    // Stay in flow! Show snackbar with optional deep-link button
    showToast({
      message: isReanalyze
        ? "أُرسلت لإعادة التحليل — يمكنك متابعة التصفح هنا"
        : "أُضيفت إلى مراجعة المنتجات دون إغلاق الشاشة",
      tone: "success",
      actionLabel: "فتح المراجعة ←",
      onAction: () =>
        setDetailSheet({
          kind: "review",
          title: "قائمة مراجعة المنتجات",
          subtitle: `تمت إضافة رسالة «${msg.senderName}» إلى قائمة مراجعة المنتجات بنجاح.`,
          queuedCount: 1,
        }),
    });

    // Simulate background completion cleanly after 3.2s
    const timer = window.setTimeout(() => {
      setMessages((prev) =>
        prev.map((item) => {
          if (item.id !== msg.id || item.extractionJobStatus !== "pending") return item;
          const shortTitle =
            item.text.split("\n")[0]?.slice(0, 44) || "منتج مستخرج من المجموعة";
          return {
            ...item,
            extractionJobStatus: null,
            extractionCoverage: "current",
            extractedProductName: item.extractedProductName ?? shortTitle,
          };
        }),
      );
    }, 3200);
    syncTimersRef.current.push(timer);
  };

  const handleBatchQueue = () => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    if (ids.length > aiQuotaRemaining) {
      showToast({
        message: `العدد المحدد (${ids.length}) يتجاوز الرصيد المتبقي (${aiQuotaRemaining})`,
        tone: "warning",
      });
      return;
    }
    const idSet = new Set(ids);
    setMessages((prev) =>
      prev.map((item) =>
        idSet.has(item.id)
          ? { ...item, extractionJobStatus: "pending" }
          : item,
      ),
    );
    setAiQuotaRemaining((q) => Math.max(0, q - ids.length));
    setSelectedIds(new Set());
    setSelectMode(false);
    showToast({
      message: `تم إرسال ${ids.length} رسائل دفعة واحدة لمراجعة المنتجات`,
      tone: "success",
      actionLabel: "فتح المراجعة ←",
      onAction: () =>
        setDetailSheet({
          kind: "review",
          title: "قائمة مراجعة المنتجات",
          subtitle: `تتم معالجة ${ids.length} منتجات جديدة في الخلفية الآن.`,
          queuedCount: ids.length,
        }),
    });

    const timer = window.setTimeout(() => {
      setMessages((prev) =>
        prev.map((item) => {
          if (!idSet.has(item.id) || item.extractionJobStatus !== "pending") {
            return item;
          }
          const shortTitle =
            item.text.split("\n")[0]?.slice(0, 44) || "منتج مستخرج من المجموعة";
          return {
            ...item,
            extractionJobStatus: null,
            extractionCoverage: "current",
            extractedProductName: item.extractedProductName ?? shortTitle,
          };
        }),
      );
    }, 3200);
    syncTimersRef.current.push(timer);
  };

  const handleAssociationDecision = (
    msg: DemoMessageGroup,
    decision: "accepted" | "rejected",
  ) => {
    const suggestion = msg.associationSuggestion;
    if (!suggestion) return;
    const snapshot = msg;

    setMessages((prev) =>
      prev.map((item) => {
        if (item.id !== msg.id) return item;
        if (decision === "rejected") {
          return { ...item, associationSuggestion: null };
        }
        const mergedText = suggestion.candidateText
          ? `${item.text}\n${suggestion.candidateText}`
          : item.text;
        return {
          ...item,
          bundleKind: "bundle",
          messageCount: item.messageCount + 1,
          text: mergedText,
          media: [...item.media, ...suggestion.candidateMedia],
          associationSuggestion: null,
          extractionCoverage:
            item.extractionCoverage === "current"
              ? "changed"
              : item.extractionCoverage,
        };
      }),
    );

    if (onlySuggestionsBanner && pendingSuggestionsCount <= 1) {
      setOnlySuggestionsBanner(false);
    }

    showToast({
      message:
        decision === "accepted"
          ? "تم دمج الرسالتين كحزمة منتج واحدة"
          : "تم رفض الربط وإبقاء الرسالتين منفصلتين",
      tone: decision === "accepted" ? "success" : "info",
      actionLabel: "تراجع",
      onAction: () => {
        setMessages((prev) =>
          prev.map((item) => (item.id === snapshot.id ? snapshot : item)),
        );
        showToast({ message: "تم التراجع عن القرار", tone: "info" });
      },
    });
  };

  const handleRetryFailedMedia = (msgId: string, mediaId: string) => {
    setRetryingMediaIds((prev) => new Set(prev).add(mediaId));
    const timer = window.setTimeout(() => {
      setMessages((prev) =>
        prev.map((item) => {
          if (item.id !== msgId) return item;
          return {
            ...item,
            media: item.media.map((m) =>
              m.id === mediaId
                ? {
                    ...m,
                    downloadStatus: "stored",
                    failureReason: null,
                    url: m.recoverUrl ?? "/demo-media/leather-bag.jpg",
                  }
                : m,
            ),
          };
        }),
      );
      setRetryingMediaIds((prev) => {
        const next = new Set(prev);
        next.delete(mediaId);
        return next;
      });
      showToast({
        message: "تم تحميل الوسيط بنجاح — الحزمة مكتملة الآن",
        tone: "success",
      });
    }, 1100);
    syncTimersRef.current.push(timer);
  };

  const enterSelectWithMessage = (id: string) => {
    setSelectMode(true);
    setSelectedIds(new Set([id]));
    showToast({
      message: "تم تفعيل وضع التحديد المتعدد — اضغط على أي بطاقة أخرى لإضافتها",
      tone: "info",
    });
  };

  const completeGroupSync = (jid: string, targetName: string) => {
    setGroups((prev) =>
      prev.map((g) => {
        if (g.groupJid !== jid) return g;
        return {
          ...g,
          status: "complete",
          importedCount: g.savedMessageCount === 0 ? 1 : g.importedCount + 1,
          skippedCount: 11,
          failedCount: 0,
          lastSyncedLabel: "الآن",
          lastError: null,
        };
      }),
    );
    if (jid === "12036304333@g.us") {
      setMessages((prev) =>
        prev.some((m) => m.groupJid === jid)
          ? prev
          : [...createShoeGroupImportedMessages(), ...prev],
      );
    } else if (jid === "12036304405@g.us") {
      setMessages((prev) =>
        prev.some((m) => m.id === "msg-402")
          ? prev
          : [...createFailedGroupRecoveredMessages(), ...prev],
      );
    } else if (jid === "12036304111@g.us") {
      setMessages((prev) => {
        if (prev.some((m) => m.id === "msg-live-new")) return prev;
        return [
          {
            id: "msg-live-new",
            groupJid: jid,
            dateBucket: "اليوم",
            timeLabel: "الآن",
            timestampOrder: 110,
            senderName: "إدارة متجر النور",
            senderRole: "merchant",
            bundleKind: "standalone",
            messageCount: 1,
            text: "وصلت الآن: ساعة كاسيو أسود مطفي بإصدار جديد — السعر 19,500 ريال · جاهزة للطلب.",
            media: [
              {
                id: "m-live-1",
                mediaType: "image",
                downloadStatus: "stored",
                url: "/demo-media/watch-black.jpg",
              },
            ],
            associationSuggestion: null,
            extractionCoverage: "not_analyzed",
            extractionJobStatus: null,
            postId: null,
            postStatus: null,
          },
          ...prev,
        ];
      });
    } else {
      setMessages((prev) =>
        prev.some((m) => m.groupJid === jid)
          ? prev
          : [...createGenericGroupImportedMessages(jid, targetName), ...prev],
      );
    }
  };

  const triggerLiveSync = (targetGroupJid?: string) => {
    if (!whatsappConnected) {
      showToast({
        message: "واتساب غير متصل — أعد الربط أولًا لاستئناف المزامنة",
        tone: "warning",
        actionLabel: "إعادة الربط",
        onAction: () => {
          setWhatsappConnected(true);
          showToast({
            message: "تمت إعادة ربط حساب واتساب بنجاح (+967 771 234 567)",
            tone: "success",
          });
        },
      });
      return;
    }
    const jid = targetGroupJid ?? activeGroup.groupJid;
    if (!jid || liveSyncProgress) return;
    const targetName =
      groups.find((g) => g.groupJid === jid)?.groupName ?? "المجموعة";

    setGroups((prev) =>
      prev.map((g) =>
        g.groupJid === jid ? { ...g, status: "running", lastError: null } : g,
      ),
    );
    setLiveSyncProgress({
      groupJid: jid,
      groupName: targetName,
      imported: 1,
      skipped: 3,
    });

    const t1 = window.setTimeout(() => {
      setLiveSyncProgress({
        groupJid: jid,
        groupName: targetName,
        imported: 4,
        skipped: 9,
      });
      setMessages((prev) =>
        prev.map((item) =>
          item.id === "msg-108"
            ? {
                ...item,
                extractionJobStatus: null,
                media: item.media.map((m) =>
                  m.downloadStatus === "pending"
                    ? {
                        ...m,
                        downloadStatus: "stored",
                        url: m.recoverUrl ?? "/demo-media/sneakers-white.jpg",
                      }
                    : m,
                ),
              }
            : item,
        ),
      );
    }, 1000);

    const t2 = window.setTimeout(() => {
      setLiveSyncProgress(null);
      completeGroupSync(jid, targetName);
      showToast({
        message: `اكتملت مزامنة «${targetName}» بنجاح`,
        tone: "success",
      });
    }, 2000);

    syncTimersRef.current.push(t1, t2);
  };

  const triggerSyncAllGroups = () => {
    if (!whatsappConnected) {
      showToast({
        message: "واتساب غير متصل — أعد الربط أولًا لاستئناف المزامنة",
        tone: "warning",
      });
      return;
    }
    if (liveSyncProgress || groups.length === 0) return;
    const queue = [...groups];
    const total = queue.length;

    const runStep = (idx: number) => {
      const target = queue[idx];
      if (!target) {
        setLiveSyncProgress(null);
        showToast({
          message: `اكتملت مزامنة جميع المجموعات (${total}) وتحديث الوسائط`,
          tone: "success",
        });
        return;
      }

      setGroups((prev) =>
        prev.map((g) =>
          g.groupJid === target.groupJid
            ? { ...g, status: "running", lastError: null }
            : g,
        ),
      );
      setLiveSyncProgress({
        groupJid: target.groupJid,
        groupName: target.groupName,
        imported: 2,
        skipped: 5,
        stepIndex: idx + 1,
        stepTotal: total,
      });

      const tDone = window.setTimeout(() => {
        if (target.groupJid === "12036304111@g.us") {
          setMessages((prev) =>
            prev.map((item) =>
              item.id === "msg-108"
                ? {
                    ...item,
                    extractionJobStatus: null,
                    media: item.media.map((m) =>
                      m.downloadStatus === "pending"
                        ? {
                            ...m,
                            downloadStatus: "stored",
                            url: m.recoverUrl ?? "/demo-media/sneakers-white.jpg",
                          }
                        : m,
                    ),
                  }
                : item,
            ),
          );
        }
        completeGroupSync(target.groupJid, target.groupName);
        runStep(idx + 1);
      }, 1150);

      syncTimersRef.current.push(tDone);
    };

    runStep(0);
  };

  const toggleSelectMessage = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openLightboxForMessage = (
    msg: DemoMessageGroup,
    startMediaId: string,
    extraImages?: MediaItem[],
  ) => {
    const sourceList = extraImages ?? msg.media;
    const storedVisuals = sourceList
      .filter(
        (m) =>
          m.downloadStatus === "stored" &&
          (m.mediaType === "image" || m.mediaType === "video") &&
          (m.url || m.thumbnailUrl),
      )
      .map((m) => ({
        id: m.id,
        url: assetUrl(m.mediaType === "video" ? (m.thumbnailUrl ?? m.url) : m.url)!,
        mediaType: m.mediaType as "image" | "video",
        durationLabel: m.durationLabel,
      }));
    if (storedVisuals.length === 0) return;
    const startIndex = Math.max(
      0,
      storedVisuals.findIndex((item) => item.id === startMediaId),
    );
    setLightboxCaptionVisible(true);
    setLightbox({
      images: storedVisuals,
      index: startIndex,
      senderName: msg.senderName,
      caption: msg.text,
    });
  };

  const totalSavedAcrossGroups = syncedGroups.reduce(
    (acc, g) => acc + g.savedMessageCount,
    0,
  );

  const handleCopyMessageText = (msg: DemoMessageGroup) => {
    setCardActionMsg(null);
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(msg.text).catch(() => {});
    }
    showToast({ message: "تم نسخ نص الرسالة إلى الحافظة", tone: "info" });
  };

  const handleSaveManagedGroups = (selections: DraftGroupSelection[]) => {
    const existingByJid = new Map(syncedGroups.map((g) => [g.groupJid, g]));
    const nextGroups: DemoSyncGroup[] = selections.map((sel) => {
      const existing = existingByJid.get(sel.groupJid);
      if (existing) {
        return {
          ...existing,
          productAutoExtract: sel.productAutoExtract,
        };
      }
      return {
        groupJid: sel.groupJid,
        groupName: sel.groupName,
        status: "idle",
        savedMessageCount: 0,
        importedCount: 0,
        skippedCount: 0,
        failedCount: 0,
        lastSyncedLabel: "لم تُزامن بعد",
        lastError: null,
        productAutoExtract: sel.productAutoExtract,
      };
    });
    setGroups(nextGroups);
    if (
      nextGroups.length > 0 &&
      !nextGroups.some((g) => g.groupJid === activeGroupJid)
    ) {
      setActiveGroupJid(nextGroups[0].groupJid);
    }
    setScreen("sync-hub");
    showToast({
      message:
        nextGroups.length === 0
          ? "تم إلغاء تحديد جميع المجموعات"
          : `تم حفظ إعدادات ${formatArabicGroupsGenitive(nextGroups.length)} بنجاح`,
      tone: "success",
    });
  };

  return (
    <div
      dir="rtl"
      className="h-[100dvh] lg:min-h-screen lg:h-auto w-full flex flex-col transition-colors duration-200 overflow-hidden lg:overflow-visible"
      style={{
        fontFamily: "'Cairo', system-ui, -apple-system, sans-serif",
        backgroundColor: theme === "dark" ? "#070E16" : "#E9EFECE0",
        color: colors.foreground,
      }}
    >
      {/* Top Studio Control Header — Distinct studio tint + collapsible on mobile for full-screen preview! */}
      {studioBarCollapsed ? (
        <div
          className="lg:hidden sticky top-0 z-30 border-b px-3 py-1.5 flex items-center justify-between gap-2 shrink-0"
          style={{
            backgroundColor: theme === "dark" ? "#09111B" : "#DCE5E1",
            borderColor: colors.border,
          }}
        >
          <span
            className="text-[11.5px] font-bold"
            style={{ color: colors.mutedForeground }}
          >
            وضع العرض الكامل ·{" "}
            <strong style={{ color: colors.foreground }}>
              {screen === "sync-hub"
                ? "1. المصادر"
                : screen === "manage-groups"
                  ? "2. المجموعات"
                  : "3. الرسائل"}
            </strong>
          </span>
          <button
            type="button"
            onClick={() => setStudioBarCollapsed(false)}
            className="h-8 px-2.5 rounded-lg border text-[11.5px] font-extrabold inline-flex items-center gap-1 cursor-pointer active:scale-[0.97] transition"
            style={{
              backgroundColor: colors.card,
              borderColor: colors.controlBorder,
              color: colors.primary,
            }}
          >
            <span>إظهار شريط المعاينة</span>
            <ChevronDown size={14} />
          </button>
        </div>
      ) : (
        <div
          className="sticky top-0 z-30 border-b backdrop-blur-md shrink-0"
          style={{
            backgroundColor:
              theme === "dark" ? "rgba(8,15,24,0.97)" : "rgba(232,239,236,0.97)",
            borderColor: colors.border,
          }}
        >
          <div className="max-w-6xl mx-auto px-2.5 lg:px-4 py-1.5 lg:py-2.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-1.5 lg:gap-2">
            {/* Desktop Brand Title */}
            <div className="hidden lg:flex items-center gap-2.5">
              <div
                className="w-8 h-8 rounded-[10px] flex items-center justify-center font-extrabold text-sm shrink-0"
                style={{
                  backgroundColor: colors.primary,
                  color: colors.primaryForeground,
                }}
              >
                M
              </div>
              <div>
                <div className="text-[14px] font-extrabold leading-tight">
                  MenaFlow — معاينة تفاعلية كاملة لمصادر البيانات وواتساب
                </div>
                <div
                  className="text-[11.5px]"
                  style={{ color: colors.mutedForeground }}
                >
                  جرّب الرحلة الكاملة: مصادر البيانات ← إدارة واختيار المجموعات ← رسائل المجموعة (مع مقارنة الوضع الحالي في كل خطوة)
                </div>
              </div>
            </div>

            {/* Mobile Row 1 / Desktop Right: Mode Toggle + Utility Buttons (ALL visible on 360px!) */}
            <div className="flex items-center justify-between lg:justify-end gap-1.5 lg:gap-2 w-full lg:w-auto">
              {/* Proposed vs Current Toggle */}
              <div
                className="inline-flex rounded-xl p-0.5 border shrink-0"
                style={{
                  backgroundColor: colors.secondary,
                  borderColor: colors.border,
                }}
              >
                <button
                  type="button"
                  onClick={() => setPreviewMode("proposed")}
                  className="h-8 lg:h-9 px-2.5 lg:px-3 rounded-[10px] text-[11.5px] lg:text-[12px] font-bold transition-all cursor-pointer"
                  style={{
                    backgroundColor:
                      previewMode === "proposed" ? colors.primary : "transparent",
                    color:
                      previewMode === "proposed"
                        ? colors.primaryForeground
                        : colors.mutedForeground,
                  }}
                >
                  المقترح
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewMode("current")}
                  className="h-8 lg:h-9 px-2.5 lg:px-3 rounded-[10px] text-[11.5px] lg:text-[12px] font-bold transition-all cursor-pointer"
                  style={{
                    backgroundColor:
                      previewMode === "current" ? colors.destructive : "transparent",
                    color:
                      previewMode === "current"
                        ? colors.destructiveForeground
                        : colors.mutedForeground,
                  }}
                >
                  الحالي (للمقارنة)
                </button>
              </div>

              {/* Desktop-only 3-Step Journey Switcher inline */}
              <div
                className="hidden lg:inline-flex rounded-xl p-0.5 border shrink-0"
                style={{
                  backgroundColor: colors.secondary,
                  borderColor: colors.border,
                }}
              >
                {(
                  [
                    ["sync-hub", "1. المصادر"],
                    ["manage-groups", "2. المجموعات"],
                    ["messages", "3. الرسائل"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setScreen(id)}
                    className="h-9 px-2.5 rounded-[10px] text-[12px] font-bold cursor-pointer whitespace-nowrap"
                    style={{
                      backgroundColor:
                        screen === id ? colors.card : "transparent",
                      color:
                        screen === id
                          ? previewMode === "current"
                            ? colors.destructive
                            : colors.primary
                          : colors.mutedForeground,
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Studio-level Onboarding Mode preview toggle (shown cleanly only on Screen 2!) */}
              {previewMode === "proposed" && screen === "manage-groups" && (
                <button
                  type="button"
                  onClick={() => setManageOnboardingPreview((v) => !v)}
                  className="hidden lg:inline-flex h-9 px-2.5 rounded-xl border text-[11.5px] font-bold items-center shrink-0 cursor-pointer"
                  style={{
                    backgroundColor: manageOnboardingPreview
                      ? colors.accent
                      : colors.card,
                    borderColor: manageOnboardingPreview
                      ? colors.primary
                      : colors.border,
                    color: manageOnboardingPreview
                      ? colors.accentForeground
                      : colors.mutedForeground,
                  }}
                  title="تبديل معاينة الشاشة 2 بين وضع الإدارة اليومية والإعداد الأولي"
                >
                  {manageOnboardingPreview ? "وضع الإعداد الأولي ✓" : "معاينة الإعداد الأولي"}
                </button>
              )}

              {/* Utility Controls: Theme + Guide + Reset + Collapse (Always visible!) */}
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
                  className="h-9 px-2.5 rounded-xl text-[11.5px] lg:text-[12px] font-bold border inline-flex items-center gap-1 shrink-0 cursor-pointer active:scale-[0.96] transition"
                  style={{
                    backgroundColor: colors.card,
                    borderColor: colors.controlBorder,
                    color: colors.foreground,
                  }}
                  title="تبديل المظهر النهاري / الليلي"
                  aria-label={theme === "light" ? "تفعيل الوضع الداكن" : "تفعيل الوضع النهاري"}
                >
                  {theme === "light" ? <Moon size={14} /> : <Sun size={14} />}
                  <span className="hidden sm:inline">
                    {theme === "light" ? "داكن" : "نهاري"}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setMobileGuideOpen(true)}
                  className="lg:hidden w-9 h-9 inline-flex items-center justify-center rounded-xl text-[11.5px] font-bold border shrink-0 cursor-pointer active:scale-[0.96] transition"
                  style={{
                    backgroundColor: colors.card,
                    borderColor: colors.controlBorder,
                    color: colors.primary,
                  }}
                  title="ماذا تجرّب؟"
                  aria-label="دليل التجربة"
                >
                  <HelpCircle size={15} />
                </button>

                <button
                  type="button"
                  onClick={resetDemo}
                  className="w-9 h-9 inline-flex items-center justify-center rounded-xl text-[12px] font-bold border shrink-0 cursor-pointer active:scale-[0.96] transition"
                  style={{
                    backgroundColor: colors.card,
                    borderColor: colors.controlBorder,
                    color: colors.mutedForeground,
                  }}
                  title="إعادة ضبط النموذج"
                  aria-label="إعادة ضبط النموذج"
                >
                  <RotateCcw size={14} />
                </button>

                <button
                  type="button"
                  onClick={() => setStudioBarCollapsed(true)}
                  className="lg:hidden w-9 h-9 inline-flex items-center justify-center rounded-xl border shrink-0 cursor-pointer active:scale-[0.96] transition"
                  style={{
                    backgroundColor: colors.card,
                    borderColor: colors.controlBorder,
                    color: colors.mutedForeground,
                  }}
                  title="طيّ شريط المعاينة للعرض الكامل"
                  aria-label="طي شريط المعاينة"
                >
                  <ChevronUp size={15} />
                </button>
              </div>
            </div>

            {/* Mobile Row 2: Full-width 3-Step Journey Switcher (+ Onboarding toggle on Screen 2) */}
            <div className="flex lg:hidden items-center gap-1.5 w-full">
              <div
                className="flex-1 grid grid-cols-3 rounded-xl p-0.5 border"
                style={{
                  backgroundColor: colors.secondary,
                  borderColor: colors.border,
                }}
              >
                {(
                  [
                    ["sync-hub", "1. المصادر"],
                    ["manage-groups", "2. المجموعات"],
                    ["messages", "3. الرسائل"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setScreen(id)}
                    className="h-8 px-1.5 rounded-[9px] text-[11.5px] font-extrabold cursor-pointer whitespace-nowrap"
                    style={{
                      backgroundColor:
                        screen === id ? colors.card : "transparent",
                      color:
                        screen === id
                          ? previewMode === "current"
                            ? colors.destructive
                            : colors.primary
                          : colors.mutedForeground,
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {previewMode === "proposed" && screen === "manage-groups" && (
                <button
                  type="button"
                  onClick={() => setManageOnboardingPreview((v) => !v)}
                  className="h-9 px-2.5 rounded-xl border text-[11px] font-extrabold shrink-0 cursor-pointer"
                  style={{
                    backgroundColor: manageOnboardingPreview
                      ? colors.accent
                      : colors.card,
                    borderColor: manageOnboardingPreview
                      ? colors.primary
                      : colors.controlBorder,
                    color: manageOnboardingPreview
                      ? colors.accentForeground
                      : colors.mutedForeground,
                  }}
                >
                  {manageOnboardingPreview ? "إعداد أولي ✓" : "إعداد أولي"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area: Full-bleed App on Mobile, Realistic Phone Frame + Guide on Desktop */}
      <div className="flex-1 min-h-0 w-full lg:max-w-6xl lg:mx-auto lg:px-4 lg:py-6 flex flex-col lg:flex-row lg:items-start lg:justify-center lg:gap-7">
        {/* App Viewport Container (Full-bleed on Mobile, Phone Frame on Desktop) */}
        <div className="flex-1 min-h-0 w-full lg:flex-none lg:max-w-[420px] shrink-0 flex flex-col">
          <div
            className="relative flex-1 min-h-0 w-full flex flex-col lg:rounded-[38px] lg:p-[9px] lg:shadow-2xl lg:border"
            style={{
              backgroundColor: theme === "dark" ? "#050A10" : "#182836",
              borderColor: theme === "dark" ? "#263848" : "#2D4253",
            }}
          >
            {/* Inner App Screen */}
            <div
              className="relative flex-1 min-h-0 w-full lg:rounded-[30px] overflow-hidden flex flex-col lg:h-[min(820px,calc(100vh-118px))] lg:min-h-[620px]"
              style={{
                backgroundColor: colors.background,
              }}
            >
              {/* Desktop-only simulated Status Bar (hidden on real phones!) */}
              <div
                className="hidden lg:flex px-5 pt-2.5 pb-1.5 items-center justify-between text-[11px] font-bold select-none shrink-0"
                style={{
                  backgroundColor: colors.card,
                  color: colors.foreground,
                }}
              >
                <span>09:41</span>
                <div
                  className="w-20 h-4 rounded-full"
                  style={{
                    backgroundColor: theme === "dark" ? "#070E16" : "#152B3B",
                  }}
                />
                <span className="flex items-center gap-1 text-[10.5px]">
                  <span>5G</span>
                  <span>100%</span>
                </span>
              </div>

              {/* Screen Body — Full 3-screen journey in BOTH Proposed and Current modes */}
              {previewMode === "current" ? (
                screen === "sync-hub" ? (
                  <CurrentSourcesSyncComparison
                    colors={colors}
                    onOpenCurrentManage={() => setScreen("manage-groups")}
                    onOpenCurrentMessages={() => setScreen("messages")}
                    onSwitchToProposed={() => setPreviewMode("proposed")}
                  />
                ) : screen === "manage-groups" ? (
                  <CurrentManageGroupsComparison
                    colors={colors}
                    onSwitchToProposed={() => setPreviewMode("proposed")}
                  />
                ) : (
                  <CurrentModalComparison
                    colors={colors}
                    groupName={activeGroup.groupName}
                    messages={groupMessages}
                    onSwitchToProposed={() => setPreviewMode("proposed")}
                  />
                )
              ) : screen === "sync-hub" ? (
                <SyncHubScreen
                  colors={colors}
                  theme={theme}
                  whatsappConnected={whatsappConnected}
                  groups={syncedGroups}
                  messages={messages}
                  totalSaved={totalSavedAcrossGroups}
                  liveSyncProgress={liveSyncProgress}
                  settingsExpanded={settingsExpanded}
                  onToggleSettingsExpanded={() => setSettingsExpanded((v) => !v)}
                  syncSettings={syncSettings}
                  onUpdateSyncSetting={(k, v) => {
                    setSyncSettings((prev) => ({ ...prev, [k]: v }));
                    if (k !== "historyLimit") {
                      showToast({
                        message: "تم حفظ إعداد المزامنة تلقائيًا",
                        tone: "info",
                      });
                    }
                  }}
                  onOpenGroup={switchToGroup}
                  onRunSync={triggerLiveSync}
                  onSyncAll={triggerSyncAllGroups}
                  onManageGroups={() => setScreen("manage-groups")}
                  onOpenConnectionSheet={() => {
                    setConfirmDisconnect(false);
                    setConnectionSheetOpen(true);
                  }}
                  onReconnectWhatsApp={() => {
                    setWhatsappConnected(true);
                    showToast({
                      message: "تمت إعادة ربط حساب واتساب بنجاح (+967 771 234 567)",
                      tone: "success",
                    });
                  }}
                  onShowToast={showToast}
                />
              ) : screen === "manage-groups" ? (
                <GroupsManagerView
                  colors={colors}
                  theme={theme}
                  currentGroups={syncedGroups}
                  onboardingPreview={manageOnboardingPreview}
                  onFooterModeChange={setManageFooterMode}
                  onSave={handleSaveManagedGroups}
                  onCancel={() => setScreen("sync-hub")}
                  onRefreshDirectory={() =>
                    showToast({
                      message: "تم تحديث قائمة المجموعات من واتساب (16 مجموعة)",
                      tone: "info",
                    })
                  }
                />
              ) : syncedGroups.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center p-6 text-center gap-3">
                  <div
                    className="w-12 h-12 rounded-2xl flex items-center justify-center"
                    style={{
                      backgroundColor: colors.accent,
                      color: colors.accentForeground,
                    }}
                  >
                    <Users size={22} />
                  </div>
                  <div
                    className="text-[15px] font-extrabold"
                    style={{ color: colors.foreground }}
                  >
                    لم يتم اختيار أي مجموعة بعد
                  </div>
                  <div
                    className="text-[12.5px] leading-relaxed max-w-xs"
                    style={{ color: colors.mutedForeground }}
                  >
                    اختر مجموعة واحدة على الأقل من «إدارة المجموعات» لعرض رسائلها
                    ومزامنتها هنا.
                  </div>
                  <button
                    type="button"
                    onClick={() => setScreen("manage-groups")}
                    className="h-10 px-4 rounded-xl text-[13px] font-extrabold flex items-center gap-1.5 cursor-pointer"
                    style={{
                      backgroundColor: colors.primary,
                      color: colors.primaryForeground,
                    }}
                  >
                    <Plus size={15} />
                    <span>اختيار المجموعات</span>
                  </button>
                </div>
              ) : (
                <div className="flex-1 flex flex-col min-h-0 relative">
                  {/* Slim 2-Row Sticky Header (saves ~85px vertical space on phones!) */}
                  <div
                    className="px-3 pt-2 pb-2 border-b shrink-0 flex flex-col gap-2"
                    style={{
                      backgroundColor: colors.card,
                      borderColor: colors.border,
                    }}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      {/* Right side (RTL start): Unified Back Button + Group Switcher (40px touch targets) */}
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={() => setScreen("sync-hub")}
                          aria-label="العودة إلى سجل المجموعات"
                          className="w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 cursor-pointer active:scale-[0.96] active:opacity-85 transition"
                          style={{
                            backgroundColor: colors.background,
                            borderColor: colors.controlBorder,
                            color: colors.foreground,
                          }}
                        >
                          <ArrowRight size={18} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setGroupSwitcherOpen(true)}
                          className="min-w-0 flex-1 min-h-[40px] text-right flex items-center gap-1 py-1 px-1 rounded-xl hover:opacity-85 cursor-pointer"
                        >
                          <span
                            className="text-[15px] font-extrabold truncate"
                            style={{ color: colors.foreground }}
                          >
                            {activeGroup.groupName}
                          </span>
                          <ChevronDown
                            size={16}
                            className="shrink-0"
                            style={{ color: colors.primary }}
                          />
                        </button>
                      </div>

                      {/* Left side (RTL end): Expandable Search + Filter + Select (40px targets + controlBorder!) */}
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            if (searchOpen && searchQuery) {
                              setSearchQuery("");
                            }
                            setSearchOpen((v) => !v);
                          }}
                          aria-label="بحث في الرسائل"
                          aria-pressed={Boolean(searchOpen || searchQuery)}
                          className="w-10 h-10 rounded-xl border flex items-center justify-center cursor-pointer active:scale-[0.96] transition"
                          style={{
                            backgroundColor:
                              searchOpen || searchQuery
                                ? colors.accent
                                : colors.background,
                            borderColor:
                              searchOpen || searchQuery
                                ? colors.primary
                                : colors.controlBorder,
                            color:
                              searchOpen || searchQuery
                                ? colors.accentForeground
                                : colors.mutedForeground,
                          }}
                        >
                          {searchOpen ? <X size={16} /> : <Search size={16} />}
                        </button>

                        <button
                          type="button"
                          onClick={() => setFilterSheetOpen(true)}
                          aria-label="خيارات التصفية والترتيب"
                          className="relative w-10 h-10 rounded-xl border flex items-center justify-center cursor-pointer active:scale-[0.96] transition"
                          style={{
                            backgroundColor:
                              activeAdvancedFilterCount > 0
                                ? colors.accent
                                : colors.background,
                            borderColor:
                              activeAdvancedFilterCount > 0
                                ? colors.primary
                                : colors.controlBorder,
                            color:
                              activeAdvancedFilterCount > 0
                                ? colors.accentForeground
                                : colors.mutedForeground,
                          }}
                        >
                          <Filter size={16} />
                          {activeAdvancedFilterCount > 0 && (
                            <span
                              className="absolute -top-1 -left-1 min-w-[18px] h-[18px] px-1 rounded-full text-[11px] font-extrabold flex items-center justify-center"
                              style={{
                                backgroundColor: colors.primary,
                                color: colors.primaryForeground,
                              }}
                            >
                              {activeAdvancedFilterCount}
                            </span>
                          )}
                        </button>

                        <button
                          type="button"
                          aria-pressed={selectMode}
                          onClick={() => {
                            setSelectMode((v) => !v);
                            setSelectedIds(new Set());
                          }}
                          className="h-10 px-3 rounded-xl border text-[12px] font-extrabold cursor-pointer active:scale-[0.96] transition"
                          style={{
                            backgroundColor: selectMode
                              ? colors.primary
                              : colors.secondary,
                            borderColor: selectMode
                              ? colors.primary
                              : colors.controlBorder,
                            color: selectMode
                              ? colors.primaryForeground
                              : colors.foreground,
                          }}
                        >
                          {selectMode ? "إلغاء" : "تحديد"}
                        </button>
                      </div>
                    </div>

                    {/* Expandable On-Demand Search Bar */}
                    {(searchOpen || searchQuery) && (
                      <div
                        className="h-10 rounded-xl border px-3 flex items-center gap-2"
                        style={{
                          backgroundColor: colors.background,
                          borderColor: colors.primary,
                        }}
                      >
                        <Search
                          size={15}
                          className="shrink-0"
                          style={{ color: colors.primary }}
                        />
                        <input
                          type="text"
                          autoFocus
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          placeholder="ابحث في النص أو اسم المنتج أو المرسل…"
                          className="w-full bg-transparent outline-none text-[13px] font-medium"
                          style={{ color: colors.foreground }}
                        />
                        {searchQuery && (
                          <button
                            type="button"
                            onClick={() => setSearchQuery("")}
                            className="w-9 h-9 -ml-1.5 rounded-full flex items-center justify-center cursor-pointer"
                            style={{ color: colors.mutedForeground }}
                            aria-label="مسح البحث"
                          >
                            <X size={15} />
                          </button>
                        )}
                      </div>
                    )}

                    {/* Horizontal Server-Style Filter Chips (36px touch height, >=12px Arabic type) */}
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
                      {(
                        [
                          { id: "all", label: "الكل", count: chipCounts.all },
                          {
                            id: "actionable",
                            label: "تحتاج قرار",
                            count: chipCounts.actionable,
                          },
                          {
                            id: "media",
                            label: "ذات وسائط",
                            count: chipCounts.media,
                          },
                          {
                            id: "processed",
                            label: "محوّلة",
                            count: chipCounts.processed,
                          },
                          {
                            id: "issues",
                            label: "مشاكل وسائط",
                            count: chipCounts.issues,
                          },
                        ] as const
                      ).map((chip) => {
                        const selected = !onlySuggestionsBanner && filterChip === chip.id;
                        return (
                          <button
                            key={chip.id}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => {
                              setOnlySuggestionsBanner(false);
                              setFilterChip(chip.id);
                            }}
                            className="h-9 px-3 rounded-full text-[12px] font-bold flex items-center gap-1.5 shrink-0 active:scale-[0.97] transition cursor-pointer"
                            style={{
                              backgroundColor: selected
                                ? colors.primary
                                : colors.secondary,
                              color: selected
                                ? colors.primaryForeground
                                : colors.mutedForeground,
                            }}
                          >
                            <span>{chip.label}</span>
                            <span
                              className="px-1.5 py-0.5 rounded-full text-[11px] font-extrabold"
                              style={{
                                backgroundColor: selected
                                  ? "rgba(255,255,255,0.22)"
                                  : colors.card,
                                color: selected
                                  ? colors.primaryForeground
                                  : colors.foreground,
                              }}
                            >
                              {chip.count}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {/* Unified Persistent Active Filters Bar (every active condition has a removable pill + live match count!) */}
                    {hasAnyActiveFilterPill && (
                      <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                        <span
                          className="text-[11.5px] font-bold px-2 py-1 rounded-lg"
                          style={{
                            backgroundColor: colors.background,
                            color: colors.mutedForeground,
                          }}
                        >
                          يظهر {visibleMessages.length} من {groupMessages.length}
                        </span>
                        {searchQuery.trim() && (
                          <button
                            type="button"
                            onClick={() => setSearchQuery("")}
                            className="h-9 px-3 rounded-full text-[12px] font-bold inline-flex items-center gap-1.5 cursor-pointer max-w-[190px]"
                            style={{
                              backgroundColor: colors.accent,
                              color: colors.accentForeground,
                            }}
                          >
                            <span className="truncate">
                              بحث: «{searchQuery.trim()}»
                            </span>
                            <X size={13} className="shrink-0" />
                          </button>
                        )}
                        {onlySuggestionsBanner && (
                          <button
                            type="button"
                            onClick={() => setOnlySuggestionsBanner(false)}
                            className="h-9 px-3 rounded-full text-[12px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                            style={{
                              backgroundColor: colors.warningSoft,
                              color: colors.warning,
                            }}
                          >
                            <span>اقتراحات الربط فقط</span>
                            <X size={13} />
                          </button>
                        )}
                        {senderFilter !== "all" && (
                          <button
                            type="button"
                            onClick={() => setSenderFilter("all")}
                            className="h-9 px-3 rounded-full text-[12px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                            style={{
                              backgroundColor: colors.accent,
                              color: colors.accentForeground,
                            }}
                          >
                            <span>
                              {senderFilter === "merchant"
                                ? "رسائلي فقط"
                                : "رسائل الآخرين"}
                            </span>
                            <X size={13} />
                          </button>
                        )}
                        {hideShortInquiries && (
                          <button
                            type="button"
                            onClick={() => setHideShortInquiries(false)}
                            className="h-9 px-3 rounded-full text-[12px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                            style={{
                              backgroundColor: colors.accent,
                              color: colors.accentForeground,
                            }}
                          >
                            <span>إخفاء الاستفسارات القصيرة</span>
                            <X size={13} />
                          </button>
                        )}
                        {sortOrder === "asc" && (
                          <button
                            type="button"
                            onClick={() => setSortOrder("desc")}
                            className="h-9 px-3 rounded-full text-[12px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                            style={{
                              backgroundColor: colors.secondary,
                              color: colors.foreground,
                            }}
                          >
                            <span>الأقدم أولًا</span>
                            <X size={13} />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={clearAllActiveFilters}
                          className="h-9 px-2.5 rounded-xl text-[12px] font-extrabold cursor-pointer mr-auto"
                          style={{ color: colors.primary }}
                        >
                          مسح الكل
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Scrollable Feed */}
                  <div className="flex-1 overflow-y-auto px-3 py-2.5 flex flex-col gap-2.5">
                    {!whatsappConnected && (
                      <div
                        className="rounded-2xl px-3 py-2.5 border flex items-center justify-between gap-2"
                        style={{
                          backgroundColor: colors.destructiveSoft,
                          borderColor:
                            theme === "dark" ? "#6E2E35" : "#F5C2C2",
                        }}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <WifiOff
                            size={15}
                            className="shrink-0"
                            style={{ color: colors.destructive }}
                          />
                          <span
                            className="text-[12px] font-bold leading-snug"
                            style={{ color: colors.destructive }}
                          >
                            واتساب غير متصل — تعرض الرسائل المحفوظة فقط.
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setWhatsappConnected(true);
                            showToast({
                              message:
                                "تمت إعادة ربط حساب واتساب بنجاح (+967 771 234 567)",
                              tone: "success",
                            });
                          }}
                          className="h-9 px-3 rounded-xl text-[12px] font-extrabold shrink-0 cursor-pointer active:scale-[0.97] transition"
                          style={{
                            backgroundColor: colors.destructive,
                            color: colors.destructiveForeground,
                          }}
                        >
                          إعادة الربط
                        </button>
                      </div>
                    )}

                    {/* Scrollable Sync Status Strip — Clean, single-purpose, zero confusing toggle! */}
                    {liveSyncProgress?.groupJid === activeGroup.groupJid ? (
                      <div
                        className="rounded-2xl px-3 py-2.5 flex items-center justify-between gap-2 border"
                        style={{
                          backgroundColor: colors.accent,
                          borderColor: colors.primary,
                        }}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Loader2
                            size={15}
                            className="animate-spin shrink-0"
                            style={{ color: colors.primary }}
                          />
                          <span
                            className="text-[12px] font-bold truncate"
                            style={{ color: colors.accentForeground }}
                          >
                            جارٍ المزامنة… استُورد {liveSyncProgress.imported} · تخطّى{" "}
                            {liveSyncProgress.skipped}
                          </span>
                        </div>
                        <span
                          className="text-[11.5px] font-bold shrink-0"
                          style={{ color: colors.accentForeground }}
                        >
                          مباشر
                        </span>
                      </div>
                    ) : (
                      <div
                        className="rounded-2xl px-3 py-2 border flex items-center justify-between gap-2 text-[12px]"
                        style={{
                          backgroundColor: colors.card,
                          borderColor: colors.border,
                        }}
                      >
                        <div
                          className="flex items-center gap-1.5 flex-wrap min-w-0"
                          style={{ color: colors.mutedForeground }}
                        >
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{
                              backgroundColor:
                                activeGroup.status === "complete"
                                  ? colors.primary
                                  : activeGroup.status === "partial"
                                    ? colors.warning
                                    : activeGroup.status === "failed"
                                      ? colors.destructive
                                      : colors.mutedForeground,
                            }}
                          />
                          <span>{activeGroup.lastSyncedLabel}</span>
                          <span>·</span>
                          <span>
                            {formatArabicMessagesCount(
                              activeGroup.savedMessageCount,
                            )}
                          </span>
                          <span>·</span>
                          <span
                            className="font-bold"
                            style={{
                              color: activeGroup.productAutoExtract
                                ? colors.primary
                                : colors.mutedForeground,
                            }}
                          >
                            {activeGroup.productAutoExtract
                              ? "تحليل تلقائي"
                              : "يدوي"}
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={Boolean(liveSyncProgress)}
                          onClick={() => triggerLiveSync(activeGroup.groupJid)}
                          className="h-9 px-3 rounded-xl text-[12px] font-extrabold flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-55"
                          style={{
                            backgroundColor: colors.accent,
                            color: colors.accentForeground,
                          }}
                        >
                          <RefreshCw
                            size={13}
                            className={liveSyncProgress ? "animate-spin" : ""}
                          />
                          <span>
                            {liveSyncProgress ? "مزامنة أخرى…" : "مزامنة"}
                          </span>
                        </button>
                      </div>
                    )}
                    {/* Pending Associations Quick-Review Banner (WCAG AAA warningForeground!) */}
                    {pendingSuggestionsCount > 0 && (
                      <div
                        className="rounded-2xl px-3 py-2.5 border flex items-center justify-between gap-2"
                        style={{
                          backgroundColor: colors.warningSoft,
                          borderColor:
                            theme === "dark" ? "#5A441F" : "#F3D39A",
                        }}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Link2
                            size={15}
                            className="shrink-0"
                            style={{ color: colors.warning }}
                          />
                          <span
                            className="text-[12px] font-bold truncate"
                            style={{ color: colors.foreground }}
                          >
                            {pendingSuggestionsCount === 1
                              ? "اقتراح ربط واحد يحتاج قرارك"
                              : `${pendingSuggestionsCount} اقتراحات ربط تحتاج قرارك`}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setOnlySuggestionsBanner((v) => !v)}
                          className="h-9 px-3 rounded-xl text-[12px] font-extrabold shrink-0 cursor-pointer"
                          style={{
                            backgroundColor: onlySuggestionsBanner
                              ? colors.warning
                              : colors.card,
                            color: onlySuggestionsBanner
                              ? colors.warningForeground
                              : colors.warning,
                          }}
                        >
                          {onlySuggestionsBanner ? "عرض الكل" : "عرضها فقط"}
                        </button>
                      </div>
                    )}

                    {/* Failed Sync Error Notice inside group if applicable */}
                    {activeGroup.status === "failed" && (
                      <div
                        className="rounded-2xl px-3 py-2.5 border flex items-center justify-between gap-2"
                        style={{
                          backgroundColor: colors.destructiveSoft,
                          borderColor:
                            theme === "dark" ? "#6E2E35" : "#F5C2C2",
                        }}
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          <AlertCircle
                            size={15}
                            className="shrink-0 mt-0.5"
                            style={{ color: colors.destructive }}
                          />
                          <span
                            className="text-[12px] font-bold leading-snug"
                            style={{ color: colors.destructive }}
                          >
                            {activeGroup.lastError ??
                              "تعذّر إكمال المزامنة الأخيرة — أعد المحاولة الآن."}
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={Boolean(liveSyncProgress)}
                          onClick={() => triggerLiveSync(activeGroup.groupJid)}
                          className="h-9 px-3 rounded-xl text-[12px] font-extrabold shrink-0 cursor-pointer active:scale-[0.97] transition disabled:opacity-55"
                          style={{
                            backgroundColor: colors.destructive,
                            color: colors.destructiveForeground,
                          }}
                        >
                          إعادة المحاولة
                        </button>
                      </div>
                    )}

                    {/* Partial Sync Notice inside group if applicable */}
                    {activeGroup.status === "partial" && (
                      <div
                        className="rounded-2xl px-3 py-2.5 border flex items-center justify-between gap-2"
                        style={{
                          backgroundColor: colors.card,
                          borderColor: colors.border,
                        }}
                      >
                        <span
                          className="text-[12px] leading-relaxed"
                          style={{ color: colors.mutedForeground }}
                        >
                          اكتملت المزامنة جزئيًا — استُورد{" "}
                          {formatArabicMessagesCount(activeGroup.importedCount)}.
                        </span>
                        <button
                          type="button"
                          disabled={Boolean(liveSyncProgress)}
                          onClick={() => triggerLiveSync(activeGroup.groupJid)}
                          className="h-9 px-3 rounded-xl text-[12px] font-extrabold shrink-0 cursor-pointer disabled:opacity-55"
                          style={{
                            backgroundColor: colors.accent,
                            color: colors.accentForeground,
                          }}
                        >
                          متابعة المزامنة
                        </button>
                      </div>
                    )}

                    {/* Empty State */}
                    {groupedByDate.length === 0 ? (
                      <div
                        className="rounded-2xl border p-6 text-center flex flex-col items-center gap-2.5 my-4"
                        style={{
                          backgroundColor: colors.card,
                          borderColor: colors.border,
                        }}
                      >
                        <div
                          className="w-12 h-12 rounded-2xl flex items-center justify-center"
                          style={{ backgroundColor: colors.accent }}
                        >
                          <MessageCircle size={22} style={{ color: colors.accentForeground }} />
                        </div>
                        <div
                          className="text-[14.5px] font-extrabold"
                          style={{ color: colors.foreground }}
                        >
                          {groupMessages.length === 0
                            ? "لم تُستورد رسائل هذه المجموعة بعد"
                            : "لا توجد رسائل مطابقة للتصفية"}
                        </div>
                        <div
                          className="text-[12.5px] leading-relaxed"
                          style={{ color: colors.mutedForeground }}
                        >
                          {groupMessages.length === 0
                            ? "اضغط «بدء المزامنة» لاستيراد أحدث رسائل المجموعة فورًا."
                            : "جرّب مسح البحث أو اختيار تصنيف آخر."}
                        </div>
                        {groupMessages.length === 0 ? (
                          <button
                            type="button"
                            onClick={() => triggerLiveSync(activeGroup.groupJid)}
                            className="mt-1 h-10 px-4 rounded-xl text-[13px] font-extrabold flex items-center gap-1.5 cursor-pointer"
                            style={{
                              backgroundColor: colors.primary,
                              color: colors.primaryForeground,
                            }}
                          >
                            <RefreshCw size={14} />
                            <span>بدء مزامنة المجموعة</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={clearAllActiveFilters}
                            className="mt-1 h-10 px-4 rounded-xl border text-[12.5px] font-bold cursor-pointer"
                            style={{
                              borderColor: colors.border,
                              color: colors.primary,
                            }}
                          >
                            إظهار كل الرسائل
                          </button>
                        )}
                      </div>
                    ) : (
                      groupedByDate.map((section) => (
                        <div key={section.bucket} className="flex flex-col gap-2.5">
                          {/* Date Section Divider */}
                          <div className="flex items-center gap-2.5 my-0.5">
                            <div
                              className="flex-1 h-px"
                              style={{ backgroundColor: colors.border }}
                            />
                            <span
                              className="px-2.5 py-0.5 rounded-full text-[11px] font-bold"
                              style={{
                                backgroundColor: colors.secondary,
                                color: colors.mutedForeground,
                              }}
                            >
                              {section.bucket}
                            </span>
                            <div
                              className="flex-1 h-px"
                              style={{ backgroundColor: colors.border }}
                            />
                          </div>

                          {/* Clean 4-Layer Message Cards */}
                          {section.items.map((msg) => (
                            <ProposedMessageCard
                              key={msg.id}
                              msg={msg}
                              colors={colors}
                              theme={theme}
                              selectMode={selectMode}
                              selected={selectedIds.has(msg.id)}
                              expanded={expandedTextIds.has(msg.id)}
                              customerExpanded={expandedCustomerIds.has(msg.id)}
                              retryingMediaIds={retryingMediaIds}
                              playingAudioId={playingAudioId}
                              onToggleSelect={() => toggleSelectMessage(msg.id)}
                              onIneligibleSelectTap={(reason) =>
                                showToast({ message: reason, tone: "info" })
                              }
                              onLongPressSelect={() => enterSelectWithMessage(msg.id)}
                              onToggleExpand={() =>
                                setExpandedTextIds((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(msg.id)) next.delete(msg.id);
                                  else next.add(msg.id);
                                  return next;
                                })
                              }
                              onToggleCustomerExpand={() =>
                                setExpandedCustomerIds((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(msg.id)) next.delete(msg.id);
                                  else next.add(msg.id);
                                  return next;
                                })
                              }
                              onOpenMenu={() => setCardActionMsg(msg)}
                              onQueue={(reanalyze) =>
                                handleQueueSingle(msg, reanalyze)
                              }
                              onAssociationDecision={(decision) =>
                                handleAssociationDecision(msg, decision)
                              }
                              onRetryMedia={(mediaId) =>
                                handleRetryFailedMedia(msg.id, mediaId)
                              }
                              onPreviewImage={(mediaId, extra) =>
                                openLightboxForMessage(msg, mediaId, extra)
                              }
                              onOpenMedia={(media) => {
                                if (media.mediaType === "audio") {
                                  setPlayingAudioId((cur) =>
                                    cur === media.id ? null : media.id,
                                  );
                                } else {
                                  setDetailSheet({
                                    kind: "media",
                                    media,
                                    senderName: msg.senderName,
                                    caption: msg.text,
                                  });
                                }
                              }}
                              onOpenReview={() =>
                                setDetailSheet({
                                  kind: "review",
                                  title: msg.extractedProductName ?? "مراجعة المنتج",
                                  subtitle:
                                    "يفتح هذا الزر الاقتراح المستخرج مباشرة في تبويب المنتجات ← الاستخراج والمراجعة.",
                                  queuedCount: 1,
                                })
                              }
                              onOpenPost={() =>
                                setDetailSheet({
                                  kind: "post",
                                  title:
                                    msg.postPreviewTitle ?? "منشور مرتبط بالرسالة",
                                  statusLabel: msg.postStatus
                                    ? POST_STATUS_AR[msg.postStatus]
                                    : "قيد المراجعة",
                                  body: msg.text,
                                  mediaUrl: assetUrl(msg.media[0]?.url),
                                })
                              }
                            />
                          ))}
                        </div>
                      ))
                    )}

                    {/* Bottom spacer generously clears floating multi-select bar */}
                    <div className={selectMode ? "h-32 shrink-0" : "h-16 shrink-0"} />
                  </div>

                  {/* Multi-Select Floating Batch Bar */}
                  {selectMode && (
                    <div
                      className="absolute bottom-3 inset-x-3 rounded-2xl p-3 border shadow-xl flex flex-col gap-2 z-20"
                      style={{
                        backgroundColor: colors.card,
                        borderColor: colors.primary,
                      }}
                    >
                      <div className="flex items-center justify-between gap-2 text-[12px]">
                        <div className="flex items-center gap-2">
                          <span
                            className="font-extrabold"
                            style={{ color: colors.foreground }}
                          >
                            تم تحديد {selectedIds.size}
                          </span>
                          <button
                            type="button"
                            onClick={toggleSelectAllEligible}
                            className="h-9 px-3 rounded-xl text-[12px] font-extrabold cursor-pointer"
                            style={{
                              backgroundColor: colors.accent,
                              color: colors.accentForeground,
                            }}
                          >
                            {eligibleVisibleIds.length > 0 &&
                            eligibleVisibleIds.every((id) => selectedIds.has(id))
                              ? "إلغاء الكل"
                              : `تحديد الكل (${eligibleVisibleIds.length})`}
                          </button>
                        </div>
                        <span style={{ color: colors.mutedForeground }}>
                          الرصيد:{" "}
                          <strong style={{ color: colors.primary }}>
                            {aiQuotaRemaining}
                          </strong>
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={selectedIds.size === 0}
                        onClick={handleBatchQueue}
                        className="h-11 rounded-xl text-[13px] font-extrabold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45"
                        style={{
                          backgroundColor: colors.primary,
                          color: colors.primaryForeground,
                        }}
                      >
                        <Sparkles size={15} />
                        <span>
                          إرسال الكل لمراجعة المنتجات ({selectedIds.size})
                        </span>
                      </button>
                    </div>
                  )}

                  {/* Group Switcher Bottom Sheet */}
                  {groupSwitcherOpen && (
                    <BottomSheet
                      title="التبديل بين المجموعات"
                      colors={colors}
                      onClose={() => setGroupSwitcherOpen(false)}
                    >
                      <div className="flex flex-col gap-2">
                        {syncedGroups.map((g) => {
                          const isCurrent = g.groupJid === activeGroup.groupJid;
                          const pendingCount = messages.filter(
                            (m) =>
                              m.groupJid === g.groupJid &&
                              Boolean(m.associationSuggestion),
                          ).length;
                          return (
                            <button
                              key={g.groupJid}
                              type="button"
                              onClick={() => switchToGroup(g.groupJid)}
                              className="w-full p-3 rounded-2xl border text-right flex items-center justify-between gap-2 cursor-pointer"
                              style={{
                                backgroundColor: isCurrent
                                  ? colors.accent
                                  : colors.background,
                                borderColor: isCurrent
                                  ? colors.primary
                                  : colors.border,
                              }}
                            >
                              <div className="min-w-0 flex-1">
                                <div
                                  className="text-[13.5px] font-extrabold truncate"
                                  style={{ color: colors.foreground }}
                                >
                                  {g.groupName}
                                </div>
                                <div
                                  className="text-[11.5px] mt-0.5 flex items-center gap-1.5 flex-wrap"
                                  style={{ color: colors.mutedForeground }}
                                >
                                  <span>
                                    {formatArabicMessagesCount(
                                      g.savedMessageCount,
                                    )}
                                  </span>
                                  <span>·</span>
                                  <span>{g.lastSyncedLabel}</span>
                                  {pendingCount > 0 && (
                                    <span
                                      className="font-bold"
                                      style={{ color: colors.warning }}
                                    >
                                      · {pendingCount} ربط للمراجعة
                                    </span>
                                  )}
                                </div>
                              </div>
                              <SyncBadge status={g.status} colors={colors} />
                            </button>
                          );
                        })}
                      </div>
                    </BottomSheet>
                  )}

                  {/* Advanced FilterSheet (Sender + Short Inquiries + Sort — Reset clears ALL 3!) */}
                  {filterSheetOpen && (
                    <BottomSheet
                      title="خيارات التصفية والترتيب"
                      colors={colors}
                      onClose={() => setFilterSheetOpen(false)}
                      action={
                        activeAdvancedFilterCount > 0 ? (
                          <button
                            type="button"
                            onClick={() => {
                              setSenderFilter("all");
                              setHideShortInquiries(false);
                              setSortOrder("desc");
                            }}
                            className="h-9 px-2.5 rounded-xl text-[12.5px] font-extrabold cursor-pointer"
                            style={{ color: colors.primary }}
                          >
                            مسح الكل
                          </button>
                        ) : undefined
                      }
                    >
                      <div className="flex flex-col gap-4">
                        <div>
                          <div
                            className="text-[12.5px] font-bold mb-2"
                            style={{ color: colors.mutedForeground }}
                          >
                            مرسل الرسالة
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {(
                              [
                                { id: "all", label: "الكل" },
                                { id: "merchant", label: "رسائلي فقط" },
                                { id: "customer", label: "رسائل الآخرين" },
                              ] as const
                            ).map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => setSenderFilter(opt.id)}
                                className="h-10 px-3.5 rounded-xl text-[12.5px] font-bold cursor-pointer"
                                style={{
                                  backgroundColor:
                                    senderFilter === opt.id
                                      ? colors.primary
                                      : colors.secondary,
                                  color:
                                    senderFilter === opt.id
                                      ? colors.primaryForeground
                                      : colors.mutedForeground,
                                }}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div
                          className="rounded-2xl border p-3 flex items-center justify-between gap-2.5"
                          style={{
                            backgroundColor: colors.background,
                            borderColor: colors.border,
                          }}
                        >
                          <div className="min-w-0 flex-1">
                            <div
                              className="text-[12.5px] font-bold"
                              style={{ color: colors.foreground }}
                            >
                              إخفاء الاستفسارات النصية القصيرة ({shortInquiryCountInGroup})
                            </div>
                            <div
                              className="text-[11.5px] leading-snug mt-0.5"
                              style={{ color: colors.mutedForeground }}
                            >
                              يُخفي الأسئلة القصيرة فقط ولا يؤثر على عروض المورّدين التي تحتوي على صور أو أسعار.
                            </div>
                          </div>
                          <AppSwitch
                            checked={hideShortInquiries}
                            onChange={setHideShortInquiries}
                            colors={colors}
                            theme={theme}
                            size="sm"
                            label="إخفاء الاستفسارات النصية القصيرة"
                          />
                        </div>
                        <div>
                          <div
                            className="text-[12.5px] font-bold mb-2"
                            style={{ color: colors.mutedForeground }}
                          >
                            الترتيب الزمني
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {(
                              [
                                { id: "desc", label: "الأحدث أولًا" },
                                { id: "asc", label: "الأقدم أولًا" },
                              ] as const
                            ).map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => setSortOrder(opt.id)}
                                className="h-10 px-3.5 rounded-xl text-[12.5px] font-bold cursor-pointer"
                                style={{
                                  backgroundColor:
                                    sortOrder === opt.id
                                      ? colors.primary
                                      : colors.secondary,
                                  color:
                                    sortOrder === opt.id
                                      ? colors.primaryForeground
                                      : colors.mutedForeground,
                                }}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setFilterSheetOpen(false)}
                          className="h-11 rounded-2xl text-[13.5px] font-extrabold flex items-center justify-center gap-1.5 cursor-pointer"
                          style={{
                            backgroundColor: colors.primary,
                            color: colors.primaryForeground,
                          }}
                        >
                          <Check size={16} />
                          <span>عرض النتائج ({visibleMessages.length})</span>
                        </button>
                      </div>
                    </BottomSheet>
                  )}

                  {/* Full-Screen Multi-Media Lightbox (Images + Videos! Touch Swipe + Keyboard Arrows + 44px Controls + a11y) */}
                  {lightbox && (() => {
                    const activeSlide = lightbox.images[lightbox.index];
                    const hasMixedMedia = lightbox.images.some(
                      (s) => s.mediaType === "video",
                    );
                    return (
                    <div
                      role="dialog"
                      aria-modal="true"
                      aria-label={`معاينة وسائط ${lightbox.senderName}`}
                      className="absolute inset-0 z-40 flex flex-col justify-between animate-in fade-in duration-150"
                      style={{ backgroundColor: "rgba(4, 10, 16, 0.96)" }}
                      onTouchStart={(e) => {
                        lightboxTouchStartXRef.current =
                          e.touches[0]?.clientX ?? null;
                      }}
                      onTouchEnd={(e) => {
                        if (
                          lightboxTouchStartXRef.current === null ||
                          lightbox.images.length <= 1
                        ) {
                          lightboxTouchStartXRef.current = null;
                          return;
                        }
                        const endX =
                          e.changedTouches[0]?.clientX ??
                          lightboxTouchStartXRef.current;
                        const deltaX = endX - lightboxTouchStartXRef.current;
                        lightboxTouchStartXRef.current = null;
                        if (Math.abs(deltaX) < 40) return;
                        // In RTL: swiping right advances to next, swiping left goes back to previous
                        setLightbox((cur) =>
                          cur
                            ? {
                                ...cur,
                                index:
                                  deltaX > 0
                                    ? (cur.index + 1) % cur.images.length
                                    : (cur.index - 1 + cur.images.length) %
                                      cur.images.length,
                              }
                            : null,
                        );
                      }}
                    >
                      <div className="px-4 py-3 flex items-center justify-between text-white">
                        <button
                          type="button"
                          onClick={() => setLightbox(null)}
                          className="w-11 h-11 rounded-full bg-white/15 flex items-center justify-center cursor-pointer active:scale-[0.95] transition"
                          aria-label="إغلاق المعاينة"
                        >
                          <X size={20} />
                        </button>
                        <div className="text-center">
                          <div className="text-[13.5px] font-extrabold">
                            {lightbox.senderName}
                          </div>
                          <div className="text-[11.5px] text-white/75">
                            {activeSlide?.mediaType === "video"
                              ? `فيديو${activeSlide.durationLabel ? ` (${activeSlide.durationLabel})` : ""}`
                              : hasMixedMedia
                                ? "وسيط"
                                : "صورة"}{" "}
                            {lightbox.index + 1} من {lightbox.images.length}
                          </div>
                        </div>
                        <div className="w-11" />
                      </div>

                      <div
                        className="flex-1 relative flex items-center justify-center px-3 cursor-pointer"
                        onClick={() => setLightboxCaptionVisible((v) => !v)}
                      >
                        <div className="relative max-h-full max-w-full flex items-center justify-center">
                          <img
                            src={activeSlide?.url}
                            alt=""
                            className="max-h-full max-w-full rounded-xl object-contain"
                          />
                          {activeSlide?.mediaType === "video" && (
                            <div className="absolute inset-0 rounded-xl bg-black/35 flex flex-col items-center justify-center gap-2 pointer-events-none">
                              <div className="w-14 h-14 rounded-full bg-black/75 border border-white/25 text-white flex items-center justify-center shadow-lg">
                                <Play size={24} fill="#FFFFFF" />
                              </div>
                              <span className="px-2.5 py-1 rounded-full bg-black/75 text-white text-[11.5px] font-extrabold">
                                مقطع فيديو{activeSlide.durationLabel ? ` · ${activeSlide.durationLabel}` : ""}
                              </span>
                            </div>
                          )}
                        </div>
                        {lightbox.images.length > 1 && (
                          <>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setLightbox((cur) =>
                                  cur
                                    ? {
                                        ...cur,
                                        index:
                                          (cur.index - 1 + cur.images.length) %
                                          cur.images.length,
                                      }
                                    : null,
                                );
                              }}
                              className="absolute right-3 w-11 h-11 rounded-full bg-black/60 text-white flex items-center justify-center cursor-pointer active:scale-[0.95] transition"
                              aria-label="الوسيط السابق"
                            >
                              <ChevronRight size={21} />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setLightbox((cur) =>
                                  cur
                                    ? {
                                        ...cur,
                                        index: (cur.index + 1) % cur.images.length,
                                      }
                                    : null,
                                );
                              }}
                              className="absolute left-3 w-11 h-11 rounded-full bg-black/60 text-white flex items-center justify-center cursor-pointer active:scale-[0.95] transition"
                              aria-label="الوسيط التالي"
                            >
                              <ChevronLeft size={21} />
                            </button>
                          </>
                        )}
                      </div>

                      <div className="p-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] bg-gradient-to-t from-black/90 to-transparent flex flex-col gap-2.5">
                        {lightbox.images.length > 1 && (
                          <div className="flex items-center justify-center gap-2">
                            {lightbox.images.map((img, i) => (
                              <button
                                key={img.id}
                                type="button"
                                onClick={() =>
                                  setLightbox((cur) =>
                                    cur ? { ...cur, index: i } : null,
                                  )
                                }
                                aria-label={`الانتقال إلى ${img.mediaType === "video" ? "فيديو" : "صورة"} ${i + 1}`}
                                className="relative w-12 h-12 rounded-lg overflow-hidden border-2 cursor-pointer"
                                style={{
                                  borderColor:
                                    i === lightbox.index
                                      ? colors.primary
                                      : "rgba(255,255,255,0.25)",
                                  opacity: i === lightbox.index ? 1 : 0.65,
                                }}
                              >
                                <img
                                  src={img.url}
                                  alt=""
                                  className="w-full h-full object-cover"
                                />
                                {img.mediaType === "video" && (
                                  <span className="absolute inset-0 bg-black/35 flex items-center justify-center text-white">
                                    <Play size={14} fill="#FFFFFF" />
                                  </span>
                                )}
                              </button>
                            ))}
                          </div>
                        )}
                        {lightboxCaptionVisible && lightbox.caption && (
                          <p className="text-[12px] text-white/90 leading-relaxed text-right line-clamp-3">
                            {lightbox.caption}
                          </p>
                        )}
                      </div>
                    </div>
                    );
                  })()}

                  {/* Context Detail Sheet (Linked Post / Product Review / Video & Document Preview) */}
                  {detailSheet && (
                    <BottomSheet
                      title={
                        detailSheet.kind === "review"
                          ? "معاينة الانتقال لمراجعة المنتجات"
                          : detailSheet.kind === "post"
                            ? "المنشور المرتبط بهذه الرسالة"
                            : detailSheet.media.mediaType === "video"
                              ? "مشغّل الفيديو"
                              : "معاينة المستند"
                      }
                      colors={colors}
                      onClose={() => setDetailSheet(null)}
                    >
                      {detailSheet.kind === "review" ? (
                        <div className="flex flex-col gap-3">
                          <div
                            className="p-3.5 rounded-2xl border flex items-center gap-3"
                            style={{
                              backgroundColor: colors.accent,
                              borderColor: colors.primary,
                            }}
                          >
                            <Package size={22} style={{ color: colors.accentForeground }} />
                            <div>
                              <div
                                className="text-[13.5px] font-extrabold"
                                style={{ color: colors.foreground }}
                              >
                                {detailSheet.title}
                              </div>
                              <div
                                className="text-[12px]"
                                style={{ color: colors.accentForeground }}
                              >
                                {detailSheet.subtitle}
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setDetailSheet(null)}
                            className="h-10 rounded-xl text-[13px] font-extrabold cursor-pointer"
                            style={{
                              backgroundColor: colors.primary,
                              color: colors.primaryForeground,
                            }}
                          >
                            متابعة تصفح رسائل المجموعة
                          </button>
                        </div>
                      ) : detailSheet.kind === "post" ? (
                        <div className="flex flex-col gap-3">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className="text-[14px] font-extrabold"
                              style={{ color: colors.foreground }}
                            >
                              {detailSheet.title}
                            </span>
                            <span
                              className="px-2.5 py-1 rounded-full text-[11px] font-bold shrink-0"
                              style={{
                                backgroundColor: colors.accent,
                                color: colors.accentForeground,
                              }}
                            >
                              {detailSheet.statusLabel}
                            </span>
                          </div>
                          {detailSheet.mediaUrl && (
                            <img
                              src={detailSheet.mediaUrl}
                              alt=""
                              className="w-full h-36 rounded-xl object-cover"
                            />
                          )}
                          <p
                            className="text-[12.5px] leading-relaxed"
                            style={{ color: colors.mutedForeground }}
                          >
                            {detailSheet.body}
                          </p>
                          <button
                            type="button"
                            onClick={() => setDetailSheet(null)}
                            className="h-10 rounded-xl text-[13px] font-extrabold cursor-pointer"
                            style={{
                              backgroundColor: colors.primary,
                              color: colors.primaryForeground,
                            }}
                          >
                            فتح في تبويب المنشورات
                          </button>
                        </div>
                      ) : (
                        <div className="flex flex-col gap-3">
                          {detailSheet.media.mediaType === "video" ? (
                            <div className="relative rounded-2xl overflow-hidden bg-black h-48 flex items-center justify-center">
                              <img
                                src={assetUrl(detailSheet.media.thumbnailUrl)}
                                alt=""
                                className="w-full h-full object-cover opacity-70"
                              />
                              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-white">
                                <div className="w-12 h-12 rounded-full bg-white/25 backdrop-blur flex items-center justify-center">
                                  <Play size={22} fill="#FFFFFF" />
                                </div>
                                <span className="text-[12px] font-bold bg-black/60 px-2.5 py-0.5 rounded-full">
                                  تشغيل الفيديو ({detailSheet.media.durationLabel ?? "0:24"}) عبر مشغّل النظام
                                </span>
                              </div>
                            </div>
                          ) : (
                            <div
                              className="p-4 rounded-2xl border flex items-center gap-3"
                              style={{
                                backgroundColor: colors.background,
                                borderColor: colors.border,
                              }}
                            >
                              <div
                                className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0"
                                style={{ backgroundColor: colors.blueSoft }}
                              >
                                <FileText size={20} style={{ color: colors.blue }} />
                              </div>
                              <div className="min-w-0 flex-1">
                                <div
                                  className="text-[13px] font-extrabold truncate"
                                  style={{ color: colors.foreground }}
                                >
                                  {detailSheet.media.fileName}
                                </div>
                                <div
                                  className="text-[11.5px]"
                                  style={{ color: colors.mutedForeground }}
                                >
                                  مستند PDF · {detailSheet.media.sizeLabel} · جاهز للفتح
                                </div>
                              </div>
                            </div>
                          )}
                          <button
                            type="button"
                            onClick={() => setDetailSheet(null)}
                            className="h-10 rounded-xl text-[13px] font-extrabold cursor-pointer"
                            style={{
                              backgroundColor: colors.primary,
                              color: colors.primaryForeground,
                            }}
                          >
                            إغلاق
                          </button>
                        </div>
                      )}
                    </BottomSheet>
                  )}
                </div>
              )}

              {/* Shared Non-blocking Bottom Toast — Dynamically lifted + dismiss button + smooth slide-in */}
              {toast && (
                <div
                  role="status"
                  aria-live="polite"
                  className={`absolute inset-x-3 rounded-2xl px-3.5 py-2.5 shadow-xl flex items-center justify-between gap-2 z-30 border transition-all animate-in fade-in slide-in-from-bottom-3 duration-200 ${
                    screen === "sync-hub"
                      ? "bottom-[66px]"
                      : screen === "manage-groups"
                        ? manageFooterMode === "expanded"
                          ? "bottom-[178px]"
                          : manageFooterMode === "footnote"
                            ? "bottom-[126px]"
                            : "bottom-[76px]"
                        : selectMode
                          ? "bottom-[126px]"
                          : "bottom-4"
                  }`}
                  style={{
                    backgroundColor: theme === "dark" ? "#1D3346" : "#152B3B",
                    borderColor: "rgba(255,255,255,0.16)",
                    color: "#FFFFFF",
                  }}
                >
                  <span className="text-[12.5px] font-bold leading-snug flex-1 min-w-0">
                    {toast.message}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {toast.actionLabel && toast.onAction && (
                      <button
                        type="button"
                        onClick={() => {
                          toast.onAction?.();
                          setToast(null);
                        }}
                        className="h-9 px-3 rounded-xl text-[12px] font-extrabold shrink-0 cursor-pointer"
                        style={{
                          backgroundColor: colors.primary,
                          color: colors.primaryForeground,
                        }}
                      >
                        {toast.actionLabel}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setToast(null)}
                      aria-label="إغلاق الإشعار"
                      className="w-9 h-9 rounded-lg flex items-center justify-center bg-white/10 text-white cursor-pointer active:scale-[0.95] transition"
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>
              )}

              {/* Context-Aware Card Secondary Actions Bottom Sheet */}
              {cardActionMsg && (
                <BottomSheet
                  title={`خيارات رسالة «${cardActionMsg.senderName}»`}
                  colors={colors}
                  onClose={() => setCardActionMsg(null)}
                >
                  <div className="flex flex-col gap-2">
                    {cardActionMsg.extractionCoverage === "current" ||
                    cardActionMsg.extractionCoverage === "changed" ? (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            const target = cardActionMsg;
                            setCardActionMsg(null);
                            setDetailSheet({
                              kind: "review",
                              title:
                                target.extractedProductName ?? "مراجعة المنتج",
                              subtitle:
                                "يفتح هذا الزر الاقتراح المستخرج مباشرة في تبويب المنتجات ← الاستخراج والمراجعة.",
                              queuedCount: 1,
                            });
                          }}
                          className="w-full min-h-[48px] p-3 rounded-2xl border text-right text-[13px] font-extrabold flex items-center gap-2.5 cursor-pointer"
                          style={{
                            backgroundColor: colors.background,
                            borderColor: colors.border,
                            color: colors.foreground,
                          }}
                        >
                          <Eye size={16} style={{ color: colors.primary }} />
                          <span>عرض المنتج في مراجعة المنتجات</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleQueueSingle(cardActionMsg, true)}
                          className="w-full min-h-[48px] p-3 rounded-2xl border text-right text-[13px] font-extrabold flex items-center gap-2.5 cursor-pointer"
                          style={{
                            backgroundColor: colors.background,
                            borderColor: colors.border,
                            color: colors.foreground,
                          }}
                        >
                          <RefreshCw
                            size={16}
                            style={{ color: colors.primary }}
                          />
                          <span>إعادة تحليل المجموعة بالذكاء الاصطناعي</span>
                        </button>
                      </>
                    ) : (
                      <>
                        {!cardActionMsg.extractionJobStatus && (
                          <button
                            type="button"
                            onClick={() =>
                              handleQueueSingle(cardActionMsg, false)
                            }
                            className="w-full min-h-[48px] p-3 rounded-2xl border text-right text-[13px] font-extrabold flex items-center gap-2.5 cursor-pointer"
                            style={{
                              backgroundColor: colors.background,
                              borderColor: colors.border,
                              color: colors.foreground,
                            }}
                          >
                            <FilePlus2
                              size={16}
                              style={{ color: colors.primary }}
                            />
                            <span>إضافة إلى مراجعة المنتجات</span>
                          </button>
                        )}
                        {isBatchEligible(cardActionMsg) && (
                          <button
                            type="button"
                            onClick={() => {
                              const id = cardActionMsg.id;
                              setCardActionMsg(null);
                              enterSelectWithMessage(id);
                            }}
                            className="w-full min-h-[48px] p-3 rounded-2xl border text-right text-[13px] font-extrabold flex items-center gap-2.5 cursor-pointer"
                            style={{
                              backgroundColor: colors.background,
                              borderColor: colors.border,
                              color: colors.foreground,
                            }}
                          >
                            <Layers
                              size={16}
                              style={{ color: colors.primary }}
                            />
                            <span>تحديد هذه الرسالة للإرسال ضمن دفعة</span>
                          </button>
                        )}
                      </>
                    )}

                    {cardActionMsg.postId && (
                      <button
                        type="button"
                        onClick={() => {
                          const target = cardActionMsg;
                          setCardActionMsg(null);
                          setDetailSheet({
                            kind: "post",
                            title:
                              target.postPreviewTitle ?? "منشور مرتبط بالرسالة",
                            statusLabel: target.postStatus
                              ? POST_STATUS_AR[target.postStatus]
                              : "قيد المراجعة",
                            body: target.text,
                            mediaUrl: assetUrl(target.media[0]?.url),
                          });
                        }}
                        className="w-full min-h-[48px] p-3 rounded-2xl border text-right text-[13px] font-extrabold flex items-center gap-2.5 cursor-pointer"
                        style={{
                          backgroundColor: colors.background,
                          borderColor: colors.border,
                          color: colors.foreground,
                        }}
                      >
                        <FileText size={16} style={{ color: colors.blue }} />
                        <span>عرض المنشور المرتبط</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleCopyMessageText(cardActionMsg)}
                      className="w-full min-h-[48px] p-3 rounded-2xl border text-right text-[13px] font-extrabold flex items-center gap-2.5 cursor-pointer"
                      style={{
                        backgroundColor: colors.background,
                        borderColor: colors.border,
                        color: colors.foreground,
                      }}
                    >
                      <Copy size={16} style={{ color: colors.blue }} />
                      <span>نسخ نص الرسالة</span>
                    </button>
                  </div>
                </BottomSheet>
              )}

              {/* WhatsApp Connection Management Bottom Sheet (replaces the empty 2nd tab cleanly!) */}
              {connectionSheetOpen && (
                <BottomSheet
                  title="إدارة اتصال واتساب"
                  colors={colors}
                  onClose={() => {
                    setConfirmDisconnect(false);
                    setConnectionSheetOpen(false);
                  }}
                >
                  <div className="flex flex-col gap-3">
                    <div
                      className="rounded-2xl border p-3.5 flex items-center justify-between gap-2.5"
                      style={{
                        backgroundColor: colors.background,
                        borderColor: colors.border,
                      }}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                          style={{
                            backgroundColor: colors.accent,
                            color: colors.accentForeground,
                          }}
                        >
                          <Phone size={18} />
                        </div>
                        <div className="min-w-0">
                          <div
                            className="text-[14px] font-extrabold"
                            style={{ color: colors.foreground }}
                          >
                            حساب واتساب للأعمال
                          </div>
                          <div
                            className="text-[12px] font-semibold"
                            dir="ltr"
                            style={{
                              color: colors.mutedForeground,
                              textAlign: "right",
                            }}
                          >
                            +967 771 234 567
                          </div>
                        </div>
                      </div>
                      <span
                        className="px-2.5 py-1 rounded-full text-[11.5px] font-extrabold inline-flex items-center gap-1.5 shrink-0"
                        style={{
                          backgroundColor: colors.accent,
                          color: colors.accentForeground,
                        }}
                      >
                        <span
                          className="w-1.5 h-1.5 rounded-full"
                          style={{ backgroundColor: colors.accentForeground }}
                        />
                        متصل
                      </span>
                    </div>

                    <div
                      className="text-[12px] leading-relaxed px-0.5"
                      style={{ color: colors.mutedForeground }}
                    >
                      الجلسة نشطة ومرتبطة حاليًا بـ{" "}
                      <strong style={{ color: colors.foreground }}>
                        {formatArabicGroupsGenitive(syncedGroups.length)}
                      </strong>
                      . يمكنك فحص الجلسة أو تغيير الرقم أو إلغاء الربط في أي وقت.
                    </div>

                    {confirmDisconnect ? (
                      <div
                        className="rounded-2xl border p-3.5 flex flex-col gap-3"
                        style={{
                          backgroundColor: colors.destructiveSoft,
                          borderColor:
                            theme === "dark" ? "#6E2E35" : "#F5C2C2",
                        }}
                      >
                        <div>
                          <div
                            className="text-[13.5px] font-extrabold"
                            style={{ color: colors.destructive }}
                          >
                            تأكيد إلغاء ربط واتساب؟
                          </div>
                          <div
                            className="text-[12px] leading-snug mt-0.5"
                            style={{ color: colors.foreground }}
                          >
                            سيتوقف استيراد الرسائل الجديدة فورًا، بينما تبقى
                            الرسائل والمنتجات المستخرجة سابقًا محفوظة في حسابك.
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setConfirmDisconnect(false)}
                            className="flex-1 h-11 rounded-xl border text-[13px] font-extrabold cursor-pointer active:scale-[0.98] transition"
                            style={{
                              backgroundColor: colors.card,
                              borderColor: colors.controlBorder,
                              color: colors.foreground,
                            }}
                          >
                            تراجع
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDisconnect(false);
                              setConnectionSheetOpen(false);
                              setWhatsappConnected(false);
                              showToast({
                                message:
                                  "تم إلغاء ربط واتساب — يمكنك إعادة الربط في أي وقت",
                                tone: "warning",
                              });
                            }}
                            className="flex-1 h-11 rounded-xl text-[13px] font-extrabold cursor-pointer active:scale-[0.98] transition"
                            style={{
                              backgroundColor: colors.destructive,
                              color: colors.destructiveForeground,
                            }}
                          >
                            إلغاء الربط الآن
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-2">
                        <button
                          type="button"
                          disabled={checkingConnection}
                          onClick={() => {
                            setCheckingConnection(true);
                            window.setTimeout(() => {
                              setCheckingConnection(false);
                              setConnectionSheetOpen(false);
                              showToast({
                                message: "حالة اتصال واتساب نشطة ومستقرة",
                                tone: "success",
                              });
                            }, 600);
                          }}
                          className="w-full min-h-[46px] px-3.5 rounded-2xl border text-right text-[13px] font-extrabold flex items-center justify-between gap-2 cursor-pointer active:scale-[0.99] transition disabled:opacity-60"
                          style={{
                            backgroundColor: colors.background,
                            borderColor: colors.controlBorder,
                            color: colors.foreground,
                          }}
                        >
                          <span className="flex items-center gap-2.5">
                            <RefreshCw
                              size={16}
                              className={checkingConnection ? "animate-spin" : ""}
                              style={{ color: colors.primary }}
                            />
                            <span>
                              {checkingConnection
                                ? "جارٍ فحص حالة الاتصال…"
                                : "فحص حالة الاتصال"}
                            </span>
                          </span>
                          <ChevronLeft
                            size={16}
                            style={{ color: colors.mutedForeground }}
                          />
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setConnectionSheetOpen(false);
                            showToast({
                              message:
                                "يفتح هذا الخيار نافذة رمز الربط لتغيير الرقم أو تجديد الجلسة",
                              tone: "info",
                            });
                          }}
                          className="w-full min-h-[46px] px-3.5 rounded-2xl border text-right text-[13px] font-extrabold flex items-center justify-between gap-2 cursor-pointer active:scale-[0.99] transition"
                          style={{
                            backgroundColor: colors.background,
                            borderColor: colors.controlBorder,
                            color: colors.foreground,
                          }}
                        >
                          <span className="flex items-center gap-2.5">
                            <Link2 size={16} style={{ color: colors.blue }} />
                            <span>إعادة الربط أو تغيير الرقم</span>
                          </span>
                          <ChevronLeft
                            size={16}
                            style={{ color: colors.mutedForeground }}
                          />
                        </button>

                        <button
                          type="button"
                          onClick={() => setConfirmDisconnect(true)}
                          className="w-full min-h-[46px] px-3.5 rounded-2xl border text-right text-[13px] font-extrabold flex items-center justify-between gap-2 cursor-pointer active:scale-[0.99] transition"
                          style={{
                            backgroundColor: colors.destructiveSoft,
                            borderColor:
                              theme === "dark" ? "#6E2E35" : "#F5C2C2",
                            color: colors.destructive,
                          }}
                        >
                          <span className="flex items-center gap-2.5">
                            <LogOut size={16} />
                            <span>إلغاء ربط واتساب</span>
                          </span>
                          <ChevronLeft size={16} />
                        </button>
                      </div>
                    )}
                  </div>
                </BottomSheet>
              )}

              {/* Mobile Walkthrough Guide Sheet */}
              {mobileGuideOpen && (
                <BottomSheet
                  title="النسخة v7 — جاهزة للإنتاج"
                  colors={colors}
                  onClose={() => setMobileGuideOpen(false)}
                >
                  <div className="flex flex-col gap-2.5">
                    <ChecklistItem
                      colors={colors}
                      number="1"
                      title="حذف تبويب «اتصال واتساب» + نافذة إدارة اتصال ذكية"
                      desc="اختفت المساحة الفارغة واسترجعنا 48px؛ اضغط على «واتساب متصل · +967…» في الشاشة 1 لفحص الاتصال أو إعادة الربط أو إلغاء الربط وتجربة حالة الانقطاع."
                    />
                    <ChecklistItem
                      colors={colors}
                      number="2"
                      title="تغطية حالات الحافة الأربع بالكامل"
                      desc="جرّب: (1) إلغاء ربط واتساب وإعادة ربطه، (2) مجموعة «مستوردون الساعات» بحالة فشل المزامنة وزر إعادة المحاولة، (3) ألبوم 4 وسائط (+1) في البطاقة 1، (4) نص طويل مع «عرض المزيد» في بطاقة المورّد."
                    />
                    <ChecklistItem
                      colors={colors}
                      number="3"
                      title="توحيد التصميم البصري + طيّ شريط المعاينة"
                      desc="زر الرجوع وحدود controlBorder موحّدة عبر الشاشات الثلاث مع توازن زر التنبيهات، وزر لطيّ شريط المعاينة على هاتفك للعرض الكامل."
                    />
                    <ChecklistItem
                      colors={colors}
                      number="4"
                      title="استجابة لمس حيّة + حركة ناعمة + هوامش أمان"
                      desc="تفاعل active:scale على الأزرار، وانزلاق سلس للنوافذ السفلية والـ Toast، وهواء أمان سفلي، وصياغة عربية طبيعية («قائمة مراجعة المنتجات»)."
                    />
                  </div>
                </BottomSheet>
              )}

              {/* Desktop-only Bottom Home Indicator */}
              <div
                className="hidden lg:flex py-2 justify-center shrink-0"
                style={{ backgroundColor: colors.background }}
              >
                <div
                  className="w-28 h-1 rounded-full opacity-30"
                  style={{ backgroundColor: colors.foreground }}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Interactive Walkthrough Sidebar (Desktop only — mobile uses ? sheet) */}
        <div className="hidden lg:flex flex-1 w-full max-w-xl flex-col gap-4">
          <div
            className="rounded-[20px] border p-5 flex flex-col gap-3.5"
            style={{ backgroundColor: colors.card, borderColor: colors.border }}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[16px] font-extrabold">
                الرحلة الكاملة — ماذا تجرّب الآن؟
              </h2>
              <span
                className="px-2.5 py-1 rounded-full text-[11px] font-extrabold"
                style={{
                  backgroundColor: colors.accent,
                  color: colors.accentForeground,
                }}
              >
                3 شاشات متصلة
              </span>
            </div>

            <div className="flex flex-col gap-2.5 text-[13px] leading-relaxed">
              <ChecklistItem
                colors={colors}
                number="1"
                title="حذف تبويب «اتصال واتساب» + نافذة إدارة اتصال من البطاقة العلوية"
                desc="أُلغيت المساحة الفارغة واستُعيد 48px فوق الطية؛ اضغط على «واتساب متصل · +967…» لإدارة الاتصال (فحص، إعادة ربط، أو إلغاء ربط مع معاينة حالة الانقطاع)."
              />
              <ChecklistItem
                colors={colors}
                number="2"
                title="حالات الحافة الأربع جاهزة للتجربة"
                desc="مجموعة «مستوردون الساعات» بحالة فشل المزامنة (إعادة المحاولة)، ألبوم 4 وسائط (+1) في البطاقة 1، نص طويل مع «عرض المزيد / أقل» في بطاقة المورّد، وإلغاء ربط واتساب."
              />
              <ChecklistItem
                colors={colors}
                number="3"
                title="اتساق التصميم البصري + WCAG 2.1 AA/AAA"
                desc="توحيد نمط زر الرجوع وحدود controlBorder عبر الشاشات الثلاث، مع تباين 7.28:1 و10.06:1 لأزرار التحذير والحذف و6.13:1 للشارات النهارية."
              />
              <ChecklistItem
                colors={colors}
                number="4"
                title="حركة واستجابة لمس طبيعية + إمكانية الوصول (a11y)"
                desc="استجابة active:scale، وحركة انزلاق للنوافذ والـ Toast، وfocus-visible وaria-pressed/expanded، وسحب باللمس للصور، وزر لطيّ شريط المعاينة على الجوال."
              />
            </div>
          </div>

          <div
            className="rounded-[20px] border p-4 flex items-center justify-between gap-3 flex-wrap"
            style={{ backgroundColor: colors.card, borderColor: colors.border }}
          >
            <div>
              <div className="text-[13.5px] font-extrabold">
                مطابق تمامًا لنظام تصميم MenaFlow
              </div>
              <div
                className="text-[12px]"
                style={{ color: colors.mutedForeground }}
              >
                نفس ألوان <code className="font-mono">colors.ts</code> (النهاري والليلي) + خط Cairo + أنماط <code className="font-mono">FilterBar</code> و<code className="font-mono">Ui.tsx</code>.
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              {[colors.primary, colors.accent, colors.blue, colors.warning, colors.destructive].map(
                (swatch, idx) => (
                  <span
                    key={idx}
                    className="w-5 h-5 rounded-full border"
                    style={{ backgroundColor: swatch, borderColor: colors.border }}
                  />
                ),
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Sub-Components ──────────────────────────────────────────────────────────

function ChecklistItem({
  colors,
  number,
  title,
  desc,
}: {
  colors: MenaColors;
  number: string;
  title: string;
  desc: string;
}) {
  return (
    <div
      className="rounded-2xl p-3 border flex items-start gap-2.5"
      style={{
        backgroundColor: colors.background,
        borderColor: colors.border,
      }}
    >
      <span
        className="w-6 h-6 rounded-lg text-[12px] font-extrabold flex items-center justify-center shrink-0 mt-0.5"
        style={{ backgroundColor: colors.accent, color: colors.accentForeground }}
      >
        {number}
      </span>
      <div className="min-w-0">
        <div
          className="text-[13px] font-extrabold"
          style={{ color: colors.foreground }}
        >
          {title}
        </div>
        <div
          className="text-[12px] mt-0.5 leading-relaxed"
          style={{ color: colors.mutedForeground }}
        >
          {desc}
        </div>
      </div>
    </div>
  );
}

function SyncBadge({
  status,
  colors,
}: {
  status: DemoSyncGroup["status"];
  colors: MenaColors;
}) {
  const map: Record<
    DemoSyncGroup["status"],
    { label: string; bg: string; fg: string }
  > = {
    complete: {
      label: "اكتملت",
      bg: colors.accent,
      fg: colors.accentForeground,
    },
    running: {
      label: "جارٍ الاستيراد",
      bg: colors.blueSoft,
      fg: colors.blue,
    },
    partial: {
      label: "جزئية",
      bg: colors.warningSoft,
      fg: colors.warning,
    },
    failed: {
      label: "فشلت",
      bg: colors.destructiveSoft,
      fg: colors.destructive,
    },
    idle: {
      label: "لم تُزامن",
      bg: colors.secondary,
      fg: colors.mutedForeground,
    },
  };
  const cfg = map[status];
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-extrabold shrink-0"
      style={{ backgroundColor: cfg.bg, color: cfg.fg }}
    >
      <span
        className="w-1.5 h-1.5 rounded-full"
        style={{ backgroundColor: cfg.fg }}
      />
      <span>{cfg.label}</span>
    </span>
  );
}

function SyncHubScreen({
  colors,
  theme,
  whatsappConnected,
  groups,
  messages,
  totalSaved,
  liveSyncProgress,
  settingsExpanded,
  onToggleSettingsExpanded,
  syncSettings,
  onUpdateSyncSetting,
  onOpenGroup,
  onRunSync,
  onSyncAll,
  onManageGroups,
  onOpenConnectionSheet,
  onReconnectWhatsApp,
  onShowToast,
}: {
  colors: MenaColors;
  theme: ThemeMode;
  whatsappConnected: boolean;
  groups: DemoSyncGroup[];
  messages: DemoMessageGroup[];
  totalSaved: number;
  liveSyncProgress: {
    groupJid: string;
    groupName?: string;
    imported: number;
    skipped: number;
    stepIndex?: number;
    stepTotal?: number;
  } | null;
  settingsExpanded: boolean;
  onToggleSettingsExpanded: () => void;
  syncSettings: {
    autoSyncEnabled: boolean;
    syncMessagesEnabled: boolean;
    syncImagesEnabled: boolean;
    syncVideosEnabled: boolean;
    syncHistory: boolean;
    historyLimit: string;
  };
  onUpdateSyncSetting: (key: string, value: boolean | string) => void;
  onOpenGroup: (jid: string) => void;
  onRunSync: (jid?: string) => void;
  onSyncAll: () => void;
  onManageGroups: () => void;
  onOpenConnectionSheet: () => void;
  onReconnectWhatsApp: () => void;
  onShowToast: (next: Omit<ToastState, "id">) => void;
}) {
  const autoExtractEnabledCount = groups.filter(
    (g) => g.productAutoExtract,
  ).length;
  const latestSyncLabel =
    groups.find((g) => g.lastSyncedLabel !== "لم تُزامن بعد")
      ?.lastSyncedLabel ?? "لم تبدأ بعد";

  const settingsSummary = useMemo(() => {
    const parts: string[] = [];
    parts.push(syncSettings.autoSyncEnabled ? "تلقائية" : "يدوية");
    const mediaTypes: string[] = [];
    if (syncSettings.syncMessagesEnabled) mediaTypes.push("رسائل");
    if (syncSettings.syncImagesEnabled) mediaTypes.push("صور");
    if (syncSettings.syncVideosEnabled) mediaTypes.push("فيديو");
    if (mediaTypes.length > 0) parts.push(mediaTypes.join(" و"));
    parts.push(
      syncSettings.syncHistory
        ? `سجل سابق (${syncSettings.historyLimit || "500"})`
        : "الرسائل الجديدة فقط",
    );
    return parts.join(" · ");
  }, [syncSettings]);

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      {/* Clean Single-Row Sticky Header — No redundant 2nd tab bar! Reclaims ~48px above the fold! */}
      <div
        className="px-3.5 py-2.5 border-b shrink-0 flex items-center justify-between gap-2"
        style={{ backgroundColor: colors.card, borderColor: colors.border }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() =>
              onShowToast({
                message: "في التطبيق الفعلي يعود هذا الزر إلى تبويب «المزيد»",
                tone: "info",
              })
            }
            aria-label="العودة إلى المزيد"
            className="w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 cursor-pointer active:scale-[0.96] active:opacity-85 transition"
            style={{
              backgroundColor: colors.background,
              borderColor: colors.controlBorder,
              color: colors.foreground,
            }}
          >
            <ArrowRight size={18} />
          </button>
          <div className="min-w-0">
            <div
              className="text-[16.5px] font-extrabold leading-tight truncate"
              style={{ color: colors.foreground }}
            >
              مصادر البيانات
            </div>
            <div
              className="text-[12px] truncate mt-0.5"
              style={{ color: colors.mutedForeground }}
            >
              مزامنة مجموعات واتساب واستيراد المحتوى
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() =>
            onShowToast({
              message: "لا توجد تنبيهات جديدة لمصادر البيانات",
              tone: "info",
            })
          }
          className="w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 cursor-pointer active:scale-[0.96] transition"
          style={{
            backgroundColor: colors.background,
            borderColor: colors.controlBorder,
            color: colors.foreground,
          }}
          aria-label="التنبيهات"
        >
          <Bell size={18} />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto px-3 py-2.5 flex flex-col gap-3">
        {!whatsappConnected ? (
          /* Real Disconnected State — Shown inline directly when WhatsApp is not connected! */
          <div
            className="rounded-[18px] border p-5 flex flex-col items-center text-center gap-3 my-2"
            style={{
              backgroundColor: colors.card,
              borderColor: theme === "dark" ? "#6E2E35" : "#F5C2C2",
            }}
          >
            <div
              className="w-14 h-14 rounded-2xl flex items-center justify-center"
              style={{
                backgroundColor: colors.destructiveSoft,
                color: colors.destructive,
              }}
            >
              <WifiOff size={26} />
            </div>
            <div className="flex flex-col gap-1">
              <div
                className="text-[15.5px] font-extrabold"
                style={{ color: colors.foreground }}
              >
                واتساب غير متصل
              </div>
              <div
                className="text-[12.5px] leading-relaxed max-w-[290px]"
                style={{ color: colors.mutedForeground }}
              >
                تم فصل حساب واتساب — أعد ربط حسابك لاستئناف مزامنة المجموعات.
                تبقى جميع رسائلك المحفوظة ({formatArabicMessagesCount(totalSaved)})
                آمنة دون تغيير.
              </div>
            </div>
            <button
              type="button"
              onClick={onReconnectWhatsApp}
              className="w-full h-11 rounded-xl text-[13.5px] font-extrabold flex items-center justify-center gap-2 cursor-pointer active:scale-[0.98] transition mt-1"
              style={{
                backgroundColor: colors.primary,
                color: colors.primaryForeground,
              }}
            >
              <Link2 size={16} />
              <span>إعادة ربط واتساب الآن</span>
            </button>
          </div>
        ) : (
          <>
            {/* Single Unified Status & Metrics Card — Tappable connection trigger opens Connection Sheet! */}
            <div
              className="rounded-[18px] border p-3.5 flex flex-col gap-2.5"
              style={{
                backgroundColor: colors.card,
                borderColor: colors.border,
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={onOpenConnectionSheet}
                  aria-label="إدارة اتصال واتساب"
                  className="min-w-0 flex-1 text-right rounded-xl p-1 -m-1 cursor-pointer active:opacity-80 transition"
                >
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: colors.primary }}
                    />
                    <span
                      className="text-[13.5px] font-extrabold"
                      style={{ color: colors.foreground }}
                    >
                      واتساب متصل
                    </span>
                    <ChevronDown
                      size={14}
                      className="shrink-0"
                      style={{ color: colors.primary }}
                    />
                  </div>
                  <div
                    className="text-[11.5px] font-semibold mt-0.5 flex items-center gap-1.5 flex-wrap"
                    style={{ color: colors.mutedForeground }}
                  >
                    <span dir="ltr">+967 771 234 567</span>
                    <span>·</span>
                    <span>آخر مزامنة: {latestSyncLabel}</span>
                  </div>
                </button>
                <button
                  type="button"
                  disabled={Boolean(liveSyncProgress) || groups.length === 0}
                  onClick={onSyncAll}
                  className="h-10 px-3.5 rounded-xl text-[12.5px] font-extrabold flex items-center gap-1.5 shrink-0 cursor-pointer active:scale-[0.97] transition disabled:opacity-45"
                  style={{
                    backgroundColor: colors.primary,
                    color: colors.primaryForeground,
                  }}
                >
                  <RefreshCw
                    size={13.5}
                    className={liveSyncProgress ? "animate-spin" : ""}
                  />
                  <span>
                    {liveSyncProgress?.stepTotal
                      ? `${liveSyncProgress.stepIndex}/${liveSyncProgress.stepTotal}`
                      : liveSyncProgress
                        ? "جارٍ…"
                        : "مزامنة الكل"}
                  </span>
                </button>
              </div>

              {/* Live sequential Sync-All progress indicator */}
              {liveSyncProgress?.stepTotal && (
                <div
                  className="rounded-xl px-3 py-2 flex items-center gap-2 text-[12px] font-bold"
                  style={{
                    backgroundColor: colors.accent,
                    color: colors.accentForeground,
                  }}
                >
                  <Loader2 size={14} className="animate-spin shrink-0" />
                  <span className="truncate">
                    جارٍ مزامنة {liveSyncProgress.stepIndex} من{" "}
                    {liveSyncProgress.stepTotal}: {liveSyncProgress.groupName}
                  </span>
                </div>
              )}

              {/* Compact 3-column inline metrics (legible 11.5px Arabic labels) */}
              <div
                className="grid grid-cols-3 gap-1.5 pt-2.5 border-t"
                style={{ borderColor: colors.border }}
              >
                {[
                  {
                    icon: Users,
                    value: String(groups.length),
                    label: "مجموعات",
                  },
                  {
                    icon: MessageCircle,
                    value: String(totalSaved),
                    label: "رسالة",
                  },
                  {
                    icon: Sparkles,
                    value: String(autoExtractEnabledCount),
                    label: "تلقائي",
                  },
                ].map((stat) => (
                  <div
                    key={stat.label}
                    className="rounded-xl px-2.5 py-2 flex items-center gap-2"
                    style={{ backgroundColor: colors.background }}
                  >
                    <stat.icon
                      size={15}
                      className="shrink-0"
                      style={{ color: colors.primary }}
                    />
                    <div className="min-w-0">
                      <div
                        className="text-[14px] font-extrabold leading-tight"
                        style={{ color: colors.foreground }}
                      >
                        {stat.value}
                      </div>
                      <div
                        className="text-[11.5px] font-semibold truncate"
                        style={{ color: colors.mutedForeground }}
                      >
                        {stat.label}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* GROUPS FIRST — Immediately visible above the fold! */}
            <div
              className="rounded-[18px] border p-3.5 flex flex-col gap-2.5"
              style={{
                backgroundColor: colors.card,
                borderColor: colors.border,
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className="text-[14.5px] font-extrabold"
                  style={{ color: colors.foreground }}
                >
                  المجموعات المتزامنة ({groups.length})
                </span>
                <button
                  type="button"
                  onClick={onManageGroups}
                  className="h-9 px-3 rounded-xl border flex items-center gap-1.5 text-[12px] font-extrabold cursor-pointer active:scale-[0.97] transition shrink-0"
                  style={{
                    backgroundColor: colors.background,
                    borderColor: colors.controlBorder,
                    color: colors.primary,
                  }}
                >
                  <Settings size={13.5} />
                  <span>إدارة المجموعات</span>
                </button>
              </div>

              {groups.length === 0 ? (
                <div
                  className="rounded-2xl border border-dashed p-5 text-center flex flex-col items-center gap-2"
                  style={{
                    backgroundColor: colors.background,
                    borderColor: colors.border,
                  }}
                >
                  <Users size={22} style={{ color: colors.mutedForeground }} />
                  <div
                    className="text-[13px] font-extrabold"
                    style={{ color: colors.foreground }}
                  >
                    لم يتم اختيار مجموعات بعد
                  </div>
                  <div
                    className="text-[11.5px]"
                    style={{ color: colors.mutedForeground }}
                  >
                    اختر مجموعات واتساب التي تريد استيراد رسائلها ومنتجاتها.
                  </div>
                  <button
                    type="button"
                    onClick={onManageGroups}
                    className="h-9 px-3.5 rounded-xl text-[12px] font-extrabold flex items-center gap-1.5 cursor-pointer mt-1"
                    style={{
                      backgroundColor: colors.primary,
                      color: colors.primaryForeground,
                    }}
                  >
                    <Plus size={14} />
                    <span>اختيار المجموعات</span>
                  </button>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {groups.map((group) => {
                    const isRunning =
                      liveSyncProgress?.groupJid === group.groupJid;
                    const pendingSuggestions = messages.filter(
                      (m) =>
                        m.groupJid === group.groupJid &&
                        Boolean(m.associationSuggestion),
                    ).length;
                    return (
                      <div
                        key={group.groupJid}
                        className="rounded-2xl border p-2.5 flex flex-col gap-2 transition-colors"
                        style={{
                          backgroundColor: colors.background,
                          borderColor: isRunning
                            ? colors.primary
                            : colors.border,
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => onOpenGroup(group.groupJid)}
                          className="w-full text-right flex items-center gap-2.5 cursor-pointer"
                        >
                          <div
                            className="w-9 h-9 rounded-full flex items-center justify-center shrink-0"
                            style={{
                              backgroundColor: colors.accent,
                              color: colors.accentForeground,
                            }}
                          >
                            <Users size={15} />
                          </div>
                          <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                            <div className="flex items-center justify-between gap-2">
                              <span
                                className="text-[13px] font-extrabold truncate"
                                style={{ color: colors.foreground }}
                              >
                                {group.groupName}
                              </span>
                              <SyncBadge
                                status={isRunning ? "running" : group.status}
                                colors={colors}
                              />
                            </div>
                            <div
                              className="text-[11.5px] flex items-center gap-1.5 flex-wrap"
                              style={{ color: colors.mutedForeground }}
                            >
                              <span>
                                {formatArabicMessagesCount(
                                  group.savedMessageCount,
                                )}
                              </span>
                              <span>·</span>
                              <span>{group.lastSyncedLabel}</span>
                              <span>·</span>
                              <span
                                className="font-bold"
                                style={{
                                  color: group.productAutoExtract
                                    ? colors.primary
                                    : colors.mutedForeground,
                                }}
                              >
                                {group.productAutoExtract
                                  ? "تحليل تلقائي"
                                  : "يدوي"}
                              </span>
                            </div>
                            {pendingSuggestions > 0 && (
                              <div
                                className="text-[11.5px] font-bold flex items-center gap-1 mt-0.5"
                                style={{ color: colors.warning }}
                              >
                                <Link2 size={12} />
                                <span>
                                  {pendingSuggestions === 1
                                    ? "اقتراح ربط واحد للمراجعة"
                                    : `${pendingSuggestions} اقتراحات ربط للمراجعة`}
                                </span>
                              </div>
                            )}
                          </div>
                          <ChevronLeft
                            size={16}
                            className="shrink-0"
                            style={{ color: colors.primary }}
                          />
                        </button>

                        {isRunning && liveSyncProgress && (
                          <div
                            className="rounded-xl px-2.5 py-2 text-[11.5px] font-bold flex items-center gap-2"
                            style={{
                              backgroundColor: colors.accent,
                              color: colors.accentForeground,
                            }}
                          >
                            <Loader2 size={13} className="animate-spin" />
                            <span>
                              استُورد {liveSyncProgress.imported} · تخطّى{" "}
                              {liveSyncProgress.skipped}
                            </span>
                          </div>
                        )}

                        {!isRunning && group.status === "partial" && (
                          <div
                            className="flex items-center justify-between gap-2 pt-2 border-t"
                            style={{ borderColor: colors.border }}
                          >
                            <span
                              className="text-[11.5px] leading-snug"
                              style={{ color: colors.warning }}
                            >
                              بلغت حد المدة — استُورد{" "}
                              {formatArabicMessagesCount(group.importedCount)}
                            </span>
                            <button
                              type="button"
                              disabled={Boolean(liveSyncProgress)}
                              onClick={() => onRunSync(group.groupJid)}
                              className="h-9 px-3 rounded-xl text-[12px] font-extrabold shrink-0 cursor-pointer disabled:opacity-55"
                              style={{
                                backgroundColor: colors.accent,
                                color: colors.accentForeground,
                              }}
                            >
                              متابعة المزامنة
                            </button>
                          </div>
                        )}

                        {!isRunning && group.status === "failed" && (
                          <div
                            className="flex items-center justify-between gap-2 pt-2 border-t"
                            style={{ borderColor: colors.border }}
                          >
                            <span
                              className="text-[11.5px] font-bold leading-snug"
                              style={{ color: colors.destructive }}
                            >
                              {group.lastError ?? "تعذّرت المزامنة — أعد المحاولة الآن."}
                            </span>
                            <button
                              type="button"
                              disabled={Boolean(liveSyncProgress)}
                              onClick={() => onRunSync(group.groupJid)}
                              className="h-9 px-3 rounded-xl text-[12px] font-extrabold shrink-0 cursor-pointer active:scale-[0.97] transition disabled:opacity-55"
                              style={{
                                backgroundColor: colors.destructive,
                                color: colors.destructiveForeground,
                              }}
                            >
                              إعادة المحاولة
                            </button>
                          </div>
                        )}

                        {!isRunning && group.status === "idle" && (
                          <div
                            className="flex items-center justify-between gap-2 pt-2 border-t"
                            style={{ borderColor: colors.border }}
                          >
                            <span
                              className="text-[11.5px]"
                              style={{ color: colors.mutedForeground }}
                            >
                              مجموعة جديدة جاهزة لأول استيراد
                            </span>
                            <button
                              type="button"
                              disabled={Boolean(liveSyncProgress)}
                              onClick={() => onRunSync(group.groupJid)}
                              className="h-9 px-3 rounded-xl text-[12px] font-extrabold shrink-0 cursor-pointer disabled:opacity-55"
                              style={{
                                backgroundColor: colors.primary,
                                color: colors.primaryForeground,
                              }}
                            >
                              بدء المزامنة
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Collapsible Import Settings tucked neatly BELOW groups with RTL-safe AppSwitch! */}
            <div
              className="rounded-[18px] border p-3 flex flex-col"
              style={{
                backgroundColor: colors.card,
                borderColor: colors.border,
              }}
            >
              <button
                type="button"
                aria-expanded={settingsExpanded}
                onClick={onToggleSettingsExpanded}
                className="w-full flex items-center justify-between gap-2 cursor-pointer text-right active:opacity-80 transition-opacity"
              >
                <div className="min-w-0">
                  <div
                    className="text-[13px] font-extrabold"
                    style={{ color: colors.foreground }}
                  >
                    إعدادات المزامنة والاستيراد
                  </div>
                  <div
                    className="text-[11px] truncate mt-0.5"
                    style={{ color: colors.mutedForeground }}
                  >
                    {settingsSummary}
                  </div>
                </div>
                <div
                  className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
                  style={{
                    backgroundColor: colors.background,
                    color: colors.mutedForeground,
                  }}
                >
                  {settingsExpanded ? (
                    <ChevronUp size={15} />
                  ) : (
                    <ChevronDown size={15} />
                  )}
                </div>
              </button>

              {settingsExpanded && (
                <div
                  className="mt-2.5 pt-2 border-t flex flex-col divide-y"
                  style={{ borderColor: colors.border }}
                >
                  {(
                    [
                      ["autoSyncEnabled", "المزامنة التلقائية"],
                      ["syncMessagesEnabled", "مزامنة الرسائل النصية"],
                      ["syncImagesEnabled", "مزامنة الصور"],
                      ["syncVideosEnabled", "مزامنة الفيديوهات"],
                    ] as const
                  ).map(([key, label], idx) => {
                    const checked = Boolean(syncSettings[key]);
                    return (
                      <div
                        key={key}
                        className="flex items-center justify-between py-2.5 gap-2"
                        style={{
                          borderTopWidth: idx === 0 ? 0 : 1,
                          borderTopColor: colors.border,
                        }}
                      >
                        <span
                          className="text-[12.5px] font-bold"
                          style={{ color: colors.foreground }}
                        >
                          {label}
                        </span>
                        <AppSwitch
                          checked={checked}
                          onChange={(next) => onUpdateSyncSetting(key, next)}
                          colors={colors}
                          theme={theme}
                          label={label}
                        />
                      </div>
                    );
                  })}

                  {/* History Import sub-section */}
                  <div
                    className="pt-2.5 pb-1 flex flex-col gap-2"
                    style={{ borderTopColor: colors.border }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div
                          className="text-[12.5px] font-bold"
                          style={{ color: colors.foreground }}
                        >
                          استيراد السجل السابق
                        </div>
                        <div
                          className="text-[11.5px] mt-0.5"
                          style={{ color: colors.mutedForeground }}
                        >
                          {syncSettings.syncHistory
                            ? "يستورد رسائل أقدم حتى الحد المحدد."
                            : "متوقف — تُزامَن الرسائل الجديدة فقط."}
                        </div>
                      </div>
                      <AppSwitch
                        checked={syncSettings.syncHistory}
                        onChange={(next) =>
                          onUpdateSyncSetting("syncHistory", next)
                        }
                        colors={colors}
                        theme={theme}
                        label="استيراد السجل السابق"
                      />
                    </div>

                    {syncSettings.syncHistory && (
                      <div
                        className="rounded-xl p-2.5 flex items-center justify-between gap-2"
                        style={{ backgroundColor: colors.background }}
                      >
                        <span
                          className="text-[11.5px] font-bold"
                          style={{ color: colors.mutedForeground }}
                        >
                          الحد الأقصى لكل مجموعة
                        </span>
                        <input
                          type="number"
                          min={1}
                          max={10000}
                          value={syncSettings.historyLimit}
                          onChange={(e) =>
                            onUpdateSyncSetting(
                              "historyLimit",
                              e.target.value.replace(/\D/g, "").slice(0, 5),
                            )
                          }
                          onBlur={() => {
                            const num = Number.parseInt(
                              syncSettings.historyLimit,
                              10,
                            );
                            const clamped = Number.isFinite(num)
                              ? Math.min(10000, Math.max(1, num))
                              : 500;
                            onUpdateSyncSetting("historyLimit", String(clamped));
                            onShowToast({
                              message: `تم حفظ الحد الأقصى (${clamped} رسالة لكل مجموعة)`,
                              tone: "info",
                            });
                          }}
                          dir="ltr"
                          className="w-24 h-10 rounded-xl border px-2 text-center text-[13px] font-bold outline-none"
                          style={{
                            backgroundColor: colors.card,
                            borderColor: colors.controlBorder,
                            color: colors.foreground,
                          }}
                        />
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Realistic Interactive MenaFlow Bottom Tab Bar (with mobile safe-area inset!) */}
      <div
        className="px-2 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] border-t shrink-0 grid grid-cols-5"
        style={{ backgroundColor: colors.card, borderColor: colors.border }}
      >
        {[
          { label: "الرئيسية", icon: Home, active: false },
          { label: "المنتجات", icon: Package, active: false },
          { label: "المنشورات", icon: FileText, active: false },
          { label: "المحادثات", icon: MessageCircle, active: false },
          { label: "المزيد", icon: MoreHorizontal, active: true },
        ].map((tab) => (
          <button
            key={tab.label}
            type="button"
            onClick={() => {
              if (!tab.active) {
                onShowToast({
                  message: `معاينة مركّزة على مصادر البيانات — «${tab.label}» متاح في التطبيق الفعلي`,
                  tone: "info",
                });
              }
            }}
            className="min-h-[42px] flex flex-col items-center justify-center gap-0.5 py-0.5 cursor-pointer"
            style={{
              color: tab.active ? colors.primary : colors.mutedForeground,
            }}
          >
            <tab.icon size={17} />
            <span className="text-[11px] font-bold">{tab.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function ProposedMessageCard({
  msg,
  colors,
  theme,
  selectMode,
  selected,
  expanded,
  customerExpanded,
  retryingMediaIds,
  playingAudioId,
  onToggleSelect,
  onIneligibleSelectTap,
  onLongPressSelect,
  onToggleExpand,
  onToggleCustomerExpand,
  onOpenMenu,
  onQueue,
  onAssociationDecision,
  onRetryMedia,
  onPreviewImage,
  onOpenMedia,
  onOpenReview,
  onOpenPost,
}: {
  msg: DemoMessageGroup;
  colors: MenaColors;
  theme: ThemeMode;
  selectMode: boolean;
  selected: boolean;
  expanded: boolean;
  customerExpanded: boolean;
  retryingMediaIds: Set<string>;
  playingAudioId: string | null;
  onToggleSelect: () => void;
  onIneligibleSelectTap: (reason: string) => void;
  onLongPressSelect: () => void;
  onToggleExpand: () => void;
  onToggleCustomerExpand: () => void;
  onOpenMenu: () => void;
  onQueue: (reanalyze: boolean) => void;
  onAssociationDecision: (decision: "accepted" | "rejected") => void;
  onRetryMedia: (mediaId: string) => void;
  onPreviewImage: (mediaId: string, extra?: MediaItem[]) => void;
  onOpenMedia: (media: MediaItem) => void;
  onOpenReview: () => void;
  onOpenPost: () => void;
}) {
  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);
  const pointerStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    return () => {
      if (longPressTimerRef.current) {
        window.clearTimeout(longPressTimerRef.current);
      }
    };
  }, []);

  const isFromMyPhone = msg.senderRole === "merchant";
  const isQuietInquiry = isShortTextInquiry(msg);
  const expiredMedia = msg.media.filter(mediaHasExpired);
  const failedMedia = msg.media.filter(mediaHasRetryableFailure);
  const visualMedia = msg.media.filter(
    (m) => m.mediaType === "image" || m.mediaType === "video",
  );
  const fileMedia = msg.media.filter(
    (m) => m.mediaType === "document" || m.mediaType === "audio",
  );
  const storedCount = msg.media.filter((m) => m.downloadStatus === "stored").length;

  // Compact quiet row ONLY for short text-only inquiries (NEVER collapses supplier product offers!)
  if (isQuietInquiry) {
    return (
      <div
        className="rounded-2xl border px-3 py-2.5 transition-all"
        style={{
          backgroundColor: theme === "dark" ? "#101B26" : "#F8FAFA",
          borderColor: colors.border,
          opacity: selectMode ? 0.55 : 1,
        }}
      >
        <button
          type="button"
          aria-expanded={customerExpanded}
          onClick={() => {
            if (selectMode) {
              onIneligibleSelectTap(
                "الاستفسار النصي القصير مستبعد من الدفعة — أوقف التحديد لفتحه وتحليله يدويًا.",
              );
              return;
            }
            onToggleCustomerExpand();
          }}
          className="w-full text-right flex items-center justify-between gap-2 cursor-pointer"
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <div
              className="w-7 h-7 rounded-full flex items-center justify-center shrink-0"
              style={{
                backgroundColor: colors.secondary,
                color: colors.mutedForeground,
              }}
            >
              <UserRound size={13} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[12px]">
                <span
                  className="font-bold truncate"
                  style={{ color: colors.foreground }}
                >
                  {msg.senderName}
                </span>
                <span
                  className="text-[11px] px-1.5 py-0.5 rounded-md font-bold shrink-0"
                  style={{
                    backgroundColor: colors.secondary,
                    color: colors.mutedForeground,
                  }}
                >
                  استفسار نصي
                </span>
                <span
                  className="text-[11.5px] shrink-0"
                  style={{ color: colors.mutedForeground }}
                >
                  · {msg.timeLabel}
                </span>
              </div>
              {!customerExpanded && (
                <p
                  className="text-[12.5px] truncate mt-0.5"
                  style={{ color: colors.mutedForeground }}
                >
                  {msg.text}
                </p>
              )}
            </div>
          </div>
          {customerExpanded ? (
            <ChevronUp
              size={16}
              className="shrink-0"
              style={{ color: colors.mutedForeground }}
            />
          ) : (
            <ChevronDown
              size={16}
              className="shrink-0"
              style={{ color: colors.mutedForeground }}
            />
          )}
        </button>

        {customerExpanded && (
          <div
            className="mt-2 pt-2.5 border-t flex flex-col gap-2.5"
            style={{ borderColor: colors.border }}
          >
            <p
              className="text-[13px] leading-relaxed"
              style={{ color: colors.foreground }}
            >
              {msg.text}
            </p>
            <div className="flex items-center justify-between gap-2">
              <span
                className="text-[11.5px]"
                style={{ color: colors.mutedForeground }}
              >
                رسالة نصية قصيرة بلا صور أو أسعار
              </span>
              <button
                type="button"
                disabled={selectMode}
                onClick={(e) => {
                  e.stopPropagation();
                  onQueue(false);
                }}
                className="h-9 px-3 rounded-xl border text-[12px] font-bold cursor-pointer shrink-0"
                style={{
                  borderColor: colors.border,
                  backgroundColor: colors.card,
                  color: colors.foreground,
                }}
              >
                تحليل كمنتج
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Calm Default, Highlight Exceptions: NO pill for normal ready-to-review cards!
  const primaryStatus = (() => {
    if (msg.extractionJobStatus === "processing" || msg.extractionJobStatus === "pending") {
      return { label: "قيد التحليل", bg: colors.blueSoft, fg: colors.blue };
    }
    if (msg.extractionJobStatus === "waiting_media") {
      return { label: "ينتظر الوسائط", bg: colors.warningSoft, fg: colors.warning };
    }
    if (msg.associationSuggestion) {
      return { label: "اقتراح ربط", bg: colors.warningSoft, fg: colors.warning };
    }
    if (msg.extractionCoverage === "changed") {
      return { label: "تغيّرت الحزمة", bg: colors.warningSoft, fg: colors.warning };
    }
    if (msg.postId) {
      return {
        label: "مرتبطة بمنشور",
        bg: colors.accent,
        fg: colors.accentForeground,
      };
    }
    if (msg.extractionCoverage === "current") {
      return {
        label: "تم التحليل",
        bg: colors.accent,
        fg: colors.accentForeground,
      };
    }
    if (failedMedia.length > 0) {
      return { label: "وسيط يحتاج إعادة", bg: colors.destructiveSoft, fg: colors.destructive };
    }
    return null;
  })();

  const bundleMeta =
    msg.bundleKind === "bundle"
      ? `حزمة مدمجة · ${msg.messageCount} رسائل`
      : msg.bundleKind === "album"
        ? `ألبوم واتساب · ${msg.media.length} وسائط`
        : msg.media.length > 0
          ? `${msg.media.length} مرفقات`
          : "رسالة نصية";

  const canSelectForBatch =
    !isQuietInquiry &&
    !msg.extractionJobStatus &&
    msg.extractionCoverage !== "current";

  const ineligibleReason =
    msg.extractionCoverage === "current"
      ? "تم تحليل هذه الرسالة مسبقًا — يمكنك مراجعتها أو إعادة تحليلها من قائمة «...»."
      : msg.extractionJobStatus === "waiting_media"
        ? "تنتظر هذه الرسالة اكتمال تحميل وسائطها قبل إرسالها للتحليل."
        : "هذه الرسالة قيد التحليل حاليًا.";

  const longText = msg.text.length > 155;
  const hasBlockingSecondary =
    Boolean(msg.associationSuggestion) || failedMedia.length > 0;

  // Scroll-safe & child-safe long press: ignores interactive children and cancels if finger moves > 8px!
  const startLongPress = (e: React.PointerEvent) => {
    if (selectMode || !canSelectForBatch) return;
    if ((e.target as HTMLElement | null)?.closest("button, a, input")) return;
    longPressTriggeredRef.current = false;
    pointerStartRef.current = { x: e.clientX, y: e.clientY };
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTriggeredRef.current = true;
      onLongPressSelect();
    }, 450);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!pointerStartRef.current || !longPressTimerRef.current) return;
    const dx = e.clientX - pointerStartRef.current.x;
    const dy = e.clientY - pointerStartRef.current.y;
    if (Math.hypot(dx, dy) > 8) {
      cancelLongPress();
    }
  };

  const cancelLongPress = () => {
    pointerStartRef.current = null;
    if (longPressTimerRef.current) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  return (
    <div
      onPointerDown={startLongPress}
      onPointerMove={handlePointerMove}
      onPointerUp={cancelLongPress}
      onPointerLeave={cancelLongPress}
      onPointerCancel={cancelLongPress}
      onClick={() => {
        if (longPressTriggeredRef.current) {
          longPressTriggeredRef.current = false;
          return;
        }
        if (selectMode) {
          if (canSelectForBatch) {
            onToggleSelect();
          } else {
            onIneligibleSelectTap(ineligibleReason);
          }
        }
      }}
      className="relative rounded-[18px] border p-3.5 flex flex-col gap-2.5 transition-all select-none sm:select-auto"
      style={{
        backgroundColor: colors.card,
        borderColor: selected
          ? colors.primary
          : msg.associationSuggestion
            ? theme === "dark"
              ? "#4D6C5F"
              : "#9AD2BE"
            : failedMedia.length > 0
              ? theme === "dark"
                ? "#6E2E35"
                : "#F1B8B8"
              : colors.border,
        boxShadow: selected
          ? `0 0 0 1.5px ${colors.primary}`
          : "0 1px 6px rgba(10,37,64,0.03)",
        opacity: selectMode && !canSelectForBatch ? 0.55 : 1,
        cursor: selectMode ? "pointer" : "default",
      }}
    >
      {/* LAYER 1: Clean Header — Neutral Sender Origin (safe for BOTH Store & Supplier groups!) */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {selectMode && (
            <div
              className="w-5 h-5 rounded-md border flex items-center justify-center shrink-0"
              style={{
                backgroundColor: selected ? colors.primary : "transparent",
                borderColor: selected ? colors.primary : colors.controlBorder,
              }}
            >
              {selected && <Check size={13} color={colors.primaryForeground} />}
            </div>
          )}
          <div
            className="w-9 h-9 rounded-full flex items-center justify-center shrink-0 text-[13px] font-extrabold"
            style={{
              backgroundColor: isFromMyPhone ? colors.accent : colors.secondary,
              color: isFromMyPhone ? colors.primary : colors.foreground,
            }}
          >
            {msg.senderName.slice(0, 1)}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span
                className="text-[13.5px] font-extrabold truncate"
                style={{ color: colors.foreground }}
              >
                {msg.senderName}
              </span>
              <span
                className="text-[11px] font-bold px-1.5 py-0.5 rounded-md shrink-0"
                style={{
                  backgroundColor: isFromMyPhone
                    ? colors.blueSoft
                    : colors.secondary,
                  color: isFromMyPhone ? colors.blue : colors.mutedForeground,
                }}
              >
                {isFromMyPhone ? "من رقمي" : "مشارك آخر"}
              </span>
            </div>
            <div
              className="text-[11.5px] flex items-center gap-1 flex-wrap mt-0.5"
              style={{ color: colors.mutedForeground }}
            >
              <span>{msg.timeLabel}</span>
              <span>·</span>
              <span>{bundleMeta}</span>
            </div>
          </div>
        </div>

        {/* Exception / active status pill ONLY — normal ready cards stay clean & calm! */}
        {primaryStatus && (
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-extrabold shrink-0"
            style={{ backgroundColor: primaryStatus.bg, color: primaryStatus.fg }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{ backgroundColor: primaryStatus.fg }}
            />
            <span>{primaryStatus.label}</span>
          </span>
        )}
      </div>

      {/* Optional WhatsApp Reply Quote */}
      {msg.replyToQuote && (
        <div
          className="rounded-xl px-2.5 py-1.5 border-r-[3px] text-[11.5px] truncate"
          style={{
            backgroundColor: colors.secondary,
            borderRightColor: colors.primary,
            color: colors.mutedForeground,
          }}
        >
          ↩ ردًا على: «{msg.replyToQuote}»
        </div>
      )}

      {/* LAYER 2: Readable Arabic Message Body */}
      <div className="flex flex-col gap-1">
        <p
          className={`text-[13.5px] leading-[1.68] whitespace-pre-line ${
            longText && !expanded ? "line-clamp-3" : ""
          }`}
          style={{ color: colors.foreground }}
        >
          {msg.text}
        </p>
        {longText && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleExpand();
            }}
            className="self-start text-[11.5px] font-extrabold cursor-pointer"
            style={{ color: colors.primary }}
          >
            {expanded ? "عرض أقل" : "عرض المزيد"}
          </button>
        )}
      </div>

      {/* LAYER 3: Adaptive Visual Media Grid + Tappable Files/Audio */}
      {visualMedia.length > 0 && (
        <div
          className={`grid gap-1.5 ${
            visualMedia.length === 1
              ? "grid-cols-1"
              : visualMedia.length === 2
                ? "grid-cols-2"
                : "grid-cols-3"
          }`}
        >
          {visualMedia.slice(0, 3).map((item, idx) => {
            const isExpired = mediaHasExpired(item);
            const isFailed = mediaHasRetryableFailure(item);
            const isRetrying = retryingMediaIds.has(item.id);
            const isPending = item.downloadStatus === "pending" || isRetrying;
            const tileHeight = visualMedia.length === 1 ? "h-44" : "h-28";

            if (isPending) {
              return (
                <div
                  key={item.id}
                  className={`${tileHeight} rounded-xl border flex flex-col items-center justify-center gap-1.5 animate-pulse`}
                  style={{
                    backgroundColor: colors.muted,
                    borderColor: colors.border,
                  }}
                >
                  <ImageIcon
                    size={18}
                    style={{ color: colors.mutedForeground }}
                  />
                  <span
                    className="text-[11px] font-bold"
                    style={{ color: colors.mutedForeground }}
                  >
                    {isRetrying ? "جارٍ إعادة التحميل…" : "جارٍ التحميل…"}
                  </span>
                </div>
              );
            }

            if (isExpired || isFailed) {
              return (
                <div
                  key={item.id}
                  className={`${tileHeight} rounded-xl border px-2 flex flex-col items-center justify-center gap-1.5 text-center overflow-hidden`}
                  style={{
                    backgroundColor: isExpired
                      ? colors.warningSoft
                      : colors.destructiveSoft,
                    borderColor: isExpired
                      ? theme === "dark"
                        ? "#5A441F"
                        : "#F3D39A"
                      : theme === "dark"
                        ? "#6E2E35"
                        : "#F5C2C2",
                  }}
                >
                  {isExpired ? (
                    <Clock3 size={18} style={{ color: colors.warning }} />
                  ) : (
                    <AlertCircle size={18} style={{ color: colors.destructive }} />
                  )}
                  <span
                    className="text-[11.5px] font-extrabold leading-tight"
                    style={{
                      color: isExpired ? colors.warning : colors.destructive,
                    }}
                  >
                    {isExpired ? "منتهية" : "فشل التحميل"}
                  </span>
                </div>
              );
            }

            if (item.mediaType === "video") {
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={(e) => {
                    if (selectMode) return;
                    e.stopPropagation();
                    onOpenMedia(item);
                  }}
                  className={`${tileHeight} relative rounded-xl overflow-hidden group cursor-pointer`}
                >
                  <img
                    src={assetUrl(item.thumbnailUrl ?? item.url)}
                    alt=""
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                  />
                  <div className="absolute inset-0 bg-black/35 flex items-center justify-center">
                    <div className="w-9 h-9 rounded-full bg-black/70 text-white flex items-center justify-center">
                      <Play size={16} fill="#FFFFFF" />
                    </div>
                  </div>
                  <span className="absolute top-1.5 right-1.5 px-2 py-0.5 rounded-md bg-black/75 text-white text-[11px] font-extrabold">
                    فيديو
                  </span>
                  {item.durationLabel && (
                    <span className="absolute bottom-1.5 left-1.5 px-2 py-0.5 rounded-md bg-black/75 text-white text-[11px] font-bold">
                      {item.durationLabel}
                    </span>
                  )}
                </button>
              );
            }

            return (
              <button
                key={item.id}
                type="button"
                onClick={(e) => {
                  if (selectMode) return;
                  e.stopPropagation();
                  onPreviewImage(item.id);
                }}
                className={`${tileHeight} relative rounded-xl overflow-hidden group cursor-pointer`}
              >
                <img
                  src={assetUrl(item.url)}
                  alt=""
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                />
                {idx === 2 && visualMedia.length > 3 && (
                  <div className="absolute inset-0 bg-black/55 text-white font-extrabold text-sm flex items-center justify-center">
                    +{visualMedia.length - 3}
                  </div>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Tappable Documents & Voice Notes (Fixed dead boxes!) */}
      {fileMedia.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {fileMedia.map((item) => {
            const isAudio = item.mediaType === "audio";
            const isPlaying = playingAudioId === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={(e) => {
                  if (selectMode) return;
                  e.stopPropagation();
                  onOpenMedia(item);
                }}
                className="w-full rounded-xl border px-3 py-2 flex items-center justify-between gap-2.5 text-right cursor-pointer"
                style={{
                  backgroundColor: colors.background,
                  borderColor: isPlaying ? colors.primary : colors.border,
                }}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                    style={{
                      backgroundColor: isAudio ? colors.accent : colors.blueSoft,
                      color: isAudio ? colors.primary : colors.blue,
                    }}
                  >
                    {isAudio ? (
                      isPlaying ? (
                        <Pause size={15} />
                      ) : (
                        <Volume2 size={15} />
                      )
                    ) : (
                      <FileText size={15} />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div
                      className="text-[12.5px] font-bold truncate"
                      style={{ color: colors.foreground }}
                    >
                      {item.fileName ?? (isAudio ? "رسالة صوتية" : "مستند مرفق")}
                    </div>
                    <div
                      className="text-[11.5px]"
                      style={{ color: colors.mutedForeground }}
                    >
                      {isAudio
                        ? isPlaying
                          ? `جارٍ التشغيل… (${item.durationLabel})`
                          : `رسالة صوتية · ${item.durationLabel}`
                        : `PDF · ${item.sizeLabel}`}
                    </div>
                    {isAudio && isPlaying && (
                      <div
                        className="mt-1.5 h-1.5 w-full rounded-full overflow-hidden"
                        style={{ backgroundColor: colors.secondary }}
                      >
                        <div
                          className="h-full w-2/3 rounded-full animate-pulse"
                          style={{ backgroundColor: colors.primary }}
                        />
                      </div>
                    )}
                  </div>
                </div>
                <span
                  className="text-[12px] font-extrabold shrink-0"
                  style={{ color: colors.primary }}
                >
                  {isAudio ? (isPlaying ? "إيقاف" : "تشغيل") : "فتح"}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Single Honest Media Notice + Actionable Retry Button (WCAG AAA destructiveForeground!) */}
      {failedMedia.length > 0 && (
        <div
          className="rounded-xl px-3 py-2 flex items-center justify-between gap-2 border"
          style={{
            backgroundColor: colors.destructiveSoft,
            borderColor: theme === "dark" ? "#6E2E35" : "#F5C2C2",
          }}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <AlertCircle
              size={14}
              className="shrink-0"
              style={{ color: colors.destructive }}
            />
            <span
              className="text-[11.5px] font-bold"
              style={{ color: colors.destructive }}
            >
              تعذّر تحميل وسيط واحد — يمكنك إعادة المحاولة الآن.
            </span>
          </div>
          <button
            type="button"
            disabled={retryingMediaIds.has(failedMedia[0].id)}
            onClick={(e) => {
              if (selectMode) return;
              e.stopPropagation();
              onRetryMedia(failedMedia[0].id);
            }}
            className="h-9 px-3 rounded-xl text-[12px] font-extrabold shrink-0 flex items-center gap-1.5 cursor-pointer shadow-xs"
            style={{
              backgroundColor: colors.destructive,
              color: colors.destructiveForeground,
            }}
          >
            <RefreshCw
              size={12}
              className={
                retryingMediaIds.has(failedMedia[0].id) ? "animate-spin" : ""
              }
            />
            <span>إعادة التحميل</span>
          </button>
        </div>
      )}

      {expiredMedia.length > 0 && (
        <div
          className="rounded-xl px-3 py-2 flex items-start gap-2 text-[11.5px] leading-relaxed"
          style={{
            backgroundColor: colors.warningSoft,
            color: colors.warning,
          }}
        >
          <Clock3 size={14} className="shrink-0 mt-0.5" />
          <span>
            {storedCount > 0
              ? `انتهت صلاحية ${expiredMedia.length} وسيط لدى واتساب (أقدم من 3 أسابيع) — سيُستخدم النص والوسيط المتاح فقط.`
              : "انتهت صلاحية الوسائط لدى واتساب — أعد إرسالها في المجموعة لإنشاء منتج بصور."}
          </span>
        </div>
      )}

      {/* Association Merge Suggestion Sub-Card (shows Reason + Media + Caption!) */}
      {msg.associationSuggestion && (
        <div className={selectMode ? "pointer-events-none opacity-60" : ""}>
          <AssociationSuggestionBox
            suggestion={msg.associationSuggestion}
            colors={colors}
            onPreviewImage={(mediaId) =>
              onPreviewImage(mediaId, msg.associationSuggestion?.candidateMedia)
            }
            onAccept={() => onAssociationDecision("accepted")}
            onReject={() => onAssociationDecision("rejected")}
          />
        </div>
      )}

      {/* Linked Post Bridge (Translated Arabic status + clickable!) */}
      {msg.postId && (
        <button
          type="button"
          onClick={(e) => {
            if (selectMode) return;
            e.stopPropagation();
            onOpenPost();
          }}
          className="w-full rounded-xl px-3 py-2 border flex items-center justify-between gap-2 cursor-pointer"
          style={{
            backgroundColor: colors.blueSoft,
            borderColor: colors.border,
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <FileText size={14} style={{ color: colors.blue }} className="shrink-0" />
            <span
              className="text-[12px] font-bold truncate"
              style={{ color: colors.foreground }}
            >
              مرتبطة بمنشور ·{" "}
              <span style={{ color: colors.blue }}>
                {msg.postStatus ? POST_STATUS_AR[msg.postStatus] : "قيد المراجعة"}
              </span>
            </span>
          </div>
          <span
            className="text-[11.5px] font-extrabold flex items-center gap-0.5 shrink-0"
            style={{ color: colors.blue }}
          >
            <span>عرض</span>
            <ChevronLeft size={14} />
          </span>
        </button>
      )}

      {/* LAYER 4: Single Clear Footer Action (muted cleanly during multi-select) */}
      <div
        className={`pt-1 flex items-center gap-2 relative ${
          selectMode ? "pointer-events-none opacity-45" : ""
        }`}
      >
        {msg.extractionJobStatus === "pending" ||
        msg.extractionJobStatus === "processing" ? (
          <div
            className="flex-1 h-10 rounded-xl px-3 flex items-center justify-center gap-2 text-[12.5px] font-bold"
            style={{
              backgroundColor: colors.blueSoft,
              color: colors.blue,
            }}
          >
            <Loader2 size={14} className="animate-spin" />
            <span>
              {msg.extractionJobStatus === "processing"
                ? "جارٍ تحليل المنتج بالذكاء الاصطناعي…"
                : "بانتظار التحليل…"}
            </span>
          </div>
        ) : msg.extractionJobStatus === "waiting_media" ? (
          <div
            className="flex-1 h-10 rounded-xl px-3 flex items-center justify-center gap-2 text-[12px] font-bold"
            style={{
              backgroundColor: colors.warningSoft,
              color: colors.warning,
            }}
          >
            <Clock3 size={14} />
            <span>التحليل ينتظر اكتمال تحميل الصورة</span>
          </div>
        ) : msg.extractionCoverage === "current" ? (
          <>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenReview();
              }}
              className="flex-1 h-10 rounded-xl px-3 flex items-center justify-between gap-2 text-[12px] font-extrabold cursor-pointer"
              style={{
                backgroundColor: colors.accent,
                color: colors.accentForeground,
              }}
            >
              <span className="flex items-center gap-1.5 min-w-0 truncate">
                <CheckCircle2 size={15} className="shrink-0" />
                <span className="truncate">
                  {msg.extractedProductName
                    ? `تم التحليل: ${msg.extractedProductName}`
                    : "تم تحليل المجموعة"}
                </span>
              </span>
              <span className="flex items-center gap-0.5 shrink-0">
                <span>مراجعة</span>
                <ChevronLeft size={14} />
              </span>
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenMenu();
              }}
              aria-label="خيارات إضافية"
              className="w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 cursor-pointer active:scale-[0.96] transition"
              style={{
                borderColor: colors.controlBorder,
                color: colors.mutedForeground,
              }}
            >
              <MoreHorizontal size={16} />
            </button>
          </>
        ) : msg.extractionCoverage === "changed" ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onQueue(true);
            }}
            className="flex-1 h-10 rounded-xl px-3 border flex items-center justify-center gap-1.5 text-[12.5px] font-extrabold cursor-pointer active:scale-[0.98] transition"
            style={{
              backgroundColor: colors.warningSoft,
              borderColor: colors.warning,
              color: colors.warning,
            }}
          >
            <RefreshCw size={14} />
            <span>تغيّرت الحزمة — إعادة التحليل</span>
          </button>
        ) : hasBlockingSecondary ? (
          /* Single-primary-action rule: when merge suggestion or failed media needs a decision first,
             keep product review as a calm secondary outline action — never two competing solid CTAs! */
          <>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onQueue(false);
              }}
              className="flex-1 h-10 rounded-xl px-3 border flex items-center justify-center gap-1.5 text-[12px] font-bold active:scale-[0.98] transition cursor-pointer"
              style={{
                backgroundColor: colors.background,
                borderColor: colors.controlBorder,
                color: colors.mutedForeground,
              }}
            >
              <FilePlus2 size={14} />
              <span>
                {msg.associationSuggestion
                  ? "تحليل النص فقط بدون دمج"
                  : "متابعة بالصور المتاحة فقط"}
              </span>
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenMenu();
              }}
              aria-label="خيارات إضافية"
              className="w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 cursor-pointer active:scale-[0.96] transition"
              style={{
                borderColor: colors.controlBorder,
                color: colors.mutedForeground,
              }}
            >
              <MoreHorizontal size={16} />
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onQueue(false);
              }}
              className="flex-1 h-10 rounded-xl px-3 flex items-center justify-center gap-1.5 text-[12.5px] font-extrabold active:scale-[0.98] transition hover:opacity-90 cursor-pointer"
              style={{
                backgroundColor: colors.primary,
                color: colors.primaryForeground,
              }}
            >
              <FilePlus2 size={15} />
              <span>إضافة إلى مراجعة المنتجات</span>
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenMenu();
              }}
              aria-label="خيارات إضافية"
              className="w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 cursor-pointer active:scale-[0.96] transition"
              style={{
                borderColor: colors.controlBorder,
                color: colors.mutedForeground,
              }}
            >
              <MoreHorizontal size={16} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function AssociationSuggestionBox({
  suggestion,
  colors,
  onPreviewImage,
  onAccept,
  onReject,
}: {
  suggestion: AssociationSuggestion;
  colors: MenaColors;
  onPreviewImage: (mediaId: string) => void;
  onAccept: () => void;
  onReject: () => void;
}) {
  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="rounded-2xl p-3 border border-dashed flex flex-col gap-2.5"
      style={{
        backgroundColor: colors.accent,
        borderColor: colors.primary,
      }}
    >
      <div className="flex items-start gap-2">
        <Link2
          size={15}
          className="shrink-0 mt-0.5"
          style={{ color: colors.primary }}
        />
        <div className="min-w-0">
          <div
            className="text-[12.5px] font-extrabold"
            style={{ color: colors.foreground }}
          >
            هل تتبع هذه الوسائط للرسالة أعلاه؟
          </div>
          <div
            className="text-[11.5px] mt-0.5"
            style={{ color: colors.accentForeground }}
          >
            السبب: {describeAssociationReason(suggestion)}
          </div>
        </div>
      </div>

      {/* Shows BOTH candidate media AND candidate caption simultaneously! */}
      <div className="flex items-center gap-2.5">
        <div className="flex items-center gap-1.5 shrink-0">
          {suggestion.candidateMedia.map((cm) => (
            <button
              key={cm.id}
              type="button"
              onClick={() => onPreviewImage(cm.id)}
              className="w-14 h-14 rounded-xl overflow-hidden border cursor-pointer"
              style={{ borderColor: colors.border }}
            >
              <img
                src={assetUrl(cm.url)}
                alt=""
                className="w-full h-full object-cover"
              />
            </button>
          ))}
        </div>
        {suggestion.candidateText && (
          <p
            className="text-[12px] leading-snug line-clamp-3 flex-1"
            style={{ color: colors.foreground }}
          >
            «{suggestion.candidateText}»
          </p>
        )}
      </div>

      {/* High-contrast visual hierarchy between Accept vs Reject */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onAccept}
          className="flex-1 h-9 rounded-xl text-[12px] font-extrabold flex items-center justify-center gap-1 cursor-pointer"
          style={{
            backgroundColor: colors.primary,
            color: colors.primaryForeground,
          }}
        >
          <Check size={14} />
          <span>نعم، ادمجهما</span>
        </button>
        <button
          type="button"
          onClick={onReject}
          className="h-9 px-3 rounded-xl border text-[12px] font-bold flex items-center justify-center gap-1 cursor-pointer"
          style={{
            backgroundColor: colors.card,
            borderColor: colors.border,
            color: colors.mutedForeground,
          }}
        >
          <X size={13} />
          <span>منفصلتان</span>
        </button>
      </div>
    </div>
  );
}

function BottomSheet({
  title,
  colors,
  onClose,
  action,
  children,
}: {
  title: string;
  colors: MenaColors;
  onClose: () => void;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="absolute inset-0 z-30 flex flex-col justify-end animate-in fade-in duration-150"
    >
      <div
        onClick={onClose}
        className="absolute inset-0"
        style={{ backgroundColor: colors.overlay }}
      />
      <div
        className="relative rounded-t-[24px] border-t px-4 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] flex flex-col gap-3 max-h-[82%] overflow-y-auto shadow-2xl animate-in slide-in-from-bottom-6 duration-200"
        style={{ backgroundColor: colors.card, borderColor: colors.border }}
      >
        <div
          className="w-10 h-1 rounded-full mx-auto opacity-30"
          style={{ backgroundColor: colors.foreground }}
        />
        <div className="flex items-center justify-between gap-2">
          <div
            className="text-[15px] font-extrabold"
            style={{ color: colors.foreground }}
          >
            {title}
          </div>
          <div className="flex items-center gap-2">
            {action}
            <button
              type="button"
              onClick={onClose}
              aria-label="إغلاق"
              className="w-10 h-10 rounded-full flex items-center justify-center cursor-pointer"
              style={{
                backgroundColor: colors.secondary,
                color: colors.mutedForeground,
              }}
            >
              <X size={17} />
            </button>
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}

export default WhatsAppGroupMessagesPreview;
