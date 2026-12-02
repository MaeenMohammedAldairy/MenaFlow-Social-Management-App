import { catalogCardCompletion, type CatalogCompletionField } from "@/lib/catalog-card";
import { productRequestGroupIds } from "@/lib/product-request-navigation";
import { productExtractionQueueSummary } from "@/lib/product-extraction-queue-summary";
import { extractedProductDifferences, productComparisonLabel, productComparisonValue } from "@/lib/product-comparison";
import { productReviewFieldSource } from "@/lib/product-review-field-source";
import { formatUserErrorMessage } from "@/lib/user-error-message";
import {
  buildProductsCsv,
  formatProductShareText,
} from "@/lib/product-share-export";
import { deliverCsvExport, shareTextContent } from "@/lib/export-delivery";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { reviewSourcePreviews } from "@/lib/product-review-editor-media";
import { extractionReviewDecision, extractionRequiresEditor, productReviewSummary } from "@/lib/product-review-editor-price";
import { randomUUID } from "expo-crypto";
import {
  Linking,
  Modal,
  Pressable,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { AppAlert as Alert, showAppNotice } from "@/components/AppFeedback";
import { Image } from "expo-image";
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
import { router, useLocalSearchParams } from "expo-router";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { isLocalAuthDisabled } from "@/constants/auth";
import { POLL_LIST_MS } from "@/lib/poll-intervals";
import {
  productExtractionFactLines,
  productExtractionMediaNote,
  productExtractionReprocessNotice,
} from "@/lib/product-extraction-card-copy";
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
import { ProductPublishModal } from "@/components/products/ProductPublishModal";
import {
  formatArabicCurrency,
  formatArabicDate,
  formatArabicDateTime,
  formatArabicNumber,
  normalizeArabicDigits,
} from "@/lib/formatting";
import {
  mediaUrlForApp,
  signedMediaResourceKey,
} from "@/lib/content-utils";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  createCatalogProduct,
  createExtractionProductDraft,
  dismissProductExtraction,
  extractScannedPostProduct,
  getProductCandidates,
  getProductCatalog,
  getInventoryMovements,
  getWhatsAppProductExtractions,
  productExtractionConfidenceReasons,
  productExtractionEvidenceSpans,
  publishableAccountsFrom,
  getProductPublicationJobs,
  publishCatalogProducts,
  retryProductPublicationJobs,
  importProductCandidate,
  reviewProductExtraction,
  proposeProductUpdate,
  reprocessProductExtraction,
  restoreProductExtraction,
  decideProductChangeProposal,
  getProductChangeProposals,
  getProductChanges,
  type ProductChangeProposal,
  type ProductChangeRecord,
  PRODUCT_EXTRACTION_PAGE_SIZE,
  emptyProductExtractionPagination,
  emptyProductExtractionSuggestionCounts,
  type CatalogProduct,
  type PublishableAccount,
  type ProductExtractionQueueCounts,
  type ProductExtractionSuggestion,
  type ProductExtractionSuggestionCounts,
  type ProductExtractionReviewInputField,
  type WhatsAppProductExtractionsQuery,
  type ProductPublicationSnapshot,
} from "@/lib/product-catalog-api";
import {
  draftFromExtraction,
  draftFromProduct,
  emptyDraft,
  useProductEditorWorkflow,
  type ProductDraft,
} from "@/hooks/use-product-editor-workflow";

type CatalogTabId = "all" | "drafts" | "active" | "archived" | "extractions";
const MAX_SELECTED_PRODUCTS = 50;

const catalogTabDefinitions: Array<{ id: CatalogTabId; label: string }> = [
  { id: "all", label: "الكل" },
  { id: "drafts", label: "المسودات" },
  { id: "active", label: "المفعّلة" },
  { id: "archived", label: "الأرشيف" },
];
const primaryCatalogTabs: Array<{ id: CatalogTabId; label: string }> = [
  { id: "all", label: "الكتالوج" },
  { id: "extractions", label: "المراجعة" },
];

/**
 * Which slice of the review queue the merchant is looking at.
 *
 * The queue holds one row per imported message and most messages are not
 * products: a greeting, an order, a post candidate. Listed together they buried
 * the few suggestions that did hold a product under cards saying «لم يستخرج
 * منتجًا من الرسالة», so the slices are separate and only the first one is
 * review work. Each slice is fetched from the server, which also means the queue
 * is no longer capped at whatever fifty rows happened to be newest.
 */
type ExtractionFilterId =
  | "pending"
  | "processed"
  | "updates"
  | "not_product";

const extractionFilterDefinitions: Array<{
  id: ExtractionFilterId;
  label: string;
  query: WhatsAppProductExtractionsQuery;
  count: (counts: ProductExtractionSuggestionCounts) => number;
  /** What an empty slice means, in the merchant's own words. */
  emptyMessage: string;
}> = [
  {
    id: "pending",
    label: "بانتظار مراجعتك",
    query: { classification: "product", statuses: ["review", "possible_duplicate"] },
    count: (counts) => counts.pendingProductReview + counts.possibleDuplicate,
    emptyMessage:
      "لا يوجد منتج بانتظار المراجعة. تصل الاقتراحات إلى هنا تلقائيًا بعد مزامنة رسائل المجموعات المحددة.",
  },
  {
    id: "processed",
    label: "تمت معالجتها",
    query: {
      statuses: [
        "draft_created",
        "update_proposed",
        "accepted_update",
        "rejected_update",
        "superseded",
      ],
    },
    count: (counts) =>
      counts.draftCreated +
      counts.updateProposed +
      counts.acceptedUpdate +
      counts.rejectedUpdate +
      counts.superseded,
    emptyMessage: "لم تُنشأ مسودة أو مقترح تحديث من أي اقتراح بعد.",
  },
  {
    id: "updates",
    label: "تحديثات المنتجات",
    query: {
      statuses: [
        "update_proposed",
        "accepted_update",
        "rejected_update",
        "superseded",
      ],
    },
    count: (counts) =>
      counts.updateProposed +
      counts.acceptedUpdate +
      counts.rejectedUpdate +
      counts.superseded,
    emptyMessage:
      "لا توجد مقترحات تحديث لمنتجاتك. عند ورود بيانات جديدة لمنتج مطابق، ستظهر هنا لتقرر اعتمادها أو رفضها.",
  },
  {
    id: "not_product",
    label: "ليست منتجات",
    query: { classification: "not_product" },
    count: (counts) => counts.notProduct,
    emptyMessage: "كل رسالة قرأها الاستخراج كانت تحمل منتجًا.",
  },
];

/**
 * Why the «ليست منتجات» slice exists at all. Without this the merchant reads
 * twenty rejections as twenty failures of the feature.
 */
/** One Arabic label for a status wherever it appears in the review flow. */
const extractionStatusLabels: Record<string, string> = {
  review: "تحتاج مراجعة",
  draft_created: "أُنشئت مسودة",
  possible_duplicate: "مطابقة محتملة",
  update_proposed: "تحديث مقترح",
  accepted_update: "تحديث معتمد",
  rejected_update: "تحديث مرفوض",
  superseded: "نسخة قديمة",
  dismissed: "مستبعد",
};

const senderRoleLabels: Record<
  "all" | "merchant" | "customer" | "unknown",
  string
> = {
  all: "كل المصادر",
  merchant: "التاجر",
  customer: "العميل",
  unknown: "غير معروف",
};

function extractionStatusLabel(suggestion: ProductExtractionSuggestion): string {
  if (suggestion.classification === "not_product") {
    return "لم يُصنف كمنتج — راجع الرسالة";
  }
  return extractionStatusLabels[suggestion.status] ?? "تحتاج مراجعة";
}

const NOT_PRODUCT_FILTER_NOTE =
  "هذه رسائل قرأها الاستخراج ولم يجد فيها منتجًا: تحية، أو طلب، أو منشور. تُحفظ لتعرف أين ذهبت كل رسالة، وليست عمل مراجعة.";

function productPublicationDisabledReason(
  product: CatalogProduct,
): string | null {
  if (product.status !== "active") {
    return "فعّل المنتج من حالة السجل قبل نشره.";
  }
  if (!product.verifiedAt) {
    return "راجع بيانات المنتج واحفظها بعد التحقق قبل نشره.";
  }
  const blockers = product.publicationBlockerMessages ?? [];
  if (blockers.length) {
    return `أكمل بيانات المنتج قبل النشر: ينقصه ${blockers.join(" و")}.`;
  }
  return null;
}

function catalogLoadErrorMessage(error: unknown): string {
  return formatUserErrorMessage(
    error,
    "تعذر تحميل بيانات المنتجات. تحقق من اتصال الإنترنت ثم أعد المحاولة.",
  );
}

function ProductMediaThumbnail({
  uri,
  label,
  compact = false,
}: {
  uri: string;
  label: string;
  /** Small preview used inside a card header. */
  compact?: boolean;
}) {
  const colors = useColors();
  const queryClient = useQueryClient();
  const resolvedUri = mediaUrlForApp(uri);
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const refreshAttempts = useRef(new Map<string, number>());

  const handleError = () => {
    setFailedUri(resolvedUri);
    const resourceKey = signedMediaResourceKey(resolvedUri);
    if (!resourceKey) return;
    const lastAttempt = refreshAttempts.current.get(resourceKey) ?? 0;
    if (Date.now() - lastAttempt < 60_000) return;
    refreshAttempts.current.set(resourceKey, Date.now());
    void queryClient.invalidateQueries({ queryKey: ["product-catalog"] });
    void queryClient.invalidateQueries({
      queryKey: ["product-post-candidates"],
    });
    void queryClient.invalidateQueries({
      queryKey: ["whatsapp-product-extractions"],
    });
  };

  if (failedUri === resolvedUri) {
    return (
      <View
        accessibilityLabel="تعذر تحميل الصورة"
        style={[
          compact ? styles.productHeadingThumb : styles.productMediaThumbnail,
          styles.productVideoPlaceholder,
          { backgroundColor: colors.secondary },
        ]}
      >
        <Text
          style={{
            color: colors.mutedForeground,
            fontSize: 12,
            textAlign: "center",
          }}
        >
          تعذر تحميل الصورة
        </Text>
      </View>
    );
  }

  return (
    <Image
      source={{ uri: resolvedUri }}
      style={[
        compact ? styles.productHeadingThumb : styles.productMediaThumbnail,
        { backgroundColor: colors.muted },
      ]}
      contentFit="cover"
      cachePolicy="disk"
      accessibilityLabel={label}
      onError={handleError}
    />
  );
}

function CatalogTabs({
  activeTab,
  counts,
  onSelect,
  primary = false,
}: {
  activeTab: CatalogTabId;
  counts: Record<CatalogTabId, number | null>;
  onSelect: (tab: CatalogTabId) => void;
  primary?: boolean;
}) {
  const colors = useColors();
  return (
    <View
      style={[styles.catalogTabsFrame, { backgroundColor: colors.secondary }]}
    >
      {primary ? (
        <View style={styles.catalogTabsContent}>
          {renderTabs(primaryCatalogTabs)}
        </View>
      ) : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.catalogTabsScroll}
          contentContainerStyle={styles.catalogTabsContent}
        >
          {renderTabs(catalogTabDefinitions)}
        </ScrollView>
      )}
    </View>
  );

  function renderTabs(tabs: typeof catalogTabDefinitions) {
    return tabs.map((tab) => {
      const selected = activeTab === tab.id;
      const count = counts[tab.id];
      return (
        <Pressable
          key={tab.id}
          accessibilityRole="tab"
          accessibilityState={{ selected }}
          onPress={() => onSelect(tab.id)}
          style={({ pressed }) => [
            styles.catalogTab,
            primary && styles.primaryCatalogTab,
            {
              backgroundColor: selected ? colors.card : "transparent",
              borderColor: selected ? colors.border : "transparent",
              opacity: pressed ? 0.76 : 1,
            },
          ]}
        >
          <Text
            style={{
              color: selected ? colors.primary : colors.mutedForeground,
              fontSize: 12,
              fontWeight: selected ? "800" : "600",
            }}
          >
            {tab.label}
          </Text>
          {(!primary || (tab.id === "extractions" && count !== null && count > 0)) ? (
            <View
              style={[
                styles.catalogTabCount,
                {
                  backgroundColor: selected
                    ? colors.accent
                    : colors.secondary,
                },
              ]}
            >
              <Text
                style={{
                  color: selected ? colors.primary : colors.mutedForeground,
                  fontSize: 12,
                  fontWeight: "700",
                }}
              >
                {count === null ? "…" : formatArabicNumber(count)}
              </Text>
            </View>
          ) : null}
        </Pressable>
      );
    });
  }
}

