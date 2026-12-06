/**
 * One product, in full.
 *
 * The catalog card is a summary you scan; this is the screen you open when you
 * are about to publish, share, or fix something. It answers, in order: can this
 * go out, what will it say, what has it done already, what is on the shelf.
 *
 * Writing is *not* moved here. The three-step editor and the publish dialog
 * live on the catalog screen and stay there — a merchant who wants to change a
 * product gets the same modal from here, seeded with the same draft, so there is
 * one editor and not two that can drift.
 *
 * Any member may read this screen: it is a product they can already see in the
 * catalog. Only an owner or an admin may act on it, which is exactly what the
 * server enforces on writes — so the actions are hidden, not merely refused.
 */
import {
  getCatalogProduct,
  getProductChanges,
  getInventoryMovements,
  type CatalogProduct,
} from "@/lib/product-catalog-api";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@clerk/expo";
import { router, useLocalSearchParams } from "expo-router";
import React, { useMemo } from "react";
import {
  Linking,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
} from "react-native";
import { showAppNotice } from "@/components/AppFeedback";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import {
  ActionButton,
  BrandHeader,
  EmptyState,
  Page,
  Panel,
  SectionTitle,
  StatusPill,
  navigateBack,
} from "@/components/Ui";
import {
  ProductMediaThumbnail,
  productPublicationDisabledReason,
} from "@/components/products/ProductCatalogTabs";
import { useColors } from "@/hooks/useColors";
import {
  useWorkspace,
  type WorkspaceSummary,
} from "@/context/WorkspaceContext";
import { isLocalAuthDisabled } from "@/constants/auth";
import { formatArabicDateTime, formatArabicNumber } from "@/lib/formatting";
import { formatUserErrorMessage } from "@/lib/user-error-message";
import { productAvailabilityLabel } from "@/lib/product-comparison";
import { formatProductShareText } from "@/lib/product-share-export";
import { shareTextContent } from "@/lib/export-delivery";
import {
  changeRows,
  detailNotes,
  matchesProductId,
  movementRows,
  productStatusLabel,
  publicationRows,
} from "@/lib/product-detail";

/**
 * The catalog list is unpaginated, so a cached entry is the whole product.
 *
 * The key is a *prefix*, not the catalog screen's exact key: that one carries
 * the open tab, and this route has no way to know which tab the merchant came
 * from. Matching on the prefix finds the product whichever tab it was under.
 */
function catalogCacheProduct(
  queryClient: ReturnType<typeof useQueryClient>,
  userId: string | null,
  productId: string,
): CatalogProduct | null {
  // Seeding from the list is what makes the screen open instantly: the merchant
  // just tapped this product, so its data is already in memory. It is only a
  // first paint — the detail query replaces it.
  for (const [, data] of queryClient.getQueriesData<CatalogProduct[]>({
    queryKey: ["product-catalog", userId ?? "local"],
  })) {
    const cached = Array.isArray(data)
      ? data.find((product) => product.id === productId)
      : undefined;
    if (cached) return cached;
  }
  return null;
}

function canWriteProducts(role: string | null | undefined): boolean {
  // Mirrors `canWriteProducts` on the server. Duplicated deliberately: the
  // client must never offer an action the API will refuse, and importing the
  // server's copy would put server code in the bundle.
  return role === "owner" || role === "admin";
}

export default function ProductDetailRoute() {
  if (isLocalAuthDisabled) return <ProductDetailScreen userId={null} />;
  return <AuthenticatedProductDetail />;
}

function AuthenticatedProductDetail() {
  const { userId } = useAuth();
  return <ProductDetailScreen userId={userId ?? null} />;
}

