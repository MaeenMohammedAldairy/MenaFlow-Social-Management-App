/**
 * The single product workspace: view, inline edit, and creation.
 *
 * `/product/[id]` opens in view mode and switches to edit in place (`?edit=1`
 * and `?field=…` enter edit directly at that field). `/product/new` mounts the
 * same component in create mode, optionally seeded through
 * `stageProductEditorSeed` (`?seed=…`), and replaces itself with
 * `/product/[id]` after the first successful save.
 *
 * Section order is identical in both modes because both render the panels from
 * `ProductDetailPanels` around `ProductMediaGallery`. Publishing opens the shared
 * `ProductPublishDialog` in place for this product without leaving the screen;
 * product saving never touches `postText*` or chooses accounts.
 */
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Linking,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams, usePreventRemove } from "expo-router";
import { AppAlert, showAppNotice } from "@/components/AppFeedback";
import { CairoText as Text } from "@/components/CairoTypography";
import {
  ActionButton,
  BrandHeader,
  EmptyState,
  Page,
  Panel,
  StatusPill,
  confirmDiscardChanges,
  navigateBack,
} from "@/components/Ui";
import { ProductMediaGallery } from "@/components/products/ProductMediaGallery";
import { productPublicationDisabledReason } from "@/components/products/ProductCatalogTabs";
import { ProductPublishDialog } from "@/components/products/ProductPublishDialog";
import { useProductPublishWorkflow } from "@/hooks/use-product-publish-workflow";
import {
  ProductFactsPanel,
  ProductHistoryPanels,
  ProductInventoryPanel,
  ProductPostTextPanel,
  ProductReadinessPanel,
  type FieldAnchorNode,
  type FieldAnchors,
  type FieldInputRef,
} from "@/components/products/ProductDetailPanels";
import { useColors } from "@/hooks/useColors";
import {
  draftFromProduct,
  editorStateFromProduct,
  emptyDraft,
  useProductEditorWorkflow,
  type EditorState,
} from "@/hooks/use-product-editor-workflow";
import {
  useWorkspace,
  type WorkspaceSummary,
} from "@/context/WorkspaceContext";
import { isLocalAuthDisabled } from "@/constants/auth";
import {
  getCatalogProduct,
  getInventoryMovements,
  getProductChanges,
  verifyCatalogProduct,
  type CatalogProduct,
} from "@/lib/product-catalog-api";
import { shareTextContent } from "@/lib/export-delivery";
import { formatProductShareText } from "@/lib/product-share-export";
import {
  canWriteProducts,
  diffProductDraft,
  draftStatusLabel,
  mergeDraftMedia,
  postTextMismatchNotice,
  type ProductEditField,
} from "@/lib/product-editor";
import {
  clearProductEditorSeed,
  readProductEditorSeed,
} from "@/lib/product-editor-handoff";
import {
  changeRows,
  matchesProductId,
  movementRows,
  productStatusLabel,
  publicationRows,
} from "@/lib/product-detail";
import { formatUserErrorMessage } from "@/lib/user-error-message";

const CATALOG_FALLBACK = "/product-catalog" as const;

const EDITABLE_FIELDS = new Set<ProductEditField>([
  "name",
  "price",
  "currency",
  "costPrice",
  "priceNorth",
  "currencyNorth",
  "priceSouth",
  "currencySouth",
  "availability",
  "description",
  "sku",
  "aliases",
  "media",
  "inventoryTracked",
  "stockOnHand",
  "lowStockThreshold",
  "status",
  "overrideReason",
]);

const FOCUSABLE_INPUTS: readonly ProductEditField[] = [
  "name",
  "price",
  "costPrice",
  "priceNorth",
  "priceSouth",
  "description",
  "sku",
  "aliases",
  "stockOnHand",
  "lowStockThreshold",
  "overrideReason",
];

function parseEditField(value: string | undefined): ProductEditField | null {
  return value && EDITABLE_FIELDS.has(value as ProductEditField)
    ? (value as ProductEditField)
    : null;
}

/**
 * The list query is unpaginated, so a cached entry is a whole product. Match
 * on the user prefix (the catalog screen appends tab + workspace) and verify
 * both the id and, when the key carries one, the workspace.
 */
function catalogCacheProduct(
  queryClient: ReturnType<typeof useQueryClient>,
  userId: string | null,
  workspaceId: string | null,
  productId: string,
): CatalogProduct | null {
  for (const [key, data] of queryClient.getQueriesData<CatalogProduct[]>({
    queryKey: ["product-catalog", userId ?? "local"],
  })) {
    if (!Array.isArray(data)) continue;
    const parts = key as readonly unknown[];
    if (parts.length >= 4 && (parts[3] ?? null) !== workspaceId) continue;
    const cached = data.find(
      (item) =>
        item.id === productId &&
        (!workspaceId || !item.workspaceId || item.workspaceId === workspaceId),
    );
    if (cached) return cached;
  }
  return null;
}