function ExtractionFilterTabs({
  activeFilter,
  counts,
  loading,
  onSelect,
}: {
  activeFilter: ExtractionFilterId;
  counts: ProductExtractionSuggestionCounts;
  loading: boolean;
  onSelect: (filter: ExtractionFilterId) => void;
}) {
  const colors = useColors();
  return (
    <View
      style={[styles.catalogTabsFrame, { backgroundColor: colors.secondary }]}
    >
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.catalogTabsScroll}
        contentContainerStyle={styles.catalogTabsContent}
      >
        {extractionFilterDefinitions.map((filter) => {
          const selected = activeFilter === filter.id;
          return (
            <Pressable
              key={filter.id}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              onPress={() => onSelect(filter.id)}
              style={({ pressed }) => [
                styles.catalogTab,
                {
                  backgroundColor: selected ? colors.card : "transparent",
                  borderColor: selected ? colors.border : "transparent",
                  opacity: pressed ? 0.76 : 1,
                },
              ]}
            >
              <Text
                style={{
                  color: selected ? colors.primary : colors.mutedForeground,
                  fontSize: 12,
                  fontWeight: selected ? "800" : "600",
                }}
              >
                {filter.label}
              </Text>
              <View
                style={[
                  styles.catalogTabCount,
                  {
                    backgroundColor: selected
                      ? colors.accent
                      : colors.secondary,
                  },
                ]}
              >
                <Text
                  style={{
                    color: selected ? colors.primary : colors.mutedForeground,
                    fontSize: 12,
                    fontWeight: "700",
                  }}
                >
                  {loading ? "…" : formatArabicNumber(filter.count(counts))}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

export default function ProductCatalogScreen() {
  if (isLocalAuthDisabled) return <ProductCatalogContent userId={null} />;
  return <AuthenticatedProductCatalog />;
}

function AuthenticatedProductCatalog() {
  const { userId } = useAuth();
  return <ProductCatalogContent userId={userId ?? null} />;
}

function ProductCatalogContent({ userId }: { userId: string | null }) {
  const colors = useColors();
  const { returnTo, tab, sourceMessageId, groupSourceMessageIds, filter } =
    useLocalSearchParams<{
      returnTo?: string;
      tab?: string;
      sourceMessageId?: string;
      groupSourceMessageIds?: string;
      filter?: string;
    }>();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<CatalogTabId>(() =>
    tab === "extractions" ? "extractions" : "all",
  );
  const [productSearch, setProductSearch] = useState("");
  const [selectedProductIds, setSelectedProductIds] = useState<Set<string>>(
    new Set(),
  );
  const [publishModalVisible, setPublishModalVisible] = useState(false);
  const [csvImportVisible, setCsvImportVisible] = useState(false);
  const [selectedTargetKeys, setSelectedTargetKeys] = useState<Set<string>>(
    new Set(),
  );
  const [publicationRequestKey, setPublicationRequestKey] = useState<
    string | null
  >(null);
  const [pendingRequestKey, setPendingRequestKey] = useState<string | null>(
    null,
  );
  const [error, setError] = useState("");
  const [analysisSummary, setAnalysisSummary] = useState("");
  const [reviewToolsOpen, setReviewToolsOpen] = useState(false);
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
  const [groupSelection, setGroupSelection] = useState<{ request: string; index: number } | null>(null);
  const groupIndex = groupSelection?.request === groupSourceMessageIds ? groupSelection?.index ?? 0 : 0;
  const targetedSourceMessageId = requestGroupIds[groupIndex] ?? (sourceMessageId?.trim() || null);
  const [requestPanelClosed, setRequestPanelClosed] = useState(false);
  const [requestDetailId, setRequestDetailId] = useState<string | null>(null);
  useEffect(() => {
    setRequestPanelClosed(false);
    setGroupSelection(null);
  }, [sourceMessageId, groupSourceMessageIds]);
  useEffect(() => setRequestDetailId(null), [targetedSourceMessageId]);
  useEffect(() => {
    if (tab !== "extractions") return;
    setActiveTab("extractions");
    setSelectedProductIds(new Set());
    setProductSearch("");
  }, [tab, sourceMessageId, groupSourceMessageIds]);
  const catalogKey = ["product-catalog", userId ?? "local", activeTab] as const;
  const candidatesKey = ["product-post-candidates", userId ?? "local"] as const;
  const [extractionFilter, setExtractionFilter] =
    useState<ExtractionFilterId>(() => {
      const requested = filter as ExtractionFilterId | undefined;
      return extractionFilterDefinitions.some((item) => item.id === requested)
        ? (requested as ExtractionFilterId)
        : "pending";
    });
  const [senderRoleFilter, setSenderRoleFilter] = useState<
    "all" | "merchant" | "customer" | "unknown"
  >("all");
  const [selectedSuggestionIds, setSelectedSuggestionIds] = useState<
    Set<string>
  >(new Set());
  const [expandedReviewId, setExpandedReviewId] = useState<string | null>(null);
  useEffect(() => setExpandedReviewId(null), [extractionFilter, senderRoleFilter]);
  useEffect(() => {
    if (tab === "extractions" && (sourceMessageId || groupSourceMessageIds) && !filter) {
      setExtractionFilter("pending");
      setSenderRoleFilter("all");
      setSelectedSuggestionIds(new Set());
    }
  }, [tab, sourceMessageId, groupSourceMessageIds, filter]);
  const [editorStep, setEditorStep] = useState<0 | 1 | 2>(0);
  const [editorSourceContextOpen, setEditorSourceContextOpen] = useState(false);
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
  ] as const;
  const catalog = useQuery({
    queryKey: catalogKey,
    queryFn: () => getProductCatalog(activeTab === "archived"),
    enabled: isLocalAuthDisabled || Boolean(userId),
    retry: false,
    staleTime: 60_000,
  });
  const candidates = useQuery({
    queryKey: candidatesKey,
    queryFn: getProductCandidates,
    enabled: isLocalAuthDisabled || Boolean(userId),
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
        ...(senderRoleFilter !== "all"
          ? { senderRole: senderRoleFilter }
          : {}),
        limit: PRODUCT_EXTRACTION_PAGE_SIZE,
        offset: pageParam,
      }),
    initialPageParam: 0,
    getNextPageParam: (lastPage) => lastPage.pagination.nextOffset ?? undefined,
    enabled: isLocalAuthDisabled || Boolean(userId),
    retry: false,
    refetchInterval: POLL_LIST_MS,
  });
  const targetedExtraction = useQuery({
    queryKey: [...extractionsKey.slice(0, 2), "source", targetedSourceMessageId],
    queryFn: () => getWhatsAppProductExtractions({ sourceMessageId: targetedSourceMessageId! }),
    enabled: activeTab === "extractions" && !requestPanelClosed && Boolean(targetedSourceMessageId) &&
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
    enabled: isLocalAuthDisabled || Boolean(userId),
    retry: false,
  });
  // Same endpoint and same cache entry as `connections` above: the dialog used
  // to query `/social/connections` again under its own key, so opening it
  // issued a duplicate request for data this screen already holds. `select`
  // flattens the response into the list the dialog selects from.
  const publishableAccounts = useQuery({
    queryKey: [
      ...getGetSocialConnectionsQueryKey(),
      userId ?? "local",
    ] as const,
    queryFn: getSocialConnections,
    select: publishableAccountsFrom,
    enabled: (isLocalAuthDisabled || Boolean(userId)) && publishModalVisible,
    retry: false,
  });
  const publication = useQuery({
    queryKey: [
      "product-publication-jobs",
      userId ?? "local",
      publicationRequestKey,
    ],
    queryFn: () => getProductPublicationJobs(publicationRequestKey!),
    enabled:
      (isLocalAuthDisabled || Boolean(userId)) &&
      Boolean(publicationRequestKey),
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.summary.inProgress ? 2000 : false,
  });
  useEffect(() => {
    if (!publicationRequestKey || !publication.data) return;
    if (publication.data.summary.inProgress > 0) return;
    void queryClient.invalidateQueries({
      queryKey: ["product-catalog", userId ?? "local"],
    });
  }, [
    publication.data?.summary.inProgress,
    publicationRequestKey,
    queryClient,
    userId,
  ]);
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["product-catalog", userId ?? "local"],
      }),
      queryClient.invalidateQueries({ queryKey: candidatesKey }),
      queryClient.invalidateQueries({ queryKey: extractionsKey.slice(0, 2) }),
      queryClient.invalidateQueries({
        queryKey: ["product-change-proposals", userId ?? "local"],
      }),
    ]);
  };
  const {
    editor,
    setEditor,
    autosavedAt,
    save,
    mediaUploading,
    openEditor,
    requestEditorClose,
    updateDraft,
    removeProductMedia,
    addProductMedia,
    saveProduct,
  } = useProductEditorWorkflow({ catalogKey, refresh, setError });
  const [completionTarget, setCompletionTarget] = useState<{ productId: string; field: CatalogCompletionField } | null>(null);
  const completionField = editor?.id === completionTarget?.productId ? completionTarget?.field : undefined;
  const editorScrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const scrolledCompletionRef = useRef<CatalogCompletionField | null>(null);
  useEffect(() => {
    setEditorStep(completionField === "media" ? 1 : 0);
    setEditorSourceContextOpen(false);
    scrolledCompletionRef.current = null;
    if (!editor) setCompletionTarget(null);
  }, [editor?.id, editor?.extractionSuggestionId, completionField]);
  const completionAnchor = (field: CatalogCompletionField) => completionField === field ? (
    <View collapsable={false} onLayout={(event) => {
      if (scrolledCompletionRef.current === field) return;
      const offset = event.nativeEvent.layout.y;
      scrolledCompletionRef.current = field;
      requestAnimationFrame(() => editorScrollRef.current?.scrollTo({ y: Math.max(0, offset - 12), animated: false }));
    }} />
  ) : null;
  const editorOriginalProduct = editor?.id
    ? (catalog.data?.find((item) => item.id === editor.id) ?? null)
    : null;
  const editorDiff =
    editor && editorOriginalProduct
      ? editorDraftDiff(editorOriginalProduct, editor.value)
      : [];
  const inventoryProductId = editor?.id;
  const inventoryMovements = useQuery({
    queryKey: [
      "inventory-movements",
      userId ?? "local",
      editor?.id ?? "new-product",
    ],
    queryFn: () => {
      if (!inventoryProductId) {
        throw new Error("لا يمكن تحميل سجل المخزون دون تحديد المنتج.");
      }
      return getInventoryMovements(inventoryProductId);
    },
    enabled:
      (isLocalAuthDisabled || Boolean(userId)) &&
      Boolean(editor?.id && editor.value.inventoryTracked),
  });
  const productChanges = useQuery<ProductChangeRecord[]>({
    queryKey: ["product-changes", userId ?? "local", editor?.id ?? "new"],
    queryFn: () => getProductChanges(editor!.id!),
    enabled: (isLocalAuthDisabled || Boolean(userId)) && Boolean(editor?.id),
  });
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
  const publishProducts = useMutation({
    mutationFn: publishCatalogProducts,
    onSuccess: async (result) => {
      setPublicationRequestKey(result.requestKey);
      setPendingRequestKey(null);
      setSelectedProductIds(new Set());
      setPublishModalVisible(false);
      setError("");
      await queryClient.invalidateQueries({
        queryKey: ["product-publication-jobs", userId ?? "local"],
      });
    },
    onError: (cause) => {
      setError(formatUserErrorMessage(cause, "تعذر جدولة عمليات النشر."));
    },
  });
  const retryPublication = useMutation({
    mutationFn: retryProductPublicationJobs,
    onSuccess: async () => {
      if (publicationRequestKey) {
        await queryClient.invalidateQueries({
          queryKey: [
            "product-publication-jobs",
            userId ?? "local",
            publicationRequestKey,
          ],
        });
      }
    },
    onError: (cause) => {
      setError(formatUserErrorMessage(cause, "تعذرت إعادة محاولة النشر."));
    },
  });
  const createExtractionDraft = useMutation({
    mutationFn: (suggestionId: string) =>
      createExtractionProductDraft(suggestionId),
    onSuccess: async (product) => {
      await refresh();
      openEditor({
        id: product.id,
        value: draftFromProduct(product),
        mediaPreviews: product.mediaPreviews,
      });
      setError("");
    },
    onError: (cause) =>
      setError(
        formatUserErrorMessage(cause, "تعذر إنشاء مسودة من الاقتراح."),
      ),
  });
  const allProducts = catalog.data ?? [];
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
  const normalizedProductSearch = useMemo(
    () =>
      normalizeArabicDigits(productSearch).trim().toLocaleLowerCase("ar"),
    [productSearch],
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
  const selectableVisibleProducts = useMemo(
    () =>
      visibleProducts.filter(
        (product) => productPublicationDisabledReason(product) === null,
      ),
    [visibleProducts],
  );
  const extractionPages = extractions.data?.pages ?? [];
  const extractionSuggestions = useMemo(
    () => extractionPages.flatMap((page) => page.suggestions),
    [extractionPages],
  );
  const extractionQueue = extractionPages[0]?.pendingJobs;
  const extractionWorkspaceCountry = (
    extractionPages[0] as { workspaceCountry?: string | null } | undefined
  )?.workspaceCountry;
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
    ? (targetedExtraction.data?.suggestions ?? []).filter((item) =>
        targetedExtraction.data?.sourceJob || item.sources.some((source) => source.id === targetedSourceMessageId),
      )
    : [];
  const editorSuggestionPool = [...targetResults, ...extractionSuggestions];
  const targetJob = targetedExtraction.data?.sourceJob;
  const targetJobLabels = {
    pending: "الطلب في طابور التحليل.",
    processing: "يجري تحليل الرسائل الآن.",
    waiting_media: "التحليل بانتظار تنزيل الصورة.",
    waiting_association: "التحليل بانتظار تأكيد ربط الصور بالنص من مصادر البيانات.",
    failed: "تعذّر التحليل. يمكنك مراجعة الرسائل وإعادة المحاولة من مصادر البيانات.",
  } as const;
  // Review work only. This badge used to add the scanned post candidates to the
  // number of loaded suggestion rows, so it counted twenty post candidates and
  // eighteen «ليست منتجات» rows as twenty things the merchant owed a decision on
  // — and it could never exceed the fifty rows the first page held.
  const extractionCount = extractions.isPending
    ? null
    : extractionCounts.pendingProductReview + extractionCounts.possibleDuplicate + extractionCounts.updateProposed;
  const tabCounts: Record<CatalogTabId, number | null> = useMemo(() => {
    if (catalog.data === undefined) {
      return {
        all: null,
        drafts: null,
        active: null,
        archived: null,
        extractions: extractionCount,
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
      extractions: extractionCount,
    };
  }, [allProducts, catalog.data, extractionCount]);
  const selectCatalogTab = (tab: CatalogTabId) => {
    if (tab === activeTab) return;
    setActiveTab(tab);
    setSelectedProductIds(new Set());
    setError("");
  };
  const selectedAllVisible =
    selectableVisibleProducts.length > 0 &&
    selectableVisibleProducts.every((product) =>
      selectedProductIds.has(product.id),
    );
  const connectedAccounts = publishableAccounts.data ?? [];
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
  const selectedTargets = connectedAccounts.filter(
    (account) =>
      account.authorizationStatus === "ready" &&
      selectedTargetKeys.has(`${account.channel}:${account.accountId}`),
  );
  const repeatedPublicationCount = selectedProducts.filter((product) =>
    (product.publicationHistory ?? []).some((publication) =>
      selectedTargets.some(
        (target) =>
          target.channel === publication.channel &&
          target.accountId === publication.accountId,
      ),
    ),
  ).length;
  const instagramMediaMissing =
    selectedTargets.some(({ channel }) => channel === "instagram") &&
    selectedProducts.some((product) => product.mediaUrls.length === 0);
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
  const startProductPublication = () => {
    if (selectedTargets.length === 0 || selectedProducts.length === 0) return;
    if (
      selectedTargets.some(({ channel }) => channel === "instagram") &&
      selectedProducts.some((product) => product.mediaUrls.length === 0)
    ) {
      return;
    }
    const requestKey = pendingRequestKey ?? randomUUID();
    setPendingRequestKey(requestKey);
    publishProducts.mutate({
      requestKey,
      productIds: selectedProducts.map((product) => product.id),
      targets: selectedTargets.map(({ channel, accountId }) => ({
        channel,
        accountId,
      })),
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
    cause instanceof ApiError && cause.status === 409 &&
    (cause.data as { code?: string } | null)?.code === "WHATSAPP_REPROCESS_ALREADY_ACTIVE";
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
        title: active ? "لدى المجموعة طلب تحليل قائم" : "لم تُجدول إعادة التحليل",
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
      setError(
        formatUserErrorMessage(cause, "تعذرت إعادة الاقتراح للمراجعة."),
      ),
  });
  const changeProposals = useQuery({
    queryKey: ["product-change-proposals", userId ?? "local"],
    queryFn: () => getProductChangeProposals(),
    enabled: (isLocalAuthDisabled || Boolean(userId)) && activeTab === "extractions",
    retry: false,
    refetchInterval: POLL_LIST_MS,
  });
  const [bulkAcceptingProposals, setBulkAcceptingProposals] = useState(false);
  const [bulkProposalProgress, setBulkProposalProgress] = useState({
    done: 0,
    total: 0,
  });

  const acceptAllPendingProposals = (proposalIds: string[]) => {
    if (bulkAcceptingProposals || decideProposal.isPending || !proposalIds.length) {
      return;
    }
    Alert.alert(
      "اعتماد جميع التحديثات؟",
      `سيتم تطبيق ${formatArabicNumber(proposalIds.length)} مقترحات تحديث على منتجاتك دفعة واحدة.`,
      [
        { text: "إلغاء", style: "cancel" },
        {
          text: "اعتماد الكل",
          onPress: () => {
            void (async () => {
              setBulkAcceptingProposals(true);
              setBulkProposalProgress({ done: 0, total: proposalIds.length });
              let accepted = 0;
              try {
                for (const proposalId of proposalIds) {
                  await decideProductChangeProposal(proposalId, "accepted");
                  accepted += 1;
                  setBulkProposalProgress({
                    done: accepted,
                    total: proposalIds.length,
                  });
                }
                showAppNotice({
                  title: "تم اعتماد التحديثات",
                  message: `طُبّق ${formatArabicNumber(accepted)} تحديثات على منتجاتك بنجاح.`,
                  tone: "success",
                });
              } catch (cause) {
                setError(
                  formatUserErrorMessage(
                    cause,
                    "تعذر اعتماد بعض مقترحات التحديث. أعد المحاولة.",
                  ),
                );
              } finally {
                setBulkAcceptingProposals(false);
                if (accepted > 0) {
                  await Promise.all([
                    refresh(),
                    queryClient.invalidateQueries({
                      queryKey: ["product-change-proposals", userId ?? "local"],
                    }),
                  ]);
                }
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
      setError(formatUserErrorMessage(cause, "تعذر تسجيل قرار التحديث.")),
  });
  const undoDismissal = (suggestionIds: string[]) => {
    Promise.all(suggestionIds.map((id) => restoreExtraction.mutateAsync(id)))
      .then(async () => {
        showAppNotice({
          title: "عادت الاقتراحات إلى المراجعة",
          message: "أُعيدت الاقتراحات المستبعدة إلى قائمة المراجعة.",
          tone: "success",
        });
        await refresh();
      })
      .catch((cause: unknown) =>
        setError(
          formatUserErrorMessage(cause, "تعذرت إعادة الاقتراحات المستبعدة."),
        ),
      );
  };
  const dismissManyExtractions = (suggestionIds: string[]) => {
    Promise.all(suggestionIds.map((id) => dismissProductExtraction(id)))
      .then(async () => {
        setSelectedSuggestionIds(new Set());
        showAppNotice({
          title: `استُبعد ${formatArabicNumber(suggestionIds.length)} اقتراحًا`,
          message: "يمكنك التراجع عن ذلك من هذا الإشعار.",
          tone: "info",
          actionLabel: "تراجع",
          onAction: () => undoDismissal(suggestionIds),
        });
        await refresh();
      })
      .catch((cause: unknown) =>
        setError(
          formatUserErrorMessage(cause, "تعذر استبعاد الاقتراحات المحددة."),
        ),
      );
  };
  const reprocessManyExtractions = async (suggestionIds: string[]) => {
    if (batchReprocessPending || reprocessExtraction.isPending) return;
    setBatchReprocessPending(true);
    setError("");
    try {
      const results = await Promise.allSettled(suggestionIds.map((id) => reprocessProductExtraction(id)));
      const queued = results.filter((result) => result.status === "fulfilled" && result.value.queued).length;
      const active = results.filter((result) => result.status === "rejected" && reprocessIsActive(result.reason)).length;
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
      openEditor({
        id: product.id,
        value: draftFromProduct(product),
        mediaPreviews: product.mediaPreviews,
        importedFromPost: product.status !== "active",
      });
      setError("");
    },
    onError: (cause) =>
      setError(
        formatUserErrorMessage(cause, "تعذر استيراد المنشور كمسودة."),
      ),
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
      const postImageUrl =
        post.imageUrl?.startsWith("https://") ? post.imageUrl : null;
      openEditor({
        id: null,
        value: {
          ...emptyDraft,
          sku: extractedData.sku,
          name: extractedData.name ?? "",
          aliases: extractedData.aliases,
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
        importedMetaPost:
          platform === "facebook" || platform === "instagram"
            ? {
                platform,
                id: post.id,
                text: post.text,
                publishedAt: post.publishedAt,
                url: post.url,
                imageUrl: postImageUrl,
                mediaType: post.mediaType,
              }
            : undefined,
      });
      setError("");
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
  ) => {
    if (!product && suggestion.sourceMediaPreviewsComplete !== true) {
      setError("تعذّر تجهيز معاينات وسائط المصادر؛ حدّث الصفحة وحاول مجددًا قبل تعديل الاقتراح.");
      return;
    }
    const sourcePreviews = reviewSourcePreviews(suggestion.sources);
    const extractedDraft = useExtractedValues ? draftFromExtraction(suggestion) : emptyDraft;
    openEditor(
      product
        ? {
            id: product.id,
            value: draftFromProduct(product),
            mediaPreviews: product.mediaPreviews,
            sourceContext: suggestion.sources.map((source) => source.text),
          }
        : {
            id: null,
            value: {
              ...extractedDraft,
              ...(overridePrice !== undefined ? { price: overridePrice } : {}),
              mediaUrls: sourcePreviews.map((preview) => preview.id),
            },
            mediaPreviews: sourcePreviews,
            extractionSuggestionId: suggestion.id,
            sourceContext: suggestion.sources.map((source) => source.text),
          },
    );
    setError("");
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
          ? (catalog.data?.find(
              (item) => item.id === suggestion.productId,
            ) ?? null)
          : null
      }
      actionPending={
        createExtractionDraft.isPending ||
        dismissExtraction.isPending ||
        reviewExtraction.isPending ||
        proposeUpdate.isPending ||
        reprocessExtraction.isPending ||
        batchReprocessPending ||
        restoreExtraction.isPending ||
        decideProposal.isPending
      }
      selected={selectedSuggestionIds.has(suggestion.id)}
      onToggleSelected={selectable ? () => toggleReviewSelection(suggestion.id) : undefined}
      onCreateDraft={() =>
        extractionRequiresEditor(suggestion)
          ? openExtractionEditor(suggestion, null, true)
          : createExtractionDraft.mutate(suggestion.id)
      }
      onSelectPriceOption={(selectedPrice) =>
        openExtractionEditor(suggestion, null, true, selectedPrice)
      }
      onDismiss={() => confirmDismissExtraction(suggestion.id)}
      onProposeUpdate={(productId) =>
        proposeUpdate.mutate({
          suggestionId: suggestion.id,
          productId,
        })
      }
      onReprocess={() =>
        reprocessExtraction.mutate(suggestion.id)
      }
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
                        (item) =>
                          item.id === suggestion.productId,
                      ) ?? null)
                    : null;
                if (
                  suggestion.status === "draft_created" &&
                  !linkedProduct
                ) {
                  setError(
                    "تعذر العثور على المسودة المرتبطة. حدّث قائمة المنتجات ثم أعد المحاولة.",
                  );
                  return;
                }
                openExtractionEditor(
                  suggestion,
                  linkedProduct,
                  false,
                );
              } else if (
                field !== "grouping" &&
                suggestion.classification === "product"
              ) {
                openExtractionEditor(
                  suggestion,
                  suggestion.status === "draft_created"
                    ? (catalog.data?.find(
                        (item) =>
                          item.id === suggestion.productId,
                      ) ?? null)
                    : null,
                  true,
                );
              }
            },
          },
        );
      }}
      onEditProduct={(product) =>
        openEditor({
          id: product.id,
          value: draftFromProduct(product),
          mediaPreviews: product.mediaPreviews,
        })
      }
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
          title="المنتجات"
          back={
            returnTo === "settings"
              ? {
                  href: "/(tabs)/more/settings",
                  label: "العودة إلى الإعدادات",
                }
              : undefined
          }
        />
        <CatalogTabs
          primary
          activeTab={activeTab === "extractions" ? "extractions" : "all"}
          counts={tabCounts}
          onSelect={selectCatalogTab}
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
                <Pressable accessibilityRole="button" accessibilityState={{ expanded: !requestPanelClosed }}
                  style={styles.disclosureAction} onPress={() => setRequestPanelClosed((closed) => !closed)}>
                  <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
                    {requestGroupIds.length > 1 ? "نتائج الطلب الجماعي" : "نتائج الرسالة المحددة"}
                  </Text>
                  <Icon name={requestPanelClosed ? "plus" : "minus"} size={16} color={colors.primary} />
                </Pressable>
                {!requestPanelClosed ? <>
                {requestGroupIds.length > 1 && groupSourceMessageIds ? (
                  <View style={styles.section}>
                    <DropdownField
                      label={`المجموعة ${formatArabicNumber(groupIndex + 1)} من ${formatArabicNumber(requestGroupIds.length)} — تغيير المجموعة`}
                      options={requestGroupIds.map((id, index) => ({ value: id, label: `المجموعة ${formatArabicNumber(index + 1)}` }))}
                      value={targetedSourceMessageId}
                      onSelect={(id) => {
                        const index = requestGroupIds.indexOf(id);
                        if (index >= 0) setGroupSelection({ request: groupSourceMessageIds, index });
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
                  {targetedExtraction.isPending ? "جارٍ التحقق من نتيجة الرسالة…"
                    : targetedExtraction.isError ? "تعذّر التحقق من حالة الرسالة."
                    : targetJob?.status ? targetJobLabels[targetJob.status]
                    : (targetJob?.outcome as string | null | undefined) === "quota_paused"
                      ? "توقّف تحليل هذه الرسالة مؤقتًا لانتهاء حصة الذكاء الاصطناعي لهذا الشهر. يُستأنف تلقائيًا، أو رقِّ خطتك لمتابعته الآن."
                    : targetJob?.outcome === "needs_text" ? "لم نجد نصاً كافياً للتحليل في الرسائل المرتبطة."
                    : targetResults.length ? "النتائج جاهزة. اختر نتيجة لعرض تفاصيلها."
                    : "لا توجد نتيجة مرتبطة بهذه الرسالة حالياً."}
                </Text>
                {targetedExtraction.isError || !targetResults.length ? (
                  <ActionButton label="تحديث حالة الرسالة" icon="refresh-cw" secondary compact
                    disabled={targetedExtraction.isFetching} onPress={() => void targetedExtraction.refetch()} />
                ) : null}
                {targetJob?.status === "waiting_association" || targetJob?.status === "failed" ? (
                  <ActionButton
                    label={targetJob.groupJid ? (targetJob.status === "waiting_association" ? "راجع ربط رسائل المجموعة" : "راجع رسائل المجموعة") : "فتح مصادر البيانات"}
                    icon="arrow-right" secondary compact
                    onPress={() => router.push({ pathname: "/(tabs)/more/sources", params: targetJob.groupJid ? {
                      reviewGroupJid: targetJob.groupJid,
                      reviewGroupFilter: "issues",
                      reviewRequestId: randomUUID(),
                    } : {} })} />
                ) : null}
                {targetResults.map((suggestion) => {
                  const expanded = requestDetailId === suggestion.id;
                  const title = suggestion.classification === "product"
                    ? suggestion.extractedData.name?.trim() || "اقتراح منتج بدون اسم"
                    : "لم يُستخرج منتج من الرسالة";
                  return (
                    <View key={suggestion.id} style={styles.section}>
                      <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
                        accessibilityLabel={`${expanded ? "إخفاء تفاصيل" : "مراجعة"} ${title}`}
                        style={styles.disclosureAction} onPress={() => setRequestDetailId(expanded ? null : suggestion.id)}>
                        <View style={styles.productHeadingCopy}>
                          <Text style={[styles.productName, { color: colors.foreground }]}>{title}</Text>
                          <Text style={[styles.helper, { color: colors.mutedForeground }]}>{extractionStatusLabel(suggestion)}</Text>
                        </View>
                        <Text style={[styles.link, { color: colors.primary }]}>{expanded ? "إخفاء التفاصيل" : "مراجعة"}</Text>
                      </Pressable>
                      {expanded ? renderExtractionCard(suggestion, false) : null}
                    </View>
                  );
                })}
                </> : null}
              </Panel>
            ) : null}
            <ExtractionFilterTabs
              activeFilter={extractionFilter}
              counts={extractionCounts}
              loading={extractions.isPending}
              onSelect={(filter) => {
                if (filter === extractionFilter) return;
                setExtractionFilter(filter);
                setSelectedSuggestionIds(new Set());
                setError("");
              }}
            />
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
                  <Text style={[styles.priceOptionBadgeText, { color: colors.primary }]}>
                    {saveWorkspaceCountry.isPending ? "جارٍ الحفظ…" : "ضبط"}
                  </Text>
                </Pressable>
              </View>
            ) : null}
            <View style={styles.reviewToolsRow}>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: senderFiltersOpen }}
              style={styles.disclosureAction} onPress={() => setSenderFiltersOpen((open) => !open)}>
              <Text style={[styles.link, { color: colors.primary }]}>
                {senderRoleFilter === "all" ? "تصفية حسب المرسل" : `المرسل: ${senderRoleLabels[senderRoleFilter]}`}
              </Text>
              <Icon name={senderFiltersOpen ? "chevron-up" : "chevron-down"} size={16} color={colors.primary} />
            </Pressable>
              <Pressable accessibilityRole="button" accessibilityState={{ expanded: reviewToolsOpen }}
                style={styles.disclosureAction} onPress={() => setReviewToolsOpen((open) => !open)}>
                <Text style={[styles.link, { color: colors.primary }]}>تحليل الرسائل</Text>
                <Icon name={reviewToolsOpen ? "chevron-up" : "chevron-down"} size={16} color={colors.primary} />
              </Pressable>
            </View>
            {reviewToolsOpen ? <View style={styles.section}>
            <ProductExtractionQueueStrip
              counts={extractionQueue}
              onOpenSources={() => router.push("/(tabs)/more/sources")}
            />
            <ActionButton
              label="اختيار رسائل واتساب من مصادر البيانات"
              icon="message-circle"
              secondary
              onPress={() => router.push("/(tabs)/more/sources")}
            />
            </View> : null}
            {senderFiltersOpen ? <View style={styles.senderFilterRow}>
              {(Object.keys(senderRoleLabels) as Array<
                keyof typeof senderRoleLabels
              >).map((role) => (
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
            </View> : null}
            {extractionFilter === "updates" ? (
              <ChangeProposalList
                proposals={changeProposals.data?.proposals ?? []}
                loading={changeProposals.isLoading}
                error={
                  changeProposals.isError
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
                onAcceptAll={acceptAllPendingProposals}
                onRetry={() => void changeProposals.refetch()}
              />
            ) : null}
            {extractionFilter === "not_product" ? (
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                {NOT_PRODUCT_FILTER_NOTE}
              </Text>
            ) : null}
            {extractionPagination.total > extractionSuggestions.length ? (
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                المعروض {formatArabicNumber(extractionSuggestions.length)} من{" "}
                {formatArabicNumber(extractionPagination.total)}
              </Text>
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
                  onPress={() =>
                    dismissManyExtractions([...selectedSuggestionIds])
                  }
                  style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}
                >
                  <Text style={[styles.link, { color: colors.destructive }]}>
                    استبعاد المحدد
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={batchReprocessPending || reprocessExtraction.isPending}
                  onPress={() =>
                    void reprocessManyExtractions([...selectedSuggestionIds])
                  }
                  style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}
                >
                  <Text style={[styles.link, { color: colors.primary }]}>
                    {batchReprocessPending ? "جارٍ إرسال طلبات التحليل…" : "إعادة تحليل المحدد"}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setSelectedSuggestionIds(new Set())}
                  style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}
                >
                  <Text style={[styles.link, { color: colors.mutedForeground }]}>
                    إلغاء التحديد
                  </Text>
                </Pressable>
              </View>
            ) : null}
            {extractions.isRefetchError && extractions.data !== undefined ? (
              <ProductRefreshNotice fetching={extractions.isFetching} onRetry={() => void extractions.refetch()} />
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
              <View accessibilityRole="progressbar" style={styles.reviewSkeleton}>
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
                      onToggleSelected={() => toggleReviewSelection(suggestion.id)}
                      onToggleDetails={() => setExpandedReviewId(suggestion.id)}
                    />
                  );
                })}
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
                        borderColor: colors.border,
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
            ) : extractionFilter === "updates" ? null : (
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                {extractionFilterDefinition.emptyMessage}
              </Text>
            )}
            <Text style={[styles.helper, { color: colors.mutedForeground }]}>
              الاقتراحات لا تُستخدم في الردود قبل المراجعة والتفعيل.
            </Text>
            <Panel style={styles.scanPanel}>
              <Pressable accessibilityRole="button" accessibilityState={{ expanded: scanPanelOpen }}
                style={styles.disclosureAction} onPress={() => setScanPanelOpen((open) => !open)}>
                <Text style={[styles.sectionTitle, { color: colors.foreground }]}>فحص محتوى الحسابات المتصلة</Text>
                <Icon name={scanPanelOpen ? "minus" : "plus"} size={16} color={colors.primary} />
              </Pressable>
              {scanPanelOpen ? <>
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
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
                    const selected = activeScanPlatform === account.platform;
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
                          !account.ready ||
                          scanConnectedPosts.isPending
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
                              style={[styles.helper, { color: colors.warning }]}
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
                    style={[styles.helper, { color: colors.mutedForeground }]}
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
                          opacity: activeScanPlatform === "whatsapp" ? 1 : 0.55,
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
                          اختر مجموعة الرسائل من المصادر وأضفها إلى مراجعة المنتجات.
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
                          opacity: activeScanPlatform === "whatsapp" ? 0.55 : 1,
                        },
                      ]}
                    >
                      <Icon name="file-text" size={18} color={colors.primary} />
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
              </> : null}
            </Panel>
            {scanPanelOpen && analysisSummary ? (
              <Text style={[styles.helper, { color: colors.primary }]}>
                {analysisSummary}
              </Text>
            ) : null}
            {scanPanelOpen ? scannedPosts.map((post) => (
              <Panel key={post.id} style={styles.scannedPost}>
                <View style={styles.scannedPostHeader}>
                  <Text
                    style={[styles.accountName, { color: colors.foreground }]}
                  >
                    {post.publishedAt
                      ? (formatArabicDateTime(post.publishedAt) ?? "منشور حديث")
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
                    style={[styles.description, { color: colors.foreground }]}
                  >
                    {post.text}
                  </Text>
                ) : (
                  <Text
                    style={[styles.helper, { color: colors.mutedForeground }]}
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
                  الإعجابات: {formatArabicNumber(post.likes ?? 0)} · التعليقات:{" "}
                  {formatArabicNumber(post.comments ?? 0)}
                </Text>
                <ActionButton
                  label={
                    extractScannedPost.isPending &&
                    extractScannedPost.variables.post.id === post.id
                      ? "جارٍ استخراج البيانات..."
                      : "استخراج كمسودة"
                  }
                  icon="file-plus"
                  disabled={!post.text.trim() || extractScannedPost.isPending}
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
                    style={[styles.helper, { color: colors.mutedForeground }]}
                  >
                    يعتمد الاستخراج على نص المنشور فقط؛ راجع الصورة يدويًا.
                  </Text>
                ) : null}
                {!post.text.trim() ? (
                  <Text
                    style={[styles.helper, { color: colors.mutedForeground }]}
                  >
                    لا يمكن استخراج بيانات المنتج تلقائيًا من منشور بلا نص.
                  </Text>
                ) : null}
              </Panel>
            )) : null}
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
                    borderColor: colors.border,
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
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="إضافة منتج"
                onPress={() =>
                  openEditor({ id: null, value: emptyDraft, mediaPreviews: [] })
                }
                style={({ pressed }) => [
                  styles.addButton,
                  {
                    backgroundColor: colors.primary,
                    opacity: pressed ? 0.84 : 1,
                  },
                ]}
              >
                <Icon name="plus" size={16} color={colors.primaryForeground} />
                <Text
                  style={{
                    color: colors.primaryForeground,
                    fontWeight: "700",
                    fontSize: 12,
                  }}
                >
                  إضافة منتج
                </Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="إجراءات الكتالوج"
                accessibilityState={{ expanded: catalogToolsOpen }} style={[styles.headerIconAction, { borderColor: colors.border }]}
                onPress={() => setCatalogToolsOpen((open) => !open)}>
                <Icon name={catalogToolsOpen ? "chevron-up" : "chevron-down"} size={17} color={colors.primary} />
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
              <CatalogTabs activeTab={activeTab} counts={tabCounts} onSelect={selectCatalogTab} />
              {selectedProductIds.size > 0 ? (
              <View style={styles.selectionActions}>
                {selectedProducts.length ? (
                  <Text
                    style={[styles.helper, { color: colors.mutedForeground }]}
                  >
                    المحدد: {formatArabicNumber(selectedProducts.length)}
                  </Text>
                ) : null}
                {selectedProductIds.size ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="إلغاء تحديد المنتجات"
                    hitSlop={10}
                    onPress={() => {
                      setSelectedProductIds(new Set());
                      setError("");
                    }}
                  >
                    <Text style={[styles.link, { color: colors.primary }]}>
                      إلغاء التحديد
                    </Text>
                  </Pressable>
                ) : null}
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityLabel="تحديد جميع المنتجات المعتمدة المعروضة"
                  accessibilityState={{
                    checked: selectedAllVisible,
                    disabled: selectableVisibleProducts.length === 0,
                  }}
                  disabled={selectableVisibleProducts.length === 0}
                  onPress={toggleAllVisibleProducts}
                  style={({ pressed }) => [
                    styles.selectAll,
                    {
                      opacity:
                        selectableVisibleProducts.length === 0
                          ? 1
                          : pressed
                            ? 0.7
                            : 1,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.checkbox,
                      {
                        borderColor:
                          selectableVisibleProducts.length === 0
                            ? colors.disabledForeground
                            : selectedAllVisible
                              ? colors.primary
                              : colors.border,
                        backgroundColor: selectedAllVisible
                          ? colors.primary
                          : "transparent",
                      },
                    ]}
                  >
                    {selectedAllVisible ? (
                      <Icon
                        name="check"
                        size={13}
                        color={colors.primaryForeground}
                      />
                    ) : null}
                  </View>
                  <Text
                    style={[
                      styles.link,
                      {
                        color:
                          selectableVisibleProducts.length === 0
                            ? colors.disabledForeground
                            : colors.primary,
                      },
                    ]}
                  >
                    تحديد الكل
                  </Text>
                </Pressable>
              </View>
              ) : null}
            </Panel>
            {catalog.isRefetchError && catalog.data !== undefined ? (
              <ProductRefreshNotice fetching={catalog.isFetching} onRetry={() => void catalog.refetch()} />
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
                  selectionDisabledReason={productPublicationDisabledReason(
                    product,
                  )}
                  onToggleSelection={() => toggleProductSelection(product.id)}
                  onShare={() => {
                    const text = formatProductShareText(product);
                    void shareTextContent(text, product.name.trim() || "منتج")
                      .then((outcome) => {
                        if (outcome === "copied") {
                          showAppNotice({
                            title: "تم نسخ بطاقة المنتج",
                            message: "يمكنك لصقها مباشرة في واتساب أو أي محادثة.",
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
                  onEdit={(field) => {
                    setCompletionTarget(field ? { productId: product.id, field } : null);
                    openEditor({
                      id: product.id,
                      value: draftFromProduct(product),
                      mediaPreviews: product.mediaPreviews,
                    });
                  }}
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
                  <ActionButton
                    label="إضافة منتج"
                    icon="plus"
                    secondary
                    onPress={() =>
                      openEditor({
                        id: null,
                        value: emptyDraft,
                        mediaPreviews: [],
                      })
                    }
                  />
                  <ActionButton
                    label="مراجعة الاقتراحات"
                    icon="search"
                    onPress={() => selectCatalogTab("extractions")}
                  />
                </View>
              </Panel>
            )}
          </View>
        ) : null}

        {activeTab !== "extractions" && publicationRequestKey ? (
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
            <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
              منشورات سابقة — استخراج بيانات المنتجات
            </Text>
            {candidates.isError ? (
              <Text style={{ color: colors.destructive, textAlign: "right" }}>
                {formatUserErrorMessage(
                  candidates.error,
                  "تعذر تحميل المنشورات المرشحة.",
                )}
              </Text>
            ) : candidates.isPending ? (
              <Text
                style={{ color: colors.mutedForeground, textAlign: "right" }}
              >
                جارٍ تحميل المنشورات...
              </Text>
            ) : candidates.data?.length ? (
              candidates.data.slice(0, 20).map((post) => (
                <Panel key={post.id} style={styles.candidate}>
                  <Text
                    style={[styles.productName, { color: colors.foreground }]}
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
                      importPost.isPending && importPost.variables === post.id
                        ? "جارٍ إنشاء المسودة..."
                        : "استخراج بيانات المنتج واستيراده"
                    }
                    icon="file-plus"
                    disabled={importPost.isPending}
                    onPress={() => importPost.mutate(post.id)}
                  />
                </Panel>
              ))
            ) : (
              <Text
                style={{ color: colors.mutedForeground, textAlign: "right" }}
              >
                لا توجد منشورات منشورة غير مرتبطة بمنتج.
              </Text>
            )}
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
              {formatArabicNumber(selectedProducts.length)} منتجات محددة
            </Text>
            <Text
              style={[styles.publishBarHint, { color: colors.mutedForeground }]}
            >
              {hiddenSelectedCount > 0
                ? `منها ${formatArabicNumber(hiddenSelectedCount)} خارج نتائج البحث الحالية`
                : "راجع الحسابات والمحتوى قبل الجدولة"}
            </Text>
          </View>
          <ActionButton
            label="مراجعة النشر"
            icon="send"
            onPress={() => {
              setSelectedTargetKeys(new Set());
              setPendingRequestKey(randomUUID());
              setPublishModalVisible(true);
            }}
          />
        </Panel>
      ) : null}
      <ProductCsvImportModal
        visible={csvImportVisible}
        userId={userId}
        onClose={() => setCsvImportVisible(false)}
        onImported={() => selectCatalogTab("drafts")}
      />
      <Modal
        visible={editor !== null}
        transparent
        animationType="slide"
        onRequestClose={() => {
          requestEditorClose();
        }}
      >
        <View style={[styles.modalOverlay, { backgroundColor: colors.overlay }]}>
          <View
            style={[
              styles.dialog,
              { backgroundColor: colors.card, borderColor: colors.border },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: colors.foreground }]}>
                {editor?.id
                  ? "تعديل المنتج"
                  : editor?.extractionSuggestionId
                    ? "تصحيح الاقتراح وإنشاء مسودة"
                    : "إضافة منتج"}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="إغلاق نموذج المنتج"
                disabled={save.isPending || mediaUploading}
                onPress={requestEditorClose}
                style={styles.modalCloseButton}
              >
                <Icon name="x" size={21} color={colors.foreground} />
              </Pressable>
            </View>
            <View style={styles.editorSteps}>
              {(["البيانات", "الوسائط والمخزون", "المراجعة"] as const).map(
                (label, index) => {
                  const step = index as 0 | 1 | 2;
                  return (
                    <Pressable
                      key={label}
                      accessibilityRole="tab"
                      accessibilityState={{ selected: editorStep === step }}
                      onPress={() => setEditorStep(step)}
                      style={({ pressed }) => [
                        styles.editorStep,
                        {
                          backgroundColor:
                            editorStep === step
                              ? colors.primary
                              : colors.secondary,
                          opacity: pressed ? 0.75 : 1,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.editorStepLabel,
                          {
                            color:
                              editorStep === step
                                ? colors.primaryForeground
                                : colors.mutedForeground,
                          },
                        ]}
                      >
                        {formatArabicNumber(index + 1)}. {label}
                      </Text>
                    </Pressable>
                  );
                },
              )}
            </View>
            <ScrollView
              ref={editorScrollRef}
              contentContainerStyle={styles.form}
              keyboardShouldPersistTaps="handled"
              automaticallyAdjustKeyboardInsets
              keyboardDismissMode="on-drag"
            >
              {autosavedAt ? (
                <Text
                  accessibilityLiveRegion="polite"
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  {autosavedAt}
                </Text>
              ) : null}
              {error ? (
                <Text
                  accessibilityRole="alert"
                  style={[styles.helper, { color: colors.destructive }]}
                >
                  {error}
                </Text>
              ) : null}
              {editorStep === 0 ? (
              <>
              {editor?.importedFromPost ? (
                <Text style={[styles.helper, { color: colors.warning }]}>
                  استخرجنا البيانات المتاحة من المنشور. أكمل الحقول الناقصة
                  وراجعها قبل اعتماد المنتج للرد الآلي.
                </Text>
              ) : null}
              {editor?.importedMetaPost ? (
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  عند حفظ المنتج سيظهر المنشور الأصلي في صفحة المنشورات كمنشور
                  منشور على{" "}
                  {editor.importedMetaPost.platform === "facebook"
                    ? "فيسبوك"
                    : "إنستغرام"}
                  ، ولن يُعاد نشره.
                </Text>
              ) : null}
              {editor?.sourceContext?.length ? (
                <View
                  style={[
                    styles.sourceMessage,
                    { borderTopColor: colors.border },
                  ]}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: editorSourceContextOpen }}
                    onPress={() =>
                      setEditorSourceContextOpen((open) => !open)
                    }
                    style={styles.disclosureAction}
                  >
                    <Text
                      style={[styles.link, { color: colors.primary }]}
                    >
                      {editorSourceContextOpen
                        ? "إخفاء الرسالة الأصلية"
                        : editor.importedMetaPost
                          ? "عرض نص المنشور المصدر للمراجعة"
                          : "عرض الرسالة الأصلية للمراجعة"}
                    </Text>
                    <Icon
                      name={editorSourceContextOpen ? "chevron-up" : "chevron-down"}
                      size={16}
                      color={colors.primary}
                    />
                  </Pressable>
                  {editorSourceContextOpen
                    ? editor.sourceContext.map((sourceText, index) => (
                        <Text
                          key={`${index}:${sourceText}`}
                          style={[styles.helper, { color: colors.mutedForeground }]}
                        >
                          {sourceText || "لا يوجد نص في الرسالة المصدر."}
                        </Text>
                      ))
                    : null}
                </View>
              ) : null}
              {completionAnchor("name")}
              <Field
                label="اسم المنتج"
                value={editor?.value.name ?? ""}
                onChangeText={(name) => updateDraft({ name })}
                required
              />
              {!editor?.value.name.trim() ? (
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  أدخل اسم المنتج قبل الحفظ. لم يُستخدم عنوان المنشور أو نصه
                  كاسم للمنتج.
                </Text>
              ) : null}
              <Field
                label="رقم المنتج / SKU"
                value={editor?.value.sku ?? ""}
                onChangeText={(sku) => updateDraft({ sku: sku || null })}
                writingDirection="ltr"
              />
              <Field
                label="أسماء بديلة (افصل بينها بفاصلة)"
                value={editor?.value.aliases.join("، ") ?? ""}
                onChangeText={(value) =>
                  updateDraft({
                    aliases: value
                      .split(/[,،]/)
                      .map((alias) => alias.trim())
                      .filter(Boolean),
                  })
                }
              />
              {completionAnchor("description")}
              <Field
                label="وصف مؤكد"
                value={editor?.value.description ?? ""}
                onChangeText={(description) => updateDraft({ description })}
                multiline
              />
              {completionAnchor("price")}
              {completionAnchor("currency")}
              <View style={styles.inlineFields}>
                <View style={styles.inlineField}>
                  <Field
                    label="السعر (اختياري)"
                    value={editor?.value.price ?? ""}
                    onChangeText={(price) => {
                      const normalizedPrice = normalizeArabicDigits(price)
                        .replace(/٬/g, "")
                        .trim();
                      updateDraft({ price: normalizedPrice || null });
                    }}
                    keyboardType="decimal-pad"
                    writingDirection="ltr"
                  />
                </View>
                <View style={styles.inlineField}>
                  <DropdownField
                    label="العملة"
                    options={[
                      { value: "YER", label: "ريال يمني (YER)" },
                      { value: "SAR", label: "ريال سعودي (SAR)" },
                      { value: "AED", label: "درهم إماراتي (AED)" },
                      { value: "KWD", label: "دينار كويتي (KWD)" },
                      { value: "QAR", label: "ريال قطري (QAR)" },
                      { value: "OMR", label: "ريال عُماني (OMR)" },
                      { value: "BHD", label: "دينار بحريني (BHD)" },
                      { value: "EGP", label: "جنيه مصري (EGP)" },
                      { value: "JOD", label: "دينار أردني (JOD)" },
                      { value: "IQD", label: "دينار عراقي (IQD)" },
                      { value: "MAD", label: "درهم مغربي (MAD)" },
                      { value: "TND", label: "دينار تونسي (TND)" },
                      { value: "DZD", label: "دينار جزائري (DZD)" },
                      { value: "LBP", label: "ليرة لبنانية (LBP)" },
                      { value: "LYD", label: "دينار ليبي (LYD)" },
                      { value: "SDG", label: "جنيه سوداني (SDG)" },
                      { value: "SYP", label: "ليرة سورية (SYP)" },
                      { value: "TRY", label: "ليرة تركية (TRY)" },
                      { value: "USD", label: "دولار أمريكي (USD)" },
                      { value: "EUR", label: "يورو (EUR)" },
                      { value: "GBP", label: "جنيه إسترليني (GBP)" },
                    ]}
                    value={editor?.value.currency ?? ""}
                    onSelect={(currency) => updateDraft({ currency })}
                  />
                </View>
              </View>
              {editor?.value.price && !editor.value.currency ? (
                <Text style={[styles.helper, { color: colors.warning }]}>
                  اختر عملة للسعر، أو احذف السعر إذا أردت حفظ المسودة بدونه.
                </Text>
              ) : null}
              {completionAnchor("availability")}
              {editor?.value.inventoryTracked ? (
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  حالة التوفر تُحدّث تلقائيًا بحسب الكمية المتاحة.
                </Text>
              ) : (
                <ChoiceField
                  label="التوفر"
                  options={[
                    { value: "unknown", label: "غير محدد" },
                    { value: "in_stock", label: "متوفر" },
                    { value: "out_of_stock", label: "غير متوفر" },
                    { value: "preorder", label: "طلب مسبق" },
                  ]}
                  value={editor?.value.availability ?? "unknown"}
                  onSelect={(availability) =>
                    updateDraft({
                      availability:
                        availability as ProductDraft["availability"],
                    })
                  }
                />
              )}
              </>
              ) : null}
              {editorStep === 1 ? (
              <>
              {completionAnchor("media")}
              <View style={styles.productMediaSection}>
                <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
                  إضافة وسائط
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="اختيار صور أو فيديوهات للمنتج"
                  disabled={save.isPending || mediaUploading}
                  onPress={() => void addProductMedia()}
                  style={[
                    styles.addMediaButton,
                    {
                      backgroundColor: colors.background,
                      borderColor: colors.border,
                    },
                  ]}
                >
                  <Icon
                    name={mediaUploading ? "refresh-cw" : "plus"}
                    size={17}
                    color={colors.primary}
                  />
                  <Text style={{ color: colors.primary, fontWeight: "700" }}>
                    {mediaUploading
                      ? "جارٍ رفع الوسائط..."
                      : "اختيار من الجهاز"}
                  </Text>
                </Pressable>
                {editor?.mediaPreviews.length ? (
                  <View style={styles.productMediaList}>
                    {editor.mediaPreviews.map((media) => (
                      <View key={media.id} style={styles.productMediaItem}>
                        {media.mediaType === "image" ? (
                          <ProductMediaThumbnail
                            uri={media.url}
                            label="معاينة وسيط المنتج"
                          />
                        ) : (
                          <View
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
                        )}
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel="إزالة وسيط المنتج"
                          disabled={save.isPending || mediaUploading}
                          onPress={() => removeProductMedia(media.id)}
                          hitSlop={8}
                          style={[
                            styles.removeProductMedia,
                            { backgroundColor: colors.destructive },
                          ]}
                        >
                          <Icon
                            name="x"
                            size={14}
                            color={colors.destructiveForeground}
                          />
                        </Pressable>
                      </View>
                    ))}
                  </View>
                ) : null}
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  يمكنك إضافة صور أو فيديوهات، بحد أقصى 20 وسيطًا.
                </Text>
              </View>
              <ChoiceField
                label="إدارة المخزون"
                options={[
                  { value: "false", label: "بدون تتبع" },
                  { value: "true", label: "تتبع الكمية" },
                ]}
                value={String(editor?.value.inventoryTracked ?? false)}
                onSelect={(value) =>
                  updateDraft({ inventoryTracked: value === "true" })
                }
              />
              {editor?.value.inventoryTracked ? (
                <Field
                  label="الكمية الفعلية في المخزون"
                  value={String(editor.value.stockOnHand ?? 0)}
                  onChangeText={(value) => {
                    const digits = normalizeArabicDigits(value).replace(
                      /\D/g,
                      "",
                    );
                    const stockOnHand = Number(digits || 0);
                    if (stockOnHand <= 2_000_000_000) {
                      updateDraft({ stockOnHand });
                    }
                  }}
                  keyboardType="number-pad"
                  writingDirection="ltr"
                />
              ) : null}
              {editor?.value.inventoryTracked ? (
                <Field
                  label="حد التنبيه عند انخفاض المخزون (0 لتعطيله)"
                  value={String(editor.value.lowStockThreshold ?? 0)}
                  onChangeText={(value) => {
                    const digits = normalizeArabicDigits(value).replace(
                      /\D/g,
                      "",
                    );
                    const lowStockThreshold = Number(digits || 0);
                    if (lowStockThreshold <= 2_000_000_000) {
                      updateDraft({ lowStockThreshold });
                    }
                  }}
                  keyboardType="number-pad"
                  writingDirection="ltr"
                />
              ) : null}
              {editor?.value.inventoryTracked ? (
                <Field
                  label="سبب تعديل المخزون (اختياري)"
                  value={editor.value.inventoryReason ?? ""}
                  onChangeText={(inventoryReason) =>
                    updateDraft({ inventoryReason })
                  }
                />
              ) : null}
              {editor?.id && editor.value.inventoryTracked ? (
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  المحجوز للطلبات:{" "}
                  {formatArabicNumber(
                    catalog.data?.find((product) => product.id === editor.id)
                      ?.stockReserved ?? 0,
                  )}{" "}
                  · المتاح:{" "}
                  {formatArabicNumber(
                    Math.max(
                      0,
                      (editor.value.stockOnHand ?? 0) -
                        (catalog.data?.find(
                          (product) => product.id === editor.id,
                        )?.stockReserved ?? 0),
                    ),
                  )}
                </Text>
              ) : null}
              {editor?.id && editor.value.inventoryTracked ? (
                <View style={styles.inventoryHistory}>
                  <Text
                    style={[styles.fieldLabel, { color: colors.foreground }]}
                  >
                    آخر حركات المخزون
                  </Text>
                  {inventoryMovements.isPending ? (
                    <Text
                      style={[styles.helper, { color: colors.mutedForeground }]}
                    >
                      جارٍ تحميل سجل المخزون...
                    </Text>
                  ) : inventoryMovements.isError ? (
                    <View style={styles.inventoryHistory}>
                      <Text
                        style={[styles.helper, { color: colors.destructive }]}
                      >
                        {formatUserErrorMessage(
                          inventoryMovements.error,
                          "تعذّر تحميل سجل حركات المخزون.",
                        )}
                      </Text>
                      <ActionButton
                        label="إعادة تحميل سجل المخزون"
                        icon="refresh-cw"
                        secondary
                        onPress={() => void inventoryMovements.refetch()}
                      />
                    </View>
                  ) : inventoryMovements.data?.length ? (
                    inventoryMovements.data.slice(0, 5).map((movement) => (
                      <Text
                        key={movement.id}
                        style={[
                          styles.helper,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        {movement.reason} · {movement.stockDelta > 0 ? "+" : ""}
                        {formatArabicNumber(movement.stockDelta)} ·{" "}
                        {formatArabicDateTime(movement.createdAt) ?? ""}
                      </Text>
                    ))
                  ) : (
                    <Text
                      style={[styles.helper, { color: colors.mutedForeground }]}
                    >
                      لا توجد حركات مسجلة بعد.
                    </Text>
                  )}
                </View>
              ) : null}
              </>
              ) : null}
              {editorStep === 2 ? (
              <>
              {editorDiff.length ? (
                <Panel>
                  <Text style={[styles.description, { color: colors.foreground }]}>
                    ما الذي سيتغير عند الحفظ؟
                  </Text>
                  {editorDiff.map((change) => (
                    <Text
                      key={change.label}
                      style={[styles.helper, { color: colors.mutedForeground }]}
                    >
                      {change.label}: {change.before} ← {change.after}
                    </Text>
                  ))}
                </Panel>
              ) : null}
              {editor?.extractionSuggestionId &&
              editorSuggestionPool.find(
                (item) => item.id === editor.extractionSuggestionId,
              )?.status === "possible_duplicate" ? (
                <Panel>
                  <Text style={[styles.description, { color: colors.foreground }]}>
                    سبب إنشاء منتج مختلف عن المنتج المطابق (إلزامي)
                  </Text>
                  <CairoTextInput
                    accessibilityLabel="سبب إنشاء منتج مختلف"
                    value={editor.overrideReason ?? ""}
                    onChangeText={(value) =>
                      setEditor((current) =>
                        current
                          ? { ...current, overrideReason: value }
                          : current,
                      )
                    }
                    placeholder="مثال: مقاس مختلف ولونه متطابق"
                    style={[
                      styles.input,
                      {
                        color: colors.foreground,
                        borderColor: colors.border,
                        backgroundColor: colors.background,
                      },
                    ]}
                  />
                  {!editor.overrideReason?.trim() ? (
                    <Text
                      accessibilityRole="alert"
                      style={[styles.helper, { color: colors.destructive }]}
                    >
                      اكتب سببًا واضحًا قبل الحفظ؛ لا يمكن إنشاء منتج مطابق دون
                      تبرير.
                    </Text>
                  ) : null}
                </Panel>
              ) : null}
              {editor?.id && productChanges.data?.length ? (
                <Panel>
                  <Text style={[styles.description, { color: colors.foreground }]}>
                    سجل تغييرات المنتج
                  </Text>
                  {productChanges.data.slice(0, 8).map((change) => (
                    <Text
                      key={change.id}
                      style={[
                        styles.helper,
                        { color: colors.mutedForeground },
                      ]}
                    >
                      {productComparisonLabel(change.field)}:{" "}
                      {productComparisonValue(change.field, change.beforeValue)} ←{" "}
                      {productComparisonValue(change.field, change.afterValue)} ·{" "}
                      {formatArabicDate(change.createdAt)}
                    </Text>
                  ))}
                </Panel>
              ) : null}
              {!editor?.extractionSuggestionId ? (
                <ChoiceField
                  label="حالة السجل"
                  options={[
                    { value: "draft", label: "مسودة" },
                    { value: "active", label: "معتمد للرد الآلي" },
                    { value: "archived", label: "مؤرشف" },
                  ]}
                  value={editor?.value.status ?? "draft"}
                  onSelect={(status) =>
                    updateDraft({ status: status as ProductDraft["status"] })
                  }
                />
              ) : (
                <Text style={[styles.helper, { color: colors.warning }]}>
                  ستُحفظ المسودة دون اعتمادها أو إتاحتها للرد الآلي. راجع
                  البيانات ثم فعّلها من صفحة المنتج عند التأكد منها.
                </Text>
              )}
              {editor?.value.status === "active" ? (
                <Text style={[styles.helper, { color: colors.warning }]}>
                  تفعيل المنتج يسمح للرد الآلي باستخدام بياناته. تأكد من صحة
                  السعر والتوفر والوصف قبل الحفظ.
                </Text>
              ) : null}
              </>
              ) : null}
            </ScrollView>
            <View style={styles.footer}>
              {editor?.extractionSuggestionId &&
              editorSuggestionPool.find(
                (item) => item.id === editor.extractionSuggestionId,
              )?.status === "possible_duplicate" &&
              !editor.overrideReason?.trim() ? (
                <Text
                  accessibilityRole="alert"
                  style={[styles.helper, { color: colors.warning }]}
                >
                  أضف سببًا لإنشاء منتج مختلف في خطوة «المراجعة» قبل الحفظ.
                </Text>
              ) : null}
              <ActionButton
                label={
                  mediaUploading
                    ? "جارٍ رفع الوسائط..."
                    : save.isPending
                      ? "جارٍ الحفظ..."
                      : editor?.extractionSuggestionId
                        ? "حفظ المسودة"
                        : "حفظ المنتج"
                }
                icon={save.isPending ? "refresh-cw" : "save"}
                disabled={
                  save.isPending ||
                  mediaUploading ||
                  !editor?.value.name.trim() ||
                  Boolean(
                    editor?.extractionSuggestionId &&
                      editorSuggestionPool.find(
                        (item) => item.id === editor.extractionSuggestionId,
                      )?.status === "possible_duplicate" &&
                      !editor.overrideReason?.trim(),
                  )
                }
                onPress={() => void saveProduct()}
              />
              <ActionButton
                label="إلغاء"
                icon="x"
                secondary
                disabled={save.isPending || mediaUploading}
                onPress={requestEditorClose}
              />
            </View>
          </View>
        </View>
      </Modal>
      <ProductPublishModal
        visible={publishModalVisible}
        isPending={publishProducts.isPending}
        selectedProducts={selectedProducts}
        selectedTargetsCount={selectedTargets.length}
        connectedAccounts={connectedAccounts}
        accountsLoading={publishableAccounts.isPending}
        accountsError={publishableAccounts.isError ? publishableAccounts.error : null}
        selectedTargetKeys={selectedTargetKeys}
        instagramMediaMissing={instagramMediaMissing}
        repeatedPublicationCount={repeatedPublicationCount}
        renderThumbnail={(media, label) => (
          <ProductMediaThumbnail uri={media.url} label={label} />
        )}
        onToggleTarget={(key) =>
          setSelectedTargetKeys((current) => {
            const next = new Set(current);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
          })
        }
        onStartPublication={startProductPublication}
        onClose={() => setPublishModalVisible(false)}
      />
      <CountryPickerModal
        visible={countryPickerOpen}
        selectedCountry={
          ((extractionWorkspaceCountry?.trim().toUpperCase() || "YE") as CountryCode)
        }
        businessCountry
        onSelectCountry={(country) => saveWorkspaceCountry.mutate(country)}
        onClose={() => setCountryPickerOpen(false)}
      />
    </View>
  );
}

function ExtractionFieldReview({
  correct,
  disabled,
  correctLabel = "صحيح",
  incorrectLabel = "خاطئ أو ناقص",
  onSelect,
}: {
  correct: boolean | undefined;
  disabled: boolean;
  correctLabel?: string;
  incorrectLabel?: string;
  onSelect: (correct: boolean) => void;
}) {
  const colors = useColors();
  return (
    <View style={styles.fieldReview}>
      {(
        [
          [true, correctLabel],
          [false, incorrectLabel],
        ] as const
      ).map(([value, label]) => {
        const selected = correct === value;
        return (
          <Pressable
            key={label}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ selected, disabled }}
            disabled={disabled}
            onPress={() => onSelect(value)}
            style={[
              styles.reviewChoice,
              {
                backgroundColor: selected ? colors.primary : colors.secondary,
                borderColor: colors.border,
              },
            ]}
          >
            <Text
              style={{
                color: selected ? colors.primaryForeground : colors.foreground,
                fontSize: 12,
              }}
            >
              {label}
            </Text>
          </Pressable>
        );
      })}
      <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
        {correct === undefined
          ? "لم يراجع"
          : correct
            ? "تم تأكيده"
            : "يحتاج تصحيحًا"}
      </Text>
    </View>
  );
}

