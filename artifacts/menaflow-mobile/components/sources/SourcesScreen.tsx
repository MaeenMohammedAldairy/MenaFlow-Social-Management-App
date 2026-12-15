import {
  deleteWhatsAppConnection,
  undoWhatsAppContentAssociation,
  deleteMetaConnectionForPlatform,
  confirmSocialAccountsSetup,
  saveOnboardingProgress,
  fetchApiResponse,
  getSubscription,
  getWhatsAppGroupMessages,
  getWhatsAppGroupSelections,
  getWhatsAppGroups,
  getWhatsAppSyncStatus,
  getGetSocialConnectionsQueryKey,
  getListWhatsAppLinkReviewsQueryKey,
  listWhatsAppLinkReviews,
  getGetOnboardingStatusQueryKey,
  getOnboardingStatus,
  getOnboardingStatusQueryKey,
  getSocialConnections,
  type WhatsAppGroupMessagesResponse,
  type WhatsAppMessage,
  type WhatsAppSyncStatusResponse,
  postMetaConnect,
  postWhatsAppPairingCode,
  reconfigureWhatsAppWebhook,
  saveWhatsAppGroupSelections,
  triggerWhatsAppSyncNow,
  triggerWhatsAppSync,
  cancelWhatsAppGroupSync,
  updateWhatsAppSyncSettings,
  WHATSAPP_SYNC_TRIGGER_TIMEOUT_MS,
} from "@workspace/api-client-react";
import { hasEligibleSocialConnection } from "@workspace/api-zod";
import { useWorkspace } from "@/context/WorkspaceContext";
import { formatUserErrorMessage } from "@/lib/user-error-message";
import { isUnlimitedPlanLimit } from "@/constants/pricing";
import {
  orphanCleanupSentence,
  type OrphanCleanupSummary,
} from "@/lib/whatsapp-orphan-cleanup-copy";
import {
  formatInstagramHandle,
  isSourceConnected,
  socialSetupStatusCopy,
  sourceDetail as sourceDetailFor,
  sourceStatus as sourceStatusFor,
  summarizeSourceConnections,
} from "@/lib/sources-status";
import { validSyncHistoryLimit } from "@/lib/whatsapp-sync-copy";
import { deviceCountry, parseWhatsAppPhoneNumber } from "@/lib/whatsapp-phone";
import { POLL_AGGREGATE_MS } from "@/lib/poll-intervals";
import {
  focusManager,
  isCancelledError,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import * as WebBrowser from "expo-web-browser";
import { randomUUID } from "expo-crypto";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "@clerk/expo";
import { ArrowLeft } from "lucide-react-native";
import {
  getCountries,
  getCountryCallingCode,
  type CountryCode,
} from "libphonenumber-js";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { AppAlert, showAppNotice } from "@/components/AppFeedback";
import { CairoText as Text } from "@/components/CairoTypography";
import { OnboardingStepper } from "@/components/OnboardingStepper";
import { BrandMark } from "@/components/BrandMark";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import {
  ActionButton,
  BrandHeader,
  EmptyState,
  Page,
  Panel,
  StatusPill,
} from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import { markSetupCompleted } from "@/lib/setup-reminders";
import { useStudioActions } from "@/context/StudioContext";
import {
  router,
  useIsFocused,
  useLocalSearchParams,
  type Href,
} from "expo-router";
import {
  META_OAUTH_RETURN_CONTEXT_KEY,
  metaOAuthErrorMessage,
} from "@/constants/meta-oauth";
import {
  groupWhatsAppMessages,
  mergeLoadedWhatsAppMessages,
  sortDisplayedWhatsAppMessageGroupsByRecency,
} from "@/lib/source-message-groups";
import {
  formatArabicGroupsCount,
  formatArabicGroupsGenitive,
  formatArabicMessagesCount,
  formatArabicNumber,
} from "@/lib/formatting";
import { analyzeWhatsAppProductMessages } from "@/lib/product-catalog-api";
import { WhatsAppExtractionBatchError } from "@/lib/whatsapp-extraction-batches";
import {
  didWhatsAppGroupSyncChange,
  invalidateWhatsAppWorkflowCaches,
  isDuplicateWhatsAppGroupMessagesRequest,
  shouldReuseWhatsAppGroupMessagesCache,
  whatsappGroupMessagesCacheOwnerScope,
  whatsappGroupMessagesCacheScope,
  whatsappGroupMessagesQueryFamilyKey,
  whatsappGroupMessagesQueryKey,
  WHATSAPP_GROUP_MESSAGES_CACHE_STALE_MS,
  loadWhatsAppMessagePage,
} from "@/lib/whatsapp-group-messages-cache";
import {
  CountryPickerModal,
  DisconnectConfirmModal,
  SourcesConnectionsPanel,
  WhatsAppConnectionSheet,
  WhatsAppGroupWorkspaceModal,
  WhatsAppGroupsManagerModal,
  WhatsAppPairingModal,
  WhatsAppSyncStatusPanel,
  type GroupMessagesFilter,
  type MessageRange,
  type HistoryImport,
  type GroupMessagesInlineNotice,
  type GroupMessagesSenderFilter,
  type ManagedWhatsAppGroupDraft,
  type SourceKey,
  type WhatsAppSyncSettingKey,
  type WorkspaceViewMode,
} from "@/components/sources";
import { isLocalAuthDisabled } from "@/constants/auth";
import {
  useWhatsAppPairingPoll,
  type WhatsAppPairingInput,
} from "@/hooks/use-whatsapp-pairing-poll";

WebBrowser.maybeCompleteAuthSession();

// OAuth return URL — web uses current origin, mobile uses custom scheme
const metaReturnUrl =
  Platform.OS === "web" && typeof window !== "undefined"
    ? `${window.location.origin}/oauth/meta`
    : "menaflow-mobile://oauth/meta";

function isSourceKey(value: string): value is SourceKey {
  return value === "facebook" || value === "instagram" || value === "whatsapp";
}

type WhatsAppSyncSettings = Record<WhatsAppSyncSettingKey, boolean>;
type LocalWhatsAppSyncState = {
  autoSyncEnabled: boolean;
  syncMessagesEnabled: boolean;
  syncImagesEnabled: boolean;
  syncVideosEnabled: boolean;
  groups: Array<{
    groupJid: string;
    groupName: string;
    status: string;
    savedMessageCount: number;
    importedCount: number;
    skippedCount: number;
    failedCount: number;
    lastSyncedAt?: string | null;
    lastError?: string | null;
    startedAt?: string | null;
    completedAt?: string | null;
  }>;
};

type DisconnectDialogState = {
  platform: "facebook" | "instagram" | "whatsapp";
  accountName: string;
  status: "confirm" | "pending" | "success" | "error";
  message?: string;
};

export function SourcesScreen({
  initialView,
  back,
}: {
  initialView?: "publishing" | "onboarding";
  back?: { href: Href; label: string };
} = {}) {
  const forcePublishing = initialView !== undefined;
  const includeWhatsApp = initialView === "onboarding";
  if (isLocalAuthDisabled) {
    return (
      <SourcesContent
        userId={null}
        forcePublishing={forcePublishing}
        includeWhatsApp={includeWhatsApp}
        back={back}
      />
    );
  }
  return (
    <AuthenticatedSourcesScreen
      forcePublishing={forcePublishing}
      includeWhatsApp={includeWhatsApp}
      back={back}
    />
  );
}

function AuthenticatedSourcesScreen({
  forcePublishing,
  includeWhatsApp,
  back,
}: {
  forcePublishing: boolean;
  includeWhatsApp: boolean;
  back?: { href: Href; label: string };
}) {
  const { userId } = useAuth();
  return (
    <SourcesContent
      userId={userId ?? null}
      forcePublishing={forcePublishing}
      includeWhatsApp={includeWhatsApp}
      back={back}
    />
  );
}

function SourcesContent({
  userId,
  forcePublishing,
  includeWhatsApp,
  back,
}: {
  userId: string | null;
  forcePublishing: boolean;
  includeWhatsApp: boolean;
  back?: { href: Href; label: string };
}) {
  const colors = useColors();
  const { width } = useWindowDimensions();
  const compactLayout = width < 560;
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const contentRef = useRef<React.ComponentRef<typeof View>>(null);
  const scrollToSection = (node: React.ComponentRef<typeof View> | null) => {
    if (!node || !contentRef.current) return;
    node.measureLayout(contentRef.current, (_, y) =>
      scrollRef.current?.scrollTo({ y: Math.max(0, y - 10), animated: false }),
    );
  };
  const isFocused = useIsFocused();
  const queryClient = useQueryClient();
  const connectionsQueryKey = [
    ...getGetSocialConnectionsQueryKey(),
    userId ?? "local",
  ] as const;
  const whatsappSyncStatusQueryKey = [
    "whatsappSyncStatus",
    userId ?? "local",
  ] as const;
  const { refreshPosts } = useStudioActions();
  const { activeWorkspaceId, scopeReady } = useWorkspace();
  const {
    connect: requestedConnect,
    reconnect: requestedReconnect,
    returnTo,
    view,
    section,
    reviewGroupJid,
    reviewGroupFilter,
    reviewRequestId,
    reviewMode,
  } = useLocalSearchParams<{
    connect?: string;
    reconnect?: string;
    returnTo?: string;
    view?: string;
    section?: string;
    reviewGroupJid?: string;
    reviewGroupFilter?: string;
    reviewRequestId?: string;
    reviewMode?: string;
  }>();
  const isPublishingAccounts =
    forcePublishing ||
    view === "publishing" ||
    requestedConnect === "facebook" ||
    requestedConnect === "instagram" ||
    requestedConnect === "whatsapp";
  const [busySources, setBusySources] = useState<Record<SourceKey, boolean>>({
    facebook: false,
    instagram: false,
    whatsapp: false,
  });
  const setSourceBusy = (source: SourceKey, isBusy: boolean) => {
    setBusySources((current) => ({ ...current, [source]: isBusy }));
  };
  const [autoSyncSaving, setAutoSyncSaving] = useState<
    Record<WhatsAppSyncSettingKey, boolean>
  >({
    autoSyncEnabled: false,
    syncMessagesEnabled: false,
    syncImagesEnabled: false,
    syncVideosEnabled: false,
  });
  const [syncingWhatsApp, setSyncingWhatsApp] = useState(false);
  const [repairingWebhook, setRepairingWebhook] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const syncRequestInFlightRef = useRef(false);
  const [clientTrackedSyncs, setClientTrackedSyncs] = useState<
    Record<string, number>
  >({});
  const [syncPreviousMessages, setSyncPreviousMessages] = useState(false);
  const [historyMessageLimit, setHistoryMessageLimit] = useState("500");
  const [disconnectingSource, setDisconnectingSource] =
    useState<SourceKey | null>(null);
  const disconnectInFlightRef = useRef(false);
  const autoConnectHandledRef = useRef<string | null>(null);
  const [disconnectDialog, setDisconnectDialog] =
    useState<DisconnectDialogState | null>(null);
  const [convertingWhatsAppGroups, setConvertingWhatsAppGroups] = useState<
    Record<string, boolean>
  >({});
  const [whatsappInput, setWhatsappInput] =
    useState<WhatsAppPairingInput | null>(null);
  const whatsappConnectInFlight = useRef(false);
  const [whatsappPhoneCountry, setWhatsappPhoneCountry] = useState<CountryCode>(
    deviceCountry ?? "SA",
  );
  const [countryPickerOpen, setCountryPickerOpen] = useState(false);
  const [countrySearch, setCountrySearch] = useState("");
  const [whatsappError, setWhatsappError] = useState("");
  const [whatsappPairingTimedOut, setWhatsappPairingTimedOut] = useState(false);
  const [whatsappPollingRestart, setWhatsappPollingRestart] = useState(0);
  const [whatsappSetupOpen, setWhatsappSetupOpen] = useState(false);
  const [whatsappSetupInitialized, setWhatsappSetupInitialized] =
    useState(false);
  useWhatsAppPairingPoll({
    input: whatsappInput,
    pollingRestart: whatsappPollingRestart,
    userId,
    includeWhatsApp,
    setInput: setWhatsappInput,
    setTimedOut: setWhatsappPairingTimedOut,
    setError: setWhatsappError,
    setSetupInitialized: setWhatsappSetupInitialized,
  });
  const [whatsappConnectionSheetOpen, setWhatsappConnectionSheetOpen] =
    useState(false);
  const [connectionChecked, setConnectionChecked] = useState(false);
  const sheetHandoffTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const [groupsFetchEnabled, setGroupsFetchEnabled] = useState(true);
  const [whatsappSetupError, setWhatsappSetupError] = useState("");
  const [groupMessagesOpen, setGroupMessagesOpen] = useState(false);
  const [workspaceViewMode, setWorkspaceViewMode] =
    useState<WorkspaceViewMode>("all");
  const [groupMessagesNotice, setGroupMessagesNotice] =
    useState<GroupMessagesInlineNotice | null>(null);
  const [activeGroupJid, setActiveGroupJid] = useState<string | null>(null);
  const [activeGroupName, setActiveGroupName] = useState("");
  const [range, setRange] = useState<MessageRange>({});
  const [newCount, setNewCount] = useState(0);
  const [restoreOffset, setRestoreOffset] = useState(0);
  const scrollOffset = useRef(0);
  const hitIds = useRef(new Set<string>());
  const lastVisit = useRef<{
    key: string;
    at: number;
    offset: number;
    page: number;
    hits: string[];
    data: WhatsAppGroupMessagesResponse;
    messages: WhatsAppMessage[];
  } | null>(null);
  const visitKey = (jid: string) =>
    JSON.stringify([
      activeWorkspaceId,
      userId,
      connections?.whatsapp?.instanceName,
      jid,
    ]);
  const [groupMessagesPage, setGroupMessagesPage] = useState(1);
  const [groupMessagesSearch, setGroupMessagesSearch] = useState("");
  const [debouncedGroupSearch, setDebouncedGroupSearch] = useState("");
  const [groupMessagesFilter, setGroupMessagesFilter] =
    useState<GroupMessagesFilter>("all");
  const [groupMessagesSender, setGroupMessagesSender] =
    useState<GroupMessagesSenderFilter>("all");
  const [groupMessagesData, setGroupMessagesData] =
    useState<WhatsAppGroupMessagesResponse | null>(null);
  const [loadedGroupMessages, setLoadedGroupMessages] = useState<
    WhatsAppMessage[]
  >([]);
  const [groupMessagesLoading, setGroupMessagesLoading] = useState(false);
  const [groupMessagesLoadingMore, setGroupMessagesLoadingMore] =
    useState(false);
  const [groupMessagesSilentRefreshing, setGroupMessagesSilentRefreshing] =
    useState(false);
  const [batchConvertingWhatsApp, setBatchConvertingWhatsApp] = useState(false);
  const [groupMessagesError, setGroupMessagesError] = useState("");
  const [associationDecisionPending, setAssociationDecisionPending] = useState<
    string | null
  >(null);
  const groupMessagesRequestRef = useRef<{
    key: string;
    queryKey: readonly unknown[];
    requestId: number;
    session: number;
  } | null>(null);
  const groupMessagesRequestIdRef = useRef(0);
  // Async decisions must not refresh a dialog that was closed and reopened.
  const groupMessagesSessionRef = useRef(0);
  const countryNames = useMemo(
    () =>
      typeof Intl.DisplayNames === "function"
        ? new Intl.DisplayNames(["ar"], { type: "region" })
        : null,
    [],
  );
  const phoneCountries = useMemo(
    () =>
      getCountries()
        .map((country) => ({
          country,
          name: countryNames?.of(country) ?? country,
          callingCode: getCountryCallingCode(country),
        }))
        .sort((left, right) => left.name.localeCompare(right.name, "ar")),
    [countryNames],
  );
  const visiblePhoneCountries = useMemo(() => {
    const search = countrySearch.trim().toLocaleLowerCase("ar");
    if (!search) return phoneCountries;
    return phoneCountries.filter(
      ({ country, name, callingCode }) =>
        name.toLocaleLowerCase("ar").includes(search) ||
        country.toLowerCase().includes(search) ||
        `+${callingCode}`.includes(search),
    );
  }, [countrySearch, phoneCountries]);

  // Every query on this screen is workspace-scoped: the WhatsApp side is keyed to a
  // provider instance named after the workspace, and Meta's to the workspace's
  // connection rows. Gating them on the resolved workspace stops the duplicate
  // round trip on a cold start and the `409 WORKSPACE_SELECTION_REQUIRED` a
  // merchant with two workspaces would otherwise get. See `lib/workspace-queries.ts`.
  const connectionsQuery = useQuery({
    queryKey: connectionsQueryKey,
    queryFn: getSocialConnections,
    enabled: isFocused && scopeReady,
    staleTime: 30_000,
    refetchInterval: (query) =>
      query.state.data?.whatsapp?.connectionState === "connecting"
        ? 3000
        : false,
  });
  const connections = connectionsQuery.data;
  // `socialAccountsCompleted` on the onboarding status is derived server-side
  // from these same connection rows, and its cache lives for five minutes with
  // no window-focus refetch. Refreshing connections without it left the root
  // layout and dashboard checklist reading the pre-connect/pre-disconnect answer.
  const invalidateConnectionQueries = async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: getGetSocialConnectionsQueryKey(),
      }),
      queryClient.invalidateQueries({
        queryKey: getGetOnboardingStatusQueryKey(),
      }),
    ]);
  };
  const invalidateGroupMessagesCache = (groupJid?: string) => {
    const scope = whatsappGroupMessagesCacheScope({
      workspaceId: activeWorkspaceId,
      userId,
      connectionInstanceName: connections?.whatsapp?.instanceName ?? null,
    });
    return queryClient.invalidateQueries({
      queryKey: groupJid ? [...scope, groupJid] : scope,
      refetchType: "none",
    });
  };
  const eligibleSocialAccount =
    connections?.facebook?.authorizationStatus === "ready"
      ? {
          platform: "Facebook",
          accountName: connections.facebook.accountName,
        }
      : connections?.instagram?.authorizationStatus === "ready"
        ? {
            platform: "Instagram",
            accountName:
              formatInstagramHandle(connections.instagram.accountName) ?? "",
          }
        : connections?.whatsapp?.connectionState === "connected"
          ? {
              platform: "WhatsApp",
              accountName: connections.whatsapp.accountName,
            }
          : null;
  const whatsappGroupSelectionsQueryKey = [
    "whatsappGroupSelections",
    userId ?? "local",
    connections?.whatsapp?.instanceName ?? "no-connection",
  ] as const;
  const whatsappGroupsQueryKey = [
    "whatsappGroups",
    userId ?? "local",
    connections?.whatsapp?.instanceName ?? "no-connection",
  ] as const;
  const hasConnectedSocialAccount = connections
    ? hasEligibleSocialConnection(connections)
    : false;
  const sourceSummary = summarizeSourceConnections(connections);
  const setupStatusCopy = socialSetupStatusCopy(sourceSummary, {
    isLoading: connectionsQuery.isPending,
    isError: connectionsQuery.isError,
  });
  const onboardingQuery = useQuery({
    queryKey: getOnboardingStatusQueryKey(userId),
    queryFn: () => getOnboardingStatus({ timeoutMs: 20000 }),
    enabled: isFocused && Boolean(userId),
    retry: false,
  });
  const inOnboarding =
    includeWhatsApp && onboardingQuery.data?.completed === false;
  const socialSetupPending =
    (onboardingQuery.data?.completed === true &&
      !onboardingQuery.data.socialAccountsCompleted) ||
    inOnboarding;
  // Disabled queries (no `userId`) stay `isPending` forever in React Query v5;
  // only an authenticated, still-unresolved status gates the footer buttons.
  const onboardingPending = Boolean(userId) && onboardingQuery.isPending;
  const onboardingFailed =
    Boolean(userId) && onboardingQuery.isError && !onboardingQuery.data;
  const showContinueAction =
    socialSetupPending || (Boolean(userId) && !onboardingQuery.data);
  const progressLock = useRef(false);
  const progressSetup = useMutation({
    mutationFn: async (action: "advance" | "skip") => {
      const current = await getOnboardingStatus({ timeoutMs: 20000 });
      if (
        current.completed ||
        (action === "advance" && current.currentStep >= 2)
      )
        return current;
      const next = await saveOnboardingProgress(
        action,
        { timeoutMs: 20000 },
        action === "advance" ? 1 : undefined,
      );
      if (action === "advance" && !next.completed && next.currentStep < 2)
        throw new Error("Setup progress changed");
      return next;
    },
    onSuccess: (status, action) => {
      queryClient.setQueryData(getOnboardingStatusQueryKey(userId), status);
      router.replace(action === "skip" ? "/(tabs)" : "/setup");
    },
    onSettled: () => {
      progressLock.current = false;
    },
  });
  const startProgress = (action: "advance" | "skip") => {
    if (progressLock.current) return;
    progressLock.current = true;
    progressSetup.mutate(action);
  };
  const completeSocialSetup = useMutation({
    mutationFn: () => confirmSocialAccountsSetup({ timeoutMs: 20000 }),
    onSuccess: (status) => {
      queryClient.setQueryData(getOnboardingStatusQueryKey(userId), status);
      // The dashboard shows a one-time confirmation for this flag.
      void markSetupCompleted();
      router.replace("/(tabs)");
    },
  });
  const groupSelectionsQuery = useQuery({
    queryKey: whatsappGroupSelectionsQueryKey,
    queryFn: getWhatsAppGroupSelections,
    // Selections gate the sync panel ("sync now" stays disabled without
    // them), so keep them fresh whenever a WhatsApp connection exists —
    // not only while the setup sheet happens to be open.
    enabled: isFocused && scopeReady && Boolean(connections?.whatsapp),
    retry: false,
  });
  const groupsQuery = useQuery({
    queryKey: whatsappGroupsQueryKey,
    queryFn: async ({ signal }) => {
      try {
        return await getWhatsAppGroups({ signal });
      } catch (error) {
        setGroupsFetchEnabled(false);
        throw error;
      }
    },
    enabled:
      isFocused &&
      whatsappSetupOpen &&
      groupsFetchEnabled &&
      scopeReady &&
      connections?.whatsapp?.connectionState === "connected" &&
      Boolean(connections.whatsapp.instanceName),
    retry: false,
    retryOnMount: false,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: 5 * 60 * 1000,
  });
  const displayedMessageGroups = useMemo(
    () =>
      sortDisplayedWhatsAppMessageGroupsByRecency(
        groupWhatsAppMessages(loadedGroupMessages),
      ),
    [loadedGroupMessages],
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedGroupSearch(groupMessagesSearch.trim());
    }, 260);
    return () => clearTimeout(timer);
  }, [groupMessagesSearch]);

  useEffect(
    () => () => {
      const request = groupMessagesRequestRef.current;
      groupMessagesRequestRef.current = null;
      groupMessagesRequestIdRef.current += 1;
      if (request) {
        void queryClient.cancelQueries({
          queryKey: request.queryKey,
          exact: true,
        });
      }
      if (sheetHandoffTimerRef.current) {
        clearTimeout(sheetHandoffTimerRef.current);
      }
    },
    [queryClient],
  );

  const scheduleModalHandoff = (action: () => void) => {
    if (sheetHandoffTimerRef.current) {
      clearTimeout(sheetHandoffTimerRef.current);
    }
    const delayMs = Platform.OS === "ios" ? 320 : 0;
    if (delayMs === 0) {
      action();
      return;
    }
    sheetHandoffTimerRef.current = setTimeout(() => {
      sheetHandoffTimerRef.current = null;
      action();
    }, delayMs);
  };

  const scheduleAfterConnectionSheetClose = (action: () => void) => {
    setConnectionChecked(false);
    setWhatsappConnectionSheetOpen(false);
    scheduleModalHandoff(action);
  };

  const openUnifiedLinkReviews = (groupId?: string | null) => {
    const matched = groupId
      ? (allSyncGroups.find((group) => group.groupId === groupId) ?? null)
      : null;
    if (matched) {
      void openGroupMessagesRef.current(
        matched.groupJid,
        matched.groupName || "مجموعة واتساب",
        "all",
        "links_pending",
      );
      return;
    }
    groupMessagesSessionRef.current += 1;
    groupMessagesQueryInitRef.current = false;
    setGroupMessagesData(null);
    setLoadedGroupMessages([]);
    setGroupMessagesSearch("");
    setDebouncedGroupSearch("");
    setGroupMessagesFilter("all");
    setGroupMessagesSender("all");
    setGroupMessagesNotice(null);
    setActiveGroupJid(null);
    setActiveGroupName("كل المجموعات");
    setGroupMessagesPage(1);
    setWorkspaceViewMode("links_pending");
    setGroupMessagesOpen(true);
  };

  const checkWhatsAppConnection = async () => {
    if (refreshing) return;
    setConnectionChecked(false);
    setRefreshing(true);
    try {
      const result = await connectionsQuery.refetch();
      if (
        isFocused &&
        !result.isError &&
        result.data?.whatsapp?.connectionState === "connected"
      ) {
        await syncStatusQuery.refetch();
      }
      setConnectionChecked(true);
    } finally {
      setRefreshing(false);
    }
  };

  // ─── Meta OAuth flow (user-initiated, no fallback to test accounts) ──────────
  const connectMeta = async (platform: "facebook" | "instagram") => {
    if (busySources[platform]) return;
    setSourceBusy(platform, true);
    try {
      const setup = await postMetaConnect({ integration: platform });
      if (Platform.OS === "web" && typeof window !== "undefined") {
        try {
          window.sessionStorage.setItem(
            META_OAUTH_RETURN_CONTEXT_KEY,
            includeWhatsApp
              ? "onboarding"
              : isPublishingAccounts
                ? "publishing"
                : "sources",
          );
        } catch {
          // Storage-restricted webviews can still complete OAuth; `/oauth/meta`
          // falls back to `/connect-accounts` when no context was stored.
        }
        window.location.assign(setup.authorizationUrl);
        return;
      }

      const result = await WebBrowser.openAuthSessionAsync(
        setup.authorizationUrl,
        metaReturnUrl,
      );
      if (result.type === "success") {
        await invalidateConnectionQueries();
        const status = new URL(result.url).searchParams.get("status");
        if (
          status === "facebook_connected" ||
          status === "instagram_connected"
        ) {
          const detail = new URL(result.url).searchParams.get("detail");
          showAppNotice({
            title:
              platform === "instagram" ? "تم ربط إنستغرام" : "تم ربط فيسبوك",
            message:
              detail ||
              (platform === "instagram"
                ? "تم ربط حساب إنستغرام الاحترافي وصفحة فيسبوك المرتبطة به."
                : "تم تحديث اتصال صفحة فيسبوك وحساب إنستغرام المهني المرتبط بها إن وُجد."),
            tone: "success",
          });
        } else if (status === "error") {
          const resultUrl = new URL(result.url);
          const reason = resultUrl.searchParams.get("reason") || "خطأ غير محدد";
          const detail = resultUrl.searchParams.get("detail") || undefined;
          showAppNotice({
            title: "فشل الربط",
            message: metaOAuthErrorMessage(reason, detail),
            tone: "error",
          });
        } else {
          showAppNotice({
            title: "تعذر تأكيد الربط",
            message:
              "لم يصل تأكيد من الخادم. تحقق من حالة الحساب ثم أعد المحاولة.",
            tone: "error",
          });
        }
      } else if (result.type === "cancel" || result.type === "dismiss") {
        showAppNotice({
          title: "تم إلغاء الربط",
          message:
            "لم يتم ربط الحساب. يمكنك المحاولة مرة أخرى أو متابعة الإعداد لاحقًا.",
          tone: "info",
        });
      }
    } catch {
      showAppNotice({
        title: "تعذّر فتح صفحة الربط",
        message: "تحقق من اتصالك بالإنترنت ثم أعد محاولة الربط.",
        tone: "error",
      });
    } finally {
      setSourceBusy(platform, false);
    }
  };

  const disconnectMeta = (
    platform: "facebook" | "instagram",
    accountName: string,
  ) => {
    setDisconnectDialog({ platform, accountName, status: "confirm" });
  };

  const disconnectMetaNow = async (
    platform: "facebook" | "instagram",
  ): Promise<void> => {
    const result = await deleteMetaConnectionForPlatform(platform);
    if (result.disconnected !== true) {
      throw new Error("META_DISCONNECT_FAILED");
    }
    queryClient.setQueryData(
      connectionsQueryKey,
      (current: typeof connections) =>
        current
          ? {
              ...current,
              facebook: platform === "facebook" ? null : current.facebook,
              instagram: null,
            }
          : current,
    );
    await invalidateConnectionQueries();
    setDisconnectDialog((current) =>
      current
        ? {
            ...current,
            status: "success",
            message:
              platform === "facebook"
                ? "تم فصل فيسبوك من مساحة العمل. لم تُلغَ صلاحية التطبيق لدى ميتا؛ أزل MenaFlow من إعدادات التطبيقات في حساب ميتا إذا رغبت."
                : "تم فصل إنستغرام من مساحة العمل. لم تُلغَ صلاحية التطبيق لدى ميتا؛ أزل MenaFlow من إعدادات التطبيقات في حساب ميتا إذا رغبت.",
          }
        : current,
    );
  };

  // ─── WhatsApp connect (user enters their own instance/phone) ──────────────────
  const connectWhatsApp = () => {
    setWhatsappError("");
    setWhatsappPairingTimedOut(false);
    const savedPhone = connections?.whatsapp?.phoneNumber
      ? parseWhatsAppPhoneNumber(
          connections.whatsapp.phoneNumber,
          whatsappPhoneCountry,
        )
      : undefined;
    if (savedPhone?.country) setWhatsappPhoneCountry(savedPhone.country);
    setWhatsappInput({
      instanceName: connections?.whatsapp?.instanceName,
      phoneNumber:
        savedPhone?.nationalNumber ?? connections?.whatsapp?.phoneNumber ?? "",
    });
  };

  const submitWhatsAppConnection = async (refreshCode = false) => {
    if (
      !whatsappInput ||
      busySources.whatsapp ||
      whatsappConnectInFlight.current
    )
      return;

    const parsedPhoneNumber = parseWhatsAppPhoneNumber(
      whatsappInput.phoneNumber,
      whatsappPhoneCountry,
    );
    if (!parsedPhoneNumber?.isValid()) {
      setWhatsappError(
        deviceCountry
          ? "تحقق من رقم الهاتف وحاول مرة أخرى. يمكنك إدخاله بصيغته المحلية من دون مفتاح الدولة."
          : "تعذر تحديد بلد الرقم تلقائيًا. تحقق من إعدادات البلد في جهازك ثم حاول مرة أخرى.",
      );
      return;
    }
    const savedPhoneNumber = connections?.whatsapp?.phoneNumber
      ? parseWhatsAppPhoneNumber(
          connections.whatsapp.phoneNumber,
          whatsappPhoneCountry,
        )
      : undefined;
    if (
      isConnected("whatsapp") &&
      savedPhoneNumber?.number === parsedPhoneNumber.number
    ) {
      setWhatsappError("هذا الرقم مربوط بالفعل بحساب واتساب في مساحة العمل.");
      return;
    }

    whatsappConnectInFlight.current = true;
    setSourceBusy("whatsapp", true);
    setWhatsappError("");
    try {
      const pairing = await postWhatsAppPairingCode(
        {
          phoneNumber: parsedPhoneNumber.number,
          refreshCode,
        },
        // Pairing makes several sequential requests to the WhatsApp provider;
        // the normal 20-second read deadline can expire while it is still working.
        { timeoutMs: 120_000 },
      );

      // Shared-instance fast path: the Evolution instance was already open
      // (another workspace paired the same number), so this workspace is
      // instantly connected — no pairing code to enter, no modal to show.
      if (pairing.state === "connected") {
        setWhatsappInput(null);
        setSourceBusy("whatsapp", false);
        whatsappConnectInFlight.current = false;
        await queryClient.invalidateQueries({
          queryKey: getGetSocialConnectionsQueryKey(),
        });
        return;
      }

      setWhatsappInput({
        phoneNumber: pairing.phoneNumber,
        instanceName: pairing.instanceName,
        pairingCode: pairing.pairingCode,
        qrCodeBase64: pairing.qrCodeBase64,
        showQrCode: !pairing.pairingCode && Boolean(pairing.qrCodeBase64),
      });
      setWhatsappPollingRestart((current) => current + 1);
    } catch (err: unknown) {
      const status =
        err && typeof err === "object" && "status" in err
          ? err.status
          : undefined;
      const errorData =
        err && typeof err === "object" && "data" in err ? err.data : null;
      const apiMessage =
        errorData &&
        typeof errorData === "object" &&
        "error" in errorData &&
        typeof errorData.error === "string"
          ? errorData.error
          : null;
      const apiCode =
        errorData &&
        typeof errorData === "object" &&
        "code" in errorData &&
        typeof errorData.code === "string"
          ? errorData.code
          : null;

      if (err instanceof Error && err.name === "TimeoutError") {
        setWhatsappError(
          "تأخر تجهيز رمز الربط. انتظر قليلًا وتحقق من حالة الاتصال قبل المحاولة مجددًا.",
        );
      } else if (status === 409 && apiMessage) {
        setWhatsappError(apiMessage);
      } else if (status === 400) {
        setWhatsappError(
          "رقم الهاتف غير صالح. راجع البلد ومفتاح الاتصال ثم حاول مجددًا.",
        );
      } else if (status === 401) {
        setWhatsappError(
          "انتهت جلسة تسجيل الدخول. سجّل الدخول مجددًا ثم أعد المحاولة.",
        );
      } else if (status === 422 && apiMessage) {
        setWhatsappError(apiMessage);
      } else if (status === 502) {
        setWhatsappError(
          "خدمة واتساب لا تستجيب للخادم الآن. حاول مرة أخرى لاحقًا أو تواصل مع الدعم.",
        );
      } else if (status === 503) {
        setWhatsappError(
          "خدمة ربط واتساب غير مهيأة على الخادم. تواصل مع الدعم لإكمال إعدادها.",
        );
      } else if (status === 504) {
        setWhatsappError(
          "تأخر رد خدمة واتساب. انتظر قليلًا ثم حاول الحصول على رمز جديد.",
        );
      } else {
        setWhatsappError(
          apiMessage ??
            "تعذّر تجهيز رمز الربط. تحقق من اتصالك بالإنترنت ثم حاول مرة أخرى.",
        );
      }
    } finally {
      whatsappConnectInFlight.current = false;
      setSourceBusy("whatsapp", false);
    }
  };

  const cancelWhatsAppPairing = async () => {
    if (!whatsappInput?.pairingCode) {
      setWhatsappInput(null);
      return;
    }
    if (busySources.whatsapp || whatsappConnectInFlight.current) return;

    whatsappConnectInFlight.current = true;
    setSourceBusy("whatsapp", true);
    setWhatsappError("");
    try {
      await deleteWhatsAppConnection({ cancelPairing: true });
      await invalidateConnectionQueries();
      setWhatsappInput(null);
    } catch (error) {
      setWhatsappError(
        error instanceof Error && error.message.includes("تم تأكيد")
          ? error.message
          : "تعذر إلغاء محاولة الربط. تحقق من الاتصال وحاول مرة أخرى.",
      );
    } finally {
      whatsappConnectInFlight.current = false;
      setSourceBusy("whatsapp", false);
    }
  };

  const disconnectWhatsApp = () => {
    setDisconnectDialog({
      platform: "whatsapp",
      accountName: connections?.whatsapp?.accountName ?? "واتساب",
      status: "confirm",
    });
  };

  const confirmDisconnect = async () => {
    const dialog = disconnectDialog;
    if (
      !dialog ||
      dialog.status === "pending" ||
      disconnectInFlightRef.current ||
      busySources[dialog.platform]
    )
      return;
    disconnectInFlightRef.current = true;
    setSourceBusy(dialog.platform, true);
    setDisconnectingSource(dialog.platform);
    setDisconnectDialog({ ...dialog, status: "pending" });
    try {
      if (dialog.platform !== "whatsapp") {
        await disconnectMetaNow(dialog.platform);
        return;
      }

      const result = await deleteWhatsAppConnection();
      if (result.disconnected !== true) {
        throw new Error("WHATSAPP_DISCONNECT_FAILED");
      }
      queryClient.setQueryData(
        connectionsQueryKey,
        (current: typeof connections) =>
          current ? { ...current, whatsapp: null } : current,
      );
      queryClient.removeQueries({
        queryKey: ["whatsappGroupSelections", userId ?? "local"],
      });
      queryClient.removeQueries({
        queryKey: ["whatsappGroups", userId ?? "local"],
      });
      queryClient.removeQueries({ queryKey: whatsappSyncStatusQueryKey });
      lastVisit.current = null;
      setGroupMessagesData(null);
      setLoadedGroupMessages([]);
      groupMessagesSessionRef.current += 1;
      const groupMessagesRequest = groupMessagesRequestRef.current;
      groupMessagesRequestRef.current = null;
      groupMessagesRequestIdRef.current += 1;
      if (groupMessagesRequest) {
        void queryClient.cancelQueries({
          queryKey: groupMessagesRequest.queryKey,
          exact: true,
        });
      }
      queryClient.removeQueries({
        queryKey: whatsappGroupMessagesCacheOwnerScope({
          workspaceId: activeWorkspaceId,
          userId,
        }),
      });
      setGroupMessagesLoading(false);
      setGroupMessagesLoadingMore(false);
      setGroupMessagesSilentRefreshing(false);
      setActiveGroupJid(null);
      setActiveGroupName("");
      setGroupMessagesOpen(false);
      setWhatsappConnectionSheetOpen(false);
      setGroupsFetchEnabled(true);
      setWhatsappSetupOpen(false);
      setWhatsappSetupInitialized(false);
      await invalidateConnectionQueries();
      setDisconnectDialog((current) =>
        current
          ? {
              ...current,
              status: "success",
              message:
                result.evolutionInstanceDeleted === false
                  ? "أُزيل ربط واتساب المحفوظ لهذا الحساب. لم تُحذف الرسائل أو البيانات المحفوظة."
                  : "تم فصل واتساب من مساحة العمل. لم تُحذف الرسائل أو البيانات المحفوظة.",
            }
          : current,
      );
    } catch {
      setDisconnectDialog((current) =>
        current
          ? {
              ...current,
              status: "error",
              message:
                dialog.platform === "whatsapp"
                  ? "لم يؤكد الخادم إلغاء الربط، لذلك بقي الاتصال محفوظًا. حاول مرة أخرى."
                  : "لم يؤكد الخادم فصل الحساب، لذلك بقي محفوظًا. تحقق من الاتصال وحاول مرة أخرى.",
            }
          : current,
      );
    } finally {
      setDisconnectingSource(null);
      disconnectInFlightRef.current = false;
      setSourceBusy(dialog.platform, false);
    }
  };

  // Opens the unified single-step WhatsApp groups & auto-extract manager
  const openWhatsAppSetup = () => {
    setWhatsappSetupError("");
    setGroupsFetchEnabled(true);
    setWhatsappSetupOpen(true);
  };

  const saveManagedWhatsAppGroups = async (
    drafts: ManagedWhatsAppGroupDraft[],
  ) => {
    setSourceBusy("whatsapp", true);
    setWhatsappSetupError("");
    try {
      const response = await saveWhatsAppGroupSelections({
        groupJids: drafts.map((group) => group.groupJid),
        productAutoExtractGroupJids: drafts
          .filter((group) => group.productAutoExtract)
          .map((group) => group.groupJid),
      });
      queryClient.setQueryData(whatsappGroupSelectionsQueryKey, response);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: whatsappGroupSelectionsQueryKey,
        }),
        queryClient.invalidateQueries({
          queryKey: whatsappGroupsQueryKey,
        }),
        queryClient.invalidateQueries({
          queryKey: whatsappSyncStatusQueryKey,
        }),
      ]);
      setWhatsappSetupOpen(false);
      showAppNotice({
        title: "تم حفظ المجموعات",
        message:
          drafts.length > 0
            ? `تم حفظ ${formatArabicGroupsCount(drafts.length)}. يمكنك الضغط على «مزامنة الكل» أو «بدء المزامنة» لاستيراد الرسائل متى شئت.`
            : "تم حفظ القائمة بدون مجموعات محددة.",
        tone: "success",
      });
    } catch (error: unknown) {
      setWhatsappSetupError(
        formatUserErrorMessage(error, "تعذّر حفظ إعدادات مجموعات واتساب."),
      );
    } finally {
      setSourceBusy("whatsapp", false);
    }
  };

  const syncStatusQuery = useQuery({
    queryKey: whatsappSyncStatusQueryKey,
    queryFn: getWhatsAppSyncStatus,
    enabled: isFocused && scopeReady && Boolean(connections?.whatsapp),
    retry: false,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    refetchInterval: (query) => {
      const runningAny =
        Object.keys(clientTrackedSyncs).length > 0 ||
        query.state.data?.groups.some((group) => group.status === "running");
      if (runningAny && groupMessagesOpen) return 5_000;
      return runningAny ? 15_000 : 60_000;
    },
  });
  useEffect(() => {
    const groups = syncStatusQuery.data?.groups;
    if (!groups) return;
    const fetchedAt = syncStatusQuery.dataUpdatedAt;
    setClientTrackedSyncs((current) => {
      let changed = false;
      const next = { ...current };
      for (const [groupJid, submittedAt] of Object.entries(current)) {
        // Compare against the client-clock query timestamp rather than server
        // completedAt so device/server clock skew never leaves syncing stuck.
        if (fetchedAt < submittedAt) continue;
        const group = groups.find((entry) => entry.groupJid === groupJid);
        if (!group || group.status !== "running") {
          delete next[groupJid];
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [syncStatusQuery.data, syncStatusQuery.dataUpdatedAt]);
  const syncRunningOnServer = Boolean(
    Object.keys(clientTrackedSyncs).length > 0 ||
    syncStatusQuery.data?.groups.some((group) => group.status === "running"),
  );
  const syncInProgress = syncingWhatsApp || syncRunningOnServer;
  // Show ALL selected groups — including newly added `idle` groups — so the
  // merchant sees them immediately and can sync any group individually.
  const allSyncGroups = useMemo(
    () => syncStatusQuery.data?.groups ?? [],
    [syncStatusQuery.data?.groups],
  );
  const hasSyncGroups = allSyncGroups.length > 0;
  const linkReviewSummaryQuery = useQuery({
    queryKey: [
      ...getListWhatsAppLinkReviewsQueryKey({ status: "pending", limit: 1 }),
      "sources-badge",
      activeWorkspaceId,
    ],
    queryFn: () => listWhatsAppLinkReviews({ status: "pending", limit: 1 }),
    enabled: Boolean(
      !isPublishingAccounts &&
      activeWorkspaceId &&
      connections &&
      isSourceConnected(connections, "whatsapp"),
    ),
    staleTime: 30_000,
    refetchInterval: POLL_AGGREGATE_MS,
  });
  const pendingLinkReviewCount =
    linkReviewSummaryQuery.data?.summary.pendingCount ?? 0;
  const activeGroupIsSyncing = Boolean(
    activeGroupJid &&
    (Boolean(clientTrackedSyncs[activeGroupJid]) ||
      allSyncGroups.some(
        (group) =>
          group.groupJid === activeGroupJid && group.status === "running",
      )),
  );
  const previousGroupSyncStatusesRef = useRef<{
    scopeKey: string;
    statuses: Map<string, { status: string; lastSyncedAt: string | null }>;
  }>({ scopeKey: "", statuses: new Map() });
  useEffect(() => {
    const groups = syncStatusQuery.data?.groups;
    if (!groups) return;
    const cacheScope = whatsappGroupMessagesCacheScope({
      workspaceId: activeWorkspaceId,
      userId,
      connectionInstanceName: connections?.whatsapp?.instanceName ?? null,
    });
    const scopeKey = JSON.stringify(cacheScope);
    if (previousGroupSyncStatusesRef.current.scopeKey !== scopeKey) {
      previousGroupSyncStatusesRef.current = {
        scopeKey,
        statuses: new Map(),
      };
    }
    const previousStatuses = previousGroupSyncStatusesRef.current.statuses;
    for (const group of groups) {
      const previous = previousStatuses.get(group.groupJid);
      const current = {
        status: group.status,
        lastSyncedAt: group.lastSyncedAt ?? null,
      };
      if (didWhatsAppGroupSyncChange(previous, current)) {
        void queryClient.invalidateQueries({
          queryKey: [...cacheScope, group.groupJid],
          refetchType: "none",
        });
      }
      previousStatuses.set(group.groupJid, current);
    }
  }, [
    activeWorkspaceId,
    connections?.whatsapp?.instanceName,
    queryClient,
    syncStatusQuery.data,
    userId,
  ]);

  // Deep-link support: `?section=connections` opens the WhatsApp connection sheet when connected
  const sectionDeepLinkHandledRef = useRef(false);
  useEffect(() => {
    if (
      !isPublishingAccounts &&
      section === "connections" &&
      !sectionDeepLinkHandledRef.current &&
      connections?.whatsapp?.connectionState === "connected"
    ) {
      sectionDeepLinkHandledRef.current = true;
      setWhatsappConnectionSheetOpen(true);
    }
  }, [connections?.whatsapp?.connectionState, isPublishingAccounts, section]);

  // Manual refresh only — automatic polling must not flip the refresh button
  // into a disabled "جارٍ التحديث…" state.
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNotice, setRefreshNotice] = useState<string | null>(null);
  const refreshSources = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshNotice(null);
    try {
      const [result] = await Promise.all([
        connectionsQuery.refetch(),
        userId
          ? onboardingQuery.refetch().catch(() => null)
          : Promise.resolve(null),
      ]);
      if (isFocused && result.data?.whatsapp) {
        await syncStatusQuery.refetch();
      }
      if (!result.isError) {
        // The error panel already reports failures; a successful tap otherwise
        // looked identical to a dead button when no status value changed.
        setRefreshNotice("تم تحديث حالة الحسابات الآن.");
      }
    } finally {
      setRefreshing(false);
    }
  };

  const runWhatsAppSync = async (
    targetGroupJid?: string,
    options?: { inMessagesModal?: boolean; archive?: HistoryImport },
  ) => {
    if (syncRequestInFlightRef.current || syncRunningOnServer) return;
    const inModal = Boolean(options?.inMessagesModal);
    const modalSession = groupMessagesSessionRef.current;
    const notifySync = (payload: {
      title: string;
      message: string;
      tone: "success" | "info" | "warning" | "error";
    }) => {
      if (inModal && modalSession === groupMessagesSessionRef.current) {
        setGroupMessagesNotice({
          id: Date.now(),
          tone: payload.tone,
          message: payload.message,
        });
      } else {
        showAppNotice({
          title: payload.title,
          message: payload.message,
          tone: payload.tone === "warning" ? "info" : payload.tone,
        });
      }
    };
    const syncSettings = queryClient.getQueryData<WhatsAppSyncStatusResponse>(
      whatsappSyncStatusQueryKey,
    );
    if (
      syncSettings &&
      !syncSettings.syncMessagesEnabled &&
      !syncSettings.syncImagesEnabled &&
      !syncSettings.syncVideosEnabled
    ) {
      const msg =
        "لتبدأ المزامنة، فعّل خيارًا واحدًا على الأقل: مزامنة الرسائل أو الصور أو الفيديوهات.";
      setSyncNotice(msg);
      if (inModal) {
        notifySync({ title: "فعّل خيار مزامنة", message: msg, tone: "warning" });
      }
      return;
    }
    const archive = options?.archive;
    if (
      archive &&
      !archive.media &&
      syncSettings &&
      !syncSettings.syncMessagesEnabled
    ) {
      notifySync({
        title: "المزامنة غير مفعلة",
        message: "فعّل مزامنة الرسائل أو اختر استيراد الوسائط.",
        tone: "warning",
      });
      return;
    }
    const includeHistory = Boolean(archive || syncPreviousMessages);
    const parsedHistoryLimit = archive?.limit ?? Number(historyMessageLimit);
    if (includeHistory && !validSyncHistoryLimit(parsedHistoryLimit)) {
      const msg = "أدخل عدداً صحيحاً من 1 إلى 10000 لكل مجموعة.";
      setSyncNotice(msg);
      if (inModal) {
        notifySync({
          title: "عدد الرسائل غير صالح",
          message: msg,
          tone: "warning",
        });
      }
      return;
    }
    setSyncNotice(null);
    syncRequestInFlightRef.current = true;
    const submittedAt = Date.now();
    try {
      setSyncingWhatsApp(true);
      const result = archive
        ? await triggerWhatsAppSync(
            {
              includeHistory: true,
              historyLimit: parsedHistoryLimit,
              groupJid: targetGroupJid,
              historyDays: archive.days,
              historyMedia: archive.media,
              historyAutomation: archive.automation,
            },
            { timeoutMs: WHATSAPP_SYNC_TRIGGER_TIMEOUT_MS },
          )
        : await triggerWhatsAppSyncNow(
            includeHistory,
            { timeoutMs: WHATSAPP_SYNC_TRIGGER_TIMEOUT_MS },
            includeHistory ? parsedHistoryLimit : undefined,
            targetGroupJid,
          );
      if (result.status === "no_sync_options") {
        const msg =
          "لتبدأ المزامنة، فعّل خيارًا واحدًا على الأقل: مزامنة الرسائل أو الصور أو الفيديوهات.";
        setSyncNotice(msg);
        if (inModal) {
          notifySync({
            title: "فعّل خيار مزامنة",
            message: msg,
            tone: "warning",
          });
        }
      } else if (result.status === "no_selected_groups") {
        notifySync({
          title: "لا توجد مجموعات محددة",
          message:
            "اختر مجموعة واتساب واحدة على الأقل من «إدارة المجموعات» قبل بدء المزامنة.",
          tone: "info",
        });
      } else if (result.status === "no_linked_announcement_groups") {
        notifySync({
          title: "لا توجد مجموعات قابلة للمزامنة",
          message: "لم يُعثر على مجموعات إعلانات مرتبطة ضمن المجموعات المحددة.",
          tone: "info",
        });
      } else {
        void invalidateGroupMessagesCache(targetGroupJid);
        setClientTrackedSyncs((current) => ({
          ...current,
          ...Object.fromEntries(
            result.groups.map(({ groupJid }) => [groupJid, submittedAt]),
          ),
        }));
        const groupsByJid = new Map(
          (
            queryClient.getQueryData<WhatsAppSyncStatusResponse>(
              whatsappSyncStatusQueryKey,
            )?.groups ?? []
          ).map((group) => [group.groupJid, group]),
        );
        for (const group of result.groups) {
          const current = groupsByJid.get(group.groupJid);
          groupsByJid.set(group.groupJid, {
            groupId: current?.groupId ?? group.groupJid,
            groupJid: group.groupJid,
            groupName: group.groupName,
            status: "running",
            savedMessageCount: current?.savedMessageCount ?? 0,
            importedCount: current?.importedCount ?? 0,
            skippedCount: current?.skippedCount ?? 0,
            failedCount: current?.failedCount ?? 0,
            lastSyncedAt: current?.lastSyncedAt ?? null,
            lastError: null,
            startedAt: new Date().toISOString(),
            completedAt: null,
            productAutoExtract: current?.productAutoExtract,
          });
        }
        queryClient.setQueryData<WhatsAppSyncStatusResponse>(
          whatsappSyncStatusQueryKey,
          (current) => ({
            autoSyncEnabled: current?.autoSyncEnabled ?? true,
            syncMessagesEnabled: current?.syncMessagesEnabled ?? true,
            syncImagesEnabled: current?.syncImagesEnabled ?? true,
            syncVideosEnabled: current?.syncVideosEnabled ?? true,
            groups: [...groupsByJid.values()],
          }),
        );
        void queryClient.invalidateQueries({
          queryKey: whatsappSyncStatusQueryKey,
        });
        if (result.status === "already_running") {
          notifySync({
            title: "المزامنة قيد التنفيذ",
            message:
              "هناك عملية استيراد سابقة لم تنتهِ بعد. انتظر حتى تكتمل قبل بدء مزامنة أخرى.",
            tone: "info",
          });
        } else {
          const targetLabel =
            targetGroupJid && result.groups[0]
              ? `مجموعة «${result.groups[0].groupName}»`
              : formatArabicGroupsGenitive(result.groups.length);
          notifySync({
            title: "بدأت المزامنة",
            message: includeHistory
              ? `بدأ استيراد ما يصل إلى ${formatArabicMessagesCount(parsedHistoryLimit)} من السجل لكل مجموعة من ${targetLabel}.`
              : `بدأ استيراد أحدث الرسائل حسب إعداداتك من ${targetLabel}.`,
            tone: "success",
          });
        }
      }
    } catch (error: unknown) {
      notifySync({
        title: "تعذرت المزامنة",
        message: formatUserErrorMessage(error, "تعذّر بدء مزامنة واتساب."),
        tone: "error",
      });
    } finally {
      syncRequestInFlightRef.current = false;
      setSyncingWhatsApp(false);
    }
  };

  const repairWhatsAppWebhook = async () => {
    if (repairingWebhook) return;
    setRepairingWebhook(true);
    setSyncNotice(null);
    try {
      const result = (await reconfigureWhatsAppWebhook()) as {
        reconfiguredAt?: string;
        orphanCleanup?: OrphanCleanupSummary | null;
      };
      const cleanupDetail = orphanCleanupSentence(result.orphanCleanup, {
        formatNumber: formatArabicNumber,
      });
      void queryClient.invalidateQueries({
        queryKey: whatsappSyncStatusQueryKey,
      });
      showAppNotice({
        title: "تم تحديث قناة استقبال واتساب",
        message: cleanupDetail
          ? `أُعيد تسجيل قناة استقبال الرسائل بنجاح. ${cleanupDetail}`
          : "أُعيد تسجيل قناة استقبال الرسائل الفورية بنجاح.",
        tone: "success",
      });
    } catch (error: unknown) {
      showAppNotice({
        title: "تعذّر إصلاح قناة الاستقبال",
        message: formatUserErrorMessage(
          error,
          "تعذّرت إعادة تسجيل قناة استقبال رسائل واتساب حاليًا.",
        ),
        tone: "error",
      });
    } finally {
      setRepairingWebhook(false);
    }
  };

  const updateSyncSetting = async (
    setting: WhatsAppSyncSettingKey,
    enabled: boolean,
  ) => {
    setSyncNotice(null);
    const previous = queryClient.getQueryData<WhatsAppSyncStatusResponse>(
      whatsappSyncStatusQueryKey,
    );
    const current = previous ?? {
      autoSyncEnabled: true,
      syncMessagesEnabled: true,
      syncImagesEnabled: true,
      syncVideosEnabled: true,
      groups: [],
    };
    const settings: WhatsAppSyncSettings = {
      autoSyncEnabled: Boolean(current.autoSyncEnabled ?? true),
      syncMessagesEnabled: Boolean(current.syncMessagesEnabled ?? true),
      syncImagesEnabled: Boolean(current.syncImagesEnabled ?? true),
      syncVideosEnabled: Boolean(current.syncVideosEnabled ?? true),
    };
    settings[setting] = enabled;
    setAutoSyncSaving((current) => ({ ...current, [setting]: true }));
    queryClient.setQueryData<WhatsAppSyncStatusResponse>(
      whatsappSyncStatusQueryKey,
      { ...current, ...settings },
    );
    try {
      const result = await updateWhatsAppSyncSettings({ [setting]: enabled });
      queryClient.setQueryData<WhatsAppSyncStatusResponse>(
        whatsappSyncStatusQueryKey,
        (latest) =>
          latest
            ? { ...latest, [setting]: result[setting] }
            : previous
              ? { ...previous, [setting]: result[setting] }
              : latest,
      );
    } catch (error: unknown) {
      if (previous) {
        queryClient.setQueryData<WhatsAppSyncStatusResponse>(
          whatsappSyncStatusQueryKey,
          (latest) =>
            latest ? { ...latest, [setting]: previous[setting] } : latest,
        );
      }
      showAppNotice({
        title: "تعذر تحديث إعداد المزامنة",
        message: formatUserErrorMessage(error, "تعذّر حفظ إعدادات المزامنة."),
        tone: "error",
      });
    } finally {
      setAutoSyncSaving((current) => ({ ...current, [setting]: false }));
    }
  };

  const loadGroupMessages = async (
    groupJid: string,
    page = 1,
    options: {
      replaceCached?: boolean;
      silent?: boolean;
      append?: boolean;
      resetRange?: boolean;
      q?: string;
      filter?: GroupMessagesFilter;
      sender?: GroupMessagesSenderFilter;
    } = {},
  ) => {
    const q = options.q ?? debouncedGroupSearch;
    const filter = options.filter ?? groupMessagesFilter;
    const sender = options.sender ?? groupMessagesSender;
    const bounds = options.resetRange ? {} : range;
    const cursor = options.append
      ? (groupMessagesData?.nextCursor ?? undefined)
      : "start";
    if (options.silent && groupMessagesRequestRef.current) return;
    const queryInput = {
      workspaceId: activeWorkspaceId,
      userId,
      connectionInstanceName: connections?.whatsapp?.instanceName ?? null,
      groupJid,
      q,
      filter,
      sender,
    };
    const queryFamilyKey = whatsappGroupMessagesQueryFamilyKey(queryInput);
    const queryKey = [
      ...whatsappGroupMessagesQueryKey({ ...queryInput, page }),
      bounds,
      cursor,
    ];
    const requestKey = JSON.stringify(queryKey);
    const currentRequest = groupMessagesRequestRef.current;
    const requestSession = groupMessagesSessionRef.current;
    if (
      isDuplicateWhatsAppGroupMessagesRequest({
        requestKey,
        requestSession,
        currentRequestKey: currentRequest?.key,
        currentRequestSession: currentRequest?.session,
        replaceCached: options.replaceCached === true,
      })
    ) {
      return;
    }

    const requestId = ++groupMessagesRequestIdRef.current;
    groupMessagesRequestRef.current = {
      key: requestKey,
      queryKey,
      requestId,
      session: requestSession,
    };
    if (currentRequest) {
      await queryClient.cancelQueries({
        queryKey: currentRequest.queryKey,
        exact: true,
      });
    }
    if (
      groupMessagesRequestIdRef.current !== requestId ||
      groupMessagesSessionRef.current !== requestSession
    ) {
      return;
    }

    const forceRefresh =
      options.replaceCached === true || options.silent === true;
    if (options.replaceCached) {
      await queryClient.invalidateQueries({
        queryKey: queryFamilyKey,
        refetchType: "none",
      });
      if (
        groupMessagesRequestIdRef.current !== requestId ||
        groupMessagesSessionRef.current !== requestSession
      ) {
        return;
      }
    }
    const cachedResponse =
      queryClient.getQueryData<WhatsAppGroupMessagesResponse>(queryKey);
    const cachedState =
      queryClient.getQueryState<WhatsAppGroupMessagesResponse>(queryKey);
    const useFreshCache = shouldReuseWhatsAppGroupMessagesCache({
      hasData: Boolean(cachedResponse),
      isFetching: cachedState?.fetchStatus === "fetching",
      forceRefresh,
      dataUpdatedAt: cachedState?.dataUpdatedAt ?? 0,
      isInvalidated: cachedState?.isInvalidated ?? false,
    });

    const apply = (response: WhatsAppGroupMessagesResponse) => {
      // A poll is a head probe, not a navigation event. Never overwrite a
      // deep cursor or prepend cards while the user is reading older ads.
      if (
        options.silent &&
        !options.replaceCached &&
        (groupMessagesPage > 1 || scrollOffset.current > 10)
      ) {
        const unseen = response.messages.filter(
          (m) => !hitIds.current.has(m.id),
        );
        setNewCount(
          Math.max(
            unseen.length,
            response.totalCount - (groupMessagesData?.totalCount ?? 0),
          ),
        );
        const known = [
          ...response.messages,
          ...(response.contextMessages ?? []),
        ].filter((m) => loadedGroupMessages.some((item) => item.id === m.id));
        setLoadedGroupMessages((current) =>
          mergeLoadedWhatsAppMessages(current, known, false),
        );
        return;
      }
      if (!options.append) {
        hitIds.current.clear();
        setNewCount(0);
      }
      for (const m of response.messages) hitIds.current.add(m.id);
      // New arrivals above a deep cursor are announced separately. Do not
      // count them as older messages the next page could deliver.
      setGroupMessagesData(
        options.append
          ? {
              ...response,
              totalCount: response.hasNextPage
                ? Math.max(
                    hitIds.current.size + 1,
                    groupMessagesData?.totalCount ?? response.totalCount,
                  )
                : hitIds.current.size,
            }
          : response,
      );
      setGroupMessagesPage(page);
      setLoadedGroupMessages((current) =>
        mergeLoadedWhatsAppMessages(
          current,
          [...(response.contextMessages ?? []), ...response.messages],
          !options.append,
        ),
      );
    };
    if (useFreshCache && cachedResponse) {
      apply(cachedResponse);
      setGroupMessagesError("");
      setGroupMessagesLoading(false);
      setGroupMessagesLoadingMore(false);
      setGroupMessagesSilentRefreshing(false);
      if (groupMessagesRequestRef.current?.requestId === requestId) {
        groupMessagesRequestRef.current = null;
      }
      return;
    }

    setGroupMessagesLoading(false);
    setGroupMessagesLoadingMore(false);
    setGroupMessagesSilentRefreshing(false);
    if (options.silent) {
      setGroupMessagesSilentRefreshing(true);
    } else if (options.append) {
      setGroupMessagesLoadingMore(true);
    } else {
      setGroupMessagesLoading(true);
    }
    if (!options.silent) setGroupMessagesError("");
    try {
      const response = await queryClient.fetchQuery({
        queryKey,
        queryFn: ({ signal }) =>
          loadWhatsAppMessagePage(
            (limit) =>
              getWhatsAppGroupMessages(
                groupJid,
                {
                  page,
                  cursor,
                  ...bounds,
                  limit,
                  sort: "desc",
                  ...(q ? { q } : {}),
                  ...(filter !== "all" ? { filter } : {}),
                  ...(sender !== "all" ? { sender } : {}),
                },
                { signal },
              ),
            signal,
            Boolean(cursor) && !options.silent,
          ),
        gcTime: WHATSAPP_GROUP_MESSAGES_CACHE_STALE_MS,
        staleTime: forceRefresh ? 0 : WHATSAPP_GROUP_MESSAGES_CACHE_STALE_MS,
        retry: false,
      });
      if (
        groupMessagesRequestRef.current?.requestId !== requestId ||
        groupMessagesSessionRef.current !== requestSession
      ) {
        return;
      }
      apply(response);
      if (options.silent && !options.append && groupMessagesPage === 1)
        setGroupMessagesError("");
    } catch (error: unknown) {
      if (
        groupMessagesRequestRef.current?.requestId !== requestId ||
        groupMessagesSessionRef.current !== requestSession ||
        isCancelledError(error)
      ) {
        return;
      }
      if (!options.silent)
        setGroupMessagesError(
          formatUserErrorMessage(error, "تعذّر جلب رسائل المجموعة."),
        );
    } finally {
      if (groupMessagesRequestRef.current?.requestId === requestId) {
        groupMessagesRequestRef.current = null;
        setGroupMessagesLoading(false);
        setGroupMessagesLoadingMore(false);
        setGroupMessagesSilentRefreshing(false);
      }
    }
  };

  // Effects below intentionally key on filter/sync/focus transitions rather than
  // the loader's identity; keep a ref to the latest closure so they never read
  // stale workspace/session state without re-running on every render.
  const loadGroupMessagesRef = useRef(loadGroupMessages);
  useEffect(() => {
    loadGroupMessagesRef.current = loadGroupMessages;
  });

  // Re-fetch from page 1 whenever search / filter / sender changes while modal is open
  const groupMessagesQueryInitRef = useRef(false);
  useEffect(() => {
    if (!groupMessagesOpen || !activeGroupJid) {
      groupMessagesQueryInitRef.current = false;
      return;
    }
    if (!groupMessagesQueryInitRef.current) {
      groupMessagesQueryInitRef.current = true;
      return;
    }
    scrollOffset.current = 0;
    setRestoreOffset(0);
    setNewCount(0);
    hitIds.current.clear();
    setLoadedGroupMessages([]);
    setGroupMessagesData(null);
    void loadGroupMessagesRef.current(activeGroupJid, 1, {
      replaceCached: true,
      q: debouncedGroupSearch,
      filter: groupMessagesFilter,
      sender: groupMessagesSender,
    });
  }, [
    activeGroupJid,
    activeWorkspaceId,
    connections?.whatsapp?.instanceName,
    debouncedGroupSearch,
    range,
    groupMessagesFilter,
    groupMessagesOpen,
    groupMessagesSender,
    userId,
  ]);

  // Silent background refresh while group messages modal is open (never flickers)
  const hasPendingGroupMedia = useMemo(
    () => displayedMessageGroups.some((group) => group.mediaPending),
    [displayedMessageGroups],
  );
  useEffect(() => {
    if (!groupMessagesOpen || !activeGroupJid) return;

    const silentReload = () =>
      void loadGroupMessagesRef.current(activeGroupJid, 1, {
        silent: true,
        q: debouncedGroupSearch,
        filter: groupMessagesFilter,
        sender: groupMessagesSender,
      });

    const refreshInterval = hasPendingGroupMedia ? 4000 : 30000;
    const refreshTimer = setInterval(() => {
      if (!focusManager.isFocused()) return;
      silentReload();
    }, refreshInterval);
    const unsubscribeFocus = focusManager.subscribe((focused) => {
      if (focused) silentReload();
    });
    return () => {
      clearInterval(refreshTimer);
      unsubscribeFocus();
    };
  }, [
    activeGroupJid,
    activeWorkspaceId,
    connections?.whatsapp?.instanceName,
    debouncedGroupSearch,
    groupMessagesFilter,
    groupMessagesOpen,
    groupMessagesSender,
    hasPendingGroupMedia,
    userId,
  ]);

  // Live auto-reload inside Screen 3 the moment the SAME active group finishes syncing
  const wasSyncingGroupJidRef = useRef<string | null>(null);
  useEffect(() => {
    if (!groupMessagesOpen || !activeGroupJid) {
      wasSyncingGroupJidRef.current = null;
      return;
    }
    if (
      wasSyncingGroupJidRef.current === activeGroupJid &&
      !activeGroupIsSyncing
    ) {
      const finishedGroup = allSyncGroups.find(
        (group) => group.groupJid === activeGroupJid,
      );
      void loadGroupMessagesRef.current(activeGroupJid, 1, {
        silent: true,
        q: debouncedGroupSearch,
        filter: groupMessagesFilter,
        sender: groupMessagesSender,
      });
      setGroupMessagesNotice(
        finishedGroup?.status === "failed"
          ? {
              id: Date.now(),
              tone: "error",
              message: "تعذّرت مزامنة المجموعة؛ يمكنك إعادة المحاولة لاحقًا.",
            }
          : {
              id: Date.now(),
              tone: finishedGroup?.status === "complete" ? "success" : "info",
              message:
                finishedGroup?.status === "cancelled"
                  ? "أُوقفت المزامنة. يمكنك استئناف الاستيراد بنفس الفترة."
                  : finishedGroup?.status === "partial"
                    ? "اكتملت المزامنة جزئيًا. أعد الاستيراد لمتابعة السجل المتاح."
                    : `انتهت المزامنة · تم استيراد ${finishedGroup?.importedCount ?? 0} رسالة.`,
            },
      );
    }
    wasSyncingGroupJidRef.current = activeGroupIsSyncing
      ? activeGroupJid
      : null;
  }, [
    activeGroupIsSyncing,
    activeGroupJid,
    allSyncGroups,
    debouncedGroupSearch,
    groupMessagesFilter,
    groupMessagesOpen,
    groupMessagesSender,
  ]);

  const closeGroupMessages = () => {
    lastVisit.current =
      activeGroupJid &&
      groupMessagesData &&
      !debouncedGroupSearch &&
      !Object.keys(range).length &&
      groupMessagesFilter === "all" &&
      groupMessagesSender === "all" &&
      loadedGroupMessages.length <= 200
        ? {
            key: visitKey(activeGroupJid),
            at: Date.now(),
            offset: scrollOffset.current,
            page: groupMessagesPage,
            hits: [...hitIds.current],
            data: groupMessagesData,
            messages: loadedGroupMessages,
          }
        : null;
    groupMessagesSessionRef.current += 1;
    const request = groupMessagesRequestRef.current;
    groupMessagesRequestRef.current = null;
    groupMessagesRequestIdRef.current += 1;
    if (request) {
      void queryClient.cancelQueries({
        queryKey: request.queryKey,
        exact: true,
      });
    }
    setGroupMessagesLoading(false);
    setGroupMessagesLoadingMore(false);
    setGroupMessagesSilentRefreshing(false);
    setGroupMessagesNotice(null);
    setGroupMessagesError("");
    setAssociationDecisionPending(null);
    setGroupMessagesData(null);
    setLoadedGroupMessages([]);
    setGroupMessagesPage(1);
    setGroupMessagesOpen(false);
  };

  const openProductsForMessage = (
    messageId: string,
    groupSourceMessageIds?: string[],
  ) => {
    closeGroupMessages();
    router.push({
      pathname: "/product-review",
      params: {
        reviewRequestId: randomUUID(),
        sourceMessageId: messageId,
        ...(groupSourceMessageIds?.length
          ? { groupSourceMessageIds: JSON.stringify(groupSourceMessageIds) }
          : {}),
      },
    });
  };

  const showGroupMessagesFeedback = (
    session: number,
    payload: {
      title: string;
      message: string;
      tone: "success" | "info" | "warning" | "error";
      actionLabel?: string;
      onAction?: () => void;
    },
  ) => {
    // While the full-screen messages <Modal> is still open, render feedback inside
    // the modal so it appears ON TOP (never behind RN Modal portals!). If the user
    // already closed the modal while the request ran, fall back to root AppFeedback.
    if (session === groupMessagesSessionRef.current) {
      setGroupMessagesNotice({
        id: Date.now(),
        tone: payload.tone,
        message: payload.message,
        actionLabel: payload.actionLabel,
        onAction: payload.onAction,
      });
    } else {
      showAppNotice({
        ...payload,
        tone: payload.tone === "warning" ? "info" : payload.tone,
      });
    }
  };

  const invalidateAllWhatsAppCaches = (
    groupJid?: string | null,
    options?: {
      includeSenders?: boolean;
      includeSyncStatus?: boolean;
      includeProducts?: boolean;
    },
  ) => {
    if (groupJid) {
      void invalidateGroupMessagesCache(groupJid);
    }
    return invalidateWhatsAppWorkflowCaches(queryClient, {
      includeSyncStatus: options?.includeSyncStatus ?? true,
      includeSenders: options?.includeSenders ?? false,
      includeProducts: options?.includeProducts ?? true,
    });
  };

  // Re-read just the affected confirmed cards, not N offset-based pages.
  const reloadLoadedGroupPagesInPlace = async (
    groupJid: string,
    changed?: string[],
  ) => {
    if (!changed?.length) {
      await loadGroupMessagesRef.current(groupJid, 1, { silent: true });
      return;
    }
    const session = groupMessagesSessionRef.current;
    const request = groupMessagesRequestIdRef.current;
    const touched = new Set(changed);
    const ids = displayedMessageGroups
      .filter((group) => group.messages.some((m) => touched.has(m.id)))
      .flatMap((group) => group.messages.map((m) => m.id));
    if (!ids.length) return;
    try {
      const fresh: WhatsAppMessage[] = [];
      const hits = new Set(hitIds.current);
      let totalCount = 0;
      for (let i = 0; i < ids.length; i += 50) {
        const response = await getWhatsAppGroupMessages(groupJid, {
          messageIds: ids.slice(i, i + 50).join(","),
          cursor: "start",
          limit: 50,
          ...range,
          q: debouncedGroupSearch,
          filter: groupMessagesFilter,
          sender: groupMessagesSender,
        });
        if (
          session !== groupMessagesSessionRef.current ||
          request !== groupMessagesRequestIdRef.current
        )
          return;
        for (const id of ids.slice(i, i + 50)) hits.delete(id);
        for (const m of response.messages)
          if (hitIds.current.has(m.id)) hits.add(m.id);
        fresh.push(...response.messages, ...(response.contextMessages ?? []));
        totalCount = response.totalCount;
      }
      hitIds.current = hits;
      setGroupMessagesData((prev) => prev && { ...prev, totalCount });
      const stale = new Set(ids);
      setLoadedGroupMessages((current) =>
        mergeLoadedWhatsAppMessages(
          current.filter((m) => !stale.has(m.id)),
          fresh,
          false,
        ),
      );
    } catch {
      if (session === groupMessagesSessionRef.current)
        setGroupMessagesNotice({
          id: Date.now(),
          tone: "warning",
          message: "تعذّر تحديث البطاقة. حدّث الرسائل للمحاولة مجددًا.",
        });
    }
  };

  const addWhatsAppGroupToProductReview = async (messageId: string) => {
    const session = groupMessagesSessionRef.current;
    const groupJid = activeGroupJid;
    setConvertingWhatsAppGroups((current) => ({
      ...current,
      [messageId]: true,
    }));
    try {
      const result = await analyzeWhatsAppProductMessages(messageId);
      void invalidateAllWhatsAppCaches(groupJid, {
        includeSyncStatus: true,
        includeProducts: true,
      });
      if (groupJid && session === groupMessagesSessionRef.current) {
        void reloadLoadedGroupPagesInPlace(groupJid, [messageId]);
      }
      showGroupMessagesFeedback(session, {
        title:
          result.queuedMessages > 0
            ? "تمت الإضافة لقائمة مراجعة المنتجات"
            : "الرسالة مضافة مسبقًا للمراجعة",
        message:
          result.queuedMessages > 0
            ? "تمت إضافة الرسالة لقائمة مراجعة المنتجات."
            : "هذه الرسالة قيد التحليل حاليًا أو سبقت مراجعتها.",
        tone: "success",
        actionLabel: "عرض في المنتجات",
        onAction: () => openProductsForMessage(messageId),
      });
    } catch (error: unknown) {
      showGroupMessagesFeedback(session, {
        title: "تعذّرت الإضافة إلى المراجعة",
        message: formatUserErrorMessage(
          error,
          "تعذّرت إضافة الرسالة إلى مراجعة المنتجات.",
        ),
        tone: "error",
      });
    } finally {
      setConvertingWhatsAppGroups((current) => {
        const next = { ...current };
        delete next[messageId];
        return next;
      });
    }
  };

  const batchAddWhatsAppGroupsToProductReview = async (
    messageIds: string[],
  ) => {
    if (!messageIds.length || batchConvertingWhatsApp) return;
    const session = groupMessagesSessionRef.current;
    const groupJid = activeGroupJid;
    setBatchConvertingWhatsApp(true);
    try {
      const { queuedMessages, groupSourceMessageIds } =
        await analyzeWhatsAppProductMessages(messageIds);
      void invalidateAllWhatsAppCaches(groupJid, {
        includeSyncStatus: true,
        includeProducts: true,
      });
      if (groupJid && session === groupMessagesSessionRef.current) {
        void reloadLoadedGroupPagesInPlace(groupJid, messageIds);
      }
      showGroupMessagesFeedback(session, {
        title:
          queuedMessages > 0
            ? "تمت الإضافة لقائمة مراجعة المنتجات"
            : "لم تُضَف مهام جديدة",
        message:
          queuedMessages > 0
            ? `أُرسلت ${formatArabicMessagesCount(queuedMessages)} إلى مراجعة المنتجات.`
            : "الرسائل المحددة قيد التحليل حاليًا أو سبقت مراجعتها.",
        tone: "success",
        actionLabel: "عرض في المنتجات",
        onAction: () => {
          if (groupSourceMessageIds?.length) {
            openProductsForMessage(
              groupSourceMessageIds[0],
              groupSourceMessageIds,
            );
          } else {
            closeGroupMessages();
            router.push({
              pathname: "/product-review",
              params: { reviewRequestId: randomUUID() },
            });
          }
        },
      });
    } catch (error: unknown) {
      if (error instanceof WhatsAppExtractionBatchError) {
        const partialResult = error.partialResult;
        void invalidateAllWhatsAppCaches(groupJid, {
          includeSyncStatus: true,
          includeProducts: true,
        });
        if (groupJid && session === groupMessagesSessionRef.current) {
          void reloadLoadedGroupPagesInPlace(groupJid, messageIds);
        }
        const errorCopy = formatUserErrorMessage(
          error.originalError,
          "تعذّر إكمال بقية الدفعات.",
        );
        showGroupMessagesFeedback(session, {
          title: "تمت معالجة جزء من الدفعة",
          message: `${
            partialResult.queuedMessages > 0
              ? `أُضيفت ${formatArabicMessagesCount(partialResult.queuedMessages)} قبل التوقف.`
              : "اكتملت بعض الدفعات قبل التوقف."
          } ${errorCopy}`,
          tone: "warning",
          actionLabel: "عرض في المنتجات",
          onAction: () => {
            const sourceIds = partialResult.groupSourceMessageIds;
            if (sourceIds?.length) {
              openProductsForMessage(sourceIds[0], sourceIds);
            } else {
              closeGroupMessages();
              router.push({
                pathname: "/product-review",
                params: { reviewRequestId: randomUUID() },
              });
            }
          },
        });
        return;
      }
      showGroupMessagesFeedback(session, {
        title: "تعذّرت الإضافة الجماعية",
        message: formatUserErrorMessage(
          error,
          "تعذّر إرسال الرسائل المحددة للمراجعة.",
        ),
        tone: "error",
      });
    } finally {
      setBatchConvertingWhatsApp(false);
    }
  };

  const undoWhatsAppAssociationPairs = async (
    pairs: ReadonlyArray<{ firstMessageId: string; secondMessageId: string }>,
    actionKey: string,
  ) => {
    if (pairs.length === 0) return;
    const session = groupMessagesSessionRef.current;
    const groupJid = activeGroupJid;
    setAssociationDecisionPending(actionKey);
    let anyUndone = false;
    let anyMembershipChanged = false;
    try {
      for (const pair of pairs) {
        const result = await undoWhatsAppContentAssociation({
          firstMessageId: pair.firstMessageId,
          secondMessageId: pair.secondMessageId,
        });
        if (result.undone) anyUndone = true;
        if (result.groupMembershipChanged) anyMembershipChanged = true;
      }
      await invalidateAllWhatsAppCaches(groupJid, {
        includeSyncStatus: true,
        includeProducts: true,
      });
      if (session !== groupMessagesSessionRef.current) return;
      if (groupJid) {
        await reloadLoadedGroupPagesInPlace(
          groupJid,
          pairs.flatMap((p) => [p.firstMessageId, p.secondMessageId]),
        );
      }
      showGroupMessagesFeedback(session, {
        title: anyUndone ? "تم إلغاء الربط" : "الفصل محفوظ مسبقًا",
        message: anyMembershipChanged
          ? "فُصلت المجموعة. ستُعاد معالجة الرسائل إذا سبق تحليلها أو كان الاستخراج التلقائي مفعّلًا."
          : anyUndone
            ? "أُلغي هذا الرابط، لكن قد تبقى الرسائل ضمن الحزمة عبر روابط أخرى محفوظة."
            : "هذا الزوج محفوظ بالفعل كرسالتين منفصلتين.",
        tone: "success",
      });
    } catch (error) {
      if (anyUndone) {
        await invalidateAllWhatsAppCaches(groupJid, {
          includeSyncStatus: true,
          includeProducts: true,
        }).catch(() => undefined);
        if (session === groupMessagesSessionRef.current && groupJid) {
          await reloadLoadedGroupPagesInPlace(
            groupJid,
            pairs.flatMap((p) => [p.firstMessageId, p.secondMessageId]),
          ).catch(() => undefined);
        }
      }
      if (session !== groupMessagesSessionRef.current) return;
      showGroupMessagesFeedback(session, {
        title: "تعذّر إلغاء الربط",
        message: formatUserErrorMessage(error, "تعذّر إلغاء ارتباط الرسائل."),
        tone: "error",
      });
    } finally {
      setAssociationDecisionPending(null);
    }
  };

  const undoWhatsAppAssociation = async (
    firstMessageId: string,
    secondMessageId: string,
  ) =>
    undoWhatsAppAssociationPairs(
      [{ firstMessageId, secondMessageId }],
      `undo:${firstMessageId}:${secondMessageId}`,
    );

  const openGroupMessages = async (
    groupJid: string,
    groupName: string,
    initialFilter: GroupMessagesFilter = "all",
    initialViewMode?: WorkspaceViewMode,
  ) => {
    groupMessagesSessionRef.current += 1;
    groupMessagesQueryInitRef.current = false;
    setGroupMessagesData(null);
    setLoadedGroupMessages([]);
    setGroupMessagesSearch("");
    setDebouncedGroupSearch("");
    setRange({});
    setNewCount(0);
    setGroupMessagesError("");
    setGroupMessagesFilter(initialFilter);
    setWorkspaceViewMode(initialViewMode ?? initialFilter);
    setGroupMessagesSender("all");
    setGroupMessagesNotice(null);
    setActiveGroupJid(groupJid);
    setActiveGroupName(groupName);
    setGroupMessagesPage(1);
    setGroupMessagesOpen(true);
    const visit = lastVisit.current;
    lastVisit.current = null;
    if (
      visit &&
      visit.key === visitKey(groupJid) &&
      initialFilter === "all" &&
      Date.now() - visit.at < WHATSAPP_GROUP_MESSAGES_CACHE_STALE_MS
    ) {
      setRestoreOffset(visit.offset);
      scrollOffset.current = visit.offset;
      hitIds.current = new Set(visit.hits);
      setLoadedGroupMessages(visit.messages);
      setGroupMessagesData(visit.data);
      setGroupMessagesPage(visit.page);
      return;
    }
    setRestoreOffset(0);
    scrollOffset.current = 0;
    hitIds.current.clear();
    await loadGroupMessagesRef.current(groupJid, 1, {
      resetRange: true,
      q: "",
      filter: initialFilter,
      sender: "all",
    });
  };

  const openGroupMessagesRef = useRef(openGroupMessages);
  useEffect(() => {
    openGroupMessagesRef.current = openGroupMessages;
  });

  const openedReviewRequest = useRef<string | null>(null);
  useEffect(() => {
    if (
      !scopeReady ||
      isPublishingAccounts ||
      typeof reviewRequestId !== "string" ||
      typeof reviewGroupJid !== "string" ||
      !/^\d+(?:-\d+)?@g\.us$/.test(reviewGroupJid) ||
      openedReviewRequest.current === reviewRequestId
    )
      return;
    if (reviewMode === "link_reviews") {
      if (!syncStatusQuery.data && allSyncGroups.length === 0) return;
      openedReviewRequest.current = reviewRequestId;
      const groupName = allSyncGroups.find(
        (group) => group.groupJid === reviewGroupJid,
      )?.groupName;
      void openGroupMessagesRef.current(
        reviewGroupJid,
        groupName || "مجموعة واتساب",
        "all",
        "links_pending",
      );
      return;
    }
    openedReviewRequest.current = reviewRequestId;
    const groupName = allSyncGroups.find(
      (group) => group.groupJid === reviewGroupJid,
    )?.groupName;
    void openGroupMessagesRef.current(
      reviewGroupJid,
      groupName || "مجموعة واتساب",
      reviewGroupFilter === "issues" ? "issues" : "all",
    );
  }, [
    scopeReady,
    isPublishingAccounts,
    reviewGroupJid,
    reviewGroupFilter,
    reviewRequestId,
    reviewMode,
    allSyncGroups,
    syncStatusQuery.data,
  ]);

  // ─── Status helpers ──────────────────────────────────────────────────────────
  // The rules themselves — what "connected" means for each platform, and the words
  // for every state the server can report — live in `lib/sources-status.ts`, where
  // they are tested. These are the same closures bound to this screen's query.
  const isConnected = (key: SourceKey): boolean =>
    isSourceConnected(connections, key);

  const sourceStatus = (key: SourceKey): string =>
    sourceStatusFor(connections, key, {
      isLoading: connectionsQuery.isLoading,
    });

  // Secondary line shown under the source name: account identity or the
  // reason a connection needs attention. Keeps the status pill short.
  const sourceDetail = (key: SourceKey): string | null =>
    sourceDetailFor(connections, key, {
      isLoading: connectionsQuery.isLoading,
    });

  const handlePress = (key: SourceKey) => {
    if (connectionsQuery.isPending) return;
    if (key === "instagram") {
      if (connections?.instagram) {
        if (
          connections.instagram.authorizationStatus === "needs_reauthorization"
        ) {
          void connectMeta("instagram");
        } else {
          disconnectMeta("instagram", connections.instagram.accountName);
        }
      } else void connectMeta("instagram");
      return;
    }
    if (key === "facebook") {
      if (connections?.facebook) {
        if (
          connections.facebook.authorizationStatus === "needs_reauthorization"
        ) {
          void connectMeta("facebook");
        } else {
          disconnectMeta("facebook", connections.facebook.accountName);
        }
      } else void connectMeta("facebook");
      return;
    }
    if (key === "whatsapp") {
      if (connections?.whatsapp && isConnected("whatsapp")) openWhatsAppSetup();
      else connectWhatsApp();
      return;
    }
  };

  const handleSourceCardPress = (key: SourceKey) => {
    if (connectionsQuery.isPending) return;
    if (isConnected(key)) {
      router.push({
        pathname: "/account/[platform]",
        params: {
          platform: key,
          ...(includeWhatsApp ? { returnTo: "onboarding" } : {}),
        },
      });
      return;
    }
    handlePress(key);
  };

  const buttonLabel = (key: SourceKey): string => {
    if (busySources[key]) return "جارٍ الربط…";
    if (key === "whatsapp" && isConnected(key)) return "إكمال الإعداد";
    if (
      key === "whatsapp" &&
      connections?.whatsapp?.connectionState === "connecting"
    ) {
      return "متابعة الربط";
    }
    if (key === "whatsapp" && connections?.whatsapp) return "إعادة الربط";
    if (
      (key === "facebook" &&
        connections?.facebook?.authorizationStatus ===
          "needs_reauthorization") ||
      (key === "instagram" &&
        connections?.instagram?.authorizationStatus === "needs_reauthorization")
    ) {
      return "إعادة التفويض";
    }
    if (isConnected(key)) return "إلغاء الربط";
    if (key === "facebook") return "ربط صفحة فيسبوك";
    if (key === "instagram") return "ربط إنستغرام";
    return "ربط واتساب";
  };

  const connectActionsRef = useRef({
    connectMeta,
    connectWhatsApp,
    handlePress,
    isConnected,
  });
  useEffect(() => {
    connectActionsRef.current = {
      connectMeta,
      connectWhatsApp,
      handlePress,
      isConnected,
    };
  });

  useEffect(() => {
    if (
      typeof requestedConnect !== "string" ||
      !isSourceKey(requestedConnect) ||
      connectionsQuery.isLoading ||
      busySources[requestedConnect] ||
      autoConnectHandledRef.current ===
        `${requestedConnect}:${requestedReconnect ?? ""}`
    ) {
      return;
    }
    autoConnectHandledRef.current = `${requestedConnect}:${requestedReconnect ?? ""}`;
    const platform = requestedConnect;
    const actions = connectActionsRef.current;
    if (requestedReconnect === "true") {
      if (platform === "whatsapp") actions.connectWhatsApp();
      else void actions.connectMeta(platform);
      return;
    }
    if (actions.isConnected(platform)) {
      router.replace({
        pathname: "/account/[platform]",
        params: {
          platform,
          ...(includeWhatsApp ? { returnTo: "onboarding" } : {}),
        },
      });
    } else {
      actions.handlePress(platform);
    }
  }, [
    requestedConnect,
    requestedReconnect,
    connectionsQuery.isLoading,
    busySources,
    connections,
    includeWhatsApp,
  ]);

  const setupFooter =
    includeWhatsApp && isPublishingAccounts
      ? (() => {
          const advancePending =
            completeSocialSetup.isPending ||
            (progressSetup.isPending && progressSetup.variables === "advance");
          const skipPending =
            progressSetup.isPending && progressSetup.variables === "skip";
          const anyProgressPending =
            completeSocialSetup.isPending || progressSetup.isPending;
          const connectionMutating =
            disconnectingSource !== null ||
            Object.values(busySources).some(Boolean);
          const continueDisabled =
            !hasConnectedSocialAccount ||
            connectionsQuery.isError ||
            connectionsQuery.isPending ||
            onboardingPending ||
            onboardingFailed ||
            anyProgressPending ||
            connectionMutating;
          const skipDisabled =
            anyProgressPending ||
            onboardingPending ||
            onboardingFailed ||
            connectionMutating;
          const hintPalette =
            setupStatusCopy.tone === "ready"
              ? {
                  backgroundColor: colors.accent,
                  foregroundColor: colors.accentForeground,
                  icon: "check-circle" as const,
                }
              : setupStatusCopy.tone === "error"
                ? {
                    backgroundColor: colors.destructiveSoft,
                    foregroundColor: colors.destructive,
                    icon: "alert-circle" as const,
                  }
                : setupStatusCopy.tone === "attention"
                  ? {
                      backgroundColor: colors.warningSoft,
                      foregroundColor: colors.warning,
                      icon: "alert-circle" as const,
                    }
                  : {
                      backgroundColor: colors.secondary,
                      foregroundColor: colors.secondaryForeground,
                      icon: "info" as const,
                    };
          const primaryForeground = continueDisabled
            ? colors.disabledForeground
            : colors.primaryForeground;
          const secondaryForeground = skipDisabled
            ? colors.disabledForeground
            : colors.foreground;
          return (
            <View style={styles.setupFooter}>
              <View
                accessibilityLiveRegion="polite"
                style={[
                  styles.setupHint,
                  { backgroundColor: hintPalette.backgroundColor },
                ]}
              >
                {setupStatusCopy.tone === "loading" ? (
                  <ActivityIndicator
                    size="small"
                    color={hintPalette.foregroundColor}
                  />
                ) : (
                  <Icon
                    name={hintPalette.icon}
                    size={18}
                    color={hintPalette.foregroundColor}
                  />
                )}
                <Text
                  style={[
                    styles.setupHintText,
                    { color: hintPalette.foregroundColor },
                  ]}
                >
                  {setupStatusCopy.text}
                </Text>
              </View>
              {(completeSocialSetup.isError || progressSetup.isError) && (
                <Text
                  accessibilityRole="alert"
                  style={[
                    styles.error,
                    { color: colors.destructive, textAlign: "center" },
                  ]}
                >
                  تعذر حفظ حالة الإعداد. تحقق من اتصال الإنترنت ثم أعد المحاولة.
                </Text>
              )}
              {showContinueAction ? (
                <View style={styles.setupActionsRow}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      inOnboarding
                        ? "متابعة إلى الأتمتة والردود"
                        : "المتابعة إلى لوحة التحكم"
                    }
                    accessibilityState={{
                      disabled: continueDisabled,
                      busy: advancePending,
                    }}
                    disabled={continueDisabled}
                    onPress={() =>
                      inOnboarding
                        ? startProgress("advance")
                        : completeSocialSetup.mutate()
                    }
                    style={({ pressed }) => [
                      styles.setupPrimary,
                      styles.setupActionButton,
                      {
                        backgroundColor: continueDisabled
                          ? colors.disabled
                          : colors.primary,
                        opacity: !continueDisabled && pressed ? 0.9 : 1,
                      },
                    ]}
                  >
                    {advancePending ? (
                      <ActivityIndicator color={primaryForeground} />
                    ) : (
                      <>
                        <Text
                          style={[
                            styles.setupPrimaryText,
                            { color: primaryForeground },
                          ]}
                        >
                          متابعة
                        </Text>
                        <ArrowLeft size={19} color={primaryForeground} />
                      </>
                    )}
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      inOnboarding
                        ? "إكمال الإعداد لاحقًا والانتقال إلى لوحة التحكم"
                        : "العودة إلى لوحة التحكم"
                    }
                    accessibilityState={{
                      disabled: skipDisabled,
                      busy: skipPending,
                    }}
                    disabled={skipDisabled}
                    onPress={() =>
                      inOnboarding
                        ? startProgress("skip")
                        : router.replace("/(tabs)")
                    }
                    style={({ pressed }) => [
                      styles.setupSecondary,
                      styles.setupActionButton,
                      {
                        borderColor: colors.border,
                        backgroundColor: skipDisabled
                          ? colors.disabled
                          : colors.card,
                        opacity: !skipDisabled && pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    {skipPending ? (
                      <ActivityIndicator color={secondaryForeground} />
                    ) : (
                      <>
                        <Text
                          style={[
                            styles.setupSecondaryText,
                            { color: secondaryForeground },
                          ]}
                        >
                          {inOnboarding ? "إكمال لاحقًا" : "لوحة التحكم"}
                        </Text>
                        <ArrowLeft size={17} color={secondaryForeground} />
                      </>
                    )}
                  </Pressable>
                </View>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="العودة إلى لوحة التحكم"
                  accessibilityState={{
                    disabled: anyProgressPending || connectionMutating,
                  }}
                  disabled={anyProgressPending || connectionMutating}
                  onPress={() => router.replace("/(tabs)")}
                  style={({ pressed }) => [
                    styles.setupPrimary,
                    {
                      backgroundColor:
                        anyProgressPending || connectionMutating
                          ? colors.disabled
                          : colors.primary,
                      opacity: pressed ? 0.9 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.setupPrimaryText,
                      {
                        color:
                          anyProgressPending || connectionMutating
                            ? colors.disabledForeground
                            : colors.primaryForeground,
                      },
                    ]}
                  >
                    العودة إلى لوحة التحكم
                  </Text>
                  <ArrowLeft
                    size={18}
                    color={
                      anyProgressPending || connectionMutating
                        ? colors.disabledForeground
                        : colors.primaryForeground
                    }
                  />
                </Pressable>
              )}
            </View>
          );
        })()
      : null;

  return (
    <Page
      scrollRef={scrollRef}
      contentRef={contentRef}
      stickyFooter={setupFooter}
      contentMaxWidth={
        !isPublishingAccounts ? 680 : includeWhatsApp ? 600 : undefined
      }
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => void refreshSources()}
          tintColor={colors.primary}
          colors={[colors.primary]}
        />
      }
      bottomPadding={
        includeWhatsApp && isPublishingAccounts
          ? 32
          : socialSetupPending && !hasConnectedSocialAccount
            ? 24
            : undefined
      }
    >
      {includeWhatsApp && isPublishingAccounts ? (
        <View style={styles.setupHero}>
          <BrandMark height={28} />
          <OnboardingStepper activeIndex={1} />
          <Text
            accessibilityRole="header"
            style={[styles.setupHeroTitle, { color: colors.foreground }]}
          >
            ربط حساباتك
          </Text>
          <Text
            style={[
              styles.setupHeroSubtitle,
              { color: colors.mutedForeground },
            ]}
          >
            اربط حسابًا واحدًا على الأقل للبدء بالنشر والردود التلقائية، ويمكنك
            إضافة بقية المنصات في أي وقت.
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="السابق: النشاط التجاري"
            accessibilityState={{
              disabled:
                progressSetup.isPending || completeSocialSetup.isPending,
            }}
            disabled={progressSetup.isPending || completeSocialSetup.isPending}
            onPress={() =>
              router.replace({
                pathname: "/setup",
                params: { edit: "business" },
              })
            }
            style={({ pressed }) => [
              styles.setupBack,
              {
                borderColor: colors.border,
                backgroundColor: pressed ? colors.secondary : colors.card,
                opacity:
                  progressSetup.isPending || completeSocialSetup.isPending
                    ? 0.6
                    : 1,
              },
            ]}
          >
            <Icon name="chevron-right" size={16} color={colors.primary} />
            <Text style={[styles.setupBackText, { color: colors.primary }]}>
              السابق
            </Text>
          </Pressable>
        </View>
      ) : (
        <BrandHeader
          title={
            socialSetupPending && isPublishingAccounts
              ? "اربط حساباتك الاجتماعية مع MenaFlow"
              : isPublishingAccounts
                ? "حسابات النشر"
                : "مصادر البيانات"
          }
          back={
            back ??
            (returnTo === "settings"
              ? {
                  href: "/(tabs)/more/settings",
                  label: "العودة إلى الإعدادات",
                }
              : { href: "/(tabs)", label: "العودة إلى الرئيسية" })
          }
          subtitle={
            socialSetupPending && isPublishingAccounts
              ? "اختر منصة واحدة للبدء. يمكنك إضافة البقية لاحقًا."
              : isPublishingAccounts
                ? "اربط وأدر حسابات فيسبوك وإنستغرام المستخدمة للنشر."
                : "اربط واتساب لاستيراد رسائل المجموعات ومتابعة مزامنتها."
          }
        />
      )}

      {socialSetupPending && !(includeWhatsApp && isPublishingAccounts) && (
        <Panel
          style={[
            styles.setupRequirement,
            {
              backgroundColor: hasConnectedSocialAccount
                ? colors.accent
                : colors.card,
              borderColor: hasConnectedSocialAccount
                ? colors.primary
                : colors.border,
            },
          ]}
        >
          <View
            style={[
              styles.requirementIcon,
              { backgroundColor: colors.background },
            ]}
          >
            {connectionsQuery.isPending ? (
              <ActivityIndicator size="small" color={colors.primary} />
            ) : (
              <Icon
                name={hasConnectedSocialAccount ? "check-circle" : "link-2"}
                size={22}
                color={colors.primary}
              />
            )}
          </View>
          <View style={styles.requirementCopy}>
            <View style={styles.requirementTitleRow}>
              <Text
                style={[styles.requirementTitle, { color: colors.foreground }]}
              >
                {hasConnectedSocialAccount
                  ? `تم ربط ${eligibleSocialAccount?.platform} بنجاح`
                  : "خطوة مطلوبة لإكمال الإعداد"}
              </Text>
              <StatusPill
                label={
                  connectionsQuery.isPending
                    ? "جارٍ التحقق"
                    : hasConnectedSocialAccount
                      ? "جاهز للمتابعة"
                      : "مطلوب حساب واحد"
                }
                tone={hasConnectedSocialAccount ? "green" : "muted"}
              />
            </View>
            <Text
              style={[styles.requirementBody, { color: colors.foreground }]}
            >
              {connectionsQuery.isError
                ? "تعذر التحقق من الحسابات. أعد المحاولة."
                : eligibleSocialAccount
                  ? [eligibleSocialAccount.accountName, "جاهز للمتابعة."]
                      .filter(Boolean)
                      .join(" ")
                  : "اربط منصة واحدة؛ البقية اختيارية."}
            </Text>
            {socialSetupPending && isPublishingAccounts && (
              <>
                {(completeSocialSetup.isError || progressSetup.isError) && (
                  <Text
                    style={[
                      styles.error,
                      { color: colors.destructive, textAlign: "center" },
                    ]}
                  >
                    تعذر حفظ حالة الإعداد. تحقق من اتصال الإنترنت ثم أعد
                    المحاولة.
                  </Text>
                )}
                {hasConnectedSocialAccount && !connectionsQuery.isError && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{
                      busy:
                        completeSocialSetup.isPending ||
                        progressSetup.isPending,
                    }}
                    disabled={
                      completeSocialSetup.isPending || progressSetup.isPending
                    }
                    onPress={() =>
                      inOnboarding
                        ? startProgress("advance")
                        : completeSocialSetup.mutate()
                    }
                    style={[
                      styles.onboardingContinue,
                      {
                        backgroundColor: colors.primary,
                        alignSelf: "stretch",
                        marginTop: 6,
                        opacity: completeSocialSetup.isPending ? 0.7 : 1,
                      },
                    ]}
                  >
                    {completeSocialSetup.isPending ||
                    progressSetup.isPending ? (
                      <ActivityIndicator color={colors.primaryForeground} />
                    ) : (
                      <Text
                        style={[
                          styles.onboardingContinueText,
                          { color: colors.primaryForeground },
                        ]}
                      >
                        {inOnboarding ? "متابعة" : "المتابعة إلى لوحة التحكم"}
                      </Text>
                    )}
                  </Pressable>
                )}
              </>
            )}
            {!isPublishingAccounts && (
              <Pressable
                accessibilityRole="button"
                onPress={() =>
                  router.push(
                    includeWhatsApp
                      ? {
                          pathname: "/connect-accounts",
                          params: { view: "publishing" },
                        }
                      : "/(tabs)/more/accounts",
                  )
                }
                style={[
                  styles.onboardingContinue,
                  {
                    backgroundColor: colors.primary,
                    alignSelf: "flex-start",
                    marginTop: 12,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.onboardingContinueText,
                    { color: colors.primaryForeground },
                  ]}
                >
                  فتح حسابات النشر
                </Text>
              </Pressable>
            )}
          </View>
        </Panel>
      )}

      {onboardingFailed && (
        <Panel style={styles.onboardingActions}>
          <Text style={[styles.error, { color: colors.destructive }]}>
            تعذر التحقق من حالة الإعداد. أعد المحاولة قبل المتابعة.
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ busy: onboardingQuery.isFetching }}
            disabled={onboardingQuery.isFetching}
            onPress={() => void onboardingQuery.refetch()}
            style={[
              styles.onboardingContinue,
              {
                backgroundColor: colors.primary,
                opacity: onboardingQuery.isFetching ? 0.7 : 1,
              },
            ]}
          >
            <Text
              style={[
                styles.onboardingContinueText,
                { color: colors.primaryForeground },
              ]}
            >
              {onboardingQuery.isFetching ? "جارٍ التحقق…" : "إعادة المحاولة"}
            </Text>
          </Pressable>
        </Panel>
      )}

      {isPublishingAccounts ? (
        <SourcesConnectionsPanel
          compactLayout={compactLayout}
          onboarding={includeWhatsApp && isPublishingAccounts}
          showRefresh={!(includeWhatsApp && isPublishingAccounts)}
          sourceKeys={["facebook", "instagram", "whatsapp"]}
          refreshLabel="تحديث حالة الحسابات"
          isRefreshing={refreshing}
          isLoading={connectionsQuery.isPending}
          refreshNotice={refreshNotice}
          connections={connections}
          busySources={busySources}
          disconnectingSource={disconnectingSource}
          connectionError={
            connectionsQuery.isError
              ? formatUserErrorMessage(
                  connectionsQuery.error,
                  "تعذر تحميل حالة المصادر. تحقق من اتصالك وحاول التحديث.",
                )
              : null
          }
          isConnected={isConnected}
          sourceStatus={sourceStatus}
          sourceDetail={sourceDetail}
          buttonLabel={buttonLabel}
          onSourceCardPress={handleSourceCardPress}
          onSourceAction={handlePress}
          onOpenWhatsAppSetup={openWhatsAppSetup}
          onConnectWhatsApp={connectWhatsApp}
          onDisconnectWhatsApp={disconnectWhatsApp}
          onRefresh={() => void refreshSources()}
        />
      ) : null}

      {!isPublishingAccounts ? (
        connectionsQuery.isLoading && !connections ? (
          <Panel style={styles.syncEmptyPanel}>
            <View
              style={{ alignItems: "center", gap: 10, paddingVertical: 18 }}
            >
              <ActivityIndicator size="large" color={colors.primary} />
              <Text
                style={[
                  styles.requirementBody,
                  { color: colors.mutedForeground, textAlign: "center" },
                ]}
              >
                جارٍ التحقق من حالة ربط واتساب…
              </Text>
            </View>
          </Panel>
        ) : connectionsQuery.isError && !connections ? (
          <Panel style={styles.syncEmptyPanel}>
            <View style={styles.disconnectedTop}>
              <StatusPill label="تعذّر التحقق من الاتصال" tone="amber" />
            </View>
            <EmptyState
              icon="wifi-off"
              title="تعذّر تحميل حالة مصادر البيانات"
              body="لم نتمكن من الوصول إلى الخادم للتحقق من حالة ربط واتساب. حسابك وبياناتك لم تتغير — تحقق من الاتصال وأعد المحاولة."
            />
            <ActionButton
              label={refreshing ? "جارٍ إعادة المحاولة…" : "إعادة المحاولة"}
              icon="refresh-cw"
              disabled={refreshing}
              onPress={() => void refreshSources()}
            />
          </Panel>
        ) : connections?.whatsapp && isConnected("whatsapp") ? (
          <WhatsAppSyncStatusPanel
            accountName={
              connections.whatsapp.accountName ||
              connections.whatsapp.phoneNumber ||
              undefined
            }
            onScrollTo={scrollToSection}
            status={syncStatusQuery.data}
            lastUpdated={syncStatusQuery.dataUpdatedAt}
            connectionUnknown={connectionsQuery.isError}
            groups={allSyncGroups}
            hasGroups={hasSyncGroups}
            loading={syncStatusQuery.isLoading}
            hasError={syncStatusQuery.isError}
            autoSyncSaving={autoSyncSaving}
            syncing={syncInProgress}
            syncNotice={syncNotice}
            syncPreviousMessages={syncPreviousMessages}
            onSyncPreviousMessagesChange={(enabled) => {
              setSyncNotice(null);
              setSyncPreviousMessages(enabled);
            }}
            historyMessageLimit={historyMessageLimit}
            onHistoryMessageLimitChange={(value) => {
              setSyncNotice(null);
              setHistoryMessageLimit(value);
            }}
            onUpdateSetting={(setting, enabled) =>
              void updateSyncSetting(setting, enabled)
            }
            onManageGroups={openWhatsAppSetup}
            pendingLinkReviewCount={pendingLinkReviewCount}
            onOpenLinkReviews={(groupId) => openUnifiedLinkReviews(groupId)}
            onOpenConnectionSheet={() => {
              setConnectionChecked(false);
              setWhatsappConnectionSheetOpen(true);
            }}
            onRefresh={() => void refreshSources()}
            onOpenGroupMessages={(groupJid, groupName, initialFilter) =>
              void openGroupMessages(groupJid, groupName, initialFilter)
            }
            onRunSync={(groupJid) => void runWhatsAppSync(groupJid)}
            onRepairWebhook={() => void repairWhatsAppWebhook()}
            repairingWebhook={repairingWebhook}
          />
        ) : (
          <Panel style={styles.syncEmptyPanel}>
            <View style={styles.disconnectedTop}>
              <StatusPill
                label={
                  connections?.whatsapp?.connectionState === "connecting"
                    ? "بانتظار إكمال الربط"
                    : "واتساب غير متصل"
                }
                tone={
                  connections?.whatsapp?.connectionState === "connecting"
                    ? "amber"
                    : "red"
                }
              />
            </View>
            <EmptyState
              icon={
                !connections?.whatsapp ||
                connections.whatsapp.connectionState === "connecting"
                  ? "whatsapp"
                  : "wifi-off"
              }
              title={
                connections?.whatsapp?.connectionState === "connecting"
                  ? "أكمل ربط حساب واتساب"
                  : connections?.whatsapp
                    ? "انقطع اتصال واتساب"
                    : "اربط واتساب للبدء باستيراد المجموعات"
              }
              body={
                connections?.whatsapp?.connectionState === "connecting"
                  ? "لا يزال الربط بانتظار تأكيد الرمز من تطبيق واتساب على هاتفك."
                  : connections?.whatsapp
                    ? "أعد ربط واتساب لمتابعة مزامنة المجموعات والرسائل. جميع رسائلك المحفوظة سابقًا آمنة."
                    : "اربط حساب واتساب لاختيار المجموعات التجارية ومزامنة عروض المنتجات تلقائيًا."
              }
            />
            <ActionButton
              label={
                connections?.whatsapp?.connectionState === "connecting"
                  ? "متابعة ربط واتساب"
                  : connections?.whatsapp
                    ? "إعادة ربط واتساب"
                    : "ربط واتساب الآن"
              }
              icon="link"
              onPress={connectWhatsApp}
            />
            {connections?.whatsapp ? (
              <ActionButton
                label="فصل الحساب المحفوظ"
                secondary
                icon="log-out"
                onPress={disconnectWhatsApp}
              />
            ) : null}
          </Panel>
        )
      ) : null}

      <WhatsAppConnectionSheet
        visible={whatsappConnectionSheetOpen}
        accountName={
          connections?.whatsapp?.accountName ||
          connections?.whatsapp?.phoneNumber ||
          null
        }
        groupCount={
          syncStatusQuery.isSuccess ? allSyncGroups.length : undefined
        }
        connectionState={connections?.whatsapp?.connectionState}
        unavailable={connectionsQuery.isError}
        checking={refreshing}
        checked={connectionChecked}
        onCheckConnection={() => void checkWhatsAppConnection()}
        onReconnect={() => scheduleAfterConnectionSheetClose(connectWhatsApp)}
        onDisconnect={() =>
          scheduleAfterConnectionSheetClose(disconnectWhatsApp)
        }
        onClose={() => {
          setConnectionChecked(false);
          setWhatsappConnectionSheetOpen(false);
        }}
      />

      <WhatsAppPairingModal
        input={countryPickerOpen ? null : whatsappInput}
        phoneCountry={whatsappPhoneCountry}
        isExistingConnection={Boolean(connections?.whatsapp)}
        busy={Boolean(busySources.whatsapp)}
        error={whatsappError}
        pairingTimedOut={whatsappPairingTimedOut}
        formattedInternationalPhone={
          whatsappInput?.phoneNumber
            ? parseWhatsAppPhoneNumber(
                whatsappInput.phoneNumber,
                whatsappPhoneCountry,
              )?.formatInternational()
            : undefined
        }
        parsedCallingCode={(() => {
          const parsed = parseWhatsAppPhoneNumber(
            whatsappInput?.phoneNumber ?? "",
            whatsappPhoneCountry,
          );
          return parsed?.isValid()
            ? `+${parsed.countryCallingCode}`
            : undefined;
        })()}
        onChangeInput={(next) => {
          setWhatsappError("");
          setWhatsappInput(next);
        }}
        onOpenCountryPicker={() => setCountryPickerOpen(true)}
        onSubmit={(requestNewCode) => {
          setWhatsappError("");
          void submitWhatsAppConnection(requestNewCode);
        }}
        onCheckAgain={() => {
          setWhatsappError("");
          setWhatsappPairingTimedOut(false);
          setWhatsappPollingRestart((current) => current + 1);
        }}
        onClose={() => void cancelWhatsAppPairing()}
      />

      <CountryPickerModal
        visible={countryPickerOpen}
        selectedCountry={whatsappPhoneCountry}
        onSelectCountry={(country) => {
          setWhatsappError("");
          setWhatsappPhoneCountry(country);
        }}
        onClose={() => setCountryPickerOpen(false)}
      />

      <WhatsAppGroupsManagerModal
        visible={whatsappSetupOpen}
        savedGroups={groupSelectionsQuery.data?.groups ?? []}
        selectionsLoading={groupSelectionsQuery.isLoading}
        selectionsError={
          groupSelectionsQuery.isError
            ? formatUserErrorMessage(
                groupSelectionsQuery.error,
                "تعذّر تحميل المجموعات المحفوظة.",
              )
            : undefined
        }
        directoryData={groupsQuery.data}
        directoryLoading={groupsQuery.isLoading}
        directoryFetching={groupsQuery.isFetching}
        directoryError={
          groupsQuery.isError
            ? formatUserErrorMessage(
                groupsQuery.error,
                "تعذّر جلب قائمة المجموعات من واتساب.",
              )
            : undefined
        }
        saving={Boolean(busySources.whatsapp)}
        saveError={whatsappSetupError || undefined}
        onRefreshDirectory={() => {
          setGroupsFetchEnabled(true);
          void groupsQuery.refetch();
        }}
        onRetrySelections={() => void groupSelectionsQuery.refetch()}
        onSave={saveManagedWhatsAppGroups}
        onClose={() => setWhatsappSetupOpen(false)}
      />

      <WhatsAppGroupWorkspaceModal
        syncPolicy={syncStatusQuery.data}
        visible={groupMessagesOpen}
        instanceName={connections?.whatsapp?.instanceName ?? null}
        groupJid={activeGroupJid}
        groupName={activeGroupName}
        availableGroups={allSyncGroups.map((g) => ({
          groupId: g.groupId,
          groupJid: g.groupJid,
          groupName: g.groupName,
          savedMessageCount: g.savedMessageCount,
          actionableMessageCount: g.actionableMessageCount ?? 0,
          status: g.status,
          importedCount: g.importedCount,
          startedAt: g.startedAt,
          linkAutomation: g.linkAutomation,
          productAutoExtract: g.productAutoExtract,
        }))}
        onSelectGroup={(nextGroup) => {
          const nextMode =
            workspaceViewMode === "links_pending" ||
            workspaceViewMode === "links_accepted" ||
            workspaceViewMode === "links_dismissed"
              ? workspaceViewMode
              : groupMessagesFilter;
          void openGroupMessages(
            nextGroup.groupJid,
            nextGroup.groupName,
            groupMessagesFilter,
            nextMode,
          );
        }}
        onSelectAllGroups={() => {
          openUnifiedLinkReviews(null);
        }}
        viewMode={workspaceViewMode}
        messageMode={groupMessagesFilter}
        onViewModeChange={(nextMode) => {
          setWorkspaceViewMode(nextMode);
          if (
            nextMode !== "links_pending" &&
            nextMode !== "links_accepted" &&
            nextMode !== "links_dismissed"
          ) {
            setGroupMessagesFilter(nextMode);
          }
        }}
        range={range}
        onRangeChange={setRange}
        hitCount={hitIds.current.size}
        newCount={newCount}
        restoreOffset={restoreOffset}
        onOffset={(y) => {
          scrollOffset.current = y;
        }}
        onLatest={() => {
          if (!activeGroupJid) return;
          setRestoreOffset(0);
          scrollOffset.current = 0;
          void loadGroupMessages(activeGroupJid, 1, { replaceCached: true });
        }}
        onResync={
          activeGroupJid && !syncInProgress
            ? () =>
                void runWhatsAppSync(activeGroupJid, { inMessagesModal: true })
            : undefined
        }
        onShowQuota={async () => {
          if (!scopeReady || !activeWorkspaceId) return;
          const session = groupMessagesSessionRef.current;
          try {
            const subscription = await getSubscription({
              headers: { "x-workspace-id": activeWorkspaceId },
            });
            if (session !== groupMessagesSessionRef.current) return;
            const ai = subscription.usage.aiBreakdown;
            AppAlert.alert(
              "حصة الذكاء الاصطناعي",
              [
                `الاستخدام المشترك: ${subscription.usage.aiGenerations} عملية`,
                ai &&
                  (isUnlimitedPlanLimit(ai.visionLimit)
                    ? `المتبقي: غير محدود · ربط الصور: ${ai.visionGrouping} · بلا حد`
                    : `المتبقي: ${ai.remaining} · ربط الصور: ${ai.visionGrouping} من ${ai.visionLimit}`),
                subscription.periodEnd &&
                  `التجدد: ${new Date(subscription.periodEnd).toLocaleDateString("ar", { timeZone: "UTC" })} (UTC)`,
              ]
                .filter(Boolean)
                .join("\n"),
            );
          } catch {
            if (session === groupMessagesSessionRef.current) {
              AppAlert.alert("تعذّر عرض الحصة", "تحقّق من الاتصال وحاول مجددًا.");
            }
          }
        }}
        onImport={
          groupMessagesData?.historyImportAvailable &&
          activeGroupJid &&
          !syncInProgress
            ? (archive) =>
                void runWhatsAppSync(activeGroupJid, {
                  inMessagesModal: true,
                  archive,
                })
            : undefined
        }
        onCancelSync={async () => {
          const run = allSyncGroups.find((g) => g.groupJid === activeGroupJid);
          if (!run?.groupId || !run.startedAt || run.status !== "running")
            return;
          const session = groupMessagesSessionRef.current;
          try {
            await cancelWhatsAppGroupSync({
              groupId: run.groupId,
              startedAt: run.startedAt,
            });
            if (session === groupMessagesSessionRef.current)
              setGroupMessagesNotice({
                id: Date.now(),
                tone: "info",
                message: "طُلب إيقاف المزامنة.",
              });
          } catch {
            if (session === groupMessagesSessionRef.current)
              setGroupMessagesNotice({
                id: Date.now(),
                tone: "warning",
                message: "تعذّر إيقاف المزامنة. تحقّق من حالتها.",
              });
          }
          void syncStatusQuery.refetch();
        }}
        messages={loadedGroupMessages}
        loading={groupMessagesLoading}
        loadingMore={groupMessagesLoadingMore}
        refreshing={groupMessagesSilentRefreshing}
        syncRunning={activeGroupIsSyncing || syncingWhatsApp}
        error={groupMessagesError || null}
        total={groupMessagesData?.totalCount ?? loadedGroupMessages.length}
        allTotal={
          activeGroupJid
            ? allSyncGroups.find((g) => g.groupJid === activeGroupJid)
                ?.savedMessageCount
            : undefined
        }
        actionableTotal={
          activeGroupJid
            ? allSyncGroups.find((g) => g.groupJid === activeGroupJid)
                ?.actionableMessageCount
            : undefined
        }
        pendingLinkReviewCount={pendingLinkReviewCount}
        page={groupMessagesPage}
        hasMore={Boolean(groupMessagesData?.hasNextPage)}
        search={groupMessagesSearch}
        onSearchChange={setGroupMessagesSearch}
        senderFilter={groupMessagesSender}
        onSenderFilterChange={setGroupMessagesSender}
        notice={groupMessagesNotice}
        onDismissNotice={() => setGroupMessagesNotice(null)}
        onClose={closeGroupMessages}
        onRefresh={() => {
          if (!activeGroupJid) return;
          if (groupMessagesError || !loadedGroupMessages.length) {
            void loadGroupMessages(activeGroupJid, 1, { replaceCached: true });
          } else void reloadLoadedGroupPagesInPlace(activeGroupJid);
        }}
        onLoadMore={() => {
          if (
            !activeGroupJid ||
            groupMessagesLoading ||
            groupMessagesLoadingMore ||
            !groupMessagesData?.hasNextPage
          )
            return;
          void loadGroupMessages(activeGroupJid, (groupMessagesPage || 1) + 1, {
            append: true,
          });
        }}
        convertingMessageIds={convertingWhatsAppGroups}
        batchConverting={batchConvertingWhatsApp}
        associationDecisionPending={associationDecisionPending}
        onAddToProductReview={(messageId) =>
          void addWhatsAppGroupToProductReview(messageId)
        }
        onBatchAddToProductReview={batchAddWhatsAppGroupsToProductReview}
        onOpenLinkedProducts={(messageId) => openProductsForMessage(messageId)}
        onUndoAssociation={(firstMessageId, secondMessageId) =>
          undoWhatsAppAssociation(firstMessageId, secondMessageId)
        }
        onUndoAssociationPairs={(pairs, actionKey) =>
          undoWhatsAppAssociationPairs(pairs, actionKey)
        }
        onWorkflowMutated={async (options) => {
          await invalidateAllWhatsAppCaches(activeGroupJid, {
            includeSenders: options?.includeSenders,
            includeSyncStatus: options?.includeSyncStatus ?? true,
            includeProducts: options?.includeProducts ?? true,
          });
          if (options?.reloadMessages && activeGroupJid) {
            await reloadLoadedGroupPagesInPlace(
              activeGroupJid,
              options.changedIds,
            );
          }
          if (options?.notice) {
            setGroupMessagesNotice(options.notice);
          }
        }}
      />

      <DisconnectConfirmModal
        dialog={disconnectDialog}
        hasInstagramConnected={Boolean(connections?.instagram)}
        onConfirm={() => void confirmDisconnect()}
        onClose={() => {
          if (disconnectDialog?.status !== "pending") setDisconnectDialog(null);
        }}
      />
    </Page>
  );
}