function mediaRelatedError(error: string): boolean {
  return /وسيط|وسائط|ملف|رفع|ميغابايت|معاينة/.test(error);
}

export function ProductDetailScreen({
  userId,
  mode,
}: {
  userId: string | null;
  mode: "existing" | "create";
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const { workspaces, activeWorkspaceId, scopeReady } = useWorkspace();
  const params = useLocalSearchParams<{
    id?: string;
    edit?: string;
    field?: string;
    seed?: string;
    /** Set when the review queue sent the merchant here to finish a product. */
    from?: string;
  }>();
  const routeProductId = (params.id ?? "").trim();
  const productId = mode === "existing" ? routeProductId : "";
  const urlField = parseEditField(params.field);
  const wantsEditParam = params.edit === "1" || Boolean(urlField);
  const seedToken = mode === "create" ? params.seed?.trim() || null : null;

  const activeWorkspace: WorkspaceSummary | undefined = workspaces.find(
    (workspace) => workspace.id === activeWorkspaceId,
  );
  const mayWrite = canWriteProducts(activeWorkspace?.role, isLocalAuthDisabled);

  const [editing, setEditing] = useState(mode === "create");
  const [banner, setBanner] = useState<string | null>(null);
  const requestProductSaveRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (Platform.OS !== "web" || !editing) return;
    const handleSaveShortcut = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "s"
      ) {
        event.preventDefault();
        requestProductSaveRef.current();
      }
    };
    window.addEventListener("keydown", handleSaveShortcut);
    return () => window.removeEventListener("keydown", handleSaveShortcut);
  }, [editing]);

  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const contentRef = useRef<React.ComponentRef<typeof View>>(null);
  const anchorNodes = useRef<
    Partial<Record<ProductEditField, FieldAnchorNode | null>>
  >({});
  const inputRefs = useRef(
    Object.fromEntries(
      FOCUSABLE_INPUTS.map((field) => [
        field,
        React.createRef<FieldInputRef>(),
      ]),
    ) as Record<
      (typeof FOCUSABLE_INPUTS)[number],
      React.RefObject<FieldInputRef | null>
    >,
  );
  const pendingFocusRef = useRef<ProductEditField | null>(null);
  const allowRemovalRef = useRef(false);
  const createInitKeyRef = useRef<string | null>(null);
  const autoEditKeyRef = useRef<string | null>(null);
  const activeProductIdRef = useRef<string | null>(null);
  const seedTokenRef = useRef(seedToken);
  useEffect(() => {
    seedTokenRef.current = seedToken;
  }, [seedToken]);

  const anchors = useMemo<FieldAnchors>(
    () => ({
      register: (field, node) => {
        anchorNodes.current[field] = node;
      },
      input: (field) =>
        inputRefs.current[field as (typeof FOCUSABLE_INPUTS)[number]] ??
        ({ current: null } as React.RefObject<FieldInputRef | null>),
    }),
    [],
  );

  const scrollToField = useCallback((field: ProductEditField | null) => {
    if (!field) {
      scrollRef.current?.scrollTo({ y: 0, animated: true });
      return;
    }
    const focusInput = () => {
      const ref = inputRefs.current[field as (typeof FOCUSABLE_INPUTS)[number]];
      ref?.current?.focus();
    };
    const node = anchorNodes.current[field];
    const scrollNode = scrollRef.current;
    const contentNode = contentRef.current;
    if (!scrollNode) return;
    if (node && contentNode) {
      try {
        node.measureLayout(
          contentNode as never,
          (_x: number, y: number) => {
            scrollNode.scrollTo({
              y: Math.max(0, y - 12),
              animated: true,
            });
            setTimeout(focusInput, 90);
          },
          () => focusInput(),
        );
        return;
      } catch {
        // Web or an unmounted native view: focus still moves to the control.
      }
    }
    focusInput();
  }, []);

  const cachedProduct = useMemo(
    () =>
      productId
        ? catalogCacheProduct(queryClient, userId, activeWorkspaceId, productId)
        : null,
    [queryClient, userId, activeWorkspaceId, productId],
  );

  const productQuery = useQuery({
    queryKey: [
      "catalog-product",
      userId ?? "local",
      activeWorkspaceId,
      productId,
    ],
    queryFn: () => getCatalogProduct(productId),
    enabled: mode === "existing" && Boolean(productId) && scopeReady,
    retry: false,
  });
  const fetchedProduct =
    mode === "existing" && matchesProductId(productQuery.data, productId)
      ? (productQuery.data as CatalogProduct)
      : null;
  const product =
    mode === "existing" ? (fetchedProduct ?? cachedProduct) : null;

  const changesQuery = useQuery({
    queryKey: [
      "product-changes",
      userId ?? "local",
      activeWorkspaceId,
      productId,
    ],
    queryFn: () => getProductChanges(productId),
    enabled:
      mode === "existing" &&
      Boolean(productId) &&
      scopeReady &&
      Boolean(product),
    retry: false,
  });
  const movementsQuery = useQuery({
    queryKey: [
      "product-movements",
      userId ?? "local",
      activeWorkspaceId,
      productId,
    ],
    queryFn: () => getInventoryMovements(productId),
    enabled:
      mode === "existing" &&
      Boolean(productId) &&
      scopeReady &&
      Boolean(product?.inventoryTracked),
    retry: false,
  });

  const leaveScreen = useCallback(() => {
    allowRemovalRef.current = true;
    clearProductEditorSeed(seedTokenRef.current);
    navigateBack(CATALOG_FALLBACK);
    setTimeout(() => {
      allowRemovalRef.current = false;
    }, 400);
  }, []);

  const handleSaved = useCallback(
    (saved: CatalogProduct, previous: EditorState) => {
      clearProductEditorSeed(seedTokenRef.current);
      setBanner(null);
      if (mode === "create" || !previous.id) {
        allowRemovalRef.current = true;
        showAppNotice({
          title:
            saved.status === "active"
              ? "تم إنشاء المنتج واعتماده"
              : "تم إنشاء المسودة",
          message:
            saved.status === "active"
              ? "أُضيف المنتج إلى الكتالوج وأُعتمدت حقائقه للرد الآلي."
              : "حُفظت في الكتالوج؛ أكمل بياناتها واعتمدها من نفس الشاشة متى جاهزت.",
          tone: "success",
        });
        router.replace({
          pathname: "/product/[id]",
          params: { id: saved.id },
        });
        setTimeout(() => {
          allowRemovalRef.current = false;
        }, 400);
        return;
      }
      const resealed = Boolean(
        saved.verifiedAt && saved.verifiedAt !== previous.verifiedAt,
      );
      setEditing(false);
      setBanner(
        resealed
          ? "تم حفظ التعديلات وإعادة اعتماد الحقائق للرد الآلي."
          : saved.status === "draft"
            ? "تم حفظ المسودة في الكتالوج."
            : "تم حفظ التعديلات وتحديث الكتالوج.",
      );
      scrollRef.current?.scrollTo({ y: 0, animated: true });
      showAppNotice({
        title: resealed ? "تم الحفظ والاعتماد" : "تم حفظ التعديلات",
        message: resealed
          ? "اعتمدت الحقائق المعدّلة للرد الآلي وتحدّث نص المنشور التلقائي."
          : "تحدّثت بيانات المنتج في هذه الشاشة وفي الكتالوج.",
        tone: "success",
      });
      /*
       * The queue sent the merchant here to finish one card. Saving is the end
       * of that errand, so hand them back to the queue instead of leaving them
       * in a product page with a card still waiting behind it.
       */
      if (params.from === "review") {
        router.back();
      }
    },
    [mode, params.from],
  );

  const workflow = useProductEditorWorkflow({
    userId,
    workspaceId: activeWorkspaceId,
    onSaved: handleSaved,
  });

  const { editor, openEditor, closeEditor } = workflow;

  // Create mode: open once per user + workspace + handoff token. Reading the
  // handoff is non-consuming so StrictMode's double effect is harmless.
  useEffect(() => {
    if (mode !== "create" || !scopeReady || !mayWrite) return;
    const key = `${userId ?? "local"}:${activeWorkspaceId ?? "default"}:${seedToken ?? "manual"}`;
    if (createInitKeyRef.current === key) return;
    createInitKeyRef.current = key;
    const seed = readProductEditorSeed(seedToken);
    const focusField = seed?.focusField ?? urlField ?? null;
    pendingFocusRef.current = focusField;
    setEditing(true);
    openEditor({
      ...seed,
      id: null,
      newScope: seedToken ?? seed?.extractionSuggestionId ?? "manual",
      value: { ...emptyDraft, ...(seed?.value ?? {}) },
      mediaPreviews: [...(seed?.mediaPreviews ?? [])],
      stockReserved: 0,
    });
  }, [
    mode,
    scopeReady,
    mayWrite,
    userId,
    activeWorkspaceId,
    seedToken,
    urlField,
    openEditor,
  ]);

  // Existing product: switching to another id resets mode; `?edit=1` / `?field`
  // is consumed once so cancelling edit never bounces back into it on refetch.
  useEffect(() => {
    if (mode !== "existing" || !product) return;
    if (activeProductIdRef.current !== product.id) {
      if (activeProductIdRef.current && editor?.id) closeEditor(false);
      activeProductIdRef.current = product.id;
      autoEditKeyRef.current = null;
      setEditing(false);
      setBanner(null);
    }
    if (!wantsEditParam || !mayWrite || !scopeReady) return;
    const autoKey = `${product.id}:${params.edit ?? ""}:${urlField ?? ""}`;
    if (autoEditKeyRef.current === autoKey) return;
    autoEditKeyRef.current = autoKey;
    pendingFocusRef.current = urlField;
    setEditing(true);
    openEditor(
      editorStateFromProduct(product, {
        focusField: urlField ?? undefined,
      }),
    );
  }, [
    mode,
    product,
    wantsEditParam,
    mayWrite,
    scopeReady,
    params.edit,
    urlField,
    editor?.id,
    openEditor,
    closeEditor,
  ]);

  // A detail refetch brings fresh signed preview URLs; reconcile them into an
  // open editor without touching `mediaUrls` order or unsaved text.
  const fetchedPreviews = fetchedProduct?.mediaPreviews;
  const refreshEditorPreviews = workflow.refreshEditorPreviews;
  useEffect(() => {
    if (!editing || !fetchedProduct || !fetchedPreviews) return;
    if (editor?.id !== fetchedProduct.id) return;
    refreshEditorPreviews(fetchedPreviews);
  }, [
    editing,
    fetchedProduct,
    fetchedPreviews,
    editor?.id,
    refreshEditorPreviews,
  ]);

  const enterEdit = useCallback(
    (field: ProductEditField | null) => {
      if (!mayWrite || workflow.busy) return;
      setBanner(null);
      if (mode === "existing") {
        if (!product) return;
        if (editing && editor?.id === product.id) {
          if (field) scrollToField(field);
          return;
        }
        pendingFocusRef.current = field;
        setEditing(true);
        openEditor(
          editorStateFromProduct(product, {
            focusField: field ?? undefined,
          }),
        );
        return;
      }
      if (field) scrollToField(field);
    },
    [
      mayWrite,
      workflow.busy,
      mode,
      product,
      editing,
      editor?.id,
      openEditor,
      scrollToField,
    ],
  );

  // Focus the first missing/invalid field once per entry or save attempt —
  // never on unrelated keystrokes while another field already has focus.
  const issueField = workflow.issueField;
  const editorError = workflow.editorError;
  const hasEditor = Boolean(editor);
  const handledIssueRef = useRef<string | null>(null);
  useEffect(() => {
    if (!editing || !hasEditor) return;
    const pending = pendingFocusRef.current;
    if (pending) {
      pendingFocusRef.current = null;
      handledIssueRef.current = null;
      const timer = setTimeout(() => scrollToField(pending), 160);
      return () => clearTimeout(timer);
    }
    if (!issueField || !editorError) {
      handledIssueRef.current = null;
      return;
    }
    const key = `${issueField}:${editorError}`;
    if (handledIssueRef.current === key) return;
    handledIssueRef.current = key;
    const timer = setTimeout(() => scrollToField(issueField), 120);
    return () => clearTimeout(timer);
  }, [editing, hasEditor, issueField, editorError, scrollToField]);

  usePreventRemove(editing && workflow.isDirty, ({ repeat }) => {
    if (allowRemovalRef.current || workflow.busy) {
      allowRemovalRef.current = false;
      repeat();
      return;
    }
    confirmDiscardChanges(() => {
      allowRemovalRef.current = true;
      clearProductEditorSeed(seedTokenRef.current);
      closeEditor();
      repeat();
    });
  });

  const handleHeaderBack = () => {
    if (!editing || !editor) {
      leaveScreen();
      return;
    }
    if (workflow.busy) return;
    if (workflow.isDirty) {
      workflow.requestEditorDiscard(leaveScreen);
      return;
    }
    closeEditor();
    leaveScreen();
  };

  const handleCancelEdit = () => {
    if (mode === "create") {
      if (!workflow.isDirty) {
        closeEditor();
        leaveScreen();
        return;
      }
      workflow.requestEditorDiscard(leaveScreen);
      return;
    }
    workflow.requestEditorDiscard(() => {
      setEditing(false);
      scrollRef.current?.scrollTo({ y: 0, animated: true });
    });
  };

  const refresh = async () => {
    if (mode !== "existing") return;
    const result = await productQuery.refetch();
    if (result.data && editing)
      refreshEditorPreviews(result.data.mediaPreviews);
    if (product?.inventoryTracked) await movementsQuery.refetch();
    await changesQuery.refetch();
  };

  const copyPublicationText = () => {
    if (!product) return;
    void shareTextContent(
      formatProductShareText(product),
      product.name.trim() || "منتج",
    )
      .then((outcome) => {
        if (outcome === "cancelled") return;
        showAppNotice({
          title: outcome === "copied" ? "تم نسخ نص المنشور" : "نص المنشور جاهز",
          message:
            outcome === "copied"
              ? "الصقه في أي محادثة أو منشور."
              : "اختر التطبيق الذي تريد المشاركة فيه.",
          tone: "success",
        });
      })
      .catch((shareError) => {
        showAppNotice({
          title: "تعذّرت المشاركة",
          message: formatUserErrorMessage(
            shareError,
            "تعذّرت مشاركة نص المنشور حاليًا.",
          ),
          tone: "error",
        });
      });
  };

  const openPermalink = (permalink: string) => {
    void Linking.openURL(permalink).catch(() => {
      showAppNotice({
        title: "تعذّر فتح الرابط",
        message: "انسخ المنشور من المنصة أو أعد المحاولة لاحقًا.",
        tone: "error",
      });
    });
  };

  const verify = useMutation({
    mutationFn: (id: string) => verifyCatalogProduct(id),
    onSuccess: (verified) => {
      const userKey = userId ?? "local";
      queryClient.setQueryData<CatalogProduct>(
        ["catalog-product", userKey, activeWorkspaceId, verified.id],
        (current) =>
          ({
            ...current,
            ...verified,
            // The write response omits history; keep it until the refetch.
            publicationHistory:
              verified.publicationHistory ?? current?.publicationHistory,
          }) as CatalogProduct,
      );
      for (const queryKey of [
        ["product-catalog", userKey],
        ["catalog-product", userKey, activeWorkspaceId, verified.id],
        ["product-changes", userKey, activeWorkspaceId, verified.id],
        ["product-post-candidates", userKey],
      ]) {
        void queryClient.invalidateQueries({ queryKey });
      }
      setBanner(
        verified.publicationBlockers.length
          ? "تم اعتماد المنتج. أكمل البيانات الناقصة ليصبح جاهزًا للنشر."
          : "تم اعتماد المنتج وأصبح جاهزًا للنشر والرد الآلي.",
      );
      scrollRef.current?.scrollTo({ y: 0, animated: true });
      showAppNotice({
        title: "تم الاعتماد",
        message: "اعتُمدت بيانات المنتج للنشر والرد الآلي.",
        tone: "success",
      });
    },
    onError: (cause) => {
      showAppNotice({
        title: "تعذّر اعتماد المنتج",
        message: formatUserErrorMessage(cause, "أعد المحاولة بعد قليل."),
        tone: "error",
      });
    },
  });

  const publishWorkflow = useProductPublishWorkflow({
    userId,
    workspaceId: activeWorkspaceId,
    scopeReady,
  });
  const publishProducts = useMemo(() => (product ? [product] : []), [product]);

  const startPublish = () => {
    if (!product || editing) return;
    // The button is disabled by the same rule, but a cached copy can be stale:
    // say what is missing rather than opening a review that cannot publish.
    const refusal = productPublicationDisabledReason(product);
    if (refusal) {
      showAppNotice({
        title: "المنتج غير جاهز للنشر",
        message: refusal,
        tone: "error",
      });
      return;
    }
    publishWorkflow.openReview();
  };

  const backTarget = {
    href: CATALOG_FALLBACK,
    label: "الكتالوج",
    onPress: handleHeaderBack,
  };

  if (mode === "create" && scopeReady && !mayWrite) {
    return (
      <Page>
        <BrandHeader
          title="منتج جديد"
          back={{ href: CATALOG_FALLBACK, label: "الكتالوج" }}
        />
        <EmptyState
          icon="shield"
          title="إضافة المنتجات لمالك المساحة والمشرفين"
          body="يمكنك تصفّح الكتالوج ونسخ نصوص المنشورات ومشاركتها، لكن إنشاء المنتجات وتعديلها واعتمادها يتطلب صلاحية مالك أو مشرف."
        />
        <ActionButton
          label="العودة إلى الكتالوج"
          icon="chevron-right"
          onPress={() => navigateBack(CATALOG_FALLBACK)}
        />
      </Page>
    );
  }

  if (mode === "existing" && !productId) {
    return (
      <Page>
        <BrandHeader title="تفاصيل المنتج" back={backTarget} />
        <EmptyState
          icon="alert-circle"
          title="المنتج غير معروف"
          body="لم يصل معرّف المنتج مع هذا الرابط."
        />
        <ActionButton
          label="العودة إلى الكتالوج"
          icon="chevron-right"
          secondary
          onPress={() => navigateBack(CATALOG_FALLBACK)}
        />
      </Page>
    );
  }

  if (mode === "existing" && !product) {
    return (
      <Page>
        <BrandHeader title="تفاصيل المنتج" back={backTarget} />
        {productQuery.isPending || !scopeReady ? (
          <Panel>
            <View
              accessible
              accessibilityLabel="جارٍ تحميل المنتج"
              style={styles.loading}
            >
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                جارٍ تحميل بيانات المنتج…
              </Text>
            </View>
          </Panel>
        ) : productQuery.isError ? (
          <>
            <EmptyState
              icon="alert-circle"
              title="تعذّر تحميل المنتج"
              body={formatUserErrorMessage(
                productQuery.error,
                "تحقّق من الاتصال ثم أعد المحاولة.",
              )}
            />
            <ActionButton
              label="إعادة المحاولة"
              icon="refresh-cw"
              onPress={() => void productQuery.refetch()}
            />
          </>
        ) : (
          <>
            <EmptyState
              icon="package"
              title="المنتج غير موجود"
              body="حُذف هذا المنتج أو لم يعد ضمن مساحة العمل الحالية."
            />
            <ActionButton
              label="العودة إلى الكتالوج"
              icon="chevron-right"
              secondary
              onPress={() => navigateBack(CATALOG_FALLBACK)}
            />
          </>
        )}
      </Page>
    );
  }

  const activeEdit = editing ? editor : null;
  const viewDraft = activeEdit
    ? activeEdit.value
    : product
      ? draftFromProduct(product)
      : emptyDraft;
  const stockReserved = activeEdit
    ? Math.max(activeEdit.stockReserved ?? 0, product?.stockReserved ?? 0)
    : (product?.stockReserved ?? 0);
  const diffChanges =
    activeEdit && workflow.baseline
      ? diffProductDraft(workflow.baseline, activeEdit.value, {
          baselineReserved: workflow.baselineReserved,
          stockReserved,
        })
      : [];
  const postTextMismatch = product
    ? postTextMismatchNotice({
        changes: diffChanges,
        postTextSource: product.postTextSource,
        publicationText: product.publicationText,
      })
    : null;
  const mergedMedia = mergeDraftMedia(
    viewDraft.mediaUrls,
    activeEdit ? activeEdit.mediaPreviews : (product?.mediaPreviews ?? []),
  );
  const publications = publicationRows(product?.publicationHistory);
  const changes = changeRows(changesQuery.data ?? [], {
    currentUserId: userId,
    productOwnerId: product?.ownerId,
  });
  const movements = movementRows(movementsQuery.data ?? []);
  const saveAction = workflow.saveAction;
  const canExplicitlyVerify = Boolean(
    activeEdit &&
    !activeEdit.extractionSuggestionId &&
    activeEdit.value.status === "active" &&
    (!activeEdit.verifiedAt || activeEdit.currentStatus !== "active"),
  );
  const canSubmit = Boolean(
    activeEdit &&
    !workflow.busy &&
    (workflow.isDirty || !activeEdit.id || canExplicitlyVerify),
  );
  const requestProductSave = () => {
    if (!canSubmit) return;
    if (postTextMismatch) {
      AppAlert.alert(
        "راجع نص المنشور قبل الحفظ",
        `${postTextMismatch} سيُحفظ المنتج دون تغيير النص المخصص؛ راجعه وعدّله من نافذة النشر قبل النشر.`,
        [
          { text: "العودة للتعديل", style: "cancel" },
          {
            text: "حفظ رغم التنبيه",
            onPress: () => void workflow.saveProduct(),
          },
        ],
      );
      return;
    }
    void workflow.saveProduct();
  };
  requestProductSaveRef.current = requestProductSave;
  // One fixed header for every product: the name and price now lead the page
  // right under the media, so repeating them (truncated) in the header only
  // competed with the back, bell and account controls for space.
  const title = mode === "create" ? "منتج جديد" : "تفاصيل المنتج";
  const subtitle = editing
    ? workflow.isDirty
      ? "وضع التعديل · لديك تغييرات غير محفوظة"
      : "وضع التعديل"
    : undefined;
  const mediaError =
    issueField === "media" || (editorError && mediaRelatedError(editorError))
      ? editorError
      : null;
  const displayedStatus = activeEdit
    ? activeEdit.value.status
    : (product?.status ?? "draft");
  const displayedVerified = activeEdit
    ? activeEdit.verifiedAt
    : product?.verifiedAt;

  const saveBarContent = (
    <View
      style={[
        styles.saveBar,
        {
          backgroundColor: colors.card,
          borderTopColor: colors.border,
          paddingBottom: Math.max(insets.bottom, 10),
        },
      ]}
    >
      <View style={styles.saveBarInner}>
        {postTextMismatch ? (
          <Text
            accessibilityRole="alert"
            accessibilityLiveRegion="assertive"
            style={[styles.saveBarError, { color: colors.warning }]}
          >
            {postTextMismatch} سيُطلب تأكيد قبل حفظ المنتج.
          </Text>
        ) : null}
        {editorError ? (
          <View style={styles.saveBarErrorRow}>
            <Text
              accessibilityRole="alert"
              accessibilityLiveRegion="assertive"
              style={[styles.saveBarError, { color: colors.destructive }]}
            >
              {editorError}
            </Text>
            {issueField ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="الانتقال إلى الحقل الذي يحتاج تصحيحًا"
                onPress={() => scrollToField(issueField)}
                style={styles.saveBarLinkTarget}
              >
                <Text style={[styles.saveBarLink, { color: colors.primary }]}>
                  الانتقال للحقل
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        <Text
          accessibilityLiveRegion="polite"
          style={[styles.saveBarHint, { color: colors.mutedForeground }]}
        >
          {workflow.autosavedAt ??
            (saveAction?.resealsVerification && workflow.changedFacts.length
              ? "الحفظ سيعتمد الحقائق المتغيّرة للرد الآلي."
              : !canSubmit && !workflow.busy
                ? "عدّل حقلًا واحدًا على الأقل ليصبح الحفظ متاحًا."
                : "المسودة المحلية على هذا الجهاز فقط حتى تضغط حفظ.")}
          {Platform.OS === "web" ? " · Ctrl/⌘+S للحفظ" : ""}
        </Text>
        <View style={styles.saveBarActions}>
          <View style={styles.saveBarPrimary}>
            <ActionButton
              label={
                workflow.save.isPending
                  ? "جارٍ الحفظ…"
                  : (saveAction?.label ?? "حفظ التعديلات")
              }
              icon={saveAction?.resealsVerification ? "shield" : "save"}
              disabled={!canSubmit}
              onPress={requestProductSave}
            />
          </View>
          <ActionButton
            label="إلغاء"
            icon="x"
            secondary
            disabled={workflow.busy}
            onPress={handleCancelEdit}
          />
        </View>
      </View>
    </View>
  );

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <Page
        scrollRef={scrollRef}
        contentRef={contentRef}
        contentMaxWidth={860}
        bottomPadding={activeEdit ? 20 : undefined}
        refreshControl={
          mode === "existing" ? (
            <RefreshControl
              refreshing={productQuery.isRefetching}
              onRefresh={() => void refresh()}
              tintColor={colors.primary}
            />
          ) : undefined
        }
      >
        <BrandHeader title={title} subtitle={subtitle} back={backTarget} />

        {banner ? (
          <Text
            accessibilityLiveRegion="polite"
            style={[
              styles.banner,
              {
                color: colors.accentForeground,
                backgroundColor: colors.accent,
                borderColor: colors.controlBorder,
              },
            ]}
          >
            {banner}
          </Text>
        ) : null}

        {!fetchedProduct && mode === "existing" && productQuery.isFetching ? (
          <Text
            accessibilityLiveRegion="polite"
            style={[styles.helper, { color: colors.mutedForeground }]}
          >
            جارٍ تحديث بيانات المنتج…
          </Text>
        ) : null}

        <Panel>
          <View style={styles.pillRow}>
            <StatusPill
              label={
                activeEdit
                  ? draftStatusLabel(displayedStatus)
                  : productStatusLabel(displayedStatus)
              }
              tone={
                displayedStatus === "active"
                  ? "green"
                  : displayedStatus === "archived"
                    ? "muted"
                    : "amber"
              }
            />
            <StatusPill
              label={
                displayedVerified && !activeEdit?.extractionSuggestionId
                  ? "معتمد"
                  : "غير معتمد"
              }
              tone={
                displayedVerified && !activeEdit?.extractionSuggestionId
                  ? "green"
                  : "amber"
              }
            />
            {activeEdit && workflow.isDirty ? (
              <StatusPill label="تعديلات غير محفوظة" tone="blue" />
            ) : null}
          </View>

          <View
            collapsable={false}
            ref={(node) => anchors.register("media", node)}
          >
            <ProductMediaGallery
              items={mergedMedia}
              editing={Boolean(activeEdit)}
              busy={workflow.busy}
              mediaUploading={workflow.mediaUploading}
              error={mediaError}
              onAdd={() => void workflow.addProductMedia()}
              onRemove={workflow.removeProductMedia}
              onMove={workflow.reorderProductMedia}
              onRefreshPreviews={
                mode === "existing"
                  ? () => void productQuery.refetch()
                  : undefined
              }
            />
          </View>
        </Panel>

        <ProductFactsPanel
          product={product}
          draft={viewDraft}
          editing={Boolean(activeEdit)}
          busy={workflow.busy}
          issueField={issueField}
          editorError={editorError}
          extractionDraft={Boolean(activeEdit?.extractionSuggestionId)}
          stockReserved={stockReserved}
          anchors={anchors}
          onUpdate={workflow.updateDraft}
          onEditField={enterEdit}
        />

        <ProductReadinessPanel
          product={product}
          draft={viewDraft}
          editing={Boolean(activeEdit)}
          mayWrite={mayWrite}
          busy={workflow.busy}
          baseline={workflow.baseline}
          baselineReserved={workflow.baselineReserved}
          stockReserved={stockReserved}
          verifiedAt={activeEdit ? activeEdit.verifiedAt : product?.verifiedAt}
          currentStatus={
            activeEdit
              ? activeEdit.currentStatus
              : (product?.status as EditorState["currentStatus"])
          }
          extractionDraft={Boolean(activeEdit?.extractionSuggestionId)}
          sourceContext={activeEdit?.sourceContext ?? []}
          importedFromPost={Boolean(activeEdit?.importedFromPost)}
          possibleDuplicate={Boolean(activeEdit?.extractionPossibleDuplicate)}
          overrideReason={activeEdit?.overrideReason ?? ""}
          issueField={issueField}
          editorError={editorError}
          changes={diffChanges}
          changedFacts={workflow.changedFacts}
          saveAction={saveAction}
          anchors={anchors}
          onEditField={enterEdit}
          onOverrideReason={workflow.updateOverrideReason}
          onPublish={startPublish}
          onVerify={
            product
              ? () => {
                  if (!verify.isPending) verify.mutate(product.id);
                }
              : undefined
          }
          verifying={verify.isPending}
        />

        <ProductPostTextPanel
          product={product}
          changes={activeEdit ? diffChanges : []}
          onCopy={copyPublicationText}
        />

        <ProductInventoryPanel
          product={product}
          draft={viewDraft}
          baseline={workflow.baseline}
          editing={Boolean(activeEdit)}
          busy={workflow.busy}
          stockReserved={stockReserved}
          issueField={issueField}
          editorError={editorError}
          movements={movements}
          movementsPending={movementsQuery.isPending}
          movementsError={movementsQuery.isError}
          movementsErrorValue={movementsQuery.error}
          anchors={anchors}
          onUpdate={workflow.updateDraft}
        />

        {product ? (
          <ProductHistoryPanels
            product={product}
            publications={publications}
            changes={changes}
            changesPending={changesQuery.isPending}
            changesError={changesQuery.isError}
            changesErrorValue={changesQuery.error}
            onOpenPermalink={openPermalink}
          />
        ) : null}
      </Page>

      {activeEdit ? (
        Platform.OS === "web" ? (
          saveBarContent
        ) : (
          <KeyboardStickyView offset={{ closed: 0, opened: 0 }}>
            {saveBarContent}
          </KeyboardStickyView>
        )
      ) : null}

      <ProductPublishDialog
        workflow={publishWorkflow}
        products={publishProducts}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  loading: { alignItems: "center", paddingVertical: 24 },
  helper: { fontSize: 12, lineHeight: 18, textAlign: "right" },
  pillRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  banner: {
    fontSize: 12,
    lineHeight: 19,
    fontWeight: "700",
    textAlign: "right",
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  saveBar: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    paddingHorizontal: 18,
  },
  saveBarInner: {
    width: "100%",
    maxWidth: 860,
    alignSelf: "center",
    gap: 8,
  },
  saveBarErrorRow: {
    flexDirection: "row",
    // The error and its jump-link are one sentence with a door in it; centring
    // the pair stops the 44pt target from pressing the text against the edge.
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  /*
   * 13/19, not 12/17: this bar carries the only text that says why saving is
   * blocked, and it was the smallest text on the screen.
   */
  saveBarError: {
    flex: 1,
    fontSize: 13,
    lineHeight: 19,
    fontWeight: "700",
    textAlign: "right",
  },
  saveBarLink: { fontSize: 13, fontWeight: "800", paddingVertical: 2 },
  saveBarHint: { fontSize: 13, lineHeight: 19, textAlign: "right" },
  /* 44pt: the jump-link lives in the sticky bar, under a thumb. */
  saveBarLinkTarget: {
    minHeight: 44,
    justifyContent: "center",
  },
  saveBarActions: { flexDirection: "row", gap: 8, alignItems: "center" },
  saveBarPrimary: { flex: 1 },
});
