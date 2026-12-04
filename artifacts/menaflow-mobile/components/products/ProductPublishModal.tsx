import React, { useEffect, useState } from "react";
import { router } from "expo-router";
import {
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { showAppNotice } from "@/components/AppFeedback";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { ActionButton } from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import { INSTAGRAM_CAPTION_LIMIT } from "@/lib/catalog-card";
import { formatArabicDateTime, formatArabicNumber } from "@/lib/formatting";
import type {
  CatalogProduct,
  PublishableAccount,
} from "@/lib/product-catalog-api";
import { formatUserErrorMessage } from "@/lib/user-error-message";

function ProductPublicationHistory({
  history,
  accounts = [],
}: {
  history: CatalogProduct["publicationHistory"];
  accounts?: PublishableAccount[];
}) {
  const colors = useColors();
  if (!history?.length) return null;

  return (
    <View style={styles.historyBlock}>
      <Text style={[styles.description, { color: colors.warning }]}>
        سجل النشر السابق · إعادة النشر تنشئ منشورًا جديدًا
      </Text>
      {history.slice(0, 4).map((publication, index) => {
        const accountName = accounts.find(
          (account) =>
            account.channel === publication.channel &&
            account.accountId === publication.accountId,
        )?.accountName;
        return (
          <View
            key={`${publication.channel}:${publication.accountId}:${publication.createdAt}:${index}`}
            style={styles.historyRow}
          >
            <Text
              style={[styles.description, { color: colors.mutedForeground }]}
            >
              {publication.channel === "facebook" ? "فيسبوك" : "إنستغرام"}
              {accountName ? ` · ${accountName}` : ""} ·{" "}
              {formatArabicDateTime(
                publication.completedAt ?? publication.createdAt,
              ) ?? "وقت غير محدد"}
            </Text>
            {publication.permalink ? (
              <Pressable
                accessibilityRole="link"
                accessibilityLabel={`فتح منشور ${publication.channel === "facebook" ? "فيسبوك" : "إنستغرام"} السابق`}
                hitSlop={10}
                onPress={(event) => {
                  event.stopPropagation();
                  const permalink = publication.permalink;
                  if (!permalink) return;
                  void Linking.openURL(permalink).catch(() =>
                    showAppNotice({
                      title: "تعذر فتح المنشور",
                      message: "تحقق من اتصال الإنترنت.",
                      tone: "error",
                    }),
                  );
                }}
              >
                <Text style={[styles.link, { color: colors.primary }]}>
                  فتح المنشور
                </Text>
              </Pressable>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

export const ProductPublishModal = React.memo(function ProductPublishModal({
  visible,
  isPending,
  textActionsPending,
  selectedProducts,
  selectedTargetsCount,
  connectedAccounts,
  accountsLoading,
  accountsError,
  publishError,
  draftPostTexts,
  generatingPostTextId,
  postTextError,
  onChangePostText,
  onGeneratePostText,
  onResetPostText,
  selectedTargetKeys,
  instagramMediaMissing,
  repeatedPublicationCount,
  renderThumbnail,
  onToggleTarget,
  onStartPublication,
  onClose,
}: {
  visible: boolean;
  isPending: boolean;
  /** A text generation or reset is running; publishing must wait for it. */
  textActionsPending: boolean;
  selectedProducts: CatalogProduct[];
  selectedTargetsCount: number;
  connectedAccounts: PublishableAccount[];
  accountsLoading: boolean;
  accountsError: unknown;
  publishError: string | null;
  /** Edits the merchant made in this dialog, by product id. */
  draftPostTexts: Record<string, string>;
  generatingPostTextId: string | null;
  postTextError: { productId: string; message: string } | null;
  onChangePostText: (productId: string, text: string) => void;
  onGeneratePostText: (product: CatalogProduct) => void;
  onResetPostText: (productId: string) => void;
  selectedTargetKeys: Set<string>;
  instagramMediaMissing: boolean;
  repeatedPublicationCount: number;
  renderThumbnail: (media: { id: string; url: string }, label: string) => React.ReactNode;
  onToggleTarget: (key: string) => void;
  onStartPublication: () => void;
  onClose: () => void;
}) {
  const colors = useColors();
  // Reviewing the text is the reason this dialog exists, so a single product
  // opens with the editor in sight. A batch stays collapsed: nine editors at
  // once is a wall, and the merchant is choosing destinations there.
  const [previewExpanded, setPreviewExpanded] = useState(
    selectedProducts.length === 1,
  );
  // Both text actions throw away something the merchant may have written: the
  // draft in the box, or the text already stored on the product. The question is
  // asked inline rather than in an alert, so it sits under the box it is about
  // and needs no second modal on top of this one.
  const [pendingTextAction, setPendingTextAction] = useState<
    { productId: string; kind: "generate" | "reset" } | null
  >(null);
  const confirmTextAction = () => {
    const pending = pendingTextAction;
    if (!pending) return;
    setPendingTextAction(null);
    if (pending.kind === "generate") {
      const product = selectedProducts.find(
        (candidate) => candidate.id === pending.productId,
      );
      if (product) onGeneratePostText(product);
      return;
    }
    onResetPostText(pending.productId);
  };

  useEffect(() => {
    if (visible) {
      setPreviewExpanded(selectedProducts.length === 1);
      setPendingTextAction(null);
    }
  }, [visible, selectedProducts.length]);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={() => {
        if (!isPending) onClose();
      }}
    >
      <View style={[styles.modalOverlay, { backgroundColor: colors.overlay }]}>
        {/* The post text is edited in a multi-line box near the bottom: without
            this the keyboard covers the line being typed. */}
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          style={styles.dialogAvoider}
        >
        <View
          style={[
            styles.dialog,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          <View style={styles.modalHeader}>
            <Text style={[styles.modalTitle, { color: colors.foreground }]}>
              مراجعة وجدولة النشر
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="إغلاق مراجعة النشر"
              hitSlop={8}
              style={styles.modalCloseButton}
              onPress={() => {
                if (!isPending) onClose();
              }}
            >
              <Icon name="x" size={20} color={colors.foreground} />
            </Pressable>
          </View>
          <ScrollView
            contentContainerStyle={styles.form}
            // Without this the first tap after typing only closes the keyboard,
            // so «إعادة توليد النص» read as a dead link.
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
          >
            <Text style={[styles.helper, { color: colors.mutedForeground }]}>
              ستنشأ عملية مستقلة لكل منتج وحساب. المنتجات المحددة:{" "}
              {formatArabicNumber(selectedProducts.length)} · إجمالي العمليات:{" "}
              {formatArabicNumber(selectedProducts.length * selectedTargetsCount)}.
            </Text>
            <View
              style={[
                styles.publicationReview,
                {
                  borderColor: colors.border,
                  backgroundColor: colors.background,
                },
              ]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: previewExpanded }}
                onPress={() => setPreviewExpanded((expanded) => !expanded)}
                style={styles.previewToggle}
              >
                <View style={styles.previewHeadingCopy}>
                  <Text
                    style={[styles.accountName, { color: colors.foreground }]}
                  >
                    معاينة محتوى المنشورات
                  </Text>
                  {/* Not rendered at all when expanded: an empty Text still
                      takes a line, and it pushed the toggle off its own line. */}
                  {previewExpanded ? null : (
                    <Text
                      numberOfLines={2}
                      style={[styles.helper, { color: colors.mutedForeground }]}
                    >
                      {selectedProducts
                        .slice(0, 3)
                        .map((product) => product.name)
                        .join("، ")}
                      {selectedProducts.length > 3
                        ? ` · و${formatArabicNumber(selectedProducts.length - 3)} أخرى`
                        : ""}
                    </Text>
                  )}
                </View>
                <Icon
                  name={previewExpanded ? "chevron-up" : "chevron-down"}
                  size={16}
                  color={colors.primary}
                />
              </Pressable>
              {previewExpanded ? (
                selectedProducts.map((product) => (
                  <View
                    key={product.id}
                    style={[
                      styles.reviewProduct,
                      { borderTopColor: colors.border },
                    ]}
                  >
                    {/* Always, even for one product: expanding the review used
                        to hide the only place the product's name appeared. */}
                    <Text
                      style={[styles.accountName, { color: colors.foreground }]}
                    >
                      {product.name}
                    </Text>
                    {/* Editable: whatever stands here is what gets published, so
                        the merchant reviews the actual words and not a summary
                        of them. Generation happens on the server and comes back
                        already saved; local edits are saved before publishing. */}
                    {(() => {
                      const text =
                        draftPostTexts[product.id] ?? product.publicationText;
                      const generating = generatingPostTextId === product.id;
                      const tooLong = text.length > INSTAGRAM_CAPTION_LIMIT;
                      const edited = text !== product.publicationText;
                      return (
                        <>
                          <TextInput
                            multiline
                            value={text}
                            onChangeText={(value) =>
                              onChangePostText(product.id, value)
                            }
                            editable={!isPending && !generating}
                            textAlign="right"
                            accessibilityLabel={`نص منشور ${product.name}`}
                            style={[
                              styles.postTextInput,
                              {
                                color: colors.foreground,
                                borderColor: colors.border,
                                backgroundColor: colors.background,
                              },
                            ]}
                          />
                          <View style={styles.postTextToolbar}>
                            <Text
                              style={[
                                styles.helper,
                                {
                                  color: tooLong
                                    ? colors.destructive
                                    : colors.mutedForeground,
                                },
                              ]}
                            >
                              {formatArabicNumber(text.length)} /{" "}
                              {formatArabicNumber(INSTAGRAM_CAPTION_LIMIT)}
                            </Text>
                            <Pressable
                              accessibilityRole="button"
                              disabled={isPending || textActionsPending}
                              onPress={() => {
                                if (edited && text.trim() !== "") {
                                  setPendingTextAction({
                                    productId: product.id,
                                    kind: "generate",
                                  });
                                  return;
                                }
                                onGeneratePostText(product);
                              }}
                              hitSlop={8}
                            >
                              <Text
                                style={[
                                  styles.link,
                                  {
                                    color:
                                      isPending || generating
                                        ? colors.mutedForeground
                                        : colors.primary,
                                  },
                                ]}
                              >
                                {generating
                                  ? "جارٍ توليد النص…"
                                  : product.postTextSource === "ai" ||
                                      edited
                                    ? "إعادة توليد النص"
                                    : "توليد نص تسويقي"}
                              </Text>
                            </Pressable>
                            {edited || product.postText ? (
                              <Pressable
                                accessibilityRole="button"
                                disabled={isPending || textActionsPending}
                                onPress={() =>
                                  setPendingTextAction({
                                    productId: product.id,
                                    kind: "reset",
                                  })
                                }
                                hitSlop={8}
                              >
                                <Text
                                  style={[
                                    styles.link,
                                    { color: colors.mutedForeground },
                                  ]}
                                >
                                  استعادة التلقائي
                                </Text>
                              </Pressable>
                            ) : null}
                          </View>
                          {pendingTextAction?.productId === product.id ? (
                            <View
                              style={[
                                styles.textConfirm,
                                {
                                  borderColor: colors.border,
                                  backgroundColor: colors.card,
                                },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.helper,
                                  { color: colors.foreground },
                                ]}
                              >
                                {pendingTextAction.kind === "generate"
                                  ? "سيحل النص المولَّد محل ما كتبته في الصندوق الآن."
                                  : "سيُحذف النص المحفوظ لهذا المنتج ويعود النص المركّب من بياناته."}
                              </Text>
                              <View style={styles.textConfirmActions}>
                                <Pressable
                                  accessibilityRole="button"
                                  hitSlop={8}
                                  onPress={confirmTextAction}
                                >
                                  <Text
                                    style={[
                                      styles.link,
                                      { color: colors.destructive },
                                    ]}
                                  >
                                    تأكيد الاستبدال
                                  </Text>
                                </Pressable>
                                <Pressable
                                  accessibilityRole="button"
                                  hitSlop={8}
                                  onPress={() => setPendingTextAction(null)}
                                >
                                  <Text
                                    style={[
                                      styles.link,
                                      { color: colors.mutedForeground },
                                    ]}
                                  >
                                    إلغاء
                                  </Text>
                                </Pressable>
                              </View>
                            </View>
                          ) : null}
                          {postTextError?.productId === product.id ? (
                            <Text
                              accessibilityRole="alert"
                              style={[
                                styles.helper,
                                { color: colors.destructive },
                              ]}
                            >
                              {postTextError.message}
                            </Text>
                          ) : null}
                        </>
                      );
                    })()}
                    {previewExpanded && product.id === selectedProducts[0]?.id ? (
                      <Text
                        style={[styles.helper, { color: colors.mutedForeground }]}
                      >
                        النبرة: تسويقية من دون مبالغة · كل توليد يستهلك وحدة واحدة من حصة
                        الذكاء الاصطناعي.
                      </Text>
                    ) : null}
                    {product.mediaPreviews.length ? (
                      <View style={styles.productMediaList}>
                        {product.mediaPreviews.slice(0, 4).map((media, index) =>
                          media.mediaType === "image" ? (
                            <React.Fragment key={media.id}>
                              {renderThumbnail(
                                media,
                                // Numbered: four identical labels told a screen
                                // reader four times «معاينة صورة» and nothing
                                // about which picture was which.
                                `معاينة صورة ${formatArabicNumber(index + 1)} من ${formatArabicNumber(Math.min(product.mediaPreviews.length, 4))} — ${product.name}`,
                              )}
                            </React.Fragment>
                          ) : (
                            <View
                              key={media.id}
                              style={[
                                styles.videoPlaceholder,
                                { backgroundColor: colors.accent },
                              ]}
                            >
                              <Icon name="play" size={22} color={colors.primary} />
                            </View>
                          ),
                        )}
                      </View>
                    ) : null}
                    {product.postIds.length ? (
                      <Text style={[styles.helper, { color: colors.warning }]}>
                        مرتبط بـ {formatArabicNumber(product.postIds.length)} منشور
                        سابق.
                      </Text>
                    ) : null}
                    <ProductPublicationHistory
                      history={product.publicationHistory}
                      accounts={connectedAccounts}
                    />
                  </View>
                ))
              ) : (
                <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                  افتح المعاينة لمراجعة النص والصور قبل الجدولة.
                </Text>
              )}
            </View>
            <View style={styles.targetSectionHeader}>
              <Text style={[styles.accountName, { color: colors.foreground }]}>
                اختر حسابات النشر
              </Text>
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                المحدد: {formatArabicNumber(selectedTargetsCount)} من{" "}
                {formatArabicNumber(connectedAccounts.length)}
              </Text>
            </View>
            {!accountsLoading &&
            !accountsError &&
            connectedAccounts.length > 0 &&
            selectedTargetsCount === 0 ? (
              // The button below is disabled at zero, so without this line the
              // screen reads «0 حساب» with no explanation of what to do.
              <Text style={[styles.helper, { color: colors.warning }]}>
                اختر حسابًا واحدًا على الأقل قبل المتابعة.
              </Text>
            ) : null}
            {accountsError ? (
              <Text
                accessibilityRole="alert"
                style={[styles.helper, { color: colors.destructive }]}
              >
                {formatUserErrorMessage(
                  accountsError,
                  "تعذر تحميل الحسابات المتصلة.",
                )}
              </Text>
            ) : null}
            {accountsLoading ? (
              <Text style={[styles.helper, { color: colors.mutedForeground }]}>
                جارٍ تحميل الحسابات المتصلة...
              </Text>
            ) : connectedAccounts.length ? (
              connectedAccounts.map((account) => {
                const key = `${account.channel}:${account.accountId}`;
                const ready = account.authorizationStatus === "ready";
                const checked = selectedTargetKeys.has(key);
                return (
                  <Pressable
                    key={key}
                    accessibilityRole="checkbox"
                    accessibilityLabel={`${account.channel === "facebook" ? "فيسبوك" : "إنستغرام"}: ${account.accountName}`}
                    accessibilityState={{ checked, disabled: !ready }}
                    disabled={!ready || isPending}
                    onPress={() => onToggleTarget(key)}
                    style={[
                      styles.accountOption,
                      {
                        borderColor: checked ? colors.primary : colors.border,
                        opacity: ready ? 1 : 0.6,
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.checkbox,
                        {
                          borderColor: checked ? colors.primary : colors.border,
                          backgroundColor: checked
                            ? colors.primary
                            : "transparent",
                        },
                      ]}
                    >
                      {checked ? (
                        <Icon
                          name="check"
                          size={13}
                          color={colors.primaryForeground}
                        />
                      ) : null}
                    </View>
                    <View style={styles.accountDetails}>
                      <Text
                        style={[
                          styles.accountName,
                          { color: colors.foreground },
                        ]}
                      >
                        {account.channel === "facebook" ? "فيسبوك" : "إنستغرام"}{" "}
                        · {account.accountName}
                      </Text>
                      <Text
                        style={[
                          styles.helper,
                          { color: ready ? colors.primary : colors.warning },
                        ]}
                      >
                        {ready
                          ? "متصل وجاهز للنشر"
                          : "يحتاج إلى إعادة التحقق من الاتصال أو الصلاحيات"}
                      </Text>
                    </View>
                    <Icon
                      name={
                        account.channel === "facebook"
                          ? "facebook"
                          : "instagram"
                      }
                      size={20}
                      color={colors.primary}
                    />
                  </Pressable>
                );
              })
            ) : (
              <View style={{ gap: 10 }}>
                <Text style={[styles.helper, { color: colors.warning }]}>
                  لا توجد حسابات جاهزة. اربط فيسبوك أو إنستغرام أولًا.
                </Text>
                <ActionButton
                  label="ربط حسابات النشر"
                  icon="link-2"
                  compact
                  onPress={() => {
                    onClose();
                    router.push("/(tabs)/more/accounts");
                  }}
                />
              </View>
            )}
            {instagramMediaMissing ? (
              <Text
                accessibilityRole="alert"
                style={[styles.helper, { color: colors.destructive }]}
              >
                لا يمكن النشر على إنستغرام: أضف صورة أو فيديو لكل منتج محدد، أو
                أزل إنستغرام من الحسابات المختارة.
              </Text>
            ) : null}
            {repeatedPublicationCount > 0 ? (
              <Text
                accessibilityRole="alert"
                style={[styles.helper, { color: colors.warning }]}
              >
                سبق نشر {formatArabicNumber(repeatedPublicationCount)} من
                المنتجات المحددة على الحساب نفسه. المتابعة ستنشئ منشورًا جديدًا
                ولن تعدّل المنشور السابق.
              </Text>
            ) : null}
          </ScrollView>
          {/* The primary action stays under the thumb: with nine products
              reviewed, a button at the end of a long scroll is a button the
              merchant has to go looking for. */}
          <View style={[styles.footer, { borderTopColor: colors.border }]}>
            {publishError ? (
              <Text
                accessibilityRole="alert"
                style={[styles.helper, { color: colors.destructive }]}
              >
                {publishError}
              </Text>
            ) : null}
            <ActionButton
              label={
                generatingPostTextId
                  ? // The button is held while a draft is being written; saying
                    // «جارٍ جدولة النشر» there would name the wrong work.
                    "جارٍ توليد نص المنشور..."
                  : isPending
                    ? "جارٍ جدولة عمليات النشر..."
                    : textActionsPending
                      ? // A reset is too quick to announce, but a disabled
                        // button with the normal label reads as broken.
                        "جارٍ تحديث نص المنشور..."
                      : repeatedPublicationCount > 0
                        ? `تأكيد إنشاء منشورات جديدة · ${formatArabicNumber(selectedProducts.length)} منتج`
                        : `جدولة ${formatArabicNumber(selectedProducts.length)} منتجًا على ${formatArabicNumber(selectedTargetsCount)} حساب`
              }
              icon={isPending ? "refresh-cw" : "send"}
              disabled={
                isPending ||
                textActionsPending ||
                selectedTargetsCount === 0 ||
                selectedProducts.length === 0 ||
                instagramMediaMissing
              }
              onPress={onStartPublication}
            />
            <ActionButton
              label="إلغاء"
              icon="x"
              secondary
              disabled={isPending}
              onPress={onClose}
            />
          </View>
        </View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
});

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    justifyContent: "center",
    padding: 16,
  },
  dialogAvoider: {
    flex: 1,
    justifyContent: "center",
  },
  footer: {
    gap: 10,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  dialog: {
    maxHeight: "90%",
    borderWidth: 1,
    borderRadius: 18,
    padding: 16,
    gap: 12,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: "800",
    textAlign: "right",
  },
  modalCloseButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  form: {
    gap: 12,
    paddingBottom: 16,
  },
  helper: {
    fontSize: 13.5,
    lineHeight: 20,
    textAlign: "right",
  },
  description: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: "right",
  },
  link: {
    fontSize: 13,
    fontWeight: "700",
    textAlign: "right",
  },
  publicationReview: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
    gap: 10,
  },
  previewToggle: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  previewHeadingCopy: { flex: 1, minWidth: 0, gap: 2 },
  postTextInput: {
    minHeight: 96,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    lineHeight: 22,
    textAlignVertical: "top",
  },
  postTextToolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    flexWrap: "wrap",
  },
  textConfirm: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
    gap: 8,
  },
  textConfirmActions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 18,
  },
  targetSectionHeader: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  reviewProduct: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    gap: 8,
  },
  productMediaList: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  videoPlaceholder: {
    width: 68,
    height: 68,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  accountOption: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderRadius: 13,
    padding: 12,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 7,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  accountDetails: {
    flex: 1,
    gap: 2,
  },
  accountName: {
    fontSize: 14.5,
    fontWeight: "800",
    textAlign: "right",
  },
  historyBlock: {
    gap: 4,
  },
  historyRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
});
