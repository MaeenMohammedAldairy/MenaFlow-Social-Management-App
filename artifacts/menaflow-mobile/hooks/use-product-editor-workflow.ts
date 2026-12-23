import { extractionEditorPrice } from "@/lib/product-review-editor-price";
import { restoreReviewMedia } from "@/lib/product-review-editor-media";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pickAndUploadMedia } from "@/lib/media-library-upload";
import { confirmDiscardChanges } from "@/components/Ui";
import {
  createExtractionProductDraft,
  createCatalogProduct,
  updateCatalogProduct,
  type CatalogProduct,
  type ProductInput,
  type ProductExtractionSuggestion,
} from "@/lib/product-catalog-api";
import { normalizeArabicDigits } from "@/lib/formatting";
import { formatUserErrorMessage } from "@/lib/user-error-message";
import {
  PRODUCT_MEDIA_LIMIT,
  changedDraftFacts,
  moveDraftMedia,
  normalizeMoneyForSave,
  productDraftIssues,
  productDraftStorageKey,
  reconcileDraftPreviews,
  resolveProductSaveAction,
  withoutUntouchedStock,
  type MediaPreviewItem,
  type ProductEditField,
  type ProductEditorSeed,
  type ProductStatusValue,
} from "@/lib/product-editor";

export type ProductDraft = ProductInput;

export type EditorState = Omit<ProductEditorSeed, "value" | "mediaPreviews"> & {
  id: string | null;
  value: ProductDraft;
  mediaPreviews: CatalogProduct["mediaPreviews"];
  /** Separates a manual new draft from one opened via a handoff seed. */
  newScope?: string;
};

type BaselineMeta = {
  value: ProductDraft;
  stockReserved: number;
};

export const emptyDraft: ProductDraft = {
  sku: null,
  name: "",
  aliases: [],
  description: "",
  price: null,
  currency: null,
  costPrice: null,
  priceNorth: null,
  currencyNorth: null,
  priceSouth: null,
  currencySouth: null,

  category: null,
  supplierId: null,
  availability: "unknown",
  status: "draft",
  mediaUrls: [],
  inventoryTracked: false,
  stockOnHand: 0,
  lowStockThreshold: 0,
  inventoryReason: "",
};

export function normalizeProductPriceInput(
  price: string | null,
): string | null {
  if (price === null) return null;
  const normalizedPrice = normalizeArabicDigits(price).replace(/[٬,]/g, "");
  const [integer, fraction] = normalizedPrice.split(".");
  const normalizedFraction = fraction?.replace(/0+$/, "");
  return normalizedFraction
    ? `${integer}.${normalizedFraction}`
    : (integer ?? null);
}

export function draftFromProduct(product: CatalogProduct): ProductDraft {
  return {
    sku: product.sku,
    name: product.name,
    aliases: [...product.aliases],
    description: product.description,
    price: normalizeProductPriceInput(product.price),
    currency: product.currency,
    costPrice: normalizeProductPriceInput(product.costPrice),
    priceNorth: normalizeProductPriceInput(product.priceNorth ?? null),
    currencyNorth: product.currencyNorth ?? null,
    priceSouth: normalizeProductPriceInput(product.priceSouth ?? null),
    currencySouth: product.currencySouth ?? null,

    category: product.category,
    supplierId: product.supplierId,
    availability: product.availability,
    status: product.status,
    mediaUrls: [...product.mediaUrls],
    inventoryTracked: product.inventoryTracked,
    stockOnHand: product.stockOnHand,
    lowStockThreshold: product.lowStockThreshold,
    inventoryReason: "",
  };
}

/** Full editor seed for an existing product, including stock reservation and verification state. */
export function editorStateFromProduct(
  product: CatalogProduct,
  extra: Partial<EditorState> = {},
): EditorState {
  return {
    id: product.id,
    value: draftFromProduct(product),
    mediaPreviews: [...product.mediaPreviews],
    stockReserved: product.stockReserved ?? 0,
    verifiedAt: product.verifiedAt ?? null,
    currentStatus: product.status as ProductStatusValue,
    ...extra,
  };
}

