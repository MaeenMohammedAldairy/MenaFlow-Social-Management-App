import React, { useEffect, useMemo, useRef, useState } from "react";
import { randomUUID } from "expo-crypto";
import {
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppAlert as Alert, showAppNotice } from "@/components/AppFeedback";
import { collectOrdersCsv } from "@/lib/product-share-export";
import { deliverCsvExport } from "@/lib/export-delivery";
import { formatUserErrorMessage } from "@/lib/user-error-message";
import { useLocalSearchParams } from "expo-router";
import { useAuth } from "@clerk/expo";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  ActionButton,
  BrandHeader,
  EmptyState,
  Page,
  Panel,
} from "@/components/Ui";
import {
  CairoText as Text,
  CairoTextInput,
} from "@/components/CairoTypography";
import { Skeleton } from "@/components/Skeleton";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import {
  FilterBar,
  FilterChipGroup,
  FilterSheet,
} from "@/components/FilterBar";
import { isLocalAuthDisabled } from "@/constants/auth";
import { useWorkspace } from "@/context/WorkspaceContext";
import { useColors } from "@/hooks/useColors";
import {
  arabicCountPhrase,
  formatArabicCurrency,
  formatArabicDateTime,
  formatArabicNumber,
} from "@/lib/formatting";
import {
  availableStock,
  reviewDraftSelection,
  type DraftSelection,
} from "@/lib/product-stock";
import {
  createOrder,
  getOrders,
  getOrderSummary,
  updateOrderStatus,
  updateOrderDelivery,
  type CustomerOrder,
  type CollectionStatus,
  type DeliveryStatus,
  type OrderStatus,
} from "@/lib/orders-api";
import {
  getProductCatalog,
  type CatalogProduct,
} from "@/lib/product-catalog-api";

const orderStatuses: Array<{ id: OrderStatus | "all"; label: string }> = [
  { id: "all", label: "الكل" },
  { id: "draft", label: "مسودة" },
  { id: "confirmed", label: "مؤكد" },
  { id: "preparing", label: "قيد التجهيز" },
  { id: "shipped", label: "تم الشحن" },
  { id: "completed", label: "مكتمل" },
  { id: "cancelled", label: "ملغي" },
];

const statusLabels: Record<OrderStatus, string> = {
  draft: "مسودة",
  confirmed: "مؤكد",
  preparing: "قيد التجهيز",
  shipped: "تم الشحن",
  completed: "مكتمل",
  cancelled: "ملغي",
};

function metaConfirmationLabel(order: CustomerOrder): string | null {
  switch (order.metaConfirmationStatus) {
    case "queued":
      return "بانتظار إرسال تأكيد الطلب للعميل";
    case "processing":
    case "sending":
      return "جارٍ إرسال تأكيد الطلب للعميل";
    case "sent":
      return `أُرسل تأكيد الطلب للعميل${
        order.metaConfirmationSentAt
          ? ` · ${formatArabicDateTime(order.metaConfirmationSentAt) ?? ""}`
          : ""
      }`;
    case "manual_followup":
      if (order.metaConfirmationError === "META_MESSAGE_WINDOW_EXPIRED") {
        return "انتهت نافذة الرسائل؛ أرسل التأكيد يدويًا عبر الوارد.";
      }
      if (
        order.metaConfirmationError === "META_PERMISSION_REQUIRED" ||
        order.metaConfirmationError === "META_TOKEN_EXPIRED"
      ) {
        return "تحقق من ربط فيسبوك وإنستغرام وصلاحية الرسائل، ثم أرسل التأكيد يدويًا عبر الوارد.";
      }
      return "تعذر الوصول للمحادثة الأصلية؛ ابحث عن العميل في الوارد وأرسل التأكيد يدويًا.";
    case "unknown":
      return "نتيجة الإرسال غير مؤكدة؛ راجع المحادثة قبل إعادة الإرسال.";
    case "failed":
      return "فشل إرسال تأكيد الطلب؛ راجع إعدادات فيسبوك وإنستغرام وأرسل يدويًا.";
    default:
      return null;
  }
}

function whatsappConfirmationLabel(order: CustomerOrder): string | null {
  switch (order.whatsappConfirmationStatus) {
    case "queued":
    case "processing":
      return "بانتظار إرسال تأكيد واتساب";
    case "sending":
      return "جارٍ إرسال تأكيد واتساب";
    case "sent":
      return order.whatsappConfirmationSentAt
        ? `أُرسل تأكيد واتساب · ${formatArabicDateTime(order.whatsappConfirmationSentAt) ?? ""}`
        : "أُرسل تأكيد واتساب";
    case "manual_followup":
      return "تعذر تأكيد واتساب تلقائيًا؛ أرسل التأكيد يدويًا.";
    case "unknown":
      return "نتيجة تأكيد واتساب غير مؤكدة؛ تحقق من المحادثة قبل الإرسال.";
    case "failed":
      return "فشل إرسال تأكيد واتساب؛ راجع المحادثة وأرسل يدويًا.";
    default:
      return null;
  }
}

const nextStatus: Partial<Record<OrderStatus, OrderStatus>> = {
  draft: "confirmed",
  confirmed: "preparing",
  preparing: "shipped",
  shipped: "completed",
};

const deliveryStatusLabels: Record<DeliveryStatus, string> = {
  pending: "بانتظار التجهيز",
  ready: "جاهز للاستلام",
  picked_up: "استلمه المندوب",
  in_transit: "في الطريق",
  delivered: "تم التسليم",
  failed: "تعذر التسليم",
  returned: "مرتجع",
};

const nextDeliveryStatuses: Record<DeliveryStatus, DeliveryStatus[]> = {
  pending: ["ready", "failed"],
  ready: ["picked_up", "failed"],
  picked_up: ["in_transit", "failed"],
  in_transit: ["delivered", "failed"],
  delivered: ["returned"],
  failed: ["ready", "returned"],
  returned: ["ready"],
};

function orderErrorMessage(error: unknown): string {
  return formatUserErrorMessage(
    error,
    "تعذر إكمال العملية. تحقق من اتصالك ثم أعد المحاولة.",
  );
}

function getStatusColor(
  status: OrderStatus,
  colors: ReturnType<typeof useColors>,
) {
  if (status === "completed") return colors.green;
  if (status === "cancelled") return colors.destructive;
  if (status === "shipped") return colors.blue;
  return colors.primary;
}

function confirmOrderCancellation(
  orderNumber: string,
  onConfirm: () => void,
): void {
  const message = `سيتم تسجيل الطلب ${orderNumber} كملغي.`;
  Alert.alert("تأكيد إلغاء الطلب", message, [
    { text: "العودة", style: "cancel" },
    { text: "إلغاء الطلب", style: "destructive", onPress: onConfirm },
  ]);
}

export default function OrderManagementScreen({
  isTabRoot = false,
}: {
  isTabRoot?: boolean;
} = {}) {
  return isLocalAuthDisabled ? (
    <OrderManagementContent userId={null} isTabRoot={isTabRoot} />
  ) : (
    <AuthenticatedOrders isTabRoot={isTabRoot} />
  );
}

function AuthenticatedOrders({ isTabRoot }: { isTabRoot: boolean }) {
  const { userId } = useAuth();
  return (
    <OrderManagementContent userId={userId ?? null} isTabRoot={isTabRoot} />
  );
}

