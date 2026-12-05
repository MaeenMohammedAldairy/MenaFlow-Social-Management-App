import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import {
  type WhatsAppSyncStatusEntry,
  type WhatsAppSyncStatusResponse,
} from "@workspace/api-client-react";
import { CairoText as Text, CairoTextInput } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import {
  ActionButton,
  AppSwitch,
  EmptyState,
  Panel,
  StatusPill,
} from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import {
  describeWhatsAppSyncFailure,
  describeWhatsAppSyncStatus,
} from "@/lib/whatsapp-sync-copy";
import {
  arabicCountPhrase,
  formatArabicMessagesCount,
  formatArabicNumber,
  formatArabicRelativeTime,
  normalizeArabicDigits,
} from "@/lib/formatting";
import { whatsappSyncGroupPage } from "@/lib/whatsapp-sync-group-page";
import { linkAutomationLabelAr } from "@/lib/whatsapp-link-review-copy";

export type WhatsAppSyncSettingKey =
  | "autoSyncEnabled"
  | "syncMessagesEnabled"
  | "syncImagesEnabled"
  | "syncVideosEnabled";

interface WhatsAppSyncStatusPanelProps {
  status?: WhatsAppSyncStatusResponse;
  groups: WhatsAppSyncStatusEntry[];
  hasGroups: boolean;
  accountName?: string | null;
  loading: boolean;
  hasError: boolean;
  autoSyncSaving: Record<WhatsAppSyncSettingKey, boolean>;
  syncing: boolean;
  syncNotice?: string | null;
  syncPreviousMessages: boolean;
  onSyncPreviousMessagesChange: (enabled: boolean) => void;
  historyMessageLimit: string;
  onHistoryMessageLimitChange: (value: string) => void;
  onUpdateSetting: (setting: WhatsAppSyncSettingKey, enabled: boolean) => void;
  onManageGroups: () => void;
  pendingLinkReviewCount?: number;
  onOpenLinkReviews: (groupId?: string) => void;
  onOpenConnectionSheet?: () => void;
  onRefresh: () => void;
  onOpenGroupMessages: (
    groupJid: string,
    groupName: string,
    initialFilter?: "all" | "actionable",
  ) => void;
  onRunSync: (groupJid?: string) => void;
  onRepairWebhook?: () => void;
  repairingWebhook?: boolean;
}

const syncSettings = [
  ["syncMessagesEnabled", "مزامنة الرسائل النصية"],
  ["syncImagesEnabled", "مزامنة الصور"],
  ["syncVideosEnabled", "مزامنة الفيديوهات"],
] as const satisfies readonly [WhatsAppSyncSettingKey, string][];