function ProductDetailScreen({ userId }: { userId: string | null }) {
  const colors = useColors();
  const queryClient = useQueryClient();
  const { workspaces, activeWorkspaceId, scopeReady } = useWorkspace();
  const { id: rawProductId } = useLocalSearchParams<{ id?: string }>();
  const productId = (rawProductId ?? "").trim();

  const activeWorkspace: WorkspaceSummary | undefined = workspaces.find(
    (workspace) => workspace.id === activeWorkspaceId,
  );
  const mayWrite = canWriteProducts(activeWorkspace?.role);

  const cachedProduct = useMemo(
    () => catalogCacheProduct(queryClient, userId, productId),
    [queryClient, userId, productId],
  );

  const productQuery = useQuery({
    queryKey: [
      "catalog-product",
      userId ?? "local",
      activeWorkspaceId,
      productId,
    ],
    queryFn: () => getCatalogProduct(productId),
    enabled: Boolean(productId) && scopeReady,
    retry: false,
  });
  // A stale cache can hold another workspace's product; `matchesProductId` is
  // what stops it being painted under this id.
  const fetchedProduct = matchesProductId(productQuery.data, productId)
    ? (productQuery.data as CatalogProduct)
    : null;
  const product = fetchedProduct ?? cachedProduct;

  const changesQuery = useQuery({
    queryKey: [
      "product-changes",
      userId ?? "local",
      activeWorkspaceId,
      productId,
    ],
    queryFn: () => getProductChanges(productId),
    enabled: Boolean(productId) && scopeReady && Boolean(product),
    retry: false,
  });
  const movementsQuery = useQuery({
    queryKey: [
      "product-movements",
      userId ?? "local",
      activeWorkspaceId,
      productId,
    ],
    queryFn: () => getInventoryMovements(productId),
    // Only a tracked product has a ledger; asking for an untracked one costs a
    // request whose answer is always the same empty list.
    enabled:
      Boolean(productId) && scopeReady && Boolean(product?.inventoryTracked),
    retry: false,
  });

  const refresh = async () => {
    await productQuery.refetch();
    if (product?.inventoryTracked) await movementsQuery.refetch();
    await changesQuery.refetch();
  };

  if (!productId) {
    return (
      <Page>
        <BrandHeader title="المنتج" back={backTarget} />
        <EmptyState
          icon="alert-circle"
          title="المنتج غير معروف"
          body="لم يصل معرّف المنتج مع هذا الرابط."
        />
        <ActionButton
          label="العودة إلى الكتالوج"
          icon="chevron-right"
          secondary
          onPress={() => navigateBack("/product-catalog")}
        />
      </Page>
    );
  }

  if (!product) {
    return (
      <Page>
        <BrandHeader title="المنتج" back={backTarget} />
        {productQuery.isPending || !scopeReady ? (
          <Panel>
            <View
              accessible
              accessibilityLabel="جارٍ تحميل المنتج"
              style={styles.loading}
            >
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                جارٍ تحميل بيانات المنتج…
              </Text>
            </View>
          </Panel>
        ) : productQuery.isError ? (
          <>
            <EmptyState
              icon="alert-circle"
              title="تعذّر تحميل المنتج"
              body={formatUserErrorMessage(
                productQuery.error,
                "تحقّق من الاتصال ثم أعد المحاولة.",
              )}
            />
            <ActionButton
              label="إعادة المحاولة"
              icon="refresh-cw"
              onPress={() => void productQuery.refetch()}
            />
          </>
        ) : (
          <>
            {/* A 404 is not a network problem: the product was deleted or belongs
                to another workspace, and retrying will not change that. */}
            <EmptyState
              icon="package"
              title="المنتج غير موجود"
              body="حُذف هذا المنتج أو لم يعد ضمن مساحة العمل الحالية."
            />
            <ActionButton
              label="العودة إلى الكتالوج"
              icon="chevron-right"
              secondary
              onPress={() => navigateBack("/product-catalog")}
            />
          </>
        )}
      </Page>
    );
  }

  const gate = productPublicationDisabledReason(product);
  // Signed on the wire so a loss cannot be mistaken for a small profit; the chip
  // only needs to know which way the sign went.
  const marginIsLoss = (product.marginPercent ?? 0) < 0;
  const notes = detailNotes(product);
  const publicationHistory = publicationRows(product.publicationHistory);
  const changes = changeRows(changesQuery.data ?? []);
  const movements = movementRows(movementsQuery.data ?? []);
  const availableStock = Math.max(
    0,
    product.stockOnHand - product.stockReserved,
  );
  const lowStock =
    product.inventoryTracked &&
    product.lowStockThreshold > 0 &&
    availableStock <= product.lowStockThreshold;

  const copyPublicationText = () => {
    void shareTextContent(
      formatProductShareText(product),
      product.name.trim() || "منتج",
    )
      .then((outcome) => {
        if (outcome === "cancelled") return;
        // The outcome names what actually happened, so the notice does too —
        // "copied" on a phone that opened the share sheet would be a lie.
        showAppNotice({
          title: outcome === "copied" ? "تم نسخ نص المنشور" : "نص المنشور جاهز",
          message:
            outcome === "copied"
              ? "الصقه في أي محادثة أو منشور."
              : "اختر التطبيق الذي تريد المشاركة فيه.",
          tone: "success",
        });
      })
      .catch((shareError) => {
        showAppNotice({
          title: "تعذّرت المشاركة",
          message: formatUserErrorMessage(
            shareError,
            "تعذّرت مشاركة نص المنشور حاليًا.",
          ),
          tone: "error",
        });
      });
  };

  const openPermalink = (permalink: string) => {
    void Linking.openURL(permalink).catch(() => {
      showAppNotice({
        title: "تعذّر فتح الرابط",
        message: "انسخ المنشور من المنصة أو أعد المحاولة لاحقًا.",
        tone: "error",
      });
    });
  };

  const openEditor = () => {
    // The editor is the catalog's modal. Handing it the field that needs the
    // work is how "أكمل البيانات" already behaves on a card, so the merchant
    // lands on the same step from here.
    const firstField = product.publicationBlockers[0] ?? null;
    router.push({
      pathname: "/product-catalog",
      params: {
        editProductId: product.id,
        ...(firstField ? { editProductField: firstField } : {}),
      },
    });
  };

  const startPublish = () => {
    router.push({
      pathname: "/product-catalog",
      params: { publishProductId: product.id },
    });
  };

  return (
    <Page
      refreshControl={
        <RefreshControl
          refreshing={productQuery.isRefetching}
          onRefresh={() => void refresh()}
          tintColor={colors.primary}
        />
      }
    >
      <BrandHeader
        title={product.name.trim() || "منتج بدون اسم"}
        subtitle={product.priceLabel ?? "السعر غير محدد"}
        back={backTarget}
      />

      {!fetchedProduct && productQuery.isFetching ? (
        // Shown over the cached product rather than instead of it: the screen is
        // useful already, and hiding it behind a spinner throws that away.
        <Text
          accessibilityLiveRegion="polite"
          style={[styles.helper, { color: colors.mutedForeground }]}
        >
          جارٍ تحديث بيانات المنتج…
        </Text>
      ) : null}

      <Panel>
        {product.mediaPreviews.length ? (
          <View style={styles.mediaRow}>
            {product.mediaPreviews.slice(0, 4).map((media, index) => (
              <View key={media.id} style={styles.mediaItem}>
                {media.mediaType === "image" ? (
                  <ProductMediaThumbnail
                    uri={media.url}
                    label={`وسيط المنتج ${formatArabicNumber(index + 1)}`}
                  />
                ) : (
                  <View
                    style={[
                      styles.videoTile,
                      { backgroundColor: colors.accent },
                    ]}
                  >
                    <Icon name="play" size={22} color={colors.primary} />
                    <Text style={[styles.helper, { color: colors.primary }]}>
                      فيديو
                    </Text>
                  </View>
                )}
              </View>
            ))}
          </View>
        ) : null}
        <View style={styles.pillRow}>
          <StatusPill
            label={productStatusLabel(product.status)}
            tone={
              product.status === "active"
                ? "green"
                : product.status === "archived"
                  ? "muted"
                  : "amber"
            }
          />
          <StatusPill
            label={productAvailabilityLabel(
              product.availability,
              "التوفر غير محدد",
            )}
            tone="blue"
          />
          {product.verifiedAt ? (
            <StatusPill label="تم التحقق" tone="green" />
          ) : (
            <StatusPill label="لم يُتحقق منه" tone="amber" />
          )}
        </View>
        <View style={styles.priceLine}>
          <Text style={[styles.price, { color: colors.foreground }]}>
            {product.priceLabel ?? "السعر غير محدد"}
          </Text>
          {product.marginLabel ? (
            <Text
              style={[
                styles.marginChip,
                {
                  color: marginIsLoss ? colors.destructive : colors.primary,
                  backgroundColor: colors.accent,
                },
              ]}
            >
              {product.marginLabel}
            </Text>
          ) : null}
        </View>
        {/*
          One hint, only when it can actually be acted on: a priced product with
          no cost. Telling a merchant with no price either to add a cost would be
          advice he cannot take, because a cost without a price is refused.
        */}
        {product.price && !product.costPrice ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="أضف تكلفة الوحدة لمعرفة هامش الربح"
            hitSlop={8}
            onPress={openEditor}
          >
            <Text style={[styles.helper, { color: colors.primary }]}>
              أضف تكلفة الوحدة لمعرفة هامش الربح.
            </Text>
          </Pressable>
        ) : null}
        {product.description.trim() ? (
          <Text style={[styles.body, { color: colors.foreground }]}>
            {product.description.trim()}
          </Text>
        ) : (
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            لا يوجد وصف بعد. الوصف يظهر في المنشور ويشرح المنتج للزبون.
          </Text>
        )}
        {product.sku || product.aliases.length ? (
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            {product.sku ? `الرمز: ${product.sku}` : ""}
            {product.sku && product.aliases.length ? " · " : ""}
            {product.aliases.length
              ? `أسماء بديلة: ${product.aliases.join("، ")}`
              : ""}
          </Text>
        ) : null}
      </Panel>

      {/*
        The gate comes first because it is the question the merchant opened the
        screen with. `gate` is the catalog's own sentence, not a second opinion.
      */}
      <Panel>
        <SectionTitle title="جاهزية النشر" />
        {gate ? (
          <Text style={[styles.gate, { color: colors.warning }]}>{gate}</Text>
        ) : (
          <Text style={[styles.gate, { color: colors.primary }]}>
            المنتج جاهز للنشر على الحسابات المرتبطة.
          </Text>
        )}
        {notes.review.map((message) => (
          <View key={message} style={styles.noteRow}>
            <Icon name="alert-circle" size={15} color={colors.warning} />
            <Text style={[styles.noteText, { color: colors.warning }]}>
              {message}
            </Text>
          </View>
        ))}
        {notes.advisory.length ? (
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            يمكن تحسينه: {notes.advisory.join(" · ")}
          </Text>
        ) : null}
        {mayWrite ? (
          <View style={styles.actionRow}>
            <ActionButton
              label={gate ? "إكمال البيانات" : "تعديل المنتج"}
              icon="edit-3"
              onPress={openEditor}
            />
            <ActionButton
              label="نشر"
              icon="send"
              secondary
              disabled={Boolean(gate)}
              onPress={startPublish}
            />
          </View>
        ) : (
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            يمكنك قراءة تفاصيل المنتج، والتعديل والنشر يتاحان لمالك مساحة العمل
            والمشرفين.
          </Text>
        )}
      </Panel>

      <Panel>
        <SectionTitle
          title="نص المنشور"
          action={
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="نسخ نص المنشور"
              hitSlop={8}
              onPress={copyPublicationText}
              style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}
            >
              <View style={styles.inlineAction}>
                <Icon name="copy" size={15} color={colors.primary} />
                <Text
                  style={[styles.inlineActionText, { color: colors.primary }]}
                >
                  نسخ
                </Text>
              </View>
            </Pressable>
          }
        />
        {/*
          The server composes this text and the publish dialog posts it, so
          quoting it verbatim is the whole point: what the merchant reads here is
          what goes out. Composition on the client is how the two drifted apart.
        */}
        <Text
          selectable
          style={[
            styles.publicationText,
            { color: colors.foreground, backgroundColor: colors.secondary },
          ]}
        >
          {product.publicationText}
        </Text>
        {product.postTextSource === "ai" ? (
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            نص ولّده الذكاء الاصطناعي واعتمدته
            {product.postTextUpdatedAt
              ? ` · ${formatArabicDateTime(product.postTextUpdatedAt)}`
              : ""}
          </Text>
        ) : product.postTextSource === "manual" ? (
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            نص كتبته أنت
            {product.postTextUpdatedAt
              ? ` · ${formatArabicDateTime(product.postTextUpdatedAt)}`
              : ""}
          </Text>
        ) : null}
      </Panel>

      <Panel>
        <SectionTitle title="سجل النشر" />
        {publicationHistory.length ? (
          publicationHistory.map((publication) => (
            <View
              key={publication.id}
              style={[styles.row, { borderTopColor: colors.border }]}
            >
              <View style={styles.rowCopy}>
                <Text style={[styles.rowTitle, { color: colors.foreground }]}>
                  {publication.channelLabel}
                </Text>
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  {formatArabicDateTime(publication.at) ?? publication.at}
                </Text>
              </View>
              {publication.openable ? (
                <Pressable
                  accessibilityRole="link"
                  accessibilityLabel={`فتح منشور ${publication.channelLabel}`}
                  hitSlop={8}
                  onPress={() => openPermalink(publication.permalink!)}
                  style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}
                >
                  <View style={styles.inlineAction}>
                    <Icon
                      name="external-link"
                      size={15}
                      color={colors.primary}
                    />
                    <Text
                      style={[
                        styles.inlineActionText,
                        { color: colors.primary },
                      ]}
                    >
                      فتح
                    </Text>
                  </View>
                </Pressable>
              ) : (
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  بلا رابط
                </Text>
              )}
            </View>
          ))
        ) : (
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            لم يُنشر هذا المنتج بعد. سيظهر هنا كل نشر مع رابط المنشور.
          </Text>
        )}
        {product.postIds.length ? (
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            مرتبط بـ{formatArabicNumber(product.postIds.length)} منشور في مساحة
            العمل.
          </Text>
        ) : null}
      </Panel>

      <Panel>
        <SectionTitle title="المخزون" />
        {product.inventoryTracked ? (
          <>
            <View style={styles.statRow}>
              <View style={styles.stat}>
                <Text style={[styles.statValue, { color: colors.foreground }]}>
                  {formatArabicNumber(product.stockOnHand)}
                </Text>
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  في المخزون
                </Text>
              </View>
              <View style={styles.stat}>
                <Text style={[styles.statValue, { color: colors.foreground }]}>
                  {formatArabicNumber(product.stockReserved)}
                </Text>
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  محجوز للطلبات
                </Text>
              </View>
              <View style={styles.stat}>
                <Text
                  style={[
                    styles.statValue,
                    { color: lowStock ? colors.warning : colors.foreground },
                  ]}
                >
                  {formatArabicNumber(availableStock)}
                </Text>
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  متاح للبيع
                </Text>
              </View>
            </View>
            {lowStock ? (
              <Text style={[styles.helper, { color: colors.warning }]}>
                المخزون المتاح عند حد التنبيه أو دونه
                {product.lowStockThreshold > 0
                  ? ` (${formatArabicNumber(product.lowStockThreshold)})`
                  : ""}
                .
              </Text>
            ) : null}
            {movements.length ? (
              <>
                <Text style={[styles.subheading, { color: colors.foreground }]}>
                  آخر الحركات
                </Text>
                {movements.slice(0, 10).map((movement) => (
                  <View
                    key={movement.id}
                    style={[styles.row, { borderTopColor: colors.border }]}
                  >
                    <View style={styles.rowCopy}>
                      <Text
                        style={[styles.rowTitle, { color: colors.foreground }]}
                      >
                        {movement.label}
                      </Text>
                      <Text
                        style={[
                          styles.helper,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        {formatArabicDateTime(movement.at) ?? movement.at}
                        {movement.reason.trim() ? ` · ${movement.reason}` : ""}
                      </Text>
                    </View>
                    <Text
                      style={[
                        styles.rowValue,
                        {
                          color:
                            movement.direction === "in"
                              ? colors.primary
                              : movement.direction === "out"
                                ? colors.warning
                                : colors.mutedForeground,
                        },
                      ]}
                    >
                      {movement.deltaLabel}
                    </Text>
                  </View>
                ))}
              </>
            ) : movementsQuery.isPending ? (
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                جارٍ تحميل حركات المخزون…
              </Text>
            ) : movementsQuery.isError ? (
              <Text style={[styles.helper, { color: colors.warning }]}>
                {formatUserErrorMessage(
                  movementsQuery.error,
                  "تعذّر تحميل حركات المخزون.",
                )}
              </Text>
            ) : (
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                لا توجد حركات مخزون مسجلة.
              </Text>
            )}
          </>
        ) : (
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            المخزون غير متتبَّع لهذا المنتج. فعّل التتبع من محرر المنتج إن كنت تبيع
            بكميات محدودة.
          </Text>
        )}
      </Panel>

      <Panel>
        <SectionTitle title="سجل التغييرات" />
        {changes.length ? (
          changes.slice(0, 20).map((change) => (
            <View
              key={change.id}
              style={[styles.row, { borderTopColor: colors.border }]}
            >
              <View style={styles.rowCopy}>
                <Text style={[styles.rowTitle, { color: colors.foreground }]}>
                  {change.label}
                </Text>
                {/* A media list or a structured value has no honest one-line
                    before/after, so the row names the change without pretending
                    to quote it. */}
                {change.opaque ? null : (
                  <Text
                    style={[styles.helper, { color: colors.mutedForeground }]}
                  >
                    {change.before} ← {change.after}
                  </Text>
                )}
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  {change.sourceLabel} ·{" "}
                  {formatArabicDateTime(change.at) ?? change.at}
                </Text>
              </View>
            </View>
          ))
        ) : changesQuery.isPending ? (
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            جارٍ تحميل سجل التغييرات…
          </Text>
        ) : changesQuery.isError ? (
          <Text style={[styles.helper, { color: colors.warning }]}>
            {formatUserErrorMessage(
              changesQuery.error,
              "تعذّر تحميل سجل التغييرات.",
            )}
          </Text>
        ) : (
          <Text style={[styles.helper, { color: colors.mutedForeground }]}>
            لا توجد تغييرات مسجلة بعد. تُسجل هنا كل تعديل ومصدره.
          </Text>
        )}
      </Panel>
    </Page>
  );
}

