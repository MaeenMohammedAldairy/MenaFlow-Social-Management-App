import { PublicationVerificationButton } from "@/components/products/PublicationVerificationButton";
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
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  getGetSubscriptionQueryKey,
  useGetSubscription,
} from "@workspace/api-client-react";
import { showAppNotice } from "@/components/AppFeedback";
import {
  CairoText as Text,
  CairoTextInput,
} from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { SocialPlatformIcon } from "@/components/SocialPlatformIcon";
import { ActionButton, StatusPill } from "@/components/Ui";
import { radius, spacing, typography } from "@/constants/design";
import { isUnlimitedPlanLimit } from "@/constants/pricing";
import { useColors } from "@/hooks/useColors";
import { useWorkspace } from "@/context/WorkspaceContext";
import {
  INSTAGRAM_CAPTION_LIMIT,
  previousPublications,
  publicationBlockerNotice,
  canVerifyProductFacebookPublication,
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
  ProductPostTone,
  ProductPublicationSnapshot,
  PublishableAccount,
} from "@/lib/product-catalog-api";
import { productAvailabilityLabel } from "@/lib/product-comparison";
import { formatUserErrorMessage } from "@/lib/user-error-message";

/**
 * The four voices the generation endpoint accepts, worded the way a merchant
 * would describe them rather than the way the API names them.
 *
 * The values must stay in step with the server's `TONE_LABELS` — a tone the
 * server does not know is a 400 the merchant cannot act on.
 */
const POST_TEXT_TONES: ReadonlyArray<{
  value: ProductPostTone;
  label: string;
}> = [
  { value: "promotional", label: "تسويقية" },
  { value: "friendly", label: "ودّية" },
  { value: "professional", label: "رسمية" },
  { value: "concise", label: "مختصرة" },
];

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
 * selectable rows with explicit channel icons and check states, the remaining
 * post quota is stated before the tap instead of after a 409, and a repeat is
 * named by channel and day rather than counted.
 */

function channelLabel(channel: string): string {
  return channel === "facebook" ? "فيسبوك" : "إنستغرام";
}

function accountKey(account: { channel: string; accountId: string }): string {
  return `${account.channel}:${account.accountId}`;
}

