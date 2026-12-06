import React, { useEffect, useMemo, useState } from "react";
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
import {
  getGetSubscriptionQueryKey,
  useGetSubscription,
} from "@workspace/api-client-react";
import { showAppNotice } from "@/components/AppFeedback";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { ActionButton } from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import {
  INSTAGRAM_CAPTION_LIMIT,
  previousPublications,
  publicationBlockerNotice,
  publicationJobErrorLabel,
  publicationJobStatusLabel,
  publicationProgress,
  publicationQuota,
  reviewProductIssue,
} from "@/lib/catalog-card";
import {
  arabicCountPhrase,
  formatArabicDateTime,
  formatArabicNumber,
} from "@/lib/formatting";
import type {
  CatalogProduct,
  ProductPublicationSnapshot,
  PublishableAccount,
} from "@/lib/product-catalog-api";
import { productAvailabilityLabel } from "@/lib/product-comparison";
import type { ProductPostTone } from "@/lib/product-catalog-api";

/**
 * The four voices the generation endpoint accepts, worded the way a merchant
 * would describe them rather than the way the API names them.
 *
 * The values must stay in step with the server's `TONE_LABELS` — a tone the
 * server does not know is a 400 the merchant cannot act on.
 */
const POST_TEXT_TONES: ReadonlyArray<{ value: ProductPostTone; label: string }> = [
  { value: "promotional", label: "تسويقية" },
  { value: "friendly", label: "ودّية" },
  { value: "professional", label: "رسمية" },
  { value: "concise", label: "مختصرة" },
];
import { formatUserErrorMessage } from "@/lib/user-error-message";

/**
 * One confirmation screen, three questions: what will be published, where, and
 * what happens after the tap.
 *
 * Everything that answered none of them was removed rather than restyled: the
 * duplicated operation counts (three places for one number), the collapsible
 * review header, the linked-posts line, the four-row publication history, and
 * the second «إلغاء» next to a close button that already exists.
 *
 * What was added is the same test: the price and the availability are shown as
 * facts beside the text instead of only inside its prose, the destinations are
 * chips rather than full rows, the remaining post quota is stated before the tap
 * instead of after a 409, and a repeat is named by channel and day rather than
 * counted.
 */

function channelLabel(channel: string): string {
  return channel === "facebook" ? "فيسبوك" : "إنستغرام";
}

function accountKey(account: { channel: string; accountId: string }): string {
  return `${account.channel}:${account.accountId}`;
}

/** Opening a post is the one action a merchant takes from this dialog. */
function openPublishedPost(url: string) {
  void Linking.openURL(url).catch(() =>
    showAppNotice({
      title: "تعذر فتح المنشور",
      message: "تحقق من اتصال الإنترنت.",
      tone: "error",
    }),
  );
}

/**
 * What the dialog shows once the batch is in the queue.
 *
 * The dialog used to close on the 202 and hand the merchant a toast, so the only
 * evidence that anything was happening was a line appearing somewhere below on
 * a screen he had just backed out of. Here he watches the same rows the queue
 * writes, and can close whenever he likes — the queue does not depend on the
 * screen being open.
 */