const styles = StyleSheet.create({
  setupRequirement: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    borderWidth: 1,
    padding: 16,
  },
  requirementIcon: {
    width: 42,
    height: 42,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  requirementCopy: { flex: 1, alignItems: "flex-start", gap: 7 },
  requirementTitleRow: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: 8,
  },
  requirementTitle: { fontSize: 14, fontWeight: "800", textAlign: "right" },
  requirementBody: {
    width: "100%",
    fontSize: 14,
    lineHeight: 22,
    fontWeight: "700",
    textAlign: "right",
  },
  syncEmptyPanel: { gap: 12, alignItems: "stretch" },
  disconnectedTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  setupHero: { alignItems: "center", gap: 10 },
  setupHeroTitle: { fontSize: 26, fontWeight: "800", textAlign: "center" },
  setupHeroSubtitle: {
    fontSize: 15,
    lineHeight: 24,
    textAlign: "center",
    maxWidth: 400,
  },
  setupBack: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderWidth: 1,
    borderRadius: 999,
    marginTop: 2,
  },
  setupBackText: { fontSize: 14, fontWeight: "800" },
  setupFooter: { gap: 8 },
  setupActionsRow: { flexDirection: "row", gap: 8 },
  setupActionButton: { flex: 1, minWidth: 0, minHeight: 50 },
  setupHint: {
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  setupHintText: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "700",
    textAlign: "right",
    flexShrink: 1,
  },
  setupPrimary: {
    minHeight: 54,
    borderRadius: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  setupPrimaryText: { fontSize: 17, fontWeight: "800" },
  setupSecondary: {
    minHeight: 52,
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  setupSecondaryText: { fontSize: 15, fontWeight: "800" },
  onboardingActions: { alignItems: "stretch", gap: 12, paddingTop: 2 },
  onboardingContinue: {
    minHeight: 48,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  onboardingContinueText: { fontSize: 14, fontWeight: "800" },
  error: { fontSize: 14, lineHeight: 20, textAlign: "right" },
});
