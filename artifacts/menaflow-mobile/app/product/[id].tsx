/**
 * `/product/[id]` — the product workspace in view mode, switching to inline
 * edit in place (`?edit=1&field=…`) for owners/admins. Members get the same
 * screen read-only with copy/share.
 */
import React from "react";
import { useAuth } from "@clerk/expo";
import { ProductDetailScreen } from "@/components/products/ProductDetailScreen";
import { isLocalAuthDisabled } from "@/constants/auth";

export default function ProductDetailRoute() {
  if (isLocalAuthDisabled) {
    return <ProductDetailScreen userId={null} mode="existing" />;
  }
  return <AuthenticatedProductDetail />;
}

function AuthenticatedProductDetail() {
  const { userId } = useAuth();
  return <ProductDetailScreen userId={userId ?? null} mode="existing" />;
}
