import React, { useRef } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { AppImage } from "@/components/AppImage";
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

export type ExtractionFilterId =
  | "pending"
  | "processed"
  | "updates"
  | "not_product"
  | "dismissed";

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
      ],
    },
    count: (counts) =>
      counts.updateProposed +
      counts.acceptedUpdate +
      counts.rejectedUpdate,
    emptyMessage:
      "لا توجد تحديثات مقترحة. ستظهر هنا عند وصول معلومات جديدة لمنتج موجود.",
  },
  {
    id: "dismissed",
    label: "المستبعدة",
    query: { statuses: ["dismissed"] },
    // Never rendered: `ExtractionFilterTabs` reads the dismissed page's own
    // total, which the server's counts deliberately do not include.
    count: () => 0,
    emptyMessage: "لا توجد اقتراحات مستبعدة.",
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
  const queryClient = useQueryClient();
  const resolvedUri = mediaUrlForApp(uri);
  const refreshAttempts = useRef(new Map<string, number>());

  // AppImage owns the failed state and fallback (2026-12-03 review, F8);
  // this hook only refreshes the signed URLs behind the failed resource.
  const handleError = () => {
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

  return (
    <AppImage
      uri={resolvedUri}
      label={label}
      style={compact ? styles.productHeadingThumb : styles.productMediaThumbnail}
      fallbackText="تعذر تحميل الصورة"
      onError={handleError}
    />
  );
}

type TabStripItem<T extends string> = {
  id: T;
  label: string;
  countText: string | null;
};

function TabStrip<T extends string>({
  items,
  activeId,
  onSelect,
}: {
  items: ReadonlyArray<TabStripItem<T>>;
  activeId: T;
  onSelect: (id: T) => void;
}) {
  const colors = useColors();
  const buttons = items.map((item) => {
    const selected = activeId === item.id;
    return (
      <Pressable
        key={item.id}
        accessibilityRole="tab"
        accessibilityState={{ selected }}
        onPress={() => onSelect(item.id)}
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
          {item.label}
        </Text>
        {item.countText !== null ? (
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
                // accentForeground, not primary: 12px text on the accent
                // badge needs 4.5:1 (primary on accent is 4.26 in light).
                color: selected
                  ? colors.accentForeground
                  : colors.mutedForeground,
                fontSize: 12,
                fontWeight: "700",
              }}
            >
              {item.countText}
            </Text>
          </View>
        ) : null}
      </Pressable>
    );
  });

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
        {buttons}
      </ScrollView>
    </View>
  );
}

export function CatalogTabs({
  activeTab,
  counts,
  onSelect,
}: {
  activeTab: CatalogTabId;
  counts: Record<CatalogTabId, number | null>;
  onSelect: (tab: CatalogTabId) => void;
}) {
  const items: TabStripItem<CatalogTabId>[] = catalogTabDefinitions.map((tab) => {
    const selected = activeTab === tab.id;
    const count = counts[tab.id];
    const showCount = selected || (count !== null && count > 0);
    return {
      id: tab.id,
      label: tab.label,
      countText: showCount
        ? count === null
          ? "…"
          : formatArabicNumber(count)
        : null,
    };
  });
  return (
    <TabStrip
      items={items}
      activeId={activeTab}
      onSelect={onSelect}
    />
  );
}

export function ExtractionFilterTabs({
  activeFilter,
  counts,
  loading,
  unavailable,
  dismissedCount = null,
  onSelect,
}: {
  activeFilter: ExtractionFilterId;
  counts: ProductExtractionSuggestionCounts;
  loading: boolean;
  unavailable: boolean;
  /**
   * How many rows the dismissed tab holds, once that tab has been opened.
   *
   * The server's counts deliberately exclude dismissed rows (they are not work
   * owed), so this is the `total` of the dismissed page itself. `null` means
   * "not known yet" and the badge stays hidden — the old code printed a made-up
   * `0`, which read as "nothing was ever dismissed".
   */
  dismissedCount?: number | null;
  onSelect: (filter: ExtractionFilterId) => void;
}) {
  const items: TabStripItem<ExtractionFilterId>[] =
    extractionFilterDefinitions.map((filter) => {
      const selected = activeFilter === filter.id;
      const dismissed = filter.id === "dismissed";
      const known = !dismissed || dismissedCount !== null;
      const count = dismissed ? (dismissedCount ?? 0) : filter.count(counts);
      const showCount =
        !unavailable && known && (selected || (!loading && count > 0));
      return {
        id: filter.id,
        label: filter.label,
        countText: showCount
          ? loading
            ? "…"
            : formatArabicNumber(count)
          : null,
      };
    });
  return (
    <TabStrip items={items} activeId={activeFilter} onSelect={onSelect} />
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
  catalogTabCount: {
    minWidth: 22,
    minHeight: 22,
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
});