function availabilityTone(
  availability: CatalogProduct["availability"],
): "green" | "amber" | "red" | "muted" {
  switch (availability) {
    case "in_stock":
      return "green";
    case "preorder":
      return "amber";
    case "out_of_stock":
      return "red";
    default:
      return "muted";
  }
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

function ProductPublishMediaStrip({
  product,
  renderThumbnail,
}: {
  product: CatalogProduct;
  renderThumbnail: (
    media: { id: string; url: string },
    label: string,
  ) => React.ReactNode;
}) {
  const colors = useColors();
  const totalMediaCount = product.mediaPreviews.length;
  if (!totalMediaCount) return null;
  const visibleCount = Math.min(totalMediaCount, 4);
  const extraMediaCount = Math.max(0, totalMediaCount - visibleCount);

  return (
    <View style={styles.mediaSection}>
      <View style={styles.fieldHeaderRow}>
        <Text style={[styles.fieldLabel, { color: colors.mutedForeground }]}>
          وسائط المنشور
        </Text>
        <Text
          style={[
            styles.counterBadge,
            {
              color: colors.mutedForeground,
              backgroundColor: colors.secondary,
            },
          ]}
        >
          {arabicCountPhrase(totalMediaCount, {
            one: "وسيط واحد",
            two: "وسيطان",
            few: "وسائط",
            many: "وسيطاً",
          })}
        </Text>
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.mediaList}
      >
        {product.mediaPreviews.slice(0, 4).map((media, position) => (
          <View
            key={media.id}
            style={[styles.mediaItemFrame, { borderColor: colors.border }]}
          >
            {media.mediaType === "image" ? (
              renderThumbnail(
                media,
                `معاينة صورة ${formatArabicNumber(position + 1)} من ${formatArabicNumber(visibleCount)} — ${product.name}`,
              )
            ) : (
              <View
                style={[
                  styles.videoPlaceholder,
                  { backgroundColor: colors.accent },
                ]}
              >
                <Icon name="play" size={22} color={colors.primary} />
              </View>
            )}
            <View
              pointerEvents="none"
              style={[
                styles.mediaIndexBadge,
                { backgroundColor: colors.mediaOverlay },
              ]}
            >
              <Text
                style={[
                  styles.mediaIndexText,
                  { color: colors.mediaOverlayForeground },
                ]}
              >
                {formatArabicNumber(position + 1)}
              </Text>
            </View>
          </View>
        ))}
        {extraMediaCount > 0 ? (
          <View
            style={[
              styles.videoPlaceholder,
              styles.extraMediaTile,
              {
                backgroundColor: colors.secondary,
                borderColor: colors.border,
              },
            ]}
          >
            <Text style={[styles.extraMediaText, { color: colors.foreground }]}>
              +{formatArabicNumber(extraMediaCount)}
            </Text>
          </View>
        ) : null}
      </ScrollView>
    </View>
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
      <View
        accessibilityRole="alert"
        style={[
          styles.banner,
          {
            backgroundColor: colors.destructiveSoft,
            borderColor: colors.destructive,
          },
        ]}
      >
        <Icon name="alert-circle" size={16} color={colors.destructive} />
        <Text style={[styles.bannerText, { color: colors.destructive }]}>
          {error}
        </Text>
      </View>
    );
  }
  if (!snapshot) {
    return (
      <View
        style={[
          styles.banner,
          { backgroundColor: colors.secondary, borderColor: colors.border },
        ]}
      >
        <Icon name="clock" size={16} color={colors.mutedForeground} />
        <Text style={[styles.bannerText, { color: colors.mutedForeground }]}>
          {loading ? "جارٍ بدء النشر..." : "لم تبدأ أي عملية بعد."}
        </Text>
      </View>
    );
  }

  const bannerColors =
    progress?.state === "complete"
      ? {
          bg: colors.accent,
          border: colors.primary,
          fg: colors.accentForeground,
          icon: "check-circle" as const,
        }
      : progress?.state === "incomplete"
        ? {
            bg: colors.destructiveSoft,
            border: colors.destructive,
            fg: colors.destructive,
            icon: "alert-circle" as const,
          }
        : {
            bg: colors.warningSoft,
            border: colors.warning,
            fg: colors.warning,
            icon: "clock" as const,
          };

  return (
    <View style={styles.progressList}>
      <View
        style={[
          styles.progressBanner,
          {
            backgroundColor: bannerColors.bg,
            borderColor: bannerColors.border,
          },
        ]}
      >
        <View style={styles.progressBannerLine}>
          <Icon name={bannerColors.icon} size={16} color={bannerColors.fg} />
          <Text style={[styles.bannerText, { color: bannerColors.fg }]}>
            {progress?.state === "empty"
              ? "لم تُسجَّل أي عملية لهذه الدفعة."
              : progress?.state === "complete"
                ? `اكتمل النشر · ${formatArabicNumber(progress.successful)} من ${formatArabicNumber(progress.total)}`
                : progress?.state === "incomplete"
                  ? `نُشر ${formatArabicNumber(progress.successful)} من ${formatArabicNumber(progress.total)} · يحتاج متابعة ${formatArabicNumber(progress.unattended)}`
                  : `جارٍ النشر · اكتمل ${formatArabicNumber(progress?.settled ?? 0)} من ${formatArabicNumber(progress?.total ?? 0)}`}
          </Text>
        </View>
        {/*
         * The count is the fact, the bar is the feeling: during a publish the
         * merchant watches this sheet, and «٢ من ٥» in a sentence does not say
         * how far along the batch is at a glance.
         */}
        {progress && progress.total > 0 ? (
          <View
            accessibilityRole="progressbar"
            accessibilityLabel="تقدّم النشر"
            accessibilityValue={{
              min: 0,
              max: progress.total,
              now: Math.min(progress.settled ?? 0, progress.total),
            }}
            style={[styles.progressTrack, { backgroundColor: colors.secondary }]}
          >
            <View
              style={[
                styles.progressFill,
                {
                  backgroundColor: bannerColors.fg,
                  width: `${
                    progress.state === "complete"
                      ? 100
                      : Math.round(
                          ((progress.settled ?? 0) / progress.total) * 100,
                        )
                  }%`,
                },
              ]}
            />
          </View>
        ) : null}
      </View>
      {snapshot.jobs.map((job) => {
        const settledElsewhere =
          job.status === "failed" || job.status === "action_required";
        const statusTone =
          job.status === "published"
            ? "green"
            : settledElsewhere
              ? "red"
              : "amber";
        return (
          <View
            key={job.id}
            style={[
              styles.progressRow,
              {
                borderColor: colors.border,
                backgroundColor: colors.background,
              },
            ]}
          >
            <View style={styles.progressRowHead}>
              <View style={styles.progressChannelLead}>
                <SocialPlatformIcon platform={job.channel} size={22} />
                <Text
                  numberOfLines={1}
                  style={[styles.progressName, { color: colors.foreground }]}
                >
                  {names.get(job.productId) ?? "منتج"} ·{" "}
                  {channelLabel(job.channel)}
                </Text>
              </View>
              <StatusPill
                label={publicationJobStatusLabel(job.status, job.error)}
                tone={statusTone}
              />
            </View>
            {job.permalink ? (
              <Pressable
                accessibilityRole="link"
                accessibilityLabel={`فتح منشور ${names.get(job.productId) ?? "المنتج"} على ${channelLabel(job.channel)}`}
                hitSlop={8}
                style={({ pressed }) => [
                  styles.inlineLinkButton,
                  { opacity: pressed ? 0.72 : 1 },
                ]}
                onPress={() => openPublishedPost(job.permalink as string)}
              >
                <Icon name="external-link" size={14} color={colors.primary} />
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
                {publicationJobErrorLabel(job.error, job.channel, canVerifyProductFacebookPublication(job)) ?? job.error}
              </Text>
            ) : null}
            <PublicationVerificationButton job={job} />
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
  onGeneratePostText: (product: CatalogProduct, tone: ProductPostTone) => void;
  onResetPostText: (productId: string) => void;
  renderThumbnail: (
    media: { id: string; url: string },
    label: string,
  ) => React.ReactNode;
  onStartPublication: () => void;
  onClose: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { activeWorkspaceId, scopeReady } = useWorkspace();

  // Which product's editor is open. A single product is always open — reviewing
  // it is the reason the dialog exists; a batch opens its first row only.
  const [expandedProductId, setExpandedProductId] = useState<string | null>(
    null,
  );
  /**
   * One tone for the whole dialog rather than one per product: a batch going to
   * the same audience should sound like one shop, and a picker per product
   * would be a second decision per row for a setting most merchants never
   * touch twice.
   */
  const [postTextTone, setPostTextTone] =
    useState<ProductPostTone>("promotional");
  const selectedToneLabel =
    POST_TEXT_TONES.find((option) => option.value === postTextTone)?.label ??
    "تسويقية";
  const firstProductId = selectedProducts[0]?.id ?? null;

  /**
   * Both text actions throw away something the merchant may have written: the
   * draft in the box, or the text already stored on the product. The question is
   * asked inline, under the box it is about, so it needs no second modal on top
   * of this one.
   */
  const [pendingTextAction, setPendingTextAction] = useState<{
    productId: string;
    kind: "generate" | "reset";
  } | null>(null);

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
      queryKey: [...getGetSubscriptionQueryKey(), userId ?? "local", activeWorkspaceId],
      enabled: visible && scopeReady,
      retry: false,
    },
    request: activeWorkspaceId ? { headers: { "x-workspace-id": activeWorkspaceId } } : undefined,
  });
  const quota = publicationQuota(subscriptionQuery.data, requestedPosts);
  // Cached quota is advisory: it may have changed in another session or renewed.
  // The server checks the current usage when the merchant submits.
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
                ? ` و${
                    arabicCountPhrase(blockedNotice.others, {
                      one: "منتج آخر",
                      two: "منتجان آخران",
                      few: "منتجات أخرى",
                      many: "منتجًا آخر",
                    })
                  } كذلك.`
                : ""
            }`
          : null;
  const needsAccountChoiceOnly =
    selectedProducts.length > 0 && targets.length === 0;
  // `arabicCountPhrase` answers «واحد» for zero, which would read as a promise
  // to publish something when nothing is selected.
  const summary =
    requestedPosts === 0
      ? "لا شيء سيُنشر بعد."
      : `${arabicCountPhrase(requestedPosts, {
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

  const modalTitle = phase === "progress" ? progressTitle : "مراجعة النشر";
  const closeAccessibilityLabel =
    phase === "progress" ? "إغلاق متابعة النشر" : "إغلاق مراجعة النشر";

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={() => {
        if (!isPending) onClose();
      }}
    >
      <View style={styles.overlay}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={closeAccessibilityLabel}
          disabled={isPending}
          onPress={() => {
            if (!isPending) onClose();
          }}
          style={[styles.backdrop, { backgroundColor: colors.overlay }]}
        />
        {/* The post text is edited in a multi-line box near the bottom: without
            this the keyboard covers the line being typed. */}
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          pointerEvents="box-none"
          style={styles.avoider}
        >
          <View
            accessibilityViewIsModal
            style={[
              styles.dialog,
              {
                backgroundColor: colors.card,
                borderColor: colors.border,
                paddingBottom: spacing.md + insets.bottom,
              },
            ]}
          >
            <View style={styles.handleWrap}>
              <View
                style={[styles.handle, { backgroundColor: colors.border }]}
              />
            </View>

            <View style={[styles.header, { borderBottomColor: colors.border }]}>
              <View style={styles.headerLead}>
                <View
                  style={[
                    styles.headerIcon,
                    { backgroundColor: colors.accent },
                  ]}
                >
                  <Icon
                    name={
                      phase === "progress"
                        ? progressState?.state === "complete"
                          ? "check-circle"
                          : "clock"
                        : "send"
                    }
                    size={18}
                    color={colors.primary}
                  />
                </View>
                <View style={styles.headerCopy}>
                  <Text
                    accessibilityRole="header"
                    style={[styles.title, { color: colors.foreground }]}
                  >
                    {modalTitle}
                  </Text>
                  <Text
                    style={[styles.subtitle, { color: colors.mutedForeground }]}
                  >
                    {phase === "progress"
                      ? "الطابور يعمل الآن، والنتائج تظهر تحت تباعاً."
                      : "سيبدأ النشر بعد ثوانٍ. النص المعروض هو ما سيُنشر."}
                  </Text>
                </View>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={closeAccessibilityLabel}
                disabled={isPending}
                hitSlop={8}
                style={({ pressed }) => [
                  styles.closeButton,
                  {
                    backgroundColor: colors.secondary,
                    opacity: isPending ? 0.5 : pressed ? 0.78 : 1,
                  },
                ]}
                onPress={() => {
                  if (!isPending) onClose();
                }}
              >
                <Icon name="x" size={18} color={colors.foreground} />
              </Pressable>
            </View>

            <ScrollView
              contentContainerStyle={styles.form}
              showsVerticalScrollIndicator={false}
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
                    const text =
                      draftPostTexts[product.id] ?? product.publicationText;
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
                          expanded
                            ? { backgroundColor: colors.background }
                            : { backgroundColor: colors.card },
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
                              <StatusPill
                                label={issueLabel}
                                tone={issue === "ready" ? "green" : "red"}
                              />
                            </View>
                            <View
                              style={[
                                styles.expandIconBox,
                                { backgroundColor: colors.secondary },
                              ]}
                            >
                              <Icon
                                name={expanded ? "chevron-up" : "chevron-down"}
                                size={16}
                                color={colors.primary}
                              />
                            </View>
                          </Pressable>
                        ) : (
                          <View style={styles.singleProductHeader}>
                            <Text
                              style={[
                                styles.productName,
                                { color: colors.foreground },
                              ]}
                            >
                              {product.name}
                            </Text>
                            {/* The facts the post must not contradict, beside the
                                prose instead of buried in it. */}
                            <View style={styles.factsRow}>
                              <View
                                style={[
                                  styles.pricePill,
                                  {
                                    backgroundColor: product.priceLabel
                                      ? colors.secondary
                                      : colors.destructiveSoft,
                                  },
                                ]}
                              >
                                <Text
                                  style={[
                                    styles.facts,
                                    {
                                      color: product.priceLabel
                                        ? colors.foreground
                                        : colors.destructive,
                                    },
                                  ]}
                                >
                                  {product.priceLabel ?? "بلا سعر"}
                                </Text>
                              </View>
                              {availability ? (
                                <StatusPill
                                  label={availability}
                                  tone={availabilityTone(product.availability)}
                                />
                              ) : null}
                            </View>
                          </View>
                        )}

                        {expanded ? (
                          <>
                            {selectedProducts.length > 1 ? (
                              <View style={styles.factsRow}>
                                <View
                                  style={[
                                    styles.pricePill,
                                    {
                                      backgroundColor: product.priceLabel
                                        ? colors.secondary
                                        : colors.destructiveSoft,
                                    },
                                  ]}
                                >
                                  <Text
                                    style={[
                                      styles.facts,
                                      {
                                        color: product.priceLabel
                                          ? colors.foreground
                                          : colors.destructive,
                                      },
                                    ]}
                                  >
                                    {product.priceLabel ?? "بلا سعر"}
                                  </Text>
                                </View>
                                {availability ? (
                                  <StatusPill
                                    label={availability}
                                    tone={availabilityTone(
                                      product.availability,
                                    )}
                                  />
                                ) : null}
                              </View>
                            ) : null}

                            <ProductPublishMediaStrip
                              product={product}
                              renderThumbnail={renderThumbnail}
                            />

                            <View style={styles.editorSection}>
                              <View style={styles.fieldHeaderRow}>
                                <Text
                                  style={[
                                    styles.fieldLabel,
                                    { color: colors.foreground },
                                  ]}
                                >
                                  نص المنشور
                                </Text>
                                <Text
                                  style={[
                                    styles.counterBadge,
                                    {
                                      color: tooLong
                                        ? colors.destructive
                                        : colors.mutedForeground,
                                      backgroundColor: tooLong
                                        ? colors.destructiveSoft
                                        : colors.secondary,
                                    },
                                  ]}
                                >
                                  {formatArabicNumber(text.length)} /{" "}
                                  {formatArabicNumber(INSTAGRAM_CAPTION_LIMIT)}
                                </Text>
                              </View>
                              <CairoTextInput
                                multiline
                                scrollEnabled={false}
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
                                    borderColor: tooLong
                                      ? colors.destructive
                                      : colors.controlBorder,
                                    backgroundColor: colors.card,
                                  },
                                ]}
                              />
                            </View>

                            {/* AI writing & reset controls grouped in one calm surface */}
                            <View
                              style={[
                                styles.aiToolbox,
                                {
                                  backgroundColor: colors.card,
                                  borderColor: colors.border,
                                },
                              ]}
                            >
                              <View style={styles.toneSection}>
                                <Text
                                  style={[
                                    styles.toneLabel,
                                    { color: colors.mutedForeground },
                                  ]}
                                >
                                  نبرة التوليد:
                                </Text>
                                <View
                                  accessibilityRole="radiogroup"
                                  accessibilityLabel="نبرة التوليد"
                                  style={styles.toneRow}
                                >
                                  {POST_TEXT_TONES.map((option) => {
                                    const selectedTone =
                                      postTextTone === option.value;
                                    return (
                                      <Pressable
                                        key={option.value}
                                        accessibilityRole="radio"
                                        accessibilityState={{
                                          selected: selectedTone,
                                          checked: selectedTone,
                                        }}
                                        accessibilityLabel={`نبرة ${option.label}`}
                                        disabled={
                                          isPending || textActionsPending
                                        }
                                        hitSlop={4}
                                        onPress={() =>
                                          setPostTextTone(option.value)
                                        }
                                        style={({ pressed }) => [
                                          styles.toneChip,
                                          {
                                            borderColor: selectedTone
                                              ? colors.primary
                                              : colors.border,
                                            backgroundColor: selectedTone
                                              ? colors.accent
                                              : colors.background,
                                            opacity:
                                              isPending || textActionsPending
                                                ? 0.5
                                                : pressed
                                                  ? 0.8
                                                  : 1,
                                          },
                                        ]}
                                      >
                                        <Text
                                          style={[
                                            styles.toneChipText,
                                            {
                                              color: selectedTone
                                                ? colors.accentForeground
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
                              </View>

                              <View style={styles.postTextToolbar}>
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
                                  style={({ pressed }) => [
                                    styles.aiActionChip,
                                    {
                                      backgroundColor: colors.accent,
                                      borderColor: colors.primary,
                                      opacity:
                                        isPending || textActionsPending
                                          ? 0.55
                                          : pressed
                                            ? 0.8
                                            : 1,
                                    },
                                  ]}
                                >
                                  <Icon
                                    name={
                                      generating ? "refresh-cw" : "sparkles"
                                    }
                                    size={14}
                                    color={colors.accentForeground}
                                  />
                                  <Text
                                    style={[
                                      styles.aiActionLabel,
                                      { color: colors.accentForeground },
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
                                    style={({ pressed }) => [
                                      styles.resetActionChip,
                                      {
                                        backgroundColor: colors.secondary,
                                        borderColor: colors.controlBorder,
                                        opacity:
                                          isPending || textActionsPending
                                            ? 0.55
                                            : pressed
                                              ? 0.8
                                              : 1,
                                      },
                                    ]}
                                  >
                                    <Icon
                                      name="refresh-cw"
                                      size={13}
                                      color={colors.secondaryForeground}
                                    />
                                    <Text
                                      style={[
                                        styles.aiActionLabel,
                                        { color: colors.secondaryForeground },
                                      ]}
                                    >
                                      استعادة التلقائي
                                    </Text>
                                  </Pressable>
                                ) : null}
                              </View>

                              {index === 0 ? (
                                <Text
                                  style={[
                                    styles.aiQuotaNote,
                                    { color: colors.mutedForeground },
                                  ]}
                                >
                                  النبرة: {selectedToneLabel} · كل توليد يستهلك
                                  وحدة واحدة من حصة الذكاء الاصطناعي.
                                </Text>
                              ) : null}
                            </View>

                            {pendingTextAction?.productId === product.id ? (
                              <View
                                style={[
                                  styles.textConfirm,
                                  {
                                    backgroundColor: colors.warningSoft,
                                    borderColor: colors.warning,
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
                                    style={({ pressed }) => [
                                      styles.confirmPill,
                                      {
                                        backgroundColor: colors.destructiveSoft,
                                        borderColor: colors.destructive,
                                        opacity: pressed ? 0.8 : 1,
                                      },
                                    ]}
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
                                    style={({ pressed }) => [
                                      styles.confirmPill,
                                      {
                                        backgroundColor: colors.card,
                                        borderColor: colors.controlBorder,
                                        opacity: pressed ? 0.8 : 1,
                                      },
                                    ]}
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
                              <View
                                accessibilityRole="alert"
                                style={[
                                  styles.banner,
                                  {
                                    backgroundColor: colors.destructiveSoft,
                                    borderColor: colors.destructive,
                                  },
                                ]}
                              >
                                <Icon
                                  name="alert-circle"
                                  size={15}
                                  color={colors.destructive}
                                />
                                <Text
                                  style={[
                                    styles.bannerText,
                                    { color: colors.destructive },
                                  ]}
                                >
                                  {postTextError.message}
                                </Text>
                              </View>
                            ) : null}

                            {previous.latest ? (
                              <View
                                style={[
                                  styles.repeatRow,
                                  {
                                    backgroundColor: colors.warningSoft,
                                    borderColor: colors.warning,
                                  },
                                ]}
                              >
                                <Icon
                                  name="alert-circle"
                                  size={16}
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
                                    style={styles.linkTarget}
                                    onPress={() => {
                                      const permalink =
                                        previous.latest?.permalink;
                                      if (permalink)
                                        openPublishedPost(permalink);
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
                          </>
                        ) : null}
                      </View>
                    );
                  })}

                  <View
                    style={[
                      styles.destinationsBlock,
                      {
                        backgroundColor: colors.background,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    <View style={styles.sectionHeader}>
                      <Text
                        style={[
                          styles.sectionTitle,
                          { color: colors.foreground },
                        ]}
                      >
                        يُنشر على
                      </Text>
                      <View
                        style={[
                          styles.countPill,
                          {
                            backgroundColor:
                              targets.length > 0
                                ? colors.accent
                                : colors.secondary,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.countPillText,
                            {
                              color:
                                targets.length > 0
                                  ? colors.accentForeground
                                  : colors.mutedForeground,
                            },
                          ]}
                        >
                          {formatArabicNumber(targets.length)} من{" "}
                          {formatArabicNumber(readyAccountCount)}
                        </Text>
                      </View>
                    </View>

                    {/* One of the four, never two at once: an error and «لا توجد
                        حسابات» said together read as two different problems. */}
                    {accountsError ? (
                      <View
                        style={[
                          styles.banner,
                          styles.bannerColumn,
                          {
                            backgroundColor: colors.destructiveSoft,
                            borderColor: colors.destructive,
                          },
                        ]}
                      >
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
                          style={styles.linkTarget}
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
                        style={[
                          styles.helper,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        جارٍ تحميل الحسابات المتصلة...
                      </Text>
                    ) : connectedAccounts.length ? (
                      <View style={styles.accountList}>
                        {connectedAccounts.map((account) => {
                          const key = accountKey(account);
                          const ready = account.authorizationStatus === "ready";
                          const checked = selectedTargetKeys.has(key);
                          return (
                            <Pressable
                              key={key}
                              accessibilityRole="checkbox"
                              accessibilityLabel={`${channelLabel(account.channel)}: ${account.accountName}${ready ? "" : " · يحتاج إعادة ربط"}`}
                              accessibilityState={{
                                checked,
                                disabled: !ready,
                              }}
                              disabled={!ready || isPending}
                              onPress={() => onToggleTarget(key)}
                              style={({ pressed }) => [
                                styles.accountCard,
                                {
                                  borderColor: checked
                                    ? colors.primary
                                    : colors.border,
                                  backgroundColor: checked
                                    ? colors.accent
                                    : colors.card,
                                  opacity: !ready ? 0.6 : pressed ? 0.86 : 1,
                                },
                              ]}
                            >
                              <SocialPlatformIcon
                                platform={account.channel}
                                size={26}
                              />
                              <View style={styles.accountCopy}>
                                <Text
                                  numberOfLines={1}
                                  style={[
                                    styles.accountName,
                                    { color: colors.foreground },
                                  ]}
                                >
                                  {channelLabel(account.channel)} ·{" "}
                                  {account.accountName}
                                </Text>
                                {!ready ? (
                                  <Text
                                    style={[
                                      styles.accountSubtext,
                                      { color: colors.warning },
                                    ]}
                                  >
                                    يحتاج إعادة ربط
                                  </Text>
                                ) : null}
                              </View>
                              {!ready ? (
                                <Icon
                                  name="alert-circle"
                                  size={18}
                                  color={colors.warning}
                                />
                              ) : (
                                <View
                                  style={[
                                    styles.accountCheckbox,
                                    {
                                      borderColor: checked
                                        ? colors.primary
                                        : colors.controlBorder,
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
                              )}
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

                    <View style={[styles.quotaRow, { borderTopColor: colors.border }]}>
                      <Icon name="bar-chart-2" size={14} color={quota?.exceeds ? colors.warning : colors.mutedForeground} />
                      <Text style={[styles.quotaText, { color: quota?.exceeds ? colors.warning : colors.mutedForeground }]}>
                        {quota
                          ? isUnlimitedPlanLimit(quota.limit)
                            ? `آخر قراءة للحصة: الحصة غير محدودة.${quota.exceeds ? ` قد لا تكفي العملية المطلوبة (${formatArabicNumber(quota.requested)}).` : ""} يتحقق الخادم من الحصة الحالية عند النشر.`
                            : `آخر قراءة للحصة: المتبقي ${formatArabicNumber(quota.remaining)} من ${formatArabicNumber(quota.limit)}.${quota.exceeds ? ` قد لا تكفي العملية المطلوبة (${formatArabicNumber(quota.requested)}).` : ""} يتحقق الخادم من الحصة الحالية عند النشر.`
                          : !scopeReady || subscriptionQuery.isLoading
                            ? "جارٍ تحميل الحصة؛ يتحقق الخادم منها عند النشر."
                            : "تعذّر عرض الحصة الآن؛ سيتحقق الخادم منها عند النشر."}
                      </Text>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="تحديث قراءة الحصة"
                        accessibilityState={{ disabled: !scopeReady || subscriptionQuery.isFetching, busy: subscriptionQuery.isFetching }}
                        disabled={!scopeReady || subscriptionQuery.isFetching}
                        onPress={() => void subscriptionQuery.refetch()}
                        hitSlop={8}
                        style={{ minHeight: 44, justifyContent: "center" }}
                      >
                        <Text style={[styles.link, { color: colors.primary }]}>
                          {subscriptionQuery.isFetching ? "جارٍ التحديث…" : "تحديث"}
                        </Text>
                      </Pressable>
                    </View>
                  </View>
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
                    <View
                      accessibilityRole="alert"
                      style={[
                        styles.banner,
                        {
                          backgroundColor: colors.destructiveSoft,
                          borderColor: colors.destructive,
                        },
                      ]}
                    >
                      <Icon
                        name="alert-circle"
                        size={15}
                        color={colors.destructive}
                      />
                      <Text
                        style={[
                          styles.bannerText,
                          { color: colors.destructive },
                        ]}
                      >
                        {publishError}
                      </Text>
                    </View>
                  ) : null}
                  <Text
                    style={[
                      styles.footerHint,
                      { color: colors.mutedForeground },
                    ]}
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
                    <View
                      accessibilityRole="alert"
                      style={[
                        styles.banner,
                        {
                          backgroundColor: colors.destructiveSoft,
                          borderColor: colors.destructive,
                        },
                      ]}
                    >
                      <Icon
                        name="alert-circle"
                        size={15}
                        color={colors.destructive}
                      />
                      <Text
                        style={[
                          styles.bannerText,
                          { color: colors.destructive },
                        ]}
                      >
                        {publishError}
                      </Text>
                    </View>
                  ) : null}
                  <View
                    accessibilityRole={blocker ? "alert" : undefined}
                    style={[
                      styles.footerStatusRow,
                      blocker
                        ? needsAccountChoiceOnly
                          ? {
                              backgroundColor: colors.secondary,
                              borderColor: colors.border,
                            }
                          : {
                              backgroundColor: colors.destructiveSoft,
                              borderColor: colors.destructive,
                            }
                        : {
                            backgroundColor: colors.accent,
                            borderColor: colors.primary,
                          },
                    ]}
                  >
                    <Icon
                      name={
                        blocker
                          ? needsAccountChoiceOnly
                            ? "info"
                            : "alert-circle"
                          : "check-circle"
                      }
                      size={15}
                      color={
                        blocker
                          ? needsAccountChoiceOnly
                            ? colors.mutedForeground
                            : colors.destructive
                          : colors.accentForeground
                      }
                    />
                    <Text
                      style={[
                        styles.footerStatusText,
                        {
                          color: blocker
                            ? needsAccountChoiceOnly
                              ? colors.mutedForeground
                              : colors.destructive
                            : colors.accentForeground,
                        },
                      ]}
                    >
                      {blocker ?? summary}
                    </Text>
                  </View>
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
    justifyContent: "flex-end",
  },
  backdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  avoider: {
    width: "100%",
    maxHeight: "92%",
    justifyContent: "flex-end",
  },
  dialog: {
    width: "100%",
    maxWidth: 640,
    maxHeight: "100%",
    alignSelf: "center",
    borderWidth: 1,
    borderBottomWidth: 0,
    borderTopStartRadius: radius.xl,
    borderTopEndRadius: radius.xl,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    gap: spacing.md,
  },
  handleWrap: {
    alignItems: "center",
    paddingVertical: 2,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: radius.pill,
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: spacing.md,
    paddingBottom: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerLead: {
    flex: 1,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.sm + 2,
  },
  headerIcon: {
    width: 38,
    height: 38,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  headerCopy: {
    flex: 1,
    gap: 2,
  },
  title: {
    ...typography.title,
    fontWeight: "800",
    textAlign: "right",
  },
  subtitle: {
    ...typography.caption,
    textAlign: "right",
  },
  closeButton: {
    /*
     * 44, the size of every other icon button in the app: this one closes a
     * modal that may hold half-written text, so it should not be the smallest
     * target on it.
     */
    width: 44,
    height: 44,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  form: {
    gap: spacing.md,
    paddingBottom: spacing.xs,
  },
  helper: {
    ...typography.small,
    textAlign: "right",
  },
  link: {
    ...typography.small,
    fontWeight: "700",
    textAlign: "right",
  },
  inlineLinkButton: {
    // 44pt: this link sits inside a progress row the thumb is already touching.
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
  },
  /** A bare text link that still has to be a 44pt target. */
  linkTarget: {
    minHeight: 44,
    justifyContent: "center",
  },
  productBlock: {
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: spacing.md,
    gap: spacing.md,
  },
  productRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm + 2,
  },
  productRowCopy: {
    flex: 1,
    gap: 6,
    alignItems: "flex-start",
  },
  expandIconBox: {
    width: 32,
    height: 32,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  singleProductHeader: {
    gap: spacing.sm,
  },
  productName: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "800",
    textAlign: "right",
  },
  factsRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  pricePill: {
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  facts: {
    ...typography.small,
    fontWeight: "700",
    textAlign: "right",
  },
  mediaSection: {
    gap: spacing.sm,
  },
  fieldHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  fieldLabel: {
    ...typography.small,
    fontWeight: "700",
    textAlign: "right",
  },
  counterBadge: {
    ...typography.caption,
    fontWeight: "700",
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: radius.pill,
    overflow: "hidden",
  },
  mediaList: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  mediaItemFrame: {
    position: "relative",
    borderRadius: radius.sm,
    borderWidth: 1,
    overflow: "hidden",
  },
  mediaIndexBadge: {
    position: "absolute",
    bottom: 4,
    left: 4,
    minWidth: 20,
    minHeight: 20,
    borderRadius: radius.pill,
    paddingHorizontal: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  mediaIndexText: {
    fontSize: 11,
    // A counter inside a 20px thumbnail; kept tight on purpose, every other
    // text step in the app uses ~1.5 leading for Arabic.
    lineHeight: 15,
    fontWeight: "700",
  },
  videoPlaceholder: {
    width: 76,
    height: 76,
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  extraMediaTile: {
    borderWidth: 1,
  },
  extraMediaText: {
    ...typography.small,
    fontWeight: "800",
  },
  editorSection: {
    gap: 6,
  },
  postTextInput: {
    minHeight: 112,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    fontSize: 14,
    lineHeight: 22,
    textAlignVertical: "top",
  },
  aiToolbox: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: 10,
    gap: 10,
  },
  toneSection: {
    gap: 6,
  },
  toneLabel: {
    ...typography.caption,
    fontWeight: "700",
    textAlign: "right",
  },
  toneRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
  },
  toneChip: {
    // 44pt: the tone row is a row of choices, not a row of labels.
    minHeight: 44,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 5,
    alignItems: "center",
    justifyContent: "center",
  },
  toneChipText: {
    ...typography.caption,
    fontWeight: "700",
  },
  postTextToolbar: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  aiActionChip: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  resetActionChip: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  aiActionLabel: {
    ...typography.caption,
    fontWeight: "700",
  },
  aiQuotaNote: {
    ...typography.caption,
    textAlign: "right",
  },
  textConfirm: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: 10,
    gap: spacing.sm,
  },
  textConfirmActions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: spacing.sm,
  },
  confirmPill: {
    // 44pt, and the destructive one stays red on soft red (4.92:1).
    minHeight: 44,
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
  },
  progressBanner: {
    flexDirection: "column",
    alignItems: "stretch",
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
  },
  progressBannerLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  /*
   * 6pt: a level, not a hero. The fill carries the state colour, and every
   * fill/track pair measures at least 4.85:1 (primary 4.38 is not used here).
   */
  progressTrack: {
    height: 6,
    borderRadius: 3,
    overflow: "hidden",
  },
  progressFill: { height: 6, borderRadius: 3 },
  bannerColumn: {
    flexDirection: "column",
    alignItems: "flex-start",
  },
  bannerText: {
    ...typography.small,
    flex: 1,
    textAlign: "right",
  },
  repeatRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: 10,
  },
  repeatCopy: {
    flex: 1,
  },
  destinationsBlock: {
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: spacing.md,
    gap: 10,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  sectionTitle: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: "800",
    textAlign: "right",
  },
  countPill: {
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  countPillText: {
    ...typography.caption,
    fontWeight: "700",
  },
  accountList: {
    gap: spacing.sm,
  },
  accountCard: {
    minHeight: 54,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  accountCopy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  accountName: {
    ...typography.small,
    fontWeight: "700",
    textAlign: "right",
  },
  accountSubtext: {
    ...typography.caption,
    textAlign: "right",
  },
  accountCheckbox: {
    width: 22,
    height: 22,
    borderRadius: radius.pill,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  quotaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  quotaText: {
    ...typography.caption,
    flex: 1,
    textAlign: "right",
  },
  emptyAccounts: {
    gap: 10,
  },
  progressList: {
    gap: 10,
  },
  progressRow: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: spacing.sm,
  },
  progressRowHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  progressChannelLead: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  progressName: {
    flex: 1,
    ...typography.small,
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
    paddingTop: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerHint: {
    ...typography.small,
    textAlign: "right",
  },
  footerStatusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  footerStatusText: {
    ...typography.small,
    fontWeight: "600",
    flex: 1,
    textAlign: "right",
  },
});