/** Marks the exact words the extraction relied on, instead of only quoting them. */
function EvidenceHighlightedText({
  text,
  sourceId,
  spans,
  numberOfLines,
  style,
}: {
  text: string;
  sourceId: string;
  spans: Array<{ sourceId: string; start: number; end: number }>;
  numberOfLines?: number;
  style?: React.ComponentProps<typeof Text>["style"];
}) {
  const colors = useColors();
  const pieces: React.ReactNode[] = [];
  let cursor = 0;
  const relevant = spans
    .filter(
      (span) =>
        span.sourceId === sourceId &&
        span.start >= 0 &&
        span.end > span.start &&
        span.start < text.length,
    )
    .sort((a, b) => a.start - b.start);
  for (const span of relevant) {
    const start = Math.max(cursor, Math.min(span.start, text.length));
    const end = Math.max(start, Math.min(span.end, text.length));
    if (start > cursor) {
      pieces.push(<React.Fragment key={`plain-${cursor}`}>{text.slice(cursor, start)}</React.Fragment>);
    }
    if (end > start) {
      pieces.push(
        <Text
          key={`span-${start}-${end}`}
          accessibilityLabel={`الدليل: ${text.slice(start, end)}`}
          style={{
            backgroundColor: colors.accent,
            color: colors.foreground,
            fontWeight: "700",
          }}
        >
          {text.slice(start, end)}
        </Text>,
      );
      cursor = end;
    }
  }
  if (cursor < text.length) {
    pieces.push(<React.Fragment key={`plain-end`}>{text.slice(cursor)}</React.Fragment>);
  }
  return (
    <Text numberOfLines={numberOfLines} style={style}>
      {pieces.length ? pieces : text}
    </Text>
  );
}

