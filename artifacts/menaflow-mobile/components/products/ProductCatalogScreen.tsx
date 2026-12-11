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
import { productRequestGroupIds } from "@/lib/product-request-navigation";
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
import { bulkApprovableProductSuggestions } from "@/lib/product-review-editor-price";
import { randomUUID } from "expo-crypto";
import {
  Linking,
  Pressable,
  Platform,
  RefreshControl,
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
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { isLocalAuthDisabled } from "@/constants/auth";
import { POLL_LIST_MS } from "@/lib/poll-intervals";
import { productExtractionReprocessNotice } from "@/lib/product-extraction-card-copy";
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
  getProductCandidates,
  getProductCatalog,
  getWhatsAppProductExtractions,
  importProductCandidate,
  reviewProductExtraction,
  proposeProductUpdate,
  reprocessProductExtraction,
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

const MAX_SELECTED_PRODUCTS = 50;

/**
 * Why the «ليست منتجات» slice exists at all. Without this the merchant reads
 * twenty rejections as twenty failures of the feature.
 */
const senderRoleLabels: Record<
  "all" | "merchant" | "customer" | "unknown",
  string
> = {
  all: "كل المصادر",
  merchant: "التاجر",
  customer: "العميل",
  unknown: "غير معروف",
};

/**
 * The draft a one-tap approval creates from a suggestion.
 *
 * It is a draft. The server refuses any other status on this endpoint, and
 * publication needs an active, verified product — the payload used to ask for
 * `active` anyway, and the card then told the merchant his product was in the
 * active catalog while it sat in drafts.
 */
function catalogDraftFromSuggestion(
  suggestion: ProductExtractionSuggestion,
): ProductDraft {
  return {
    ...draftFromExtraction(suggestion),
    mediaUrls: reviewSourcePreviews(suggestion.sources).map(
      (preview) => preview.id,
    ),
  };
}

const NOT_PRODUCT_FILTER_NOTE =
  "رسائل لم يجد فيها الاستخراج منتجًا، وليست عمل مراجعة. راجعها عند الحاجة فقط.";

function catalogLoadErrorMessage(error: unknown): string {
  return formatUserErrorMessage(
    error,
    "تعذر تحميل بيانات المنتجات. تحقق من اتصال الإنترنت ثم أعد المحاولة.",
  );
}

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
  const [senderFiltersOpen, setSenderFiltersOpen] = useState(false);
  const [catalogToolsOpen, setCatalogToolsOpen] = useState(false);
  const [scanPanelOpen, setScanPanelOpen] = useState(false);
  const [candidatePostsOpen, setCandidatePostsOpen] = useState(false);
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
  const [candidateSearch, setCandidateSearch] = useState("");
  const deferredCandidateSearch = useDeferredValue(candidateSearch.trim());
  const candidatesKey = [
    "product-post-candidates",
    userId ?? "local",
    activeWorkspaceId,
    deferredCandidateSearch,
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
  }, [extractionFilter, senderRoleFilter]);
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
  const candidates = useInfiniteQuery({
    queryKey: candidatesKey,
    queryFn: ({ pageParam }) =>
      getProductCandidates(pageParam, deferredCandidateSearch),
    initialPageParam: 0,
    getNextPageParam: (page) => page.nextOffset ?? undefined,
    enabled:
      isFocused &&
      activeTab === "extractions" &&
      candidatePostsOpen &&
      scopeReady &&
      (isLocalAuthDisabled || Boolean(userId)),
    retry: false,
    refetchInterval: 45 * 60_000,
  });
  // Paged on the server. `getNextPageParam` returns `undefined` once the last
  // page has been read, which is what stops the "load more" button appearing.
  const extractions = useInfiniteQuery({
    queryKey: extractionsKey,
    queryFn: ({ pageParam }) =>
      getWhatsAppProductExtractions({
        ...extractionFilterDefinition.query,
        ...(senderRoleFilter !== "all" ? { senderRole: senderRoleFilter } : {}),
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
      },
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
    }) =>
      createExtractionProductDraft(
        suggestion.id,
        {
          ...catalogDraftFromSuggestion(suggestion),
          ...(answers?.currency ? { currency: answers.currency } : {}),
          ...(answers?.availability
            ? { availability: answers.availability }
            : {}),
        },
        undefined,
        answers?.variants,
      ),
    onSuccess: async (product, { answers }) => {
      await refresh();
      setError("");
      // A draft, said plainly: it is in the catalog, and it is not published
      // and not active until the merchant reviews and activates it.
      const created = answers?.variants?.length ?? 1;
      showAppNotice({
        title: created > 1 ? "تم حفظ المسودات" : "تم حفظ المسودة",
        message:
          created > 1
            ? `أُنشئت ${formatArabicNumber(created)} مسودات — مسودة لكل حجم. راجعها وفعّلها من تبويب المسودات قبل النشر.`
            : `أُنشئت مسودة «${product.name}». راجعها وفعّلها من تبويب المسودات قبل النشر.`,
        tone: "success",
      });
    },
    onError: (cause) =>
      setError(
        formatUserErrorMessage(cause, "تعذّر حفظ المسودة الآن. حاول مرة أخرى."),
      ),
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
  const bulkApprovableSuggestions = useMemo(
    () => bulkApprovableProductSuggestions(extractionSuggestions),
    [extractionSuggestions],
  );
  const extractionQueue = extractionPages[0]?.pendingJobs;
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
  const extractionPagination =
    extractionPages[extractionPages.length - 1]?.pagination ??
    emptyProductExtractionPagination;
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
    setSelectedProductIds((current) => {
      const next = new Set(current);
      if (next.has(productId)) next.delete(productId);
      else next.add(productId);
      return next;
    });
    setError("");
  };
  const toggleAllVisibleProducts = () => {
    const remaining = MAX_SELECTED_PRODUCTS - selectedProductIds.size;
    const additions = selectableVisibleProducts.filter(
      (product) => !selectedProductIds.has(product.id),
    );
    if (!selectedAllVisible && additions.length > remaining) {
      setError(
        `يمكن تحديد ${MAX_SELECTED_PRODUCTS} منتجًا كحد أقصى لكل عملية نشر.`,
      );
    } else {
      setError("");
    }
    setSelectedProductIds((current) => {
      const next = new Set(current);
      if (selectedAllVisible) {
        selectableVisibleProducts.forEach((product) => next.delete(product.id));
      } else {
        selectableVisibleProducts
          .filter((product) => !next.has(product.id))
          .slice(0, Math.max(remaining, 0))
          .forEach((product) => next.add(product.id));
      }
      return next;
    });
  };
  const dismissExtraction = useMutation({
    mutationFn: dismissProductExtraction,
    onSuccess: refresh,
    onError: (cause) =>
      setError(formatUserErrorMessage(cause, "تعذر استبعاد اقتراح المنتج.")),
  });
  const reviewExtraction = useMutation({
    mutationFn: reviewProductExtraction,
    onSuccess: refresh,
    onError: (cause) =>
      setError(formatUserErrorMessage(cause, "تعذر حفظ تقييم الاقتراح.")),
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
      setError(formatUserErrorMessage(cause, "تعذر إنشاء مقترح التحديث.")),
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
      setError(formatUserErrorMessage(cause, "تعذرت إعادة الاقتراح للمراجعة.")),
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
                await refresh().catch(() => {});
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
  const reprocessManyExtractions = async (suggestionIds: string[]) => {
    if (batchReprocessPending || reprocessExtraction.isPending) return;
    setBatchReprocessPending(true);
    setError("");
    try {
      const results = await Promise.allSettled(
        suggestionIds.map((id) => reprocessProductExtraction(id)),
      );
      const queued = results.filter(
        (result) => result.status === "fulfilled" && result.value.queued,
      ).length;
      const active = results.filter(
        (result) =>
          result.status === "rejected" && reprocessIsActive(result.reason),
      ).length;
      const remaining = results.length - queued - active;
      setSelectedSuggestionIds(new Set());
      showAppNotice({
        title: queued ? "تمت جدولة إعادة التحليل" : "لم تُجدول مهام جديدة",
        message: [
          `جُدول: ${formatArabicNumber(queued)}`,
          `لديها تحليل قائم: ${formatArabicNumber(active)}`,
          `لم تُجدول: ${formatArabicNumber(remaining)}`,
        ].join(" · "),
        tone: remaining ? "error" : queued ? "success" : "info",
      });
      await refresh();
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
      setError(formatUserErrorMessage(cause, "تعذر استيراد المنشور كمسودة.")),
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
      setError(
        formatUserErrorMessage(cause, "تعذر استخراج بيانات المنتج من المنشور."),
      ),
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
      openProductWorkspace(product.id, focusField);
      return;
    }
    if (!requireProductWrite()) return;
    if (suggestion.sourceMediaPreviewsComplete !== true) {
      setError(
        "تعذّر تجهيز معاينات وسائط المصادر؛ حدّث الصفحة وحاول مجددًا قبل تعديل الاقتراح.",
      );
      return;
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
      overridePrice,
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

  const confirmDismissExtraction = (suggestionId: string) => {
    Alert.alert(
      "استبعاد الاقتراح؟",
      "سيختفي الاقتراح من قائمة المراجعة، مع الاحتفاظ بالرسائل المصدر.",
      [
        { text: "إلغاء", style: "cancel" },
        {
          text: "استبعاد",
          style: "destructive",
          onPress: () => dismissExtraction.mutate(suggestionId),
        },
      ],
    );
  };

  const toggleReviewSelection = (suggestionId: string) => {
    setSelectedSuggestionIds((current) => {
      const next = new Set(current);
      if (next.has(suggestionId)) next.delete(suggestionId);
      else next.add(suggestionId);
      return next;
    });
  };

  const renderExtractionCard = (
    suggestion: ProductExtractionSuggestion,
    selectable = true,
    onCollapse?: () => void,
  ) => (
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
      actionPending={
        quickApproveExtraction.isPending ||
        dismissExtraction.isPending ||
        reviewExtraction.isPending ||
        proposeUpdate.isPending ||
        reprocessExtraction.isPending ||
        batchReprocessPending ||
        bulkApprovingReady ||
        bulkDismissPending ||
        restoreExtraction.isPending ||
        decideProposal.isPending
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
          ? (answers) => quickApproveExtraction.mutate({ suggestion, answers })
          : undefined
      }
      currencies={extractionCurrencies}
      onCreateDraft={(answers) =>
        openExtractionEditor(suggestion, null, true, undefined, answers)
      }
      onSelectPriceOption={(selectedPrice) =>
        openExtractionEditor(suggestion, null, true, selectedPrice)
      }
      onDismiss={() => confirmDismissExtraction(suggestion.id)}
      onRestore={() => restoreExtraction.mutate(suggestion.id)}
      onProposeUpdate={(productId) =>
        proposeUpdate.mutate({
          suggestionId: suggestion.id,
          productId,
        })
      }
      onReprocess={() => reprocessExtraction.mutate(suggestion.id)}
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
                  setError(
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

  return (
    <View style={styles.screen}>
      <Page
        bottomPadding={selectedProducts.length ? 184 : undefined}
        refreshControl={
          <RefreshControl
            refreshing={
              catalog.isRefetching ||
              candidates.isRefetching ||
              extractions.isRefetching ||
              targetedExtraction.isRefetching
            }
            onRefresh={() => void refresh()}
            tintColor={colors.primary}
          />
        }
      >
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

        {activeTab === "extractions" ? (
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
            {extractionFilter === "updates" ? (
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                تحديثات المنتجات جزء من «تمت معالجتها»، وليست عددًا إضافيًا.
              </Text>
            ) : null}
            {extractionFilter === "pending" &&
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
            <View style={styles.reviewToolsRow}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: senderFiltersOpen }}
                style={styles.disclosureAction}
                onPress={() => setSenderFiltersOpen((open) => !open)}
              >
                <Text style={[styles.link, { color: colors.primary }]}>
                  {senderRoleFilter === "all"
                    ? "تصفية حسب المرسل"
                    : `المرسل: ${senderRoleLabels[senderRoleFilter]}`}
                </Text>
                <Icon
                  name={senderFiltersOpen ? "chevron-up" : "chevron-down"}
                  size={16}
                  color={colors.primary}
                />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: reviewToolsOpen }}
                style={styles.disclosureAction}
                onPress={() => setReviewToolsOpen((open) => !open)}
              >
                <Text style={[styles.link, { color: colors.primary }]}>
                  حالة التحليل
                </Text>
                <Icon
                  name={reviewToolsOpen ? "chevron-up" : "chevron-down"}
                  size={16}
                  color={colors.primary}
                />
              </Pressable>
              {extractionSuggestions.length > 0 &&
              extractionFilter !== "updates" &&
              extractionFilter !== "dismissed" ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: reviewSelectionMode }}
                  style={styles.disclosureAction}
                  onPress={() => {
                    setReviewSelectionMode((open) => !open);
                    setSelectedSuggestionIds(new Set());
                  }}
                >
                  <Text style={[styles.link, { color: colors.primary }]}>
                    {reviewSelectionMode ? "إنهاء التحديد" : "تحديد"}
                  </Text>
                  <Icon
                    name={reviewSelectionMode ? "x" : "check-circle"}
                    size={16}
                    color={colors.primary}
                  />
                </Pressable>
              ) : null}
            </View>
            {reviewToolsOpen ||
            (extractionQueue?.waitingAssociation ?? 0) > 0 ||
            (extractionQueue?.failed ?? 0) > 0 ||
            (extractionQueue?.quotaPaused ?? 0) > 0 ? (
              <ProductExtractionQueueStrip
                counts={extractionQueue}
                onOpenSources={() => router.push("/(tabs)/more/sources")}
              />
            ) : null}
            {reviewToolsOpen ? (
              <View style={styles.section}>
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
            {selectedSuggestionIds.size > 0 ? (
              <View
                style={[
                  styles.bulkBar,
                  {
                    backgroundColor: colors.card,
                    borderColor: colors.border,
                  },
                ]}
              >
                <Text style={[styles.helper, { color: colors.foreground }]}>
                  المحدد: {formatArabicNumber(selectedSuggestionIds.size)}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  disabled={bulkDismissPending}
                  onPress={() =>
                    void dismissManyExtractions([...selectedSuggestionIds])
                  }
                  style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}
                >
                  <Text style={[styles.link, { color: colors.destructive }]}>
                    {bulkDismissPending ? "جارٍ الاستبعاد…" : "استبعاد المحدد"}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={
                    batchReprocessPending || reprocessExtraction.isPending
                  }
                  onPress={() =>
                    void reprocessManyExtractions([...selectedSuggestionIds])
                  }
                  style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}
                >
                  <Text style={[styles.link, { color: colors.primary }]}>
                    {batchReprocessPending
                      ? "جارٍ إرسال طلبات التحليل…"
                      : "إعادة تحليل المحدد"}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setSelectedSuggestionIds(new Set());
                    setReviewSelectionMode(false);
                  }}
                  style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}
                >
                  <Text
                    style={[styles.link, { color: colors.mutedForeground }]}
                  >
                    إلغاء التحديد
                  </Text>
                </Pressable>
              </View>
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
              <View
                accessibilityRole="progressbar"
                style={styles.reviewSkeleton}
              >
                <Skeleton width="100%" height={18} />
                <Skeleton width="72%" height={16} />
                <Skeleton width="90%" height={56} />
              </View>
            ) : extractionSuggestions.length ? (
              <>
                {extractionSuggestions.map((suggestion) => {
                  const expanded = expandedReviewId === suggestion.id;
                  return expanded ? (
                    <View key={suggestion.id}>
                      {renderExtractionCard(suggestion, true, () =>
                        setExpandedReviewId(null),
                      )}
                    </View>
                  ) : (
                    <ProductReviewSummaryCard
                      key={suggestion.id}
                      suggestion={suggestion}
                      expanded={false}
                      selected={selectedSuggestionIds.has(suggestion.id)}
                      showStatus={extractionFilter !== "pending"}
                      onToggleSelected={
                        reviewSelectionMode
                          ? () => toggleReviewSelection(suggestion.id)
                          : undefined
                      }
                      onToggleDetails={() => setExpandedReviewId(suggestion.id)}
                    />
                  );
                })}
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
            ) : extractionFilter === "updates" ? null : (
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                {extractionFilterDefinition.emptyMessage}
              </Text>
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
            <Panel style={styles.scanPanel}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: scanPanelOpen }}
                style={styles.disclosureAction}
                onPress={() => setScanPanelOpen((open) => !open)}
              >
                <Text
                  style={[styles.sectionTitle, { color: colors.foreground }]}
                >
                  فحص محتوى الحسابات المتصلة
                </Text>
                <Icon
                  name={scanPanelOpen ? "minus" : "plus"}
                  size={16}
                  color={colors.primary}
                />
              </Pressable>
              {scanPanelOpen ? (
                <>
                  <Text
                    style={[styles.helper, { color: colors.mutedForeground }]}
                  >
                    اختر الحساب ثم نوع المحتوى الذي تريد مراجعته.
                  </Text>
                  {connections.isPending ? (
                    <Text
                      style={[styles.helper, { color: colors.mutedForeground }]}
                    >
                      جارٍ تحميل الحسابات المتصلة...
                    </Text>
                  ) : scanAccounts.length ? (
                    <View style={styles.scanOptions}>
                      {scanAccounts.map((account) => {
                        const selected =
                          activeScanPlatform === account.platform;
                        const platformName =
                          account.platform === "whatsapp"
                            ? "واتساب"
                            : account.platform === "facebook"
                              ? "فيسبوك"
                              : "إنستغرام";
                        return (
                          <Pressable
                            key={account.platform}
                            accessibilityRole="radio"
                            accessibilityState={{
                              checked: selected,
                              disabled: !account.ready,
                            }}
                            disabled={
                              !account.ready || scanConnectedPosts.isPending
                            }
                            onPress={() => {
                              setSelectedScanPlatform(account.platform);
                              setSelectedScanOperation(
                                account.platform === "whatsapp"
                                  ? "messages"
                                  : "posts",
                              );
                              setScannedPosts([]);
                              setAnalysisSummary("");
                              setError("");
                            }}
                            style={[
                              styles.scanAccountOption,
                              {
                                borderColor: selected
                                  ? colors.primary
                                  : colors.border,
                                backgroundColor: selected
                                  ? colors.accent
                                  : colors.card,
                                opacity: account.ready ? 1 : 0.55,
                              },
                            ]}
                          >
                            <View style={styles.scanAccountCopy}>
                              <Text
                                style={[
                                  styles.accountName,
                                  { color: colors.foreground },
                                ]}
                              >
                                {platformName}
                              </Text>
                              <Text
                                style={[
                                  styles.helper,
                                  { color: colors.mutedForeground },
                                ]}
                              >
                                {account.accountName}
                              </Text>
                              {!account.ready ? (
                                <Text
                                  style={[
                                    styles.helper,
                                    { color: colors.warning },
                                  ]}
                                >
                                  تحقق من اتصال الحساب وصلاحياته
                                </Text>
                              ) : null}
                            </View>
                            <View
                              style={[
                                styles.scanRadio,
                                {
                                  borderColor: selected
                                    ? colors.primary
                                    : colors.border,
                                  backgroundColor: selected
                                    ? colors.primary
                                    : "transparent",
                                },
                              ]}
                            >
                              {selected ? (
                                <Icon
                                  name="check"
                                  size={12}
                                  color={colors.primaryForeground}
                                />
                              ) : null}
                            </View>
                          </Pressable>
                        );
                      })}
                    </View>
                  ) : connections.isError ? (
                    <Text
                      accessibilityRole="alert"
                      style={[styles.helper, { color: colors.destructive }]}
                    >
                      تعذر تحميل الحسابات المتصلة. أعد المحاولة أو تحقق من صفحة
                      المصادر.
                    </Text>
                  ) : (
                    <View style={styles.scanEmpty}>
                      <Text
                        style={[
                          styles.helper,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        اربط حساب واتساب أو فيسبوك أو إنستغرام لبدء الفحص.
                      </Text>
                      <ActionButton
                        label="إدارة الحسابات المتصلة"
                        icon="link"
                        secondary
                        onPress={() => router.push("/(tabs)/more/accounts")}
                      />
                    </View>
                  )}
                  {activeScanAccount ? (
                    <>
                      <Text
                        style={[styles.scanLabel, { color: colors.foreground }]}
                      >
                        نوع الفحص
                      </Text>
                      <View style={styles.scanOperations}>
                        <Pressable
                          accessibilityRole="radio"
                          accessibilityState={{
                            checked: activeScanOperation === "messages",
                            disabled:
                              activeScanPlatform !== "whatsapp" ||
                              !activeScanAccount.ready,
                          }}
                          disabled={
                            activeScanPlatform !== "whatsapp" ||
                            !activeScanAccount.ready
                          }
                          onPress={() => setSelectedScanOperation("messages")}
                          style={[
                            styles.scanOperation,
                            {
                              borderColor:
                                activeScanOperation === "messages"
                                  ? colors.primary
                                  : colors.border,
                              backgroundColor:
                                activeScanOperation === "messages"
                                  ? colors.accent
                                  : colors.card,
                              opacity:
                                activeScanPlatform === "whatsapp" ? 1 : 0.55,
                            },
                          ]}
                        >
                          <Icon
                            name="message-circle"
                            size={18}
                            color={colors.primary}
                          />
                          <View style={styles.scanAccountCopy}>
                            <Text
                              style={[
                                styles.accountName,
                                { color: colors.foreground },
                              ]}
                            >
                              فحص رسائل واتساب
                            </Text>
                            <Text
                              style={[
                                styles.helper,
                                { color: colors.mutedForeground },
                              ]}
                            >
                              اختر مجموعة الرسائل من المصادر وأضفها إلى مراجعة
                              المنتجات.
                            </Text>
                          </View>
                        </Pressable>
                        <Pressable
                          accessibilityRole="radio"
                          accessibilityState={{
                            checked: activeScanOperation === "posts",
                            disabled:
                              activeScanPlatform === "whatsapp" ||
                              !activeScanAccount.ready,
                          }}
                          disabled={
                            activeScanPlatform === "whatsapp" ||
                            !activeScanAccount.ready
                          }
                          onPress={() => setSelectedScanOperation("posts")}
                          style={[
                            styles.scanOperation,
                            {
                              borderColor:
                                activeScanOperation === "posts"
                                  ? colors.primary
                                  : colors.border,
                              backgroundColor:
                                activeScanOperation === "posts"
                                  ? colors.accent
                                  : colors.card,
                              opacity:
                                activeScanPlatform === "whatsapp" ? 0.55 : 1,
                            },
                          ]}
                        >
                          <Icon
                            name="file-text"
                            size={18}
                            color={colors.primary}
                          />
                          <View style={styles.scanAccountCopy}>
                            <Text
                              style={[
                                styles.accountName,
                                { color: colors.foreground },
                              ]}
                            >
                              فحص المنشورات
                            </Text>
                            <Text
                              style={[
                                styles.helper,
                                { color: colors.mutedForeground },
                              ]}
                            >
                              جلب أحدث 25 منشورًا من حساب Meta للمراجعة.
                            </Text>
                          </View>
                        </Pressable>
                      </View>
                      <ActionButton
                        label={
                          activeScanOperation === "messages"
                            ? "اختيار رسائل واتساب من مصادر البيانات"
                            : scanConnectedPosts.isPending
                              ? "جارٍ جلب المنشورات..."
                              : "بدء فحص المنشورات"
                        }
                        icon="refresh-cw"
                        disabled={
                          !activeScanAccount.ready ||
                          scanConnectedPosts.isPending
                        }
                        onPress={() => {
                          setError("");
                          setAnalysisSummary("");
                          setScannedPosts([]);
                          if (activeScanOperation === "messages") {
                            router.push("/(tabs)/more/sources");
                          } else if (
                            activeScanPlatform &&
                            activeScanPlatform !== "whatsapp"
                          ) {
                            scanConnectedPosts.mutate(activeScanPlatform);
                          }
                        }}
                      />
                    </>
                  ) : null}
                </>
              ) : null}
            </Panel>
            {scanPanelOpen && analysisSummary ? (
              <Text style={[styles.helper, { color: colors.primary }]}>
                {analysisSummary}
              </Text>
            ) : null}
            {scanPanelOpen
              ? scannedPosts.map((post) => (
                  <Panel key={post.id} style={styles.scannedPost}>
                    <View style={styles.scannedPostHeader}>
                      <Text
                        style={[
                          styles.accountName,
                          { color: colors.foreground },
                        ]}
                      >
                        {post.publishedAt
                          ? (formatArabicDateTime(post.publishedAt) ??
                            "منشور حديث")
                          : "منشور حديث"}
                      </Text>
                      {post.url ? (
                        <Pressable
                          accessibilityRole="link"
                          accessibilityLabel="فتح المنشور على المنصة"
                          onPress={() => {
                            void Linking.openURL(post.url!).catch(() =>
                              setError("تعذر فتح رابط المنشور."),
                            );
                          }}
                          style={styles.scanPostLink}
                        >
                          <Icon
                            name="external-link"
                            size={16}
                            color={colors.primary}
                          />
                        </Pressable>
                      ) : null}
                    </View>
                    {post.text ? (
                      <Text
                        numberOfLines={5}
                        style={[
                          styles.description,
                          { color: colors.foreground },
                        ]}
                      >
                        {post.text}
                      </Text>
                    ) : (
                      <Text
                        style={[
                          styles.helper,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        لا يحتوي المنشور على نص.
                      </Text>
                    )}
                    {post.imageUrl ? (
                      <ProductMediaThumbnail
                        uri={post.imageUrl}
                        label="وسائط المنشور"
                      />
                    ) : null}
                    <Text
                      style={[styles.helper, { color: colors.mutedForeground }]}
                    >
                      الإعجابات: {formatArabicNumber(post.likes ?? 0)} ·
                      التعليقات: {formatArabicNumber(post.comments ?? 0)}
                    </Text>
                    <ActionButton
                      label={
                        extractScannedPost.isPending &&
                        extractScannedPost.variables.post.id === post.id
                          ? "جارٍ استخراج البيانات..."
                          : "استخراج كمسودة"
                      }
                      icon="file-plus"
                      disabled={
                        !post.text.trim() || extractScannedPost.isPending
                      }
                      onPress={() => {
                        setError("");
                        if (
                          activeScanPlatform === "facebook" ||
                          activeScanPlatform === "instagram"
                        ) {
                          extractScannedPost.mutate({
                            platform: activeScanPlatform,
                            post,
                          });
                        }
                      }}
                    />
                    {post.text.trim() ? (
                      <Text
                        style={[
                          styles.helper,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        يعتمد الاستخراج على نص المنشور فقط؛ راجع الصورة يدويًا.
                      </Text>
                    ) : null}
                    {!post.text.trim() ? (
                      <Text
                        style={[
                          styles.helper,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        لا يمكن استخراج بيانات المنتج تلقائيًا من منشور بلا نص.
                      </Text>
                    ) : null}
                  </Panel>
                ))
              : null}
          </View>
        ) : null}

        {activeTab !== "extractions" ? (
          <View style={styles.section}>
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
            ) : visibleProducts.length ? (
              visibleProducts.map((product) => (
                <ProductCard
                  key={product.id}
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
              ))
            ) : productSearch.trim() ? (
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
            )}
          </View>
        ) : null}

        {activeTab !== "extractions" && publishWorkflow.requestKey ? (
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
        ) : null}

        {activeTab === "extractions" ? (
          <View style={styles.section}>
            <Panel style={styles.scanPanel}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: candidatePostsOpen }}
                onPress={() => setCandidatePostsOpen((open) => !open)}
                style={styles.disclosureAction}
              >
                <View style={styles.candidateSectionCopy}>
                  <Text
                    style={[styles.sectionTitle, { color: colors.foreground }]}
                  >
                    منشورات سابقة
                  </Text>
                  <Text
                    style={[styles.helper, { color: colors.mutedForeground }]}
                  >
                    استورد منتجًا من منشور لم يرتبط بمنتج بعد.
                  </Text>
                </View>
                <Icon
                  name={candidatePostsOpen ? "chevron-up" : "chevron-down"}
                  size={16}
                  color={colors.primary}
                />
              </Pressable>
              {candidatePostsOpen ? (
                <View style={styles.section}>
                  <Field
                    label="البحث في المنشورات السابقة"
                    value={candidateSearch}
                    onChangeText={setCandidateSearch}
                  />
                  {candidates.isRefetchError && candidates.data ? (
                    <ProductRefreshNotice
                      fetching={candidates.isFetching}
                      onRetry={() => void candidates.refetch()}
                    />
                  ) : null}
                  {candidates.isError && !candidates.data ? (
                    <View>
                      <Text
                        accessibilityRole="alert"
                        style={{
                          color: colors.destructive,
                          textAlign: "right",
                        }}
                      >
                        {formatUserErrorMessage(
                          candidates.error,
                          "تعذر تحميل المنشورات المرشحة.",
                        )}
                      </Text>
                      <ActionButton
                        label="إعادة المحاولة"
                        icon="refresh-cw"
                        secondary
                        onPress={() => void candidates.refetch()}
                      />
                    </View>
                  ) : candidates.isPending ? (
                    <Text
                      style={{
                        color: colors.mutedForeground,
                        textAlign: "right",
                      }}
                    >
                      جارٍ تحميل المنشورات...
                    </Text>
                  ) : candidates.data?.pages.some(
                      (page) => page.candidates.length,
                    ) ? (
                    <>
                      {candidates.data.pages
                        .flatMap((page) => page.candidates)
                        .map((post) => (
                          <View
                            key={post.id}
                            style={[
                              styles.candidate,
                              {
                                backgroundColor: colors.background,
                                borderColor: colors.border,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.productName,
                                { color: colors.foreground },
                              ]}
                            >
                              {post.title || "منشور بدون عنوان"}
                            </Text>
                            {post.body ? (
                              <Text
                                numberOfLines={3}
                                style={[
                                  styles.description,
                                  { color: colors.mutedForeground },
                                ]}
                              >
                                {post.body}
                              </Text>
                            ) : null}
                            {post.mediaPreviews.length ? (
                              <View
                                accessibilityLabel={`وسائط المنشور، ${post.mediaPreviews.length} عنصر`}
                                style={styles.productMediaList}
                              >
                                {post.mediaPreviews.slice(0, 4).map((media) =>
                                  media.mediaType === "image" ? (
                                    <ProductMediaThumbnail
                                      key={media.id}
                                      uri={media.url}
                                      label="معاينة وسيط المنشور"
                                    />
                                  ) : (
                                    <View
                                      key={media.id}
                                      style={[
                                        styles.productMediaThumbnail,
                                        styles.productVideoPlaceholder,
                                        { backgroundColor: colors.accent },
                                      ]}
                                    >
                                      <Icon
                                        name="play"
                                        size={22}
                                        color={colors.primary}
                                      />
                                    </View>
                                  ),
                                )}
                              </View>
                            ) : null}
                            <ActionButton
                              label={
                                importPost.isPending &&
                                importPost.variables === post.id
                                  ? "جارٍ إنشاء المسودة..."
                                  : "استخراج بيانات المنتج واستيراده"
                              }
                              icon="file-plus"
                              disabled={importPost.isPending}
                              onPress={() => importPost.mutate(post.id)}
                            />
                          </View>
                        ))}
                      {candidates.isFetchNextPageError ? (
                        <Text
                          accessibilityRole="alert"
                          style={{ color: colors.destructive }}
                        >
                          تعذر تحميل الصفحة التالية. حاول مرة أخرى.
                        </Text>
                      ) : null}
                      {candidates.hasNextPage ? (
                        <ActionButton
                          label={
                            candidates.isFetchingNextPage
                              ? "جارٍ تحميل المزيد…"
                              : candidates.isFetchNextPageError
                                ? "إعادة تحميل الصفحة التالية"
                                : "تحميل المزيد من المنشورات"
                          }
                          icon="refresh-cw"
                          secondary
                          disabled={candidates.isFetchingNextPage}
                          onPress={() => void candidates.fetchNextPage()}
                        />
                      ) : null}
                    </>
                  ) : (
                    <Text
                      style={{
                        color: colors.mutedForeground,
                        textAlign: "right",
                      }}
                    >
                      {deferredCandidateSearch
                        ? "لا توجد منشورات مطابقة للبحث."
                        : "لا توجد منشورات منشورة غير مرتبطة بمنتج."}
                    </Text>
                  )}
                </View>
              ) : null}
            </Panel>
          </View>
        ) : null}
      </Page>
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
