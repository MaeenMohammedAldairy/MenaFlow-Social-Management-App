import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { Image } from "expo-image";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { WhatsAppGroupMessagesResponse } from "@workspace/api-client-react";
import { CairoText as Text, CairoTextInput } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { useColors } from "@/hooks/useColors";
import { mediaUrlForApp } from "@/lib/content-utils";
import {
  formatArabicMessagesCount,
  formatArabicNumber,
} from "@/lib/formatting";
import {
  canConvertWhatsAppMessageGroup,
  type DisplayedWhatsAppMessageGroup,
} from "@/lib/source-message-groups";
import {
  WhatsAppMessageGroupCard,
  type LightboxMediaItem,
} from "./WhatsAppMessageGroupCard";

export type GroupMessagesFilter =
  | "all"
  | "actionable"
  | "issues"
  | "media"
  | "processed";

export type GroupMessagesSenderFilter = "all" | "merchant" | "customer";

export type SwitchableWhatsAppGroup = {
  groupJid: string;
  groupName: string;
  savedMessageCount: number;
};

export type GroupMessagesInlineNotice = {
  id: number;
  tone: "success" | "info" | "warning" | "error";
  message: string;
  actionLabel?: string;
  onAction?: () => void;
};

interface WhatsAppGroupMessagesModalProps {
  visible: boolean;
  activeGroupJid: string | null;
  activeGroupName: string;
  availableGroups?: SwitchableWhatsAppGroup[];
  loading: boolean;
  loadingMore?: boolean;
  silentRefreshing?: boolean;
  error: string;
  messagesData: WhatsAppGroupMessagesResponse | null;
  displayedMessageGroups: DisplayedWhatsAppMessageGroup[];
  searchQuery: string;
  filter: GroupMessagesFilter;
  sender: GroupMessagesSenderFilter;
  convertingMessageIds?: Record<string, boolean>;
  batchConverting?: boolean;
  associationDecisionPending?: string | null;
  associationError?: string;
  inlineNotice?: GroupMessagesInlineNotice | null;
  onDismissNotice?: () => void;
  syncingGroup?: boolean;
  onSyncGroup?: () => void;
  onSearchChange: (q: string) => void;
  onFilterChange: (filter: GroupMessagesFilter) => void;
  onSenderChange: (sender: GroupMessagesSenderFilter) => void;
  onSwitchGroup?: (groupJid: string, groupName: string) => void;
  onClose: () => void;
  onAddToProductReview: (messageId: string) => void;
  onBatchAddToProductReview?: (messageIds: string[]) => Promise<void> | void;
  onOpenLinkedProducts?: (messageId: string) => void;
  onOpenLinkReviews?: () => void;
  onUndoAssociation: (firstMessageId: string, secondMessageId: string) => void;
  onRefresh: () => void;
  onLoadMore: () => void;
}

const FILTER_OPTIONS: ReadonlyArray<{
  id: GroupMessagesFilter;
  label: string;
}> = [
  { id: "all", label: "الكل" },
  { id: "actionable", label: "جاهزة للمراجعة" },
  { id: "issues", label: "تحتاج انتباه" },
  { id: "media", label: "ذات وسائط" },
  { id: "processed", label: "تمت معالجتها" },
];

const SENDER_OPTIONS: ReadonlyArray<{
  id: GroupMessagesSenderFilter;
  label: string;
}> = [
  { id: "all", label: "كل المرسلين" },
  { id: "merchant", label: "من رقمي" },
  { id: "customer", label: "مشاركون آخرون" },
];