function editorDraftDiff(
  product: CatalogProduct,
  draft: ProductDraft,
): Array<{ label: string; before: string; after: string }> {
  const baseline = draftFromProduct(product);
  const fields: Array<[keyof ProductDraft, string]> = [
    ["name", "الاسم"],
    ["sku", "رقم المنتج"],
    ["description", "الوصف"],
    ["price", "السعر"],
    ["currency", "العملة"],
    ["availability", "التوفر"],
    ["status", "حالة السجل"],
    ["stockOnHand", "الكمية المتاحة"],
    ["lowStockThreshold", "حد التنبيه"],
  ];
  return fields
    .filter(([key]) =>
      Array.isArray(baseline[key]) && Array.isArray(draft[key])
        ? JSON.stringify(baseline[key]) !== JSON.stringify(draft[key])
        : baseline[key] !== draft[key],
    )
    .map(([key, label]) => ({
      label,
      before: formatProposalFieldValue(key, baseline[key]),
      after: formatProposalFieldValue(key, draft[key]),
    }));
}

function formatProposalFieldValue(field: keyof ProductDraft, value: unknown): string {
  if (field === "availability") {
    return (
      {
        unknown: "غير محدد",
        in_stock: "متوفر",
        out_of_stock: "غير متوفر",
        preorder: "طلب مسبق",
      }[String(value)] ?? formatProposalValue(value)
    );
  }
  if (field === "status") {
    return (
      {
        active: "مفعّل في الكتالوج",
        draft: "مسودة",
        archived: "مؤرشف",
      }[String(value)] ?? formatProposalValue(value)
    );
  }
  return formatProposalValue(value);
}

function formatProposalValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "فارغ";
  if (Array.isArray(value)) return value.join("، ") || "فارغ";
  return String(value);
}

const proposalStatusLabels: Record<ProductChangeProposal["status"], string> = {
  proposed: "بانتظار قرارك",
  accepted: "معتمد",
  rejected: "مرفوض",
  expired: "انتهت صلاحيته",
};

function ProductComparisonRow({ field, before, after, evidence }: {
  field: string;
  before: unknown;
  after: unknown;
  evidence?: string | null;
}) {
  const colors = useColors();
  return (
    <View style={styles.proposalDiffRow}>
      <Text style={[styles.fieldLabel, { color: colors.foreground }]}>{productComparisonLabel(field)}</Text>
      <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
        الحالي: {productComparisonValue(field, before)}
      </Text>
      <Text style={[styles.description, { color: colors.primary }]}>
        المقترح: {productComparisonValue(field, after)}
      </Text>
      {evidence ? (
        <Text style={[styles.evidence, { color: colors.mutedForeground }]}>الدليل: «{evidence}»</Text>
      ) : null}
    </View>
  );
}

function ChangeProposalList({
  proposals,
  loading,
  error,
  pending,
  bulkProgress,
  onDecide,
  onAcceptAll,
  onRetry,
}: {
  proposals: ProductChangeProposal[];
  loading: boolean;
  error: string | null;
  pending: boolean;
  bulkProgress: { done: number; total: number } | null;
  onDecide: (proposalId: string, decision: "accepted" | "rejected") => void;
  onAcceptAll: (proposalIds: string[]) => void;
  onRetry: () => void;
}) {
  const colors = useColors();
  const pendingProposalIds = proposals
    .filter((proposal) => proposal.status === "proposed")
    .map((proposal) => proposal.id);
  if (loading) {
    return (
      <View accessibilityRole="progressbar" style={styles.reviewSkeleton}>
        <Skeleton width="100%" height={18} />
        <Skeleton width="80%" height={54} />
      </View>
    );
  }
  if (error) {
    return (
      <View style={styles.inventoryHistory}>
        <Text accessibilityRole="alert" style={[styles.helper, { color: colors.destructive }]}>
          {error}
        </Text>
        <ActionButton label="إعادة المحاولة" icon="refresh-cw" secondary onPress={onRetry} />
      </View>
    );
  }
  if (!proposals.length) {
    return (
      <Text style={[styles.helper, { color: colors.mutedForeground }]}>
        لا توجد مقترحات تحديث لمنتجاتك. عند ورود بيانات جديدة لمنتج مطابق، ستظهر هنا لتقرر اعتمادها أو رفضها.
      </Text>
    );
  }
  return (
    <>
      {pendingProposalIds.length >= 2 ? (
        <ActionButton
          label={
            bulkProgress
              ? `جارٍ اعتماد ${formatArabicNumber(bulkProgress.done)} من ${formatArabicNumber(bulkProgress.total)}…`
              : `اعتماد جميع التحديثات (${formatArabicNumber(pendingProposalIds.length)})`
          }
          icon="check"
          compact
          disabled={pending}
          onPress={() => onAcceptAll(pendingProposalIds)}
        />
      ) : null}
      {[...proposals].sort((a, b) => Number(b.status === "proposed") - Number(a.status === "proposed")).map((proposal) => (
        <Panel key={proposal.id} style={styles.extractionCard}>
          <View style={styles.productHeading}>
            <Text style={[styles.productName, { color: colors.foreground }]}>
              {proposal.product?.name ?? "منتج محذوف"}
            </Text>
            <Text
              style={[
                styles.badge,
                {
                  color:
                    proposal.status === "proposed"
                      ? colors.primary
                      : colors.mutedForeground,
                  backgroundColor: colors.secondary,
                },
              ]}
            >
              {proposalStatusLabels[proposal.status]}
            </Text>
          </View>
          <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
            {formatArabicDateTime(proposal.createdAt) ?? "وقت غير محدد"}
            {proposal.decidedAt
              ? ` · بُتّ فيه ${formatArabicDateTime(proposal.decidedAt) ?? ""}`
              : ""}
          </Text>
          {Object.entries(proposal.diff).map(([field, change]) => (
            <ProductComparisonRow key={field} field={field} before={change.before} after={change.after} evidence={change.evidence} />
          ))}
          {proposal.status === "proposed" ? (
            <View style={styles.proposalActions}>
              <ActionButton
                label="اعتماد التحديث"
                icon="check"
                disabled={pending}
                onPress={() => Alert.alert(
                  "اعتماد تحديث المنتج؟",
                  "ستُطبّق القيم المقترحة على المنتج الحالي. هذا الإجراء لا ينشر المنتج على القنوات.",
                  [
                    { text: "إلغاء", style: "cancel" },
                    { text: "اعتماد التحديث", onPress: () => onDecide(proposal.id, "accepted") },
                  ],
                )}
              />
              <ActionButton
                label="رفض التحديث"
                icon="x"
                secondary
                disabled={pending}
                onPress={() => onDecide(proposal.id, "rejected")}
              />
            </View>
          ) : null}
        </Panel>
      ))}
    </>
  );
}

