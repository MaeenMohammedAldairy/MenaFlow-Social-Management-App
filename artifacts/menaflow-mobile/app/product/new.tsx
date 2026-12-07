/**
 * `/product/new` — creation inside the same product workspace as `/product/[id]`.
 * Pre-filled entries (WhatsApp extraction, Meta scan, import) arrive via
 * `?seed=<token>` from `stageProductEditorSeed`; after the first save this route
 * replaces itself with `/product/[id]`.
 */
import React from "react";
import { useAuth } from "@clerk/expo";
import { ProductDetailScreen } from "@/components/products/ProductDetailScreen";
import { isLocalAuthDisabled } from "@/constants/auth";

export default function ProductCreateRoute() {
  if (isLocalAuthDisabled) {
    return <ProductDetailScreen userId={null} mode="create" />;
  }
  return <AuthenticatedProductCreate />;
}

function AuthenticatedProductCreate() {
  const { userId } = useAuth();
  return <ProductDetailScreen userId={userId ?? null} mode="create" />;
}