export function WhatsAppSyncStatusPanel({
  status,
  groups,
  hasGroups,
  accountName,
  loading,
  hasError,
  autoSyncSaving,
  syncing,
  syncNotice,
  syncPreviousMessages,
  onSyncPreviousMessagesChange,
  historyMessageLimit,
  onHistoryMessageLimitChange,
  onUpdateSetting,
  onManageGroups,
  pendingLinkReviewCount = 0,
  onOpenLinkReviews,
  onOpenConnectionSheet,
  onRefresh,
  onOpenGroupMessages,
  onRunSync,
  onRepairWebhook,
  repairingWebhook = false,
}: WhatsAppSyncStatusPanelProps) {
  const colors = useColors();
  const [settingsExpanded, setSettingsExpanded] = useState(false);
  const [groupPageIndex, setGroupPageIndex] = useState(0);
  const groupPage = whatsappSyncGroupPage(groups, groupPageIndex);
  useEffect(() => {
    if (groupPage.page !== groupPageIndex) setGroupPageIndex(groupPage.page);
  }, [groupPage.page, groupPageIndex]);

  const savedMessageCount = groups.reduce(
    (total, group) => total + group.savedMessageCount,
    0,
  );
  const autoExtractCount = groups.filter(
    (group) => group.productAutoExtract === true,
  ).length;
  const latestSyncAt = groups.reduce<string | null>((latest, group) => {
    if (!group.lastSyncedAt || !Number.isFinite(Date.parse(group.lastSyncedAt))) {
      return latest;
    }
    return !latest || Date.parse(group.lastSyncedAt) > Date.parse(latest)
      ? group.lastSyncedAt
      : latest;
  }, null);
  const latestSyncLabel = formatArabicRelativeTime(latestSyncAt) ?? "لم تبدأ بعد";

  const settingsSummary = useMemo(() => {
    if (loading) return "جارٍ تحميل الإعدادات…";
    if (hasError || !status) return "اضغط لعرض خيارات المزامنة";
    const parts: string[] = [];
    parts.push(status.autoSyncEnabled ? "تلقائية" : "يدوية");
    const types: string[] = [];
    if (status.syncMessagesEnabled) types.push("رسائل");
    if (status.syncImagesEnabled) types.push("صور");
    if (status.syncVideosEnabled) types.push("فيديو");
    if (types.length > 0) parts.push(types.join(" و"));
    parts.push(
      syncPreviousMessages
        ? `سجل سابق (${historyMessageLimit || "500"})`
        : "الرسائل الجديدة فقط",
    );
    return parts.join(" · ");
  }, [hasError, historyMessageLimit, loading, status, syncPreviousMessages]);

  const renderSettingRow = (
    setting: WhatsAppSyncSettingKey,
    label: string,
    value: boolean | undefined,
    isLast = false,
  ) => {
    const unavailable = value === undefined;
    const disabled =
      loading || hasError || unavailable || syncing || autoSyncSaving[setting];
    const stateLabel = loading
      ? "جارٍ التحميل"
      : hasError || unavailable
        ? "غير متاح"
        : null;
    return (
      <View
        key={setting}
        style={[
          styles.settingRow,
          !isLast && {
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: colors.border,
          },
        ]}
      >
        <Text style={[styles.settingLabel, { color: colors.foreground }]}>
          {label}
        </Text>
        {stateLabel ? (
          <Text style={[styles.settingState, { color: colors.mutedForeground }]}>
            {stateLabel}
          </Text>
        ) : null}
        <AppSwitch
          accessibilityLabel={label}
          value={Boolean(value)}
          disabled={disabled}
          onValueChange={(enabled) => onUpdateSetting(setting, enabled)}
        />
      </View>
    );
  };

  return (
    <View style={styles.container}>
      {/* Unified WhatsApp Connection Status + Compact 3-Metric Card */}
      <Panel>
        <View style={styles.topRow}>
          <Pressable
            accessibilityRole={onOpenConnectionSheet ? "button" : "summary"}
            accessibilityLabel="إدارة اتصال واتساب"
            disabled={!onOpenConnectionSheet}
            onPress={onOpenConnectionSheet}
            style={({ pressed }) => [
              styles.connectionTrigger,
              { opacity: onOpenConnectionSheet && pressed ? 0.78 : 1 },
            ]}
          >
            <View style={styles.connectionTitleRow}>
              <View
                style={[styles.statusDot, { backgroundColor: colors.primary }]}
              />
              <Text
                style={[styles.connectionTitle, { color: colors.foreground }]}
              >
                واتساب متصل
              </Text>
              {onOpenConnectionSheet ? (
                <Icon name="chevron-down" size={15} color={colors.primary} />
              ) : null}
            </View>
            <Text
              style={[styles.connectionMeta, { color: colors.mutedForeground }]}
              numberOfLines={1}
            >
              {accountName?.trim()
                ? `${accountName.trim()} · آخر مزامنة: ${latestSyncLabel}`
                : `آخر مزامنة: ${latestSyncLabel}`}
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            disabled={syncing || loading || !hasGroups}
            onPress={() => onRunSync()}
            style={({ pressed }) => [
              styles.syncAllButton,
              {
                backgroundColor:
                  syncing || loading || !hasGroups
                    ? colors.disabled
                    : colors.primary,
                opacity: !(syncing || loading || !hasGroups) && pressed ? 0.86 : 1,
              },
            ]}
          >
            {syncing ? (
              <ActivityIndicator
                size="small"
                color={colors.disabledForeground}
              />
            ) : (
              <Icon
                name="refresh-cw"
                size={14}
                color={
                  !hasGroups || loading
                    ? colors.disabledForeground
                    : colors.primaryForeground
                }
              />
            )}
            <Text
              style={[
                styles.syncAllLabel,
                {
                  color:
                    syncing || loading || !hasGroups
                      ? colors.disabledForeground
                      : colors.primaryForeground,
                },
              ]}
            >
              {syncing ? "جارٍ…" : "مزامنة الكل"}
            </Text>
          </Pressable>
        </View>

        {syncNotice ? (
          <View
            style={[
              styles.notice,
              {
                backgroundColor: colors.warningSoft,
                borderColor: colors.warning,
              },
            ]}
            accessible
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
          >
            <Icon name="alert-circle" size={16} color={colors.warning} />
            <Text style={[styles.noticeText, { color: colors.foreground }]}>
              {syncNotice}
            </Text>
          </View>
        ) : null}

        {hasError ? (
          <View style={styles.errorState}>
            <Text style={[styles.error, { color: colors.destructive }]}>
              تعذّر تحميل حالة المزامنة من الخادم.
            </Text>
            <ActionButton
              label="إعادة تحميل الحالة"
              icon="refresh-cw"
              secondary
              onPress={onRefresh}
            />
          </View>
        ) : loading ? (
          <View style={styles.metricsGrid} accessibilityLabel="جارٍ تحميل إحصائيات المزامنة">
            {[0, 1, 2].map((idx) => (
              <View
                key={idx}
                style={[
                  styles.metricBox,
                  {
                    backgroundColor: colors.background,
                    borderColor: colors.border,
                  },
                ]}
              >
                <View
                  style={[
                    styles.skeletonValue,
                    { backgroundColor: colors.muted },
                  ]}
                />
                <View
                  style={[
                    styles.skeletonLabel,
                    { backgroundColor: colors.muted },
                  ]}
                />
              </View>
            ))}
          </View>
        ) : (
          <View style={styles.metricsGrid}>
            <View
              style={[
                styles.metricBox,
                {
                  backgroundColor: colors.background,
                  borderColor: colors.border,
                },
              ]}
            >
              <Text style={[styles.metricValue, { color: colors.foreground }]}>
                {formatArabicNumber(groups.length)}
              </Text>
              <Text
                style={[styles.metricLabel, { color: colors.mutedForeground }]}
              >
                مجموعات
              </Text>
            </View>
            <View
              style={[
                styles.metricBox,
                {
                  backgroundColor: colors.background,
                  borderColor: colors.border,
                },
              ]}
            >
              <Text style={[styles.metricValue, { color: colors.foreground }]}>
                {formatArabicNumber(savedMessageCount)}
              </Text>
              <Text
                style={[styles.metricLabel, { color: colors.mutedForeground }]}
              >
                رسالة
              </Text>
            </View>
            <View
              style={[
                styles.metricBox,
                {
                  backgroundColor: colors.background,
                  borderColor: colors.border,
                },
              ]}
            >
              <Text
                style={[
                  styles.metricValue,
                  {
                    color:
                      autoExtractCount > 0
                        ? colors.primary
                        : colors.foreground,
                  },
                ]}
              >
                {formatArabicNumber(autoExtractCount)}
              </Text>
              <Text
                style={[styles.metricLabel, { color: colors.mutedForeground }]}
              >
                تحليل تلقائي
              </Text>
            </View>
          </View>
        )}
      </Panel>

      {/* GROUPS FIRST — Immediately visible above the fold (including idle, partial, failed!) */}
      <Panel>
        <View style={styles.groupsHeader}>
          <Text style={[styles.groupsTitle, { color: colors.foreground }]}>
            {loading
              ? "المجموعات المتزامنة"
              : `المجموعات المتزامنة (${formatArabicNumber(groups.length)})`}
          </Text>
          <View style={styles.groupsHeaderActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`مراجعة الربط${pendingLinkReviewCount > 0 ? `، ${pendingLinkReviewCount} بانتظار المراجعة` : ""}`}
            onPress={() => onOpenLinkReviews()}
            style={({ pressed }) => [
              styles.manageGroupsButton,
              {
                backgroundColor: pendingLinkReviewCount > 0 ? colors.warningSoft : colors.background,
                borderColor: pendingLinkReviewCount > 0 ? colors.warning : colors.controlBorder,
                opacity: pressed ? 0.82 : 1,
              },
            ]}
          >
            <Icon
              name="link-2"
              size={14}
              color={pendingLinkReviewCount > 0 ? colors.warning : colors.primary}
            />
            <Text
              style={[
                styles.secondaryActionLabel,
                { color: pendingLinkReviewCount > 0 ? colors.warning : colors.primary },
              ]}
            >
              مراجعة الربط{pendingLinkReviewCount > 0 ? ` (${formatArabicNumber(pendingLinkReviewCount)})` : ""}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={onManageGroups}
            style={({ pressed }) => [
              styles.manageGroupsButton,
              {
                backgroundColor: colors.background,
                borderColor: colors.controlBorder,
                opacity: pressed ? 0.82 : 1,
              },
            ]}
          >
            <Icon name="settings" size={14} color={colors.primary} />
            <Text
              style={[styles.secondaryActionLabel, { color: colors.primary }]}
            >
              إدارة المجموعات
            </Text>
          </Pressable>
          </View>
        </View>

        {loading ? (
          <View style={styles.groupList} accessibilityLabel="جارٍ تحميل المجموعات المتزامنة">
            {[0, 1].map((idx) => (
              <View
                key={idx}
                style={[
                  styles.groupCard,
                  styles.skeletonGroupCard,
                  {
                    backgroundColor: colors.background,
                    borderColor: colors.border,
                  },
                ]}
              >
                <View
                  style={[
                    styles.groupAvatar,
                    { backgroundColor: colors.muted },
                  ]}
                />
                <View style={styles.skeletonGroupCopy}>
                  <View
                    style={[
                      styles.skeletonLineWide,
                      { backgroundColor: colors.muted },
                    ]}
                  />
                  <View
                    style={[
                      styles.skeletonLineShort,
                      { backgroundColor: colors.muted },
                    ]}
                  />
                </View>
              </View>
            ))}
          </View>
        ) : groups.length === 0 ? (
          <View style={styles.emptySyncState}>
            <EmptyState
              icon="whatsapp"
              title="لم يتم اختيار مجموعات بعد"
              body="اختر مجموعات واتساب التي تريد استيراد رسائلها وعروضها لتظهر هنا وتتمكن من مزامنتها."
            />
            <ActionButton
              label="اختيار المجموعات"
              icon="plus"
              onPress={onManageGroups}
            />
          </View>
        ) : (
          <View style={styles.groupList}>
            {groupPage.items.map((group) => {
              const groupName = group.groupName || group.groupJid;
              const isRunning = group.status === "running";
              const isFailed = group.status === "failed";
              const isPartial = group.status === "partial";
              const isIdle = group.status === "idle";
              const syncedTimeLabel =
                formatArabicRelativeTime(group.lastSyncedAt) ?? "لم تُزامن بعد";

              return (
                <View
                  key={group.groupJid}
                  style={[
                    styles.groupCard,
                    {
                      backgroundColor: colors.background,
                      borderColor: isFailed
                        ? colors.destructive
                        : isRunning
                          ? colors.primary
                          : colors.border,
                    },
                  ]}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`عرض رسائل ${groupName}`}
                    accessibilityHint="يفتح الرسائل المحفوظة لهذه المجموعة"
                    onPress={() => onOpenGroupMessages(group.groupJid, groupName)}
                    style={({ pressed }) => [
                      styles.groupCardMain,
                      { opacity: pressed ? 0.82 : 1 },
                    ]}
                  >
                    <View
                      style={[
                        styles.groupAvatar,
                        { backgroundColor: colors.accent },
                      ]}
                    >
                      <Icon
                        name="users"
                        size={16}
                        color={colors.accentForeground}
                      />
                    </View>
                    <View style={styles.groupCopy}>
                      <View style={styles.groupNameRow}>
                        <Text
                          style={[
                            styles.groupName,
                            { color: colors.foreground },
                          ]}
                          numberOfLines={1}
                        >
                          {groupName}
                        </Text>
                        {isRunning && group.linkAutomation && group.linkAutomation !== "auto" ? (
                          <StatusPill
                            label={linkAutomationLabelAr(group.linkAutomation)}
                            tone="blue"
                          />
                        ) : null}
                        <StatusPill
                          label={describeWhatsAppSyncStatus(group.status)}
                          tone={syncGroupStatusTone(group.status)}
                        />
                      </View>
                      <Text
                        style={[
                          styles.groupMeta,
                          { color: colors.mutedForeground },
                        ]}
                        numberOfLines={1}
                      >
                        {`${formatArabicMessagesCount(group.savedMessageCount)} · ${syncedTimeLabel} · ${
                          group.productAutoExtract ? "تحليل تلقائي" : "يدوي"
                        }`}
                      </Text>
                    </View>
                    <Icon
                      name="chevron-left"
                      size={17}
                      color={colors.mutedForeground}
                    />
                  </Pressable>

                  {isRunning ? (
                    <View
                      style={[
                        styles.groupFooterStrip,
                        {
                          borderTopColor: colors.border,
                          backgroundColor: colors.accent,
                        },
                      ]}
                    >
                      <View style={styles.runningCopy}>
                        <ActivityIndicator
                          size="small"
                          color={colors.accentForeground}
                        />
                        <Text
                          style={[
                            styles.footerNoticeText,
                            { color: colors.accentForeground },
                          ]}
                        >
                          جارٍ مزامنة الرسائل والوسائط…
                        </Text>
                      </View>
                    </View>
                  ) : null}

                  {!isRunning && isFailed ? (
                    <View
                      style={[
                        styles.groupFooterStrip,
                        { borderTopColor: colors.border },
                      ]}
                    >
                      <Text
                        style={[
                          styles.footerNoticeText,
                          { color: colors.destructive },
                        ]}
                      >
                        {group.lastError
                          ? describeWhatsAppSyncFailure(group.lastError)
                          : "تعذّرت المزامنة الأخيرة — أعد المحاولة الآن."}
                      </Text>
                      <Pressable
                        accessibilityRole="button"
                        disabled={syncing}
                        onPress={() => onRunSync(group.groupJid)}
                        style={({ pressed }) => [
                          styles.inlineCta,
                          {
                            backgroundColor: colors.destructive,
                            opacity: syncing ? 0.55 : pressed ? 0.85 : 1,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.inlineCtaLabel,
                            { color: colors.destructiveForeground },
                          ]}
                        >
                          إعادة المحاولة
                        </Text>
                      </Pressable>
                    </View>
                  ) : null}

                  {!isRunning && isPartial ? (
                    <View
                      style={[
                        styles.groupFooterStrip,
                        { borderTopColor: colors.border },
                      ]}
                    >
                      <Text
                        style={[
                          styles.footerNoticeText,
                          { color: colors.warning },
                        ]}
                      >
                        {`اكتمل جزء من الاستيراد (${formatArabicMessagesCount(group.savedMessageCount)})`}
                      </Text>
                      <Pressable
                        accessibilityRole="button"
                        disabled={syncing}
                        onPress={() => onRunSync(group.groupJid)}
                        style={({ pressed }) => [
                          styles.inlineCta,
                          {
                            backgroundColor: colors.warning,
                            opacity: syncing ? 0.55 : pressed ? 0.85 : 1,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.inlineCtaLabel,
                            { color: colors.warningForeground },
                          ]}
                        >
                          متابعة المزامنة
                        </Text>
                      </Pressable>
                    </View>
                  ) : null}

                  {!isRunning && isIdle ? (
                    <View
                      style={[
                        styles.groupFooterStrip,
                        { borderTopColor: colors.border },
                      ]}
                    >
                      <Text
                        style={[
                          styles.footerNoticeText,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        مجموعة جديدة جاهزة لأول استيراد
                      </Text>
                      <Pressable
                        accessibilityRole="button"
                        disabled={syncing}
                        onPress={() => onRunSync(group.groupJid)}
                        style={({ pressed }) => [
                          styles.inlineCta,
                          {
                            backgroundColor: colors.accent,
                            opacity: syncing ? 0.55 : pressed ? 0.85 : 1,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.inlineCtaLabel,
                            { color: colors.accentForeground },
                          ]}
                        >
                          بدء المزامنة
                        </Text>
                      </Pressable>
                    </View>
                  ) : null}

                  {!isRunning &&
                  !isFailed &&
                  !isPartial &&
                  !isIdle &&
                  (group.actionableMessageCount ?? 0) > 0 ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`مراجعة العروض الجاهزة في ${groupName}`}
                      onPress={() =>
                        onOpenGroupMessages(
                          group.groupJid,
                          groupName,
                          "actionable",
                        )
                      }
                      style={({ pressed }) => [
                        styles.actionableFooterStrip,
                        {
                          borderTopColor: colors.border,
                          backgroundColor: colors.accent,
                          opacity: pressed ? 0.84 : 1,
                        },
                      ]}
                    >
                      <View style={styles.actionableFooterStart}>
                        <Icon
                          name="sparkles"
                          size={14}
                          color={colors.accentForeground}
                        />
                        <Text
                          style={[
                            styles.footerNoticeText,
                            { color: colors.accentForeground },
                          ]}
                        >
                          {arabicCountPhrase(
                            group.actionableMessageCount ?? 0,
                            {
                              one: "عرض واحد جاهز للمراجعة",
                              two: "عرضان جاهزان للمراجعة",
                              few: "عروض جاهزة للمراجعة",
                              many: "عرضًا جاهزًا للمراجعة",
                            },
                          )}
                        </Text>
                      </View>
                      <View style={styles.actionableFooterEnd}>
                        <Text
                          style={[
                            styles.actionableLinkText,
                            { color: colors.accentForeground },
                          ]}
                        >
                          مراجعة الآن
                        </Text>
                        <Icon
                          name="chevron-left"
                          size={14}
                          color={colors.accentForeground}
                        />
                      </View>
                    </Pressable>
                  ) : null}

                  {!isRunning &&
                  (group.savedMessageCount > 0 ||
                    (group.linkAutomation && group.linkAutomation !== "auto")) ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`مراجعة ربط الرسائل في ${groupName}`}
                      onPress={() => onOpenLinkReviews(group.groupId)}
                      style={({ pressed }) => [
                        styles.actionableFooterStrip,
                        {
                          borderTopColor: colors.border,
                          backgroundColor: colors.card,
                          opacity: pressed ? 0.84 : 1,
                        },
                      ]}
                    >
                      <View style={styles.actionableFooterStart}>
                        <Icon name="link-2" size={14} color={colors.primary} />
                        <Text
                          style={[
                            styles.footerNoticeText,
                            { color: colors.foreground },
                          ]}
                        >
                          {`مراجعة الربط · ${linkAutomationLabelAr(group.linkAutomation)}`}
                        </Text>
                      </View>
                      <View style={styles.actionableFooterEnd}>
                        <Text
                          style={[
                            styles.actionableLinkText,
                            { color: colors.primary },
                          ]}
                        >
                          فتح
                        </Text>
                        <Icon
                          name="chevron-left"
                          size={14}
                          color={colors.primary}
                        />
                      </View>
                    </Pressable>
                  ) : null}
                </View>
              );
            })}
          </View>
        )}
        {groupPage.pageCount > 1 ? (
          <View style={styles.groupPagination}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="عرض المجموعات السابقة"
              disabled={groupPage.page === 0}
              onPress={() => setGroupPageIndex((page) => Math.max(0, page - 1))}
              style={({ pressed }) => [
                styles.groupPaginationButton,
                {
                  backgroundColor: colors.background,
                  borderColor: colors.controlBorder,
                  opacity: groupPage.page === 0 ? 0.45 : pressed ? 0.82 : 1,
                },
              ]}
            >
              <Icon name="chevron-right" size={15} color={colors.primary} />
              <Text style={[styles.groupPaginationButtonText, { color: colors.primary }]}>
                السابق
              </Text>
            </Pressable>
            <Text
              accessibilityRole="text"
              style={[styles.groupPaginationLabel, { color: colors.mutedForeground }]}
            >
              {`${formatArabicNumber(groupPage.startIndex + 1)}–${formatArabicNumber(groupPage.endIndex)} من ${formatArabicNumber(groups.length)}`}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="عرض المجموعات التالية"
              disabled={groupPage.page >= groupPage.pageCount - 1}
              onPress={() =>
                setGroupPageIndex((page) =>
                  Math.min(groupPage.pageCount - 1, page + 1),
                )
              }
              style={({ pressed }) => [
                styles.groupPaginationButton,
                {
                  backgroundColor: colors.background,
                  borderColor: colors.controlBorder,
                  opacity:
                    groupPage.page >= groupPage.pageCount - 1
                      ? 0.45
                      : pressed
                        ? 0.82
                        : 1,
                },
              ]}
            >
              <Text style={[styles.groupPaginationButtonText, { color: colors.primary }]}>
                التالي
              </Text>
              <Icon name="chevron-left" size={15} color={colors.primary} />
            </Pressable>
          </View>
        ) : null}
      </Panel>

      {/* Collapsible Import Settings tucked neatly BELOW groups with RTL-safe AppSwitch */}
      <Panel>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: settingsExpanded }}
          onPress={() => setSettingsExpanded((current) => !current)}
          style={({ pressed }) => [
            styles.collapsibleTrigger,
            { opacity: pressed ? 0.82 : 1 },
          ]}
        >
          <View style={styles.collapsibleCopy}>
            <Text style={[styles.settingsTitle, { color: colors.foreground }]}>
              إعدادات المزامنة والاستيراد
            </Text>
            <Text
              style={[styles.settingsSummary, { color: colors.mutedForeground }]}
              numberOfLines={2}
            >
              {settingsSummary}
            </Text>
          </View>
          <Icon
            name={settingsExpanded ? "chevron-up" : "chevron-down"}
            size={18}
            color={colors.mutedForeground}
          />
        </Pressable>

        {settingsExpanded ? (
          <View
            style={[
              styles.settingsBody,
              { borderTopColor: colors.border },
            ]}
          >
            {renderSettingRow(
              "autoSyncEnabled",
              "المزامنة التلقائية",
              status?.autoSyncEnabled,
            )}
            {syncSettings.map(([setting, label]) =>
              renderSettingRow(setting, label, status?.[setting]),
            )}
            <View
              style={[
                styles.settingRow,
                syncPreviousMessages && {
                  borderBottomWidth: StyleSheet.hairlineWidth,
                  borderBottomColor: colors.border,
                },
              ]}
            >
              <View style={styles.historyCopy}>
                <Text
                  style={[styles.settingLabel, { color: colors.foreground }]}
                >
                  استيراد الرسائل السابقة
                </Text>
                <Text
                  style={[
                    styles.historyHint,
                    { color: colors.mutedForeground },
                  ]}
                >
                  {syncPreviousMessages
                    ? "يستورد رسائل أقدم حتى الحد المحدد عند المزامنة"
                    : "يقتصر على الرسائل الجديدة فقط"}
                </Text>
              </View>
              <AppSwitch
                accessibilityLabel="استيراد الرسائل السابقة"
                value={syncPreviousMessages}
                disabled={syncing}
                onValueChange={onSyncPreviousMessagesChange}
              />
            </View>
            {syncPreviousMessages ? (
              <View style={styles.historyLimitContainer}>
                <Text
                  style={[styles.settingLabel, { color: colors.foreground }]}
                >
                  الحد الأقصى للرسائل السابقة لكل مجموعة
                </Text>
                <CairoTextInput
                  accessibilityLabel="عدد الرسائل السابقة لكل مجموعة"
                  accessibilityHint="أدخل عدداً من 1 إلى 10000"
                  editable={!syncing}
                  keyboardType="number-pad"
                  maxLength={5}
                  onChangeText={(value) =>
                    onHistoryMessageLimitChange(
                      normalizeArabicDigits(value).replace(/\D/g, ""),
                    )
                  }
                  selectTextOnFocus
                  style={[
                    styles.historyLimitInput,
                    {
                      color: colors.foreground,
                      borderColor: colors.controlBorder,
                      backgroundColor: colors.background,
                    },
                  ]}
                  value={historyMessageLimit}
                />
                <Text
                  style={[
                    styles.historyHint,
                    { color: colors.mutedForeground },
                  ]}
                >
                  القيمة الافتراضية 500، والحد الأقصى 10000 لكل مجموعة.
                </Text>
              </View>
            ) : null}
            {onRepairWebhook ? (
              <View
                style={[
                  styles.settingRow,
                  {
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: colors.border,
                    paddingTop: 12,
                    marginTop: 4,
                  },
                ]}
              >
                <View style={styles.historyCopy}>
                  <Text
                    style={[styles.settingLabel, { color: colors.foreground }]}
                  >
                    إصلاح استقبال الرسائل الفورية
                  </Text>
                  <Text
                    style={[
                      styles.historyHint,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    يعيد ربط قناة الاستقبال وينظّف الجلسات القديمة العالقة إذا توقّف وصول الرسائل الجديدة.
                  </Text>
                </View>
                <ActionButton
                  label={repairingWebhook ? "جارٍ الإصلاح…" : "إصلاح"}
                  icon="refresh-cw"
                  secondary
                  compact
                  disabled={repairingWebhook || syncing}
                  onPress={onRepairWebhook}
                />
              </View>
            ) : null}
          </View>
        ) : null}
      </Panel>
    </View>
  );
}