function ProductRefreshNotice({ fetching, onRetry }: { fetching: boolean; onRetry: () => void }) {
  const colors = useColors();
  return (
    <Panel style={styles.section}>
      <Text accessibilityRole="alert" style={[styles.helper, { color: colors.warning }]}>
        تعذّر التحديث. تُعرض آخر بيانات تم تحميلها.
      </Text>
      <ActionButton label={fetching ? "جارٍ التحديث…" : "إعادة المحاولة"} icon="refresh-cw"
        secondary compact disabled={fetching} onPress={onRetry} />
    </Panel>
  );
}

function ProductReviewSummaryCard({ suggestion, expanded, selected, onToggleSelected, onToggleDetails }: {
  suggestion: ProductExtractionSuggestion;
  expanded: boolean;
  selected: boolean;
  onToggleSelected: () => void;
  onToggleDetails: () => void;
}) {
  const colors = useColors();
  const { price, currency } = suggestion.extractedData;
  const summary = productReviewSummary(suggestion, formatArabicCurrency(price, currency?.trim() || null));
  const allMedia = suggestion.sources.flatMap((source) => source.mediaPreviews);
  const uniqueMediaCount = new Set(allMedia.map((media) => media.id)).size;
  const thumbnail = suggestion.classification === "product"
    ? allMedia.find((media) => media.mediaType === "image")
    : undefined;
  const group = suggestion.sources.find((source) => source.groupName)?.groupName;
  const mediaCountLabel =
    suggestion.classification === "product" && uniqueMediaCount > 1
      ? `${formatArabicNumber(uniqueMediaCount)} صور`
      : null;
  return (
    <Panel style={styles.extractionCard}>
      <View style={styles.productHeading}>
        {thumbnail ? <ProductMediaThumbnail uri={thumbnail.url} label="صورة من الرسائل المصدر" compact /> : null}
        <View style={styles.productHeadingCopy}>
          <Text style={[styles.productName, { color: colors.foreground }]}>{summary.title}</Text>
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            {[extractionStatusLabel(suggestion), group, mediaCountLabel].filter(Boolean).join(" · ")}
          </Text>
        </View>
        <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: selected }}
          accessibilityLabel={`تحديد ${summary.title}`} style={styles.reviewSummarySelect} onPress={onToggleSelected}>
          <View style={[styles.checkbox, { borderColor: selected ? colors.primary : colors.mutedForeground, backgroundColor: selected ? colors.primary : "transparent" }]}>
            {selected ? <Icon name="check" size={13} color={colors.primaryForeground} /> : null}
          </View>
        </Pressable>
      </View>
      {summary.price ? <Text style={[styles.description, { color: colors.foreground }]}>{summary.price}</Text> : null}
      {summary.decision ? <Text style={[styles.helper, { color: colors.mutedForeground }]}>يحتاج قرارك: {summary.decision}</Text> : null}
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
        accessibilityLabel={`${expanded ? "إخفاء تفاصيل" : summary.action} — ${summary.title}`}
        style={styles.disclosureAction} onPress={onToggleDetails}>
        <Text style={[styles.link, { color: colors.primary }]}>{expanded ? "إخفاء التفاصيل" : summary.action}</Text>
        <Icon name={expanded ? "chevron-up" : "chevron-down"} size={16} color={colors.primary} />
      </Pressable>
    </Panel>
  );
}

