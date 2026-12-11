import { PublicationVerificationButton } from "@/components/products/PublicationVerificationButton";
import React, { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { ActionButton, Panel } from "@/components/Ui";
import { ProductMediaThumbnail } from "@/components/products/ProductCatalogTabs";
import { useColors } from "@/hooks/useColors";
import {
  catalogCardCompletion,
  canVerifyProductFacebookPublication,
  publicationJobErrorLabel,
  publicationJobStatusLabel,
  publicationProgress,
  type CatalogCompletionField,
} from "@/lib/catalog-card";
import { arabicCountPhrase, formatArabicNumber } from "@/lib/formatting";
import { availableStock, isLowStock } from "@/lib/product-stock";
import { productAvailabilityLabel } from "@/lib/product-comparison";
import type {
  CatalogProduct,
  ProductPublicationSnapshot,
} from "@/lib/product-catalog-api";

export const ProductCard = React.memo(function ProductCard({
  product,
  selected,
  showSelection = false,
  selectionDisabledReason,
  onToggleSelection,
  onShare,
  onEdit,
  onOpen,
}: {
  product: CatalogProduct;
  selected: boolean;
  showSelection?: boolean;
  selectionDisabledReason: string | null;
  onToggleSelection: () => void;
  onShare: () => void;
  onEdit: (field: CatalogCompletionField | null) => void;
  /** Opens the full detail screen: history, publication text, stock ledger. */
  onOpen: () => void;
}) {
  const colors = useColors();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const completion = catalogCardCompletion(product.missingFields);
  const actionLabel = completion.firstField ? "إكمال البيانات" : "تعديل المنتج";
  // The server's price string: one format for the card, the share text and the post.
  const formattedPrice = product.priceLabel;

  // Active but never verified is not publishable; the card used to say only
  // "مفعّل", so it looked identical to an approved product.
  const awaitingVerification =
    product.status === "active" && !product.verifiedAt;
  const statusLabel =
    product.status === "active"
      ? awaitingVerification
        ? "مفعّل · غير معتمد"
        : "مفعّل · معتمد"
      : product.status === "archived"
        ? "مؤرشف"
        : "مسودة";
  const availabilityLabel = productAvailabilityLabel(
    product.availability,
    "التوفر غير محدد",
  );
  const available = availableStock(product);
  const lowStock = isLowStock(product, available);
  const hasExtraDetails = Boolean(
    product.description.trim() ||
    product.sku ||
    product.aliases.length ||
    product.inventoryTracked ||
    product.publicationHistory?.length,
  );

  return (
    <Panel
      style={[styles.productCard, selected && { borderColor: colors.primary }]}
    >
      <View style={styles.productHeading}>
        {showSelection && !selectionDisabledReason ? (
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
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`تفاصيل المنتج ${product.name.trim() || "بدون اسم"}`}
          onPress={onOpen}
          style={({ pressed }) => [
            styles.productHeadingCopy,
            { opacity: pressed ? 0.7 : 1 },
          ]}
        >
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
                  // Status badge on `accent`: `primary` is 4.26:1 in light.
                  color:
                    product.status === "active" && !awaitingVerification
                      ? colors.accentForeground
                      : colors.warning,
                  backgroundColor: colors.accent,
                },
              ]}
            >
              {statusLabel}
            </Text>
          </View>
        </Pressable>
      </View>
      <View style={styles.productMetaRow}>
        <View style={styles.productPriceLine}>
          <Text style={[styles.productName, { color: colors.foreground }]}>
            {formattedPrice ?? "السعر غير محدد"}
          </Text>
          {/*
            The margin sits beside the price, not in a row of its own: it is a
            property of that number, and a merchant scanning the catalog wants
            "what do I charge" and "what do I keep" in one glance. Nothing is
            shown when the server could not compute one — a placeholder would be
            noise on every product that has not been costed.
          */}
          {product.marginLabel ? (
            <Text
              style={[
                styles.marginChip,
                {
                  color:
                    (product.marginPercent ?? 0) < 0
                      ? colors.destructive
                      : colors.accentForeground,
                  backgroundColor: colors.accent,
                },
              ]}
            >
              {product.marginLabel}
            </Text>
          ) : null}
        </View>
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
      {lowStock ? (
        <View
          style={[
            styles.lowStockNotice,
            { backgroundColor: colors.warningSoft },
          ]}
        >
          <Icon name="alert-circle" size={14} color={colors.warning} />
          <Text style={[styles.helper, { color: colors.warning }]}>
            مخزون منخفض · المتاح {formatArabicNumber(available)}
          </Text>
        </View>
      ) : null}
      {showSelection && selectionDisabledReason ? (
        <Text
          numberOfLines={2}
          style={[styles.helper, { color: colors.warning }]}
        >
          لا يمكن تحديده للنشر: {selectionDisabledReason}
        </Text>
      ) : null}
      <View
        style={[styles.productCardActionRow, { borderTopColor: colors.border }]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${actionLabel}: ${product.name.trim() || "بدون اسم"}`}
          hitSlop={6}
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
          hitSlop={6}
          onPress={onShare}
          style={({ pressed }) => [
            styles.productCardShareButton,
            {
              backgroundColor: colors.secondary,
              opacity: pressed ? 0.7 : 1,
            },
          ]}
        >
          <Icon name="share-2" size={14} color={colors.accentForeground} />
          <Text
            style={[
              styles.productCardShareText,
              { color: colors.accentForeground },
            ]}
          >
            مشاركة
          </Text>
        </Pressable>
      </View>
      {hasExtraDetails ? (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${detailsOpen ? "إخفاء" : "عرض"} معلومات ${product.name}`}
            accessibilityState={{ expanded: detailsOpen }}
            onPress={() => setDetailsOpen((open) => !open)}
            style={[
              styles.detailsDrawerToggle,
              { borderTopColor: colors.border },
            ]}
          >
            <Text style={[styles.helper, { color: colors.primary }]}>
              {detailsOpen ? "إخفاء التفاصيل" : "معلومات إضافية"}
            </Text>
            <Icon
              name={detailsOpen ? "chevron-up" : "chevron-down"}
              size={16}
              color={colors.primary}
            />
          </Pressable>
          {detailsOpen ? (
            <View style={styles.detailsDrawerBody}>
              {product.description.trim() ? (
                <Text
                  style={[
                    styles.description,
                    { color: colors.mutedForeground },
                  ]}
                >
                  {product.description.trim()}
                </Text>
              ) : null}
              {product.sku ? (
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  رقم المنتج: {product.sku}
                </Text>
              ) : null}
              {product.aliases.length ? (
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  أسماء بديلة: {product.aliases.join("، ")}
                </Text>
              ) : null}
              {product.inventoryTracked ? (
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  المخزون المتاح: {formatArabicNumber(available)}
                  {product.stockReserved > 0
                    ? ` · محجوز: ${formatArabicNumber(product.stockReserved)}`
                    : ""}
                  {product.lowStockThreshold > 0
                    ? ` · حد التنبيه: ${formatArabicNumber(product.lowStockThreshold)}`
                    : ""}
                </Text>
              ) : null}
              {product.publicationHistory?.length ? (
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  عمليات نشر سابقة:{" "}
                  {formatArabicNumber(product.publicationHistory.length)}
                </Text>
              ) : null}
            </View>
          ) : null}
        </>
      ) : null}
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
  const [detailsOpen, setDetailsOpen] = useState(false);
  if (!snapshot && !loading && !error) return null;
  const progress = snapshot ? publicationProgress(snapshot.summary) : null;
  // A key that returns no jobs is a stale link, not a status: three zeroes would
  // read as a finished empty batch.
  if (progress?.state === "empty" && !loading && !error) return null;
  const failedJobs =
    snapshot?.jobs.filter((job) => job.status === "failed") ?? [];
  const attentionJobs =
    snapshot?.jobs.filter(
      (job) => job.status === "failed" || job.status === "action_required" ||
        (job.status === "queued" && job.error === "SUBSCRIPTION_LIMIT_REACHED:posts"),
    ) ?? [];
  const visibleJobs = detailsOpen ? (snapshot?.jobs ?? []) : attentionJobs;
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
          {/* One line, and it answers the question the merchant actually asks:
              «هل انتهى؟» — not «كم في كل خانة؟». */}
          <Text
            style={[
              styles.helper,
              {
                color:
                  progress?.state === "complete"
                    ? colors.primary
                    : progress?.state === "incomplete"
                      ? colors.destructive
                      : colors.warning,
              },
            ]}
          >
            {progress?.state === "complete"
              ? `اكتمل النشر · ${formatArabicNumber(progress.successful)} من ${formatArabicNumber(progress.total)}`
              : progress?.state === "incomplete"
                ? progress.successful > 0
                  ? `نُشر ${formatArabicNumber(progress.successful)} من ${formatArabicNumber(progress.total)} · يحتاج متابعة ${formatArabicNumber(progress.unattended)}`
                  : `لم يُنشر شيء · يحتاج متابعة ${formatArabicNumber(progress.unattended)} من ${formatArabicNumber(progress.total)}`
                : `جارٍ النشر · اكتمل ${formatArabicNumber(progress?.settled ?? 0)} من ${formatArabicNumber(progress?.total ?? 0)}${
                    progress?.unattended
                      ? ` · يحتاج متابعة ${formatArabicNumber(progress.unattended)}`
                      : ""
                  }`}
          </Text>
          {progress?.needsAction ? (
            <Text style={[styles.helper, { color: colors.warning }]}>
              {formatArabicNumber(progress.needsAction)} من العمليات تحتاج إجراءً
              منك (غالباً إعادة ربط الحساب)؛ إعادة المحاولة لا تُصلحها. عالج السبب
              ثم أعد النشر.
            </Text>
          ) : null}
          {snapshot.jobs.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: detailsOpen }}
              onPress={() => setDetailsOpen((open) => !open)}
              style={styles.publicationDisclosureAction}
            >
              <Text style={[styles.link, { color: colors.primary }]}>
                {detailsOpen
                  ? "إخفاء تفاصيل العمليات"
                  : attentionJobs.length
                    ? "عرض جميع العمليات"
                    : `عرض تفاصيل العمليات (${formatArabicNumber(snapshot.jobs.length)})`}
              </Text>
              <Icon
                name={detailsOpen ? "chevron-up" : "chevron-down"}
                size={16}
                color={colors.primary}
              />
            </Pressable>
          ) : null}
          {visibleJobs.map((job) => (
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
                  {publicationJobStatusLabel(job.status, job.error)}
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
                  {publicationJobErrorLabel(job.error, job.channel, canVerifyProductFacebookPublication(job)) ?? job.error}
                </Text>
              ) : null}
              <PublicationVerificationButton job={job} />
            </View>
          ))}
          {failedJobs.length ? (
            <ActionButton
              label={
                pending
                  ? "جارٍ إعادة المحاولة..."
                  : arabicCountPhrase(failedJobs.length, {
                      one: "إعادة محاولة العملية الفاشلة",
                      two: "إعادة محاولة العمليتين الفاشلتين",
                      few: "إعادة محاولة عمليات فاشلة",
                      many: "إعادة محاولة عملية فاشلة",
                    })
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
  productPriceLine: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
  },
  marginChip: {
    fontSize: 12,
    fontWeight: "800",
    borderRadius: 8,
    overflow: "hidden",
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  badge: {
    overflow: "hidden",
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 4,
    fontSize: 12,
  },
  description: { fontSize: 14, lineHeight: 21, textAlign: "right" },
  helper: { fontSize: 14, lineHeight: 21, textAlign: "right" },
  lowStockNotice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  detailsDrawerToggle: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 6,
  },
  detailsDrawerBody: { gap: 6 },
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
    fontSize: 14,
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
    fontSize: 12,
    fontWeight: "700",
  },
  publicationPanel: { gap: 10 },
  publicationDisclosureAction: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  link: { fontSize: 13, fontWeight: "700", textAlign: "right" },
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