const backTarget = {
  href: "/product-catalog" as const,
  label: "الكتالوج",
  onPress: () => navigateBack("/product-catalog"),
};

const styles = StyleSheet.create({
  loading: { alignItems: "center", paddingVertical: 24 },
  helper: { fontSize: 12, lineHeight: 18 },
  body: { fontSize: 14, lineHeight: 22 },
  priceLine: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 10,
  },
  marginChip: {
    fontSize: 12,
    fontWeight: "800",
    borderRadius: 8,
    overflow: "hidden",
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  price: { fontSize: 20, fontWeight: "800" },
  mediaRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  mediaItem: { width: 84 },
  videoTile: {
    alignItems: "center",
    borderRadius: 12,
    gap: 4,
    height: 84,
    justifyContent: "center",
    width: 84,
  },
  pillRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  gate: { fontSize: 14, fontWeight: "700", lineHeight: 22 },
  noteRow: { alignItems: "flex-start", flexDirection: "row", gap: 6 },
  noteText: { flex: 1, fontSize: 12, lineHeight: 18 },
  actionRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  inlineAction: { alignItems: "center", flexDirection: "row", gap: 4 },
  inlineActionText: { fontSize: 13, fontWeight: "700" },
  publicationText: {
    borderRadius: 12,
    fontSize: 14,
    lineHeight: 24,
    padding: 12,
  },
  row: {
    alignItems: "flex-start",
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
    paddingTop: 8,
  },
  rowCopy: { flex: 1, gap: 2 },
  rowTitle: { fontSize: 13, fontWeight: "700" },
  rowValue: { fontSize: 13, fontWeight: "700" },
  statRow: { flexDirection: "row", gap: 12 },
  stat: { alignItems: "center", flex: 1, gap: 2 },
  statValue: { fontSize: 18, fontWeight: "800" },
  subheading: { fontSize: 13, fontWeight: "700", paddingTop: 4 },
});