function PublishProgress({
  snapshot,
  loading,
  error,
  products,
}: {
  snapshot: ProductPublicationSnapshot | null;
  loading: boolean;
  error: string | null;
  products: CatalogProduct[];
}) {
  const colors = useColors();
  const names = new Map(products.map((product) => [product.id, product.name]));
  const progress = snapshot ? publicationProgress(snapshot.summary) : null;

  if (error) {
    return (
      <Text accessibilityRole="alert" style={[styles.helper, { color: colors.destructive }]}>
        {error}
      </Text>
    );
  }
  if (!snapshot) {
    return (
      <Text style={[styles.helper, { color: colors.mutedForeground }]}>
        {loading ? "جارٍ بدء النشر..." : "لم تبدأ أي عملية بعد."}
      </Text>
    );
  }
  return (
    <View style={styles.progressList}>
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
        {progress?.state === "empty"
          ? "لم تُسجَّل أي عملية لهذه الدفعة."
          : progress?.state === "complete"
            ? `اكتمل النشر · ${formatArabicNumber(progress.successful)} من ${formatArabicNumber(progress.total)}`
            : progress?.state === "incomplete"
              ? `نُشر ${formatArabicNumber(progress.successful)} من ${formatArabicNumber(progress.total)} · يحتاج متابعة ${formatArabicNumber(progress.unattended)}`
              : `جارٍ النشر · اكتمل ${formatArabicNumber(progress?.settled ?? 0)} من ${formatArabicNumber(progress?.total ?? 0)}`}
      </Text>
      {snapshot.jobs.map((job) => {
        const settledElsewhere =
          job.status === "failed" || job.status === "action_required";
        return (
          <View
            key={job.id}
            style={[styles.progressRow, { borderColor: colors.border }]}
          >
            <View style={styles.progressRowHead}>
              <Text
                numberOfLines={1}
                style={[styles.progressName, { color: colors.foreground }]}
              >
                {names.get(job.productId) ?? "منتج"} · {channelLabel(job.channel)}
              </Text>
              <Text
                style={[
                  styles.helper,
                  {
                    color:
                      job.status === "published"
                        ? colors.primary
                        : settledElsewhere
                          ? colors.destructive
                          : colors.warning,
                  },
                ]}
              >
                {publicationJobStatusLabel(job.status)}
              </Text>
            </View>
            {job.permalink ? (
              <Pressable
                accessibilityRole="link"
                accessibilityLabel={`فتح منشور ${names.get(job.productId) ?? "المنتج"} على ${channelLabel(job.channel)}`}
                hitSlop={8}
                onPress={() => openPublishedPost(job.permalink as string)}
              >
                <Text style={[styles.link, { color: colors.primary }]}>
                  فتح المنشور
                </Text>
              </Pressable>
            ) : null}
            {job.error ? (
              <Text
                selectable
                style={[styles.helper, { color: colors.destructive }]}
              >
                {publicationJobErrorLabel(job.error) ?? job.error}
              </Text>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

export const ProductPublishModal = React.memo(function ProductPublishModal({
  visible,
  userId,
  isPending,
  phase,
  progress,
  progressLoading,
  progressError,
  retryPending,
  onRetryFailed,
  textActionsPending,
  selectedProducts,
  connectedAccounts,
  accountsLoading,
  accountsError,
  onRetryAccounts,
  selectedTargetKeys,
  onToggleTarget,
  publishError,
  draftPostTexts,
  generatingPostTextId,
  postTextError,
  onChangePostText,
  onGeneratePostText,
  onResetPostText,
  renderThumbnail,
  onStartPublication,
  onClose,
}: {
  visible: boolean;
  /** Shared with the plan screens, so the quota below is one cached request. */
  userId: string | null;
  isPending: boolean;
  /** `progress` once the queue has accepted the batch; `review` before that. */
  phase: "review" | "progress";
  progress: ProductPublicationSnapshot | null;
  progressLoading: boolean;
  progressError: string | null;
  retryPending: boolean;
  onRetryFailed: (jobIds: string[]) => void;
  /** A text generation or reset is running; publishing must wait for it. */
  textActionsPending: boolean;
  selectedProducts: CatalogProduct[];
  connectedAccounts: PublishableAccount[];
  accountsLoading: boolean;
  accountsError: unknown;
  onRetryAccounts: () => void;
  selectedTargetKeys: Set<string>;
  onToggleTarget: (key: string) => void;
  publishError: string | null;
  /** Edits the merchant made in this dialog, by product id. */
  draftPostTexts: Record<string, string>;
  generatingPostTextId: string | null;
  postTextError: { productId: string; message: string } | null;
  onChangePostText: (productId: string, text: string) => void;
  /**
   * `tone` is the merchant's choice from the picker beside the generate link.
   * It used to be hardcoded to «تسويقية» in the caller, which meant the
   * server's three other voices were unreachable from the only screen that
   * generates copy.
   */
  onGeneratePostText: (
    product: CatalogProduct,
    tone: ProductPostTone,
  ) => void;
  onResetPostText: (productId: string) => void;
  renderThumbnail: (
    media: { id: string; url: string },
    label: string,
  ) => React.ReactNode;
  onStartPublication: () => void;
  onClose: () => void;
}) {
  const colors = useColors();

  // Which product's editor is open. A single product is always open — reviewing
  // it is the reason the dialog exists; a batch opens its first row only.
  const [expandedProductId, setExpandedProductId] = useState<string | null>(null);
  /**
   * One tone for the whole dialog rather than one per product: a batch going to
   * the same audience should sound like one shop, and a picker per product
   * would be a second decision per row for a setting most merchants never
   * touch twice.
   */
  const [postTextTone, setPostTextTone] = useState<ProductPostTone>("promotional");
  const firstProductId = selectedProducts[0]?.id ?? null;

  /**
   * Both text actions throw away something the merchant may have written: the
   * draft in the box, or the text already stored on the product. The question is
   * asked inline, under the box it is about, so it needs no second modal on top
   * of this one.
   */
  const [pendingTextAction, setPendingTextAction] = useState<
    { productId: string; kind: "generate" | "reset" } | null
  >(null);

  useEffect(() => {
    if (!visible) return;
    setExpandedProductId(firstProductId);
    setPendingTextAction(null);
  }, [visible, firstProductId]);

  const targets = useMemo(
    () =>
      connectedAccounts.filter(
        (account) =>
          account.authorizationStatus === "ready" &&
          selectedTargetKeys.has(accountKey(account)),
      ),
    [connectedAccounts, selectedTargetKeys],
  );
  const readyAccountCount = connectedAccounts.filter(
    (account) => account.authorizationStatus === "ready",
  ).length;
  const requestedPosts = selectedProducts.length * targets.length;
  const instagramSelected = targets.some(
    (account) => account.channel === "instagram",
  );
  // The queue refuses a product missing any of name, price, currency,
  // availability or media — on Facebook as well as Instagram. The server says
  // which fields and in what words; the dialog only repeats it before the tap.
  const blockedNotice = publicationBlockerNotice(selectedProducts);

  const subscriptionQuery = useGetSubscription({
    query: {
      queryKey: [...getGetSubscriptionQueryKey(), userId ?? "local"],
      enabled: visible,
      retry: false,
    },
  });
  const quota = publicationQuota(subscriptionQuery.data, requestedPosts);
  // Blocking on a number read before the quota reset would refuse a merchant
  // whose plan just renewed. The line is shown whatever its age; only a reading
  // from this session is allowed to disable the button.
  const quotaFresh =
    subscriptionQuery.dataUpdatedAt > 0 &&
    Date.now() - subscriptionQuery.dataUpdatedAt < 60_000;
  const quotaBlocks = Boolean(quota?.exceeds) && quotaFresh;

  // One sentence for «what will happen»: either why the tap cannot go, or the
  // size of what it starts. Never both, never neither.
  const blocker =
    selectedProducts.length === 0
      ? "لم يعد هناك منتج محدد."
      : targets.length === 0
        ? "اختر حساباً واحداً على الأقل."
        : blockedNotice
          ? `«${blockedNotice.name}»: ${blockedNotice.messages.join(" · ") || "بيانات ناقصة"} — أكمل بيانات المنتج قبل النشر.${
              blockedNotice.others > 0
                ? ` و${formatArabicNumber(blockedNotice.others)} منتجات أخرى كذلك.`
                : ""
            }`
          : quotaBlocks && quota
            ? `الحصة لا تكفي: المتبقي ${formatArabicNumber(quota.remaining)} من ${formatArabicNumber(quota.limit)}، والمطلوب ${formatArabicNumber(quota.requested)}. قلّل المنتجات أو الحسابات، أو ارتقِ بالخطة.`
            : null;
  // `arabicCountPhrase` answers «واحد» for zero, which would read as a promise
  // to publish something when nothing is selected.
  const summary = requestedPosts === 0 ? "لا شيء سيُنشر بعد." : `${arabicCountPhrase(requestedPosts, {
    one: "منشور واحد",
    two: "منشوران",
    few: "منشورات",
    many: "منشوراً",
  })} على ${arabicCountPhrase(targets.length, {
    one: "حساب واحد",
    two: "حسابين",
    few: "حسابات",
    many: "حساباً",
  })}`;

  const confirmTextAction = () => {
    const pending = pendingTextAction;
    if (!pending) return;
    setPendingTextAction(null);
    if (pending.kind === "generate") {
      const product = selectedProducts.find(
        (candidate) => candidate.id === pending.productId,
      );
      if (product) onGeneratePostText(product, postTextTone);
      return;
    }
    onResetPostText(pending.productId);
  };

  const progressState = progress ? publicationProgress(progress.summary) : null;
  const failedJobIds = (progress?.jobs ?? [])
    .filter((job) => job.status === "failed")
    .map((job) => job.id);
  const progressTitle =
    progressState?.state === "complete"
      ? "تمّ النشر"
      : progressState?.state === "incomplete"
        ? "انتهى النشر مع مشكلات"
        : "جارٍ النشر";

  const busyLabel = generatingPostTextId
    ? "جارٍ توليد نص المنشور..."
    : isPending
      ? "جارٍ النشر..."
      : textActionsPending
        ? "جارٍ تحديث نص المنشور..."
        : "نشر الآن";

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={() => {
        if (!isPending) onClose();
      }}
    >
      <View style={[styles.overlay, { backgroundColor: colors.overlay }]}>
        {/* The post text is edited in a multi-line box near the bottom: without
            this the keyboard covers the line being typed. */}
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          style={styles.avoider}
        >
          <View
            style={[
              styles.dialog,
              { backgroundColor: colors.card, borderColor: colors.border },
            ]}
          >
            <View style={styles.header}>
              <View style={styles.headerCopy}>
                <Text style={[styles.title, { color: colors.foreground }]}>
                  {phase === "progress" ? progressTitle : "مراجعة النشر"}
                </Text>
                <Text style={[styles.subtitle, { color: colors.mutedForeground }]}>
                  {phase === "progress"
                    ? "الطابور يعمل الآن، والنتائج تظهر تحت تباعاً."
                    : "سيبدأ النشر بعد ثوانٍ. النص المعروض هو ما سيُنشر."}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  phase === "progress" ? "إغلاق متابعة النشر" : "إغلاق مراجعة النشر"
                }
                hitSlop={8}
                style={styles.closeButton}
                onPress={() => {
                  if (!isPending) onClose();
                }}
              >
                <Icon name="x" size={20} color={colors.foreground} />
              </Pressable>
            </View>

            <ScrollView
              contentContainerStyle={styles.form}
              // Without this the first tap after typing only closes the
              // keyboard, so «إعادة توليد النص» read as a dead link.
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
            >
              {phase === "progress" ? (
                <PublishProgress
                  snapshot={progress}
                  loading={progressLoading}
                  error={progressError}
                  products={selectedProducts}
                />
              ) : (
                <>
              {selectedProducts.map((product, index) => {
                const text = draftPostTexts[product.id] ?? product.publicationText;
                const expanded =
                  selectedProducts.length === 1 ||
                  expandedProductId === product.id;
                const generating = generatingPostTextId === product.id;
                const edited = text !== product.publicationText;
                const tooLong = text.length > INSTAGRAM_CAPTION_LIMIT;
                const issue = reviewProductIssue(product, {
                  instagramSelected,
                  text,
                });
                const issueLabel =
                  issue === "needs_media"
                    ? "يحتاج صورة أو فيديو"
                    : issue === "missing_fields"
                      ? `ناقص: ${product.publicationBlockerMessages.join(" · ") || "بيانات"}`
                      : issue === "text_too_long"
                        ? "النص أطول من حد إنستغرام"
                        : "جاهز";
                const previous = previousPublications(product, targets);
                // Unknown availability is left out of the facts line: «بلا سعر ·
                // غير محدد» says nothing the merchant can act on, and the badge
                // above already names it when it blocks publishing.
                const availability =
                  product.availability === "unknown"
                    ? null
                    : productAvailabilityLabel(product.availability);

                return (
                  <View
                    key={product.id}
                    style={[
                      styles.productBlock,
                      { borderColor: colors.border },
                      expanded ? { backgroundColor: colors.background } : null,
                    ]}
                  >
                    {selectedProducts.length > 1 ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityState={{ expanded }}
                        accessibilityLabel={`${product.name} · ${issueLabel}`}
                        style={styles.productRow}
                        onPress={() =>
                          setExpandedProductId((current) =>
                            current === product.id ? null : product.id,
                          )
                        }
                      >
                        <View style={styles.productRowCopy}>
                          <Text
                            numberOfLines={1}
                            style={[
                              styles.productName,
                              { color: colors.foreground },
                            ]}
                          >
                            {product.name}
                          </Text>
                          <Text
                            style={[
                              styles.helper,
                              {
                                color:
                                  issue === "ready"
                                    ? colors.mutedForeground
                                    : colors.destructive,
                              },
                            ]}
                          >
                            {issueLabel}
                          </Text>
                        </View>
                        <Icon
                          name={expanded ? "chevron-up" : "chevron-down"}
                          size={16}
                          color={colors.primary}
                        />
                      </Pressable>
                    ) : (
                      <Text
                        style={[
                          styles.productName,
                          { color: colors.foreground },
                        ]}
                      >
                        {product.name}
                      </Text>
                    )}

                    {expanded ? (
                      <>
                        {/* The facts the post must not contradict, beside the
                            prose instead of buried in it. */}
                        <Text
                          style={[styles.facts, { color: colors.foreground }]}
                        >
                          {product.priceLabel ?? "بلا سعر"}
                          {availability ? ` · ${availability}` : ""}
                        </Text>

                        <Text
                          style={[
                            styles.helper,
                            { color: colors.mutedForeground },
                          ]}
                        >
                          نص المنشور
                        </Text>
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
                              backgroundColor: colors.card,
                            },
                          ]}
                        />
                        {/*
                          The tone picker sits above the toolbar and only while
                          the text is not the merchant's own: once he has written
                          it, the picker would generate over his work, and the
                          link that does that already asks first.
                        */}
                        <View style={styles.toneRow}>
                          <Text
                            style={[
                              styles.helper,
                              { color: colors.mutedForeground },
                            ]}
                          >
                            نبرة التوليد:
                          </Text>
                          {POST_TEXT_TONES.map((option) => {
                            const selectedTone = postTextTone === option.value;
                            return (
                              <Pressable
                                key={option.value}
                                accessibilityRole="radio"
                                accessibilityState={{ selected: selectedTone }}
                                accessibilityLabel={`نبرة ${option.label}`}
                                disabled={isPending || textActionsPending}
                                hitSlop={6}
                                onPress={() => setPostTextTone(option.value)}
                                style={[
                                  styles.toneChip,
                                  {
                                    borderColor: selectedTone
                                      ? colors.primary
                                      : colors.border,
                                    backgroundColor: selectedTone
                                      ? colors.accent
                                      : "transparent",
                                  },
                                ]}
                              >
                                <Text
                                  style={[
                                    styles.toneChipText,
                                    {
                                      color: selectedTone
                                        ? colors.primary
                                        : colors.mutedForeground,
                                    },
                                  ]}
                                >
                                  {option.label}
                                </Text>
                              </Pressable>
                            );
                          })}
                        </View>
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
                              onGeneratePostText(product, postTextTone);
                            }}
                            hitSlop={8}
                          >
                            <Text
                              style={[
                                styles.link,
                                {
                                  color:
                                    isPending || textActionsPending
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
                              { borderColor: colors.border },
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
                        {product.mediaPreviews.length ? (
                          <View style={styles.mediaList}>
                            {product.mediaPreviews.slice(0, 4).map((media, position) =>
                              media.mediaType === "image" ? (
                                <React.Fragment key={media.id}>
                                  {renderThumbnail(
                                    media,
                                    `معاينة صورة ${formatArabicNumber(position + 1)} من ${formatArabicNumber(Math.min(product.mediaPreviews.length, 4))} — ${product.name}`,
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
                                  <Icon
                                    name="play"
                                    size={22}
                                    color={colors.primary}
                                  />
                                </View>
                              ),
                            )}
                          </View>
                        ) : null}

                        {previous.latest ? (
                          <View style={styles.repeatRow}>
                            <Icon
                              name="alert-circle"
                              size={15}
                              color={colors.warning}
                            />
                            <Text
                              style={[
                                styles.helper,
                                styles.repeatCopy,
                                { color: colors.warning },
                              ]}
                            >
                              سبق النشر على{" "}
                              {previous.channels
                                .map((channel) => channelLabel(channel))
                                .join(" و")}{" "}
                              ·{" "}
                              {formatArabicDateTime(previous.latest.at) ??
                                "بتاريخ غير محدد"}
                              . المتابعة تنشئ منشوراً جديداً ولا تعدّل السابق.
                            </Text>
                            {previous.latest.permalink ? (
                              <Pressable
                                accessibilityRole="link"
                                accessibilityLabel="فتح المنشور السابق"
                                hitSlop={10}
                                onPress={() => {
                                  const permalink = previous.latest?.permalink;
                                  if (permalink) openPublishedPost(permalink);
                                }}
                              >
                                <Text
                                  style={[
                                    styles.link,
                                    { color: colors.primary },
                                  ]}
                                >
                                  فتح السابق
                                </Text>
                              </Pressable>
                            ) : null}
                          </View>
                        ) : null}

                        {index === 0 ? (
                          <Text
                            style={[
                              styles.helper,
                              { color: colors.mutedForeground },
                            ]}
                          >
                            النبرة: تسويقية · كل توليد يستهلك وحدة واحدة من حصة
                            الذكاء الاصطناعي.
                          </Text>
                        ) : null}
                      </>
                    ) : null}
                  </View>
                );
              })}

              <View style={styles.sectionHeader}>
                <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
                  يُنشر على
                </Text>
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  {formatArabicNumber(targets.length)} من{" "}
                  {formatArabicNumber(readyAccountCount)}
                </Text>
              </View>

              {/* One of the four, never two at once: an error and «لا توجد
                  حسابات» said together read as two different problems. */}
              {accountsError ? (
                <View style={styles.accountError}>
                  <Text
                    accessibilityRole="alert"
                    style={[styles.helper, { color: colors.destructive }]}
                  >
                    {formatUserErrorMessage(
                      accountsError,
                      "تعذر تحميل الحسابات المتصلة.",
                    )}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    hitSlop={8}
                    disabled={accountsLoading}
                    onPress={onRetryAccounts}
                  >
                    <Text
                      style={[
                        styles.link,
                        {
                          color: accountsLoading
                            ? colors.mutedForeground
                            : colors.primary,
                        },
                      ]}
                    >
                      إعادة المحاولة
                    </Text>
                  </Pressable>
                </View>
              ) : accountsLoading ? (
                <Text
                  style={[styles.helper, { color: colors.mutedForeground }]}
                >
                  جارٍ تحميل الحسابات المتصلة...
                </Text>
              ) : connectedAccounts.length ? (
                <View style={styles.chips}>
                  {connectedAccounts.map((account) => {
                    const key = accountKey(account);
                    const ready = account.authorizationStatus === "ready";
                    const checked = selectedTargetKeys.has(key);
                    return (
                      <Pressable
                        key={key}
                        accessibilityRole="checkbox"
                        accessibilityLabel={`${channelLabel(account.channel)}: ${account.accountName}${ready ? "" : " · يحتاج إعادة ربط"}`}
                        accessibilityState={{ checked, disabled: !ready }}
                        disabled={!ready || isPending}
                        onPress={() => onToggleTarget(key)}
                        style={[
                          styles.chip,
                          {
                            borderColor: checked
                              ? colors.primary
                              : colors.border,
                            backgroundColor: checked
                              ? colors.accent
                              : "transparent",
                            opacity: ready ? 1 : 0.6,
                          },
                        ]}
                      >
                        <Icon
                          name={
                            checked
                              ? "check-circle"
                              : account.channel === "facebook"
                                ? "facebook"
                                : "instagram"
                          }
                          size={15}
                          color={checked ? colors.primary : colors.mutedForeground}
                        />
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.chipLabel,
                            {
                              color: checked
                                ? colors.foreground
                                : colors.mutedForeground,
                            },
                          ]}
                        >
                          {channelLabel(account.channel)} · {account.accountName}
                        </Text>
                        {!ready ? (
                          <Icon
                            name="alert-circle"
                            size={13}
                            color={colors.warning}
                          />
                        ) : null}
                      </Pressable>
                    );
                  })}
                </View>
              ) : (
                <View style={styles.emptyAccounts}>
                  <Text
                    style={[styles.helper, { color: colors.warning }]}
                  >
                    لا توجد حسابات متصلة. اربط فيسبوك أو إنستغرام أولًا.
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

              {quota && !quotaBlocks ? (
                <Text
                  style={[
                    styles.helper,
                    {
                      color: quota.exceeds
                        ? colors.warning
                        : colors.mutedForeground,
                    },
                  ]}
                >
                  المتبقي في خطتك: {formatArabicNumber(quota.remaining)} من{" "}
                  {formatArabicNumber(quota.limit)}
                  {quota.exceeds
                    ? " — قد لا تكفي هذه العملية، ويتحقق الخادم منها عند النشر."
                    : "."}
                </Text>
              ) : null}
                </>
              )}
            </ScrollView>

            {/* The primary action stays under the thumb: with nine products
                reviewed, a button at the end of a long scroll is a button the
                merchant has to go looking for. */}
            <View style={[styles.footer, { borderTopColor: colors.border }]}>
              {phase === "progress" ? (
                <>
                  {publishError ? (
                    <Text
                      accessibilityRole="alert"
                      style={[styles.helper, { color: colors.destructive }]}
                    >
                      {publishError}
                    </Text>
                  ) : null}
                  <Text
                    style={[styles.helper, { color: colors.mutedForeground }]}
                  >
                    {progressState?.state === "complete"
                      ? "انتهى النشر. يمكنك إغلاق هذه الشاشة."
                      : progressState?.state === "incomplete"
                        ? "العمليات التي تحتاج إجراءً لا تُصلحها إعادة المحاولة."
                        : "يمكنك الإغلاق؛ النشر يكمل في الخلفية."}
                  </Text>
                  {failedJobIds.length > 0 ? (
                    <>
                      <ActionButton
                        label={
                          retryPending
                            ? "جارٍ إعادة المحاولة..."
                            : arabicCountPhrase(failedJobIds.length, {
                                one: "إعادة محاولة العملية الفاشلة",
                                two: "إعادة محاولة العمليتين الفاشلتين",
                                few: "إعادة محاولة عمليات فاشلة",
                                many: "إعادة محاولة عملية فاشلة",
                              })
                        }
                        icon="refresh-cw"
                        disabled={retryPending}
                        onPress={() => onRetryFailed(failedJobIds)}
                      />
                      <Pressable
                        accessibilityRole="button"
                        hitSlop={8}
                        style={styles.secondaryAction}
                        onPress={onClose}
                      >
                        <Text
                          style={[
                            styles.link,
                            { color: colors.mutedForeground },
                          ]}
                        >
                          إغلاق
                        </Text>
                      </Pressable>
                    </>
                  ) : (
                    <ActionButton
                      label={
                        progressState?.state === "running" ? "إغلاق" : "تمّ"
                      }
                      icon={
                        progressState?.state === "running"
                          ? "x"
                          : "check-circle"
                      }
                      onPress={onClose}
                    />
                  )}
                </>
              ) : (
                <>
              {publishError ? (
                <Text
                  accessibilityRole="alert"
                  style={[styles.helper, { color: colors.destructive }]}
                >
                  {publishError}
                </Text>
              ) : null}
              <Text
                accessibilityRole={blocker ? "alert" : undefined}
                style={[
                  styles.helper,
                  blocker
                    ? { color: colors.destructive }
                    : { color: colors.mutedForeground },
                ]}
              >
                {blocker ?? summary}
              </Text>
              <ActionButton
                label={busyLabel}
                icon={isPending ? "refresh-cw" : "send"}
                disabled={
                  isPending ||
                  textActionsPending ||
                  blocker !== null ||
                  selectedProducts.length === 0
                }
                onPress={onStartPublication}
              />
                </>
              )}
            </View>
          </View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
});

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "center",
    padding: 16,
  },
  avoider: {
    flex: 1,
    justifyContent: "center",
  },
  dialog: {
    maxHeight: "90%",
    borderWidth: 1,
    borderRadius: 18,
    padding: 16,
    gap: 12,
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
  },
  headerCopy: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontSize: 17,
    fontWeight: "800",
    textAlign: "right",
  },
  subtitle: {
    fontSize: 12.5,
    lineHeight: 18,
    textAlign: "right",
  },
  closeButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  form: {
    gap: 14,
    paddingBottom: 16,
  },
  helper: {
    fontSize: 13.5,
    lineHeight: 20,
    textAlign: "right",
  },
  link: {
    fontSize: 13,
    fontWeight: "700",
    textAlign: "right",
  },
  productBlock: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
    gap: 8,
  },
  productRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  productRowCopy: {
    flex: 1,
    gap: 2,
  },
  productName: {
    fontSize: 14.5,
    fontWeight: "800",
    textAlign: "right",
  },
  facts: {
    fontSize: 13.5,
    fontWeight: "700",
    textAlign: "right",
  },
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
  toneRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
  },
  toneChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  toneChipText: { fontSize: 12, fontWeight: "700" },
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
  mediaList: {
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
  repeatRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  repeatCopy: {
    flex: 1,
  },
  sectionHeader: {
    minHeight: 32,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  sectionTitle: {
    fontSize: 14.5,
    fontWeight: "800",
    textAlign: "right",
  },
  chips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  chip: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 22,
    paddingHorizontal: 14,
    maxWidth: "100%",
  },
  chipLabel: {
    fontSize: 13,
    fontWeight: "700",
    textAlign: "right",
    flexShrink: 1,
  },
  accountError: {
    gap: 6,
    alignItems: "flex-start",
  },
  emptyAccounts: {
    gap: 10,
  },
  progressList: {
    gap: 10,
  },
  progressRow: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
    gap: 6,
  },
  progressRowHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  progressName: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: "700",
    textAlign: "right",
  },
  secondaryAction: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  footer: {
    gap: 10,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
