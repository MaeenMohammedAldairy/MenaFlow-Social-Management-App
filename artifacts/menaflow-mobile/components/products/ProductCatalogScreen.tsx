import {
  catalogCardCompletion,
  type CatalogCompletionField,
} from "@/lib/catalog-card";
import { styles } from "@/components/products/product-catalog-styles";
import { useWorkspace } from "@/context/WorkspaceContext";
import {
  ChangeProposalList,
  extractionStatusLabel,
  ProductBulkApproveBar,
  ProductExtractionCard,
  ProductRefreshNotice,
  ProductReviewSummaryCard,
  type ExtractionQuickAnswers,
} from "@/components/products/ProductExtractionReviewParts";
import { ProductExtractionQueueStrip } from "@/components/products/ProductExtractionQueueStrip";
import { ProductQualityPanel } from "@/components/products/ProductQualityPanel";
import { DropdownField, Field } from "@/components/products/ProductFormFields";
import {
  CatalogTabs,
  ExtractionFilterTabs,
  ProductMediaThumbnail,
  extractionFilterDefinitions,
  productPublicationDisabledReason,
  type CatalogTabId,
  type ExtractionFilterId,
} from "@/components/products/ProductCatalogTabs";
import {
  ProductCard,
  ProductPublicationStatus,
} from "@/components/products/ProductCatalogCard";
import { ProductCandidatePostsPanel } from "@/components/products/ProductCandidatePostsPanel";
import { productRequestGroupIds } from "@/lib/product-request-navigation";
import { toggleSelectedId, toggleVisibleIds } from "@/lib/product-selection";
import { formatUserErrorMessage } from "@/lib/user-error-message";
import {
  buildProductsCsv,
  formatProductShareText,
} from "@/lib/product-share-export";
import { deliverCsvExport, shareTextContent } from "@/lib/export-delivery";
import React, {
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { reviewSourcePreviews } from "@/lib/product-review-editor-media";
import { setPriceLabelPreference } from "@/lib/product-review-price-labels";
import {
  readPriceLabelPreferences,
  writePriceLabelPreferences,
} from "@/lib/product-review-price-preference";
import { productComparisonLabel } from "@/lib/product-comparison";
import { bulkApprovableProductSuggestions } from "@/lib/product-review-editor-price";
import { randomUUID } from "expo-crypto";
import {
  FlatList,
  Pressable,
  Platform,
  RefreshControl,
  ScrollView,
  View,
} from "react-native";
import { AppAlert as Alert, showAppNotice } from "@/components/AppFeedback";
import { useAuth } from "@clerk/expo";
import {
  ApiError,
  getGetSocialConnectionsQueryKey,
  getSocialAccountDetails,
  getSocialConnections,
  updateWorkspaceCurrent,
  type AccountPlatform,
  type SocialAccountPost,
} from "@workspace/api-client-react";
import { CountryPickerModal } from "@/components/sources/CountryPickerModal";
import type { CountryCode } from "libphonenumber-js";
import { router, useIsFocused, useLocalSearchParams } from "expo-router";
import {
  useInfiniteQuery,
  useIsFetching,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { isLocalAuthDisabled } from "@/constants/auth";
import { MenaFlowEvent } from "@/lib/analytics";
import { trackReviewEvent } from "@/lib/analytics-client";
import { POLL_LIST_MS } from "@/lib/poll-intervals";
import { comparableOffers, productExtractionReprocessNotice } from "@/lib/product-extraction-card-copy";
import {
  CairoText as Text,
  CairoTextInput,
} from "@/components/CairoTypography";
import { Skeleton } from "@/components/Skeleton";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import {
  ActionButton,
  BrandHeader,
  EmptyState,
  Page,
  Panel,
} from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import { ProductCsvImportModal } from "@/components/products/ProductCsvImportModal";
import { ProductPublishDialog } from "@/components/products/ProductPublishDialog";
import { useProductPublishWorkflow } from "@/hooks/use-product-publish-workflow";
import {
  arabicCountPhrase,
  formatArabicDateTime,
  formatArabicNumber,
  normalizeArabicDigits,
} from "@/lib/formatting";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  createCatalogProduct,
  createExtractionProductDraft,
  dismissProductExtraction,
  extractScannedPostProduct,
  getProductCatalog,
  getWhatsAppProductExtractions,
  importProductCandidate,
  reviewProductExtraction,
  setSupplierPreferredPriceLabel,
  proposeProductUpdate,
  mergeProductExtraction,
  reprocessProductExtraction,
  splitWhatsAppBundleMembers,
  restoreProductExtraction,
  decideProductChangeProposal,
  getProductChangeProposals,
  type ProductChangeProposal,
  PRODUCT_EXTRACTION_PAGE_SIZE,
  emptyProductExtractionPagination,
  emptyProductExtractionSuggestionCounts,
  type CatalogProduct,
  type ProductExtractionQueueCounts,
  type ProductExtractionSuggestion,
  type ProductExtractionReviewInputField,
} from "@/lib/product-catalog-api";
import {
  draftFromExtraction,
  emptyDraft,
  type ProductDraft,
} from "@/hooks/use-product-editor-workflow";
import {
  applyExtractionCardAnswers,
  canWriteProducts,
  type ProductEditField,
} from "@/lib/product-editor";
import { stageProductEditorSeed } from "@/lib/product-editor-handoff";
import { ConnectedAccountsScanPanel } from "@/components/products/ConnectedAccountsScanPanel";
import {
  MAX_SELECTED_PRODUCTS,
  NOT_PRODUCT_FILTER_NOTE,
  catalogDraftFromSuggestion,
  catalogLoadErrorMessage,
  senderRoleLabels,
} from "@/components/products/product-catalog-helpers";

/**
 * How many review rows one bulk action may carry.
 *
 * The catalog caps selection at `MAX_SELECTED_PRODUCTS` for the same reason: the
 * bulk path fires one request per row (dismiss, reprocess), so a selection that
 * runs to the hundreds is a burst, not a feature.
 */
const REVIEW_SELECTION_LIMIT = 25;

export default function ProductCatalogScreen({
  reviewScreen = false,
}: {
  reviewScreen?: boolean;
}) {
  if (isLocalAuthDisabled)
    return <ProductCatalogContent userId={null} reviewScreen={reviewScreen} />;
  return <AuthenticatedProductCatalog reviewScreen={reviewScreen} />;
}

function AuthenticatedProductCatalog({
  reviewScreen,
}: {
  reviewScreen: boolean;
}) {
  const { userId } = useAuth();
  return (
    <ProductCatalogContent
      userId={userId ?? null}
      reviewScreen={reviewScreen}
    />
  );
}

/** Open questions on one row, for «الأكثر أسئلة» sorting. */
function reviewBlockingCount(item: ProductExtractionSuggestion) {
  return (item.reviewReasons ?? []).filter((reason) => reason.blocking).length;
}

function ProductCatalogContent({
  userId,
  reviewScreen,
}: {
  userId: string | null;
  reviewScreen: boolean;
}) {
  const { workspaces, activeWorkspaceId, scopeReady } = useWorkspace();
  const activeWorkspaceRole = workspaces.find(
    (workspace) => workspace.id === activeWorkspaceId,
  )?.role;
  const mayWriteProducts = canWriteProducts(
    activeWorkspaceRole,
    isLocalAuthDisabled,
  );
  const colors = useColors();
  const isFocused = useIsFocused();
  const {
    returnTo,
    tab,
    sourceMessageId,
    groupSourceMessageIds,
    filter,
    proposalStatus,
    reviewRequestId,
    editProductId,
    editProductField,
  } = useLocalSearchParams<{
    returnTo?: string;
    tab?: string;
    sourceMessageId?: string;
    groupSourceMessageIds?: string;
    filter?: string;
    proposalStatus?: string;
    reviewRequestId?: string;
    /** Legacy edit deep link: redirected to `/product/[id]?edit=1`. */
    editProductId?: string;
    editProductField?: string;
  }>();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<CatalogTabId>(() =>
    reviewScreen ? "extractions" : "all",
  );
  const [preferredPrices, setPreferredPrices] = useState<Record<string, string>>({});
  /*
   * «اعرض «شمال» أولًا لهذا المتجر» used to be state in this component: it died
   * on reload, so the card had to apologise with «مؤقتًا». It is now read once
   * from the device and written back on every change.
   */
  const reviewListRef = useRef<FlatList<ProductExtractionSuggestion> | null>(
    null,
  );
  const pricePreferencesHydrated = useRef(false);
  useEffect(() => {
    let cancelled = false;
    void readPriceLabelPreferences().then((stored) => {
      if (cancelled) return;
      pricePreferencesHydrated.current = true;
      setPreferredPrices((previous) => ({ ...stored, ...previous }));
    });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    // Writing before the read lands would erase what is on the device.
    if (!pricePreferencesHydrated.current) return;
    void writePriceLabelPreferences(preferredPrices);
  }, [preferredPrices]);
  const [productSearch, setProductSearch] = useState("");
  const [selectedProductIds, setSelectedProductIds] = useState<Set<string>>(
    new Set(),
  );
  const [productSelectionMode, setProductSelectionMode] = useState(false);
  const [csvImportVisible, setCsvImportVisible] = useState(false);
  const [error, setError] = useState("");
  const publishWorkflow = useProductPublishWorkflow({
    userId,
    workspaceId: activeWorkspaceId,
    scopeReady,
    restoreLastPublication: true,
    onError: setError,
    onPublished: () => {
      setProductSelectionMode(false);
      setError("");
    },
    onClose: ({ published }) => {
      // Only a batch that actually reached the queue consumes the selection:
      // backing out of the review must leave it intact for the next open.
      if (published) setSelectedProductIds(new Set());
    },
  });
  const { publication, retryPublication } = publishWorkflow;
  const [analysisSummary, setAnalysisSummary] = useState("");
  const [reviewToolsOpen, setReviewToolsOpen] = useState(false);
  /*
   * Diagnostics are one collapsed line by default.
   *
   * The queue strip and the seven-day quality board used to render above the
   * list unconditionally — and in production the strip is never empty (104 jobs
   * waiting for an association, 141 failed), so the first card started below the
   * fold on a phone. Both still exist; they are opened, not imposed.
   */
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [senderFiltersOpen, setSenderFiltersOpen] = useState(false);
  const [catalogToolsOpen, setCatalogToolsOpen] = useState(false);
  const [scanPanelOpen, setScanPanelOpen] = useState(false);
  const [selectedScanPlatform, setSelectedScanPlatform] =
    useState<AccountPlatform | null>(null);
  const [selectedScanOperation, setSelectedScanOperation] = useState<
    "messages" | "posts" | null
  >(null);
  const [scannedPosts, setScannedPosts] = useState<SocialAccountPost[]>([]);
  const requestGroupIds = productRequestGroupIds(groupSourceMessageIds);
  const [groupSelection, setGroupSelection] = useState<{
    request: string;
    index: number;
  } | null>(null);
  const groupIndex =
    groupSelection?.request === groupSourceMessageIds
      ? (groupSelection?.index ?? 0)
      : 0;
  const targetedSourceMessageId =
    requestGroupIds[groupIndex] ?? (sourceMessageId?.trim() || null);
  const [requestPanelClosed, setRequestPanelClosed] = useState(false);
  const [requestDetailId, setRequestDetailId] = useState<string | null>(null);
  useEffect(() => {
    setRequestPanelClosed(false);
    setGroupSelection(null);
  }, [sourceMessageId, groupSourceMessageIds, reviewRequestId]);
  useEffect(
    () => setRequestDetailId(null),
    [targetedSourceMessageId, reviewRequestId],
  );
  // Preserve old links without maintaining a second review surface.
  useEffect(() => {
    if (!reviewScreen && tab === "extractions") {
      router.replace({
        pathname: "/product-review",
        params: {
          ...(sourceMessageId ? { sourceMessageId } : {}),
          ...(groupSourceMessageIds ? { groupSourceMessageIds } : {}),
          ...(filter ? { filter } : {}),
          ...(proposalStatus ? { proposalStatus } : {}),
          ...(reviewRequestId ? { reviewRequestId } : {}),
        },
      });
    }
  }, [
    reviewScreen,
    tab,
    sourceMessageId,
    groupSourceMessageIds,
    filter,
    proposalStatus,
    reviewRequestId,
  ]);
  const catalogKey = [
    "product-catalog",
    userId ?? "local",
    activeTab,
    activeWorkspaceId,
  ] as const;
  const [extractionFilter, setExtractionFilter] = useState<ExtractionFilterId>(
    () => {
      const requested = filter as ExtractionFilterId | undefined;
      return extractionFilterDefinitions.some((item) => item.id === requested)
        ? (requested as ExtractionFilterId)
        : "pending";
    },
  );
  useEffect(() => {
    if (!reviewScreen) return;
    const requested = filter as ExtractionFilterId | undefined;
    setExtractionFilter(
      extractionFilterDefinitions.some((item) => item.id === requested)
        ? requested!
        : "pending",
    );
    setSenderRoleFilter("all");
    setSelectedSuggestionIds(new Set());
  }, [
    reviewScreen,
    filter,
    sourceMessageId,
    groupSourceMessageIds,
    reviewRequestId,
  ]);
  const [senderRoleFilter, setSenderRoleFilter] = useState<
    "all" | "merchant" | "customer" | "unknown"
  >("all");
  const [missingPriceOnly, setMissingPriceOnly] = useState(false);
  /*
   * Finding one row in 285.
   *
   * The list is paged (50 at a time) and the server has no text search, so this
   * filters what is loaded and says so. A merchant looking for «الخلاط» on page
   * one finds it; the counter next to the box keeps the claim honest instead of
   * implying a search of the whole queue.
   */
  const [reviewSearch, setReviewSearch] = useState("");
  const deferredReviewSearch = useDeferredValue(
    reviewSearch.trim().toLocaleLowerCase("ar"),
  );
  const [reviewSort, setReviewSort] = useState<
    "newest" | "oldest" | "blocking"
  >("newest");
  const [reviewTodayOnly, setReviewTodayOnly] = useState(false);

  /*
   * The dismissed tab's own total, kept after the tab is left so its badge stops
   * being blank forever. Nothing else reports it: the server's suggestion counts
   * exclude dismissed rows on purpose.
   */
  const [dismissedTotal, setDismissedTotal] = useState<number | null>(null);
  const [selectedSuggestionIds, setSelectedSuggestionIds] = useState<
    Set<string>
  >(new Set());
  const [bulkApprovingReady, setBulkApprovingReady] = useState(false);
  const [bulkApproveProgress, setBulkApproveProgress] = useState({
    done: 0,
    total: 0,
  });
  const [reviewSelectionMode, setReviewSelectionMode] = useState(false);
  const [expandedReviewId, setExpandedReviewId] = useState<string | null>(null);
  useEffect(() => {
    setExpandedReviewId(null);
    setReviewSelectionMode(false);
    setSelectedSuggestionIds(new Set());
  }, [extractionFilter, senderRoleFilter, missingPriceOnly]);
  const [countryPickerOpen, setCountryPickerOpen] = useState(false);
  const saveWorkspaceCountry = useMutation({
    mutationFn: (country: CountryCode) =>
      updateWorkspaceCurrent({ country }, { timeoutMs: 15000 }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["workspace-list"] }),
        queryClient.invalidateQueries({
          queryKey: ["whatsapp-product-extractions"],
        }),
      ]);
      showAppNotice({
        title: "تم حفظ دولة المتجر",
        message: "ستُعتمد عملة دولتك تلقائيًا في التحليلات القادمة.",
        tone: "success",
      });
    },
    onError: () => {
      showAppNotice({
        title: "تعذر حفظ دولة المتجر",
        message: "تحقق من اتصالك ثم حاول مرة أخرى.",
        tone: "error",
      });
    },
  });
  const extractionFilterDefinition =
    extractionFilterDefinitions.find(
      (filter) => filter.id === extractionFilter,
    ) ?? extractionFilterDefinitions[0];
  const extractionsKey = [
    "whatsapp-product-extractions",
    userId ?? "local",
    extractionFilter,
    senderRoleFilter,
    missingPriceOnly ? "missing-price" : "any-price",
    activeWorkspaceId,
  ] as const;
  const catalog = useQuery({
    queryKey: catalogKey,
    queryFn: () => getProductCatalog(activeTab === "archived"),
    enabled:
      isFocused && scopeReady && (isLocalAuthDisabled || Boolean(userId)),
    retry: false,
    staleTime: 60_000,
  });
  const reviewBadge = useQuery({
    queryKey: ["product-review-badge", userId ?? "local", activeWorkspaceId],
    queryFn: () => getWhatsAppProductExtractions({ limit: 1 }),
    enabled:
      isFocused &&
      !reviewScreen &&
      scopeReady &&
      (isLocalAuthDisabled || Boolean(userId)),
    retry: false,
    refetchInterval: POLL_LIST_MS,
  });
  const badgeCounts = reviewBadge.data?.suggestionCounts;
  const badgeCount = badgeCounts
    ? badgeCounts.pendingProductReview +
      badgeCounts.possibleDuplicate +
      badgeCounts.updateProposed
    : null;
  const candidateFetchCount = useIsFetching({
    queryKey: ["product-post-candidates", userId ?? "local"],
  });
  // Paged on the server. `getNextPageParam` returns `undefined` once the last
  // page has been read, which is what stops the "load more" button appearing.
  const extractions = useInfiniteQuery({
    queryKey: extractionsKey,
    queryFn: ({ pageParam }) =>
      getWhatsAppProductExtractions({
        ...extractionFilterDefinition.query,
        ...(senderRoleFilter !== "all" ? { senderRole: senderRoleFilter } : {}),
        ...(missingPriceOnly ? { price: "missing" as const } : {}),
        limit: PRODUCT_EXTRACTION_PAGE_SIZE,
        offset: pageParam,
      }),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.pagination.nextOffset ?? undefined,
    enabled:
      isFocused &&
      activeTab === "extractions" &&
      scopeReady &&
      (isLocalAuthDisabled || Boolean(userId)),
    retry: false,
    refetchInterval: POLL_LIST_MS,
  });
  const targetedExtraction = useQuery({
    queryKey: [
      ...extractionsKey.slice(0, 2),
      "source",
      targetedSourceMessageId,
      activeWorkspaceId,
    ],
    queryFn: () =>
      getWhatsAppProductExtractions({
        sourceMessageId: targetedSourceMessageId!,
      }),
    enabled:
      isFocused &&
      activeTab === "extractions" &&
      !requestPanelClosed &&
      scopeReady &&
      Boolean(targetedSourceMessageId) &&
      (isLocalAuthDisabled || Boolean(userId)),
    retry: false,
    refetchInterval: (query) => {
      const job = query.state.data?.sourceJob;
      return job?.status && job.status !== "failed" ? POLL_LIST_MS : false;
    },
  });
  const connections = useQuery({
    queryKey: [
      ...getGetSocialConnectionsQueryKey(),
      userId ?? "local",
    ] as const,
    queryFn: getSocialConnections,
    enabled:
      isFocused &&
      activeTab === "extractions" &&
      scanPanelOpen &&
      (isLocalAuthDisabled || Boolean(userId)),
    retry: false,
  });
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["product-catalog", userId ?? "local"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["product-post-candidates", userId ?? "local"],
      }),
      queryClient.invalidateQueries({ queryKey: ["product-review-badge"] }),
      queryClient.invalidateQueries({ queryKey: extractionsKey.slice(0, 2) }),
      queryClient.invalidateQueries({
        queryKey: ["product-change-proposals", userId ?? "local"],
      }),
      queryClient.invalidateQueries({
        queryKey: ["product-extraction-metrics", userId ?? "local"],
      }),
    ]);
  };
  const requireProductWrite = () => {
    if (mayWriteProducts) return true;
    setError(
      "الإضافة والتعديل والاعتماد متاحة لمالك مساحة العمل والمشرفين فقط.",
    );
    return false;
  };
  const openManualProductCreate = () => {
    if (!requireProductWrite()) return;
    setError("");
    router.push("/product/new");
  };
  const openSeededProductCreate = (
    seed: Parameters<typeof stageProductEditorSeed>[0],
  ) => {
    if (!requireProductWrite()) return;
    const token = stageProductEditorSeed(seed);
    setError("");
    router.push({ pathname: "/product/new", params: { seed: token } });
  };
  const openProductWorkspace = (
    productId: string,
    field: ProductEditField | null = null,
  ) => {
    setError("");
    router.push({
      pathname: "/product/[id]",
      params: {
        id: productId,
        ...(mayWriteProducts ? { edit: "1" } : {}),
        ...(mayWriteProducts && field ? { field } : {}),
        // Tell the workspace it was opened from the queue, so saving returns
        // to the card that asked for the edit instead of the catalog.
        ...(reviewScreen ? { from: "review" } : {}),
      },
    });
  };
  /**
   * A failure below the fold used to be silent.
   *
   * Errors were written to the banner at the top of the page, but a merchant
   * deciding on row 40 is a screen or two of scroll away from it — the tap did
   * nothing, as far as they could see. The notice arrives wherever they are; the
   * banner stays in sync for whoever scrolls back up.
   */
  const reportActionError = (cause: unknown, fallback: string) => {
    const message = formatUserErrorMessage(cause, fallback);
    setError(message);
    showAppNotice({
      title: "تعذر إتمام العملية",
      message,
      tone: "error",
    });
  };
  const scanConnectedPosts = useMutation({
    mutationFn: (platform: AccountPlatform) =>
      getSocialAccountDetails(platform),
    onSuccess: (details) => {
      const posts = details.posts ?? [];
      setScannedPosts(posts);
      setAnalysisSummary(
        posts.length
          ? `تم جلب ${formatArabicNumber(posts.length)} من أحدث منشورات ${details.platform === "facebook" ? "فيسبوك" : "إنستغرام"} للمراجعة.`
          : "لم يُعثر على منشورات متاحة لهذا الحساب.",
      );
      setError(
        posts.length === 0 && details.issues.length > 0
          ? details.issues[0]!
          : "",
      );
    },
    onError: (cause) => {
      setScannedPosts([]);
      setAnalysisSummary("");
      const message = cause instanceof Error ? cause.message : "";
      setError(
        /[\u0600-\u06FF]/.test(message)
          ? message
          : "تعذر جلب منشورات الحساب. تحقق من اتصال الحساب وصلاحيات القراءة ثم أعد المحاولة.",
      );
    },
  });
  const quickApproveExtraction = useMutation({
    mutationFn: async ({
      suggestion,
      answers,
    }: {
      suggestion: ProductExtractionSuggestion;
      /** What the merchant answered on the card, if the card asked anything. */
      answers?: ExtractionQuickAnswers;
      /** The row to open once this one leaves the queue. */
      nextId?: string | null;
    }) =>
      createExtractionProductDraft(
        suggestion.id,
        {
          ...catalogDraftFromSuggestion(suggestion),
          // A price the merchant confirmed on the card is the price the draft
          // is created with; the suggestion's own `priceStatus` keeps saying
          // the message did not prove it, which is still true.
          ...(answers?.price ? { price: answers.price } : {}),
          ...(answers?.currency ? { currency: answers.currency } : {}),
          ...(answers?.availability
            ? { availability: answers.availability }
            : {}),
        },
        undefined,
        answers?.variants,
      ),
    onSuccess: async (product, { answers, nextId }) => {
      await refresh();
      setError("");
      const created = answers?.variants?.length ?? 1;
      // Stay in the queue: the answered row is gone, so open what replaced it.
      if (nextId) setExpandedReviewId(nextId);
      void trackReviewEvent(
        {
          event: MenaFlowEvent.REVIEW_APPROVED,
          screen: "/product-review",
          tab: extractionFilter,
          count: Math.min(50, created),
        },
        userId,
      );
      // A draft, said plainly: it is in the catalog, and it is not published
      // and not active until the merchant reviews and activates it.
      showAppNotice({
        title: created > 1 ? "تم حفظ المسودات" : "تم حفظ المسودة",
        message:
          created > 1
            ? `أُنشئت ${formatArabicNumber(created)} مسودات — مسودة لكل حجم. راجعها وفعّلها من تبويب المسودات قبل التفعيل.`
            : `أُنشئت مسودة «${product.name}». راجعها وفعّلها من تبويب المسودات قبل التفعيل.`,
        tone: "success",
      });
    },
    onError: (cause) =>
      reportActionError(cause, "تعذّر حفظ المسودة الآن. حاول مرة أخرى."),
  });
  const allProducts = useMemo(() => catalog.data ?? [], [catalog.data]);
  /**
   * Legacy `/product-catalog?editProductId=…` links forward to the single
   * product workspace.
   */
  const handledEditIntent = useRef<string | null>(null);
  useEffect(() => {
    if (!editProductId) return;
    const intentKey = `${editProductId}:${editProductField ?? ""}`;
    if (handledEditIntent.current === intentKey) return;
    handledEditIntent.current = intentKey;
    router.replace({
      pathname: "/product/[id]",
      params: {
        id: editProductId,
        edit: "1",
        ...(editProductField ? { field: editProductField } : {}),
      },
    });
  }, [editProductId, editProductField]);
  const productsForTab = useMemo(
    () =>
      activeTab === "drafts"
        ? allProducts.filter((product) => product.status === "draft")
        : activeTab === "active"
          ? allProducts.filter((product) => product.status === "active")
          : activeTab === "archived"
            ? allProducts.filter((product) => product.status === "archived")
            : activeTab === "extractions"
              ? []
              : allProducts,
    [activeTab, allProducts],
  );
  const deferredProductSearch = useDeferredValue(productSearch);
  const normalizedProductSearch = useMemo(
    () =>
      normalizeArabicDigits(deferredProductSearch)
        .trim()
        .toLocaleLowerCase("ar"),
    [deferredProductSearch],
  );
  const visibleProducts = useMemo(
    () =>
      !normalizedProductSearch
        ? productsForTab
        : productsForTab.filter((product) => {
            const searchableText = normalizeArabicDigits(
              [
                product.name,
                product.sku ?? "",
                ...product.aliases,
                product.description,
              ]
                .join(" ")
                .toLocaleLowerCase("ar"),
            );
            return searchableText.includes(normalizedProductSearch);
          }),
    [normalizedProductSearch, productsForTab],
  );
  const selectedProducts = useMemo(
    () =>
      allProducts.filter(
        (product) =>
          selectedProductIds.has(product.id) &&
          productPublicationDisabledReason(product) === null,
      ),
    [allProducts, selectedProductIds],
  );
  const visibleProductIds = useMemo(
    () => new Set(visibleProducts.map((product) => product.id)),
    [visibleProducts],
  );
  const hiddenSelectedCount = useMemo(
    () =>
      selectedProducts.filter((product) => !visibleProductIds.has(product.id))
        .length,
    [selectedProducts, visibleProductIds],
  );
  // Products the queue would refuse for missing data: worth saying on the bar,
  // before the merchant opens a review that can only end in a refusal.
  const blockedSelectedCount = useMemo(
    () =>
      selectedProducts.filter((product) => product.publicationBlocked).length,
    [selectedProducts],
  );
  const selectableVisibleProducts = useMemo(
    () =>
      visibleProducts.filter(
        (product) => productPublicationDisabledReason(product) === null,
      ),
    [visibleProducts],
  );
  const extractionPages = useMemo(
    () => extractions.data?.pages ?? [],
    [extractions.data?.pages],
  );
  const extractionSuggestions = useMemo(
    () => extractionPages.flatMap((page) => page.suggestions),
    [extractionPages],
  );
  /**
   * The row that takes this one's place after a decision.
   *
   * The queue is a queue: a merchant answers a card and expects the next one,
   * not a list that closes under the thumb and leaves them scrolling to find
   * their place again. The id is captured before the mutation, because the row
   * itself is gone by the time the refetch lands.
   */
  const nextReviewSuggestionId = (suggestionId: string) => {
    const index = extractionSuggestions.findIndex(
      (item) => item.id === suggestionId,
    );
    if (index === -1) return null;
    return (
      extractionSuggestions[index + 1]?.id ??
      extractionSuggestions[index - 1]?.id ??
      null
    );
  };
  const reviewVisibleSuggestions = useMemo(() => {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const filtered = extractionSuggestions.filter((item) => {
      if (reviewTodayOnly) {
        const created = new Date(item.createdAt).getTime();
        if (!Number.isFinite(created) || created < startOfToday.getTime()) {
          return false;
        }
      }
      if (!deferredReviewSearch) return true;
      const haystack = [
        item.extractedData.name,
        item.extractedData.description,
        ...(item.extractedData.aliases ?? []),
        ...item.sources.map((source) => source.text),
      ]
        .filter((value): value is string => Boolean(value))
        .join(" ")
        .toLocaleLowerCase("ar");
      return haystack.includes(deferredReviewSearch);
    });
    if (reviewSort === "oldest") {
      return [...filtered].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    }
    if (reviewSort === "blocking") {
      return [...filtered].sort(
        (a, b) =>
          reviewBlockingCount(b) - reviewBlockingCount(a) ||
          b.createdAt.localeCompare(a.createdAt),
      );
    }
    // Newest is the server's own order; no re-sort, so paging stays continuous.
    return filtered;
  }, [
    extractionSuggestions,
    deferredReviewSearch,
    reviewSort,
    reviewTodayOnly,
  ]);
  const offerComparisons = useMemo(() => comparableOffers(extractionSuggestions), [extractionSuggestions]);
  const bulkApprovableSuggestions = useMemo(
    () => bulkApprovableProductSuggestions(extractionSuggestions),
    [extractionSuggestions],
  );
  const extractionQueue = extractionPages[0]?.pendingJobs;
  /** One line for the collapsed diagnostics header, e.g. «بانتظار الربط ١٠٤ · فاشلة ١٤١». */
  const queueIssueSummary = extractionQueue
    ? [
        extractionQueue.waitingAssociation > 0
          ? `بانتظار الربط ${formatArabicNumber(extractionQueue.waitingAssociation)}`
          : null,
        extractionQueue.waitingMedia > 0
          ? `بانتظار الوسائط ${formatArabicNumber(extractionQueue.waitingMedia)}`
          : null,
        extractionQueue.failed > 0
          ? `فاشلة ${formatArabicNumber(extractionQueue.failed)}`
          : null,
        extractionQueue.quotaPaused > 0
          ? `موقوفة بالحصة ${formatArabicNumber(extractionQueue.quotaPaused)}`
          : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
  const extractionWorkspaceCountry = extractionPages[0]?.workspaceCountry;
  // The currencies the server can write a price in, for the card's question.
  const extractionCurrencies =
    extractionPages[0]?.currencies ?? targetedExtraction.data?.currencies ?? [];
  const needsWorkspaceCountryForCurrency =
    extractionPages.length > 0 &&
    extractionWorkspaceCountry === null &&
    extractionSuggestions.some(
      (item) =>
        item.classification === "product" &&
        Boolean(item.extractedData.price) &&
        !item.extractedData.currency?.trim(),
    );
  // Counted over the whole queue rather than the loaded pages, so the filter
  // chips and the tab badge keep their meaning while the merchant pages through.
  const extractionCounts =
    extractionPages[0]?.suggestionCounts ??
    emptyProductExtractionSuggestionCounts;
  const missingPriceCount =
    badgeCounts?.pendingProductReviewMissingPrice ??
    extractionCounts.pendingProductReviewMissingPrice;
  const extractionPagination =
    extractionPages[extractionPages.length - 1]?.pagination ??
    emptyProductExtractionPagination;
  useEffect(() => {
    if (extractionFilter !== "dismissed") return;
    if (extractions.data === undefined) return;
    setDismissedTotal(extractionPagination.total);
  }, [extractionFilter, extractionPagination.total, extractions.data]);
  const targetResults = targetedSourceMessageId
    ? (targetedExtraction.data?.suggestions ?? []).filter(
        (item) =>
          targetedExtraction.data?.sourceJob ||
          item.sources.some((source) => source.id === targetedSourceMessageId),
      )
    : [];
  const targetJob = targetedExtraction.data?.sourceJob;
  const targetJobLabels = {
    pending: "الطلب في طابور التحليل.",
    processing: "يجري تحليل الرسائل الآن.",
    waiting_media: "التحليل بانتظار تنزيل الصورة.",
    waiting_association:
      "التحليل بانتظار تأكيد ربط الصور بالنص من مصادر البيانات.",
    failed:
      "تعذّر التحليل. يمكنك مراجعة الرسائل وإعادة المحاولة من مصادر البيانات.",
  } as const;
  const tabCounts: Record<CatalogTabId, number | null> = useMemo(() => {
    if (catalog.data === undefined) {
      return {
        all: null,
        drafts: null,
        active: null,
        archived: null,
        extractions: null,
      };
    }
    let drafts = 0;
    let active = 0;
    let archived = 0;
    for (const product of allProducts) {
      if (product.status === "draft") drafts += 1;
      else if (product.status === "active") active += 1;
      else if (product.status === "archived") archived += 1;
    }
    return {
      all: allProducts.length,
      drafts,
      active,
      archived,
      extractions: null,
    };
  }, [allProducts, catalog.data]);
  const selectCatalogTab = (tab: CatalogTabId) => {
    if (tab === activeTab) return;
    setActiveTab(tab);
    setSelectedProductIds(new Set());
    setProductSelectionMode(false);
    setReviewSelectionMode(false);
    setSelectedSuggestionIds(new Set());
    setError("");
  };
  const selectedAllVisible =
    selectableVisibleProducts.length > 0 &&
    selectableVisibleProducts.every((product) =>
      selectedProductIds.has(product.id),
    );
  const scanAccounts = [
    connections.data?.whatsapp
      ? {
          platform: "whatsapp" as const,
          accountName: connections.data.whatsapp.accountName,
          ready:
            connections.data.whatsapp.connected === true &&
            connections.data.whatsapp.connectionState === "connected",
        }
      : null,
    connections.data?.facebook
      ? {
          platform: "facebook" as const,
          accountName: connections.data.facebook.accountName,
          ready: connections.data.facebook.authorizationStatus === "ready",
        }
      : null,
    connections.data?.instagram
      ? {
          platform: "instagram" as const,
          accountName: connections.data.instagram.accountName,
          ready: connections.data.instagram.authorizationStatus === "ready",
        }
      : null,
  ].filter(
    (account): account is NonNullable<typeof account> => account !== null,
  );
  const activeScanPlatform =
    selectedScanPlatform &&
    scanAccounts.some((account) => account.platform === selectedScanPlatform)
      ? selectedScanPlatform
      : (scanAccounts.find((account) => account.ready)?.platform ??
        scanAccounts[0]?.platform ??
        null);
  const activeScanAccount = scanAccounts.find(
    (account) => account.platform === activeScanPlatform,
  );
  const defaultScanOperation =
    activeScanPlatform === "whatsapp"
      ? "messages"
      : activeScanPlatform
        ? "posts"
        : null;
  const activeScanOperation =
    selectedScanOperation === defaultScanOperation
      ? selectedScanOperation
      : defaultScanOperation;
  const toggleProductSelection = (productId: string) => {
    if (
      !selectedProductIds.has(productId) &&
      selectedProductIds.size >= MAX_SELECTED_PRODUCTS
    ) {
      setError(
        `يمكن تحديد ${MAX_SELECTED_PRODUCTS} منتجًا كحد أقصى لكل عملية نشر.`,
      );
      return;
    }
    setSelectedProductIds(
      (current) =>
        toggleSelectedId(current, productId, MAX_SELECTED_PRODUCTS) ?? current,
    );
    setError("");
  };
  const toggleAllVisibleProducts = () => {
    const visibleIds = selectableVisibleProducts.map((product) => product.id);
    const remaining = MAX_SELECTED_PRODUCTS - selectedProductIds.size;
    const additions = visibleIds.filter((id) => !selectedProductIds.has(id));
    if (!selectedAllVisible && additions.length > remaining) {
      setError(
        `يمكن تحديد ${MAX_SELECTED_PRODUCTS} منتجًا كحد أقصى لكل عملية نشر.`,
      );
    } else {
      setError("");
    }
    setSelectedProductIds(
      (current) =>
        toggleVisibleIds(
          current,
          visibleIds,
          selectedAllVisible,
          MAX_SELECTED_PRODUCTS,
        ).selected,
    );
  };
  const supplierPreferredPrice = useMutation({
    mutationFn: (input: { supplierId: string; label: string }) =>
      setSupplierPreferredPriceLabel(input.supplierId, input.label || null),
    onSuccess: refresh,
    // The local choice is already on screen and stays as the fallback when
    // the server copy cannot be saved (offline, or an older suggestion whose
    // supplier was resolved only on this device).
    onError: () => undefined,
  });
  const dismissExtraction = useMutation({
    mutationFn: ({
      suggestionId,
    }: {
      suggestionId: string;
      nextId?: string | null;
    }) => dismissProductExtraction(suggestionId),
    onSuccess: async (_result, { nextId }) => {
      await refresh();
      if (nextId) setExpandedReviewId(nextId);
      void trackReviewEvent(
        {
          event: MenaFlowEvent.REVIEW_DISMISSED,
          screen: "/product-review",
          tab: extractionFilter,
          count: 1,
        },
        userId,
      );
    },
    onError: (cause) =>
      reportActionError(cause, "تعذر استبعاد اقتراح المنتج."),
  });
  const reviewExtraction = useMutation({
    mutationFn: reviewProductExtraction,
    onSuccess: refresh,
    onError: (cause) =>
      reportActionError(cause, "تعذر حفظ تقييم الاقتراح."),
  });
  const proposeUpdate = useMutation({
    mutationFn: (input: { suggestionId: string; productId?: string }) =>
      proposeProductUpdate(input.suggestionId, input.productId),
    onSuccess: async () => {
      showAppNotice({
        title: "مقترح التحديث جاهز",
        message: "راجع الفرق بين المنتج الحالي والبيانات المستخرجة قبل تطبيقه.",
        tone: "success",
      });
      await refresh();
    },
    onError: (cause) =>
      reportActionError(cause, "تعذر إنشاء مقترح التحديث."),
  });
  // One-tap fill-only merge (strict plan Phase 5): the server writes only
  // what the matched product lacks and attaches the suggestion's media.
  const mergeExtraction = useMutation({
    mutationFn: (input: { suggestionId: string; productId: string }) =>
      mergeProductExtraction(input.suggestionId, input.productId),
    onSuccess: async (result) => {
      showAppNotice({
        title: "تم الدمج في المنتج",
        message:
          result.mergedFields.length || result.mediaAttached
            ? `أُضيف: ${result.mergedFields.map(productComparisonLabel).join("، ") || "بدون حقول جديدة"}${result.mediaAttached ? ` · ${result.mediaAttached} وسائط` : ""}. القيم الموجودة لم تتغير.`
            : "المنتج يحتوي كل الحقول أصلًا — لم يُغيَّر شيء.",
        tone: "success",
      });
      await refresh();
    },
    onError: (cause) =>
      reportActionError(cause, "تعذر دمج الاقتراح في المنتج."),
  });
  const reprocessIsActive = (cause: unknown) =>
    cause instanceof ApiError &&
    cause.status === 409 &&
    (cause.data as { code?: string } | null)?.code ===
      "WHATSAPP_REPROCESS_ALREADY_ACTIVE";
  const [batchReprocessPending, setBatchReprocessPending] = useState(false);
  const reprocessExtraction = useMutation({
    mutationFn: reprocessProductExtraction,
    onSuccess: async (result) => {
      // "أُعيد التحليل" was shown whether or not anything was armed, so a group
      // the server refused as already-covered read as a success for days.
      showAppNotice(productExtractionReprocessNotice([result]));
      await refresh();
    },
    onMutate: () => setError(""),
    onError: async (cause) => {
      const active = reprocessIsActive(cause);
      showAppNotice({
        title: active
          ? "لدى المجموعة طلب تحليل قائم"
          : "لم تُجدول إعادة التحليل",
        message: formatUserErrorMessage(cause, "تعذرت إعادة تحليل الرسالة."),
        tone: active ? "info" : "error",
      });
      if (active) await refresh();
    },
  });
  const restoreExtraction = useMutation({
    mutationFn: restoreProductExtraction,
    onSuccess: refresh,
    onError: (cause) =>
      reportActionError(cause, "تعذرت إعادة الاقتراح للمراجعة."),
  });
  // Detaching photos from the accepted bundle behind a card. The server
  // re-extracts both halves (the same reopen the sources workspace relies
  // on), so success only has to refresh the queue.
  const splitBundleExtraction = useMutation({
    mutationFn: (input: { bundleId: string; detachedMessageIds: string[] }) =>
      splitWhatsAppBundleMembers(input.bundleId, input.detachedMessageIds),
    onSuccess: async () => {
      showAppNotice({
        title: "تم فصل الصور",
        message:
          "سيُعاد استخراج كل جزء على حدة، وستظهر النتائج الجديدة في قائمة المراجعة.",
        tone: "success",
      });
      await refresh();
    },
    onMutate: () => setError(""),
    onError: (cause) =>
      showAppNotice({
        title: "تعذر فصل الصور",
        message: formatUserErrorMessage(cause, "تعذر فصل صور الحزمة."),
        tone: "error",
      }),
  });
  const [proposalFilter, setProposalFilter] = useState<
    "all" | ProductChangeProposal["status"]
  >("proposed");
  useEffect(() => {
    if (!reviewScreen || filter !== "updates") return;
    const valid = [
      "proposed",
      "accepted",
      "rejected",
      "expired",
      "all",
    ] as const;
    setProposalFilter(valid.find((value) => value === proposalStatus) ?? "all");
  }, [reviewScreen, filter, proposalStatus, reviewRequestId]);
  const changeProposals = useInfiniteQuery({
    queryKey: [
      "product-change-proposals",
      userId ?? "local",
      activeWorkspaceId,
      proposalFilter,
    ],
    queryFn: ({ pageParam }) =>
      getProductChangeProposals({
        offset: pageParam,
        ...(proposalFilter !== "all" ? { status: proposalFilter } : {}),
      }),
    initialPageParam: 0,
    getNextPageParam: (page) => page.nextOffset ?? undefined,
    enabled:
      isFocused &&
      (isLocalAuthDisabled || Boolean(userId)) &&
      activeTab === "extractions" &&
      extractionFilter === "updates" &&
      scopeReady,
    retry: false,
    refetchInterval: POLL_LIST_MS,
  });
  const [bulkAcceptingProposals, setBulkAcceptingProposals] = useState(false);
  const [bulkProposalProgress, setBulkProposalProgress] = useState({
    done: 0,
    total: 0,
  });

  const decideLoadedProposals = (
    proposalIds: string[],
    decision: "accepted" | "rejected",
  ) => {
    if (
      bulkAcceptingProposals ||
      decideProposal.isPending ||
      !proposalIds.length
    )
      return;
    const verb = decision === "accepted" ? "اعتماد" : "رفض";
    Alert.alert(
      `${verb} التحديثات المحمّلة؟`,
      `${verb} ${formatArabicNumber(proposalIds.length)} مقترحًا من العناصر المحمّلة. ${decision === "accepted" ? "ستُطبّق التغييرات على المنتجات." : "ستبقى المنتجات كما هي."}`,
      [
        { text: "إلغاء", style: "cancel" },
        {
          text: verb,
          onPress: () => {
            void (async () => {
              setBulkAcceptingProposals(true);
              setBulkProposalProgress({ done: 0, total: proposalIds.length });
              let succeeded = 0;
              let failed = 0;
              let firstError = "";
              try {
                for (const proposalId of proposalIds) {
                  try {
                    await decideProductChangeProposal(proposalId, decision);
                    succeeded++;
                  } catch (cause) {
                    failed++;
                    firstError ||= formatUserErrorMessage(
                      cause,
                      "تعذر تسجيل القرار.",
                    );
                  }
                  setBulkProposalProgress({
                    done: succeeded + failed,
                    total: proposalIds.length,
                  });
                }
                await refresh().catch(() =>
                  setError(
                    "تم تسجيل القرارات، لكن تعذر تحديث القائمة. أعد تحميلها.",
                  ),
                );
                showAppNotice({
                  title: failed ? "اكتمل جزء من القرارات" : "تم تسجيل القرارات",
                  message: failed
                    ? `نجح ${formatArabicNumber(succeeded)} وتعذّر ${formatArabicNumber(failed)}. ${firstError} راجع المقترحات المتبقية فردياً.`
                    : `تم تسجيل ${formatArabicNumber(succeeded)} قرارًا.`,
                  tone: failed ? "error" : "success",
                });
              } finally {
                setBulkAcceptingProposals(false);
              }
            })();
          },
        },
      ],
    );
  };

  const approveReadySuggestions = () => {
    const ready = bulkApprovableSuggestions;
    if (bulkApprovingReady || ready.length === 0) return;
    Alert.alert(
      "اعتماد الاقتراحات الجاهزة؟",
      `ستُحفظ ${formatArabicNumber(ready.length)} اقتراحات جاهزة من العناصر المحمّلة كمسودات. لن يُنشر أي منتج على القنوات.`,
      [
        { text: "إلغاء", style: "cancel" },
        {
          text: "اعتماد",
          onPress: () => {
            void (async () => {
              setBulkApprovingReady(true);
              setBulkApproveProgress({ done: 0, total: ready.length });
              setExpandedReviewId(null);
              setReviewSelectionMode(false);
              setError("");
              let approved = 0;
              let failed = 0;
              try {
                for (const suggestion of ready) {
                  try {
                    await createExtractionProductDraft(
                      suggestion.id,
                      catalogDraftFromSuggestion(suggestion),
                    );
                    approved += 1;
                  } catch {
                    failed += 1;
                  }
                  setBulkApproveProgress({
                    done: approved + failed,
                    total: ready.length,
                  });
                }
                setSelectedSuggestionIds(new Set());
                await refresh().catch(() =>
                  setError(
                    "تم اعتماد بعض الاقتراحات، لكن تعذر تحديث القائمة. اسحب للتحديث.",
                  ),
                );
                if (failed === 0) {
                  showAppNotice({
                    title: "تم حفظ المسودات",
                    message: `أُضيفت ${formatArabicNumber(approved)} مسودات إلى الكتالوج، دون نشرها على القنوات.`,
                    tone: "success",
                  });
                } else {
                  showAppNotice({
                    title:
                      approved > 0
                        ? "اعتُمد جزء من الاقتراحات"
                        : "تعذّر اعتماد الاقتراحات",
                    message: `نجح ${formatArabicNumber(approved)} وتعذّر ${formatArabicNumber(failed)}. بقيت الاقتراحات غير المعتمدة في القائمة.`,
                    tone: approved > 0 ? "info" : "error",
                  });
                }
              } finally {
                setBulkApprovingReady(false);
              }
            })();
          },
        },
      ],
    );
  };

  const decideProposal = useMutation({
    mutationFn: (input: {
      proposalId: string;
      decision: "accepted" | "rejected";
    }) => decideProductChangeProposal(input.proposalId, input.decision),
    onSuccess: async (_result, input) => {
      showAppNotice({
        title:
          input.decision === "accepted"
            ? "اعتمد مقترح التحديث"
            : "رُفض مقترح التحديث",
        message:
          input.decision === "accepted"
            ? "طُبقت التغييرات على المنتج وسُجّل من قام بها."
            : "بقي المنتج كما هو وسُجل قرار الرفض.",
        tone: "success",
      });
      await Promise.all([
        refresh(),
        queryClient.invalidateQueries({
          queryKey: ["product-change-proposals", userId ?? "local"],
        }),
      ]);
    },
    onError: (cause) =>
      showAppNotice({
        title: "تعذر تسجيل قرار التحديث",
        message: formatUserErrorMessage(
          cause,
          "تعذر تسجيل القرار. أعد المحاولة.",
        ),
        tone: "error",
      }),
  });
  const undoDismissal = async (suggestionIds: string[]) => {
    const results = await Promise.allSettled(
      suggestionIds.map((id) => restoreProductExtraction(id)),
    );
    const restored = results.filter(
      (result) => result.status === "fulfilled",
    ).length;
    await refresh();
    showAppNotice({
      title:
        restored === suggestionIds.length
          ? "تمت استعادة الاقتراحات"
          : "تعذرت استعادة بعض الاقتراحات",
      message: `استُعيد ${formatArabicNumber(restored)} من ${formatArabicNumber(suggestionIds.length)}. راجع العناصر المتبقية في المستبعدة.`,
      tone: restored === suggestionIds.length ? "success" : "error",
    });
  };
  const [bulkDismissPending, setBulkDismissPending] = useState(false);
  const [bulkDismissResults, setBulkDismissResults] = useState<
    Array<{ id: string; label: string; error: string | null }>
  >([]);
  useEffect(() => {
    setBulkDismissResults([]);
    setSelectedSuggestionIds(new Set());
    setReviewSelectionMode(false);
    setExpandedReviewId(null);
  }, [activeWorkspaceId]);
  const dismissManyExtractions = async (suggestionIds: string[]) => {
    if (bulkDismissPending) return;
    setBulkDismissPending(true);
    setBulkDismissResults([]);
    setError("");
    try {
      const results = await Promise.allSettled(
        suggestionIds.map((id) => dismissProductExtraction(id)),
      );
      setBulkDismissResults(
        suggestionIds.map((id, index) => {
          const result = results[index];
          const suggestion = extractionSuggestions.find(
            (item) => item.id === id,
          );
          return {
            id,
            label: suggestion?.extractedData.name?.trim() || "اقتراح دون اسم",
            error:
              result?.status === "rejected"
                ? formatUserErrorMessage(result.reason, "تعذر الاستبعاد")
                : null,
          };
        }),
      );
      const succeeded = suggestionIds.filter(
        (_, i) => results[i]?.status === "fulfilled",
      );
      const failed = suggestionIds.filter(
        (_, i) => results[i]?.status === "rejected",
      );
      setSelectedSuggestionIds(new Set(failed));
      setReviewSelectionMode(failed.length > 0);
      if (succeeded.length)
        await refresh().catch(() =>
          setError("تمت بعض التغييرات، لكن تعذر تحديث القائمة. اسحب للتحديث."),
        );
      if (succeeded.length) {
        void trackReviewEvent(
          {
            event: MenaFlowEvent.REVIEW_DISMISSED,
            screen: "/product-review",
            tab: extractionFilter,
            count: Math.min(50, succeeded.length),
          },
          userId,
        );
      }
      showAppNotice({
        title: failed.length
          ? "اكتمل الاستبعاد جزئيًا"
          : "تم استبعاد الاقتراحات",
        message: `استُبعد ${formatArabicNumber(succeeded.length)}، وتعذّر ${formatArabicNumber(failed.length)}. ${failed.length ? "بقيت العناصر غير المستبعدة محددة لإعادة المحاولة." : "يمكن التراجع أو استعادتها من المستبعدة."}`,
        tone: failed.length ? "error" : "info",
        ...(succeeded.length
          ? {
              actionLabel: "تراجع عن الناجحة",
              onAction: () => void undoDismissal(succeeded),
            }
          : {}),
      });
    } finally {
      setBulkDismissPending(false);
    }
  };
  const reprocessIsRateLimited = (cause: unknown) =>
    cause instanceof ApiError &&
    (cause.status === 429 ||
      (cause.data as { code?: string } | null)?.code ===
        "WHATSAPP_REPROCESS_RATE_LIMITED");
  const selectedReprocessableIds = useMemo(
    () =>
      [...selectedSuggestionIds].filter((id) => {
        const item = extractionSuggestions.find(
          (candidate) => candidate.id === id,
        );
        return (
          item?.classification === "product" &&
          item.status !== "draft_created" &&
          item.status !== "dismissed"
        );
      }),
    [extractionSuggestions, selectedSuggestionIds],
  );
  const reprocessManyExtractions = async (suggestionIds: string[]) => {
    if (batchReprocessPending || reprocessExtraction.isPending) return;
    const eligibleIds = suggestionIds.filter((id) => {
      const item = extractionSuggestions.find(
        (candidate) => candidate.id === id,
      );
      return (
        item?.classification === "product" &&
        item.status !== "draft_created" &&
        item.status !== "dismissed"
      );
    });
    if (eligibleIds.length === 0) return;
    const skipped = suggestionIds.length - eligibleIds.length;
    setBatchReprocessPending(true);
    setError("");
    try {
      const results = await Promise.allSettled(
        eligibleIds.map((id) => reprocessProductExtraction(id)),
      );
      const queued = results.filter(
        (result) => result.status === "fulfilled" && result.value.queued,
      ).length;
      const active = results.filter(
        (result) =>
          result.status === "rejected" && reprocessIsActive(result.reason),
      ).length;
      const rateLimited = results.filter(
        (result) =>
          result.status === "rejected" && reprocessIsRateLimited(result.reason),
      ).length;
      const remaining = results.length - queued - active - rateLimited;
      setSelectedSuggestionIds(new Set());
      showAppNotice({
        title: queued ? "تمت جدولة إعادة التحليل" : "لم تُجدول مهام جديدة",
        message: [
          `جُدول: ${formatArabicNumber(queued)}`,
          ...(active ? [`لديها تحليل قائم: ${formatArabicNumber(active)}`] : []),
          ...(rateLimited
            ? [
                `تجاوزت الحد المؤقت (3 طلبات كل 15 دقيقة): ${formatArabicNumber(rateLimited)}`,
              ]
            : []),
          ...(remaining ? [`لم تُجدول: ${formatArabicNumber(remaining)}`] : []),
          ...(skipped ? [`تُجوهلت غير مؤهلة: ${formatArabicNumber(skipped)}`] : []),
        ].join(" · "),
        tone: remaining || rateLimited ? "error" : queued ? "success" : "info",
      });
      await refresh().catch(() =>
        setError("تمت جدولة بعض الطلبات، لكن تعذر تحديث القائمة. اسحب للتحديث."),
      );
    } finally {
      setBatchReprocessPending(false);
    }
  };
  const importPost = useMutation({
    mutationFn: importProductCandidate,
    onSuccess: async (product) => {
      await refresh();
      openProductWorkspace(product.id);
    },
    onError: (cause) =>
      reportActionError(cause, "تعذر استيراد المنشور كمسودة."),
  });
  const extractScannedPost = useMutation({
    mutationFn: ({
      platform,
      post,
    }: {
      platform: "facebook" | "instagram";
      post: SocialAccountPost;
    }) =>
      extractScannedPostProduct({
        text: post.text,
        platform,
        postId: post.id,
      }),
    onSuccess: (result, { platform, post }) => {
      if (result.classification !== "product" || !result.extractedData) {
        setError(
          "لم يظهر في نص المنشور منتج واضح. راجع المنشور أو أدخل البيانات يدويًا.",
        );
        return;
      }
      const { extractedData } = result;
      const postImageUrl = post.imageUrl?.startsWith("https://")
        ? post.imageUrl
        : null;
      openSeededProductCreate({
        id: null,
        importedFromPost: true,
        value: {
          ...emptyDraft,
          sku: extractedData.sku,
          name: extractedData.name ?? "",
          aliases: [...extractedData.aliases],
          description: extractedData.description ?? "",
          price:
            extractedData.price && extractedData.currency
              ? extractedData.price
              : null,
          currency:
            extractedData.price && extractedData.currency
              ? extractedData.currency
              : null,
          availability: extractedData.availability ?? "unknown",
          mediaUrls: postImageUrl ? [postImageUrl] : [],
        },
        mediaPreviews: postImageUrl
          ? [{ id: postImageUrl, url: postImageUrl, mediaType: "image" }]
          : [],
        sourceContext: [post.text],
        importedMetaPost: {
          platform,
          id: post.id,
          text: post.text,
          publishedAt: post.publishedAt,
          url: post.url,
          imageUrl: postImageUrl,
          mediaType: post.mediaType,
        },
      });
    },
    onError: (cause) =>
      reportActionError(cause, "تعذر استخراج بيانات المنتج من المنشور."),
  });

  const openExtractionEditor = (
    suggestion: ProductExtractionSuggestion,
    product: CatalogProduct | null,
    useExtractedValues: boolean,
    overridePrice?: string,
    answers?: ExtractionQuickAnswers,
    focusField: ProductEditField | null = null,
  ) => {
    if (product) {
      void trackReviewEvent(
        {
          event: MenaFlowEvent.REVIEW_EDITOR_OPENED,
          screen: reviewScreen ? "/product-review" : "/product-catalog",
          tab: extractionFilter,
          reason: "existing_draft",
        },
        userId,
      );
      openProductWorkspace(product.id, focusField);
      return;
    }
    if (!requireProductWrite()) return;
    void trackReviewEvent(
      {
        event: MenaFlowEvent.REVIEW_EDITOR_OPENED,
        screen: reviewScreen ? "/product-review" : "/product-catalog",
        tab: extractionFilter,
        // Blocked means the card had a question it could not ask, so this is
        // the queue telling us where the card still falls short.
        reason: suggestion.canQuickApprove === false ? "blocked" : "manual",
      },
      userId,
    );
    if (suggestion.sourceMediaPreviewsComplete !== true) {
      /*
       * This used to be a dead end: a row whose source media had not all been
       * fetched could not be opened in the editor either, so the only exits
       * were dismissal or a reprocess. The editor seeds whatever previews do
       * exist — `reviewSourcePreviews` simply keeps fewer of them — so the
       * honest move is to open it and say what is missing, not to refuse.
       */
      showAppNotice({
        title: "بعض صور المصدر لم تُجهَّز",
        message:
          "سيفتح المحرّر بالصور المتاحة فقط، وستُحفظ المسودة بغير الناقص. حدّث الصفحة إن أردت جميع الصور قبل الحفظ.",
        tone: "info",
      });
    }
    const sourcePreviews = reviewSourcePreviews(suggestion.sources);
    const extractedDraft = useExtractedValues
      ? draftFromExtraction(suggestion)
      : emptyDraft;
    const chosenVariantLabel =
      answers?.variants?.length === 1 ? answers.variants[0] : null;
    const chosenVariant = chosenVariantLabel
      ? (suggestion.extractedData.variants?.find(
          (variant) => variant.label === chosenVariantLabel,
        ) ?? null)
      : null;
    const seededDraft = applyExtractionCardAnswers(extractedDraft, {
      currency: answers?.currency,
      availability: answers?.availability,
      variant: chosenVariant,
      // A price confirmed on the card wins over the one tapped from the price
      // list; both beat the extracted number.
      overridePrice: answers?.price ?? overridePrice,
    });
    const possibleDuplicate = suggestion.status === "possible_duplicate";
    openSeededProductCreate({
      id: null,
      value: {
        ...seededDraft,
        status: "draft",
        mediaUrls: sourcePreviews.map((preview) => preview.id),
      },
      mediaPreviews: sourcePreviews,
      extractionSuggestionId: suggestion.id,
      extractionPossibleDuplicate: possibleDuplicate,
      sourceContext: suggestion.sources.map((source) => source.text),
      focusField:
        focusField ?? (possibleDuplicate ? "overrideReason" : undefined),
    });
  };

  const reviewInputEditField = (
    field: ProductExtractionReviewInputField,
  ): ProductEditField | null =>
    field === "name" ||
    field === "price" ||
    field === "currency" ||
    field === "availability" ||
    field === "description" ||
    field === "sku"
      ? field
      : null;

  /**
   * The single-row dismissal always asked first; the bulk one did not, which
   * taught the opposite habit. Both now name the count before anything happens.
   * Undo still exists for the rows that succeed.
   */
  const confirmBulkDismiss = (suggestionIds: string[]) => {
    if (suggestionIds.length === 0) return;
    Alert.alert(
      suggestionIds.length === 1 ? "استبعاد الاقتراح؟" : "استبعاد الاقتراحات؟",
      `سيختفي ${formatArabicNumber(suggestionIds.length)} من قائمة المراجعة، مع الاحتفاظ بالرسائل المصدر. يمكن التراجع عن المستبعدة لاحقًا.`,
      [
        { text: "إلغاء", style: "cancel" },
        {
          text: "استبعاد",
          style: "destructive",
          onPress: () => void dismissManyExtractions(suggestionIds),
        },
      ],
    );
  };
  const confirmDismissExtraction = (suggestionId: string) => {
    Alert.alert(
      "استبعاد الاقتراح؟",
      "سيختفي الاقتراح من قائمة المراجعة، مع الاحتفاظ بالرسائل المصدر.",
      [
        { text: "إلغاء", style: "cancel" },
        {
          text: "استبعاد",
          style: "destructive",
          onPress: () =>
            dismissExtraction.mutate({
              suggestionId,
              nextId: nextReviewSuggestionId(suggestionId),
            }),
        },
      ],
    );
  };

  const toggleReviewSelection = (suggestionId: string) => {
    setSelectedSuggestionIds(
      (current) => toggleSelectedId(current, suggestionId) ?? current,
    );
  };

  const renderExtractionCard = (
    suggestion: ProductExtractionSuggestion,
    selectable = true,
    onCollapse?: () => void,
  ) => {
    const sender = suggestion.sources[0]?.supplierKey;
    const legacySupplier = activeWorkspaceId && sender && suggestion.senderRole !== "customer" &&
      suggestion.sources.every(source => source.supplierKey === sender)
      ? `${activeWorkspaceId}:${sender}` : null;
    const serverSupplierId = suggestion.supplierId ?? suggestion.supplier?.id ?? null;
    const supplier = serverSupplierId ?? legacySupplier;
    const supplierPriceLabel =
      (supplier ? preferredPrices[supplier] : undefined) ||
      (legacySupplier ? preferredPrices[legacySupplier] : undefined) ||
      suggestion.supplier?.preferredPriceLabel ||
      undefined;
    return (
    <ProductExtractionCard
      key={suggestion.id}
      suggestion={suggestion}
      onCollapse={onCollapse}
      product={
        suggestion.productId
          ? (catalog.data?.find((item) => item.id === suggestion.productId) ??
            null)
          : null
      }
      canWrite={mayWriteProducts}
      actionPending={
        quickApproveExtraction.isPending ||
        dismissExtraction.isPending ||
        reviewExtraction.isPending ||
        proposeUpdate.isPending ||
        mergeExtraction.isPending ||
        reprocessExtraction.isPending ||
        batchReprocessPending ||
        bulkApprovingReady ||
        bulkDismissPending ||
        restoreExtraction.isPending ||
        decideProposal.isPending ||
        supplierPreferredPrice.isPending
      }
      selected={selectedSuggestionIds.has(suggestion.id)}
      onToggleSelected={
        selectable && reviewSelectionMode
          ? () => toggleReviewSelection(suggestion.id)
          : undefined
      }
      onQuickApprove={
        suggestion.classification === "product" &&
        suggestion.status === "review"
          ? (answers) =>
              quickApproveExtraction.mutate({
                suggestion,
                answers,
                nextId: nextReviewSuggestionId(suggestion.id),
              })
          : undefined
      }
      currencies={extractionCurrencies}
      onCreateDraft={(answers) =>
        openExtractionEditor(suggestion, null, true, undefined, answers)
      }
      preferredPriceLabel={activeWorkspaceId ? preferredPrices[activeWorkspaceId] : undefined}
      otherOffers={offerComparisons.get(suggestion.id)}
      supplierPriceLabel={supplierPriceLabel}
      onPreferSupplierPrice={supplier ? (label) => {
        setPreferredPrices(prev => ({
          ...prev,
          [supplier]: label,
          ...(legacySupplier ? { [legacySupplier]: label } : {}),
        }));
        if (serverSupplierId) {
          supplierPreferredPrice.mutate({ supplierId: serverSupplierId, label });
        }
      } : undefined}
      onPreferPriceLabel={activeWorkspaceId ? (label) =>
        setPreferredPrices((prev) =>
          setPriceLabelPreference(prev, activeWorkspaceId, label),
        ) : undefined}
      onSelectPriceOption={(selectedPrice, currency) =>
        openExtractionEditor(suggestion, null, true, selectedPrice, { currency: currency ?? "" })
      }
      onDismiss={() => confirmDismissExtraction(suggestion.id)}
      onRestore={() => restoreExtraction.mutate(suggestion.id)}
      onProposeUpdate={(productId) =>
        proposeUpdate.mutate({
          suggestionId: suggestion.id,
          productId,
        })
      }
      onMergeIntoProduct={(productId) =>
        mergeExtraction.mutate({ suggestionId: suggestion.id, productId })
      }
      onReprocess={() => reprocessExtraction.mutate(suggestion.id)}
      onSplitBundle={(detachedMessageIds) =>
        suggestion.bundleId &&
        splitBundleExtraction.mutate({
          bundleId: suggestion.bundleId,
          detachedMessageIds,
        })
      }
      splitBundlePending={splitBundleExtraction.isPending}
      onReview={(field, correct) => {
        reviewExtraction.mutate(
          {
            suggestionId: suggestion.id,
            field,
            correct,
          },
          {
            onSuccess: () => {
              if (correct) return;
              if (field === "classification") {
                if (suggestion.classification === "product") {
                  confirmDismissExtraction(suggestion.id);
                  return;
                }
                const linkedProduct =
                  suggestion.status === "draft_created"
                    ? (catalog.data?.find(
                        (item) => item.id === suggestion.productId,
                      ) ?? null)
                    : null;
                if (suggestion.status === "draft_created" && !linkedProduct) {
                  reportActionError(
                    null,
                    "تعذر العثور على المسودة المرتبطة. حدّث قائمة المنتجات ثم أعد المحاولة.",
                  );
                  return;
                }
                openExtractionEditor(suggestion, linkedProduct, false);
              } else if (
                field !== "grouping" &&
                suggestion.classification === "product"
              ) {
                openExtractionEditor(
                  suggestion,
                  suggestion.status === "draft_created"
                    ? (catalog.data?.find(
                        (item) => item.id === suggestion.productId,
                      ) ?? null)
                    : null,
                  true,
                  undefined,
                  undefined,
                  reviewInputEditField(field),
                );
              }
            },
          },
        );
      }}
      onEditProduct={(product) => openProductWorkspace(product.id)}
    />
    );
  };

  /**
   * One review card, handed to the list instead of built by a `.map`.
   *
   * This queue is the one place in the file that can hold hundreds of heavy
   * rows — photos, price rows, quotes — and it used to mount every loaded card
   * inside the page's ScrollView. The catalog beside it has always scrolled with
   * a `FlatList`, so the review list now does too.
   */
  const renderReviewRow = (suggestion: ProductExtractionSuggestion) => {
    const expanded = expandedReviewId === suggestion.id;
    return expanded ? (
      <View>
        {renderExtractionCard(suggestion, true, () =>
          setExpandedReviewId(null),
        )}
      </View>
    ) : (
      <ProductReviewSummaryCard
        suggestion={suggestion}
        expanded={false}
        selected={selectedSuggestionIds.has(suggestion.id)}
        showStatus={extractionFilter !== "pending"}
        onToggleSelected={
          reviewSelectionMode
            ? () => toggleReviewSelection(suggestion.id)
            : undefined
        }
        onToggleDetails={() => {
          setExpandedReviewId(suggestion.id);
          /*
           * The one number the queue should be judged by: cards opened against
           * drafts created. No product name or price leaves the device.
           */
          void trackReviewEvent(
            {
              event: MenaFlowEvent.REVIEW_CARD_OPENED,
              screen: "/product-review",
              tab: extractionFilter,
            },
            userId,
          );
        }}
      />
    );
  };
  /*
   * Stepping through the queue without deciding.
   *
   * Opening the next card is a request for its content, not a decision, so it
   * also brings the row into view: the expanded card can be taller than the
   * screen, and the next one may be entirely below it.
   */
  const stepReview = (index: number) => {
    const target = reviewVisibleSuggestions[index];
    if (!target) return;
    setExpandedReviewId(target.id);
    reviewListRef.current?.scrollToIndex({
      index,
      animated: true,
      viewPosition: 0,
    });
  };
  const allVisibleReviewSelected =
    reviewVisibleSuggestions.length > 0 &&
    reviewVisibleSuggestions.every((item) =>
      selectedSuggestionIds.has(item.id),
    );
  /**
   * Dismissing a whole page of «ليست منتجًا» rows one checkbox at a time is the
   * kind of chore that leaves a queue unread; this selects what is on screen,
   * and only what is on screen.
   */
  const toggleVisibleReviewSelection = () => {
    const { selected, limitReached } = toggleVisibleIds(
      selectedSuggestionIds,
      reviewVisibleSuggestions.map((item) => item.id),
      allVisibleReviewSelected,
      REVIEW_SELECTION_LIMIT,
    );
    setSelectedSuggestionIds(selected);
    setError(
      limitReached
        ? `يمكن تحديد ${formatArabicNumber(REVIEW_SELECTION_LIMIT)} اقتراحًا في المرة الواحدة.`
        : "",
    );
  };
  /*
   * Desktop walks the queue with the arrow keys — right is «السابق» because the
   * cards run right to left. Typing in the search box or a field is never
   * intercepted, and a card has to be open: an arrow that silently opens a row
   * would be a surprise, not a shortcut.
   */
  const stepReviewRef = useRef(stepReview);
  stepReviewRef.current = stepReview;
  useEffect(() => {
    if (Platform.OS !== "web" || !reviewScreen || activeTab !== "extractions") {
      return;
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      // Another handler already used this key (a dialog, a carousel).
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || target?.isContentEditable) {
        return;
      }
      // A modal owns the keyboard while it is open.
      if (target?.closest?.('[role="dialog"]')) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const index = reviewVisibleSuggestions.findIndex(
        (item) => item.id === expandedReviewId,
      );
      if (index < 0) return;
      const targetIndex =
        event.key === "ArrowLeft" ? index + 1 : index - 1;
      if (targetIndex < 0 || targetIndex >= reviewVisibleSuggestions.length) {
        return;
      }
      event.preventDefault();
      stepReviewRef.current(targetIndex);
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [reviewScreen, activeTab, expandedReviewId, reviewVisibleSuggestions]);
  /*
   * Where this card sits, and the two ways out of it that are not a decision.
   *
   * «٤٧ من ٥٠» would claim the queue is fifty long while 285 wait on the server,
   * so the word «محمّلة» stays whenever a page is still unloaded.
   */
  const reviewPositionLabel = (index: number) =>
    `${formatArabicNumber(index + 1)} من ${formatArabicNumber(
      reviewVisibleSuggestions.length,
    )}${extractionPagination.nextOffset !== null ? " محمّلة" : ""}`;
  const expandedReviewIndex = reviewVisibleSuggestions.findIndex(
    (item) => item.id === expandedReviewId,
  );
  /*
   * The bar lives at the bottom of the screen, not inside the card: the card is
   * several screens tall on a photo-heavy row, and the control that walks the
   * queue should not need scrolling to find. It yields to the selection bar,
   * because that one carries a destructive action.
   */
  const reviewProgressFooter =
    expandedReviewIndex >= 0 && reviewVisibleSuggestions.length > 1 ? (
      <View style={styles.reviewProgressBar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="الاقتراح السابق"
          accessibilityState={{ disabled: expandedReviewIndex <= 0 }}
          disabled={expandedReviewIndex <= 0}
          style={styles.reviewStepButton}
          onPress={() => stepReview(expandedReviewIndex - 1)}
        >
          <Icon
            name="chevron-right"
            size={16}
            color={
              expandedReviewIndex > 0 ? colors.primary : colors.mutedForeground
            }
          />
          <Text
            style={[
              styles.reviewStepLabel,
              {
                color:
                  expandedReviewIndex > 0
                    ? colors.primary
                    : colors.mutedForeground,
              },
            ]}
          >
            السابق
          </Text>
        </Pressable>
        <Text
          accessibilityRole="text"
          style={[styles.reviewPositionText, { color: colors.mutedForeground }]}
        >
          {reviewPositionLabel(expandedReviewIndex)}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="الاقتراح التالي"
          accessibilityState={{
            disabled:
              expandedReviewIndex >= reviewVisibleSuggestions.length - 1,
          }}
          disabled={expandedReviewIndex >= reviewVisibleSuggestions.length - 1}
          style={styles.reviewStepButton}
          onPress={() => stepReview(expandedReviewIndex + 1)}
        >
          <Text
            style={[
              styles.reviewStepLabel,
              {
                color:
                  expandedReviewIndex < reviewVisibleSuggestions.length - 1
                    ? colors.primary
                    : colors.mutedForeground,
              },
            ]}
          >
            التالي
          </Text>
          <Icon
            name="chevron-left"
            size={16}
            color={
              expandedReviewIndex < reviewVisibleSuggestions.length - 1
                ? colors.primary
                : colors.mutedForeground
            }
          />
        </Pressable>
      </View>
    ) : null;
  const reviewListLoading =
    extractions.isPending ||
    (extractions.isError && extractions.data === undefined);
  const reviewListData: ProductExtractionSuggestion[] = reviewListLoading
    ? []
    : reviewVisibleSuggestions;
  // Cells are memoized by the list, so anything they read besides the item has
  // to travel through `extraData` — otherwise an expanded card stays collapsed.
  /*
   * Scroll-to-load for a queue that runs to hundreds of rows.
   *
   * The button at the end of the list stays — it is the honest fallback when the
   * fetch fails, and the only path on a very short list — but paging six times by
   * hand was why nobody reached the end of the queue in one sitting. The guards
   * matter: FlatList also fires `onEndReached` on a list it has not measured yet.
   */
  const loadMoreReviewPage = () => {
    if (reviewListLoading || reviewListData.length === 0) return;
    if (extractions.isFetchingNextPage || !extractions.hasNextPage) return;
    void extractions.fetchNextPage();
  };
  const reviewListExtraData = [
    expandedReviewId ?? "",
    reviewSelectionMode ? "select" : "",
    [...selectedSuggestionIds].join(","),
    extractionFilter,
  ].join("|");

  const catalogRefreshControl = (
    <RefreshControl
      refreshing={
        catalog.isRefetching ||
        candidateFetchCount > 0 ||
        extractions.isRefetching ||
        targetedExtraction.isRefetching
      }
      onRefresh={() => void refresh()}
      tintColor={colors.primary}
    />
  );

  const pageHeader = (
    <>
      <BrandHeader
        title={reviewScreen ? "مراجعة المنتجات" : "المنتجات"}
        back={
          reviewScreen
            ? {
                href: "/(tabs)/products",
                label: "العودة إلى الكتالوج",
                onPress: () => router.replace("/(tabs)/products"),
              }
            : returnTo === "settings"
              ? {
                  href: "/(tabs)/more/settings",
                  label: "العودة إلى الإعدادات",
                }
              : undefined
        }
      />

      {error ? (
        <Panel
          style={[styles.errorPanel, { borderColor: colors.destructive }]}
        >
          <Text
            accessibilityRole="alert"
            style={{ color: colors.destructive }}
          >
            {error}
          </Text>
        </Panel>
      ) : null}
    </>
  );

  /*
   * Selection actions belong to the thumb, not to the top of the page. They used
   * to render above the list, so selecting rows further down meant scrolling
   * back up to act on them — the whole interaction cost of bulk dismissal.
   * `Page` owns a sticky footer; this is what it is for.
   */
  const selectionFooter =
    mayWriteProducts && selectedSuggestionIds.size > 0 ? (
      <View
        style={[
          styles.bulkBar,
          { backgroundColor: colors.card, borderColor: colors.border },
        ]}
      >
        <Text
          accessibilityRole="text"
          style={[styles.helper, { color: colors.foreground }]}
        >
          المحدد: {formatArabicNumber(selectedSuggestionIds.size)}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`استبعاد ${formatArabicNumber(selectedSuggestionIds.size)} اقتراحًا محددًا`}
          disabled={bulkDismissPending}
          onPress={() => confirmBulkDismiss([...selectedSuggestionIds])}
          style={({ pressed }) => [
            styles.bulkBarAction,
            { opacity: pressed ? 0.7 : 1 },
          ]}
        >
          <Text style={[styles.link, { color: colors.destructive }]}>
            {bulkDismissPending ? "جارٍ الاستبعاد…" : "استبعاد المحدد"}
          </Text>
        </Pressable>
        {selectedReprocessableIds.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            disabled={batchReprocessPending || reprocessExtraction.isPending}
            onPress={() => void reprocessManyExtractions([...selectedSuggestionIds])}
            style={({ pressed }) => [
              styles.bulkBarAction,
              { opacity: pressed ? 0.7 : 1 },
            ]}
          >
            <Text style={[styles.link, { color: colors.primary }]}>
              {batchReprocessPending
                ? "جارٍ إرسال طلبات التحليل…"
                : `إعادة تحليل المحدد (${formatArabicNumber(selectedReprocessableIds.length)})`}
            </Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            setSelectedSuggestionIds(new Set());
            setReviewSelectionMode(false);
          }}
          style={({ pressed }) => [
            styles.bulkBarAction,
            { opacity: pressed ? 0.7 : 1 },
          ]}
        >
          <Text style={[styles.link, { color: colors.mutedForeground }]}>
            إلغاء التحديد
          </Text>
        </Pressable>
      </View>
    ) : undefined;

  return (
    <View style={styles.screen}>
      {activeTab === "extractions" ? (
      /*
       * The queue is a column of cards, not a dashboard: past ~880px a row's
       * photo strip and its reasons are far enough apart to lose the thread.
       * Same ceiling as the product and post detail screens.
       */
      <Page
        scroll={false}
        bottomPadding={0}
        stickyFooter={selectionFooter || reviewProgressFooter}
        contentMaxWidth={reviewScreen ? 880 : undefined}
      >
        <FlatList
          ref={reviewListRef}
          style={{ flex: 1 }}
          data={reviewListData}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => renderReviewRow(item)}
          extraData={reviewListExtraData}
          refreshControl={catalogRefreshControl}
          contentContainerStyle={styles.reviewListContent}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
          removeClippedSubviews={Platform.OS !== "web"}
          /*
           * A decision deletes the open row. Without this, everything below it
           * jumps up by a card height and the merchant loses their place in a
           * queue of hundreds. Native only: react-native-web's ScrollView has
           * no such prop and would forward an object to the DOM.
           */
          {...(Platform.OS === "web"
            ? {}
            : { maintainVisibleContentPosition: { minIndexForVisible: 0 } })}
          initialNumToRender={8}
          maxToRenderPerBatch={8}
          windowSize={5}
          /*
           * Rows differ in height (an open card is several screens tall), so the
           * jump lands close rather than exact; the failure callback keeps an
           * optimistic scroll from becoming a crash.
           */
          onScrollToIndexFailed={() => undefined}
          onEndReached={loadMoreReviewPage}
          onEndReachedThreshold={0.4}
          ListHeaderComponent={
            <>
              {pageHeader}

              <View style={styles.section}>
            {targetedSourceMessageId ? (
              <Panel style={styles.section}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: !requestPanelClosed }}
                  style={styles.disclosureAction}
                  onPress={() => setRequestPanelClosed((closed) => !closed)}
                >
                  <Text
                    style={[styles.sectionTitle, { color: colors.foreground }]}
                  >
                    {requestGroupIds.length > 1
                      ? "نتائج الطلب الجماعي"
                      : "نتائج الرسالة المحددة"}
                  </Text>
                  <Icon
                    name={requestPanelClosed ? "plus" : "minus"}
                    size={16}
                    color={colors.primary}
                  />
                </Pressable>
                {!requestPanelClosed ? (
                  <>
                    {requestGroupIds.length > 1 && groupSourceMessageIds ? (
                      <View style={styles.section}>
                        <DropdownField
                          label={`المجموعة ${formatArabicNumber(groupIndex + 1)} من ${formatArabicNumber(requestGroupIds.length)} — تغيير المجموعة`}
                          options={requestGroupIds.map((id, index) => ({
                            value: id,
                            label: `المجموعة ${formatArabicNumber(index + 1)}`,
                          }))}
                          value={targetedSourceMessageId}
                          onSelect={(id) => {
                            const index = requestGroupIds.indexOf(id);
                            if (index >= 0)
                              setGroupSelection({
                                request: groupSourceMessageIds,
                                index,
                              });
                          }}
                        />
                      </View>
                    ) : null}

                    <Text
                      style={[
                        styles.reviewGuidanceBody,
                        { color: colors.mutedForeground },
                      ]}
                    >
                      {targetedExtraction.isPending
                        ? "جارٍ التحقق من نتيجة الرسالة…"
                        : targetedExtraction.isError
                          ? "تعذّر التحقق من حالة الرسالة."
                          : targetJob?.status
                            ? targetJobLabels[targetJob.status]
                            : (targetJob?.outcome as
                                  string | null | undefined) === "quota_paused"
                              ? "توقّف تحليل هذه الرسالة مؤقتًا لانتهاء حصة الذكاء الاصطناعي لهذا الشهر. يُستأنف تلقائيًا، أو رقِّ خطتك لمتابعته الآن."
                              : targetJob?.outcome === "needs_text"
                                ? "لم نجد نصاً كافياً للتحليل في الرسائل المرتبطة."
                                : targetResults.length
                                  ? "النتائج جاهزة. اختر نتيجة لعرض تفاصيلها."
                                  : "لا توجد نتيجة مرتبطة بهذه الرسالة حالياً."}
                    </Text>
                    {targetedExtraction.isError || !targetResults.length ? (
                      <ActionButton
                        label="تحديث حالة الرسالة"
                        icon="refresh-cw"
                        secondary
                        compact
                        disabled={targetedExtraction.isFetching}
                        onPress={() => void targetedExtraction.refetch()}
                      />
                    ) : null}
                    {targetJob?.status === "waiting_association" ||
                    targetJob?.status === "failed" ? (
                      <ActionButton
                        label={
                          targetJob.groupJid
                            ? targetJob.status === "waiting_association"
                              ? "راجع ربط رسائل المجموعة"
                              : "راجع رسائل المجموعة"
                            : "فتح مصادر البيانات"
                        }
                        icon="arrow-right"
                        secondary
                        compact
                        onPress={() =>
                          router.push({
                            pathname: "/(tabs)/more/sources",
                            params: targetJob.groupJid
                              ? {
                                  reviewGroupJid: targetJob.groupJid,
                                  reviewGroupFilter: "issues",
                                  reviewMode:
                                    targetJob.status === "waiting_association"
                                      ? "link_reviews"
                                      : "messages",
                                  reviewRequestId: randomUUID(),
                                }
                              : {},
                          })
                        }
                      />
                    ) : null}
                    {targetResults.map((suggestion) => {
                      const expanded = requestDetailId === suggestion.id;
                      const title =
                        suggestion.classification === "product"
                          ? suggestion.extractedData.name?.trim() ||
                            "اقتراح منتج بدون اسم"
                          : "لم يُستخرج منتج من الرسالة";
                      return (
                        <View key={suggestion.id} style={styles.section}>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityState={{ expanded }}
                            accessibilityLabel={`${expanded ? "إخفاء تفاصيل" : "مراجعة"} ${title}`}
                            style={styles.disclosureAction}
                            onPress={() =>
                              setRequestDetailId(
                                expanded ? null : suggestion.id,
                              )
                            }
                          >
                            <View style={styles.productHeadingCopy}>
                              <Text
                                style={[
                                  styles.productName,
                                  { color: colors.foreground },
                                ]}
                              >
                                {title}
                              </Text>
                              <Text
                                style={[
                                  styles.helper,
                                  { color: colors.mutedForeground },
                                ]}
                              >
                                {extractionStatusLabel(suggestion)}
                              </Text>
                            </View>
                            <Text
                              style={[styles.link, { color: colors.primary }]}
                            >
                              {expanded ? "إخفاء التفاصيل" : "مراجعة"}
                            </Text>
                          </Pressable>
                          {expanded
                            ? renderExtractionCard(suggestion, false)
                            : null}
                        </View>
                      );
                    })}
                  </>
                ) : null}
              </Panel>
            ) : null}
            <ExtractionFilterTabs
              activeFilter={extractionFilter}
              counts={extractionCounts}
              dismissedCount={dismissedTotal}
              loading={extractions.isPending}
              unavailable={
                extractions.data === undefined && extractions.isError
              }
              onSelect={(filter) => {
                if (filter === extractionFilter) return;
                setExtractionFilter(filter);
                setSelectedSuggestionIds(new Set());
                setError("");
              }}
            />
            <View
              style={[
                styles.productSearchRow,
                {
                  backgroundColor: colors.card,
                  borderColor: colors.controlBorder,
                },
              ]}
            >
              <Icon name="search" size={18} color={colors.mutedForeground} />
              <CairoTextInput
                accessibilityLabel="البحث في الاقتراحات المحمّلة"
                value={reviewSearch}
                onChangeText={setReviewSearch}
                placeholder="ابحث بالاسم أو الوصف أو نص الرسالة"
                placeholderTextColor={colors.mutedForeground}
                style={[styles.productSearchInput, { color: colors.foreground }]}
                returnKeyType="search"
              />
              {reviewSearch ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="مسح البحث"
                  hitSlop={8}
                  onPress={() => setReviewSearch("")}
                >
                  <Icon name="x" size={17} color={colors.mutedForeground} />
                </Pressable>
              ) : null}
            </View>
            {(deferredReviewSearch || reviewTodayOnly) &&
            extractionSuggestions.length ? (
              <Text
                accessibilityRole="status"
                style={[styles.helper, { color: colors.mutedForeground }]}
              >
                {`${formatArabicNumber(reviewVisibleSuggestions.length)} من ${formatArabicNumber(extractionSuggestions.length)} في الصفحات المحمّلة`}
              </Text>
            ) : null}
            {extractionFilter === "updates" ? (
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                تعديلات مقترحة على منتجات معتمدة — اعتمدها أو ارفضها من البطاقة.
              </Text>
            ) : null}
            {mayWriteProducts &&
            extractionFilter === "pending" &&
            bulkApprovableSuggestions.length > 0 ? (
              <ProductBulkApproveBar
                count={bulkApprovableSuggestions.length}
                pending={bulkApprovingReady}
                progress={bulkApprovingReady ? bulkApproveProgress : null}
                onApprove={approveReadySuggestions}
              />
            ) : null}
            {needsWorkspaceCountryForCurrency ? (
              <View
                style={[
                  styles.compactBannerRow,
                  {
                    backgroundColor: colors.card,
                    borderColor: colors.warning,
                  },
                ]}
              >
                <Icon name="alert-circle" size={16} color={colors.warning} />
                <Text
                  style={[
                    styles.compactBannerText,
                    { color: colors.foreground },
                  ]}
                >
                  حدّد دولة المتجر لتحديد العملة تلقائيًا.
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="ضبط دولة المتجر"
                  disabled={saveWorkspaceCountry.isPending}
                  hitSlop={8}
                  onPress={() => setCountryPickerOpen(true)}
                  style={[
                    styles.priceOptionBadge,
                    {
                      backgroundColor: colors.secondary,
                      opacity: saveWorkspaceCountry.isPending ? 0.55 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.priceOptionBadgeText,
                      { color: colors.accentForeground },
                    ]}
                  >
                    {saveWorkspaceCountry.isPending ? "جارٍ الحفظ…" : "ضبط"}
                  </Text>
                </Pressable>
              </View>
            ) : null}
            {/*
              * One row of chips, scrolling sideways like the tab strip above.
              *
              * The old row stacked five text links that all looked alike — a
              * filter, two disclosures, a count and a mode that changes what a
              * tap on a card means. Chips carry their own state now, and the row
              * scrolls instead of wrapping: the four chips measure 474pt at
              * 13px, so they used to spill onto a second row and push the list
              * down by another 44pt. The three that matter most come first, so
              * they are on screen without a scroll; «أدوات المراجعة» peeks.
              *
              * Their outline is `controlBorder`, not `border`: 3.15:1 against
              * the page instead of 1.24:1, which is the difference between a
              * chip and a word.
              */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.reviewFilterScroll}
              contentContainerStyle={styles.reviewFilterRow}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: senderFiltersOpen }}
                style={[
                  styles.reviewFilterChip,
                  { borderColor: colors.controlBorder, backgroundColor: colors.card },
                ]}
                onPress={() => setSenderFiltersOpen((open) => !open)}
              >
                <Icon
                  name={senderFiltersOpen ? "chevron-up" : "chevron-down"}
                  size={14}
                  color={colors.primary}
                />
                <Text
                  style={[
                    styles.reviewFilterChipText,
                    { color: colors.foreground },
                  ]}
                >
                  {senderRoleFilter === "all"
                    ? "كل المرسلين"
                    : senderRoleLabels[senderRoleFilter]}
                </Text>
              </Pressable>
              {missingPriceCount > 0 || missingPriceOnly ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: missingPriceOnly }}
                  style={[
                    styles.reviewFilterChip,
                    {
                      borderColor: missingPriceOnly
                        ? colors.green
                        : colors.border,
                      backgroundColor: missingPriceOnly
                        ? colors.greenSoft
                        : colors.card,
                    },
                  ]}
                  onPress={() => {
                    setMissingPriceOnly((on) => !on);
                    setSelectedSuggestionIds(new Set());
                  }}
                >
                  <Text
                    style={[
                      styles.reviewFilterChipText,
                      {
                        color: missingPriceOnly
                          ? colors.green
                          : colors.foreground,
                      },
                    ]}
                  >
                    {missingPriceCount > 0
                      ? `بلا سعر · ${formatArabicNumber(missingPriceCount)}`
                      : "بلا سعر"}
                  </Text>
                </Pressable>
              ) : null}
              {mayWriteProducts &&
              extractionSuggestions.length > 0 &&
              extractionFilter !== "updates" &&
              extractionFilter !== "dismissed" ? (
                /*
                 * Same row, same grammar: selection is a chip that fills in
                 * when it is on, and «تحديد الظاهر» exists only inside it.
                 */
                <>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: reviewSelectionMode }}
                    style={[
                      styles.reviewSelectButton,
                      reviewSelectionMode
                        ? { backgroundColor: colors.primary }
                        : {
                            backgroundColor: colors.card,
                            borderColor: colors.controlBorder,
                          },
                    ]}
                    onPress={() => {
                      setReviewSelectionMode((open) => !open);
                      setSelectedSuggestionIds(new Set());
                    }}
                  >
                    <Icon
                      name={reviewSelectionMode ? "x" : "check-circle"}
                      size={15}
                      color={
                        reviewSelectionMode
                          ? colors.primaryForeground
                          : colors.primary
                      }
                    />
                    <Text
                      style={[
                        styles.reviewSelectButtonText,
                        {
                          color: reviewSelectionMode
                            ? colors.primaryForeground
                            : colors.primary,
                        },
                      ]}
                    >
                      {reviewSelectionMode ? "إنهاء التحديد" : "تحديد"}
                    </Text>
                  </Pressable>
                  {reviewSelectionMode && reviewVisibleSuggestions.length > 0 ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={
                        allVisibleReviewSelected
                          ? "إلغاء تحديد الاقتراحات الظاهرة"
                          : "تحديد الاقتراحات الظاهرة"
                      }
                      style={[
                        styles.reviewSelectButton,
                        {
                          backgroundColor: colors.card,
                          borderColor: colors.controlBorder,
                        },
                      ]}
                      onPress={toggleVisibleReviewSelection}
                    >
                      <Text
                        style={[
                          styles.reviewSelectButtonText,
                          { color: colors.foreground },
                        ]}
                      >
                        {allVisibleReviewSelected
                          ? "إلغاء تحديد الظاهر"
                          : `تحديد الظاهر · ${formatArabicNumber(
                              reviewVisibleSuggestions.length,
                            )}`}
                      </Text>
                    </Pressable>
                  ) : null}
                </>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: reviewToolsOpen }}
                style={[
                  styles.reviewFilterChip,
                  { borderColor: colors.controlBorder, backgroundColor: colors.card },
                ]}
                onPress={() => setReviewToolsOpen((open) => !open)}
              >
                <Icon
                  name={reviewToolsOpen ? "chevron-up" : "chevron-down"}
                  size={14}
                  color={colors.primary}
                />
                <Text
                  style={[
                    styles.reviewFilterChipText,
                    { color: colors.foreground },
                  ]}
                >
                  أدوات المراجعة
                </Text>
              </Pressable>
            </ScrollView>
            <Panel style={styles.section}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: diagnosticsOpen }}
                accessibilityLabel="التشخيص وجودة الاستخراج"
                style={styles.disclosureAction}
                onPress={() => setDiagnosticsOpen((open) => !open)}
              >
                <Text
                  style={[styles.sectionTitle, { color: colors.foreground }]}
                >
                  التشخيص{queueIssueSummary ? ` — ${queueIssueSummary}` : ""}
                </Text>
                <Icon
                  name={diagnosticsOpen ? "minus" : "plus"}
                  size={16}
                  color={colors.primary}
                />
              </Pressable>
              {diagnosticsOpen ? (
                <>
                  <ProductExtractionQueueStrip
                    counts={extractionQueue}
                    onOpenSources={() => router.push("/(tabs)/more/sources")}
                  />
                  <ProductQualityPanel />
                </>
              ) : null}
            </Panel>
            {reviewToolsOpen ? (
              <View style={styles.section}>
                <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                  الترتيب — يطبّق على الصفحات المحمّلة
                </Text>
                <View style={styles.reviewToolsRow}>
                  {(
                    [
                      ["newest", "الأحدث"],
                      ["oldest", "الأقدم"],
                      ["blocking", "الأكثر أسئلة"],
                    ] as const
                  ).map(([value, label]) => {
                    const selected = reviewSort === value;
                    return (
                      <Pressable
                        key={value}
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                        onPress={() => setReviewSort(value)}
                        style={[
                          styles.senderFilterChip,
                          {
                            backgroundColor: selected
                              ? colors.primary
                              : colors.secondary,
                            borderColor: selected
                              ? colors.primary
                              : colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.senderFilterLabel,
                            {
                              color: selected
                                ? colors.primaryForeground
                                : colors.mutedForeground,
                            },
                          ]}
                        >
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected: reviewTodayOnly }}
                    onPress={() => setReviewTodayOnly((on) => !on)}
                    style={[
                      styles.senderFilterChip,
                      {
                        backgroundColor: reviewTodayOnly
                          ? colors.primary
                          : colors.secondary,
                        borderColor: reviewTodayOnly
                          ? colors.primary
                          : colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.senderFilterLabel,
                        {
                          color: reviewTodayOnly
                            ? colors.primaryForeground
                            : colors.mutedForeground,
                        },
                      ]}
                    >
                      وصل اليوم
                    </Text>
                  </Pressable>
                </View>
                <ActionButton
                  label="إضافة رسائل للمراجعة"
                  icon="message-circle"
                  secondary
                  onPress={() => router.push("/(tabs)/more/sources")}
                />
              </View>
            ) : null}
            {senderRoleFilter !== "all" ? (
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                الأعداد في التبويبات تشمل جميع المرسلين.
              </Text>
            ) : null}
            {senderFiltersOpen ? (
              <View style={styles.senderFilterRow}>
                {(
                  Object.keys(senderRoleLabels) as Array<
                    keyof typeof senderRoleLabels
                  >
                ).map((role) => (
                  <Pressable
                    key={role}
                    accessibilityRole="button"
                    accessibilityState={{ selected: senderRoleFilter === role }}
                    onPress={() => {
                      setSenderRoleFilter(role);
                      setSenderFiltersOpen(false);
                      setSelectedSuggestionIds(new Set());
                    }}
                    style={({ pressed }) => [
                      styles.senderFilterChip,
                      {
                        backgroundColor:
                          senderRoleFilter === role
                            ? colors.primary
                            : colors.secondary,
                        borderColor:
                          senderRoleFilter === role
                            ? colors.primary
                            : colors.border,
                        opacity: pressed ? 0.75 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.senderFilterLabel,
                        {
                          color:
                            senderRoleFilter === role
                              ? colors.primaryForeground
                              : colors.mutedForeground,
                        },
                      ]}
                    >
                      {senderRoleLabels[role]}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            {extractionFilter === "updates" ? (
              <View style={styles.section}>
                {senderRoleFilter !== "all" ? (
                  <Text
                    style={[styles.helper, { color: colors.mutedForeground }]}
                  >
                    تصفية المرسل تطبّق على الاقتراحات أدناه، لا على قائمة
                    التحديثات.
                  </Text>
                ) : null}
                <DropdownField
                  label="حالة مقترحات التحديث"
                  value={proposalFilter}
                  options={[
                    { value: "proposed", label: "بانتظار القرار" },
                    { value: "accepted", label: "معتمدة" },
                    { value: "rejected", label: "مرفوضة" },
                    { value: "expired", label: "منتهية" },
                    { value: "all", label: "كل الحالات" },
                  ]}
                  onSelect={(value) =>
                    setProposalFilter(value as typeof proposalFilter)
                  }
                />
                {changeProposals.isRefetchError && changeProposals.data ? (
                  <ProductRefreshNotice
                    fetching={changeProposals.isFetching}
                    onRetry={() => void changeProposals.refetch()}
                  />
                ) : null}
                <ChangeProposalList
                  proposals={
                    changeProposals.data?.pages.flatMap(
                      (page) => page.proposals,
                    ) ?? []
                  }
                  loading={changeProposals.isLoading}
                  error={
                    changeProposals.isError && !changeProposals.data
                      ? "تعذر تحميل مقترحات التحديث. اسحب للتحديث أو أعد المحاولة."
                      : null
                  }
                  pending={decideProposal.isPending || bulkAcceptingProposals}
                  bulkProgress={
                    bulkAcceptingProposals ? bulkProposalProgress : null
                  }
                  onDecide={(proposalId, decision) =>
                    decideProposal.mutate({ proposalId, decision })
                  }
                  onAcceptAll={(ids) => decideLoadedProposals(ids, "accepted")}
                  onRejectAll={(ids) => decideLoadedProposals(ids, "rejected")}
                  onRetry={() => void changeProposals.refetch()}
                />
                {changeProposals.isFetchNextPageError ? (
                  <Text
                    accessibilityRole="alert"
                    style={{ color: colors.destructive }}
                  >
                    تعذر تحميل الصفحة التالية. حاول مرة أخرى.
                  </Text>
                ) : null}
                {changeProposals.hasNextPage ? (
                  <ActionButton
                    label={
                      changeProposals.isFetchingNextPage
                        ? "جارٍ تحميل المزيد…"
                        : changeProposals.isFetchNextPageError
                          ? "إعادة تحميل الصفحة التالية"
                          : "تحميل المزيد من التحديثات"
                    }
                    icon="refresh-cw"
                    secondary
                    disabled={changeProposals.isFetchingNextPage}
                    onPress={() => void changeProposals.fetchNextPage()}
                  />
                ) : null}
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  الاقتراحات المصدرية للتحديثات
                </Text>
              </View>
            ) : null}
            {extractionFilter === "not_product" ? (
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                {NOT_PRODUCT_FILTER_NOTE}
              </Text>
            ) : null}
            {extractionFilter === "dismissed" && extractions.data !== undefined ? (
              <Text accessibilityRole="status" style={[styles.helper, { color: colors.mutedForeground }]}>
                النتائج المستبعدة{senderRoleFilter !== "all" ? " للمرسل المحدد" : ""}: {formatArabicNumber(extractionPagination.total)}
              </Text>
            ) : null}
            {extractionPagination.total > extractionSuggestions.length ? (
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                المعروض {formatArabicNumber(extractionSuggestions.length)} من{" "}
                {formatArabicNumber(extractionPagination.total)}
              </Text>
            ) : null}
            {extractions.data !== undefined && extractionPagination.nextOffset === null &&
            extractionPagination.total > extractionSuggestions.length ? (
              <Text accessibilityRole="status" style={[styles.helper, { color: colors.mutedForeground }]}>
                وصلت إلى حد عرض النتائج. استخدم تصفية المرسل أو راجع بعض الاقتراحات لإظهار المزيد.
              </Text>
            ) : null}
            {bulkDismissResults.length > 0 ? (
              <Panel style={styles.section}>
                <Text
                  accessibilityRole="status"
                  style={[styles.helper, { color: colors.foreground }]}
                >
                  نتائج الاستبعاد
                </Text>
                {bulkDismissResults.map((result) => (
                  <Text
                    key={result.id}
                    style={[
                      styles.helper,
                      {
                        color: result.error
                          ? colors.destructive
                          : colors.mutedForeground,
                      },
                    ]}
                  >
                    {result.label}: {result.error ?? "استُبعد"}
                  </Text>
                ))}
                <ActionButton
                  label="إخفاء النتائج"
                  icon="x"
                  secondary
                  compact
                  onPress={() => setBulkDismissResults([])}
                />
              </Panel>
            ) : null}
            {extractions.isRefetchError && extractions.data !== undefined ? (
              <ProductRefreshNotice
                fetching={extractions.isFetching}
                onRetry={() => void extractions.refetch()}
              />
            ) : null}
            {extractions.isError && extractions.data === undefined ? (
              <View
                style={[
                  styles.inventoryHistory,
                  { borderColor: colors.destructive },
                ]}
              >
                <Text
                  accessibilityRole="alert"
                  style={[styles.helper, { color: colors.destructive }]}
                >
                  {formatUserErrorMessage(
                    extractions.error,
                    "تعذر تحميل اقتراحات المنتجات.",
                  )}
                </Text>
                <ActionButton
                  label="إعادة تحميل الاقتراحات"
                  icon="refresh-cw"
                  secondary
                  onPress={() => void extractions.refetch()}
                />
              </View>
            ) : extractions.isPending ? (
              /*
               * The shape of what is coming, not three anonymous bars: a
               * thumbnail, a name, a price, a footer. A merchant waiting two
               * seconds should recognise the card they are about to get.
               */
              <View
                accessibilityRole="progressbar"
                accessibilityLabel="جارٍ تحميل الاقتراحات"
                style={styles.section}
              >
                {[0, 1].map((index) => (
                  <Panel key={index} style={styles.reviewCardSkeleton}>
                    <View style={styles.reviewSkeletonRow}>
                      <Skeleton width={56} height={56} radius={12} />
                      <View style={styles.reviewSkeletonCopy}>
                        <Skeleton width="85%" height={18} />
                        <Skeleton width="60%" height={13} />
                      </View>
                    </View>
                    <Skeleton width="40%" height={16} />
                    <Skeleton width="100%" height={36} radius={12} />
                  </Panel>
                ))}
              </View>
            ) : null}
              </View>
            </>
          }
          ListFooterComponent={
            <View style={styles.section}>
              {reviewListLoading ? null : reviewVisibleSuggestions.length ? (
              <>
                {extractions.isFetchNextPageError ? (
                  <Text
                    accessibilityRole="alert"
                    style={[styles.helper, { color: colors.destructive }]}
                  >
                    تعذر تحميل الصفحة التالية. حاول مرة أخرى.
                  </Text>
                ) : null}
                {extractionPagination.nextOffset !== null ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="تحميل المزيد من الاقتراحات"
                    disabled={extractions.isFetchingNextPage}
                    hitSlop={10}
                    onPress={() => void extractions.fetchNextPage()}
                    style={({ pressed }) => [
                      styles.loadMore,
                      {
                        borderColor: colors.controlBorder,
                        opacity:
                          pressed || extractions.isFetchingNextPage ? 0.7 : 1,
                      },
                    ]}
                  >
                    <Text style={[styles.link, { color: colors.primary }]}>
                      {extractions.isFetchingNextPage
                        ? "جارٍ تحميل المزيد..."
                        : `تحميل المزيد (${formatArabicNumber(
                            Math.max(
                              0,
                              extractionPagination.total -
                                extractionSuggestions.length,
                            ),
                          )})`}
                    </Text>
                  </Pressable>
                ) : null}
              </>
            ) : senderRoleFilter !== "all" ? (
              <View style={styles.section}>
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  لا توجد اقتراحات لهذا المرسل في هذه القائمة.
                </Text>
                <ActionButton
                  label="عرض جميع المرسلين"
                  icon="x"
                  secondary
                  compact
                  onPress={() => setSenderRoleFilter("all")}
                />
              </View>
            ) : extractionSuggestions.length > 0 ? (
              <Panel style={styles.section}>
                <Text style={[styles.helper, { color: colors.foreground }]}>
                  لا شيء في الصفحات المحمّلة يطابق البحث أو «وصل اليوم».
                </Text>
                <ActionButton
                  label="مسح البحث والفلاتر"
                  icon="x"
                  secondary
                  compact
                  onPress={() => {
                    setReviewSearch("");
                    setReviewTodayOnly(false);
                  }}
                />
              </Panel>
            ) : extractionFilter === "updates" ? (
              /*
               * A decided-on tab that renders nothing reads as a broken screen.
               * The line above says what the tab is for; this one says there is
               * nothing to act on right now.
               */
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                لا توجد تحديثات مقترحة على منتجاتك الآن. ستظهر هنا عندما تقرأ
                رسالة جديدة بيانات تخالف منتجًا معتمدًا.
              </Text>
            ) : (
              /*
               * An empty queue is the first thing a new merchant sees, and it
               * used to be one grey sentence. The screen already owns both ways
               * to fill it (the sources screen and the connected-account scan),
               * so the empty state offers them instead of describing itself.
               */
              <Panel style={styles.section}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <Icon
                    name="message-circle"
                    size={20}
                    color={colors.mutedForeground}
                  />
                  <Text
                    style={[
                      styles.helper,
                      { color: colors.foreground, flex: 1 },
                    ]}
                  >
                    {extractionFilterDefinition.emptyMessage}
                  </Text>
                </View>
                <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                  {extractionFilter === "pending"
                    ? "اختر رسائل من مجموعة واتساب ليقرأها الاستخراج ويضعها هنا، أو افحص منشورات حساب متصل."
                    : "ستظهر الاقتراحات هنا بعد أن يقرأ الاستخراج رسالة جديدة."}
                </Text>
                <ActionButton
                  label="إضافة رسائل للمراجعة"
                  icon="message-circle"
                  onPress={() => router.push("/(tabs)/more/sources")}
                />
                {extractionFilter === "pending" ? (
                  <ActionButton
                    label="افحص محتوى حساب متصل"
                    icon="search"
                    secondary
                    onPress={() => setScanPanelOpen(true)}
                  />
                ) : null}
              </Panel>
            )}
            {extractionFilter === "pending" &&
            extractionSuggestions.length > 0 ? (
              <Text
                style={[
                  styles.reviewSafetyNote,
                  { color: colors.mutedForeground },
                ]}
              >
                لن يستخدم الرد الآلي أي اقتراح قبل اعتماده.
              </Text>
            ) : null}
            <ConnectedAccountsScanPanel
              open={scanPanelOpen}
              onToggleOpen={() => setScanPanelOpen((open) => !open)}
              connectionsPending={connections.isPending}
              connectionsError={connections.isError}
              scanAccounts={scanAccounts}
              activeScanPlatform={activeScanPlatform}
              activeScanAccount={activeScanAccount}
              activeScanOperation={activeScanOperation}
              scanPending={scanConnectedPosts.isPending}
              analysisSummary={analysisSummary}
              scannedPosts={scannedPosts}
              extractPending={extractScannedPost.isPending}
              extractingPostId={extractScannedPost.variables?.post.id ?? null}
              onSelectPlatform={(platform) => {
                setSelectedScanPlatform(platform);
                setSelectedScanOperation(
                  platform === "whatsapp" ? "messages" : "posts",
                );
                setScannedPosts([]);
                setAnalysisSummary("");
                setError("");
              }}
              onSelectOperation={setSelectedScanOperation}
              onStartScanPosts={(platform) =>
                scanConnectedPosts.mutate(platform)
              }
              onExtractPost={(platform, post) =>
                extractScannedPost.mutate({ platform, post })
              }
              onClearScanFeedback={() => {
                setError("");
                setAnalysisSummary("");
                setScannedPosts([]);
              }}
              onError={setError}
            />
              <ProductCandidatePostsPanel
                visible={activeTab === "extractions"}
                userId={userId}
                importing={importPost.isPending}
                pendingPostId={importPost.variables ?? null}
                onImport={(postId) => importPost.mutate(postId)}
              />
            </View>
          }
        />
      </Page>
      ) : (
      <Page scroll={false} bottomPadding={0}>
        <FlatList
          style={{ flex: 1 }}
          data={
            !catalog.isError && !catalog.isPending ? visibleProducts : []
          }
          keyExtractor={(product) => product.id}
          refreshControl={catalogRefreshControl}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
          initialNumToRender={8}
          maxToRenderPerBatch={8}
          windowSize={5}
          removeClippedSubviews={Platform.OS !== "web"}
          contentContainerStyle={{
            gap: 10,
            paddingBottom: selectedProducts.length
              ? 184 + insets.bottom
              : 112 + insets.bottom,
          }}
          ListHeaderComponent={
          <View style={styles.section}>
            {pageHeader}
            <Panel style={styles.catalogToolbar}>
              <View
                style={[
                  styles.productSearchRow,
                  {
                    backgroundColor: colors.background,
                    borderColor: colors.controlBorder,
                  },
                ]}
              >
                <Icon name="search" size={18} color={colors.mutedForeground} />
                <CairoTextInput
                  accessibilityLabel="البحث في المنتجات"
                  value={productSearch}
                  onChangeText={setProductSearch}
                  placeholder="ابحث بالاسم أو الرمز أو الوصف"
                  placeholderTextColor={colors.mutedForeground}
                  style={[
                    styles.productSearchInput,
                    { color: colors.foreground },
                  ]}
                  returnKeyType="search"
                />
                {productSearch ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="مسح البحث"
                    onPress={() => setProductSearch("")}
                    hitSlop={8}
                  >
                    <Icon name="x" size={17} color={colors.mutedForeground} />
                  </Pressable>
                ) : null}
              </View>
              <View style={styles.catalogActions}>
                {mayWriteProducts ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="إضافة منتج"
                    testID="product-add"
                    onPress={openManualProductCreate}
                    style={({ pressed }) => [
                      styles.addButton,
                      {
                        backgroundColor: colors.primary,
                        opacity: pressed ? 0.84 : 1,
                      },
                    ]}
                  >
                    <Icon
                      name="plus"
                      size={16}
                      color={colors.primaryForeground}
                    />
                    <Text
                      style={[
                        styles.addButtonText,
                        { color: colors.primaryForeground },
                      ]}
                    >
                      إضافة منتج
                    </Text>
                  </Pressable>
                ) : null}
                {activeTab === "all" || activeTab === "active" ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      productSelectionMode
                        ? "إخفاء أدوات التحديد"
                        : selectedProductIds.size > 0
                          ? "متابعة تحديد المنتجات"
                          : "تحديد منتجات للنشر"
                    }
                    accessibilityState={{ selected: productSelectionMode }}
                    onPress={() => {
                      setProductSelectionMode((mode) => !mode);
                      setError("");
                    }}
                    style={({ pressed }) => [
                      styles.catalogSecondaryAction,
                      {
                        backgroundColor: productSelectionMode
                          ? colors.accent
                          : colors.background,
                        borderColor: productSelectionMode
                          ? colors.primary
                          : colors.border,
                        opacity: pressed ? 0.78 : 1,
                      },
                    ]}
                  >
                    {/* Selection mode fills this chip with `accent`, so the
                        label uses the token that clears AA on it. */}
                    <Icon
                      name={productSelectionMode ? "x" : "check-circle"}
                      size={15}
                      color={
                        productSelectionMode
                          ? colors.accentForeground
                          : colors.primary
                      }
                    />
                    <Text
                      style={[
                        styles.catalogSecondaryActionText,
                        {
                          color: productSelectionMode
                            ? colors.accentForeground
                            : colors.primary,
                        },
                      ]}
                    >
                      {productSelectionMode
                        ? "إخفاء التحديد"
                        : selectedProductIds.size > 0
                          ? "متابعة التحديد"
                          : "تحديد للنشر"}
                    </Text>
                  </Pressable>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    reviewBadge.isError
                      ? "مراجعة المنتجات، تعذر تحديث العدد"
                      : badgeCount !== null && badgeCount > 0
                        ? `مراجعة المنتجات، ${formatArabicNumber(badgeCount)} بانتظار القرار`
                        : reviewBadge.isPending
                          ? "مراجعة المنتجات، جارٍ التحقق من العدد"
                          : "مراجعة المنتجات"
                  }
                  onPress={() => router.push("/product-review")}
                  style={({ pressed }) => [
                    styles.catalogSecondaryAction,
                    {
                      backgroundColor: colors.background,
                      borderColor: colors.controlBorder,
                      opacity: pressed ? 0.78 : 1,
                    },
                  ]}
                >
                  <Icon name="check-circle" size={15} color={colors.primary} />
                  <Text
                    style={[
                      styles.catalogSecondaryActionText,
                      { color: colors.primary },
                    ]}
                  >
                    مراجعة المنتجات
                  </Text>
                  {reviewBadge.isError ? (
                    <Icon
                      name="alert-circle"
                      size={14}
                      color={colors.warning}
                    />
                  ) : badgeCount !== null && badgeCount > 0 ? (
                    <View
                      style={{
                        backgroundColor: colors.secondary,
                        minWidth: 22,
                        minHeight: 22,
                        borderRadius: 11,
                        alignItems: "center",
                        justifyContent: "center",
                        paddingHorizontal: 5,
                      }}
                    >
                      <Text
                        style={{
                          color: colors.foreground,
                          fontWeight: "800",
                          fontSize: 12,
                        }}
                      >
                        {formatArabicNumber(badgeCount)}
                      </Text>
                    </View>
                  ) : reviewBadge.isPending && scopeReady ? (
                    <Text style={{ color: colors.mutedForeground }}>…</Text>
                  ) : null}
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="المزيد من خيارات الكتالوج"
                  accessibilityState={{ expanded: catalogToolsOpen }}
                  onPress={() => setCatalogToolsOpen((open) => !open)}
                  style={({ pressed }) => [
                    styles.catalogSecondaryAction,
                    {
                      backgroundColor: colors.background,
                      borderColor: colors.controlBorder,
                      opacity: pressed ? 0.78 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.catalogSecondaryActionText,
                      { color: colors.foreground },
                    ]}
                  >
                    المزيد
                  </Text>
                  <Icon
                    name={catalogToolsOpen ? "chevron-up" : "chevron-down"}
                    size={15}
                    color={colors.mutedForeground}
                  />
                </Pressable>
              </View>
              {catalogToolsOpen ? (
                <View style={styles.catalogToolsMenu}>
                  <ActionButton
                    label="استيراد المنتجات من ملف CSV"
                    icon="file-text"
                    secondary
                    compact
                    onPress={() => {
                      setCatalogToolsOpen(false);
                      setCsvImportVisible(true);
                    }}
                  />
                  {visibleProducts.length > 0 ? (
                    <ActionButton
                      label={`تصدير الكتالوج CSV (${formatArabicNumber(visibleProducts.length)})`}
                      icon="download"
                      secondary
                      compact
                      onPress={() => {
                        setCatalogToolsOpen(false);
                        const csv = buildProductsCsv(visibleProducts);
                        const stamp = new Date().toISOString().slice(0, 10);
                        void deliverCsvExport(
                          `menaflow-products-${stamp}.csv`,
                          csv,
                          "تصدير كتالوج المنتجات",
                        )
                          .then((outcome) => {
                            if (outcome === "downloaded") {
                              showAppNotice({
                                title: "تم تصدير الكتالوج",
                                message: `تم تنزيل ملف CSV يحتوي على ${formatArabicNumber(visibleProducts.length)} منتج.`,
                                tone: "success",
                              });
                            }
                          })
                          .catch((exportError) => {
                            showAppNotice({
                              title: "تعذر التصدير",
                              message: formatUserErrorMessage(
                                exportError,
                                "تعذّر تصدير ملف المنتجات حاليًا.",
                              ),
                              tone: "error",
                            });
                          });
                      }}
                    />
                  ) : null}
                </View>
              ) : null}
              <CatalogTabs
                activeTab={activeTab}
                counts={tabCounts}
                onSelect={selectCatalogTab}
              />
              {productSelectionMode ? (
                <View
                  style={[
                    styles.selectionActions,
                    {
                      backgroundColor: colors.background,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  <View style={styles.selectionCopy}>
                    <Text
                      style={[
                        styles.selectionTitle,
                        { color: colors.foreground },
                      ]}
                    >
                      {selectedProducts.length
                        ? `تم تحديد ${formatArabicNumber(selectedProducts.length)} منتج`
                        : "اختر منتجات جاهزة للنشر"}
                    </Text>
                    <Text
                      style={[
                        styles.selectionHint,
                        { color: colors.mutedForeground },
                      ]}
                    >
                      مفعّلة ومكتملة فقط · حد{" "}
                      {formatArabicNumber(MAX_SELECTED_PRODUCTS)}
                    </Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      selectedAllVisible
                        ? "إلغاء تحديد المنتجات المعروضة"
                        : "تحديد المنتجات الجاهزة المعروضة"
                    }
                    accessibilityState={{
                      selected: selectedAllVisible,
                      disabled: selectableVisibleProducts.length === 0,
                    }}
                    disabled={selectableVisibleProducts.length === 0}
                    onPress={toggleAllVisibleProducts}
                    style={({ pressed }) => [
                      styles.selectAll,
                      {
                        opacity:
                          selectableVisibleProducts.length === 0
                            ? 0.45
                            : pressed
                              ? 0.7
                              : 1,
                      },
                    ]}
                  >
                    <Icon
                      name={selectedAllVisible ? "x" : "check"}
                      size={15}
                      color={colors.primary}
                    />
                    <Text style={[styles.link, { color: colors.primary }]}>
                      {selectedAllVisible ? "إلغاء المعروض" : "تحديد المعروض"}
                    </Text>
                  </Pressable>
                </View>
              ) : null}
            </Panel>
            {catalog.isRefetchError && catalog.data !== undefined ? (
              <ProductRefreshNotice
                fetching={catalog.isFetching}
                onRetry={() => void catalog.refetch()}
              />
            ) : null}
            {catalog.isError && catalog.data === undefined ? (
              <Panel
                style={[styles.catalogError, { borderColor: colors.border }]}
              >
                <View
                  style={[
                    styles.catalogErrorIcon,
                    { backgroundColor: colors.secondary },
                  ]}
                >
                  <Icon
                    name="alert-circle"
                    size={22}
                    color={colors.destructive}
                  />
                </View>
                <Text
                  accessibilityRole="alert"
                  style={[
                    styles.catalogErrorTitle,
                    { color: colors.foreground },
                  ]}
                >
                  تعذر تحميل المنتجات
                </Text>
                <Text
                  style={[
                    styles.catalogErrorBody,
                    { color: colors.mutedForeground },
                  ]}
                >
                  {catalogLoadErrorMessage(catalog.error)}
                </Text>
                <ActionButton
                  label={
                    catalog.isFetching ? "جارٍ التحقق..." : "إعادة المحاولة"
                  }
                  icon={catalog.isFetching ? "clock" : "refresh-cw"}
                  disabled={catalog.isFetching}
                  onPress={() => void catalog.refetch()}
                />
              </Panel>
            ) : catalog.isPending ? (
              <View
                accessible
                accessibilityLabel="جارٍ تجهيز كتالوجك"
                style={styles.productSkeletonList}
              >
                {[0, 1].map((index) => (
                  <Panel
                    key={`product-skeleton-${index}`}
                    style={styles.productCard}
                  >
                    <View style={styles.productHeading}>
                      <Skeleton width={22} height={22} radius={7} />
                      <Skeleton width="55%" height={14} radius={6} />
                      <Skeleton width={54} height={18} radius={9} />
                    </View>
                    <Skeleton width="100%" height={10} radius={5} />
                    <Skeleton width="72%" height={10} radius={5} />
                    <Skeleton width={92} height={26} radius={9} />
                  </Panel>
                ))}
              </View>
            ) : null}
          </View>
          }
          renderItem={({ item: product }) => (
            <ProductCard
              product={product}
              selected={selectedProductIds.has(product.id)}
              showSelection={productSelectionMode}
              selectionDisabledReason={productPublicationDisabledReason(
                product,
              )}
              onToggleSelection={() => toggleProductSelection(product.id)}
              onOpen={() =>
                router.push({
                  pathname: "/product/[id]",
                  params: { id: product.id },
                })
              }
              onShare={() => {
                const text = formatProductShareText(product);
                void shareTextContent(text, product.name.trim() || "منتج")
                  .then((outcome) => {
                    if (outcome === "copied") {
                      showAppNotice({
                        title: "تم نسخ بطاقة المنتج",
                        message:
                          "يمكنك لصقها مباشرة في واتساب أو أي محادثة.",
                        tone: "success",
                      });
                    }
                  })
                  .catch((shareError) => {
                    showAppNotice({
                      title: "تعذرت المشاركة",
                      message: formatUserErrorMessage(
                        shareError,
                        "تعذّرت مشاركة بطاقة المنتج حاليًا.",
                      ),
                      tone: "error",
                    });
                  });
              }}
              onEdit={(field) => openProductWorkspace(product.id, field)}
            />
          )}
          ListEmptyComponent={
            !catalog.isError && !catalog.isPending ? (
            productSearch.trim() ? (
              <View style={{ gap: 10 }}>
                <EmptyState
                  icon="search"
                  title="لا توجد نتائج مطابقة"
                  body="جرّب اسمًا أو رمزًا أو كلمة من وصف المنتج."
                />
                <ActionButton
                  label="مسح البحث"
                  icon="refresh-cw"
                  secondary
                  onPress={() => setProductSearch("")}
                />
              </View>
            ) : (
              <Panel style={styles.catalogEmptyPanel}>
                <EmptyState
                  icon={
                    activeTab === "archived"
                      ? "package"
                      : activeTab === "drafts"
                        ? "file-text"
                        : activeTab === "active"
                          ? "check-circle"
                          : "package"
                  }
                  title={
                    activeTab === "archived"
                      ? "الأرشيف فارغ"
                      : activeTab === "drafts"
                        ? "لا توجد مسودات"
                        : activeTab === "active"
                          ? "لا توجد منتجات مفعّلة"
                          : "ابدأ كتالوج منتجاتك"
                  }
                  body={
                    activeTab === "archived"
                      ? "ستظهر هنا المنتجات التي تؤرشفها لاحقًا."
                      : activeTab === "drafts"
                        ? "ستظهر هنا المنتجات الجديدة والمنتجات التي تنتظر استكمال بياناتها."
                        : activeTab === "active"
                          ? "راجع بيانات المنتج ثم فعّله ليصبح جاهزًا للاستخدام."
                          : "أضف منتجًا يدويًا أو راجع اقتراحًا مستخرجًا من رسائلك ومنشوراتك."
                  }
                />
                <View style={styles.catalogEmptyActions}>
                  {mayWriteProducts ? (
                    <ActionButton
                      label="إضافة منتج"
                      icon="plus"
                      secondary
                      onPress={openManualProductCreate}
                    />
                  ) : null}
                  <ActionButton
                    label="مراجعة الاقتراحات"
                    icon="search"
                    onPress={() => router.push("/product-review")}
                  />
                </View>
              </Panel>
            )
            ) : undefined
          }
          ListFooterComponent={
            publishWorkflow.requestKey ? (
              <ProductPublicationStatus
                snapshot={publication.data ?? null}
                loading={publication.isPending || publication.isRefetching}
                error={
                  publication.isError
                    ? formatUserErrorMessage(
                        publication.error,
                        "تعذر تحميل حالة النشر.",
                      )
                    : null
                }
                pending={retryPublication.isPending}
                onRetry={(jobIds) => retryPublication.mutate(jobIds)}
                productNames={
                  new Map(allProducts.map((product) => [product.id, product.name]))
                }
              />
            ) : undefined
          }
        />
      </Page>
      )}
      {selectedProducts.length > 0 ? (
        <Panel
          style={[
            styles.publishBar,
            {
              start: 12,
              end: 12,
              bottom: insets.bottom + (Platform.OS === "web" ? 96 : 72),
            },
          ]}
        >
          <View style={styles.publishBarCopy}>
            <Text
              style={[styles.publishBarCount, { color: colors.foreground }]}
            >
              {arabicCountPhrase(selectedProducts.length, {
                one: "منتج واحد محدد",
                two: "منتجان محددان",
                few: "منتجات محددة",
                many: "منتجاً محدداً",
              })}
            </Text>
            <Text
              style={[styles.publishBarHint, { color: colors.mutedForeground }]}
            >
              {hiddenSelectedCount > 0
                ? `منها ${formatArabicNumber(hiddenSelectedCount)} خارج نتائج البحث الحالية`
                : blockedSelectedCount > 0
                  ? `${arabicCountPhrase(blockedSelectedCount, {
                      one: "منتج واحد",
                      two: "منتجان",
                      few: "منتجات",
                      many: "منتجاً",
                    })} بلا بيانات مطلوبة للنشر`
                  : "راجع المحتوى والحسابات قبل النشر"}
            </Text>
          </View>
          <ActionButton
            label="مراجعة النشر"
            icon="send"
            onPress={publishWorkflow.openReview}
          />
        </Panel>
      ) : null}
      <ProductCsvImportModal
        visible={csvImportVisible}
        userId={userId}
        onClose={() => setCsvImportVisible(false)}
        onImported={() => selectCatalogTab("drafts")}
      />
      <ProductPublishDialog
        workflow={publishWorkflow}
        products={selectedProducts}
      />
      <CountryPickerModal
        visible={countryPickerOpen}
        selectedCountry={
          (extractionWorkspaceCountry?.trim().toUpperCase() ||
            "YE") as CountryCode
        }
        businessCountry
        onSelectCountry={(country) => saveWorkspaceCountry.mutate(country)}
        onClose={() => setCountryPickerOpen(false)}
      />
    </View>
  );
}
