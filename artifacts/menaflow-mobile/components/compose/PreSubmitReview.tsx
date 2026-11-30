import { Modal, Pressable, ScrollView, View } from "react-native";
import { Image } from "expo-image";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { SocialPlatformIcon } from "@/components/SocialPlatformIcon";
import { useColors } from "@/hooks/useColors";
import { platformLabel } from "@/lib/content-utils";
import type { PreflightIssue } from "@/lib/preflight";

export type ComposeChannel = "facebook" | "instagram" | "whatsapp";

export type ComposeMedia = {
  id: string;
  url: string;
  mediaType: string;
};

type PreSubmitReviewProps = {
  visible: boolean;
  target: "review" | "scheduled" | null;
  title: string;
  body: string;
  channels: ComposeChannel[];
  media: ComposeMedia[];
  scheduleLabel: string | null;
  issues: PreflightIssue[];
  submitting: boolean;
  onClose: () => void;
  onConfirm: () => void;
};

/**
 * The last honest look before a post leaves the composer.
 *
 * The composer already runs the same pre-flight rules as the queue, but a
 * blocked-check badge at the bottom of a long form is easy to miss — and this
 * is the moment the post becomes someone else's work to approve. So the confirm
 * step shows the post as the platform will show it, the exact destination, and
 * what is still wrong, then asks once.
 *
 * Deliberately no "success" or "scheduled!" assertion here: this sheet only
 * reports what the merchant typed. Anything about the future is the server's
 * answer, not the composer's promise.
 */
