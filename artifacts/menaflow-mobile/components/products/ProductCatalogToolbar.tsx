import { View } from "react-native";
import {
  CairoText as Text,
  CairoTextInput,
} from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { ActionButton } from "@/components/Ui";
import { showAppNotice } from "@/components/AppFeedback";
import { styles } from "@/components/products/product-catalog-styles";
import { useColors } from "@/hooks/useColors";
import { formatArabicNumber } from "@/lib/formatting";
import { buildProductsCsv } from "@/lib/product-share-export";
import { deliverCsvExport } from "@/lib/export-delivery";
import { formatUserErrorMessage } from "@/lib/user-error-message";
import type { CatalogProduct } from "@/lib/product-catalog-api";
import type { CatalogTabId } from "@/components/products/ProductCatalogTabs";
import { Pressable } from "react-native";

/*
 * The catalog's search row, its action row, and the «المزيد» menu, lifted out of
 * ProductCatalogScreen so that screen stays under the repository's line ceiling.
 * The JSX is moved verbatim: the only change is that state it used to close over
 * now arrives as props, which is what the ratchet in eslint.config.mjs asks for.
 */
type Props = {
  productSearch: string;
  onProductSearchChange: (value: string) => void;
  activeTab: CatalogTabId;
  mayWriteProducts: boolean;
  onAddProduct: () => void;
  selectionMode: boolean;
  onToggleSelectionMode: () => void;
  selectedCount: number;
  reviewFailed: boolean;
  reviewPending: boolean;
  reviewCount: number | null;
  scopeReady: boolean;
  onOpenReview: () => void;
  toolsOpen: boolean;
  onToggleTools: () => void;
  onImportCsv: () => void;
  products: CatalogProduct[];
};

