import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { ActionButton, Panel } from "@/components/Ui";
import { ProductMediaThumbnail } from "@/components/products/ProductCatalogTabs";
import { useColors } from "@/hooks/useColors";
import {
  catalogCardCompletion,
  type CatalogCompletionField,
} from "@/lib/catalog-card";
import { formatArabicCurrency, formatArabicNumber } from "@/lib/formatting";
import type {
  CatalogProduct,
  ProductPublicationSnapshot,
} from "@/lib/product-catalog-api";

export const ProductCard = React.memo(function ProductCard({
  product,
  selected,
  selectionDisabledReason,
  onToggleSelection,
  onShare,
  onEdit,
}: {
  product: CatalogProduct;
  selected: boolean;
  selectionDisabledReason: string | null;
  onToggleSelection: () => void;
  onShare: () => void;
  onEdit: (field: CatalogCompletionField | null) => void;
}) {
  const colors = useColors();
  const completion = catalogCardCompletion(product.missingFields);
  const actionLabel = completion.firstField ? "إكمال البيانات" : "تعديل المنتج";
  const formattedPrice = formatArabicCurrency(product.price, product.currency);

  const statusLabel =
    product.status === "active"
      ? "مفعّل في الكتالوج"
      : product.status === "archived"
        ? "مؤرشف"
        : "مسودة";
  const availabilityLabel = {
    unknown: "التوفر غير محدد",
    in_stock: "متوفر",
    out_of_stock: "غير متوفر",
    preorder: "طلب مسبق",
  }[product.availability];

  return (
    <Panel
      style={[styles.productCard, selected && { borderColor: colors.primary }]}
    >
      <View style={styles.productHeading}>
        {!selectionDisabledReason ? (
          <Pressable
            accessibilityRole="checkbox"
            accessibilityLabel={`تحديد المنتج ${product.name.trim() || "بدون اسم"}`}
            accessibilityState={{ checked: selected }}
            style={styles.reviewSummarySelect}
            onPress={onToggleSelection}
          >
            <View
              style={[
                styles.checkbox,
                {
                  borderColor: selected ? colors.primary : colors.border,
                  backgroundColor: selected ? colors.primary : "transparent",
                },
              ]}
            >
              {selected ? (
                <Icon name="check" size={13} color={colors.primaryForeground} />
              ) : null}
            </View>
          </Pressable>
        ) : null}
        {product.mediaPreviews.length ? (
          product.mediaPreviews[0].mediaType === "image" ? (
            <ProductMediaThumbnail
              uri={product.mediaPreviews[0].url}
              label="معاينة وسيط المنتج"
              compact
            />
          ) : (
            <View
              style={[
                styles.productHeadingThumb,
                { backgroundColor: colors.accent },
              ]}
            >
              <Icon name="play" size={18} color={colors.primary} />
            </View>
          )
        ) : (
          <View
            style={[
              styles.productHeadingThumb,
              { backgroundColor: colors.secondary },
            ]}
          >
            <Icon name="image" size={18} color={colors.mutedForeground} />
          </View>
        )}
        <View style={styles.productHeadingCopy}>
          <Text
            numberOfLines={2}
            style={[styles.productName, { color: colors.foreground }]}
          >
            {product.name.trim() || "اسم المنتج يحتاج إلى مراجعة"}
          </Text>
          <View style={styles.productMetaRow}>
            <Text
              style={[
                styles.badge,
                {
                  color:
                    product.status === "active"
                      ? colors.primary
                      : colors.warning,
                  backgroundColor: colors.accent,
                },
              ]}
            >
              {statusLabel}
            </Text>
          </View>
        </View>
      </View>
      <View style={styles.productMetaRow}>
        <Text style={[styles.productName, { color: colors.foreground }]}>
          {formattedPrice ?? "السعر غير محدد"}
        </Text>
        <Text style={[styles.helper, { color: colors.mutedForeground }]}>
          {formattedPrice && !product.currency ? "العملة غير محددة · " : ""}
          {availabilityLabel}
          {product.mediaPreviews.length > 1
            ? ` · ${formatArabicNumber(product.mediaPreviews.length)} وسائط`
            : ""}
        </Text>
      </View>
      {completion.labels.length ? (
        <Text style={[styles.helper, { color: colors.warning }]}>
          يحتاج إكمال: {completion.labels.join(" · ")}
          {completion.remaining > 0
            ? ` · +${formatArabicNumber(completion.remaining)}`
            : ""}
        </Text>
      ) : null}
      {product.inventoryTracked ? (
        <View style={styles.inventoryHistory}>
          <Text
            style={[styles.description, { color: colors.mutedForeground }]}
          >
            المخزون المتاح:{" "}
            {formatArabicNumber(
              Math.max(0, product.stockOnHand - product.stockReserved),
            )}{" "}
            · محجوز: {formatArabicNumber(product.stockReserved)}
          </Text>
          {product.lowStockThreshold > 0 &&
          product.stockOnHand - product.stockReserved <=
            product.lowStockThreshold ? (
            <Text
              style={[
                styles.description,
                { color: colors.warning, fontWeight: "700" },
              ]}
            >
              مخزون منخفض · حد التنبيه{" "}
              {formatArabicNumber(product.lowStockThreshold)}
            </Text>
          ) : null}
        </View>
      ) : null}
      {product.publicationHistory?.length ? (
        <Text style={[styles.helper, { color: colors.mutedForeground }]}>
          نُشر سابقًا على قناة
        </Text>
      ) : null}
      {product.status === "active" &&
      !completion.firstField &&
      selectionDisabledReason ? (
        <Text style={[styles.helper, { color: colors.warning }]}>
          {selectionDisabledReason}
        </Text>
      ) : null}
      <View
        style={[
          styles.productCardActionRow,
          { borderTopColor: colors.border },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${actionLabel}: ${product.name.trim() || "بدون اسم"}`}
          onPress={() => onEdit(completion.firstField)}
          style={({ pressed }) => [
            styles.productCardPrimaryAction,
            { opacity: pressed ? 0.7 : 1 },
          ]}
        >
          <Text
            style={[styles.productCardActionText, { color: colors.primary }]}
          >
            {actionLabel}
          </Text>
          <Icon name="chevron-left" size={15} color={colors.primary} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`مشاركة المنتج: ${product.name.trim() || "بدون اسم"}`}
          onPress={onShare}
          style={({ pressed }) => [
            styles.productCardShareButton,
            {
              backgroundColor: colors.secondary,
              opacity: pressed ? 0.7 : 1,
            },
          ]}
        >
          <Icon name="share-2" size={14} color={colors.primary} />
          <Text style={[styles.productCardShareText, { color: colors.primary }]}>
            مشاركة
          </Text>
        </Pressable>
      </View>
    </Panel>
  );
});

export function ProductPublicationStatus({
  snapshot,
  loading,
  error,
  pending,
  onRetry,
  productNames,
}: {
  snapshot: ProductPublicationSnapshot | null;
  loading: boolean;
  error: string | null;
  pending: boolean;
  onRetry: (jobIds: string[]) => void;
  productNames: Map<string, string>;
}) {
  const colors = useColors();
  if (!snapshot && !loading && !error) return null;
  const statusLabels: Record<
    ProductPublicationSnapshot["jobs"][number]["status"],
    string
  > = {
    queued: "في انتظار النشر",
    processing: "جارٍ تجهيز المحتوى أو النشر",
    published: "تم النشر بنجاح",
    failed: "فشل النشر",
    action_required: "يحتاج إلى إجراء",
  };
  const failedJobs =
    snapshot?.jobs.filter((job) => job.status === "failed") ?? [];
  return (
    <View style={styles.section}>
      <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
        حالة عمليات النشر
      </Text>
      {error ? (
        <Text accessibilityRole="alert" style={{ color: colors.destructive }}>
          {error}
        </Text>
      ) : loading && !snapshot ? (
        <Text style={[styles.helper, { color: colors.mutedForeground }]}>
          جارٍ تحميل حالة النشر...
        </Text>
      ) : null}
      {snapshot ? (
        <Panel style={styles.publicationPanel}>
          <Text style={[styles.helper, { color: colors.foreground }]}>
            الإجمالي {formatArabicNumber(snapshot.summary.total)} · نجح{" "}
            {formatArabicNumber(snapshot.summary.successful)} · فشل{" "}
            {formatArabicNumber(snapshot.summary.failed)} · قيد التنفيذ{" "}
            {formatArabicNumber(snapshot.summary.inProgress)} · يحتاج إجراء{" "}
            {formatArabicNumber(snapshot.summary.needsAction)}
          </Text>
          {snapshot.jobs.map((job) => (
            <View
              key={job.id}
              style={[styles.publicationJob, { borderTopColor: colors.border }]}
            >
              <View style={styles.jobHeading}>
                <Text
                  style={[styles.accountName, { color: colors.foreground }]}
                >
                  {productNames.get(job.productId) ?? "منتج"} ·{" "}
                  {job.channel === "facebook" ? "فيسبوك" : "إنستغرام"}
                </Text>
                <Text
                  style={[
                    styles.helper,
                    {
                      color:
                        job.status === "published"
                          ? colors.primary
                          : job.status === "failed" ||
                              job.status === "action_required"
                            ? colors.destructive
                            : colors.warning,
                    },
                  ]}
                >
                  {statusLabels[job.status]}
                </Text>
              </View>
              {job.permalink ? (
                <Text
                  selectable
                  style={[styles.helper, { color: colors.primary }]}
                >
                  {job.permalink}
                </Text>
              ) : null}
              {job.error ? (
                <Text
                  selectable
                  style={[styles.helper, { color: colors.destructive }]}
                >
                  {job.error}
                </Text>
              ) : null}
            </View>
          ))}
          {failedJobs.length ? (
            <ActionButton
              label={
                pending
                  ? "جارٍ إعادة المحاولة..."
                  : `إعادة محاولة ${formatArabicNumber(failedJobs.length)} عملية فاشلة`
              }
              icon="refresh-cw"
              disabled={pending}
              onPress={() => onRetry(failedJobs.map((job) => job.id))}
            />
          ) : null}
        </Panel>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 10 },
  sectionTitle: { fontSize: 16, fontWeight: "700", textAlign: "right" },
  productCard: { gap: 7 },
  productHeading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  productHeadingCopy: {
    flex: 1,
    minWidth: 0,
    gap: 6,
    alignItems: "flex-start",
  },
  productHeadingThumb: {
    width: 48,
    height: 48,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  productMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  productName: { fontSize: 15, fontWeight: "700", textAlign: "right" },
  badge: {
    overflow: "hidden",
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 4,
    fontSize: 12,
  },
  description: { fontSize: 14, lineHeight: 21, textAlign: "right" },
  helper: { fontSize: 13.5, lineHeight: 21, textAlign: "right" },
  inventoryHistory: { gap: 4, paddingTop: 6 },
  reviewSummarySelect: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  productCardActionRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: 4,
    paddingTop: 9,
  },
  productCardPrimaryAction: {
    flex: 1,
    minHeight: 36,
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: 6,
  },
  productCardActionText: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: "700",
    textAlign: "right",
  },
  productCardShareButton: {
    minHeight: 34,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  productCardShareText: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  publicationPanel: { gap: 10 },
  publicationJob: {
    gap: 5,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 8,
  },
  jobHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  accountName: { fontSize: 14, fontWeight: "700", textAlign: "right" },
});