export function draftFromExtraction(
  suggestion: ProductExtractionSuggestion,
): ProductDraft {
  const { extractedData } = suggestion;
  return {
    sku: extractedData.sku,
    name: extractedData.name ?? "",
    aliases: [...extractedData.aliases],
    description: extractedData.description ?? "",
    ...extractionEditorPrice(extractedData),
    category: suggestion.category ?? null,
    supplierId: suggestion.supplierId ?? suggestion.supplier?.id ?? null,
    availability: extractedData.availability ?? "unknown",
    status: "draft",
    mediaUrls: [],
    inventoryTracked: false,
    stockOnHand: 0,
    lowStockThreshold: 0,
    inventoryReason: "",
  };
}

function editorSnapshot(state: EditorState): string {
  // Signed preview URLs change on refetch; only what the merchant can save
  // belongs in the dirty check. Media add/remove/reorder already lives in
  // `value.mediaUrls`.
  return JSON.stringify({
    value: state.value,
    overrideReason: state.overrideReason ?? "",
  });
}

function hasStockQuantityChange(
  value: ProductDraft,
  baseline: BaselineMeta | null,
): boolean {
  if (!value.inventoryTracked) return false;
  const next = value.stockOnHand ?? 0;
  if (!baseline?.value.inventoryTracked) return next > 0;
  return next !== (baseline.value.stockOnHand ?? 0);
}

function normalizedDraftForSave(
  value: ProductDraft,
  baseline: BaselineMeta | null,
): ProductDraft {
  // An untouched quantity is omitted so the server keeps its current count
  // (orders may have moved it since this editor loaded).
  return withoutUntouchedStock(
    {
      ...value,
      price: value.price?.trim() ? normalizeMoneyForSave(value.price) : null,
      costPrice: value.costPrice?.trim()
        ? normalizeMoneyForSave(value.costPrice)
        : null,
      // Regional pairs travel together (strict plan Phase 5): undefined
      // keeps the server value on older autosaved drafts; blank clears.
      priceNorth:
        value.priceNorth === undefined
          ? undefined
          : value.priceNorth?.trim()
            ? normalizeMoneyForSave(value.priceNorth)
            : null,
      currencyNorth:
        value.currencyNorth === undefined
          ? undefined
          : value.currencyNorth?.trim()
            ? value.currencyNorth.trim()
            : null,
      priceSouth:
        value.priceSouth === undefined
          ? undefined
          : value.priceSouth?.trim()
            ? normalizeMoneyForSave(value.priceSouth)
            : null,
      currencySouth:
        value.currencySouth === undefined
          ? undefined
          : value.currencySouth?.trim()
            ? value.currencySouth.trim()
            : null,

      // Undefined keeps the server value (an older autosaved draft that
      // predates these fields); an explicit null/blank clears it.
      category:
        value.category === undefined
          ? undefined
          : value.category?.trim()
            ? value.category.trim()
            : null,
      supplierId:
        value.supplierId === undefined
          ? undefined
          : value.supplierId?.trim()
            ? value.supplierId.trim()
            : null,
      inventoryReason: hasStockQuantityChange(value, baseline)
        ? (value.inventoryReason ?? "")
        : "",
    },
    baseline?.value ?? null,
  );
}

