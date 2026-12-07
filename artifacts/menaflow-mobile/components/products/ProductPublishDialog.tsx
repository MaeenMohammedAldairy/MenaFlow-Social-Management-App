import React from "react";
import { ProductMediaThumbnail } from "@/components/products/ProductCatalogTabs";
import { ProductPublishModal } from "@/components/products/ProductPublishModal";
import type { ProductPublishWorkflow } from "@/hooks/use-product-publish-workflow";
import type { CatalogProduct } from "@/lib/product-catalog-api";
import { formatUserErrorMessage } from "@/lib/user-error-message";

/**
 * Wires `useProductPublishWorkflow` to `ProductPublishModal` so the catalog and
 * `/product/[id]` share one dialog setup: the catalog passes its selection, and
 * product details passes the open product without leaving its own route.
 */
export function ProductPublishDialog({
  workflow,
  products,
}: {
  workflow: ProductPublishWorkflow;
  products: CatalogProduct[];
}) {
  const { accounts, publication, publishProducts, retryPublication } = workflow;
  return (
    <ProductPublishModal
      visible={workflow.visible}
      userId={workflow.userId}
      isPending={publishProducts.isPending}
      phase={workflow.phase}
      progress={publication.data ?? null}
      progressLoading={publication.isPending || publication.isRefetching}
      progressError={
        publication.isError
          ? formatUserErrorMessage(publication.error, "تعذر تحميل حالة النشر.")
          : null
      }
      retryPending={retryPublication.isPending}
      onRetryFailed={(jobIds) => retryPublication.mutate(jobIds)}
      // A generation or a reset still in flight would leave the queue reading
      // one text while the dialog shows another, so publishing waits for both
      // — but the dialog stays closable while they run.
      textActionsPending={workflow.textActionsPending}
      selectedProducts={products}
      connectedAccounts={workflow.connectedAccounts}
      accountsLoading={accounts.isPending}
      accountsError={accounts.isError ? accounts.error : null}
      onRetryAccounts={() => {
        void accounts.refetch();
      }}
      publishError={workflow.publishError || null}
      draftPostTexts={workflow.draftPostTexts}
      generatingPostTextId={workflow.generatingPostTextId}
      postTextError={workflow.postTextError}
      onChangePostText={workflow.changePostText}
      onGeneratePostText={workflow.generatePostText}
      onResetPostText={workflow.restoreAutoPostText}
      selectedTargetKeys={workflow.selectedTargetKeys}
      renderThumbnail={(media, label) => (
        <ProductMediaThumbnail uri={media.url} label={label} />
      )}
      onToggleTarget={workflow.toggleTarget}
      onStartPublication={() => void workflow.startPublication(products)}
      onClose={workflow.closeReview}
    />
  );
}