function syncGroupStatusTone(
  status: string,
): "green" | "blue" | "amber" | "red" | "muted" {
  if (status === "complete" || status === "completed") return "green";
  if (status === "running") return "blue";
  if (status === "failed") return "red";
  if (status === "partial" || status === "empty") return "amber";
  return "muted";
}

const styles = StyleSheet.create({
  container: {
    gap: 14,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  connectionTrigger: {
    flex: 1,
    minWidth: 0,
    minHeight: 42,
    justifyContent: "center",
    gap: 3,
  },
  connectionTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 999,
  },
  connectionTitle: {
    fontSize: 14.5,
    fontWeight: "800",
    textAlign: "right",
  },
  connectionMeta: {
    fontSize: 12,
    fontWeight: "600",
    textAlign: "right",
  },
  syncAllButton: {
    minHeight: 40,
    borderRadius: 12,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    flexShrink: 0,
  },
  syncAllLabel: {
    fontSize: 13,
    fontWeight: "800",
  },
  metricsGrid: {
    flexDirection: "row",
    gap: 8,
  },
  metricBox: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 13,
    paddingVertical: 10,
    paddingHorizontal: 8,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
  },
  metricValue: {
    fontSize: 17,
    fontWeight: "800",
  },
  metricLabel: {
    fontSize: 12,
    fontWeight: "700",
  },
  skeletonValue: {
    width: 34,
    height: 18,
    borderRadius: 6,
    marginVertical: 2,
  },
  skeletonLabel: {
    width: 52,
    height: 12,
    borderRadius: 5,
  },
  skeletonGroupCard: {
    minHeight: 62,
    paddingHorizontal: 12,
    paddingVertical: 11,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  skeletonGroupCopy: {
    flex: 1,
    gap: 7,
  },
  skeletonLineWide: {
    width: "62%",
    height: 14,
    borderRadius: 6,
  },
  skeletonLineShort: {
    width: "44%",
    height: 11,
    borderRadius: 5,
  },
  groupsHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  groupsTitle: {
    fontSize: 15,
    fontWeight: "800",
    textAlign: "right",
    flexShrink: 1,
  },
  groupsHeaderActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
    flexShrink: 1,
  },
  manageGroupsButton: {
    minHeight: 40,
    borderWidth: 1,
    borderRadius: 11,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  secondaryActionLabel: {
    fontSize: 12.5,
    fontWeight: "800",
  },
  groupList: {
    gap: 10,
  },
  groupPagination: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginTop: 4,
  },
  groupPaginationButton: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderRadius: 10,
  },
  groupPaginationButtonText: {
    fontSize: 12,
    fontWeight: "700",
  },
  groupPaginationLabel: {
    flex: 1,
    fontSize: 11.5,
    fontWeight: "600",
    textAlign: "center",
  },
  groupCard: {
    borderWidth: 1,
    borderRadius: 15,
    overflow: "hidden",
  },
  groupCardMain: {
    minHeight: 62,
    paddingHorizontal: 12,
    paddingVertical: 11,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  groupAvatar: {
    width: 36,
    height: 36,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  groupCopy: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  groupNameRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  groupName: {
    flex: 1,
    fontSize: 14,
    fontWeight: "800",
    textAlign: "right",
  },
  groupMeta: {
    fontSize: 12,
    fontWeight: "600",
    textAlign: "right",
  },
  groupFooterStrip: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 9,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  runningCopy: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  footerNoticeText: {
    flex: 1,
    fontSize: 12,
    fontWeight: "700",
    lineHeight: 18,
    textAlign: "right",
  },
  inlineCta: {
    minHeight: 40,
    borderRadius: 10,
    paddingHorizontal: 13,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  inlineCtaLabel: {
    fontSize: 12,
    fontWeight: "800",
  },
  actionableFooterStrip: {
    minHeight: 42,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  actionableFooterStart: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  actionableFooterEnd: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    flexShrink: 0,
  },
  actionableLinkText: {
    fontSize: 12.5,
    fontWeight: "800",
  },
  collapsibleTrigger: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  collapsibleCopy: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  settingsTitle: {
    fontSize: 14.5,
    fontWeight: "800",
    textAlign: "right",
  },
  settingsSummary: {
    fontSize: 12.5,
    lineHeight: 18,
    textAlign: "right",
  },
  settingsBody: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 6,
    gap: 4,
  },
  settingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 50,
    paddingVertical: 4,
  },
  settingLabel: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: "700",
    textAlign: "right",
  },
  settingState: {
    fontSize: 12,
    fontWeight: "700",
  },
  historyCopy: {
    flex: 1,
    gap: 2,
  },
  historyHint: {
    fontSize: 12,
    lineHeight: 18,
    textAlign: "right",
  },
  historyLimitContainer: {
    gap: 7,
    paddingTop: 6,
  },
  historyLimitInput: {
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 11,
    paddingHorizontal: 12,
    textAlign: "right",
    writingDirection: "ltr",
    fontSize: 15,
  },
  emptySyncState: {
    gap: 12,
  },
  errorState: {
    gap: 10,
  },
  notice: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  noticeText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 19,
    textAlign: "right",
  },
  error: {
    fontSize: 13.5,
    lineHeight: 20,
    textAlign: "right",
  },
  syncStatusLine: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 8,
  },
  syncStatusText: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: "right",
  },
});
