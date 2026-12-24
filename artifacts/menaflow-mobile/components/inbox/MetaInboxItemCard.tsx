import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import {
  CairoText as Text,
  CairoTextInput,
} from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { Panel } from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import { formatArabicDateTime, formatArabicNumber } from "@/lib/formatting";
import type { MetaInboxItem } from "@/lib/meta-inbox-api";
import {
  canRetryMetaAutoReply,
  describeMetaAutoReplyFailure,
  describeMetaAutoReplyPostponed,
} from "@/lib/meta-auto-reply-failure";
import { MetaInboxMedia } from "./MetaInboxMedia";

const platformNames = {
  facebook: "فيسبوك",
  instagram: "إنستغرام",
} as const;

export function MetaInboxItemCard({
  item,
  replyText,
  onChangeReply,
  onReply,
  onConfirmUnknown,
  onRetryAutoReply,
  onSendAutoReplyDraft,
  onDismissAutoReplyDraft,
  sending,
  confirmingUnknown,
  retryingAutoReply,
  dismissingAutoReplyDraft,
}: {
  item: MetaInboxItem;
  replyText: string;
  onChangeReply: (text: string) => void;
  onReply: () => void;
  onConfirmUnknown: () => void;
  onRetryAutoReply: () => void;
  /** Send the withheld suggestion as-is. */
  onSendAutoReplyDraft?: (text: string) => void;
  /** Remove the withheld suggestion without sending it. */
  onDismissAutoReplyDraft?: () => void;
  sending: boolean;
  confirmingUnknown: boolean;
  retryingAutoReply: boolean;
  dismissingAutoReplyDraft?: boolean;
}) {
  const colors = useColors();
  const autoReplyPaused =
    item.autoReplyStatus === "failed" || item.autoReplyStatus === "skipped";
  const autoReplyReason = autoReplyPaused
    ? describeMetaAutoReplyFailure(item.autoReplyErrorCode)
    : null;
  // A job postponed by a limit stays queued, and "preparing your reply…" would
  // hide the one thing the merchant can act on: which limit, and that the reply
  // resumes by itself.
  const postponedReason =
    item.autoReplyStatus === "queued" || item.autoReplyStatus === "processing"
      ? describeMetaAutoReplyPostponed(item.autoReplyErrorCode)
      : null;
  const autoReplyNeedsAttention =
    item.autoReplyStatus === "failed" ||
    item.autoReplyStatus === "unknown" ||
    Boolean(postponedReason) ||
    (item.autoReplyStatus === "skipped" && Boolean(autoReplyReason));
  const media = item.media ?? [];
  const messageText =
    item.text ||
    (item.kind === "message" && media.length === 0
      ? "رسالة تحتوي على مرفق"
      : "");
  return (
    <Panel style={styles.card}>
      <View style={styles.header}>
        <Icon
          name={item.kind === "comment" ? "message-square" : "message-circle"}
          size={17}
          color={
            item.platform === "instagram" ? colors.instagram : colors.facebook
          }
        />
        <View style={styles.labels}>
          <Text style={[styles.actor, { color: colors.foreground }]}>
            {item.kind === "comment" ? "تعليق وارد" : "رسالة واردة"}
          </Text>
          <Text style={[styles.meta, { color: colors.mutedForeground }]}>
            {platformNames[item.platform]} ·{" "}
            {formatArabicDateTime(item.occurredAt) ?? "غير محدد"}
          </Text>
        </View>
      </View>
      <View
        style={[styles.incomingBubble, { backgroundColor: colors.secondary }]}
      >
        {messageText &&
        !(media.length > 0 && messageText === "رسالة تحتوي على مرفق") ? (
          <Text
            selectable
            style={[styles.message, { color: colors.foreground }]}
          >
            {messageText}
          </Text>
        ) : null}
        {media.length > 0 ? <MetaInboxMedia media={media} /> : null}
      </View>
      {!item.replyText &&
      !item.replyStatus &&
      [
        "queued",
        "processing",
        "sending",
        "failed",
        "unknown",
        "skipped",
      ].includes(item.autoReplyStatus ?? "") ? (
        <View
          style={[
            styles.autoReplyStatus,
            {
              backgroundColor: colors.accent,
              borderColor: autoReplyNeedsAttention
                ? colors.warning
                : colors.border,
            },
          ]}
        >
          <Text
            style={{
              color: autoReplyNeedsAttention
                ? colors.warning
                : colors.mutedForeground,
              textAlign: "right",
            }}
          >
            {item.autoReplyStatus === "queued" ||
            item.autoReplyStatus === "processing"
              ? (postponedReason ?? "جارٍ إعداد الرد الآلي...")
              : item.autoReplyStatus === "sending"
                ? "جارٍ إرسال الرد الآلي..."
                : item.autoReplyStatus === "unknown"
                  ? "نتيجة الإرسال غير مؤكدة. تحقق من المحادثة قبل الرد لتجنب التكرار."
                  : item.autoReplyStatus === "skipped"
                    ? (autoReplyReason ??
                      "لم يُرسل رد آلي لهذه الرسالة. يمكنك الرد يدويًا.")
                    : (autoReplyReason ??
                      "تعذر إرسال الرد الآلي. يمكنك المتابعة بالرد يدويًا.")}
          </Text>
          {canRetryMetaAutoReply(item.autoReplyStatus) && onRetryAutoReply ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                retryingAutoReply
                  ? "جارٍ إعادة محاولة الرد الآلي"
                  : "إعادة محاولة الرد الآلي"
              }
              accessibilityState={{
                disabled: retryingAutoReply,
                busy: retryingAutoReply,
              }}
              disabled={retryingAutoReply}
              onPress={onRetryAutoReply}
              style={[
                styles.autoReplyRetry,
                {
                  borderColor: colors.controlBorder,
                  backgroundColor: retryingAutoReply
                    ? colors.disabled
                    : colors.secondary,
                },
              ]}
            >
              {/* Sits on `secondary`, where `primary` is 4.38:1 in light and
                  fails AA for text; `accentForeground` clears it. */}
              <Icon
                name="refresh-cw"
                size={13}
                color={
                  retryingAutoReply
                    ? colors.disabledForeground
                    : colors.accentForeground
                }
              />
              <Text
                style={[
                  styles.autoReplyRetryText,
                  {
                    color: retryingAutoReply
                      ? colors.disabledForeground
                      : colors.accentForeground,
                  },
                ]}
              >
                {retryingAutoReply ? "جارٍ الإعادة..." : "إعادة المحاولة"}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {item.autoReplyDraft?.text &&
      !item.replyText &&
      !item.replyStatus &&
      onSendAutoReplyDraft ? (
        <View
          style={[
            styles.draftSuggestion,
            {
              backgroundColor: colors.accent,
              borderColor: colors.warning,
            },
          ]}
        >
          <View style={styles.replyHeading}>
            <Icon name="sparkles" size={13} color={colors.warning} />
            <Text style={[styles.draftHeading, { color: colors.warning }]}>
              اقتراح رد آلي — يحتاج اعتمادك
            </Text>
          </View>
          <Text
            selectable
            style={[styles.message, { color: colors.foreground }]}
          >
            {item.autoReplyDraft.text}
          </Text>
          <Text style={[styles.draftHint, { color: colors.mutedForeground }]}>
            لم يُرسل هذا الرد لأنه لم يجتز فحص مطابقة الكتالوج. يمكنك إرساله كما
            هو أو تعديله في حقل الرد.
          </Text>
          <View style={styles.draftActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                sending ? "جارٍ إرسال الاقتراح" : "إرسال الاقتراح كما هو"
              }
              accessibilityState={{ disabled: sending, busy: sending }}
              disabled={sending}
              onPress={() => onSendAutoReplyDraft(item.autoReplyDraft!.text)}
              style={[
                styles.draftSend,
                {
                  backgroundColor: colors.primary,
                  opacity: sending ? 0.65 : 1,
                },
              ]}
            >
              <Icon name="send" size={14} color={colors.primaryForeground} />
              <Text
                style={[
                  styles.draftSendText,
                  { color: colors.primaryForeground },
                ]}
              >
                {sending ? "جارٍ الإرسال…" : "إرسال الاقتراح"}
              </Text>
            </Pressable>
            {onDismissAutoReplyDraft ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={
                  dismissingAutoReplyDraft
                    ? "جارٍ تجاهل الاقتراح"
                    : "تجاهل الاقتراح"
                }
                accessibilityState={{
                  disabled: dismissingAutoReplyDraft,
                  busy: dismissingAutoReplyDraft,
                }}
                disabled={dismissingAutoReplyDraft}
                onPress={onDismissAutoReplyDraft}
                style={[
                  styles.draftDismiss,
                  {
                    borderColor: colors.controlBorder,
                    opacity: dismissingAutoReplyDraft ? 0.6 : 1,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.draftDismissText,
                    { color: colors.mutedForeground },
                  ]}
                >
                  {dismissingAutoReplyDraft ? "جارٍ التجاهل..." : "تجاهل"}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}

      {item.replyText ? (
        <View
          style={[
            styles.sentReply,
            {
              backgroundColor: colors.accent,
              borderColor: colors.border,
            },
          ]}
        >
          <View style={styles.replyHeading}>
            <Icon name="send" size={13} color={colors.accentForeground} />
            <Text
              style={[styles.sentLabel, { color: colors.accentForeground }]}
            >
              الرد المرسل
            </Text>
            {item.repliedAt ? (
              <Text
                style={[styles.replyDate, { color: colors.mutedForeground }]}
              >
                {formatArabicDateTime(item.repliedAt)}
              </Text>
            ) : null}
          </View>
          <Text
            selectable
            style={[styles.message, { color: colors.foreground }]}
          >
            {item.replyText}
          </Text>
        </View>
      ) : item.replyStatus ? (
        <View
          style={[
            styles.autoReplyStatus,
            {
              backgroundColor: colors.accent,
              borderColor:
                item.replyStatus === "unknown" ? colors.warning : colors.border,
            },
          ]}
        >
          <Text
            style={{
              color:
                item.replyStatus === "unknown"
                  ? colors.warning
                  : colors.mutedForeground,
              textAlign: "right",
            }}
          >
            {item.replyStatus === "unknown"
              ? "نتيجة إرسال الرد غير مؤكدة. تحقق من محادثة ميتا؛ لا تعِد الإرسال إن كان الرد قد وصل."
              : "جارٍ إرسال الرد..."}
          </Text>
          {item.replyStatus === "unknown" ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                confirmingUnknown
                  ? "جارٍ التحقق من نتيجة الرد"
                  : "تأكيد عدم ظهور الرد وإتاحة إعادة المحاولة"
              }
              accessibilityState={{
                disabled: confirmingUnknown,
                busy: confirmingUnknown,
              }}
              disabled={confirmingUnknown}
              onPress={onConfirmUnknown}
              style={[
                styles.confirmRetryButton,
                {
                  backgroundColor: confirmingUnknown
                    ? colors.disabled
                    : colors.primary,
                },
              ]}
            >
              <Text
                style={{
                  color: confirmingUnknown
                    ? colors.disabledForeground
                    : colors.primaryForeground,
                  textAlign: "center",
                }}
              >
                {confirmingUnknown
                  ? "جارٍ التحقق..."
                  : "تحققت، لم يصل الرد — إتاحة إعادة الإرسال"}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : (
        <>
          {item.kind === "comment" ? (
            <Text style={[styles.publicReplyHint, { color: colors.warning }]}>
              هذا الرد علني وسيظهر أسفل التعليق.
            </Text>
          ) : null}
          <View style={styles.replyRow}>
            <CairoTextInput
              accessibilityLabel={
                item.kind === "comment"
                  ? "اكتب ردًا علنيًا على التعليق"
                  : "اكتب ردًا خاصًا على الرسالة"
              }
              value={replyText}
              onChangeText={onChangeReply}
              placeholder={
                item.kind === "comment"
                  ? "اكتب ردًا علنيًا..."
                  : "اكتب ردًا خاصًا..."
              }
              placeholderTextColor={colors.mutedForeground}
              multiline
              maxLength={2000}
              textAlign="right"
              style={[
                styles.input,
                {
                  color: colors.foreground,
                  borderColor: colors.controlBorder,
                  backgroundColor: colors.background,
                },
              ]}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={sending ? "جارٍ إرسال الرد" : "إرسال الرد"}
              accessibilityState={{
                disabled: sending || !replyText.trim(),
                busy: sending,
              }}
              disabled={sending || !replyText.trim()}
              onPress={onReply}
              style={({ pressed }) => [
                styles.sendButton,
                {
                  backgroundColor: colors.primary,
                  opacity:
                    sending || !replyText.trim() ? 0.45 : pressed ? 0.8 : 1,
                },
              ]}
            >
              <Icon name="send" size={17} color={colors.primaryForeground} />
            </Pressable>
          </View>
          {replyText.length >= 1800 ? (
            <Text
              accessibilityLiveRegion="polite"
              style={[
                styles.replyCharacterCount,
                {
                  color:
                    replyText.length >= 1950
                      ? colors.warning
                      : colors.mutedForeground,
                },
              ]}
            >
              {`${formatArabicNumber(replyText.length)} / ${formatArabicNumber(2000)} حرف`}
            </Text>
          ) : null}
        </>
      )}
    </Panel>
  );
}

const styles = StyleSheet.create({
  card: { gap: 10, padding: 12, borderRadius: 16 },
  header: { flexDirection: "row", alignItems: "center", gap: 12 },
  labels: { flex: 1, gap: 3 },
  actor: { fontSize: 14.5, fontWeight: "700", textAlign: "right" },
  meta: { fontSize: 12.5, textAlign: "right" },
  incomingBubble: {
    alignSelf: "flex-end",
    width: "100%",
    gap: 8,
    borderRadius: 14,
    borderTopRightRadius: 4,
    padding: 11,
  },
  message: { fontSize: 14.5, lineHeight: 23, textAlign: "right" },
  replyRow: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  // Arabic counter: CairoText already forces right in RTL, so say so here
  // rather than declaring an alignment the renderer overrides.
  replyCharacterCount: { fontSize: 11, textAlign: "right" },
  input: {
    flex: 1,
    minHeight: 44,
    maxHeight: 120,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
    textAlign: "right",
    writingDirection: "rtl",
  },
  draftSuggestion: {
    gap: 8,
    borderRadius: 14,
    borderWidth: 1,
    padding: 11,
  },
  draftHeading: {
    fontSize: 12.5,
    fontWeight: "700",
    textAlign: "right",
  },
  draftHint: {
    fontSize: 11.5,
    lineHeight: 17,
    textAlign: "right",
  },
  draftActions: {
    flexDirection: "row",
    gap: 10,
    justifyContent: "flex-start",
  },
  draftSend: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  draftSendText: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  draftDismiss: {
    minHeight: 44,
    justifyContent: "center",
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  draftDismissText: {
    fontSize: 12.5,
  },
  sendButton: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  sentReply: {
    alignSelf: "flex-start",
    width: "94%",
    gap: 7,
    borderWidth: 1,
    borderRadius: 14,
    borderTopLeftRadius: 4,
    padding: 11,
  },
  replyHeading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  replyDate: { marginLeft: "auto", fontSize: 12 },
  publicReplyHint: { fontSize: 13, textAlign: "right" },
  confirmRetryButton: {
    minHeight: 44,
    justifyContent: "center",
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  sentLabel: { fontSize: 13, fontWeight: "700", textAlign: "right" },
  autoReplyStatus: { borderWidth: 1, borderRadius: 10, padding: 10 },
  autoReplyRetry: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    alignSelf: "flex-start",
    marginTop: 9,
    borderRadius: 9,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  autoReplyRetryText: { fontSize: 13, fontWeight: "700" },
});
