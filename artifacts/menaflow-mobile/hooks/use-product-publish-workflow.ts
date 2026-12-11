import { useCallback, useEffect, useRef, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { randomUUID } from "expo-crypto";
import { useIsFocused } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getGetSocialConnectionsQueryKey,
  getSocialConnections,
} from "@workspace/api-client-react";
import { isLocalAuthDisabled } from "@/constants/auth";
import { parseLastPublication, publicationPollInterval } from "@/lib/catalog-card";
import {
  generateProductPostText,
  getProductPublicationJobs,
  publishableAccountsFrom,
  publishCatalogProducts,
  retryProductPublicationJobs,
  setProductPostText,
  type CatalogProduct,
  type ProductPostTone,
} from "@/lib/product-catalog-api";
import { formatUserErrorMessage } from "@/lib/user-error-message";

/**
 * State, queries, and mutations behind `ProductPublishModal`, shared by the
 * catalog (a selection of products) and `/product/[id]` (that product in place,
 * without routing back to the catalog to reach the dialog).
 *
 * Text writes and settled publication jobs invalidate the product detail and
 * change-history queries as well as the catalog list, so a merchant publishing
 * from `/product/[id]` sees the updated caption and history on that screen.
 */
export function useProductPublishWorkflow({
  userId,
  workspaceId,
  scopeReady,
  restoreLastPublication = false,
  onError,
  onPublished,
  onClose,
}: {
  userId: string | null;
  workspaceId: string | null;
  scopeReady: boolean;
  /** The catalog restores the last batch for its inline status panel. */
  restoreLastPublication?: boolean;
  /** Mirrors an error outside the dialog (the catalog's status panel). */
  onError?: (message: string) => void;
  /** The queue accepted a batch (the catalog leaves selection mode). */
  onPublished?: () => void;
  /** `published` tells the caller whether the batch consumed its selection. */
  onClose?: (outcome: { published: boolean }) => void;
}) {
  const queryClient = useQueryClient();
  const isFocused = useIsFocused();
  const userKey = userId ?? "local";
  const canQuery = scopeReady && (isLocalAuthDisabled || Boolean(userId));

  const callbacksRef = useRef({ onError, onPublished, onClose });
  useEffect(() => {
    callbacksRef.current = { onError, onPublished, onClose };
  }, [onError, onPublished, onClose]);

  const [visible, setVisible] = useState(false);
  // Kept apart from the host screen's error: that one renders on the body,
  // which the dialog covers. A refusal (in-flight duplicate, quota) landed
  // there and the merchant saw a button that stopped and then did nothing.
  const [publishError, setPublishError] = useState("");
  // Text edits made inside the dialog, by product id. Absent means «whatever the
  // server already has»; only products present here can be dirty.
  const [draftPostTexts, setDraftPostTexts] = useState<Record<string, string>>(
    {},
  );
  const [generatingPostTextId, setGeneratingPostTextId] = useState<
    string | null
  >(null);
  const [postTextError, setPostTextError] = useState<{
    productId: string;
    message: string;
  } | null>(null);
  const [selectedTargetKeys, setSelectedTargetKeys] = useState<Set<string>>(
    new Set(),
  );
  const [requestKey, setRequestKey] = useState<string | null>(null);
  const [pendingRequestKey, setPendingRequestKey] = useState<string | null>(
    null,
  );
  // The dialog has two faces: review, then the queue it started. The phase is
  // explicit state rather than «a snapshot exists», because the snapshot of the
  // previous batch outlives it and would reopen the dialog on the wrong face.
  const [phase, setPhase] = useState<"review" | "progress">("review");
  const [publishedInDialog, setPublishedInDialog] = useState(false);

  const invalidateProductReads = useCallback(
    async (productIds?: readonly string[]) => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: ["product-catalog", userKey],
        }),
        queryClient.invalidateQueries({
          queryKey: ["catalog-product", userKey, workspaceId],
        }),
        ...(productIds?.length
          ? productIds.map((productId) =>
              queryClient.invalidateQueries({
                queryKey: ["product-changes", userKey, workspaceId, productId],
              }),
            )
          : [
              queryClient.invalidateQueries({
                queryKey: ["product-changes", userKey, workspaceId],
              }),
            ]),
      ]);
    },
    [queryClient, userKey, workspaceId],
  );

  // Same endpoint and same cache entry as the catalog's scan connections:
  // `select` flattens `/social/connections` into the list the dialog selects
  // from instead of issuing a second request under a dialog-only key.
  const accounts = useQuery({
    queryKey: [...getGetSocialConnectionsQueryKey(), userKey] as const,
    queryFn: getSocialConnections,
    select: publishableAccountsFrom,
    enabled: isFocused && canQuery && visible,
    retry: false,
  });
  const publication = useQuery({
    queryKey: ["product-publication-jobs", userKey, requestKey],
    queryFn: () => getProductPublicationJobs(requestKey!),
    enabled: isFocused && canQuery && Boolean(requestKey),
    retry: false,
    refetchInterval: (query) => publicationPollInterval(query.state.data),
  });
  const publicationSettled = Boolean(
    requestKey && publication.data && publication.data.summary.inProgress === 0,
  );
  const publicationUpdatedAt = publication.dataUpdatedAt;
  const settledJobs = publicationSettled ? publication.data?.jobs : undefined;
  const invalidatedSnapshotRef = useRef<number | null>(null);
  useEffect(() => {
    if (!publicationSettled) return;
    // Invalidate once per settled poll snapshot so identical background
    // refetches do not trigger an invalidate -> refetch loop.
    if (invalidatedSnapshotRef.current === publicationUpdatedAt) return;
    invalidatedSnapshotRef.current = publicationUpdatedAt;
    const productIds = [
      ...new Set((settledJobs ?? []).map((job) => job.productId)),
    ];
    void invalidateProductReads(productIds);
  }, [
    publicationSettled,
    publicationUpdatedAt,
    settledJobs,
    invalidateProductReads,
  ]);

  // The batch that was in flight when the app closed is not lost: the request
  // key is remembered locally, so the catalog status panel comes back on the
  // next launch instead of vanishing with the process. A key older than 45 days
  // is dropped, allowing quota-paused jobs to survive a monthly reset.
  const lastPublicationStorageKey = `menaflow.last-publication:${userKey}`;
  useEffect(() => {
    if (!restoreLastPublication) return;
    let cancelled = false;
    void AsyncStorage.getItem(lastPublicationStorageKey)
      .then((raw) => {
        if (cancelled || !raw) return;
        const remembered = parseLastPublication(raw, Date.now());
        if (!remembered) {
          void AsyncStorage.removeItem(lastPublicationStorageKey).catch(
            () => undefined,
          );
          return;
        }
        // A batch published in this session wins over the remembered one.
        setRequestKey((current) => current ?? remembered.requestKey);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [lastPublicationStorageKey, restoreLastPublication]);

  const publishProducts = useMutation({
    mutationFn: publishCatalogProducts,
    onSuccess: async (result) => {
      setRequestKey(result.requestKey);
      setPendingRequestKey(null);
      setPublishError("");
      setDraftPostTexts({});
      setPostTextError(null);
      callbacksRef.current.onPublished?.();
      // The dialog stays open and shows the queue it just filled: closing on the
      // 202 left the merchant with a toast and a status panel somewhere below.
      setPhase("progress");
      setPublishedInDialog(true);
      void AsyncStorage.setItem(
        lastPublicationStorageKey,
        JSON.stringify({
          requestKey: result.requestKey,
          at: new Date().toISOString(),
        }),
      ).catch(() => undefined);
      await queryClient.invalidateQueries({
        queryKey: ["product-publication-jobs", userKey],
      });
    },
    onError: (cause) => {
      setPublishError(formatUserErrorMessage(cause, "تعذر بدء النشر."));
    },
  });

  const retryPublication = useMutation({
    mutationFn: retryProductPublicationJobs,
    // The same failure can be triggered from the dialog and from the catalog
    // panel, and the dialog covers the panel: a message only the panel shows
    // is a message the merchant never reads.
    onMutate: () => setPublishError(""),
    onSuccess: async () => {
      if (requestKey) {
        await queryClient.invalidateQueries({
          queryKey: ["product-publication-jobs", userKey, requestKey],
        });
      }
    },
    onError: (cause) => {
      const message = formatUserErrorMessage(
        cause,
        "تعذرت إعادة محاولة النشر.",
      );
      callbacksRef.current.onError?.(message);
      setPublishError(message);
    },
  });

  const generatePostTextFor = useMutation({
    mutationFn: generateProductPostText,
    onMutate: (input) => {
      setGeneratingPostTextId(input.productId);
      setPostTextError(null);
    },
    onSuccess: async (result, input) => {
      setDraftPostTexts((current) => ({
        ...current,
        [input.productId]: result.text,
      }));
      // The server already stored it; refresh so `publicationText` stops
      // differing from the draft and the next publish does not re-save it.
      await invalidateProductReads([input.productId]);
    },
    onError: (cause, input) => {
      setPostTextError({
        productId: input.productId,
        message: formatUserErrorMessage(cause, "تعذّر توليد النص الآن."),
      });
    },
    onSettled: () => setGeneratingPostTextId(null),
  });

  const resetPostText = useMutation({
    mutationFn: (productId: string) => setProductPostText(productId, null),
    onSuccess: async (_result, productId) => {
      setDraftPostTexts((current) => {
        const next = { ...current };
        delete next[productId];
        return next;
      });
      setPostTextError(null);
      await invalidateProductReads([productId]);
    },
    onError: (cause) => {
      setPublishError(
        formatUserErrorMessage(cause, "تعذّرت استعادة النص التلقائي."),
      );
    },
  });

  const connectedAccounts = accounts.data ?? [];
  const selectedTargets = connectedAccounts.filter(
    (account) =>
      account.authorizationStatus === "ready" &&
      selectedTargetKeys.has(`${account.channel}:${account.accountId}`),
  );

  // The chosen accounts survive closing the review: wiping them made a
  // merchant who backed out to fix one product re-pick them all. A successful
  // publish clears them on close.
  const openReview = useCallback(() => {
    setPhase("review");
    setPublishedInDialog(false);
    setPendingRequestKey(randomUUID());
    setDraftPostTexts({});
    setPostTextError(null);
    setPublishError("");
    setVisible(true);
  }, []);

  const closeReview = useCallback(() => {
    setVisible(false);
    setPhase("review");
    // Only a batch that actually reached the queue consumes the selection:
    // backing out of the review must leave it intact for the next open.
    if (publishedInDialog) {
      setSelectedTargetKeys(new Set());
    }
    setPublishedInDialog(false);
    setPublishError("");
    setDraftPostTexts({});
    setPostTextError(null);
    callbacksRef.current.onClose?.({ published: publishedInDialog });
  }, [publishedInDialog]);

  const changePostText = useCallback((productId: string, text: string) => {
    setDraftPostTexts((current) => ({ ...current, [productId]: text }));
    setPostTextError((current) =>
      current?.productId === productId ? null : current,
    );
  }, []);

  const toggleTarget = useCallback((key: string) => {
    setSelectedTargetKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const generatePostText = (product: CatalogProduct, tone: ProductPostTone) => {
    if (generatingPostTextId) return;
    generatePostTextFor.mutate({
      productId: product.id,
      channels: selectedTargets.map((target) => target.channel),
      tone,
    });
  };

  const restoreAutoPostText = (productId: string) => {
    if (generatingPostTextId) return;
    resetPostText.mutate(productId);
  };

  const startPublication = async (selectedProducts: CatalogProduct[]) => {
    if (selectedTargets.length === 0 || selectedProducts.length === 0) return;
    setPublishError("");
    if (selectedProducts.some((product) => product.publicationBlocked)) {
      // The dialog names the product and what it lacks; this guard only exists so
      // the button can never be silently dead if the two ever disagree.
      setPublishError(
        "منتج محدد تنقصه بيانات مطلوبة للنشر. أكملها ثم أعد المحاولة.",
      );
      return;
    }
    // Save every edited text before queueing: the queue reads the product row,
    // so an unsaved edit would publish yesterday's wording while the screen
    // showed the new one.
    const edited = selectedProducts
      .map((product) => ({ product, text: draftPostTexts[product.id] }))
      .filter(
        (entry): entry is { product: CatalogProduct; text: string } =>
          typeof entry.text === "string" &&
          entry.text.trim() !== entry.product.publicationText.trim(),
      );
    if (edited.length > 0) {
      try {
        for (const entry of edited) {
          await setProductPostText(entry.product.id, entry.text.trim());
        }
        void invalidateProductReads(edited.map((entry) => entry.product.id));
      } catch (cause) {
        setPublishError(formatUserErrorMessage(cause, "تعذّر حفظ نص المنشور."));
        return;
      }
    }

    const nextRequestKey = pendingRequestKey ?? randomUUID();
    setPendingRequestKey(nextRequestKey);
    publishProducts.mutate({
      requestKey: nextRequestKey,
      productIds: selectedProducts.map((product) => product.id),
      targets: selectedTargets.map(({ channel, accountId }) => ({
        channel,
        accountId,
      })),
    });
  };

  return {
    userId,
    visible,
    phase,
    publishError,
    draftPostTexts,
    generatingPostTextId,
    postTextError,
    selectedTargetKeys,
    requestKey,
    accounts,
    connectedAccounts,
    publication,
    publishProducts,
    retryPublication,
    textActionsPending:
      generatePostTextFor.isPending || resetPostText.isPending,
    openReview,
    closeReview,
    changePostText,
    toggleTarget,
    generatePostText,
    restoreAutoPostText,
    startPublication,
  };
}

export type ProductPublishWorkflow = ReturnType<
  typeof useProductPublishWorkflow
>;