export function useProductEditorWorkflow({
  userId,
  workspaceId,
  onSaved,
}: {
  userId: string | null;
  workspaceId: string | null;
  onSaved?: (product: CatalogProduct, previous: EditorState) => void;
}) {
  const queryClient = useQueryClient();
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [editorBaseline, setEditorBaseline] = useState<string | null>(null);
  const [baselineMeta, setBaselineMeta] = useState<BaselineMeta | null>(null);
  const [editorError, setEditorError] = useState("");
  const [issueField, setIssueField] = useState<ProductEditField | null>(null);
  const [mediaUploading, setMediaUploading] = useState(false);
  const [autosavedAt, setAutosavedAt] = useState<string | null>(null);

  const userKey = userId ?? "local";
  const onSavedRef = useRef(onSaved);
  useEffect(() => {
    onSavedRef.current = onSaved;
  }, [onSaved]);

  const storageKeyFor = useCallback(
    (state: EditorState) =>
      productDraftStorageKey({
        userId,
        workspaceId,
        productId: state.id,
        extractionSuggestionId: state.extractionSuggestionId,
        newScope: state.newScope,
      }),
    [userId, workspaceId],
  );
  const activeStorageKeyRef = useRef<string | null>(null);

  const clearDraft = useCallback(
    (state: EditorState) => {
      void AsyncStorage.removeItem(storageKeyFor(state)).catch(() => undefined);
    },
    [storageKeyFor],
  );

  const openEditor = useCallback(
    (seed: EditorState) => {
      const next: EditorState = {
        ...seed,
        stockReserved: seed.stockReserved ?? 0,
      };
      const storageKey = storageKeyFor(next);
      activeStorageKeyRef.current = storageKey;
      setEditorBaseline(editorSnapshot(next));
      setBaselineMeta(
        next.id
          ? { value: next.value, stockReserved: next.stockReserved ?? 0 }
          : null,
      );
      setEditor(next);
      setEditorError("");
      setIssueField(null);
      setAutosavedAt(null);
      // An unsaved draft survives a reload or an accidental close, scoped to
      // this user + workspace + product (or this creation seed).
      void AsyncStorage.getItem(storageKey)
        .then((stored) => {
          if (!stored || activeStorageKeyRef.current !== storageKey) return;
          const parsed = JSON.parse(stored) as Partial<EditorState> & {
            reviewMediaVersion?: number;
          };
          if (!parsed.value || typeof parsed.value.name !== "string") return;
          setEditor((current) => {
            if (!current || storageKeyFor(current) !== storageKey)
              return current;
            const savedPreviews = parsed.mediaPreviews ?? [];
            const savedIds = parsed.value?.mediaUrls ?? current.value.mediaUrls;
            const restoredMedia = current.extractionSuggestionId
              ? restoreReviewMedia(
                  current.value.mediaUrls,
                  current.mediaPreviews,
                  savedIds,
                  savedPreviews,
                  parsed.reviewMediaVersion,
                )
              : {
                  ids: savedIds,
                  // Server previews carry fresh signed URLs; device-only uploads
                  // from the local draft stay for ids the server has not saved.
                  previews: reconcileDraftPreviews(
                    savedIds,
                    savedPreviews,
                    current.mediaPreviews,
                  ),
                };
            return {
              ...current,
              value: {
                ...current.value,
                ...parsed.value,
                mediaUrls: restoredMedia.ids,
              },
              mediaPreviews: restoredMedia.previews,
              overrideReason: parsed.overrideReason ?? current.overrideReason,
            };
          });
          setAutosavedAt(
            "استُعيدت مسودة محفوظة على هذا الجهاز فقط؛ احفظها لاعتمادها في الكتالوج.",
          );
        })
        .catch(() => {
          // A corrupt or unavailable local draft must not block the editor.
        });
    },
    [storageKeyFor],
  );

  const isDirty = Boolean(
    editor &&
    editorBaseline !== null &&
    editorBaseline !== editorSnapshot(editor),
  );

  const save = useMutation({
    mutationFn: ({ state, verify }: { state: EditorState; verify: boolean }) =>
      // `verify` comes from `resolveProductSaveAction`: only an explicit
      // verification save seals facts, never a stock/threshold-only edit.
      state.id
        ? updateCatalogProduct({
            id: state.id,
            product: state.value,
            verify,
          })
        : state.extractionSuggestionId
          ? createExtractionProductDraft(
              state.extractionSuggestionId,
              state.value,
              state.overrideReason,
            )
          : createCatalogProduct(state.value, state.importedMetaPost, {
              verify,
            }),
  });
  const closeEditor = useCallback((clearLocalDraft = true) => {
    const key = activeStorageKeyRef.current;
    if (clearLocalDraft && key) {
      void AsyncStorage.removeItem(key).catch(() => undefined);
    }
    activeStorageKeyRef.current = null;
    setEditor(null);
    setEditorBaseline(null);
    setBaselineMeta(null);
    setEditorError("");
    setIssueField(null);
    setAutosavedAt(null);
  }, []);

  const requestEditorDiscard = (onDiscarded: () => void) => {
    if (!editor || save.isPending || mediaUploading) return;
    if (!isDirty) {
      closeEditor();
      onDiscarded();
      return;
    }
    confirmDiscardChanges(() => {
      closeEditor();
      onDiscarded();
    });
  };

  const activeStorageKey = editor ? storageKeyFor(editor) : null;
  useEffect(() => {
    if (!editor || !activeStorageKey) return;
    if (editorBaseline === editorSnapshot(editor)) return;
    const timeout = setTimeout(() => {
      const payload = JSON.stringify({
        value: editor.value,
        mediaPreviews: editor.mediaPreviews,
        overrideReason: editor.overrideReason ?? "",
        reviewMediaVersion: 1,
      });
      void AsyncStorage.setItem(activeStorageKey, payload)
        .then(() => setAutosavedAt("حُفظت التعديلات كمسودة على هذا الجهاز فقط."))
        .catch(() => {
          // Local autosave is best-effort; the product saves on the server.
        });
    }, 600);
    return () => clearTimeout(timeout);
  }, [editor, editorBaseline, activeStorageKey]);

  const updateDraft = (changes: Partial<ProductDraft>) => {
    setEditorError("");
    const changedKeys = Object.keys(changes) as Array<keyof ProductDraft>;
    setIssueField((current) =>
      current && changedKeys.includes(current as keyof ProductDraft)
        ? null
        : current,
    );
    setEditor((current) => {
      if (!current) return current;
      const nextValue = { ...current.value, ...changes };
      // Removing the sale price makes a stored unit cost unsaveable; clearing
      // both keeps one action from leaving a hidden validation error behind.
      if (changes.price === null && nextValue.costPrice) {
        nextValue.costPrice = null;
      }
      // Reverting the quantity (or disabling tracking) retires a reason typed
      // for a movement that will no longer happen, so it cannot keep the form
      // dirty on its own.
      if (
        (changes.stockOnHand !== undefined ||
          changes.inventoryTracked !== undefined) &&
        nextValue.inventoryReason &&
        !hasStockQuantityChange(nextValue, current.id ? baselineMeta : null)
      ) {
        nextValue.inventoryReason = "";
      }
      return { ...current, value: nextValue };
    });
  };

  const updateOverrideReason = (overrideReason: string) => {
    setEditorError("");
    setIssueField((current) => (current === "overrideReason" ? null : current));
    setEditor((current) =>
      current ? { ...current, overrideReason } : current,
    );
  };

  const applyMediaOrder = (
    mediaIds: string[],
    current: EditorState,
  ): EditorState => ({
    ...current,
    value: { ...current.value, mediaUrls: mediaIds },
    mediaPreviews: reconcileDraftPreviews(mediaIds, current.mediaPreviews),
  });

  const removeProductMedia = (mediaId: string) => {
    setEditorError("");
    setIssueField((current) => (current === "media" ? null : current));
    setEditor((current) =>
      current
        ? applyMediaOrder(
            current.value.mediaUrls.filter((id) => id !== mediaId),
            current,
          )
        : current,
    );
  };

  const reorderProductMedia = (
    mediaId: string,
    target: "main" | "earlier" | "later",
  ) => {
    setEditorError("");
    setEditor((current) =>
      current
        ? applyMediaOrder(
            moveDraftMedia(current.value.mediaUrls, mediaId, target),
            current,
          )
        : current,
    );
  };

  const refreshEditorPreviews = useCallback(
    (refreshed: readonly MediaPreviewItem[]) => {
      setEditor((current) =>
        current
          ? {
              ...current,
              mediaPreviews: reconcileDraftPreviews(
                current.value.mediaUrls,
                current.mediaPreviews,
                refreshed,
              ),
            }
          : current,
      );
    },
    [],
  );

  const addProductMedia = async () => {
    if (!editor || mediaUploading || save.isPending) return;
    setEditorError("");
    setMediaUploading(true);
    try {
      const result = await pickAndUploadMedia({
        currentCount: editor.value.mediaUrls.length,
        maxItems: PRODUCT_MEDIA_LIMIT,
        onUploaded: ({ id, preview }) => {
          setIssueField((current) => (current === "media" ? null : current));
          setEditor((current) =>
            current
              ? {
                  ...current,
                  value: {
                    ...current.value,
                    mediaUrls: [...current.value.mediaUrls, id],
                  },
                  mediaPreviews: [...current.mediaPreviews, preview],
                }
              : current,
          );
        },
      });
      if (result.errors.length) setEditorError(result.errors.join(" "));
    } catch (cause) {
      setEditorError(
        formatUserErrorMessage(cause, "تعذّر رفع الوسائط المحددة."),
      );
    } finally {
      setMediaUploading(false);
    }
  };

  const updateCaches = (
    savedProduct: CatalogProduct,
    previous: EditorState,
  ) => {
    const mergeWithPrevious = (
      item: CatalogProduct | undefined,
    ): CatalogProduct =>
      ({
        ...item,
        ...savedProduct,
        // Write responses omit `publicationHistory`; keep it until the detail
        // or list refetch below returns it.
        publicationHistory:
          savedProduct.publicationHistory ?? item?.publicationHistory,
      }) as CatalogProduct;

    const detailKey = [
      "catalog-product",
      userKey,
      workspaceId,
      savedProduct.id,
    ] as const;
    queryClient.setQueryData<CatalogProduct>(detailKey, (item) =>
      mergeWithPrevious(item),
    );

    // Keep every cached catalog tab consistent immediately (insert a new
    // product where it belongs, move one whose status changed), then
    // invalidate the prefix so the server remains the authority.
    const matchesTab = (tab: unknown, product: CatalogProduct): boolean => {
      if (tab === "archived") return product.status === "archived";
      if (product.status === "archived") return false;
      if (tab === "drafts") return product.status === "draft";
      if (tab === "active") return product.status === "active";
      return true;
    };
    for (const [key, data] of queryClient.getQueriesData<CatalogProduct[]>({
      queryKey: ["product-catalog", userKey],
    })) {
      if (!Array.isArray(data)) continue;
      const parts = key as readonly unknown[];
      // Catalog screen keys are [.., user, tab, workspaceId]; legacy dashboard
      // keys stop after the user segment and are refreshed on workspace switch.
      if (parts.length >= 4 && (parts[3] ?? null) !== workspaceId) continue;
      const tab = parts.length >= 4 ? parts[2] : "all";
      const exists = data.some((item) => item.id === savedProduct.id);
      const belongs = matchesTab(tab, savedProduct);
      let next = data;
      if (exists && belongs) {
        next = data.map((item) =>
          item.id === savedProduct.id ? mergeWithPrevious(item) : item,
        );
      } else if (exists && !belongs) {
        next = data.filter((item) => item.id !== savedProduct.id);
      } else if (!exists && belongs && !previous.id) {
        next = [mergeWithPrevious(undefined), ...data];
      }
      queryClient.setQueryData<CatalogProduct[]>(key, next);
    }

    const invalidations: Array<readonly unknown[]> = [
      ["product-catalog", userKey],
      detailKey,
      ["product-changes", userKey, workspaceId, savedProduct.id],
      ["product-movements", userKey, workspaceId, savedProduct.id],
      ["product-post-candidates", userKey],
      ["product-review-badge", userKey],
      ["whatsapp-product-extractions", userKey],
      ["product-change-proposals", userKey],
    ];
    for (const queryKey of invalidations) {
      void queryClient.invalidateQueries({ queryKey });
    }
  };

  const saveProduct = async (): Promise<CatalogProduct | null> => {
    if (!editor || save.isPending || mediaUploading) return null;
    const issues = productDraftIssues(editor.value, {
      stockReserved: editor.stockReserved ?? 0,
      possibleDuplicate: editor.extractionPossibleDuplicate,
      overrideReason: editor.overrideReason,
    });
    if (issues.length) {
      setEditorError(issues[0]!.message);
      setIssueField(issues[0]!.field);
      return null;
    }
    const changedFacts = changedDraftFacts(
      editor.id && baselineMeta ? baselineMeta : null,
      editor.value,
      editor.stockReserved ?? 0,
    );
    const action = resolveProductSaveAction({
      isNew: !editor.id,
      extractionDraft: Boolean(editor.extractionSuggestionId),
      draft: editor.value,
      verifiedAt: editor.verifiedAt,
      currentStatus: editor.currentStatus,
      changedFacts,
    });
    const submitting: EditorState = {
      ...editor,
      value: normalizedDraftForSave(
        editor.value,
        editor.id ? baselineMeta : null,
      ),
    };
    setEditorError("");
    setIssueField(null);
    try {
      const savedProduct = await save.mutateAsync({
        state: submitting,
        verify: action.verify,
      });
      clearDraft(editor);
      const nextState = editorStateFromProduct(savedProduct);
      activeStorageKeyRef.current = storageKeyFor(nextState);
      setEditor(nextState);
      setEditorBaseline(editorSnapshot(nextState));
      setBaselineMeta({
        value: nextState.value,
        stockReserved: nextState.stockReserved ?? 0,
      });
      setAutosavedAt(null);
      updateCaches(savedProduct, editor);
      onSavedRef.current?.(savedProduct, editor);
      return savedProduct;
    } catch (cause) {
      setEditorError(formatUserErrorMessage(cause, "تعذّر حفظ المنتج."));
      return null;
    }
  };

  const derived = useMemo(() => {
    if (!editor) {
      return { changedFacts: [], saveAction: null };
    }
    const changedFacts = changedDraftFacts(
      editor.id && baselineMeta ? baselineMeta : null,
      editor.value,
      editor.stockReserved ?? 0,
    );
    return {
      changedFacts,
      saveAction: resolveProductSaveAction({
        isNew: !editor.id,
        extractionDraft: Boolean(editor.extractionSuggestionId),
        draft: editor.value,
        verifiedAt: editor.verifiedAt,
        currentStatus: editor.currentStatus,
        changedFacts,
      }),
    };
  }, [editor, baselineMeta]);

  return {
    editor,
    baseline: editor?.id ? (baselineMeta?.value ?? null) : null,
    baselineReserved: baselineMeta?.stockReserved ?? editor?.stockReserved ?? 0,
    isDirty,
    busy: save.isPending || mediaUploading,
    autosavedAt,
    editorError,
    setEditorError,
    issueField,
    setIssueField,
    save,
    mediaUploading,
    changedFacts: derived.changedFacts,
    saveAction: derived.saveAction,
    openEditor,
    closeEditor,
    requestEditorDiscard,
    updateDraft,
    updateOverrideReason,
    removeProductMedia,
    reorderProductMedia,
    refreshEditorPreviews,
    addProductMedia,
    saveProduct,
  };
}
