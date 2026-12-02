import React, { useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Image } from "expo-image";
import { useQueryClient } from "@tanstack/react-query";
import { CairoText as Text } from "@/components/CairoTypography";
import { useColors } from "@/hooks/useColors";
import { mediaUrlForApp, signedMediaResourceKey } from "@/lib/content-utils";
import { formatArabicNumber } from "@/lib/formatting";
import type {
  CatalogProduct,
  ProductExtractionSuggestionCounts,
  WhatsAppProductExtractionsQuery,
} from "@/lib/product-catalog-api";

export type CatalogTabId =
  | "all"
  | "drafts"
  | "active"
  | "archived"
  | "extractions";

export const catalogTabDefinitions: Array<{
  id: CatalogTabId;
  label: string;
}> = [
  { id: "all", label: "الكل" },
  { id: "drafts", label: "المسودات" },
  { id: "active", label: "المفعّلة" },
  { id: "archived", label: "الأرشيف" },
];

export const primaryCatalogTabs: Array<{ id: CatalogTabId; label: string }> = [
  { id: "all", label: "الكتالوج" },
  { id: "extractions", label: "المراجعة" },
];

export type ExtractionFilterId =
  | "pending"
  | "processed"
  | "updates"
  | "not_product";

export const extractionFilterDefinitions: Array<{
  id: ExtractionFilterId;
  label: string;
  query: WhatsAppProductExtractionsQuery;
  count: (counts: ProductExtractionSuggestionCounts) => number;
  emptyMessage: string;
}> = [
  {
    id: "pending",
    label: "بانتظار المراجعة",
    query: {
      classification: "product",
      statuses: ["review", "possible_duplicate"],
    },
    count: (counts) => counts.pendingProductReview + counts.possibleDuplicate,
    emptyMessage:
      "لا توجد اقتراحات جديدة. ستظهر المنتجات المستخرجة تلقائيًا بعد المزامنة.",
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
    emptyMessage: "لا توجد اقتراحات معالجة بعد.",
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
      "لا توجد تحديثات مقترحة. ستظهر هنا عند وصول معلومات جديدة لمنتج موجود.",
  },
  {
    id: "not_product",
    label: "ليست منتجات",
    query: { classification: "not_product" },
    count: (counts) => counts.notProduct,
    emptyMessage: "كل رسالة قرأها الاستخراج كانت تحمل منتجًا.",
  },
];

export function productPublicationDisabledReason(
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

export function ProductMediaThumbnail({
  uri,
  label,
  compact = false,
}: {
  uri: string;
  label: string;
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

export function CatalogTabs({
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
      const showCount = primary
        ? tab.id === "extractions" && count !== null && count > 0
        : selected || (count !== null && count > 0);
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
          {showCount ? (
            <View
              style={[
                styles.catalogTabCount,
                {
                  backgroundColor: selected ? colors.accent : colors.secondary,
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

export function ExtractionFilterTabs({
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
          const count = filter.count(counts);
          const showCount = selected || (!loading && count > 0);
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
              {showCount ? (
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
                    {loading ? "…" : formatArabicNumber(count)}
                  </Text>
                </View>
              ) : null}
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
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
  productMediaThumbnail: {
    width: 76,
    height: 76,
    borderRadius: 10,
  },
  productHeadingThumb: {
    width: 48,
    height: 48,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  productVideoPlaceholder: {
    alignItems: "center",
    justifyContent: "center",
  },
});
