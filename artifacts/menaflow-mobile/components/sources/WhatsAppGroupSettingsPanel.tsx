import type { WhatsAppLinkReviewPageSummaryProcessing } from "@workspace/api-client-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  TextInput,
  StyleSheet,
  View,
} from "react-native";
import * as Haptics from "expo-haptics";
import {
  listWhatsAppGroupSenders,
  updateWhatsAppSenderPolicy,
} from "@workspace/api-client-react";
import type { WhatsAppGroupSender } from "@workspace/api-client-react";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { useColors } from "@/hooks/useColors";
import { formatArabicNumber } from "@/lib/formatting";
import { formatUserErrorMessage } from "@/lib/user-error-message";
import {
  formatSenderIdentity,
  linkAutomationDescriptionAr,
  linkAutomationLabelAr,
  senderRoleLabelAr,
  senderTrustLabelAr,
  type LinkAutomationMode,
  type SenderRole,
  type SenderTrust,
} from "@/lib/whatsapp-link-review-copy";
import { workspaceStyles as styles } from "./whatsapp-group-workspace-styles";

type NoticeTone = "info" | "success" | "warning" | "error";
type WorkflowMutationOptions = {
  reloadMessages?: boolean;
  includeSenders?: boolean;
  includeSyncStatus?: boolean;
  includeProducts?: boolean;
};

const AUTOMATION_MODES: readonly LinkAutomationMode[] = [
  "auto",
  "suggest",
  "manual",
];
const SENDER_ROLES: readonly SenderRole[] = ["supplier", "buyer", "unknown"];
const SENDER_TRUSTS: readonly SenderTrust[] = ["trusted", "normal", "muted"];

function haptic(): void {
  if (Platform.OS === "web") return;
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
}

function duration(seconds: number) {
  return seconds < 60 ? `${formatArabicNumber(seconds)} ث` : `${formatArabicNumber(Math.ceil(seconds/60))} د`;
}