export function ProductCatalogToolbar({
  productSearch,
  onProductSearchChange,
  activeTab,
  mayWriteProducts,
  onAddProduct,
  selectionMode,
  onToggleSelectionMode,
  selectedCount,
  reviewFailed,
  reviewPending,
  reviewCount,
  scopeReady,
  onOpenReview,
  toolsOpen,
  onToggleTools,
  onImportCsv,
  products,
}: Props) {
  const colors = useColors();

  return (
    <>
      <View
        style={[
          styles.productSearchRow,
          {
            backgroundColor: colors.background,
            borderColor: colors.controlBorder,
          },
        ]}
      >
        <Icon name="search" size={18} color={colors.mutedForeground} />
        <CairoTextInput
          accessibilityLabel="البحث في المنتجات"
          value={productSearch}
          onChangeText={onProductSearchChange}
          placeholder="ابحث بالاسم أو الرمز أو الوصف"
          placeholderTextColor={colors.mutedForeground}
          style={[
            styles.productSearchInput,
            { color: colors.foreground },
          ]}
          returnKeyType="search"
        />
        {productSearch ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="مسح البحث"
            onPress={() => onProductSearchChange("")}
            hitSlop={8}
          >
            <Icon name="x" size={17} color={colors.mutedForeground} />
          </Pressable>
        ) : null}
      </View>
      <View style={styles.catalogActions}>
        {mayWriteProducts ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="إضافة منتج"
            testID="product-add"
            onPress={onAddProduct}
            style={({ pressed }) => [
              styles.addButton,
              {
                backgroundColor: colors.primary,
                opacity: pressed ? 0.84 : 1,
              },
            ]}
          >
            <Icon
              name="plus"
              size={16}
              color={colors.primaryForeground}
            />
            <Text
              style={[
                styles.addButtonText,
                { color: colors.primaryForeground },
              ]}
            >
              إضافة منتج
            </Text>
          </Pressable>
        ) : null}
        {activeTab === "all" || activeTab === "active" ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              selectionMode
                ? "إخفاء أدوات التحديد"
                : selectedCount > 0
                  ? "متابعة تحديد المنتجات"
                  : "تحديد منتجات للنشر"
            }
            accessibilityState={{ selected: selectionMode }}
            onPress={onToggleSelectionMode}
            style={({ pressed }) => [
              styles.catalogSecondaryAction,
              {
                backgroundColor: selectionMode
                  ? colors.accent
                  : colors.background,
                borderColor: selectionMode
                  ? colors.primary
                  : colors.border,
                opacity: pressed ? 0.78 : 1,
              },
            ]}
          >
            {/* Selection mode fills this chip with `accent`, so the
                label uses the token that clears AA on it. */}
            <Icon
              name={selectionMode ? "x" : "check-circle"}
              size={15}
              color={
                selectionMode
                  ? colors.accentForeground
                  : colors.primary
              }
            />
            <Text
              style={[
                styles.catalogSecondaryActionText,
                {
                  color: selectionMode
                    ? colors.accentForeground
                    : colors.primary,
                },
              ]}
            >
              {selectionMode
                ? "إخفاء التحديد"
                : selectedCount > 0
                  ? "متابعة التحديد"
                  : "تحديد للنشر"}
            </Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            reviewFailed
              ? "مراجعة المنتجات، تعذر تحديث العدد"
              : reviewCount !== null && reviewCount > 0
                ? `مراجعة المنتجات، ${formatArabicNumber(reviewCount)} بانتظار القرار`
                : reviewPending
                  ? "مراجعة المنتجات، جارٍ التحقق من العدد"
                  : "مراجعة المنتجات"
          }
          onPress={() => onOpenReview()}
          style={({ pressed }) => [
            styles.catalogSecondaryAction,
            {
              backgroundColor: colors.background,
              borderColor: colors.controlBorder,
              opacity: pressed ? 0.78 : 1,
            },
          ]}
        >
          <Icon name="check-circle" size={15} color={colors.primary} />
          <Text
            style={[
              styles.catalogSecondaryActionText,
              { color: colors.primary },
            ]}
          >
            مراجعة المنتجات
          </Text>
          {reviewFailed ? (
            <Icon
              name="alert-circle"
              size={14}
              color={colors.warning}
            />
          ) : reviewCount !== null && reviewCount > 0 ? (
            <View
              style={{
                backgroundColor: colors.secondary,
                minWidth: 22,
                minHeight: 22,
                borderRadius: 11,
                alignItems: "center",
                justifyContent: "center",
                paddingHorizontal: 5,
              }}
            >
              <Text
                style={{
                  color: colors.foreground,
                  fontWeight: "800",
                  fontSize: 12,
                }}
              >
                {formatArabicNumber(reviewCount)}
              </Text>
            </View>
          ) : reviewPending && scopeReady ? (
            <Text style={{ color: colors.mutedForeground }}>…</Text>
          ) : null}
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="المزيد من خيارات الكتالوج"
          accessibilityState={{ expanded: toolsOpen }}
          onPress={() => onToggleTools()}
          style={({ pressed }) => [
            styles.catalogSecondaryAction,
            {
              backgroundColor: colors.background,
              borderColor: colors.controlBorder,
              opacity: pressed ? 0.78 : 1,
            },
          ]}
        >
          <Text
            style={[
              styles.catalogSecondaryActionText,
              { color: colors.foreground },
            ]}
          >
            المزيد
          </Text>
          <Icon
            name={toolsOpen ? "chevron-up" : "chevron-down"}
            size={15}
            color={colors.mutedForeground}
          />
        </Pressable>
      </View>
      {toolsOpen ? (
        <View style={styles.catalogToolsMenu}>
          <ActionButton
            label="استيراد المنتجات من ملف CSV"
            icon="file-text"
            secondary
            compact
            onPress={onImportCsv}
          />
          {products.length > 0 ? (
            <ActionButton
              label={`تصدير الكتالوج CSV (${formatArabicNumber(products.length)})`}
              icon="download"
              secondary
              compact
              onPress={() => {
                onToggleTools();
                const csv = buildProductsCsv(products);
                const stamp = new Date().toISOString().slice(0, 10);
                void deliverCsvExport(
                  `menaflow-products-${stamp}.csv`,
                  csv,
                  "تصدير كتالوج المنتجات",
                )
                  .then((outcome) => {
                    if (outcome === "downloaded") {
                      showAppNotice({
                        title: "تم تصدير الكتالوج",
                        message: `تم تنزيل ملف CSV يحتوي على ${formatArabicNumber(products.length)} منتج.`,
                        tone: "success",
                      });
                    }
                  })
                  .catch((exportError) => {
                    showAppNotice({
                      title: "تعذر التصدير",
                      message: formatUserErrorMessage(
                        exportError,
                        "تعذّر تصدير ملف المنتجات حاليًا.",
                      ),
                      tone: "error",
                    });
                  });
              }}
            />
          ) : null}
        </View>
      ) : null}
    </>
  );
}