function ProductExtractionCard({
  suggestion,
  product,
  actionPending,
  selected,
  onToggleSelected,
  onCollapse,
  onCreateDraft,
  onSelectPriceOption,
  onDismiss,
  onProposeUpdate,
  onReprocess,
  onReview,
  onEditProduct,
}: {
  suggestion: ProductExtractionSuggestion;
  product: CatalogProduct | null;
  actionPending: boolean;
  selected: boolean;
  onToggleSelected?: () => void;
  onCollapse?: () => void;
  onCreateDraft: () => void;
  onSelectPriceOption?: (price: string) => void;
  onDismiss: () => void;
  onProposeUpdate: (productId?: string) => void;
  onReprocess: () => void;
  onReview: (field: ProductExtractionReviewInputField, correct: boolean) => void;
  onEditProduct: (product: CatalogProduct) => void;
}) {
  const colors = useColors();
  const [openEvidenceField, setOpenEvidenceField] = useState<ProductExtractionReviewInputField | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(
    suggestion.classification === "not_product",
  );
  const [factsExpanded, setFactsExpanded] = useState(false);
  const [expandedSourceIds, setExpandedSourceIds] = useState<Set<string>>(
    () => new Set(),
  );
  const extractedAvailabilityLabel =
    suggestion.extractedData.availability === "in_stock"
      ? "متوفر"
      : suggestion.extractedData.availability === "out_of_stock"
        ? "غير متوفر"
        : suggestion.extractedData.availability === "preorder"
          ? "طلب مسبق"
          : null;
  const formattedPrice = formatArabicCurrency(
    suggestion.extractedData.price,
    suggestion.extractedData.currency,
  );
  const fields: Array<
    [string, string, ProductExtractionReviewInputField | null]
  > = [
    ["الاسم", suggestion.extractedData.name ?? "غير مستخرج", "name"],
    [
      "الوصف",
      suggestion.extractedData.description ?? "غير مستخرج",
      "description",
    ],
    ["السعر", formattedPrice ?? "غير مستخرج", "price"],
    ["التوفر", extractedAvailabilityLabel ?? "غير مستخرج", "availability"],
    ["رقم المنتج", suggestion.extractedData.sku ?? "غير مستخرج", "sku"],
  ];
  const senderLabel =
    suggestion.senderRole === "merchant"
      ? "رسالة من التاجر"
      : suggestion.senderRole === "customer"
        ? "إشارة من عميل"
        : null;
  const reviewDecision = suggestion.classification === "product" &&
    (suggestion.status === "review" || suggestion.status === "possible_duplicate")
    ? extractionReviewDecision(suggestion)
    : null;
  const statusLabel = extractionStatusLabel(suggestion);
  const evidenceSpans = productExtractionEvidenceSpans(suggestion);
  const confidenceReasons = productExtractionConfidenceReasons(suggestion);
  const mediaNote = productExtractionMediaNote(suggestion);
  const factLines = productExtractionFactLines(suggestion.extractedData);
  const visibleFactLines = factsExpanded ? factLines : factLines.slice(0, 4);
  const priceOptions = (
    suggestion.extractedData as {
      priceOptions?: Array<{
        price: string;
        raw: string;
        currencyEvidence?: string | null;
        context: string;
      }>;
    }
  ).priceOptions;
  const seenMediaIds = new Set<string>();
  const combinedMedia = suggestion.sources
    .flatMap((source) => source.mediaPreviews)
    .filter((media) => {
      if (seenMediaIds.has(media.id)) return false;
      seenMediaIds.add(media.id);
      return true;
    });
  const textSources = suggestion.sources.filter(
    (source) => source.text.trim().length > 0,
  );
  const primaryGroupName = suggestion.sources.find((s) => s.groupName)?.groupName ?? null;
  const headerMeta = [
    senderLabel,
    primaryGroupName,
    combinedMedia.length > 0 ? `${formatArabicNumber(combinedMedia.length)} صور` : null,
    suggestion.version > 1 ? `النسخة ${formatArabicNumber(suggestion.version)}` : null,
  ].filter(Boolean).join(" · ");
  const conciseAlert =
    reviewDecision ??
    (suggestion.missingFieldMessages?.length
      ? `يحتاج استكمال: ${suggestion.missingFieldMessages.join(" · ")}`
      : null) ??
    mediaNote;

  return (
    <Panel style={styles.extractionCard}>
      {/* Zone 1: Clean Header & Media First */}
      <View style={styles.productHeading}>
        {onToggleSelected ? (
          <Pressable
            accessibilityRole="checkbox"
            accessibilityLabel={`تحديد اقتراح ${suggestion.extractedData.name ?? "بدون اسم"}`}
            accessibilityState={{ checked: selected }}
            hitSlop={8}
            onPress={onToggleSelected}
            style={styles.cardSelect}
          >
            <Icon
              name={selected ? "check-circle" : "plus"}
              size={20}
              color={selected ? colors.primary : colors.mutedForeground}
            />
          </Pressable>
        ) : null}
        <View style={styles.productHeadingCopy}>
          <Text style={[styles.productName, { color: colors.foreground }]}>
            {suggestion.classification === "not_product"
              ? "لم يُستخرج منتج من الرسالة"
              : (suggestion.extractedData.name ?? "اقتراح بدون اسم واضح")}
          </Text>
          {headerMeta ? (
            <Text style={[styles.helper, { color: colors.mutedForeground }]}>
              {headerMeta}
            </Text>
          ) : null}
        </View>
        <Text
          style={[
            styles.badge,
            {
              color:
                suggestion.status === "possible_duplicate"
                  ? colors.destructive
                  : colors.primary,
              backgroundColor: colors.secondary,
            },
          ]}
        >
          {statusLabel}
        </Text>
        {onCollapse ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="إخفاء تفاصيل الاقتراح"
            hitSlop={10}
            onPress={onCollapse}
            style={styles.reviewSummarySelect}
          >
            <Icon name="chevron-up" size={18} color={colors.mutedForeground} />
          </Pressable>
        ) : null}
      </View>

      {combinedMedia.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.galleryScrollContent}
          accessibilityLabel={`وسائط العرض، ${combinedMedia.length} عنصر`}
        >
          {combinedMedia.map((media) =>
            media.mediaType === "image" ? (
              <ProductMediaThumbnail
                key={media.id}
                uri={media.url}
                label="معاينة وسيط الرسالة"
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
                <Icon name="play" size={22} color={colors.primary} />
              </View>
            ),
          )}
        </ScrollView>
      ) : null}

      {conciseAlert ? (
        <View
          style={[
            styles.calloutBanner,
            { backgroundColor: colors.accent, borderColor: colors.border },
          ]}
        >
          <Icon name="info" size={15} color={colors.warning} />
          <Text style={[styles.compactBannerText, { color: colors.foreground }]}>
            {conciseAlert}
          </Text>
        </View>
      ) : null}

      {/* Zone 2: Clean Product Summary (No Debug/Rating Noise) */}
      {suggestion.classification === "product" ? (
        <View
          style={[
            styles.cardSummaryBox,
            { backgroundColor: colors.secondary, borderColor: colors.border },
          ]}
        >
          <View style={styles.cardSummaryRow}>
            <Text style={[styles.cardSummaryLabel, { color: colors.mutedForeground }]}>
              السعر
            </Text>
            <Text style={[styles.cardSummaryValue, { color: colors.foreground }]}>
              {formattedPrice
                ? `${formattedPrice}${suggestion.extractedData.currency?.trim() ? "" : " (العملة غير محددة)"}`
                : "غير مستخرج"}
            </Text>
          </View>
          {extractedAvailabilityLabel ? (
            <View style={styles.cardSummaryRow}>
              <Text style={[styles.cardSummaryLabel, { color: colors.mutedForeground }]}>
                التوفر
              </Text>
              <Text style={[styles.cardSummaryValue, { color: colors.foreground }]}>
                {extractedAvailabilityLabel}
              </Text>
            </View>
          ) : null}
          {suggestion.extractedData.sku ? (
            <View style={styles.cardSummaryRow}>
              <Text style={[styles.cardSummaryLabel, { color: colors.mutedForeground }]}>
                الرمز
              </Text>
              <Text style={[styles.cardSummaryValue, { color: colors.foreground }]}>
                {suggestion.extractedData.sku}
              </Text>
            </View>
          ) : null}
          {suggestion.extractedData.description ? (
            <View style={styles.cardDescriptionBlock}>
              <Text
                numberOfLines={4}
                style={[styles.description, { color: colors.foreground }]}
              >
                {suggestion.extractedData.description}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}

      {suggestion.classification === "product" &&
      priceOptions &&
      priceOptions.length > 1 &&
      onSelectPriceOption &&
      (suggestion.status === "review" ||
        suggestion.status === "possible_duplicate") ? (
        <View
          style={[
            styles.priceOptionsBox,
            { backgroundColor: colors.accent, borderColor: colors.border },
          ]}
          accessibilityLabel="الأسعار المذكورة في الرسالة"
        >
          <Text style={[styles.helper, { color: colors.warning, fontWeight: "700" }]}>
            ذُكر أكثر من سعر — اختر السعر المعتمد:
          </Text>
          {priceOptions.map((option) => {
            const formattedOptionPrice = Number.isFinite(Number(option.price))
              ? formatArabicNumber(Number(option.price))
              : option.price;
            return (
              <Pressable
                key={`${option.price}-${option.raw}`}
                accessibilityRole="button"
                accessibilityLabel={`اختيار السعر ${formattedOptionPrice}`}
                disabled={actionPending}
                onPress={() => onSelectPriceOption(option.price)}
                style={[
                  styles.priceOptionRow,
                  { backgroundColor: colors.card, borderColor: colors.border },
                  actionPending ? { opacity: 0.5 } : null,
                ]}
              >
                <View style={styles.priceOptionCopy}>
                  <Text style={[styles.priceOptionAmount, { color: colors.foreground }]}>
                    {formattedOptionPrice}
                    {suggestion.extractedData.currency ? ` ${suggestion.extractedData.currency}` : ""}
                  </Text>
                  {option.context ? (
                    <Text
                      numberOfLines={2}
                      style={[styles.evidence, { color: colors.mutedForeground }]}
                    >
                      {option.context}
                    </Text>
                  ) : null}
                </View>
                <View style={[styles.priceOptionBadge, { backgroundColor: colors.primary }]}>
                  <Text style={[styles.priceOptionBadgeText, { color: colors.primaryForeground }]}>
                    اختيار
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {factLines.length ? (
        <View
          style={styles.confidenceReasons}
          accessibilityLabel="حقائق مذكورة في الرسالة"
        >
          {visibleFactLines.map((line) => (
            <Text
              key={line.key}
              style={[
                styles.evidence,
                {
                  color: line.verified
                    ? colors.mutedForeground
                    : colors.warning,
                },
              ]}
            >
              • {line.text}
            </Text>
          ))}
          {factLines.length > 4 ? (
            <Pressable
              accessibilityRole="button"
              hitSlop={8}
              onPress={() => setFactsExpanded((open) => !open)}
            >
              <Text style={[styles.sourceMessageToggle, { color: colors.primary }]}>
                {factsExpanded
                  ? "عرض أقل"
                  : `عرض جميع التفاصيل (${formatArabicNumber(factLines.length)})`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {suggestion.status === "possible_duplicate" ? (
        <View style={[styles.sourceMessage, { borderTopColor: colors.border }]}>
          <Text style={[styles.description, { color: colors.warning }]}>
            منتج مشابه موجود في الكتالوج:
          </Text>
          {suggestion.possibleDuplicateProducts?.length ? (
            suggestion.possibleDuplicateProducts.map((duplicate) => {
              const differences = extractedProductDifferences(duplicate, suggestion.extractedData);
              return (
                <View key={duplicate.id} style={[styles.matchComparison, { borderColor: colors.border }]}>
                  <Text style={[styles.productName, { color: colors.foreground }]}>{duplicate.name}</Text>
                  {differences.length ? differences.map(({ field, before, after }) => (
                    <ProductComparisonRow key={field} field={field} before={before} after={after} />
                  )) : (
                    <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                      لا توجد فروق في الحقول المتاحة للمقارنة.
                    </Text>
                  )}
                  <ActionButton label="تحديث هذا المنتج" icon="refresh-cw" secondary compact
                    disabled={actionPending} onPress={() => onProposeUpdate(duplicate.id)} />
                </View>
              );
            })
          ) : (
            <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
              راجع قائمة المنتجات قبل إنشاء منتج جديد.
            </Text>
          )}
        </View>
      ) : null}

      {/* Zone 3: Clear Primary CTA + Compact Secondary Row */}
      {product ? (
        <ActionButton
          label="مراجعة مسودة المنتج"
          icon="edit-3"
          onPress={() => onEditProduct(product)}
        />
      ) : suggestion.status === "draft_created" ? (
        <Text style={[styles.helper, { color: colors.primary }]}>
          أُنشئت مسودة المنتج وستظهر في قائمة المنتجات.
        </Text>
      ) : null}

      {suggestion.classification === "product" &&
      (suggestion.status === "review" ||
        suggestion.status === "possible_duplicate") ? (
        <ActionButton
          label={
            suggestion.status === "possible_duplicate"
              ? "إنشاء مسودة لمنتج مختلف"
              : suggestion.extractedData.name?.trim()
                ? suggestion.extractedData.price && !suggestion.extractedData.currency?.trim()
                  ? "مراجعة العملة وحفظ المسودة"
                  : "حفظ كمسودة"
                : "إكمال بيانات المنتج"
          }
          icon="file-plus"
          secondary={suggestion.status === "possible_duplicate"}
          disabled={actionPending}
          onPress={onCreateDraft}
        />
      ) : null}

      {suggestion.matchedProductId &&
      !suggestion.possibleDuplicateProducts?.some((item) => item.id === suggestion.matchedProductId) &&
      suggestion.classification === "product" &&
      suggestion.status !== "accepted_update" ? (
        <ActionButton
          label="اقتراح تحديث المنتج المطابق"
          icon="refresh-cw"
          secondary
          compact
          disabled={actionPending}
          onPress={() => onProposeUpdate(suggestion.matchedProductId ?? undefined)}
        />
      ) : null}

      {suggestion.status !== "draft_created" ? (
        <View style={styles.secondaryActionsRow}>
          {suggestion.classification === "product" ? (
            <View style={styles.secondaryActionSlot}>
              <ActionButton
                label="إعادة تحليل"
                icon="refresh-cw"
                secondary
                compact
                disabled={actionPending}
                onPress={onReprocess}
              />
            </View>
          ) : null}
          <View style={styles.secondaryActionSlot}>
            <ActionButton
              label="استبعاد"
              icon="x"
              secondary
              compact
              disabled={actionPending}
              onPress={onDismiss}
            />
          </View>
        </View>
      ) : null}

      {/* Zone 4: Progressive Disclosure — Original Message & Accuracy Feedback */}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: detailsOpen }}
        onPress={() => setDetailsOpen((open) => !open)}
        style={[styles.detailsDrawerToggle, { borderTopColor: colors.border }]}
      >
        <Text style={[styles.link, { color: colors.mutedForeground }]}>
          {detailsOpen ? "إخفاء الرسالة الأصلية وتقييم الدقة" : "عرض الرسالة الأصلية وتقييم الدقة"}
        </Text>
        <Icon
          name={detailsOpen ? "chevron-up" : "chevron-down"}
          size={16}
          color={colors.mutedForeground}
        />
      </Pressable>

      {detailsOpen ? (
        <View style={styles.detailsDrawerBody}>
          {textSources.map((source) => {
            const expanded = expandedSourceIds.has(source.id);
            const canExpand = source.text.length > 240;
            return (
              <View
                key={source.id}
                style={[styles.sourceMessage, { borderTopColor: colors.border }]}
              >
                <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
                  {source.groupName ?? "مجموعة"}
                  {source.senderName ? ` · ${source.senderName}` : ""}
                </Text>
                <EvidenceHighlightedText
                  text={source.text}
                  sourceId={source.id}
                  spans={evidenceSpans}
                  numberOfLines={expanded ? undefined : 5}
                  style={[styles.description, { color: colors.foreground }]}
                />
                {canExpand ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded }}
                    hitSlop={10}
                    onPress={() =>
                      setExpandedSourceIds((current) => {
                        const next = new Set(current);
                        if (next.has(source.id)) next.delete(source.id);
                        else next.add(source.id);
                        return next;
                      })
                    }
                  >
                    <Text
                      style={[
                        styles.sourceMessageToggle,
                        { color: colors.primary },
                      ]}
                    >
                      {expanded ? "عرض أقل" : "عرض النص الكامل"}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            );
          })}

          {suggestion.classification === "product" &&
          suggestion.extractedData.aliases.length ? (
            <Text style={[styles.evidence, { color: colors.mutedForeground }]}>
              أسماء بديلة: {suggestion.extractedData.aliases.join("، ")}
            </Text>
          ) : null}

          {confidenceReasons.length ? (
            <View style={styles.confidenceReasons}>
              {confidenceReasons.map((reason) => (
                <Text
                  key={reason}
                  style={[styles.evidence, { color: colors.mutedForeground }]}
                >
                  • {reason}
                </Text>
              ))}
            </View>
          ) : null}

          {suggestion.classification === "product"
            ? fields.map(([label, value, key]) => {
                const source = key ? productReviewFieldSource(
                  suggestion.sources,
                  suggestion.evidence[key],
                  suggestion.extractedData.evidence_spans?.[key],
                ) : null;
                return (
                  <View key={label} style={styles.extractionField}>
                    <Text style={[styles.evidence, { color: colors.foreground }]}>
                      {label}: {value}
                    </Text>
                    {key && suggestion.evidence[key] ? (
                      <Text
                        style={[styles.evidence, { color: colors.mutedForeground }]}
                      >
                        الدليل: «{suggestion.evidence[key]}»
                      </Text>
                    ) : null}
                    {key && source ? (
                      <>
                        <Pressable accessibilityRole="button" accessibilityState={{ expanded: openEvidenceField === key }}
                          onPress={() => setOpenEvidenceField(openEvidenceField === key ? null : key)} style={styles.evidenceSourceAction}>
                          <Text style={[styles.sourceMessageToggle, { color: colors.primary }]}>
                            {openEvidenceField === key ? "إخفاء الموضع" : `موضع ${label} في الرسالة`}
                          </Text>
                        </Pressable>
                        {openEvidenceField === key ? (
                          <View style={[styles.sourceMessage, { borderTopColor: colors.border }]}>
                            <EvidenceHighlightedText text={source.text} sourceId={source.id} spans={evidenceSpans}
                              style={[styles.description, { color: colors.foreground }]} />
                          </View>
                        ) : null}
                      </>
                    ) : null}
                    {key ? (
                      <ExtractionFieldReview
                        correct={suggestion.fieldReview[key]}
                        disabled={actionPending}
                        onSelect={(correct) => onReview(key, correct)}
                      />
                    ) : null}
                  </View>
                );
              })
            : null}

          <View style={styles.extractionField}>
            <Text style={[styles.evidence, { color: colors.foreground }]}>
              التصنيف: {suggestion.classification === "product" ? "منتج" : "ليس منتجًا"}
            </Text>
            <ExtractionFieldReview
              correct={suggestion.fieldReview.classification}
              disabled={actionPending}
              correctLabel={
                suggestion.classification === "product"
                  ? "صحيح: منتج"
                  : "صحيح: ليس منتجًا"
              }
              incorrectLabel={
                suggestion.classification === "product"
                  ? "ليس منتجًا"
                  : "فاتنا منتج"
              }
              onSelect={(correct) => onReview("classification", correct)}
            />
          </View>

          {suggestion.classification === "product" &&
          suggestion.sources.length > 1 ? (
            <View style={styles.extractionField}>
              <Text style={[styles.evidence, { color: colors.foreground }]}>
                هل جُمعت الرسائل للمنتج نفسه؟
              </Text>
              <ExtractionFieldReview
                correct={suggestion.fieldReview.grouping}
                disabled={actionPending}
                correctLabel="نعم"
                incorrectLabel="لا"
                onSelect={(correct) => onReview("grouping", correct)}
              />
            </View>
          ) : null}

          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            نموذج التحليل: {suggestion.aiModel}
          </Text>
        </View>
      ) : null}
    </Panel>
  );
}

/**
 * Shows the extraction jobs that are stuck on something other than the AI:
 * a download, an association decision the merchant owes, or a failure. Without
 * it an empty suggestion list looks like the feature is idle.
 */
function ProductExtractionQueueStrip({
  counts,
  onOpenSources,
}: {
  counts?: ProductExtractionQueueCounts;
  onOpenSources: () => void;
}) {
  const colors = useColors();
  const [expanded, setExpanded] = useState(false);
  if (!counts) return null;
  const { queued, processing, needsSourceAction } = productExtractionQueueSummary(counts);
  const lines: Array<{ text: string; tone: "warning" | "muted" }> = [];
  if (counts.waitingAssociation > 0) {
    lines.push({
      text: `${formatArabicNumber(counts.waitingAssociation)} رسالة تنتظر قرار ربط الصور بالنص — احسم الربط من شاشة الرسائل.`,
      tone: "warning",
    });
  }
  if (counts.waitingMedia > 0) {
    lines.push({
      text: `${formatArabicNumber(counts.waitingMedia)} رسالة تنتظر اكتمال تنزيل الوسائط.`,
      tone: "muted",
    });
  }
  if (counts.failed > 0) {
    lines.push({
      text: `${formatArabicNumber(counts.failed)} رسالة تعذر استخراج بياناتها — أعد المحاولة من زر «إضافة إلى مراجعة المنتجات» في نافذة رسائل المجموعة.`,
      tone: "warning",
    });
  }
  if (counts.quotaPaused > 0) {
    lines.push({
      text: `${formatArabicNumber(counts.quotaPaused)} رسالة توقّف تحليلها مؤقتًا لانتهاء حصة الذكاء الاصطناعي لهذا الشهر. تُستأنف تلقائيًا، أو رقِّ خطتك لمتابعتها الآن.`,
      tone: "warning",
    });
  }
  if (counts.noText > 0) {
    // These jobs completed, so nothing else on screen mentions them. Saying it
    // plainly — and saying what the merchant can do — is the difference between
    // "the feature ignored six messages" and "six messages had no text in them".
    lines.push({
      text: `${formatArabicNumber(counts.noText)} رسالة بلا نص مقروء (صورة أو ملصق أو تسجيل صوتي) فلم يُستخرج منها منتج. اكتب وصف المنتج مع الصورة ليُستخرج تلقائيًا.`,
      tone: "muted",
    });
  }
  if (counts.alreadyCovered > 0) {
    // The answer to «I asked to re-analyze and nothing appeared». Those jobs ran
    // and refused themselves, so without this line the queue looks idle while it
    // is actually reporting that a second identical reading was not worth paying
    // for.
    lines.push({
      text: `${formatArabicNumber(counts.alreadyCovered)} رسالة كانت مُحلَّلة سابقًا بنفس القواعد، فلم تُضف منها نسخة جديدة. وسِّع المجموعة (اربط الصورة بوصفها) ثم أعد التحليل.`,
      tone: "muted",
    });
  }
  if (!lines.length && queued === 0 && processing === 0) return null;
  const summary = [
    queued > 0 ? `في الطابور: ${formatArabicNumber(queued)}` : null,
    processing > 0 ? `قيد التحليل: ${formatArabicNumber(processing)}` : null,
    counts.waitingAssociation > 0 ? `يحتاج تأكيد الربط: ${formatArabicNumber(counts.waitingAssociation)}` : null,
    counts.waitingMedia > 0 ? `بانتظار الوسائط: ${formatArabicNumber(counts.waitingMedia)}` : null,
    counts.quotaPaused > 0 ? `متوقّف بسبب الحصة: ${formatArabicNumber(counts.quotaPaused)}` : null,
    counts.failed > 0 ? `تعذّر تحليل: ${formatArabicNumber(counts.failed)}` : null,
  ].filter(Boolean).join(" · ");
  return (
    <Panel style={styles.scannedPost}>
      <Text accessibilityRole="status" style={[styles.accountName, { color: colors.foreground }]}>
        حالة تحليل الرسائل
      </Text>
      <Text style={[styles.helper, { color: colors.mutedForeground }]}>
        {summary || "لا توجد رسائل قيد التحليل حالياً."}
      </Text>
      {lines.length > 0 ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
          style={styles.disclosureAction} onPress={() => setExpanded((open) => !open)}>
          <Text style={[styles.link, { color: colors.primary }]}>{expanded ? "إخفاء التفاصيل" : "عرض تفاصيل التحليل"}</Text>
          <Icon name={expanded ? "minus" : "plus"} size={16} color={colors.primary} />
        </Pressable>
      ) : null}
      {expanded ? lines.map((line) => (
        <Text key={line.text} style={[styles.helper, {
          color: line.tone === "warning" ? colors.warning : colors.mutedForeground,
        }]}>
          {line.text}
        </Text>
      )) : null}
      {expanded && needsSourceAction ? (
        <ActionButton label="متابعة الرسائل في مصادر البيانات" icon="arrow-right" secondary compact onPress={onOpenSources} />
      ) : null}
    </Panel>
  );
}

const ProductCard = React.memo(function ProductCard({
  product,
  selected,
  selectionDisabledReason,
  onToggleSelection,
  onShare,
  onEdit,
}: {
  product: CatalogProduct;
  selected: boolean;
  selectionDisabledReason: string | null;
  onToggleSelection: () => void;
  onShare: () => void;
  onEdit: (field: CatalogCompletionField | null) => void;
}) {
  const colors = useColors();
  const completion = catalogCardCompletion(product.missingFields);
  const actionLabel = completion.firstField ? "إكمال البيانات" : "تعديل المنتج";
  const formattedPrice = formatArabicCurrency(product.price, product.currency);

  const statusLabel =
    product.status === "active"
      ? "مفعّل في الكتالوج"
      : product.status === "archived"
        ? "مؤرشف"
        : "مسودة";
  const availabilityLabel = {
    unknown: "التوفر غير محدد",
    in_stock: "متوفر",
    out_of_stock: "غير متوفر",
    preorder: "طلب مسبق",
  }[product.availability];
  return (
    <Panel style={[styles.productCard, selected && { borderColor: colors.primary }]}>
      <View style={styles.productHeading}>
        {!selectionDisabledReason ? (
          <Pressable
            accessibilityRole="checkbox"
            accessibilityLabel={`تحديد المنتج ${product.name.trim() || "بدون اسم"}`}
            accessibilityState={{ checked: selected }}
            style={styles.reviewSummarySelect}
            onPress={onToggleSelection}
          >
            <View style={[styles.checkbox, {
              borderColor: selected ? colors.primary : colors.border,
              backgroundColor: selected ? colors.primary : "transparent",
            }]}>
              {selected ? <Icon name="check" size={13} color={colors.primaryForeground} /> : null}
            </View>
          </Pressable>
        ) : null}
        {product.mediaPreviews.length ? (
          product.mediaPreviews[0].mediaType === "image" ? (
            <ProductMediaThumbnail
              uri={product.mediaPreviews[0].url}
              label="معاينة وسيط المنتج"
              compact
            />
          ) : (
            <View
              style={[
                styles.productHeadingThumb,
                { backgroundColor: colors.accent },
              ]}
            >
              <Icon name="play" size={18} color={colors.primary} />
            </View>
          )
        ) : (
          <View style={[styles.productHeadingThumb, { backgroundColor: colors.secondary }]}>
            <Icon name="image" size={18} color={colors.mutedForeground} />
          </View>
        )}
        <View style={styles.productHeadingCopy}>
          <Text numberOfLines={2} style={[styles.productName, { color: colors.foreground }]}>
            {product.name.trim() || "اسم المنتج يحتاج إلى مراجعة"}
          </Text>
          <View style={styles.productMetaRow}>
            <Text
              style={[
                styles.badge,
                {
                  color:
                    product.status === "active"
                      ? colors.primary
                      : colors.warning,
                  backgroundColor: colors.accent,
                },
              ]}
            >
              {statusLabel}
            </Text>
          </View>
        </View>
      </View>
      <View style={styles.productMetaRow}>
        <Text style={[styles.productName, { color: colors.foreground }]}>
          {formattedPrice ?? "السعر غير محدد"}
        </Text>
        <Text style={[styles.helper, { color: colors.mutedForeground }]}>
          {formattedPrice && !product.currency ? "العملة غير محددة · " : ""}
          {availabilityLabel}
          {product.mediaPreviews.length > 1
            ? ` · ${formatArabicNumber(product.mediaPreviews.length)} وسائط`
            : ""}
        </Text>
      </View>
      {completion.labels.length ? (
        <Text style={[styles.helper, { color: colors.warning }]}>
          يحتاج إكمال: {completion.labels.join(" · ")}
          {completion.remaining > 0 ? ` · +${formatArabicNumber(completion.remaining)}` : ""}
        </Text>
      ) : null}
      {product.inventoryTracked ? (
        <View style={styles.inventoryHistory}>
          <Text
            style={[styles.description, { color: colors.mutedForeground }]}
          >
            المخزون المتاح:{" "}
            {formatArabicNumber(
              Math.max(0, product.stockOnHand - product.stockReserved),
            )}{" "}
            · محجوز: {formatArabicNumber(product.stockReserved)}
          </Text>
          {product.lowStockThreshold > 0 &&
          product.stockOnHand - product.stockReserved <=
            product.lowStockThreshold ? (
            <Text
              style={[
                styles.description,
                { color: colors.warning, fontWeight: "700" },
              ]}
            >
              مخزون منخفض · حد التنبيه{" "}
              {formatArabicNumber(product.lowStockThreshold)}
            </Text>
          ) : null}
        </View>
      ) : null}
      {product.publicationHistory?.length ? (
        <Text style={[styles.helper, { color: colors.mutedForeground }]}>نُشر سابقًا على قناة</Text>
      ) : null}
      {product.status === "active" && !completion.firstField && selectionDisabledReason ? (
        <Text style={[styles.helper, { color: colors.warning }]}>{selectionDisabledReason}</Text>
      ) : null}
      <View style={[styles.productCardActionRow, { borderTopColor: colors.border }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${actionLabel}: ${product.name.trim() || "بدون اسم"}`}
          onPress={() => onEdit(completion.firstField)}
          style={({ pressed }) => [
            styles.productCardPrimaryAction,
            { opacity: pressed ? 0.7 : 1 },
          ]}
        >
          <Text
            style={[styles.productCardActionText, { color: colors.primary }]}
          >
            {actionLabel}
          </Text>
          <Icon name="chevron-left" size={15} color={colors.primary} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`مشاركة المنتج: ${product.name.trim() || "بدون اسم"}`}
          onPress={onShare}
          style={({ pressed }) => [
            styles.productCardShareButton,
            {
              backgroundColor: colors.secondary,
              opacity: pressed ? 0.7 : 1,
            },
          ]}
        >
          <Icon name="share-2" size={14} color={colors.primary} />
          <Text style={[styles.productCardShareText, { color: colors.primary }]}>
            مشاركة
          </Text>
        </Pressable>
      </View>
    </Panel>
  );
});

function ProductPublicationStatus({
  snapshot,
  loading,
  error,
  pending,
  onRetry,
  productNames,
}: {
  snapshot: ProductPublicationSnapshot | null;
  loading: boolean;
  error: string | null;
  pending: boolean;
  onRetry: (jobIds: string[]) => void;
  productNames: Map<string, string>;
}) {
  const colors = useColors();
  if (!snapshot && !loading && !error) return null;
  const statusLabels: Record<
    ProductPublicationSnapshot["jobs"][number]["status"],
    string
  > = {
    queued: "في انتظار النشر",
    processing: "جارٍ تجهيز المحتوى أو النشر",
    published: "تم النشر بنجاح",
    failed: "فشل النشر",
    action_required: "يحتاج إلى إجراء",
  };
  const failedJobs =
    snapshot?.jobs.filter((job) => job.status === "failed") ?? [];
  return (
    <View style={styles.section}>
      <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
        حالة عمليات النشر
      </Text>
      {error ? (
        <Text accessibilityRole="alert" style={{ color: colors.destructive }}>
          {error}
        </Text>
      ) : loading && !snapshot ? (
        <Text style={[styles.helper, { color: colors.mutedForeground }]}>
          جارٍ تحميل حالة النشر...
        </Text>
      ) : null}
      {snapshot ? (
        <Panel style={styles.publicationPanel}>
          <Text style={[styles.helper, { color: colors.foreground }]}>
            الإجمالي {formatArabicNumber(snapshot.summary.total)} · نجح{" "}
            {formatArabicNumber(snapshot.summary.successful)} · فشل{" "}
            {formatArabicNumber(snapshot.summary.failed)} · قيد التنفيذ{" "}
            {formatArabicNumber(snapshot.summary.inProgress)} · يحتاج إجراء{" "}
            {formatArabicNumber(snapshot.summary.needsAction)}
          </Text>
          {snapshot.jobs.map((job) => (
            <View
              key={job.id}
              style={[styles.publicationJob, { borderTopColor: colors.border }]}
            >
              <View style={styles.jobHeading}>
                <Text
                  style={[styles.accountName, { color: colors.foreground }]}
                >
                  {productNames.get(job.productId) ?? "منتج"} ·{" "}
                  {job.channel === "facebook" ? "فيسبوك" : "إنستغرام"}
                </Text>
                <Text
                  style={[
                    styles.helper,
                    {
                      color:
                        job.status === "published"
                          ? colors.primary
                          : job.status === "failed" ||
                              job.status === "action_required"
                            ? colors.destructive
                            : colors.warning,
                    },
                  ]}
                >
                  {statusLabels[job.status]}
                </Text>
              </View>
              {job.permalink ? (
                <Text
                  selectable
                  style={[styles.helper, { color: colors.primary }]}
                >
                  {job.permalink}
                </Text>
              ) : null}
              {job.error ? (
                <Text
                  selectable
                  style={[styles.helper, { color: colors.destructive }]}
                >
                  {job.error}
                </Text>
              ) : null}
            </View>
          ))}
          {failedJobs.length ? (
            <ActionButton
              label={
                pending
                  ? "جارٍ إعادة المحاولة..."
                  : `إعادة محاولة ${failedJobs.length} عملية فاشلة`
              }
              icon="refresh-cw"
              disabled={pending}
              onPress={() => onRetry(failedJobs.map((job) => job.id))}
            />
          ) : null}
        </Panel>
      ) : null}
    </View>
  );
}

function Field({
  label,
  value,
  onChangeText,
  multiline = false,
  required = false,
  keyboardType = "default",
  autoCapitalize = "sentences",
  writingDirection = "rtl",
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  multiline?: boolean;
  required?: boolean;
  keyboardType?: "default" | "decimal-pad" | "number-pad";
  autoCapitalize?: "none" | "sentences" | "words" | "characters";
  writingDirection?: "ltr" | "rtl";
}) {
  const colors = useColors();
  return (
    <View style={styles.field}>
      <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
        {label}
        {required ? " *" : ""}
      </Text>
      <CairoTextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        multiline={multiline}
        keyboardType={keyboardType}
        autoCapitalize={autoCapitalize}
        maxLength={multiline ? 3000 : 200}
        textAlign={writingDirection === "rtl" ? "right" : "left"}
        textAlignVertical={multiline ? "top" : "center"}
        style={[
          styles.input,
          multiline && styles.multiline,
          {
            color: colors.foreground,
            backgroundColor: colors.background,
            borderColor: colors.border,
            writingDirection,
          },
        ]}
      />
    </View>
  );
}

function ChoiceField({
  label,
  options,
  value,
  onSelect,
}: {
  label: string;
  options: Array<{ value: string; label: string }>;
  value: string;
  onSelect: (value: string) => void;
}) {
  const colors = useColors();
  return (
    <View style={styles.field}>
      <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
        {label}
      </Text>
      <View style={styles.choices}>
        {options.map((option) => (
          <Pressable
            key={option.value}
            accessibilityRole="button"
            accessibilityState={{ selected: option.value === value }}
            onPress={() => onSelect(option.value)}
            style={[
              styles.choice,
              {
                backgroundColor:
                  option.value === value ? colors.primary : colors.background,
                borderColor: colors.border,
              },
            ]}
          >
            <Text
              style={{
                color:
                  option.value === value
                    ? colors.primaryForeground
                    : colors.foreground,
              }}
            >
              {option.label}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function DropdownField({
  label,
  options,
  value,
  onSelect,
}: {
  label: string;
  options: Array<{ value: string; label: string }>;
  value: string;
  onSelect: (value: string) => void;
}) {
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const selectedLabel =
    options.find((option) => option.value === value)?.label ?? "اختر العملة";

  return (
    <View style={[styles.field, open && styles.dropdownFieldOpen]}>
      <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
        {label}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((current) => !current)}
        style={[
          styles.dropdownButton,
          {
            backgroundColor: colors.background,
            borderColor: colors.border,
          },
        ]}
      >
        <Icon
          name="chevron-left"
          size={17}
          color={colors.mutedForeground}
          style={{ transform: [{ rotate: open ? "90deg" : "-90deg" }] }}
        />
        <Text style={{ color: colors.foreground }}>{selectedLabel}</Text>
      </Pressable>
      {open ? (
        <View
          accessibilityRole="radiogroup"
          style={[
            styles.dropdownOptions,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
            },
          ]}
        >
          {options.map((option) => (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityState={{ checked: option.value === value }}
              onPress={() => {
                onSelect(option.value);
                setOpen(false);
              }}
              style={[
                styles.dropdownOption,
                option.value === value && {
                  backgroundColor: colors.accent,
                },
              ]}
            >
              <Text style={{ color: colors.foreground }}>{option.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  senderFilterRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 7,
  },
  senderFilterChip: {
    minHeight: 40,
    paddingHorizontal: 12,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  senderFilterLabel: { fontSize: 12.5, fontWeight: "700" },
  bulkBar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    padding: 11,
  },
  reviewSkeleton: { gap: 9, padding: 14 },
  cardSelect: { position: "absolute", left: 10, top: 10, zIndex: 2, padding: 4 },
  confidenceReasons: { gap: 2, marginTop: 2 },
  proposalDiffRow: { gap: 2, paddingVertical: 5 },
  proposalActions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  matchComparison: { gap: 8, padding: 10, borderRadius: 12, borderWidth: 1 },
  editorSteps: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  editorStep: {
    minHeight: 40,
    paddingHorizontal: 10,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  editorStepLabel: { fontSize: 12.5, fontWeight: "700" },
  screen: { flex: 1 },
  reviewGuidance: {
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 8,
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  reviewGuidanceBody: {
    flex: 1,
    fontSize: 13.5,
    lineHeight: 20,
    textAlign: "right",
  },
  catalogEmptyPanel: { gap: 12, padding: 14 },
  catalogEmptyActions: {
    flexDirection: "row",
    justifyContent: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
    flexWrap: "wrap",
  },
  headerIconAction: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderRadius: 12,
  },
  addButton: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    borderRadius: 14,
    paddingHorizontal: 14,
  },
  section: { gap: 10 },
  reviewToolsRow: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 8 },
  scanPanel: { gap: 10 },
  disclosureAction: { minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  scanOptions: { gap: 8 },
  scanAccountOption: {
    minHeight: 58,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
  },
  scanAccountCopy: { flex: 1, gap: 3 },
  scanRadio: {
    width: 20,
    height: 20,
    borderWidth: 1.5,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  scanEmpty: { gap: 10 },
  scanLabel: { fontSize: 14, fontWeight: "800", textAlign: "right" },
  scanOperations: { gap: 8 },
  scanOperation: {
    minHeight: 62,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
  },
  scannedPost: { gap: 9 },
  scannedPostHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  scanPostLink: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
  },
  catalogTabsFrame: { borderRadius: 16, padding: 4 },
  catalogTabsScroll: { flexGrow: 0 },
  catalogTabsContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 44,
  },
  catalogTab: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    flexShrink: 0,
  },
  primaryCatalogTab: { flex: 1, justifyContent: "center" },
  catalogTabCount: {
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 5,
  },
  productSearchRow: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
  },
  productSearchInput: {
    flex: 1,
    minHeight: 46,
    fontSize: 14,
    textAlign: "right",
    writingDirection: "rtl",
  },
  catalogToolbar: { gap: 8, padding: 10 },
  catalogActions: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
  catalogError: {
    alignItems: "center",
    gap: 10,
    paddingVertical: 22,
  },
  catalogErrorIcon: {
    width: 52,
    height: 52,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 17,
  },
  catalogErrorTitle: { fontSize: 16, fontWeight: "800", textAlign: "center" },
  catalogErrorBody: {
    maxWidth: 420,
    fontSize: 14,
    lineHeight: 21,
    textAlign: "center",
  },
  link: { fontSize: 13.5, fontWeight: "600" },
  sectionTitle: { fontSize: 16, fontWeight: "700", textAlign: "right" },
  selectionActions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-start",
    flexWrap: "wrap",
    gap: 10,
  },
  selectAll: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  loadMore: {
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 14,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderWidth: 1.5,
    borderRadius: 5,
    alignItems: "center",
    justifyContent: "center",
  },
  publishBar: {
    position: "absolute",
    minHeight: 76,
    flexDirection: "row-reverse",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    padding: 12,
    elevation: 8,
    zIndex: 50,
  },
  publishBarCopy: { flex: 1, gap: 4, alignItems: "flex-start" },
  publishBarCount: { fontSize: 14, fontWeight: "800", textAlign: "right" },
  publishBarHint: { fontSize: 13, lineHeight: 18, textAlign: "right" },
  productCard: { gap: 7 },
  productSkeletonList: { gap: 10 },
  catalogToolsMenu: {
    gap: 8,
  },
  productCardActionRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: 4,
    paddingTop: 9,
  },
  productCardPrimaryAction: {
    flex: 1,
    minHeight: 36,
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 6,
  },
  productCardShareButton: {
    minHeight: 34,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  productCardShareText: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  productCardAction: {
    minHeight: 44,
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: 4,
    paddingTop: 9,
  },
  productCardActionText: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: "700",
    textAlign: "right",
  },
  publicationPanel: { gap: 10 },
  publicationJob: {
    gap: 5,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 8,
  },
  jobHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  accountOption: {
    minHeight: 60,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
  },
  publicationReview: {
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
  },
  reviewProduct: {
    gap: 7,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
  },
  accountDetails: { flex: 1, gap: 3 },
  accountName: { fontSize: 14, fontWeight: "700", textAlign: "right" },
  productMediaSection: { gap: 8 },
  addMediaButton: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
  },
  productMediaList: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  productMediaItem: { position: "relative" },
  productMediaThumbnail: {
    width: 76,
    height: 76,
    borderRadius: 10,
  },
  productVideoPlaceholder: {
    alignItems: "center",
    justifyContent: "center",
  },
  removeProductMedia: {
    position: "absolute",
    top: 4,
    start: 4,
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  productHeading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  productHeadingCopy: { flex: 1, minWidth: 0, gap: 6, alignItems: "flex-start" },
  productMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  productHeadingThumb: {
    width: 48,
    height: 48,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  productSku: { flexShrink: 1, fontSize: 12.5 },
  productName: { fontSize: 15, fontWeight: "700", textAlign: "right" },
  badge: {
    overflow: "hidden",
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 4,
    fontSize: 12,
  },
  description: { fontSize: 14, lineHeight: 21, textAlign: "right" },
  candidate: { gap: 9 },
  extractionCard: { gap: 9 },
  reviewSummarySelect: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  sourceMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    flexWrap: "wrap",
  },
  fieldReview: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  reviewChoice: {
    minHeight: 44,
    justifyContent: "center",
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  extractionField: { gap: 2 },
  evidenceSourceAction: { minHeight: 44, justifyContent: "center" },
  evidence: { fontSize: 13.5, lineHeight: 20, textAlign: "right" },
  sourceMessage: {
    gap: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 8,
  },
  galleryScrollContent: {
    flexDirection: "row",
    gap: 8,
    paddingVertical: 2,
  },
  compactBannerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  compactBannerText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 19,
    textAlign: "right",
  },
  calloutBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  cardSummaryBox: {
    gap: 6,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    padding: 10,
  },
  cardSummaryRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  cardSummaryLabel: {
    fontSize: 13,
    fontWeight: "600",
  },
  cardSummaryValue: {
    flex: 1,
    fontSize: 14,
    fontWeight: "700",
    textAlign: "left",
  },
  cardDescriptionBlock: {
    paddingTop: 4,
  },
  secondaryActionsRow: {
    flexDirection: "row",
    gap: 8,
  },
  secondaryActionSlot: {
    flex: 1,
  },
  detailsDrawerToggle: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 40,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 8,
  },
  detailsDrawerBody: {
    gap: 10,
  },
  priceOptionsBox: {
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
  },
  priceOptionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    minHeight: 48,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  priceOptionCopy: {
    flex: 1,
    gap: 2,
  },
  priceOptionAmount: {
    fontSize: 15,
    fontWeight: "700",
    textAlign: "right",
  },
  priceOptionBadge: {
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  priceOptionBadgeText: {
    fontSize: 12,
    fontWeight: "700",
  },
  sourceMessageToggle: {
    alignSelf: "flex-start",
    fontSize: 13,
    fontWeight: "700",
    textAlign: "right",
  },
  errorPanel: { borderWidth: 1 },
  modalOverlay: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 14,
  },
  dialog: {
    width: "100%",
    maxWidth: 620,
    maxHeight: "94%",
    borderWidth: 1,
    borderRadius: 18,
    overflow: "hidden",
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 16,
  },
  modalCloseButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  modalTitle: { fontSize: 17, fontWeight: "700" },
  form: { gap: 14, paddingHorizontal: 16, paddingBottom: 16 },
  field: { gap: 6 },
  inventoryHistory: { gap: 4, paddingTop: 6 },
  productPublicationHistoryRow: { gap: 2 },
  fieldLabel: { fontSize: 14, fontWeight: "600", textAlign: "right" },
  input: {
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 14,
  },
  dropdownButton: {
    cursor: "pointer",
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
  },
  dropdownOptions: {
    position: "absolute",
    top: 70,
    left: 0,
    right: 0,
    borderWidth: 1,
    borderRadius: 10,
    overflow: "hidden",
    zIndex: 20,
    elevation: 8,
  },
  dropdownFieldOpen: {
    zIndex: 20,
    elevation: 8,
  },
  dropdownOption: {
    cursor: "pointer",
    minHeight: 44,
    justifyContent: "center",
    alignItems: "flex-start",
    paddingHorizontal: 12,
  },
  multiline: { minHeight: 88 },
  inlineFields: {
    flexDirection: "row",
    gap: 10,
    zIndex: 30,
    elevation: 30,
  },
  inlineField: { flex: 1 },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  choice: {
    minHeight: 44,
    justifyContent: "center",
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  helper: { fontSize: 13.5, lineHeight: 21, textAlign: "right" },
  footer: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    padding: 14,
  },
});