export function WhatsAppGroupSettingsPanel({
  syncPolicy,
  automaticExtraction,
  processing,
  visible,
  reloadKey,
  groupId,
  groupJid,
  instanceName,
  automation,
  automationSaving,
  undoPercent,
  autoUndone24h,
  onAutomationChange,
  onWorkflowMutated,
  onRefreshReviews,
  onNotice,
}: {
  visible: boolean;
  reloadKey: number;
  groupId: string | null;
  groupJid: string | null;
  instanceName?: string | null;
  automation: LinkAutomationMode;
  automationSaving: boolean;
  syncPolicy?: {syncMessagesEnabled?: boolean;syncImagesEnabled?: boolean;syncVideosEnabled?: boolean};
  automaticExtraction?: boolean;
  processing?: WhatsAppLinkReviewPageSummaryProcessing;
  undoPercent: number | null;
  autoUndone24h: number;
  onAutomationChange: (mode: LinkAutomationMode) => void;
  onWorkflowMutated: (
    options?: WorkflowMutationOptions,
  ) => Promise<void> | void;
  onRefreshReviews: () => Promise<void>;
  onNotice: (tone: NoticeTone, message: string) => void;
}) {
  const colors = useColors();
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(12);
  const [senders, setSenders] = useState<WhatsAppGroupSender[]>([]);
  const [sendersLoading, setSendersLoading] = useState(false);
  const [sendersError, setSendersError] = useState<string | null>(null);
  const [savingSenderKey, setSavingSenderKey] = useState<string | null>(null);
  const requestVersion = useRef(0);
  const previousGroupId = useRef(groupId);
  const groupIdRef = useRef(groupId);
  groupIdRef.current = groupId;

  const loadSenders = useCallback(async () => {
    if (!visible || !groupId) return;
    const request = ++requestVersion.current;
    setSendersLoading(true);
    setSendersError(null);
    try {
      const result = await listWhatsAppGroupSenders({
        groupId,
        ...(instanceName ? { instanceName } : {}),
      });
      if (request !== requestVersion.current) return;
      setSenders(result.senders);
    } catch (error) {
      if (request !== requestVersion.current) return;
      setSendersError(
        formatUserErrorMessage(error, "تعذر تحميل قائمة المُرسلين."),
      );
    } finally {
      if (request === requestVersion.current) setSendersLoading(false);
    }
  }, [groupId, instanceName, visible]);

  useEffect(() => {
    if (previousGroupId.current !== groupId) {
      previousGroupId.current = groupId;
      setSenders([]);
      setSavingSenderKey(null);
    }
    if (visible && groupId) void loadSenders();
    else requestVersion.current += 1;
  }, [groupId, loadSenders, reloadKey, visible]);

  const updateSender = useCallback(
    async (
      sender: WhatsAppGroupSender,
      patch: { role?: SenderRole; trust?: SenderTrust },
    ) => {
      if (!groupId || savingSenderKey) return;
      const senderGroupId = groupId;
      setSavingSenderKey(sender.senderKey);
      try {
        const result = await updateWhatsAppSenderPolicy({
          groupId: senderGroupId,
          senderId: sender.senderKey,
          ...(instanceName ? { instanceName } : {}),
          ...patch,
        });
        if (senderGroupId !== groupIdRef.current) return;
        setSenders((current) =>
          current.map((entry) =>
            entry.senderKey === sender.senderKey
              ? {
                  ...entry,
                  role: result.sender.role,
                  trust: result.sender.trust,
                }
              : entry,
          ),
        );
        haptic();
        onNotice("success", "تم تحديث صلاحية المُرسل.");
        await Promise.all([
          Promise.resolve(
            onWorkflowMutated({
              reloadMessages: Boolean(groupJid),
              includeSenders: true,
              includeSyncStatus: false,
              includeProducts: false,
            }),
          ),
          onRefreshReviews(),
        ]);
      } catch (error) {
        if (senderGroupId === groupIdRef.current) {
          onNotice(
            "error",
            formatUserErrorMessage(error, "تعذر حفظ صلاحية المُرسل."),
          );
        }
      } finally {
        if (senderGroupId === groupIdRef.current) setSavingSenderKey(null);
      }
    },
    [
      groupId,
      groupJid,
      instanceName,
      onNotice,
      onRefreshReviews,
      onWorkflowMutated,
      savingSenderKey,
    ],
  );

  const results = senders.filter((s) =>
    [s.displayName, s.phoneDigits, s.senderKey, s.lidId].some((v) =>
      v?.toLowerCase().includes(query.trim().toLowerCase()),
    ),
  );
  if (!visible || !groupId) return null;

  return (
    <View style={styles.settingsContent}>
      <View style={styles.settingsSection}>
        <Text style={[styles.settingsTitle, {color:colors.foreground}]}>إعدادات المعالجة</Text>
        {([ ["الرسائل",syncPolicy?.syncMessagesEnabled], ["الصور",syncPolicy?.syncImagesEnabled], ["الفيديو",syncPolicy?.syncVideosEnabled], ["استخراج المنتجات تلقائيًا",automaticExtraction] ] as const).map(([name,enabled]) => enabled == null ? null : (
          <Text key={name} style={[styles.settingsHint,{color:enabled?colors.foreground:colors.warning}]}>{name} · {enabled ? "مفعّل" : "معطّل"}</Text>
        ))}
        {syncPolicy?.syncVideosEnabled === false || syncPolicy?.syncImagesEnabled === false ? (
          <Text style={[styles.settingsHint,{color:colors.mutedForeground}]}>لتنزيل الوسائط المعطّلة، غيّر إعدادات مزامنة اتصال واتساب.</Text>
        ) : null}
        {processing ? <>
          <Text style={[styles.settingsTitle, {color:colors.foreground}]}>آخر 24 ساعة · {formatArabicNumber(processing.received)} رسالة</Text>
          <Text style={[styles.settingsHint,{color:colors.foreground}]}>بصمات الصور: {formatArabicNumber(processing.analyzed)} من {formatArabicNumber(processing.stored)} محفوظة</Text>
          {processing.visionMode ? <Text style={[styles.settingsHint,{color:colors.foreground}]}>وضع التحليل البصري بالخادم: {processing.visionMode === "live" ? "مفعّل" : processing.visionMode === "shadow" ? "محاكاة بالبصمات المحفوظة" : "معطّل"}</Text> : null}
          {processing.automatic != null && processing.conflicts != null ? <Text style={[styles.settingsHint,{color:colors.foreground}]}>روابط تلقائية: {formatArabicNumber(processing.automatic)} · تعارضات معلّقة: {formatArabicNumber(processing.conflicts)}</Text> : null}
          {processing.expired ? <Text style={[styles.settingsHint,{color:colors.warning}]}>منها صور منتهية الصلاحية: {formatArabicNumber(processing.expired)}</Text> : null}
          {processing.meanSeconds != null ? <Text style={[styles.settingsHint,{color:colors.mutedForeground}]}>متوسط الانتظار حتى تسجيل البصمة: {duration(processing.meanSeconds)}</Text> : null}
          {processing.pending || processing.failed ? <Text style={[styles.settingsHint,{color:colors.warning}]}>بانتظار التنزيل: {formatArabicNumber(processing.pending)} · تعذّر: {formatArabicNumber(processing.failed)}</Text> : null}
          {processing.oldestSeconds !== null ? <Text style={[styles.settingsHint,{color:processing.oldestSeconds>120?colors.warning:colors.foreground}]}>أقدم صورة بلا بصمة منذ {duration(processing.oldestSeconds)}</Text> : null}
          {processing.p95Seconds !== null ? <Text style={[styles.settingsHint,{color:colors.mutedForeground}]}>وقت تسجيل البصمة لـ ٩٥٪ من الصور المحللة: {duration(processing.p95Seconds)}</Text> : null}
        </> : null}
      </View>
      <View style={styles.settingsSection}>
        <View style={styles.settingsHeaderRow}>
          <Text style={[styles.settingsTitle, { color: colors.foreground }]}>
            وضع ربط الرسائل
          </Text>
          {automationSaving ? (
            <ActivityIndicator size="small" color={colors.primary} />
          ) : null}
        </View>
        <View style={styles.segmentRow}>
          {AUTOMATION_MODES.map((mode) => {
            const active = automation === mode;
            return (
              <Pressable
                key={mode}
                accessibilityRole="button"
                accessibilityState={{
                  selected: active,
                  disabled: automationSaving,
                }}
                disabled={automationSaving}
                onPress={() => onAutomationChange(mode)}
                style={[
                  styles.segmentBtn,
                  {
                    backgroundColor: active
                      ? colors.primary
                      : colors.background,
                    borderColor: active ? colors.primary : colors.controlBorder,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.segmentLabel,
                    {
                      color: active
                        ? colors.primaryForeground
                        : colors.foreground,
                    },
                  ]}
                >
                  {linkAutomationLabelAr(mode)}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <Text style={[styles.settingsHint, { color: colors.mutedForeground }]}>
          {linkAutomationDescriptionAr(automation)}
        </Text>
      </View>

      <View
        style={[
          styles.settingsSection,
          {
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: colors.border,
            paddingTop: 10,
          },
        ]}
      >
        <View style={styles.settingsHeaderRow}>
          <View style={styles.reviewTitleRow}>
            <Icon name="users" size={14} color={colors.primary} />
            <Text style={[styles.settingsTitle, { color: colors.foreground }]}>
              صلاحيات المُرسلين
            </Text>
          </View>
          {autoUndone24h > 0 || undoPercent !== null ? (
            <Text style={[styles.settingsHint, { color: colors.warning }]}>
              تراجعات المستخدم (24 س): {formatArabicNumber(autoUndone24h)}
              {undoPercent !== null ? `\nمن روابط آخر 24 س: ${formatArabicNumber(undoPercent)}٪` : null}
            </Text>
          ) : null}
        </View>
        <Text style={[styles.settingsHint, { color: colors.mutedForeground }]}>
          يُستخدم الدور لتمييز المورّد عن المشتري، وتؤثر الثقة في قرارات الربط
          التلقائي.
        </Text>
        {senders.length > 0 ? (
          <TextInput
            accessibilityLabel="بحث في المرسلين"
            placeholder="الاسم أو الرقم"
            placeholderTextColor={colors.mutedForeground}
            style={[
              styles.dateField,
              {
                writingDirection: "rtl",
                textAlign: "right",
                color: colors.foreground,
                borderColor: colors.controlBorder,
              },
            ]}
            value={query}
            onChangeText={(q) => {
              setQuery(q);
              setLimit(12);
            }}
          />
        ) : null}
        {sendersLoading && senders.length === 0 ? (
          <ActivityIndicator size="small" color={colors.primary} />
        ) : sendersError ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="إعادة محاولة تحميل المرسلين"
            onPress={() => void loadSenders()}
          >
            <Text style={[styles.settingsHint, { color: colors.destructive }]}>
              {sendersError} · اضغط لإعادة المحاولة
            </Text>
          </Pressable>
        ) : senders.length === 0 ? (
          <Text
            style={[styles.settingsHint, { color: colors.mutedForeground }]}
          >
            لا يوجد مُرسلون مسجّلون لهذه المجموعة بعد.
          </Text>
        ) : !results.length ? (
          <Text style={{ color: colors.foreground }}>لا يوجد مرسل مطابق</Text>
        ) : (
          results.slice(0, limit).map((sender) => {
            const busy = savingSenderKey === sender.senderKey;
            const display = formatSenderIdentity({
              displayName: sender.displayName,
              phoneDigits: sender.phoneDigits,
              lidId: sender.lidId,
              senderKey: sender.senderKey,
            });
            return (
              <View
                key={sender.senderKey}
                style={[
                  styles.senderRow,
                  {
                    backgroundColor: colors.background,
                    borderColor: colors.border,
                    opacity: busy ? 0.6 : 1,
                  },
                ]}
              >
                <View style={styles.senderTopRow}>
                  <Text
                    style={[styles.senderName, { color: colors.foreground }]}
                    numberOfLines={1}
                  >
                    {display}
                  </Text>
                  <Text
                    style={[
                      styles.reviewTimeText,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    {sender.messageCount != null
                      ? `${formatArabicNumber(sender.messageCount)} رسالة · `
                      : ""}
                    {formatArabicNumber(sender.productMessageCount)} عرض
                  </Text>
                </View>
                <Text style={{ color: colors.mutedForeground, fontSize: 13 }}>
                  دور المرسل
                </Text>
                <View style={styles.senderChipsRow}>
                  {SENDER_ROLES.map((role) => {
                    const active = sender.role === role;
                    return (
                      <Pressable
                        key={role}
                        accessibilityRole="radio"
                        accessibilityState={{
                          checked: active,
                          disabled: Boolean(savingSenderKey),
                        }}
                        disabled={Boolean(savingSenderKey)}
                        onPress={() => void updateSender(sender, { role })}
                        style={[
                          styles.miniPill,
                          {
                            backgroundColor: active
                              ? colors.primary
                              : colors.card,
                            borderColor: active
                              ? colors.primary
                              : colors.controlBorder,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.miniPillText,
                            {
                              color: active
                                ? colors.primaryForeground
                                : colors.foreground,
                            },
                          ]}
                        >
                          {senderRoleLabelAr(role)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <Text style={{ color: colors.mutedForeground, fontSize: 13 }}>
                  مستوى الثقة
                </Text>
                <View style={styles.senderChipsRow}>
                  {SENDER_TRUSTS.map((trust) => {
                    const active = sender.trust === trust;
                    return (
                      <Pressable
                        key={trust}
                        accessibilityRole="radio"
                        accessibilityState={{
                          checked: active,
                          disabled: Boolean(savingSenderKey),
                        }}
                        disabled={Boolean(savingSenderKey)}
                        onPress={() => void updateSender(sender, { trust })}
                        style={[
                          styles.miniPill,
                          {
                            backgroundColor: active
                              ? trust === "muted"
                                ? colors.destructive
                                : colors.accent
                              : colors.card,
                            borderColor: active
                              ? trust === "muted"
                                ? colors.destructive
                                : colors.primary
                              : colors.controlBorder,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.miniPillText,
                            {
                              color: active
                                ? trust === "muted"
                                  ? colors.primaryForeground
                                  : colors.accentForeground
                                : colors.foreground,
                            },
                          ]}
                        >
                          {senderTrustLabelAr(trust)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            );
          })
        )}
        {results.length > limit ? (
          <Pressable
            accessibilityRole="button"
            style={[styles.miniPill, { borderColor: colors.primary }]}
            onPress={() => setLimit(results.length)}
          >
            <Text style={{ color: colors.primary }}>
              عرض جميع المرسلين ({results.length})
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