export function WhatsAppGroupMessagesModal({
  visible,
  activeGroupJid,
  activeGroupName,
  availableGroups = [],
  loading,
  loadingMore = false,
  silentRefreshing = false,
  error,
  messagesData,
  displayedMessageGroups,
  searchQuery,
  filter,
  sender,
  convertingMessageIds = {},
  batchConverting = false,
  associationDecisionPending = null,
  associationError = "",
  inlineNotice = null,
  onDismissNotice,
  syncingGroup = false,
  onSyncGroup,
  onSearchChange,
  onFilterChange,
  onSenderChange,
  onSwitchGroup,
  onClose,
  onAddToProductReview,
  onBatchAddToProductReview,
  onOpenLinkedProducts,
  onOpenLinkReviews,
  onUndoAssociation,
  onRefresh,
  onLoadMore,
}: WhatsAppGroupMessagesModalProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [groupSwitcherOpen, setGroupSwitcherOpen] = useState(false);
  const [senderMenuOpen, setSenderMenuOpen] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [lightbox, setLightbox] = useState<{
    items: LightboxMediaItem[];
    index: number;
  } | null>(null);
  const [lightboxImageFailed, setLightboxImageFailed] = useState(false);

  useEffect(() => {
    setLightboxImageFailed(false);
  }, [lightbox?.index, lightbox?.items]);

  const inlineNoticeId = inlineNotice ? inlineNotice.id : null;
  useEffect(() => {
    if (!visible || inlineNoticeId === null || !onDismissNotice) return;
    const timer = setTimeout(() => {
      onDismissNotice();
    }, 5200);
    return () => clearTimeout(timer);
  }, [visible, inlineNoticeId, onDismissNotice]);

  // Reset transient overlays when closing or switching groups
  useEffect(() => {
    if (!visible) {
      setGroupSwitcherOpen(false);
      setSenderMenuOpen(false);
      setSelectionMode(false);
      setSelectedIds([]);
      setLightbox(null);
    }
  }, [visible]);

  useEffect(() => {
    setSelectionMode(false);
    setSelectedIds([]);
    setGroupSwitcherOpen(false);
  }, [activeGroupJid]);

  const selectableMessageIds = useMemo(() => {
    const ids: string[] = [];
    for (const group of displayedMessageGroups) {
      if (!canConvertWhatsAppMessageGroup(group)) continue;
      const src =
        group.messages.find((m) => Boolean(m.textBody?.trim() || m.caption?.trim())) ??
        group.messages[0];
      if (src?.id) ids.push(src.id);
    }
    return ids;
  }, [displayedMessageGroups]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const allVisibleSelected =
    selectableMessageIds.length > 0 &&
    selectableMessageIds.every((id) => selectedSet.has(id));

  const toggleSelectMessage = (messageId: string) => {
    setSelectedIds((current) =>
      current.includes(messageId)
        ? current.filter((id) => id !== messageId)
        : [...current, messageId],
    );
  };

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(selectableMessageIds);
    }
  };

  const handleBatchSubmit = async () => {
    if (!selectedIds.length || !onBatchAddToProductReview || batchConverting) {
      return;
    }
    await onBatchAddToProductReview(selectedIds);
    setSelectionMode(false);
    setSelectedIds([]);
  };

  const handleRequestClose = () => {
    if (lightbox) {
      setLightbox(null);
      return;
    }
    if (groupSwitcherOpen) {
      setGroupSwitcherOpen(false);
      return;
    }
    if (selectionMode) {
      setSelectionMode(false);
      setSelectedIds([]);
      return;
    }
    onClose();
  };

  if (!visible) return null;

  const hasCurrentGroupData = messagesData?.groupJid === activeGroupJid;
  const totalCount = hasCurrentGroupData ? (messagesData?.totalCount ?? 0) : 0;
  const hasFiltersActive =
    searchQuery.trim().length > 0 || filter !== "all" || sender !== "all";
  const canSwitchGroups = Boolean(onSwitchGroup && availableGroups.length > 1);
  const currentSenderLabel =
    SENDER_OPTIONS.find((opt) => opt.id === sender)?.label ?? "كل المرسلين";

  const activeLightboxItem =
    lightbox && lightbox.items[lightbox.index]
      ? lightbox.items[lightbox.index]
      : null;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={handleRequestClose}
    >
      <View
        style={[
          styles.page,
          { backgroundColor: colors.background, paddingTop: insets.top },
        ]}
      >
        {/* Top Bar: Back + Group Switcher + Select Mode + Refresh */}
        <View
          style={[
            styles.header,
            { backgroundColor: colors.card, borderBottomColor: colors.border },
          ]}
        >
          <View style={styles.headerStart}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="العودة إلى مصادر البيانات"
              onPress={handleRequestClose}
              style={({ pressed }) => [
                styles.iconSquareBtn,
                {
                  backgroundColor: colors.background,
                  borderColor: colors.controlBorder,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              <Icon name="arrow-right" size={18} color={colors.foreground} />
            </Pressable>

            <Pressable
              accessibilityRole={canSwitchGroups ? "button" : "header"}
              accessibilityLabel={
                canSwitchGroups
                  ? `المجموعة الحالية ${activeGroupName}، اضغط للتبديل`
                  : activeGroupName
              }
              disabled={!canSwitchGroups}
              onPress={() => setGroupSwitcherOpen((v) => !v)}
              style={styles.titleTrigger}
            >
              <View style={styles.titleRow}>
                <Text
                  numberOfLines={1}
                  style={[styles.headerTitle, { color: colors.foreground }]}
                >
                  {activeGroupName || activeGroupJid || "رسائل المجموعة"}
                </Text>
                {canSwitchGroups ? (
                  <Icon
                    name={groupSwitcherOpen ? "chevron-up" : "chevron-down"}
                    size={16}
                    color={colors.mutedForeground}
                  />
                ) : null}
              </View>
              <Text
                style={[
                  styles.headerSubtitle,
                  { color: colors.mutedForeground },
                ]}
              >
                {hasCurrentGroupData
                  ? formatArabicMessagesCount(totalCount)
                  : "جارٍ التحميل…"}
              </Text>
            </Pressable>
          </View>

          <View style={styles.headerActions}>
            {!selectionMode && onOpenLinkReviews ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="مراجعة الربط لهذه المجموعة"
                onPress={onOpenLinkReviews}
                style={({ pressed }) => [
                  styles.linkReviewBtn,
                  {
                    backgroundColor: colors.background,
                    borderColor: colors.controlBorder,
                    opacity: pressed ? 0.82 : 1,
                  },
                ]}
              >
                <Icon name="link-2" size={14} color={colors.primary} />
                <Text
                  style={[styles.textActionLabel, { color: colors.foreground }]}
                >
                  مراجعة الربط
                </Text>
              </Pressable>
            ) : null}

            {onBatchAddToProductReview && selectableMessageIds.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: selectionMode }}
                onPress={() => {
                  setSelectionMode((prev) => {
                    if (prev) setSelectedIds([]);
                    return !prev;
                  });
                }}
                style={({ pressed }) => [
                  styles.textActionBtn,
                  {
                    backgroundColor: selectionMode
                      ? colors.accent
                      : colors.background,
                    borderColor: selectionMode
                      ? colors.primary
                      : colors.controlBorder,
                    opacity: pressed ? 0.82 : 1,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.textActionLabel,
                    {
                      color: selectionMode
                        ? colors.accentForeground
                        : colors.foreground,
                    },
                  ]}
                >
                  {selectionMode ? "إلغاء" : "تحديد"}
                </Text>
              </Pressable>
            ) : null}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="تحديث الرسائل"
              disabled={loading || silentRefreshing}
              onPress={onRefresh}
              style={({ pressed }) => [
                styles.iconSquareBtn,
                {
                  backgroundColor: colors.background,
                  borderColor: colors.controlBorder,
                  opacity: loading || silentRefreshing ? 0.6 : pressed ? 0.8 : 1,
                },
              ]}
            >
              {loading || silentRefreshing ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <Icon name="refresh-cw" size={16} color={colors.primary} />
              )}
            </Pressable>
          </View>
        </View>

        {/* Inline Group Switcher Dropdown */}
        {groupSwitcherOpen && canSwitchGroups ? (
          <View
            style={[
              styles.switcherSheet,
              {
                backgroundColor: colors.card,
                borderBottomColor: colors.border,
              },
            ]}
          >
            <Text
              style={[
                styles.switcherHeading,
                { color: colors.mutedForeground },
              ]}
            >
              التبديل السريع بين المجموعات
            </Text>
            <ScrollView
              style={styles.switcherList}
              contentContainerStyle={{ gap: 6 }}
            >
              {availableGroups.map((item) => {
                const isActive = item.groupJid === activeGroupJid;
                return (
                  <Pressable
                    key={item.groupJid}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isActive }}
                    onPress={() => {
                      setGroupSwitcherOpen(false);
                      if (!isActive) {
                        onSwitchGroup?.(item.groupJid, item.groupName);
                      }
                    }}
                    style={[
                      styles.switcherOption,
                      {
                        backgroundColor: isActive
                          ? colors.accent
                          : colors.background,
                        borderColor: isActive ? colors.primary : colors.border,
                      },
                    ]}
                  >
                    <View style={styles.switcherOptionCopy}>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.switcherOptionTitle,
                          {
                            color: isActive
                              ? colors.accentForeground
                              : colors.foreground,
                          },
                        ]}
                      >
                        {item.groupName}
                      </Text>
                      <Text
                        style={[
                          styles.switcherOptionCount,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        {formatArabicMessagesCount(item.savedMessageCount)}
                      </Text>
                    </View>
                    {isActive ? (
                      <Icon name="check" size={16} color={colors.primary} />
                    ) : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        ) : null}

        {/* Server-Backed Search + Filter Chips + Sender Filter */}
        <View
          style={[
            styles.controlsBar,
            { backgroundColor: colors.card, borderBottomColor: colors.border },
          ]}
        >
          <View style={styles.searchRow}>
            <View
              style={[
                styles.searchWrap,
                {
                  backgroundColor: colors.background,
                  borderColor: colors.controlBorder,
                },
              ]}
            >
              <Icon name="search" size={15} color={colors.mutedForeground} />
              <CairoTextInput
                accessibilityLabel="البحث في رسائل المجموعة"
                placeholder="ابحث بالنص أو اسم المرسل…"
                placeholderTextColor={colors.mutedForeground}
                value={searchQuery}
                onChangeText={onSearchChange}
                style={[styles.searchInput, { color: colors.foreground }]}
              />
              {searchQuery.length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="مسح البحث"
                  onPress={() => onSearchChange("")}
                  hitSlop={8}
                  style={styles.clearBtn}
                >
                  <Icon name="x" size={14} color={colors.mutedForeground} />
                </Pressable>
              ) : null}
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: senderMenuOpen }}
              onPress={() => setSenderMenuOpen((v) => !v)}
              style={({ pressed }) => [
                styles.senderTrigger,
                {
                  backgroundColor:
                    sender !== "all" ? colors.accent : colors.background,
                  borderColor:
                    sender !== "all" ? colors.primary : colors.controlBorder,
                  opacity: pressed ? 0.82 : 1,
                },
              ]}
            >
              <Icon
                name="filter"
                size={14}
                color={
                  sender !== "all" ? colors.accentForeground : colors.foreground
                }
              />
              <Text
                numberOfLines={1}
                style={[
                  styles.senderTriggerLabel,
                  {
                    color:
                      sender !== "all"
                        ? colors.accentForeground
                        : colors.foreground,
                  },
                ]}
              >
                {sender === "all" ? "المرسل" : currentSenderLabel}
              </Text>
            </Pressable>
          </View>

          {senderMenuOpen ? (
            <View style={styles.senderRow}>
              {SENDER_OPTIONS.map((option) => {
                const active = sender === option.id;
                return (
                  <Pressable
                    key={option.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => {
                      onSenderChange(option.id);
                      setSenderMenuOpen(false);
                    }}
                    style={[
                      styles.senderChip,
                      {
                        backgroundColor: active
                          ? colors.primary
                          : colors.background,
                        borderColor: active
                          ? colors.primary
                          : colors.controlBorder,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.senderChipLabel,
                        {
                          color: active
                            ? colors.primaryForeground
                            : colors.foreground,
                        },
                      ]}
                    >
                      {option.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.filterChipsScroll}
            contentContainerStyle={styles.filterChipsContent}
          >
            {FILTER_OPTIONS.map((option) => {
              const active = filter === option.id;
              return (
                <Pressable
                  key={option.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => onFilterChange(option.id)}
                  style={({ pressed }) => [
                    styles.filterChip,
                    {
                      backgroundColor: active
                        ? colors.primary
                        : colors.background,
                      borderColor: active
                        ? colors.primary
                        : colors.controlBorder,
                      opacity: pressed ? 0.82 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.filterChipLabel,
                      {
                        color: active
                          ? colors.primaryForeground
                          : colors.foreground,
                      },
                    ]}
                  >
                    {option.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>

        {/* Virtualized Main Message Stream */}
        <FlatList
          data={
            (loading &&
              (!hasCurrentGroupData || displayedMessageGroups.length === 0)) ||
            (error && !hasCurrentGroupData)
              ? []
              : displayedMessageGroups
          }
          extraData={{
            selectedIds,
            selectionMode,
            convertingMessageIds,
            associationDecisionPending,
            loadingMore,
            hasNextPage: Boolean(messagesData?.hasNextPage),
          }}
          keyExtractor={(messageGroup) => messageGroup.key}
          style={styles.scroll}
          contentContainerStyle={[
            styles.scrollContent,
            {
              paddingBottom:
                (selectionMode ? 24 : Math.max(24, insets.bottom + 16)) +
                (inlineNotice ? 76 : 0),
            },
          ]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          automaticallyAdjustKeyboardInsets
          initialNumToRender={10}
          maxToRenderPerBatch={10}
          windowSize={7}
          ItemSeparatorComponent={() => <View style={styles.listSeparator} />}
          ListHeaderComponent={
            syncingGroup || associationError || (error && hasCurrentGroupData) ? (
              <View style={styles.listHeaderBanners}>
                {syncingGroup ? (
                  <View
                    accessibilityRole="progressbar"
                    style={[
                      styles.syncLiveBanner,
                      {
                        backgroundColor: colors.accent,
                        borderColor: colors.primary,
                      },
                    ]}
                  >
                    <ActivityIndicator
                      size="small"
                      color={colors.accentForeground}
                    />
                    <Text
                      style={[
                        styles.bannerText,
                        { color: colors.accentForeground, flex: 1 },
                      ]}
                    >
                      جارٍ مزامنة رسائل هذه المجموعة من واتساب… ستظهر الرسائل الجديدة تلقائيًا.
                    </Text>
                  </View>
                ) : null}

                {associationError ? (
                  <View
                    style={[
                      styles.bannerBox,
                      {
                        backgroundColor: colors.destructiveSoft,
                        borderColor: colors.destructive,
                      },
                    ]}
                  >
                    <Text
                      accessibilityRole="alert"
                      style={[styles.bannerText, { color: colors.destructive }]}
                    >
                      {associationError}
                    </Text>
                  </View>
                ) : null}

                {error && hasCurrentGroupData ? (
                  <View
                    style={[
                      styles.bannerBox,
                      {
                        backgroundColor: colors.warningSoft,
                        borderColor: colors.warning,
                      },
                    ]}
                  >
                    <Text style={[styles.bannerText, { color: colors.warning }]}>
                      {error}
                    </Text>
                  </View>
                ) : null}
              </View>
            ) : undefined
          }
          ListEmptyComponent={
            loading &&
            (!hasCurrentGroupData || displayedMessageGroups.length === 0) ? (
              <View style={styles.centerBox}>
                <ActivityIndicator size="large" color={colors.primary} />
                <Text
                  style={[styles.centerTitle, { color: colors.foreground }]}
                >
                  جارٍ جلب رسائل المجموعة…
                </Text>
              </View>
            ) : error && !hasCurrentGroupData ? (
              <View style={styles.centerBox}>
                <Icon name="wifi-off" size={28} color={colors.destructive} />
                <Text
                  style={[styles.centerTitle, { color: colors.destructive }]}
                >
                  {error}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={onRefresh}
                  style={[
                    styles.retryBtn,
                    {
                      backgroundColor: colors.card,
                      borderColor: colors.controlBorder,
                    },
                  ]}
                >
                  <Icon name="refresh-cw" size={15} color={colors.primary} />
                  <Text
                    style={[styles.retryBtnLabel, { color: colors.primary }]}
                  >
                    إعادة المحاولة
                  </Text>
                </Pressable>
              </View>
            ) : (
              <View style={styles.centerBox}>
                <Icon
                  name="message-circle"
                  size={30}
                  color={colors.mutedForeground}
                />
                <Text
                  style={[styles.centerTitle, { color: colors.foreground }]}
                >
                  {hasFiltersActive
                    ? "لا توجد رسائل مطابقة للتصفية الحالية"
                    : "لا توجد رسائل محفوظة في هذه المجموعة بعد"}
                </Text>
                <Text
                  style={[
                    styles.centerSubtitle,
                    { color: colors.mutedForeground },
                  ]}
                >
                  {hasFiltersActive
                    ? "جرّب إزالة البحث أو اختيار تصنيف آخر."
                    : onSyncGroup
                      ? "يمكنك بدء مزامنة هذه المجموعة الآن لاستيراد أحدث الرسائل والعروض."
                      : "شغّل المزامنة من شاشة مصادر البيانات لاستيراد أحدث الرسائل."}
                </Text>
                {hasFiltersActive ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      onSearchChange("");
                      onFilterChange("all");
                      onSenderChange("all");
                    }}
                    style={[
                      styles.retryBtn,
                      {
                        backgroundColor: colors.card,
                        borderColor: colors.controlBorder,
                      },
                    ]}
                  >
                    <Text
                      style={[styles.retryBtnLabel, { color: colors.primary }]}
                    >
                      إعادة ضبط التصفيات
                    </Text>
                  </Pressable>
                ) : onSyncGroup ? (
                  <Pressable
                    accessibilityRole="button"
                    disabled={syncingGroup}
                    onPress={onSyncGroup}
                    style={({ pressed }) => [
                      styles.emptyPrimaryBtn,
                      {
                        backgroundColor: syncingGroup
                          ? colors.disabled
                          : colors.primary,
                        opacity: !syncingGroup && pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    {syncingGroup ? (
                      <ActivityIndicator
                        size="small"
                        color={colors.disabledForeground}
                      />
                    ) : (
                      <Icon
                        name="refresh-cw"
                        size={15}
                        color={colors.primaryForeground}
                      />
                    )}
                    <Text
                      style={[
                        styles.retryBtnLabel,
                        {
                          color: syncingGroup
                            ? colors.disabledForeground
                            : colors.primaryForeground,
                        },
                      ]}
                    >
                      {syncingGroup
                        ? "جارٍ مزامنة المجموعة…"
                        : "مزامنة هذه المجموعة الآن"}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            )
          }
          renderItem={({ item: messageGroup }) => {
            const src =
              messageGroup.messages.find((m) =>
                Boolean(m.textBody?.trim() || m.caption?.trim()),
              ) ?? messageGroup.messages[0];
            const isSelected = Boolean(src?.id && selectedSet.has(src.id));
            return (
              <WhatsAppMessageGroupCard
                group={messageGroup}
                convertingMessageIds={convertingMessageIds}
                selectionMode={selectionMode}
                selected={isSelected}
                onToggleSelect={toggleSelectMessage}
                onPreview={(url) =>
                  setLightbox({
                    items: [
                      {
                        id: url,
                        mediaType: "image",
                        url,
                        caption: messageGroup.text || null,
                      },
                    ],
                    index: 0,
                  })
                }
                onOpenMedia={(items, initialIndex) =>
                  setLightbox({ items, index: initialIndex })
                }
                onAddToProductReview={onAddToProductReview}
                onOpenLinkedProducts={onOpenLinkedProducts}
                associationDecisionPending={associationDecisionPending}
                onOpenLinkReviews={onOpenLinkReviews}
                onUndoAssociation={onUndoAssociation}
              />
            );
          }}
          ListFooterComponent={
            displayedMessageGroups.length > 0 &&
            !(error && !hasCurrentGroupData) ? (
              <View style={styles.paginationFooter}>
                {messagesData?.hasNextPage ? (
                  <Pressable
                    accessibilityRole="button"
                    disabled={loadingMore || loading}
                    onPress={onLoadMore}
                    style={({ pressed }) => [
                      styles.loadMoreBtn,
                      {
                        backgroundColor: colors.card,
                        borderColor: colors.controlBorder,
                        opacity:
                          loadingMore || loading ? 0.55 : pressed ? 0.82 : 1,
                      },
                    ]}
                  >
                    {loadingMore ? (
                      <ActivityIndicator size="small" color={colors.primary} />
                    ) : (
                      <Icon
                        name="chevron-down"
                        size={16}
                        color={colors.primary}
                      />
                    )}
                    <Text
                      style={[styles.loadMoreLabel, { color: colors.primary }]}
                    >
                      {loadingMore
                        ? "جارٍ تحميل رسائل أقدم…"
                        : "عرض رسائل أقدم"}
                    </Text>
                  </Pressable>
                ) : (
                  <Text
                    style={[
                      styles.endOfListText,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    {`تم عرض كل النتائج (${formatArabicMessagesCount(totalCount)})`}
                  </Text>
                )}
              </View>
            ) : undefined
          }
        />

        {/* Sticky Multi-Select Batch Action Bar */}
        {selectionMode ? (
          <View
            style={[
              styles.batchBar,
              {
                backgroundColor: colors.card,
                borderTopColor: colors.border,
                paddingBottom: Math.max(12, insets.bottom + 8),
              },
            ]}
          >
            <View style={styles.batchTopRow}>
              <Text style={[styles.batchCount, { color: colors.foreground }]}>
                {`المحدد: ${formatArabicNumber(selectedIds.length)} من ${formatArabicNumber(selectableMessageIds.length)}`}
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={toggleSelectAllVisible}
                hitSlop={6}
              >
                <Text
                  style={[styles.batchSelectAll, { color: colors.primary }]}
                >
                  {allVisibleSelected ? "إلغاء تحديد الظاهر" : "تحديد الكل الظاهر"}
                </Text>
              </Pressable>
            </View>
            <Pressable
              accessibilityRole="button"
              disabled={selectedIds.length === 0 || batchConverting}
              onPress={() => void handleBatchSubmit()}
              style={({ pressed }) => [
                styles.batchPrimaryBtn,
                {
                  backgroundColor:
                    selectedIds.length === 0 || batchConverting
                      ? colors.disabled
                      : colors.primary,
                  opacity:
                    !(selectedIds.length === 0 || batchConverting) && pressed
                      ? 0.85
                      : 1,
                },
              ]}
            >
              {batchConverting ? (
                <ActivityIndicator
                  size="small"
                  color={colors.disabledForeground}
                />
              ) : (
                <Icon
                  name="sparkles"
                  size={16}
                  color={
                    selectedIds.length === 0
                      ? colors.disabledForeground
                      : colors.primaryForeground
                  }
                />
              )}
              <Text
                style={[
                  styles.batchPrimaryLabel,
                  {
                    color:
                      selectedIds.length === 0 || batchConverting
                        ? colors.disabledForeground
                        : colors.primaryForeground,
                  },
                ]}
              >
                {batchConverting
                  ? "جارٍ الإضافة للمراجعة…"
                  : `إضافة المحدد للمراجعة (${formatArabicNumber(selectedIds.length)})`}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {/* In-modal floating feedback toast (renders ABOVE modal content, never behind root portal!) */}
        {inlineNotice && !lightbox ? (
          <View
            pointerEvents="box-none"
            style={[
              styles.inlineToastWrap,
              {
                bottom: selectionMode
                  ? Math.max(108, insets.bottom + 98)
                  : Math.max(16, insets.bottom + 12),
              },
            ]}
          >
            <View
              accessibilityRole="alert"
              style={[
                styles.inlineToastCard,
                {
                  backgroundColor: colors.card,
                  borderColor:
                    inlineNotice.tone === "error"
                      ? colors.destructive
                      : inlineNotice.tone === "warning"
                        ? colors.warning
                        : inlineNotice.tone === "info"
                          ? colors.blue
                          : colors.primary,
                  shadowColor: colors.shadow,
                },
              ]}
            >
              <View
                style={[
                  styles.inlineToastAccent,
                  {
                    backgroundColor:
                      inlineNotice.tone === "error"
                        ? colors.destructiveSoft
                        : inlineNotice.tone === "warning"
                          ? colors.warningSoft
                          : inlineNotice.tone === "info"
                            ? colors.blueSoft
                            : colors.accent,
                  },
                ]}
              >
                <Icon
                  name={
                    inlineNotice.tone === "error" ||
                    inlineNotice.tone === "warning"
                      ? "alert-circle"
                      : inlineNotice.tone === "info"
                        ? "info"
                        : "check-circle"
                  }
                  size={16}
                  color={
                    inlineNotice.tone === "error"
                      ? colors.destructive
                      : inlineNotice.tone === "warning"
                        ? colors.warning
                        : inlineNotice.tone === "info"
                          ? colors.blue
                          : colors.accentForeground
                  }
                />
              </View>
              <Text
                style={[styles.inlineToastText, { color: colors.foreground }]}
              >
                {inlineNotice.message}
              </Text>
              {inlineNotice.actionLabel && inlineNotice.onAction ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    const cb = inlineNotice.onAction;
                    onDismissNotice?.();
                    cb?.();
                  }}
                  style={({ pressed }) => [
                    styles.inlineToastActionBtn,
                    {
                      backgroundColor: colors.primary,
                      opacity: pressed ? 0.84 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.inlineToastActionText,
                      { color: colors.primaryForeground },
                    ]}
                  >
                    {inlineNotice.actionLabel}
                  </Text>
                </Pressable>
              ) : null}
              {onDismissNotice ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="إغلاق الإشعار"
                  onPress={onDismissNotice}
                  hitSlop={6}
                  style={styles.inlineToastCloseBtn}
                >
                  <Icon name="x" size={15} color={colors.mutedForeground} />
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : null}

        {/* Embedded Multi-Media Lightbox Overlay (zero nested <Modal> bug!) */}
        {lightbox && activeLightboxItem ? (
          <View
            style={[
              styles.lightboxBackdrop,
              {
                paddingTop: Math.max(16, insets.top + 8),
                paddingBottom: Math.max(18, insets.bottom + 12),
              },
            ]}
          >
            <View style={styles.lightboxHeader}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="إغلاق المعاينة"
                onPress={() => setLightbox(null)}
                style={styles.lightboxCloseBtn}
              >
                <Icon name="x" size={20} color={colors.mediaOverlayForeground} />
              </Pressable>
              {lightbox.items.length > 1 ? (
                <Text
                  style={[
                    styles.lightboxCounter,
                    { color: colors.mediaOverlayForeground },
                  ]}
                >
                  {`${formatArabicNumber(lightbox.index + 1)} / ${formatArabicNumber(lightbox.items.length)}`}
                </Text>
              ) : (
                <View />
              )}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="فتح الوسيط في المتصفح"
                onPress={() =>
                  void Linking.openURL(mediaUrlForApp(activeLightboxItem.url))
                }
                style={styles.lightboxCloseBtn}
              >
                <Icon
                  name="external-link"
                  size={18}
                  color={colors.mediaOverlayForeground}
                />
              </Pressable>
            </View>

            <View style={styles.lightboxStage}>
              {activeLightboxItem.mediaType === "image" &&
              !lightboxImageFailed ? (
                <Image
                  source={{ uri: mediaUrlForApp(activeLightboxItem.url) }}
                  onError={() => setLightboxImageFailed(true)}
                  style={styles.lightboxImage}
                  contentFit="contain"
                  cachePolicy="memory-disk"
                  transition={140}
                />
              ) : (
                <View style={styles.lightboxFileCard}>
                  <Icon
                    name={
                      lightboxImageFailed
                        ? "wifi-off"
                        : activeLightboxItem.mediaType === "video"
                          ? "play"
                          : activeLightboxItem.mediaType === "audio"
                            ? "volume-2"
                            : "file-text"
                    }
                    size={36}
                    color={colors.mediaOverlayForeground}
                  />
                  <Text
                    style={[
                      styles.lightboxFileTitle,
                      { color: colors.mediaOverlayForeground },
                    ]}
                  >
                    {lightboxImageFailed
                      ? "تعذّر تحميل الصورة للمعاينة"
                      : activeLightboxItem.fileName ||
                        (activeLightboxItem.mediaType === "video"
                          ? "مقطع فيديو مرفق"
                          : activeLightboxItem.mediaType === "audio"
                            ? "رسالة صوتية"
                            : "مستند مرفق")}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() =>
                      void Linking.openURL(
                        mediaUrlForApp(activeLightboxItem.url),
                      )
                    }
                    style={[
                      styles.lightboxOpenFileBtn,
                      { backgroundColor: colors.primary },
                    ]}
                  >
                    <Icon
                      name="external-link"
                      size={15}
                      color={colors.primaryForeground}
                    />
                    <Text
                      style={[
                        styles.lightboxOpenFileLabel,
                        { color: colors.primaryForeground },
                      ]}
                    >
                      {lightboxImageFailed
                        ? "فتح الصورة في المتصفح"
                        : activeLightboxItem.mediaType === "video"
                          ? "تشغيل الفيديو"
                          : "فتح الملف"}
                    </Text>
                  </Pressable>
                </View>
              )}
            </View>

            {lightbox.items.length > 1 ? (
              <View style={styles.lightboxNavRow}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="الوسيط السابق"
                  disabled={lightbox.index <= 0}
                  onPress={() =>
                    setLightbox((curr) =>
                      curr && curr.index > 0
                        ? { ...curr, index: curr.index - 1 }
                        : curr,
                    )
                  }
                  style={[
                    styles.lightboxNavBtn,
                    { opacity: lightbox.index <= 0 ? 0.35 : 1 },
                  ]}
                >
                  <Icon
                    name="chevron-right"
                    size={18}
                    color={colors.mediaOverlayForeground}
                  />
                  <Text
                    style={[
                      styles.lightboxNavLabel,
                      { color: colors.mediaOverlayForeground },
                    ]}
                  >
                    السابق
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="الوسيط التالي"
                  disabled={lightbox.index >= lightbox.items.length - 1}
                  onPress={() =>
                    setLightbox((curr) =>
                      curr && curr.index < curr.items.length - 1
                        ? { ...curr, index: curr.index + 1 }
                        : curr,
                    )
                  }
                  style={[
                    styles.lightboxNavBtn,
                    {
                      opacity:
                        lightbox.index >= lightbox.items.length - 1 ? 0.35 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.lightboxNavLabel,
                      { color: colors.mediaOverlayForeground },
                    ]}
                  >
                    التالي
                  </Text>
                  <Icon
                    name="chevron-left"
                    size={18}
                    color={colors.mediaOverlayForeground}
                  />
                </Pressable>
              </View>
            ) : null}

            {activeLightboxItem.caption ? (
              <ScrollView
                style={styles.lightboxCaptionBox}
                contentContainerStyle={{ padding: 10 }}
              >
                <Text style={styles.lightboxCaptionText}>
                  {activeLightboxItem.caption}
                </Text>
              </ScrollView>
            ) : null}
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: {
    flex: 1,
    direction: "rtl",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  headerStart: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flex: 1,
    minWidth: 0,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    flexShrink: 0,
  },
  iconSquareBtn: {
    width: 42,
    height: 42,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  textActionBtn: {
    minHeight: 42,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  linkReviewBtn: {
    minHeight: 42,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  textActionLabel: {
    fontSize: 12.5,
    fontWeight: "800",
  },
  titleTrigger: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  headerTitle: {
    fontSize: 15.5,
    fontWeight: "800",
    textAlign: "right",
    flexShrink: 1,
  },
  headerSubtitle: {
    fontSize: 12,
    fontWeight: "600",
    textAlign: "right",
  },
  switcherSheet: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 8,
  },
  switcherHeading: {
    fontSize: 12,
    fontWeight: "700",
    textAlign: "right",
    width: "100%",
    maxWidth: 680,
    alignSelf: "center",
  },
  switcherList: {
    maxHeight: 200,
    width: "100%",
    maxWidth: 680,
    alignSelf: "center",
  },
  switcherOption: {
    minHeight: 46,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  switcherOptionCopy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  switcherOptionTitle: {
    fontSize: 13.5,
    fontWeight: "800",
    textAlign: "right",
  },
  switcherOptionCount: {
    fontSize: 12,
    textAlign: "right",
  },
  controlsBar: {
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 10,
    borderBottomWidth: 1,
    gap: 8,
  },
  searchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    width: "100%",
    maxWidth: 680,
    alignSelf: "center",
  },
  searchWrap: {
    flex: 1,
    minHeight: 42,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  searchInput: {
    flex: 1,
    fontSize: 13.5,
    textAlign: "right",
    minHeight: 40,
  },
  clearBtn: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  senderTrigger: {
    minHeight: 42,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flexShrink: 0,
  },
  senderTriggerLabel: {
    fontSize: 12,
    fontWeight: "700",
  },
  senderRow: {
    flexDirection: "row",
    gap: 6,
    flexWrap: "wrap",
    width: "100%",
    maxWidth: 680,
    alignSelf: "center",
  },
  senderChip: {
    minHeight: 40,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  senderChipLabel: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  filterChipsScroll: {
    width: "100%",
    maxWidth: 680,
    alignSelf: "center",
  },
  filterChipsContent: {
    flexDirection: "row",
    gap: 6,
  },
  filterChip: {
    minHeight: 40,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  filterChipLabel: {
    fontSize: 12.5,
    fontWeight: "700",
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 14,
    width: "100%",
    maxWidth: 680,
    alignSelf: "center",
  },
  listSeparator: {
    height: 10,
  },
  listHeaderBanners: {
    gap: 8,
    marginBottom: 10,
  },
  syncLiveBanner: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  bannerBox: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  bannerText: {
    fontSize: 12.5,
    fontWeight: "700",
    textAlign: "right",
    lineHeight: 19,
  },
  centerBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 48,
    paddingHorizontal: 20,
    gap: 10,
  },
  centerTitle: {
    fontSize: 15,
    fontWeight: "800",
    textAlign: "center",
  },
  centerSubtitle: {
    fontSize: 13,
    lineHeight: 20,
    textAlign: "center",
  },
  retryBtn: {
    minHeight: 42,
    borderWidth: 1,
    borderRadius: 11,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 4,
  },
  emptyPrimaryBtn: {
    minHeight: 44,
    borderRadius: 12,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginTop: 4,
  },
  retryBtnLabel: {
    fontSize: 13,
    fontWeight: "800",
  },
  paginationFooter: {
    paddingTop: 4,
    paddingBottom: 8,
    alignItems: "center",
  },
  loadMoreBtn: {
    width: "100%",
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
  },
  loadMoreLabel: {
    fontSize: 13,
    fontWeight: "800",
  },
  endOfListText: {
    fontSize: 12,
    fontWeight: "600",
    textAlign: "center",
    paddingVertical: 6,
  },
  batchBar: {
    borderTopWidth: 1,
    paddingHorizontal: 14,
    paddingTop: 10,
    gap: 8,
  },
  batchTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    width: "100%",
    maxWidth: 680,
    alignSelf: "center",
  },
  batchCount: {
    fontSize: 13,
    fontWeight: "800",
  },
  batchSelectAll: {
    fontSize: 12.5,
    fontWeight: "800",
  },
  batchPrimaryBtn: {
    minHeight: 46,
    borderRadius: 13,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    width: "100%",
    maxWidth: 680,
    alignSelf: "center",
  },
  batchPrimaryLabel: {
    fontSize: 14,
    fontWeight: "800",
  },
  inlineToastWrap: {
    position: "absolute",
    left: 14,
    right: 14,
    zIndex: 40,
    alignItems: "center",
  },
  inlineToastCard: {
    width: "100%",
    maxWidth: 640,
    borderWidth: 1.5,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.16,
    shadowRadius: 14,
    elevation: 6,
  },
  inlineToastAccent: {
    width: 30,
    height: 30,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  inlineToastText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 19,
    fontWeight: "700",
    textAlign: "right",
  },
  inlineToastActionBtn: {
    minHeight: 40,
    borderRadius: 10,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  inlineToastActionText: {
    fontSize: 12.5,
    fontWeight: "800",
  },
  inlineToastCloseBtn: {
    width: 34,
    height: 34,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  lightboxBackdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(5, 8, 12, 0.96)",
    paddingHorizontal: 14,
    gap: 10,
    zIndex: 50,
  },
  lightboxHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  lightboxCloseBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "rgba(255,255,255,0.14)",
    alignItems: "center",
    justifyContent: "center",
  },
  lightboxCounter: {
    fontSize: 14,
    fontWeight: "800",
  },
  lightboxStage: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  lightboxImage: {
    width: "100%",
    height: "100%",
  },
  lightboxFileCard: {
    backgroundColor: "rgba(255,255,255,0.08)",
    borderRadius: 18,
    padding: 24,
    alignItems: "center",
    gap: 12,
    maxWidth: 320,
    width: "100%",
  },
  lightboxFileTitle: {
    fontSize: 15,
    fontWeight: "800",
    textAlign: "center",
  },
  lightboxOpenFileBtn: {
    minHeight: 44,
    borderRadius: 12,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  lightboxOpenFileLabel: {
    fontSize: 13.5,
    fontWeight: "800",
  },
  lightboxNavRow: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 12,
  },
  lightboxNavBtn: {
    minHeight: 44,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.14)",
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  lightboxNavLabel: {
    fontSize: 13,
    fontWeight: "800",
  },
  lightboxCaptionBox: {
    maxHeight: 110,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.08)",
  },
  lightboxCaptionText: {
    color: "rgba(255, 255, 255, 0.92)",
    fontSize: 13,
    lineHeight: 20,
    textAlign: "right",
  },
});