function OrderManagementContent({
  userId,
  isTabRoot,
}: {
  userId: string | null;
  isTabRoot: boolean;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const { activeWorkspaceId, scopeReady } = useWorkspace();
  const params = useLocalSearchParams<{
    sourceMetaInboxItemId?: string | string[];
    customerName?: string | string[];
    customerPhone?: string | string[];
  }>();
  const initialSourceId = Array.isArray(params.sourceMetaInboxItemId)
    ? params.sourceMetaInboxItemId[0]
    : params.sourceMetaInboxItemId;
  const initialCustomerName = Array.isArray(params.customerName)
    ? params.customerName[0]
    : params.customerName;
  const initialCustomerPhone = Array.isArray(params.customerPhone)
    ? params.customerPhone[0]
    : params.customerPhone;
  const [statusFilter, setStatusFilter] = useState<OrderStatus | "all">("all");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const trimmed = search.trim();
    if (!trimmed) {
      setDebouncedSearch("");
      return;
    }
    const timer = setTimeout(() => setDebouncedSearch(trimmed), 300);
    return () => clearTimeout(timer);
  }, [search]);
  const [showForm, setShowForm] = useState(
    Boolean(initialSourceId || initialCustomerName || initialCustomerPhone),
  );
  const [customerName, setCustomerName] = useState(initialCustomerName ?? "");
  const [customerPhone, setCustomerPhone] = useState(
    initialCustomerPhone ?? "",
  );
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [notes, setNotes] = useState("");
  const [sourceMetaInboxItemId, setSourceMetaInboxItemId] = useState(
    initialSourceId ?? "",
  );
  useEffect(() => {
    if (!initialSourceId && !initialCustomerName && !initialCustomerPhone) {
      return;
    }
    setShowForm(true);
    setSourceMetaInboxItemId(initialSourceId ?? "");
    if (initialCustomerName !== undefined) {
      setCustomerName(initialCustomerName);
    }
    if (initialCustomerPhone !== undefined) {
      setCustomerPhone(initialCustomerPhone);
    }
    setClientRequestId(null);
  }, [initialCustomerName, initialCustomerPhone, initialSourceId]);
  const [clientRequestId, setClientRequestId] = useState<string | null>(null);
  const [selections, setSelections] = useState<Record<string, DraftSelection>>(
    {},
  );
  const [productSearch, setProductSearch] = useState("");
  const [showOptionalOrderFields, setShowOptionalOrderFields] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [deliveryEditOrder, setDeliveryEditOrder] =
    useState<CustomerOrder | null>(null);
  const [deliveryForm, setDeliveryForm] = useState({
    deliveryStatus: "pending" as DeliveryStatus,
    deliveryProvider: "",
    trackingNumber: "",
    deliveryFee: "0",
    collectionStatus: "not_collected" as CollectionStatus,
    collectedAmount: "0",
  });
  const [expandedOrderHistoryId, setExpandedOrderHistoryId] = useState<
    string | null
  >(null);
  const queryKey = [
    "orders",
    userId ?? "local",
    activeWorkspaceId,
    statusFilter,
    debouncedSearch,
  ] as const;
  const orders = useInfiniteQuery({
    queryKey,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      getOrders(statusFilter, debouncedSearch, pageParam),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    refetchInterval: (query) =>
      query.state.data?.pages.some((page) =>
        page.orders.some(
          (order) =>
            order.metaConfirmationStatus === "queued" ||
            order.metaConfirmationStatus === "processing" ||
            order.metaConfirmationStatus === "sending" ||
            order.whatsappConfirmationStatus === "queued" ||
            order.whatsappConfirmationStatus === "processing" ||
            order.whatsappConfirmationStatus === "sending" ||
            [
              ...order.events.filter((event) => event.toStatus === "shipped"),
              ...order.deliveryEvents.filter(
                (event) =>
                  event.toStatus === "delivered" ||
                  event.toStatus === "returned",
              ),
            ].some(
              (event) =>
                event.buyerNotifyStatus === "pending" ||
                event.buyerNotifyStatus === "processing" ||
                event.buyerNotifyStatus === "sending",
            ),
        ),
      )
        ? 5_000
        : false,
    enabled: scopeReady && (isLocalAuthDisabled || Boolean(userId)),
    meta: { suppressGlobalServerError: true },
  });
  const products = useQuery({
    queryKey: ["order-products", userId ?? "local", activeWorkspaceId],
    queryFn: () => getProductCatalog(),
    enabled: scopeReady && (isLocalAuthDisabled || Boolean(userId)) && showForm,
    meta: { suppressGlobalServerError: true },
  });
  const submitting = useRef(false);
  const createMutation = useMutation({
    onSettled: () => {
      submitting.current = false;
    },
    mutationFn: createOrder,
    onSuccess: (order) => {
      setFormError(null);
      setSuccessMessage(`تم حفظ الطلب ${order.orderNumber} كمسودة.`);
      setCustomerName("");
      setCustomerPhone("");
      setDeliveryAddress("");
      setNotes("");
      setSelections({});
      setClientRequestId(null);
      setSourceMetaInboxItemId("");
      setShowForm(false);
      void queryClient.invalidateQueries({
        queryKey: ["orders", userId ?? "local"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["order-summary", userId ?? "local"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["order-products", userId ?? "local"],
      });
      void queryClient.invalidateQueries({ queryKey: ["product-catalog"] });
    },
    onError: (error) => {
      setFormError(orderErrorMessage(error));
      if (
        error &&
        typeof error === "object" &&
        "status" in error &&
        error.status === 409
      ) {
        void products.refetch();
      }
    },
  });
  const statusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: OrderStatus }) =>
      updateOrderStatus(id, status),
    onSuccess: () => {
      setFormError(null);
      void queryClient.invalidateQueries({
        queryKey: ["orders", userId ?? "local"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["order-summary", userId ?? "local"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["order-products", userId ?? "local"],
      });
      void queryClient.invalidateQueries({ queryKey: ["product-catalog"] });
    },
    onError: (error) => setFormError(orderErrorMessage(error)),
  });
  const deliveryMutation = useMutation({
    mutationFn: ({
      orderId,
      input,
    }: {
      orderId: string;
      input: {
        deliveryStatus: DeliveryStatus;
        deliveryProvider: string | null;
        trackingNumber: string | null;
        deliveryFee: string;
        collectionStatus: CollectionStatus;
        collectedAmount: string;
      };
    }) => updateOrderDelivery(orderId, input),
    onSuccess: () => {
      setDeliveryEditOrder(null);
      setFormError(null);
      void queryClient.invalidateQueries({
        queryKey: ["orders", userId ?? "local"],
      });
    },
    onError: (error) => setFormError(orderErrorMessage(error)),
  });
  const availableProducts = useMemo(
    () =>
      (products.data ?? []).filter(
        (product) =>
          product.status === "active" &&
          product.price !== null &&
          product.currency !== null &&
          product.verifiedAt !== null &&
          product.availability !== "out_of_stock" &&
          (!product.inventoryTracked ||
            product.stockOnHand > product.stockReserved),
      ),
    [products.data],
  );
  const visibleProducts = useMemo(() => {
    const needle = productSearch.trim().toLocaleLowerCase();
    if (!needle) return availableProducts;
    return availableProducts.filter((product) =>
      product.name.toLocaleLowerCase().includes(needle),
    );
  }, [availableProducts, productSearch]);
  const selectedProducts = useMemo(
    () =>
      availableProducts.filter(
        (product) => (selections[product.id]?.quantity ?? 0) > 0,
      ),
    [availableProducts, selections],
  );
  const issues = Object.entries(selections).flatMap(([id, selection]) => {
    const product = selectedProducts.find((item) => item.id === id);
    const reason = reviewDraftSelection(selection, product);
    return reason ? [{ id, selection, product, reason }] : [];
  });
  const currencies = useMemo(
    () =>
      new Set(
        selectedProducts.map((product) => product.currency).filter(Boolean),
      ),
    [selectedProducts],
  );
  const selectedCurrency = selectedProducts[0]?.currency ?? null;
  const hasMixedCurrencies = currencies.size > 1;
  const loadedOrders = useMemo(
    () => orders.data?.pages.flatMap((page) => page.orders) ?? [],
    [orders.data],
  );
  const exportRequest = useRef<AbortController | null>(null);
  const [exportCount, setExportCount] = useState<number | null>(null);
  useEffect(() => {
    return () => exportRequest.current?.abort();
  }, [activeWorkspaceId, userId, scopeReady, search, statusFilter]);

  const exportOrders = async () => {
    if (exportRequest.current) {
      exportRequest.current.abort();
      return;
    }
    if (!scopeReady || search.trim() !== debouncedSearch) return;
    const controller = new AbortController();
    exportRequest.current = controller;
    setExportCount(0);
    try {
      const result = await collectOrdersCsv(
        (cursor) =>
          getOrders(statusFilter, debouncedSearch, cursor, {
            signal: controller.signal,
            workspaceId: activeWorkspaceId,
          }),
        controller.signal,
        setExportCount,
      );
      if (!result || controller.signal.aborted) return;
      if (!result.count) {
        showAppNotice({
          title: "لا توجد طلبات للتصدير",
          message: "حدّث النتائج وجرّب مجددًا.",
          tone: "error",
        });
        return;
      }
      const stamp = new Date().toISOString().slice(0, 10);
      const outcome = await deliverCsvExport(
        `menaflow-orders-${stamp}.csv`,
        result.csv,
        "تصدير سجل الطلبات",
      );
      if (outcome === "downloaded" && !controller.signal.aborted) {
        showAppNotice({
          title: "تم تصدير الطلبات",
          message: `تم تنزيل ملف CSV يحتوي على ${formatArabicNumber(result.count)} طلب.`,
          tone: "success",
        });
      }
    } catch (error) {
      if (!controller.signal.aborted)
        showAppNotice({
          title: "تعذر التصدير",
          message:
            error instanceof Error && error.message === "ORDER_EXPORT_LIMIT"
              ? "عدد النتائج كبير. استخدم البحث أو تصفية الحالة لتصدير 5,000 طلب كحد أقصى."
              : "تعذّر تحميل جميع الطلبات. لم يُصدّر ملف جزئي. أعد المحاولة.",
          tone: "error",
        });
    } finally {
      exportRequest.current = null;
      setExportCount(null);
    }
  };
  const draftLoadedOrders = useMemo(
    () => loadedOrders.filter((order) => order.status === "draft"),
    [loadedOrders],
  );
  const [bulkConfirmingDrafts, setBulkConfirmingDrafts] = useState(false);
  const [bulkConfirmProgress, setBulkConfirmProgress] = useState({
    done: 0,
    total: 0,
  });

  const confirmAllDraftOrders = () => {
    if (bulkConfirmingDrafts || draftLoadedOrders.length === 0) return;
    const targets = [...draftLoadedOrders];
    Alert.alert(
      "تأكيد جميع المسودات؟",
      `سيتم تحويل ${arabicCountPhrase(targets.length, {
          one: "طلب مسودة واحد",
          two: "طلبان مسودتان",
          few: "طلبات مسودة",
          many: "طلب مسودة",
        })} إلى «مؤكد» دفعة واحدة.`,
      [
        { text: "إلغاء", style: "cancel" },
        {
          text: "تأكيد الكل",
          onPress: () => {
            void (async () => {
              setBulkConfirmingDrafts(true);
              setBulkConfirmProgress({ done: 0, total: targets.length });
              let confirmed = 0;
              try {
                for (const draft of targets) {
                  await updateOrderStatus(draft.id, "confirmed");
                  confirmed += 1;
                  setBulkConfirmProgress({
                    done: confirmed,
                    total: targets.length,
                  });
                }
                showAppNotice({
                  title: "تم تأكيد الطلبات",
                  message: `تم تأكيد ${arabicCountPhrase(confirmed, {
            one: "طلب واحد",
            two: "طلبان",
            few: "طلبات",
            many: "طلبًا",
          })} بنجاح.`,
                  tone: "success",
                });
              } catch (cause) {
                setFormError(orderErrorMessage(cause));
              } finally {
                setBulkConfirmingDrafts(false);
                if (confirmed > 0) {
                  void queryClient.invalidateQueries({
                    queryKey: ["orders", userId ?? "local"],
                  });
                  void queryClient.invalidateQueries({
                    queryKey: ["order-summary", userId ?? "local"],
                  });
                  void queryClient.invalidateQueries({
                    queryKey: ["order-products", userId ?? "local"],
                  });
                  void queryClient.invalidateQueries({
                    queryKey: ["product-catalog"],
                  });
                }
              }
            })();
          },
        },
      ],
    );
  };
  const estimatedTotal = useMemo(
    () =>
      selectedProducts.reduce((total, product) => {
        const [whole, fraction = ""] = (product.price ?? "0").split(".");
        const unitPriceMinor =
          Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
        return total + unitPriceMinor * (selections[product.id]?.quantity ?? 0);
      }, 0) / 100,
    [selections, selectedProducts],
  );

  const toggleProduct = (product: CatalogProduct) => {
    setFormError(null);
    setSuccessMessage(null);
    const currentQuantity = selections[product.id]?.quantity ?? 0;
    if (currentQuantity === 0 && Object.keys(selections).length >= 30) {
      setFormError("يمكن إضافة 30 منتجًا كحد أقصى للطلب.");
      return;
    }
    if (
      currentQuantity === 0 &&
      selectedCurrency &&
      product.currency &&
      selectedCurrency !== product.currency
    ) {
      setFormError("يجب أن تكون عملة جميع المنتجات في الطلب واحدة.");
      return;
    }
    setClientRequestId(null);
    setSelections((current) => {
      if (current[product.id]) {
        const next = { ...current };
        delete next[product.id];
        return next;
      }
      return {
        ...current,
        [product.id]: {
          name: product.name,
          price: product.price,
          currency: product.currency,
          quantity: 1,
        },
      };
    });
  };

  const adjustQuantity = (productId: string, delta: number) => {
    const product = availableProducts.find((item) => item.id === productId);
    if (!product) return;
    const maxQuantity = product.inventoryTracked
      ? availableStock(product)
      : 999;
    if (
      delta > 0 &&
      (selections[productId]?.quantity ?? 0) + delta >
        Math.min(999, maxQuantity)
    ) {
      setFormError("الكمية المطلوبة تتجاوز المخزون المتاح.");
      return;
    }
    setClientRequestId(null);
    setSelections((current) => {
      const item = current[productId];
      if (!item) return current;
      const quantity = item.quantity + delta;
      if (quantity < 1) {
        const next = { ...current };
        delete next[productId];
        return next;
      }
      if (quantity > 999) return current;
      return { ...current, [productId]: { ...item, quantity } };
    });
  };

  const submitOrder = () => {
    // React may not have rendered the disabled button before a second tap.
    if (submitting.current || issues.length || products.isError) return;
    setFormError(null);
    setSuccessMessage(null);
    if (!customerName.trim()) {
      setFormError("أدخل اسم العميل لإنشاء الطلب.");
      return;
    }
    if (!selectedProducts.length) {
      setFormError("اختر منتجًا واحدًا على الأقل.");
      return;
    }
    if (hasMixedCurrencies) {
      setFormError("يجب أن تكون عملة جميع المنتجات في الطلب واحدة.");
      return;
    }
    const requestId = clientRequestId ?? randomUUID();
    submitting.current = true;
    setClientRequestId(requestId);
    createMutation.mutate({
      clientRequestId: requestId,
      customerName: customerName.trim(),
      customerPhone: customerPhone.trim() || undefined,
      deliveryAddress: deliveryAddress.trim() || undefined,
      notes: notes.trim() || undefined,
      sourceMetaInboxItemId: sourceMetaInboxItemId || undefined,
      items: selectedProducts.map((product) => ({
        productId: product.id,
        quantity: selections[product.id].quantity,
        expectedPrice: {
          amount: selections[product.id].price!,
          currency: selections[product.id].currency!,
        },
      })),
    });
  };

  const openDeliveryEditor = (order: CustomerOrder) => {
    setFormError(null);
    deliveryMutation.reset();
    setDeliveryEditOrder(order);
    setDeliveryForm({
      deliveryStatus: order.deliveryStatus,
      deliveryProvider: order.deliveryProvider ?? "",
      trackingNumber: order.trackingNumber ?? "",
      deliveryFee: order.deliveryFee,
      collectionStatus: order.collectionStatus,
      collectedAmount: order.collectedAmount,
    });
  };

  const submitDeliveryUpdate = () => {
    if (!deliveryEditOrder) return;
    deliveryMutation.mutate({
      orderId: deliveryEditOrder.id,
      input: {
        ...deliveryForm,
        deliveryProvider: deliveryForm.deliveryProvider.trim() || null,
        trackingNumber: deliveryForm.trackingNumber.trim() || null,
      },
    });
  };

  return (
    <Page scroll={false}>
      <Modal
        visible={Boolean(deliveryEditOrder)}
        transparent
        animationType="slide"
        onRequestClose={() => {
          if (!deliveryMutation.isPending) setDeliveryEditOrder(null);
        }}
      >
        <View
          accessibilityViewIsModal
          style={[styles.modalBackdrop, { backgroundColor: colors.overlay }]}
        >
          <ScrollView
            contentContainerStyle={styles.modalScrollContent}
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
            keyboardDismissMode="on-drag"
          >
            <Panel style={styles.deliveryModal}>
              <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
                بيانات التوصيل والتحصيل
              </Text>
              {deliveryEditOrder ? (
                <Text
                  style={[styles.fieldHint, { color: colors.mutedForeground }]}
                >
                  الطلب {deliveryEditOrder.orderNumber}
                </Text>
              ) : null}
              <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
                حالة الشحنة
              </Text>
              <View style={styles.deliveryChoices}>
                {[
                  deliveryForm.deliveryStatus,
                  ...nextDeliveryStatuses[deliveryForm.deliveryStatus],
                ].map((status) => (
                  <Pressable
                    key={status}
                    accessibilityRole="radio"
                    accessibilityState={{
                      checked: deliveryForm.deliveryStatus === status,
                    }}
                    onPress={() =>
                      setDeliveryForm((current) => ({
                        ...current,
                        deliveryStatus: status,
                      }))
                    }
                    style={[
                      styles.deliveryChoice,
                      {
                        backgroundColor:
                          deliveryForm.deliveryStatus === status
                            ? colors.primary
                            : colors.background,
                        borderColor: colors.controlBorder,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color:
                          deliveryForm.deliveryStatus === status
                            ? colors.primaryForeground
                            : colors.foreground,
                        fontSize: 14,
                        fontWeight: "700",
                      }}
                    >
                      {deliveryStatusLabels[status]}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
                شركة التوصيل أو المندوب
              </Text>
              <CairoTextInput
                accessibilityLabel="شركة التوصيل أو المندوب"
                value={deliveryForm.deliveryProvider}
                onChangeText={(deliveryProvider) =>
                  setDeliveryForm((current) => ({
                    ...current,
                    deliveryProvider,
                  }))
                }
                maxLength={120}
                style={[
                  styles.input,
                  {
                    color: colors.foreground,
                    borderColor: colors.controlBorder,
                    backgroundColor: colors.background,
                  },
                ]}
              />
              <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
                رقم التتبع
              </Text>
              <CairoTextInput
                accessibilityLabel="رقم تتبع الشحنة"
                value={deliveryForm.trackingNumber}
                onChangeText={(trackingNumber) =>
                  setDeliveryForm((current) => ({
                    ...current,
                    trackingNumber,
                  }))
                }
                maxLength={160}
                style={[
                  styles.input,
                  {
                    color: colors.foreground,
                    borderColor: colors.controlBorder,
                    backgroundColor: colors.background,
                  },
                ]}
              />
              <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
                رسوم التوصيل
              </Text>
              <CairoTextInput
                accessibilityLabel="رسوم التوصيل"
                value={deliveryForm.deliveryFee}
                onChangeText={(deliveryFee) =>
                  setDeliveryForm((current) => ({ ...current, deliveryFee }))
                }
                keyboardType="decimal-pad"
                style={[
                  styles.input,
                  {
                    color: colors.foreground,
                    borderColor: colors.controlBorder,
                    backgroundColor: colors.background,
                  },
                ]}
              />
              <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
                حالة التحصيل
              </Text>
              <View style={styles.deliveryChoices}>
                {(
                  [
                    ["not_collected", "غير محصّل"],
                    ["collected", "تم التحصيل"],
                    ["remitted", "تم التوريد"],
                  ] as const
                ).map(([status, label]) => (
                  <Pressable
                    key={status}
                    accessibilityRole="radio"
                    accessibilityState={{
                      checked: deliveryForm.collectionStatus === status,
                    }}
                    onPress={() =>
                      setDeliveryForm((current) => ({
                        ...current,
                        collectionStatus: status,
                      }))
                    }
                    style={[
                      styles.deliveryChoice,
                      {
                        backgroundColor:
                          deliveryForm.collectionStatus === status
                            ? colors.primary
                            : colors.background,
                        borderColor: colors.controlBorder,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color:
                          deliveryForm.collectionStatus === status
                            ? colors.primaryForeground
                            : colors.foreground,
                        fontSize: 14,
                        fontWeight: "700",
                      }}
                    >
                      {label}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
                المبلغ المحصّل
              </Text>
              <CairoTextInput
                accessibilityLabel="المبلغ المحصّل"
                value={deliveryForm.collectedAmount}
                onChangeText={(collectedAmount) =>
                  setDeliveryForm((current) => ({
                    ...current,
                    collectedAmount,
                  }))
                }
                keyboardType="decimal-pad"
                style={[
                  styles.input,
                  {
                    color: colors.foreground,
                    borderColor: colors.controlBorder,
                    backgroundColor: colors.background,
                  },
                ]}
              />
              {deliveryMutation.error ? (
                <Text
                  accessibilityRole="alert"
                  style={{ color: colors.destructive, textAlign: "right" }}
                >
                  {orderErrorMessage(deliveryMutation.error)}
                </Text>
              ) : null}
              <View style={styles.orderActions}>
                <ActionButton
                  label={
                    deliveryMutation.isPending
                      ? "جارٍ الحفظ..."
                      : "حفظ بيانات التوصيل"
                  }
                  icon={deliveryMutation.isPending ? "clock" : "save"}
                  disabled={deliveryMutation.isPending}
                  onPress={submitDeliveryUpdate}
                />
                <ActionButton
                  label="إغلاق"
                  icon="x"
                  secondary
                  disabled={deliveryMutation.isPending}
                  onPress={() => setDeliveryEditOrder(null)}
                />
              </View>
            </Panel>
          </ScrollView>
        </View>
      </Modal>

      <FlatList
        data={loadedOrders}
        keyExtractor={(order) => order.id}
        initialNumToRender={10}
        windowSize={7}
        renderItem={({ item }) => (
          <OrderCard
            order={item}
            isUpdating={
              statusMutation.isPending &&
              statusMutation.variables?.id === item.id
            }
            onStatusChange={(status) =>
              statusMutation.mutate({ id: item.id, status })
            }
            onDeliveryEdit={() => openDeliveryEditor(item)}
            deliveryPending={
              deliveryMutation.isPending &&
              deliveryMutation.variables?.orderId === item.id
            }
          />
        )}
        ItemSeparatorComponent={OrderSeparator}
        ListHeaderComponent={
          <View style={styles.orderHeaderStack}>
            <BrandHeader
              title="الطلبات"
              back={
                isTabRoot
                  ? undefined
                  : { href: "/(tabs)", label: "العودة إلى الرئيسية" }
              }
              action={
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    showForm ? "إغلاق نموذج الطلب" : "إنشاء طلب"
                  }
                  onPress={() => {
                    setShowForm((current) => !current);
                    setFormError(null);
                    setSuccessMessage(null);
                  }}
                  style={[
                    styles.addButton,
                    { backgroundColor: colors.primary },
                  ]}
                >
                  <Icon
                    name={showForm ? "x" : "plus"}
                    size={17}
                    color={colors.primaryForeground}
                  />
                  <Text
                    style={{
                      color: colors.primaryForeground,
                      fontWeight: "800",
                      fontSize: 14,
                    }}
                  >
                    {showForm ? "إغلاق" : "طلب جديد"}
                  </Text>
                </Pressable>
              }
            />

            <FilterBar
              activeCount={statusFilter === "all" ? 0 : 1}
              onOpenFilters={() => setFiltersOpen(true)}
            >
              <View style={styles.searchFieldWrap}>
                <CairoTextInput
                  accessibilityLabel="ابحث بالعميل أو رقم الطلب"
                  value={search}
                  onChangeText={setSearch}
                  placeholder="ابحث بالعميل أو رقم الطلب"
                  style={[styles.searchInput, { color: colors.foreground }]}
                />
                {search.length > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="مسح البحث"
                    onPress={() => setSearch("")}
                    hitSlop={8}
                    style={styles.clearSearchButton}
                  >
                    <Icon name="x" size={16} color={colors.mutedForeground} />
                  </Pressable>
                ) : null}
              </View>
            </FilterBar>

            {successMessage ? (
              <Panel
                style={[styles.noticePanel, { backgroundColor: colors.accent }]}
              >
                <Icon
                  name="check-circle"
                  size={18}
                  color={colors.accentForeground}
                />
                <Text
                  accessibilityRole="alert"
                  style={{
                    color: colors.accentForeground,
                    flex: 1,
                    textAlign: "right",
                    fontWeight: "700",
                  }}
                >
                  {successMessage}
                </Text>
              </Panel>
            ) : null}
            {formError ? (
              <Panel
                style={[styles.errorPanel, { borderColor: colors.destructive }]}
              >
                <Text
                  accessibilityRole="alert"
                  style={{ color: colors.destructive, textAlign: "right" }}
                >
                  {formError}
                </Text>
              </Panel>
            ) : null}

            {showForm ? (
              <Panel style={styles.formPanel}>
                <View style={styles.sectionHeading}>
                  <View
                    style={[
                      styles.sectionIcon,
                      { backgroundColor: colors.accent },
                    ]}
                  >
                    <Icon
                      name="shopping-bag"
                      size={17}
                      color={colors.primary}
                    />
                  </View>
                  <Text
                    style={[styles.sectionTitle, { color: colors.foreground }]}
                  >
                    تفاصيل الطلب
                  </Text>
                </View>
                {sourceMetaInboxItemId ? (
                  <View
                    style={[
                      styles.sourceNotice,
                      { backgroundColor: colors.accent },
                    ]}
                  >
                    <Icon
                      name="message-square"
                      size={16}
                      color={colors.accentForeground}
                    />
                    <Text
                      style={{
                        color: colors.accentForeground,
                        flex: 1,
                        textAlign: "right",
                        fontSize: 14,
                        fontWeight: "700",
                      }}
                    >
                      سيرتبط الطلب بالمحادثة التي جئت منها.
                    </Text>
                  </View>
                ) : null}
                <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
                  اسم العميل *
                </Text>
                <CairoTextInput
                  accessibilityLabel="اسم العميل"
                  editable={!createMutation.isPending}
                  value={customerName}
                  onChangeText={(value) => {
                    setClientRequestId(null);
                    setCustomerName(value);
                  }}
                  placeholder="مثال: سارة محمد"
                  maxLength={160}
                  style={[
                    styles.input,
                    {
                      color: colors.foreground,
                      borderColor: colors.controlBorder,
                      backgroundColor: colors.background,
                    },
                  ]}
                />
                <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
                  رقم التواصل
                </Text>
                <CairoTextInput
                  accessibilityLabel="رقم هاتف العميل"
                  editable={!createMutation.isPending}
                  value={customerPhone}
                  onChangeText={(value) => {
                    setClientRequestId(null);
                    setCustomerPhone(value);
                  }}
                  placeholder="+967..."
                  keyboardType="phone-pad"
                  maxLength={40}
                  style={[
                    styles.input,
                    {
                      color: colors.foreground,
                      borderColor: colors.controlBorder,
                      backgroundColor: colors.background,
                    },
                  ]}
                />
                {showOptionalOrderFields ||
                deliveryAddress.trim() ||
                notes.trim() ? (
                  <>
                    <Text
                      style={[styles.fieldLabel, { color: colors.foreground }]}
                    >
                      عنوان التوصيل
                    </Text>
                    <CairoTextInput
                      accessibilityLabel="عنوان التوصيل"
                      editable={!createMutation.isPending}
                      value={deliveryAddress}
                      onChangeText={(value) => {
                        setClientRequestId(null);
                        setDeliveryAddress(value);
                      }}
                      placeholder="المدينة، الحي، تفاصيل العنوان"
                      maxLength={500}
                      style={[
                        styles.input,
                        {
                          color: colors.foreground,
                          borderColor: colors.controlBorder,
                          backgroundColor: colors.background,
                        },
                      ]}
                    />
                    <Text
                      style={[styles.fieldLabel, { color: colors.foreground }]}
                    >
                      ملاحظات
                    </Text>
                    <CairoTextInput
                      accessibilityLabel="ملاحظات الطلب"
                      editable={!createMutation.isPending}
                      value={notes}
                      onChangeText={(value) => {
                        setClientRequestId(null);
                        setNotes(value);
                      }}
                      placeholder="ملاحظات اختيارية للطلب"
                      maxLength={1000}
                      multiline
                      style={[
                        styles.input,
                        styles.multiline,
                        {
                          color: colors.foreground,
                          borderColor: colors.controlBorder,
                          backgroundColor: colors.background,
                        },
                      ]}
                    />
                  </>
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="إضافة عنوان توصيل أو ملاحظات اختيارية"
                    onPress={() => setShowOptionalOrderFields(true)}
                    style={({ pressed }) => [
                      styles.optionalToggle,
                      {
                        borderColor: colors.controlBorder,
                        backgroundColor: colors.background,
                        opacity: pressed ? 0.72 : 1,
                      },
                    ]}
                  >
                    <Icon name="plus" size={15} color={colors.primary} />
                    <Text
                      style={[
                        styles.optionalToggleText,
                        { color: colors.primary },
                      ]}
                    >
                      إضافة عنوان توصيل أو ملاحظات (اختياري)
                    </Text>
                  </Pressable>
                )}

                <View style={styles.sectionHeading}>
                  <Text
                    style={[styles.sectionTitle, { color: colors.foreground }]}
                  >
                    المنتجات
                  </Text>
                  <Text
                    style={[
                      styles.fieldHint,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    اختر من المنتجات النشطة ذات السعر المعتمد
                  </Text>
                </View>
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
                    size={17}
                    color={colors.mutedForeground}
                  />
                  <CairoTextInput
                    accessibilityLabel="ابحث عن منتج للطلب"
                    value={productSearch}
                    onChangeText={setProductSearch}
                    placeholder="ابحث عن منتج"
                    style={[styles.searchInput, { color: colors.foreground }]}
                  />
                  {productSearch.trim() ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="مسح البحث عن المنتجات"
                      hitSlop={8}
                      onPress={() => setProductSearch("")}
                    >
                      <Icon name="x" size={16} color={colors.mutedForeground} />
                    </Pressable>
                  ) : null}
                </View>
                {!scopeReady || products.isPending ? (
                  <Text
                    style={[
                      styles.inlineNotice,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    جارٍ تحميل المنتجات...
                  </Text>
                ) : products.isError ? (
                  <View style={styles.errorInline}>
                    <Text
                      style={{ color: colors.destructive, textAlign: "right" }}
                    >
                      {orderErrorMessage(products.error)}
                    </Text>
                    <ActionButton
                      label="إعادة تحميل المنتجات"
                      icon="refresh-cw"
                      onPress={() => void products.refetch()}
                    />
                  </View>
                ) : visibleProducts.length ? (
                  <View style={styles.productList}>
                    {visibleProducts.slice(0, 60).map((product) => {
                      const quantity = selections[product.id]?.quantity ?? 0;
                      return (
                        <View
                          key={product.id}
                          style={[
                            styles.productRow,
                            {
                              backgroundColor: quantity
                                ? colors.accent
                                : colors.background,
                              borderColor: quantity
                                ? colors.primary
                                : colors.border,
                            },
                          ]}
                        >
                          <Pressable
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked: quantity > 0 }}
                            accessibilityLabel={`${product.name}${product.price ? `، ${product.price} ${product.currency}` : ""}`}
                            onPress={() => toggleProduct(product)}
                            disabled={createMutation.isPending}
                            style={styles.productSelect}
                          >
                            <Icon
                              name={quantity ? "check-circle" : "package"}
                              size={19}
                              color={
                                quantity
                                  ? colors.primary
                                  : colors.mutedForeground
                              }
                            />
                            <View style={styles.productCopy}>
                              <Text
                                style={[
                                  styles.productName,
                                  { color: colors.foreground },
                                ]}
                              >
                                {product.name}
                              </Text>
                              <Text
                                style={[
                                  styles.productPrice,
                                  { color: colors.mutedForeground },
                                ]}
                              >
                                {formatArabicCurrency(
                                  Number(product.price),
                                  product.currency ?? "",
                                )}
                                {product.inventoryTracked
                                  ? ` · متاح ${formatArabicNumber(availableStock(product))}`
                                  : ""}
                              </Text>
                            </View>
                          </Pressable>
                          {quantity > 0 ? (
                            <View style={styles.quantityControl}>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={`زيادة كمية ${product.name}`}
                                onPress={() => adjustQuantity(product.id, 1)}
                                disabled={createMutation.isPending}
                                style={[
                                  styles.quantityButton,
                                  {
                                    backgroundColor: colors.card,
                                    borderColor: colors.controlBorder,
                                  },
                                ]}
                              >
                                <Icon
                                  name="plus"
                                  size={14}
                                  color={colors.primary}
                                />
                              </Pressable>
                              <Text
                                accessibilityLabel={`الكمية ${quantity}`}
                                style={[
                                  styles.quantityText,
                                  { color: colors.foreground },
                                ]}
                              >
                                {formatArabicNumber(quantity)}
                              </Text>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={`تقليل كمية ${product.name}`}
                                onPress={() => adjustQuantity(product.id, -1)}
                                disabled={createMutation.isPending}
                                style={[
                                  styles.quantityButton,
                                  {
                                    backgroundColor: colors.card,
                                    borderColor: colors.controlBorder,
                                  },
                                ]}
                              >
                                <Icon
                                  name="minus"
                                  size={14}
                                  color={colors.primary}
                                />
                              </Pressable>
                            </View>
                          ) : null}
                        </View>
                      );
                    })}
                  </View>
                ) : (
                  <EmptyState
                    icon="package"
                    title={
                      availableProducts.length
                        ? "لا توجد نتائج"
                        : "لا توجد منتجات جاهزة للطلب"
                    }
                    body={
                      availableProducts.length
                        ? "جرّب اسمًا مختلفًا."
                        : "فعّل منتجًا وحدد سعره وعملته أولًا من الكتالوج."
                    }
                  />
                )}
                {products.isSuccess &&
                  issues.map(({ id, selection, product, reason }) => (
                    <View key={id} style={styles.errorInline}>
                      <Text
                        accessibilityLiveRegion="polite"
                        style={{
                          color: colors.destructive,
                          textAlign: "right",
                        }}
                      >
                        {selection.name} —{" "}
                        {reason === "unavailable" || !product
                          ? "لم يعد متاحًا للطلب."
                          : reason === "shortage"
                            ? `المطلوب ${formatArabicNumber(selection.quantity)} والمتاح ${formatArabicNumber(availableStock(product))}.`
                            : `تغيّر السعر من ${formatArabicCurrency(selection.price, selection.currency)} إلى ${formatArabicCurrency(product.price, product.currency)}.`}
                      </Text>
                      <ActionButton
                        label={
                          reason === "unavailable"
                            ? "إزالة من المسودة"
                            : reason === "shortage"
                              ? "استخدام الكمية المتاحة"
                              : "اعتماد السعر الجديد"
                        }
                        icon={reason === "unavailable" ? "minus" : "check"}
                        disabled={createMutation.isPending}
                        onPress={() => {
                          setFormError(null);
                          if (reason !== "price_changed")
                            setClientRequestId(null);
                          setSelections((current) => {
                            const next = { ...current };
                            if (!product) delete next[id];
                            else if (reason === "shortage")
                              next[id] = {
                                ...selection,
                                quantity: availableStock(product),
                              };
                            else
                              next[id] = {
                                ...selection,
                                price: product.price,
                                currency: product.currency,
                              };
                            return next;
                          });
                        }}
                      />
                    </View>
                  ))}
                {selectedProducts.length &&
                !hasMixedCurrencies &&
                !issues.length ? (
                  <View
                    style={[styles.totalRow, { borderTopColor: colors.border }]}
                  >
                    <Text
                      style={[styles.totalLabel, { color: colors.foreground }]}
                    >
                      الإجمالي التقديري
                    </Text>
                    <Text
                      style={[styles.totalValue, { color: colors.primary }]}
                    >
                      {formatArabicCurrency(
                        estimatedTotal,
                        selectedCurrency ?? "",
                      )}
                    </Text>
                  </View>
                ) : null}
                <ActionButton
                  label={
                    createMutation.isPending ? "جارٍ حفظ الطلب..." : "حفظ كمسودة"
                  }
                  icon={createMutation.isPending ? "clock" : "save"}
                  disabled={
                    createMutation.isPending ||
                    !products.isSuccess ||
                    issues.length > 0
                  }
                  onPress={submitOrder}
                />
              </Panel>
            ) : null}

            <Panel style={styles.listPanel}>
              <View style={styles.sectionHeading}>
                <View
                  style={[
                    styles.sectionIcon,
                    { backgroundColor: colors.accent },
                  ]}
                >
                  <Icon name="file-text" size={17} color={colors.primary} />
                </View>
                <Text
                  style={[styles.sectionTitle, { color: colors.foreground }]}
                >
                  سجل الطلبات
                </Text>
                {orders.data ? (
                  <View
                    style={[
                      styles.countBadge,
                      { backgroundColor: colors.secondary },
                    ]}
                  >
                    <Text
                      style={[styles.countText, { color: colors.foreground }]}
                    >
                      {formatArabicNumber(loadedOrders.length)}
                    </Text>
                  </View>
                ) : null}
                {loadedOrders.length > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      exportCount === null
                        ? "تصدير جميع الطلبات المطابقة كملف CSV"
                        : `إلغاء التصدير، تم تجهيز ${formatArabicNumber(exportCount)} طلب`
                    }
                    disabled={!scopeReady || search.trim() !== debouncedSearch}
                    onPress={() => void exportOrders()}
                    style={({ pressed }) => [
                      styles.exportCsvButton,
                      {
                        borderColor: colors.controlBorder,
                        backgroundColor: colors.background,
                        opacity: pressed ? 0.72 : 1,
                      },
                    ]}
                  >
                    <Icon
                      name={exportCount === null ? "download" : "x"}
                      size={14}
                      color={colors.primary}
                    />
                    <Text
                      style={[styles.exportCsvLabel, { color: colors.primary }]}
                    >
                      {exportCount === null
                        ? "CSV"
                        : `إلغاء · ${formatArabicNumber(exportCount)}`}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
              {draftLoadedOrders.length >= 2 ? (
                <ActionButton
                  label={
                    bulkConfirmingDrafts
                      ? `جارٍ تأكيد ${formatArabicNumber(bulkConfirmProgress.done)} من ${formatArabicNumber(bulkConfirmProgress.total)}…`
                      : `تأكيد جميع المسودات (${formatArabicNumber(draftLoadedOrders.length)})`
                  }
                  icon="check"
                  compact
                  disabled={bulkConfirmingDrafts || statusMutation.isPending}
                  onPress={confirmAllDraftOrders}
                />
              ) : null}
            </Panel>
          </View>
        }
        ListEmptyComponent={
          !scopeReady || orders.isPending ? (
            <View
              accessible
              accessibilityLabel="جارٍ تحميل الطلبات"
              style={styles.orderList}
            >
              {[0, 1, 2].map((index) => (
                <Panel
                  key={`order-skeleton-${index}`}
                  style={[styles.orderCard, { borderColor: colors.border }]}
                >
                  <View style={styles.orderTop}>
                    <View style={styles.orderHeading}>
                      <Skeleton width={110} height={15} radius={6} />
                      <Skeleton width={150} height={11} radius={5} />
                    </View>
                    <Skeleton width={72} height={22} radius={10} />
                  </View>
                  <Skeleton width={120} height={10} radius={5} />
                  <Skeleton width="70%" height={10} radius={5} />
                </Panel>
              ))}
            </View>
          ) : orders.isError && !orders.data ? (
            <View style={styles.errorInline}>
              <Text style={{ color: colors.destructive, textAlign: "right" }}>
                {orderErrorMessage(orders.error)}
              </Text>
              <ActionButton
                label="إعادة المحاولة"
                icon="refresh-cw"
                onPress={() => void orders.refetch()}
              />
            </View>
          ) : (
            <View style={{ gap: 10 }}>
              <EmptyState
                icon="shopping-bag"
                title={
                  search || statusFilter !== "all"
                    ? "لا توجد نتائج مطابقة"
                    : "لا توجد طلبات بعد"
                }
                body={
                  search || statusFilter !== "all"
                    ? "جرّب كلمة بحث مختلفة أو امسح التصفية لعرض جميع الطلبات."
                    : "ابدأ بتسجيل أول طلب من زر «طلب جديد»."
                }
              />
              {search || statusFilter !== "all" ? (
                <ActionButton
                  label="عرض جميع الطلبات"
                  icon="refresh-cw"
                  secondary
                  onPress={() => {
                    setSearch("");
                    setStatusFilter("all");
                  }}
                />
              ) : null}
            </View>
          )
        }
        ListFooterComponent={
          loadedOrders.length ? (
            <View style={styles.orderListFooter}>
              {orders.hasNextPage ? (
                <ActionButton
                  label={
                    orders.isFetchingNextPage
                      ? "جارٍ تحميل المزيد..."
                      : "تحميل طلبات أقدم"
                  }
                  icon={orders.isFetchingNextPage ? "clock" : "chevron-down"}
                  disabled={orders.isFetchingNextPage}
                  onPress={() => void orders.fetchNextPage()}
                />
              ) : null}
              {orders.isError ? (
                <View style={styles.errorInline}>
                  <Text
                    accessibilityRole="alert"
                    style={{ color: colors.destructive, textAlign: "right" }}
                  >
                    {orderErrorMessage(orders.error)}
                  </Text>
                  <ActionButton
                    label="إعادة المحاولة"
                    icon="refresh-cw"
                    onPress={() => void orders.fetchNextPage()}
                  />
                </View>
              ) : null}
            </View>
          ) : undefined
        }
        style={styles.orderListFill}
        contentContainerStyle={[
          styles.orderListContent,
          { paddingBottom: 112 + insets.bottom },
        ]}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={orders.isRefetching}
            onRefresh={() => void orders.refetch()}
            tintColor={colors.primary}
          />
        }
      />
      <FilterSheet
        visible={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        onClear={() => setStatusFilter("all")}
      >
        <FilterChipGroup
          title="حالة الطلب"
          selected={statusFilter}
          onSelect={(key) => setStatusFilter(key as OrderStatus | "all")}
          options={orderStatuses.map((status) => ({
            key: status.id,
            label: status.label,
          }))}
        />
      </FilterSheet>
    </Page>
  );

  function OrderCard({
    order,
    isUpdating,
    onStatusChange,
    onDeliveryEdit,
    deliveryPending,
  }: {
    order: CustomerOrder;
    isUpdating: boolean;
    onStatusChange: (status: OrderStatus) => void;
    onDeliveryEdit: () => void;
    deliveryPending: boolean;
  }) {
    const statusColor = getStatusColor(order.status, colors);
    return (
      <Panel style={[styles.orderCard, { borderColor: colors.border }]}>
        <View style={styles.orderTop}>
          <View style={styles.orderHeading}>
            <Text style={[styles.orderNumber, { color: colors.foreground }]}>
              {order.orderNumber}
            </Text>
            <Text
              style={[styles.orderCustomer, { color: colors.mutedForeground }]}
            >
              {order.customerName}
            </Text>
          </View>
          <View
            style={[
              styles.statusBadge,
              { backgroundColor: `${statusColor}18` },
            ]}
          >
            <Text
              style={{ color: statusColor, fontSize: 12, fontWeight: "800" }}
            >
              {statusLabels[order.status]}
            </Text>
          </View>
        </View>
        <Text style={[styles.orderDate, { color: colors.mutedForeground }]}>
          {formatArabicDateTime(order.createdAt) ?? "وقت غير محدد"}
        </Text>
        <View style={styles.lineItems}>
          {order.items.map((item) => (
            <View key={item.id} style={styles.lineItem}>
              <Text style={[styles.lineName, { color: colors.foreground }]}>
                {item.productName} × {formatArabicNumber(item.quantity)}
              </Text>
              <Text
                style={[styles.linePrice, { color: colors.mutedForeground }]}
              >
                {formatArabicCurrency(Number(item.lineTotal), order.currency)}
              </Text>
            </View>
          ))}
        </View>
        {order.customerPhone ? (
          <View style={styles.detailRow}>
            <Icon
              name="message-circle"
              size={14}
              color={colors.mutedForeground}
            />
            <Text
              style={[styles.detailText, { color: colors.mutedForeground }]}
            >
              {order.customerPhone}
            </Text>
          </View>
        ) : null}
        {order.deliveryAddress ? (
          <View style={styles.detailRow}>
            <Icon name="globe" size={14} color={colors.mutedForeground} />
            <Text
              style={[styles.detailText, { color: colors.mutedForeground }]}
            >
              {order.deliveryAddress}
            </Text>
          </View>
        ) : null}
        <View style={styles.detailRow}>
          <Icon name="truck" size={14} color={colors.primary} />
          <Text style={[styles.detailText, { color: colors.primary }]}>
            {deliveryStatusLabels[order.deliveryStatus]}
            {order.deliveryProvider ? ` · ${order.deliveryProvider}` : ""}
            {order.trackingNumber ? ` · ${order.trackingNumber}` : ""}
          </Text>
        </View>
        {Number(order.deliveryFee) > 0 ? (
          <Text style={[styles.detailText, { color: colors.mutedForeground }]}>
            رسوم التوصيل:{" "}
            {formatArabicCurrency(Number(order.deliveryFee), order.currency)}
          </Text>
        ) : null}
        {order.collectionStatus !== "not_collected" ? (
          <Text style={[styles.detailText, { color: colors.mutedForeground }]}>
            {order.collectionStatus === "remitted"
              ? "تم توريد المبلغ المحصّل"
              : "تم تحصيل المبلغ"}{" "}
            ·{" "}
            {formatArabicCurrency(
              Number(order.collectedAmount),
              order.currency,
            )}
          </Text>
        ) : null}
        {order.sourceMetaInboxItemId ? (
          <View style={styles.detailRow}>
            <Icon name="message-square" size={14} color={colors.primary} />
            <Text style={[styles.detailText, { color: colors.primary }]}>
              {order.sourcePlatform === "facebook"
                ? "مرتبط بمحادثة فيسبوك"
                : "مرتبط بمحادثة إنستغرام"}
            </Text>
          </View>
        ) : null}
        {order.sourcePlatform === "whatsapp" && order.sourceConversationId ? (
          <View style={styles.detailRow}>
            <Icon name="whatsapp" size={14} color={colors.whatsapp} />
            <Text style={[styles.detailText, { color: colors.whatsapp }]}>
              مرتبط بمحادثة واتساب
            </Text>
          </View>
        ) : null}
        {metaConfirmationLabel(order) ? (
          <View style={styles.detailRow}>
            <Icon
              name="message-square"
              size={14}
              color={
                order.metaConfirmationStatus === "queued" ||
                order.metaConfirmationStatus === "processing" ||
                order.metaConfirmationStatus === "sending" ||
                order.metaConfirmationStatus === "sent"
                  ? colors.primary
                  : colors.destructive
              }
            />
            <Text
              style={[
                styles.detailText,
                {
                  color:
                    order.metaConfirmationStatus === "queued" ||
                    order.metaConfirmationStatus === "processing" ||
                    order.metaConfirmationStatus === "sending" ||
                    order.metaConfirmationStatus === "sent"
                      ? colors.primary
                      : colors.destructive,
                },
              ]}
            >
              {metaConfirmationLabel(order)}
            </Text>
          </View>
        ) : null}
        {whatsappConfirmationLabel(order) ? (
          <View style={styles.detailRow}>
            <Icon
              name="whatsapp"
              size={14}
              color={
                order.whatsappConfirmationStatus === "queued" ||
                order.whatsappConfirmationStatus === "processing" ||
                order.whatsappConfirmationStatus === "sending" ||
                order.whatsappConfirmationStatus === "sent"
                  ? colors.whatsapp
                  : colors.warning
              }
            />
            <Text
              style={[
                styles.detailText,
                {
                  color:
                    order.whatsappConfirmationStatus === "queued" ||
                    order.whatsappConfirmationStatus === "processing" ||
                    order.whatsappConfirmationStatus === "sending" ||
                    order.whatsappConfirmationStatus === "sent"
                      ? colors.whatsapp
                      : colors.warning,
                },
              ]}
            >
              {whatsappConfirmationLabel(order)}
            </Text>
          </View>
        ) : null}
        {[
          ...order.events.filter((event) => event.toStatus === "shipped"),
          ...order.deliveryEvents.filter(
            (event) =>
              event.toStatus === "delivered" || event.toStatus === "returned",
          ),
        ].some(
          (event) =>
            event.buyerNotifyStatus === "unknown" ||
            event.buyerNotifyStatus === "failed",
        ) ? (
          <View style={styles.detailRow}>
            <Icon name="alert-circle" size={14} color={colors.warning} />
            <Text style={[styles.detailText, { color: colors.warning }]}>
              تعذّر التحقق من وصول تحديث الطلب. راجع المحادثة وتابع مع العميل
              يدويًا قبل إعادة الإرسال.
            </Text>
          </View>
        ) : null}
        <View style={[styles.totalRow, { borderTopColor: colors.border }]}>
          <Text style={[styles.totalLabel, { color: colors.foreground }]}>
            الإجمالي
          </Text>
          <Text style={[styles.totalValue, { color: colors.primary }]}>
            {formatArabicCurrency(Number(order.total), order.currency)}
          </Text>
        </View>
        {order.notes ? (
          <Text style={[styles.orderNotes, { color: colors.mutedForeground }]}>
            {order.notes}
          </Text>
        ) : null}
        {order.events.length > 1 || order.deliveryEvents.length > 0 ? (
          <View style={[styles.history, { borderTopColor: colors.border }]}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{
                expanded: expandedOrderHistoryId === order.id,
              }}
              onPress={() =>
                setExpandedOrderHistoryId((current) =>
                  current === order.id ? null : order.id,
                )
              }
              style={styles.detailRow}
            >
              <Icon
                name={
                  expandedOrderHistoryId === order.id
                    ? "chevron-up"
                    : "chevron-down"
                }
                size={14}
                color={colors.primary}
              />
              <Text style={[styles.historyTitle, { color: colors.primary }]}>
                {expandedOrderHistoryId === order.id
                  ? "إخفاء سجل الحالة والتوصيل"
                  : "عرض سجل الحالة والتوصيل"}
              </Text>
            </Pressable>
            {expandedOrderHistoryId === order.id ? (
              <>
                {order.events.length > 1 ? (
                  <>
                    <Text
                      style={[
                        styles.historyTitle,
                        { color: colors.mutedForeground },
                      ]}
                    >
                      سجل الحالة
                    </Text>
                    {order.events.slice(-4).map((event) => (
                      <Text
                        key={event.id}
                        style={[
                          styles.historyText,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        {statusLabels[event.toStatus]} ·{" "}
                        {formatArabicDateTime(event.createdAt) ?? ""}
                      </Text>
                    ))}
                  </>
                ) : null}
                {order.deliveryEvents.length ? (
                  <>
                    <Text
                      style={[
                        styles.historyTitle,
                        { color: colors.mutedForeground },
                      ]}
                    >
                      سجل التوصيل
                    </Text>
                    {order.deliveryEvents.slice(-4).map((event) => (
                      <Text
                        key={event.id}
                        style={[
                          styles.historyText,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        {deliveryStatusLabels[event.toStatus]} ·{" "}
                        {formatArabicDateTime(event.createdAt) ?? ""}
                      </Text>
                    ))}
                  </>
                ) : null}
              </>
            ) : null}
          </View>
        ) : null}
        <View style={styles.orderActions}>
          {order.status !== "draft" && order.status !== "cancelled" ? (
            <ActionButton
              label={
                deliveryPending
                  ? "جارٍ حفظ بيانات التوصيل..."
                  : "إدارة التوصيل والتحصيل"
              }
              icon={deliveryPending ? "clock" : "truck"}
              secondary
              disabled={deliveryPending}
              onPress={onDeliveryEdit}
            />
          ) : null}
          {nextStatus[order.status] ? (
            <ActionButton
              label={
                isUpdating
                  ? "جارٍ التحديث..."
                  : `تحديث إلى: ${statusLabels[nextStatus[order.status]!]}`
              }
              icon="chevron-left"
              disabled={isUpdating}
              onPress={() => onStatusChange(nextStatus[order.status]!)}
            />
          ) : null}
          {["draft", "confirmed", "preparing"].includes(order.status) ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`إلغاء الطلب ${order.orderNumber}`}
              disabled={isUpdating}
              onPress={() =>
                confirmOrderCancellation(order.orderNumber, () =>
                  onStatusChange("cancelled"),
                )
              }
              style={[
                styles.cancelButton,
                {
                  borderColor: isUpdating ? colors.border : colors.destructive,
                  backgroundColor: isUpdating ? colors.disabled : "transparent",
                },
              ]}
            >
              <Text
                style={{
                  color: isUpdating
                    ? colors.disabledForeground
                    : colors.destructive,
                  fontSize: 14,
                  fontWeight: "700",
                }}
              >
                إلغاء الطلب
              </Text>
            </Pressable>
          ) : null}
        </View>
      </Panel>
    );
  }
}

function OrderSeparator() {
  return <View style={styles.orderSeparator} />;
}

const styles = StyleSheet.create({
  modalBackdrop: {
    flex: 1,
    justifyContent: "center",
    padding: 14,
  },
  modalScrollContent: { flexGrow: 1, justifyContent: "center" },
  deliveryModal: { gap: 10, padding: 16 },
  deliveryChoices: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 7,
  },
  deliveryChoice: {
    minHeight: 44,
    justifyContent: "center",
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
  },
  addButton: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 12,
    paddingHorizontal: 13,
  },
  noticePanel: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingVertical: 11,
  },
  sourceNotice: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 11,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  errorPanel: { borderWidth: 1, paddingVertical: 11 },
  formPanel: { gap: 11 },
  listPanel: { gap: 12 },
  sectionHeading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
  },
  sectionIcon: {
    width: 35,
    height: 35,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  sectionTitle: {
    flex: 1,
    fontSize: 15,
    fontWeight: "800",
    textAlign: "right",
  },
  exportCsvButton: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  exportCsvLabel: {
    fontSize: 12,
    fontWeight: "800",
  },
  fieldLabel: {
    fontSize: 14,
    fontWeight: "700",
    textAlign: "right",
    marginTop: 3,
  },
  fieldHint: { fontSize: 13, textAlign: "right" },
  input: {
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    textAlign: "right",
    fontSize: 14,
  },
  multiline: { minHeight: 78, textAlignVertical: "top" },
  searchBox: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 11,
  },
  searchFieldWrap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  searchInput: { flex: 1, minHeight: 44, fontSize: 14, textAlign: "right" },
  clearSearchButton: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  productList: { gap: 7 },
  productRow: {
    minHeight: 58,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    borderWidth: 1,
    borderRadius: 13,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  productSelect: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
  },
  productCopy: { flex: 1, minWidth: 0, alignItems: "flex-start", gap: 3 },
  productName: { fontSize: 14, fontWeight: "700", textAlign: "right" },
  productPrice: { fontSize: 13, textAlign: "right" },
  quantityControl: { flexDirection: "row", alignItems: "center", gap: 6 },
  quantityButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderRadius: 12,
  },
  quantityText: {
    minWidth: 20,
    textAlign: "center",
    fontSize: 14,
    fontWeight: "800",
  },
  totalRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 11,
    marginTop: 2,
  },
  totalLabel: { fontSize: 14, fontWeight: "800" },
  totalValue: { fontSize: 15, fontWeight: "900" },
  countBadge: {
    minWidth: 27,
    minHeight: 27,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 14,
    paddingHorizontal: 7,
  },
  countText: { fontSize: 12, fontWeight: "800" },
  optionalToggle: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderWidth: 1,
    borderStyle: "dashed",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  optionalToggleText: { fontSize: 13, fontWeight: "700" },
  orderList: { gap: 10 },
  orderSeparator: { height: 10 },
  orderHeaderStack: { gap: 12, marginBottom: 10 },
  orderListContent: { paddingBottom: 8 },
  orderListFill: { flex: 1 },
  orderListFooter: { gap: 10, paddingTop: 10 },
  orderCard: { gap: 10, padding: 13 },
  orderTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    gap: 10,
  },
  orderHeading: { flex: 1, gap: 3, alignItems: "flex-start" },
  orderNumber: { fontSize: 15, fontWeight: "900" },
  orderCustomer: { fontSize: 14, fontWeight: "600" },
  statusBadge: { borderRadius: 10, paddingHorizontal: 9, paddingVertical: 6 },
  orderDate: { fontSize: 12, textAlign: "right" },
  lineItems: { gap: 7 },
  lineItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  lineName: { flex: 1, fontSize: 14, textAlign: "right" },
  linePrice: { fontSize: 14, fontWeight: "700" },
  detailRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  detailText: { flex: 1, fontSize: 14, textAlign: "right" },
  orderNotes: { fontSize: 14, lineHeight: 21, textAlign: "right" },
  history: { gap: 5, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 9 },
  historyTitle: { textAlign: "right", fontSize: 13, fontWeight: "800" },
  historyText: { textAlign: "right", fontSize: 13 },
  orderActions: { gap: 7, alignItems: "stretch" },
  cancelButton: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderRadius: 11,
  },
  inlineNotice: { textAlign: "right", fontSize: 14, paddingVertical: 8 },
  errorInline: { gap: 9, alignItems: "stretch" },
});
