import React, { useDeferredValue, useMemo, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Pressable, View } from "react-native";
import { useIsFocused } from "expo-router";
import { ActionButton, Panel } from "@/components/Ui";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { useColors } from "@/hooks/useColors";
import { isLocalAuthDisabled } from "@/constants/auth";
import { getProductCandidates } from "@/lib/product-catalog-api";
import { formatUserErrorMessage } from "@/lib/user-error-message";
import { useWorkspace } from "@/context/WorkspaceContext";
import { ProductRefreshNotice } from "@/components/products/ProductExtractionReviewParts";
import { Field } from "@/components/products/ProductFormFields";
import { ProductPostCandidateCard } from "@/components/products/ProductPostCandidateCard";
import { styles } from "@/components/products/product-catalog-styles";

export function ProductCandidatePostsPanel({
  visible,
  userId,
  importing,
  pendingPostId,
  onImport,
}: {
  visible: boolean;
  userId: string | null;
  importing: boolean;
  pendingPostId: string | null;
  onImport: (postId: string) => void;
}) {
  const colors = useColors();
  const isFocused = useIsFocused();
  const { activeWorkspaceId, scopeReady } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search.trim());
  const query = useInfiniteQuery({
    queryKey: [
      "product-post-candidates",
      userId ?? "local",
      activeWorkspaceId,
      deferredSearch,
    ],
    queryFn: ({ pageParam }) => getProductCandidates(pageParam, deferredSearch),
    initialPageParam: 0,
    getNextPageParam: (page) => page.nextOffset ?? undefined,
    enabled:
      visible &&
      isFocused &&
      open &&
      scopeReady &&
      (isLocalAuthDisabled || Boolean(userId)),
    retry: false,
    refetchInterval: 45 * 60_000,
  });
  const posts = useMemo(
    () => query.data?.pages.flatMap((page) => page.candidates) ?? [],
    [query.data],
  );

  if (!visible) return null;

  return (
    <View style={styles.section}>
      <Panel style={styles.scanPanel}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen((current) => !current)}
          style={styles.disclosureAction}
        >
          <View style={styles.candidateSectionCopy}>
            <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
              منشورات سابقة
            </Text>
            <Text style={[styles.helper, { color: colors.mutedForeground }]}>
              استورد منتجًا من منشور لم يرتبط بمنتج بعد.
            </Text>
          </View>
          <Icon
            name={open ? "chevron-up" : "chevron-down"}
            size={16}
            color={colors.primary}
          />
        </Pressable>
        {open ? (
          <View style={styles.section}>
            <Field
              label="البحث في المنشورات السابقة"
              value={search}
              onChangeText={setSearch}
            />
            {query.isRefetchError && query.data ? (
              <ProductRefreshNotice
                fetching={query.isFetching}
                onRetry={() => void query.refetch()}
              />
            ) : null}
            {query.isError && !query.data ? (
              <View>
                <Text
                  accessibilityRole="alert"
                  style={{ color: colors.destructive, textAlign: "right" }}
                >
                  {formatUserErrorMessage(
                    query.error,
                    "تعذر تحميل المنشورات المرشحة.",
                  )}
                </Text>
                <ActionButton
                  label="إعادة المحاولة"
                  icon="refresh-cw"
                  secondary
                  onPress={() => void query.refetch()}
                />
              </View>
            ) : query.isPending ? (
              <Text
                style={{ color: colors.mutedForeground, textAlign: "right" }}
              >
                جارٍ تحميل المنشورات...
              </Text>
            ) : posts.length > 0 ? (
              <>
                {posts.map((post) => (
                  <ProductPostCandidateCard
                    key={post.id}
                    post={post}
                    importing={importing}
                    pendingPostId={pendingPostId}
                    onImport={onImport}
                  />
                ))}
                {query.isFetchNextPageError ? (
                  <Text
                    accessibilityRole="alert"
                    style={{ color: colors.destructive }}
                  >
                    تعذر تحميل الصفحة التالية. حاول مرة أخرى.
                  </Text>
                ) : null}
                {query.hasNextPage ? (
                  <ActionButton
                    label={
                      query.isFetchingNextPage
                        ? "جارٍ تحميل المزيد…"
                        : query.isFetchNextPageError
                          ? "إعادة تحميل الصفحة التالية"
                          : "تحميل المزيد من المنشورات"
                    }
                    icon="refresh-cw"
                    secondary
                    disabled={query.isFetchingNextPage}
                    onPress={() => void query.fetchNextPage()}
                  />
                ) : null}
              </>
            ) : (
              <Text
                style={{ color: colors.mutedForeground, textAlign: "right" }}
              >
                {deferredSearch
                  ? "لا توجد منشورات مطابقة للبحث."
                  : "لا توجد منشورات منشورة غير مرتبطة بمنتج."}
              </Text>
            )}
          </View>
        ) : null}
      </Panel>
    </View>
  );
}