export function PreSubmitReview({
  visible,
  target,
  title,
  body,
  channels,
  media,
  scheduleLabel,
  issues,
  submitting,
  onClose,
  onConfirm,
}: PreSubmitReviewProps) {
  const colors = useColors();
  const metaChannels = channels.filter(
    (channel): channel is "facebook" | "instagram" =>
      channel === "facebook" || channel === "instagram",
  );
  const blocked = issues.filter((issue) => issue.severity === "block");
  const canConfirm = blocked.length === 0 && !submitting && body.trim().length > 0;

  const heading =
    target === "scheduled" ? "تأكيد الجدولة" : "تأكيد الإرسال للمراجعة";
  const confirmLabel =
    target === "scheduled" ? "جدول المنشور" : "أرسل للمراجعة";

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={[stylesModal.backdrop, { backgroundColor: colors.overlay }]}>
        <View
          style={[
            stylesModal.sheet,
            { backgroundColor: colors.background, borderColor: colors.border },
          ]}
        >
          <View style={stylesModal.header}>
            <View style={{ flex: 1 }}>
              <Text style={[stylesModal.title, { color: colors.foreground }]}>
                {heading}
              </Text>
              <Text style={[stylesModal.subtitle, { color: colors.mutedForeground }]}>
                {scheduleLabel
                  ? `سيُنشر في ${scheduleLabel}`
                  : `سيصل إلى مراجعتك كمسودة جاهزة على ${channels.map(platformLabel).join(" و")}`}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="إغلاق المراجعة"
              onPress={onClose}
              style={stylesModal.close}
            >
              <Icon name="x" size={19} color={colors.mutedForeground} />
            </Pressable>
          </View>

          <ScrollView
            contentContainerStyle={{ gap: 10, paddingBottom: 4 }}
            showsVerticalScrollIndicator={false}
          >
            <View
              style={[
                stylesModal.frame,
                { backgroundColor: colors.card, borderColor: colors.border },
              ]}
            >
              <View style={stylesModal.frameHeader}>
                <View
                  style={[
                    stylesModal.avatar,
                    { borderColor: colors.border, backgroundColor: colors.secondary },
                  ]}
                >
                  {metaChannels[0] ? (
                    <SocialPlatformIcon platform={metaChannels[0]} size={26} />
                  ) : (
                    <Icon name="file-text" size={20} color={colors.mutedForeground} />
                  )}
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={[stylesModal.frameName, { color: colors.foreground }]}>
                    {metaChannels.length > 0
                      ? `سيظهر على ${metaChannels.map(platformLabel).join(" و")}`
                      : "منشور بلا منصة"}
                  </Text>
                  <Text style={[stylesModal.frameMeta, { color: colors.mutedForeground }]}>
                    {media.length > 0
                      ? `${media.length} وسائط مرفقة`
                      : "بلا وسائط"}
                  </Text>
                </View>
              </View>
              <View style={{ paddingHorizontal: 12, paddingBottom: 10 }}>
                {title.trim() ? (
                  <Text
                    numberOfLines={2}
                    style={[stylesModal.postTitle, { color: colors.foreground }]}
                  >
                    {title.trim()}
                  </Text>
                ) : null}
                <Text
                  style={[stylesModal.postBody, { color: colors.foreground }]}
                  numberOfLines={8}
                >
                  {body.trim() || "لا يوجد نص"}
                </Text>
              </View>
              {media[0] ? (
                media[0].mediaType === "image" ? (
                  <Image
                    source={{ uri: media[0].url }}
                    style={stylesModal.media}
                    contentFit="cover"
                    cachePolicy="disk"
                    accessibilityLabel="وسيط المنشور"
                  />
                ) : (
                  <View
                    style={[
                      stylesModal.media,
                      {
                        backgroundColor: colors.accent,
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 6,
                      },
                    ]}
                  >
                    <Icon name="play" size={26} color={colors.primary} />
                    <Text style={[stylesModal.frameMeta, { color: colors.primary }]}>
                      فيديو
                    </Text>
                  </View>
                )
              ) : null}
            </View>

            {issues.length === 0 ? (
              <View
                style={[stylesModal.checkRow, { backgroundColor: colors.greenSoft }]}
              >
                <Icon name="check-circle" size={16} color={colors.green} />
                <Text style={[stylesModal.checkText, { color: colors.green }]}>
                  لا يوجد ما يمنع النشر على المنصات المختارة.
                </Text>
              </View>
            ) : (
              issues.map((issue) => (
                <View
                  key={`${issue.id}-${issue.channel}`}
                  style={[
                    stylesModal.checkRow,
                    {
                      backgroundColor:
                        issue.severity === "block"
                          ? colors.destructiveSoft
                          : colors.warningSoft,
                    },
                  ]}
                >
                  <Icon
                    name="alert-circle"
                    size={16}
                    color={
                      issue.severity === "block"
                        ? colors.destructive
                        : colors.warning
                    }
                  />
                  <View style={{ flex: 1 }}>
                    <Text
                      style={[
                        stylesModal.checkText,
                        {
                          color:
                            issue.severity === "block"
                              ? colors.destructive
                              : colors.warning,
                        },
                      ]}
                    >
                      {issue.title}
                    </Text>
                    <Text
                      style={[stylesModal.checkDetail, { color: colors.mutedForeground }]}
                    >
                      {issue.detail}
                    </Text>
                  </View>
                </View>
              ))
            )}
          </ScrollView>

          <View style={stylesModal.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={confirmLabel}
              disabled={!canConfirm}
              accessibilityState={{ disabled: !canConfirm, busy: submitting }}
              onPress={onConfirm}
              style={[
                stylesModal.primary,
                { backgroundColor: canConfirm ? colors.primary : colors.disabled },
              ]}
            >
              <Icon
                name={submitting ? "clock" : target === "scheduled" ? "calendar-clock" : "send"}
                size={16}
                color={canConfirm ? colors.primaryForeground : colors.disabledForeground}
              />
              <Text
                style={[
                  stylesModal.primaryText,
                  { color: canConfirm ? colors.primaryForeground : colors.disabledForeground },
                ]}
              >
                {submitting
                  ? "جارٍ الحفظ…"
                  : blocked.length > 0
                    ? `${blocked.length} مانع — أصلحه`
                    : confirmLabel}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="عودة للتعديل"
              disabled={submitting}
              onPress={onClose}
              style={[stylesModal.secondary, { borderColor: colors.controlBorder }]}
            >
              <Text style={[stylesModal.secondaryText, { color: colors.foreground }]}>
                عودة للتعديل
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const stylesModal = {
  backdrop: { flex: 1, justifyContent: "flex-end" as const },
  sheet: {
    maxHeight: "88%" as const,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderWidth: 1,
    padding: 16,
    gap: 12,
  },
  header: { flexDirection: "row" as const, alignItems: "flex-start" as const, gap: 10 },
  title: { fontSize: 16, fontWeight: "800" as const, textAlign: "right" as const },
  subtitle: {
    fontSize: 12,
    lineHeight: 19,
    textAlign: "right" as const,
    marginTop: 2,
  },
  close: {
    width: 44,
    height: 44,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    marginTop: -10,
    marginLeft: -10,
  },
  frame: { borderWidth: 1, borderRadius: 16, overflow: "hidden" as const },
  frameHeader: {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 9,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  avatar: {
    width: 38,
    height: 38,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: "center" as const,
    justifyContent: "center" as const,
  },
  frameName: { fontSize: 13, fontWeight: "800" as const, textAlign: "right" as const },
  frameMeta: { fontSize: 12, textAlign: "right" as const },
  postTitle: {
    fontSize: 14,
    fontWeight: "800" as const,
    textAlign: "right" as const,
    marginBottom: 4,
  },
  postBody: { fontSize: 13.5, lineHeight: 21, textAlign: "right" as const },
  media: { width: "100%" as const, height: 168 },
  checkRow: {
    flexDirection: "row" as const,
    alignItems: "flex-start" as const,
    gap: 8,
    borderRadius: 12,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  checkText: { flex: 1, fontSize: 12.5, fontWeight: "700" as const, lineHeight: 19, textAlign: "right" as const },
  checkDetail: { fontSize: 12, lineHeight: 18, textAlign: "right" as const, marginTop: 2 },
  actions: { flexDirection: "row" as const, gap: 8 },
  primary: {
    flex: 1,
    minHeight: 48,
    borderRadius: 12,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    gap: 7,
  },
  primaryText: { fontSize: 14, fontWeight: "800" as const },
  secondary: {
    minHeight: 48,
    borderWidth: 1,
    borderRadius: 12,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    paddingHorizontal: 14,
  },
  secondaryText: { fontSize: 13.5, fontWeight: "700" as const },
};
