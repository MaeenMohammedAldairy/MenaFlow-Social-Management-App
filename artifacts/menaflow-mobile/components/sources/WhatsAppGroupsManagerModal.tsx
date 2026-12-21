import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  useWindowDimensions,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import * as Haptics from "expo-haptics";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type {
  WhatsAppGroupOption,
  WhatsAppGroupsResponse,
} from "@workspace/api-client-react";
import {
  CairoText as Text,
  CairoTextInput,
} from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { AppSwitch } from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import { formatArabicGroupsCount, formatArabicNumber } from "@/lib/formatting";

const MAX_SELECTED_GROUPS = 500;

export type ManagedWhatsAppGroupDraft = {
  groupJid: string;
  name: string;
  productAutoExtract: boolean;
};

interface WhatsAppGroupsManagerModalProps {
  visible: boolean;
  savedGroups: WhatsAppGroupOption[];
  selectionsLoading: boolean;
  selectionsError?: string;
  directoryData?: WhatsAppGroupsResponse;
  directoryLoading: boolean;
  directoryFetching: boolean;
  directoryError?: string;
  saving: boolean;
  saveError?: string;
  onRefreshDirectory: () => void;
  onRetrySelections: () => void;
  onSave: (selections: ManagedWhatsAppGroupDraft[]) => Promise<void> | void;
  onClose: () => void;
}

export function WhatsAppGroupsManagerModal({
  visible,
  savedGroups,
  selectionsLoading,
  selectionsError,
  directoryData,
  directoryLoading,
  directoryFetching,
  directoryError,
  saving,
  saveError,
  onRefreshDirectory,
  onRetrySelections,
  onSave,
  onClose,
}: WhatsAppGroupsManagerModalProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [searchQuery, setSearchQuery] = useState("");
  const [showSelectedOnly, setShowSelectedOnly] = useState(false);
  const [aiNoteExpanded, setAiNoteExpanded] = useState(false);
  const [confirmation, setConfirmation] = useState<"discard" | "clear" | null>(
    null,
  );
  const { width, height } = useWindowDimensions();
  const compact = height < 500 && width >= 680;
  const clearing = confirmation === "clear";

  // Draft map: groupJid -> productAutoExtract
  const [draftMap, setDraftMap] = useState<Map<string, boolean>>(
    () => new Map(),
  );
  const [initialPinnedJids, setInitialPinnedJids] = useState<Set<string>>(
    () => new Set(),
  );
  const [initialSnapshot, setInitialSnapshot] = useState<Map<string, boolean>>(
    () => new Map(),
  );
  const initializedForOpenRef = useRef(false);

  // Initialize draft once each time the modal opens and saved selections are loaded
  useEffect(() => {
    if (!visible) {
      initializedForOpenRef.current = false;
      setConfirmation(null);
      return;
    }
    if (selectionsLoading || initializedForOpenRef.current) return;
    const map = new Map<string, boolean>();
    const pinned = new Set<string>();
    for (const group of savedGroups) {
      map.set(group.groupJid, Boolean(group.productAutoExtract));
      pinned.add(group.groupJid);
    }
    setDraftMap(map);
    setInitialPinnedJids(pinned);
    setInitialSnapshot(new Map(map));
    setSearchQuery("");
    setShowSelectedOnly(false);
    setAiNoteExpanded(false);
    initializedForOpenRef.current = true;
  }, [savedGroups, selectionsLoading, visible]);

  // Merge directory groups + currently saved groups so saved items remain visible
  // even while the directory is refreshing or if a saved group is temporarily absent.
  const allGroups = useMemo(() => {
    type GroupRow = {
      groupJid: string;
      name: string;
      status?: "discovered" | "verified" | "rejected";
      statusReason?: string | null;
    };
    const byJid = new Map<string, GroupRow>();
    for (const group of savedGroups) {
      byJid.set(group.groupJid, {
        groupJid: group.groupJid,
        name: group.name || group.groupJid,
        ...(group.status ? { status: group.status } : {}),
        ...(group.statusReason ? { statusReason: group.statusReason } : {}),
      });
    }
    for (const group of directoryData?.groups ?? []) {
      byJid.set(group.groupJid, {
        groupJid: group.groupJid,
        name: group.name || group.groupJid,
        ...(group.status ? { status: group.status } : {}),
        ...(group.statusReason ? { statusReason: group.statusReason } : {}),
      });
    }
    const list = [...byJid.values()];
    list.sort((a, b) => {
      const aPinned = initialPinnedJids.has(a.groupJid) ? 0 : 1;
      const bPinned = initialPinnedJids.has(b.groupJid) ? 0 : 1;
      if (aPinned !== bPinned) return aPinned - bPinned;
      return a.name.localeCompare(b.name, "ar");
    });
    return list;
  }, [directoryData?.groups, initialPinnedJids, savedGroups]);

  const filteredGroups = useMemo(() => {
    const q = searchQuery.trim().toLocaleLowerCase("ar");
    return allGroups.filter((group) => {
      if (showSelectedOnly && !draftMap.has(group.groupJid)) return false;
      if (q && !group.name.toLocaleLowerCase("ar").includes(q)) return false;
      return true;
    });
  }, [allGroups, draftMap, searchQuery, showSelectedOnly]);

  const hasChanges = useMemo(() => {
    if (draftMap.size !== initialSnapshot.size) return true;
    for (const [jid, auto] of draftMap) {
      if (!initialSnapshot.has(jid) || initialSnapshot.get(jid) !== auto) {
        return true;
      }
    }
    return false;
  }, [draftMap, initialSnapshot]);

  const allFilteredSelected =
    filteredGroups.length > 0 &&
    filteredGroups.every((group) => draftMap.has(group.groupJid));

  const toggleGroup = (jid: string) => {
    if (Platform.OS !== "web") {
      void Haptics.selectionAsync().catch(() => {});
    }
    setDraftMap((current) => {
      const next = new Map(current);
      if (next.has(jid)) {
        next.delete(jid);
      } else {
        if (next.size >= MAX_SELECTED_GROUPS) return current;
        next.set(jid, initialSnapshot.get(jid) ?? false);
      }
      return next;
    });
  };

  const toggleAutoExtract = (jid: string, enabled: boolean) => {
    setDraftMap((current) => {
      if (!current.has(jid)) return current;
      const next = new Map(current);
      next.set(jid, enabled);
      return next;
    });
  };

  const handleToggleSelectAllFiltered = () => {
    if (filteredGroups.length === 0) return;
    setDraftMap((current) => {
      const next = new Map(current);
      if (allFilteredSelected) {
        for (const group of filteredGroups) {
          next.delete(group.groupJid);
        }
      } else {
        for (const group of filteredGroups) {
          if (!next.has(group.groupJid)) {
            if (next.size >= MAX_SELECTED_GROUPS) break;
            next.set(
              group.groupJid,
              initialSnapshot.get(group.groupJid) ?? false,
            );
          }
        }
      }
      return next;
    });
  };

  const handleRequestClose = () => {
    if (saving) return;
    if (confirmation) {
      setConfirmation(null);
      return;
    }
    if (!hasChanges) {
      onClose();
      return;
    }
    setConfirmation("discard");
  };

  const handleSubmit = () => {
    const namesByJid = new Map(allGroups.map((g) => [g.groupJid, g.name]));
    const payload: ManagedWhatsAppGroupDraft[] = [...draftMap.entries()].map(
      ([groupJid, productAutoExtract]) => ({
        groupJid,
        name: namesByJid.get(groupJid) ?? groupJid,
        productAutoExtract,
      }),
    );
    void onSave(payload);
  };

  if (!visible) return null;

  const isLoadingInitial =
    (selectionsLoading && savedGroups.length === 0) ||
    (directoryLoading && allGroups.length === 0);

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={handleRequestClose}
    >
      <View
        accessibilityViewIsModal
        style={[
          styles.page,
          { backgroundColor: colors.background, paddingTop: insets.top },
        ]}
      >
        {/* Unified Top Header */}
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
              disabled={saving}
              onPress={handleRequestClose}
              style={({ pressed }) => [
                styles.backButton,
                {
                  backgroundColor: colors.background,
                  borderColor: colors.controlBorder,
                  opacity: saving ? 0.5 : pressed ? 0.8 : 1,
                },
              ]}
            >
              <Icon name="arrow-right" size={18} color={colors.foreground} />
            </Pressable>
            <View style={styles.headerCopy}>
              <Text style={[styles.headerTitle, { color: colors.foreground }]}>
                إدارة المجموعات
              </Text>
              <Text
                style={[
                  styles.headerSubtitle,
                  { color: colors.mutedForeground },
                ]}
              >
                {`محددة: ${formatArabicNumber(draftMap.size)} من ${formatArabicGroupsCount(allGroups.length)}`}
              </Text>
            </View>
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="تحديث قائمة المجموعات من واتساب"
            disabled={directoryFetching || saving}
            onPress={onRefreshDirectory}
            style={({ pressed }) => [
              styles.refreshButton,
              {
                backgroundColor: colors.background,
                borderColor: colors.controlBorder,
                opacity:
                  directoryFetching || saving ? 0.55 : pressed ? 0.82 : 1,
              },
            ]}
          >
            {directoryFetching ? (
              <ActivityIndicator size="small" color={colors.primary} />
            ) : (
              <Icon name="refresh-cw" size={15} color={colors.primary} />
            )}
            <Text style={[styles.refreshLabel, { color: colors.primary }]}>
              تحديث
            </Text>
          </Pressable>
        </View>

        {/* Search + Filter Bar */}
        <View
          style={[
            styles.controlsBar,
            compact && {
              flexDirection: "row",
              alignItems: "center",
              paddingVertical: 4,
            },
            { backgroundColor: colors.card, borderBottomColor: colors.border },
          ]}
        >
          <View
            style={[
              styles.searchWrap,
              compact && { flex: 1, width: undefined },
              {
                backgroundColor: colors.background,
                borderColor: colors.controlBorder,
              },
            ]}
          >
            <Icon name="search" size={16} color={colors.mutedForeground} />
            <CairoTextInput
              accessibilityLabel="البحث في مجموعات واتساب"
              placeholder="ابحث باسم المجموعة…"
              placeholderTextColor={colors.mutedForeground}
              value={searchQuery}
              onChangeText={setSearchQuery}
              style={[styles.searchInput, { color: colors.foreground }]}
            />
            {searchQuery.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="مسح البحث"
                onPress={() => setSearchQuery("")}
                hitSlop={8}
                style={styles.clearSearchBtn}
              >
                <Icon name="x" size={15} color={colors.mutedForeground} />
              </Pressable>
            ) : null}
          </View>

          <View style={[styles.filterRow, compact && { width: "auto" }]}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: showSelectedOnly }}
              onPress={() => setShowSelectedOnly((v) => !v)}
              style={({ pressed }) => [
                styles.filterPill,
                {
                  backgroundColor: showSelectedOnly
                    ? colors.accent
                    : colors.background,
                  borderColor: showSelectedOnly
                    ? colors.primary
                    : colors.controlBorder,
                  opacity: pressed ? 0.82 : 1,
                },
              ]}
            >
              <Text
                style={[
                  styles.filterPillLabel,
                  {
                    color: showSelectedOnly
                      ? colors.accentForeground
                      : colors.foreground,
                  },
                ]}
              >
                {`المحددة فقط (${formatArabicNumber(draftMap.size)})`}
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: allFilteredSelected }}
              disabled={filteredGroups.length === 0}
              onPress={handleToggleSelectAllFiltered}
              style={({ pressed }) => [
                styles.selectAllPill,
                {
                  backgroundColor: colors.background,
                  borderColor: colors.controlBorder,
                  opacity:
                    filteredGroups.length === 0 ? 0.45 : pressed ? 0.82 : 1,
                },
              ]}
            >
              <View
                style={[
                  styles.checkboxSmall,
                  {
                    borderColor: allFilteredSelected
                      ? colors.primary
                      : colors.controlBorder,
                    backgroundColor: allFilteredSelected
                      ? colors.primary
                      : "transparent",
                  },
                ]}
              >
                {allFilteredSelected ? (
                  <Icon
                    name="check"
                    size={12}
                    color={colors.primaryForeground}
                  />
                ) : null}
              </View>
              <Text
                style={[styles.filterPillLabel, { color: colors.foreground }]}
              >
                {searchQuery.trim() || showSelectedOnly
                  ? `${allFilteredSelected ? "إلغاء تحديد النتائج" : "تحديد النتائج"} (${formatArabicNumber(filteredGroups.length)})`
                  : allFilteredSelected
                    ? "إلغاء الكل"
                    : "تحديد الكل"}
              </Text>
            </Pressable>
          </View>
        </View>

        {/* Virtualized Groups Directory (handles 300+ groups smoothly) */}
        <FlatList
          data={isLoadingInitial ? [] : filteredGroups}
          extraData={draftMap}
          keyExtractor={(group) => group.groupJid}
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          automaticallyAdjustKeyboardInsets
          initialNumToRender={14}
          maxToRenderPerBatch={14}
          windowSize={7}
          ItemSeparatorComponent={() => <View style={styles.listSeparator} />}
          ListHeaderComponent={
            selectionsError || directoryError ? (
              <View style={styles.listHeaderBanners}>
                {selectionsError ? (
                  <View
                    style={[
                      styles.errorCard,
                      {
                        backgroundColor: colors.destructiveSoft,
                        borderColor: colors.destructive,
                      },
                    ]}
                  >
                    <Text
                      style={[styles.errorText, { color: colors.destructive }]}
                    >
                      {selectionsError}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      onPress={onRetrySelections}
                      style={[
                        styles.retryBtn,
                        { backgroundColor: colors.destructive },
                      ]}
                    >
                      <Text
                        style={[
                          styles.retryBtnLabel,
                          { color: colors.destructiveForeground },
                        ]}
                      >
                        إعادة المحاولة
                      </Text>
                    </Pressable>
                  </View>
                ) : null}

                {directoryError ? (
                  <View
                    style={[
                      styles.errorCard,
                      {
                        backgroundColor: colors.warningSoft,
                        borderColor: colors.warning,
                      },
                    ]}
                  >
                    <Text style={[styles.errorText, { color: colors.warning }]}>
                      {allGroups.length > 0
                        ? "تعذّر تحديث القائمة من واتساب؛ المعروض آخر جلب متاح."
                        : directoryError}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      disabled={directoryFetching}
                      onPress={onRefreshDirectory}
                      style={[
                        styles.retryBtn,
                        { backgroundColor: colors.warning },
                      ]}
                    >
                      <Text
                        style={[
                          styles.retryBtnLabel,
                          { color: colors.warningForeground },
                        ]}
                      >
                        إعادة المحاولة
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            ) : undefined
          }
          ListEmptyComponent={
            isLoadingInitial ? (
              <View style={styles.centerBox}>
                <ActivityIndicator size="large" color={colors.primary} />
                <Text
                  style={[styles.centerTitle, { color: colors.foreground }]}
                >
                  جارٍ جلب مجموعات واتساب…
                </Text>
                <Text
                  style={[
                    styles.centerSubtitle,
                    { color: colors.mutedForeground },
                  ]}
                >
                  يتم جلب أسماء المجموعات فقط دون قراءة أي رسائل.
                </Text>
              </View>
            ) : (
              <View style={styles.centerBox}>
                <Icon name="users" size={28} color={colors.mutedForeground} />
                <Text
                  style={[styles.centerTitle, { color: colors.foreground }]}
                >
                  {searchQuery.trim()
                    ? "لا توجد مجموعة مطابقة للبحث"
                    : showSelectedOnly
                      ? "لا توجد مجموعات محددة حاليًا"
                      : "لم يعثر واتساب على مجموعات إعلانات (للمشرفين فقط) في هذا الحساب"}
                </Text>
                {!searchQuery.trim() && !showSelectedOnly ? (
                  <Text
                    style={[
                      styles.centerSubtitle,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    يعرض مينا فلو مجموعات الإعلانات التي يقتصر النشر فيها على
                    المشرفين فقط حفاظًا على خصوصية محادثاتك.
                  </Text>
                ) : null}
                {searchQuery.trim() || showSelectedOnly ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      setSearchQuery("");
                      setShowSelectedOnly(false);
                    }}
                    style={[
                      styles.resetEmptyBtn,
                      {
                        backgroundColor: colors.card,
                        borderColor: colors.controlBorder,
                      },
                    ]}
                  >
                    <Text
                      style={[styles.refreshLabel, { color: colors.primary }]}
                    >
                      عرض جميع المجموعات
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            )
          }
          renderItem={({ item: group }) => {
            const selected = draftMap.has(group.groupJid);
            const autoExtract = Boolean(draftMap.get(group.groupJid));
            const wasInitiallySelected = initialPinnedJids.has(group.groupJid);
            const isNewlyAdded = selected && !wasInitiallySelected;
            const isPendingRemoval = !selected && wasInitiallySelected;
            const atLimit = !selected && draftMap.size >= MAX_SELECTED_GROUPS;

            return (
              <View
                style={[
                  styles.groupCard,
                  {
                    backgroundColor: colors.card,
                    borderColor: selected
                      ? colors.primary
                      : isPendingRemoval
                        ? colors.warning
                        : colors.border,
                    opacity: atLimit ? 0.55 : 1,
                  },
                ]}
              >
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityLabel={group.name}
                  accessibilityState={{ checked: selected, disabled: atLimit }}
                  disabled={atLimit}
                  onPress={() => toggleGroup(group.groupJid)}
                  style={({ pressed }) => [
                    styles.groupRow,
                    { opacity: pressed ? 0.84 : 1 },
                  ]}
                >
                  <View
                    style={[
                      styles.checkbox,
                      {
                        borderColor: selected
                          ? colors.primary
                          : colors.controlBorder,
                        backgroundColor: selected
                          ? colors.primary
                          : colors.background,
                      },
                    ]}
                  >
                    {selected ? (
                      <Icon
                        name="check"
                        size={13}
                        color={colors.primaryForeground}
                      />
                    ) : null}
                  </View>

                  <View
                    style={[
                      styles.groupIcon,
                      {
                        backgroundColor: selected
                          ? colors.accent
                          : colors.secondary,
                      },
                    ]}
                  >
                    <Icon
                      name="users"
                      size={16}
                      color={
                        selected ? colors.accentForeground : colors.primary
                      }
                    />
                  </View>

                  <View style={styles.groupTitleWrap}>
                    <View style={styles.groupTitleRow}>
                      <Text
                        style={[
                          styles.groupTitle,
                          { color: colors.foreground },
                        ]}
                      >
                        {group.name}
                      </Text>
                      {isNewlyAdded ? (
                        <View
                          style={[
                            styles.deltaBadge,
                            { backgroundColor: colors.accent },
                          ]}
                        >
                          <Text
                            style={[
                              styles.deltaBadgeText,
                              { color: colors.accentForeground },
                            ]}
                          >
                            جديدة
                          </Text>
                        </View>
                      ) : null}
                      {isPendingRemoval ? (
                        <View
                          style={[
                            styles.deltaBadge,
                            { backgroundColor: colors.warningSoft },
                          ]}
                        >
                          <Text
                            style={[
                              styles.deltaBadgeText,
                              { color: colors.warning },
                            ]}
                          >
                            ستُزال
                          </Text>
                        </View>
                      ) : null}
                      {group.status ? (
                        <View
                          style={[
                            styles.deltaBadge,
                            {
                              backgroundColor:
                                group.status === "verified"
                                  ? colors.accent
                                  : group.status === "rejected"
                                    ? colors.destructiveSoft
                                    : colors.secondary,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.deltaBadgeText,
                              {
                                color:
                                  group.status === "verified"
                                    ? colors.accentForeground
                                    : group.status === "rejected"
                                      ? colors.destructive
                                      : colors.mutedForeground,
                              },
                            ]}
                          >
                            {group.status === "verified"
                              ? "موثّقة"
                              : group.status === "rejected"
                                ? "مرفوضة"
                                : "مكتشفة"}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                    {isPendingRemoval ? (
                      <Text
                        style={[
                          styles.removalHint,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        ستبقى الرسائل المستوردة سابقًا محفوظة دون حذف.
                      </Text>
                    ) : null}
                    {group.statusReason ? (
                      <Text
                        style={[
                          styles.removalHint,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        {group.statusReason}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>

                {/* Inline Auto-Extract Toggle inside each selected group — 1 step! */}
                {selected ? (
                  <View
                    style={[
                      styles.autoExtractRow,
                      {
                        backgroundColor: colors.background,
                        borderTopColor: colors.border,
                      },
                    ]}
                  >
                    <View style={styles.autoExtractCopy}>
                      <View style={styles.autoExtractLabelRow}>
                        <Icon
                          name="sparkles"
                          size={14}
                          color={
                            autoExtract
                              ? colors.primary
                              : colors.mutedForeground
                          }
                        />
                        <Text
                          style={[
                            styles.autoExtractTitle,
                            { color: colors.foreground },
                          ]}
                        >
                          التحليل التلقائي للمنتجات
                        </Text>
                      </View>
                      <Text
                        style={[
                          styles.autoExtractSub,
                          { color: colors.mutedForeground },
                        ]}
                      >
                        {autoExtract
                          ? "مفعّل — تُحلَّل العروض الجديدة تلقائيًا"
                          : "يدوي — تختار الرسائل التي تريد تحليلها"}
                      </Text>
                    </View>
                    <AppSwitch
                      accessibilityLabel={`التحليل التلقائي للمنتجات في ${group.name}`}
                      value={autoExtract}
                      disabled={saving}
                      onValueChange={(enabled) =>
                        toggleAutoExtract(group.groupJid, enabled)
                      }
                    />
                  </View>
                ) : null}
              </View>
            );
          }}
        />

        {/* Sticky Footer with Expandable AI-Credit Footnote & Dynamic Save CTA */}
        <View
          style={[
            styles.footer,
            compact && {
              flexDirection: "row",
              alignItems: "center",
              paddingTop: 4,
            },
            {
              backgroundColor: colors.card,
              borderTopColor: colors.border,
              paddingBottom: Math.max(14, insets.bottom + 10),
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: aiNoteExpanded }}
            onPress={() => setAiNoteExpanded((v) => !v)}
            style={[
              styles.aiFootnoteTrigger,
              compact && { flex: 1, width: undefined },
            ]}
          >
            <Icon name="info" size={14} color={colors.mutedForeground} />
            <Text
              style={[styles.aiFootnoteText, { color: colors.mutedForeground }]}
              numberOfLines={aiNoteExpanded ? undefined : 1}
            >
              {aiNoteExpanded
                ? "قد يستهلك التحليل التلقائي رصيد الذكاء الاصطناعي. إيقافه يمنع جدولة رسائل جديدة بعد الحفظ، ولا يلغي الطلبات الجارية."
                : "تكلفة التحليل التلقائي · تفاصيل"}
            </Text>
            <Icon
              name={aiNoteExpanded ? "chevron-up" : "chevron-down"}
              size={14}
              color={colors.mutedForeground}
            />
          </Pressable>

          {saveError ? (
            <Text
              accessibilityRole="alert"
              style={[
                styles.saveErrorText,
                compact && { flex: 1 },
                { color: colors.destructive },
              ]}
            >
              {saveError}
            </Text>
          ) : null}

          <Pressable
            accessibilityRole="button"
            disabled={saving || !hasChanges}
            onPress={() =>
              draftMap.size ? handleSubmit() : setConfirmation("clear")
            }
            style={({ pressed }) => [
              styles.saveButton,
              compact && { width: "auto", paddingHorizontal: 16 },
              {
                backgroundColor:
                  saving || !hasChanges ? colors.disabled : colors.primary,
                opacity: !(saving || !hasChanges) && pressed ? 0.86 : 1,
              },
            ]}
          >
            {saving ? (
              <ActivityIndicator
                size="small"
                color={colors.disabledForeground}
              />
            ) : (
              <Icon
                name="check"
                size={16}
                color={
                  !hasChanges
                    ? colors.disabledForeground
                    : colors.primaryForeground
                }
              />
            )}
            <Text
              style={[
                styles.saveButtonLabel,
                {
                  color:
                    saving || !hasChanges
                      ? colors.disabledForeground
                      : colors.primaryForeground,
                },
              ]}
            >
              {saving
                ? "جارٍ الحفظ…"
                : !hasChanges
                  ? "تم الحفظ · لا توجد تعديلات"
                  : draftMap.size === 0
                    ? "حفظ بدون مجموعات"
                    : `حفظ التعديلات (${formatArabicGroupsCount(draftMap.size)})`}
            </Text>
          </Pressable>
        </View>

        {/* In-modal discard guard (zero nested <Modal> conflict on iOS!) */}
        {confirmation ? (
          <View
            style={[styles.discardOverlay, { backgroundColor: colors.overlay }]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="إغلاق التأكيد"
              onPress={() => setConfirmation(null)}
              style={styles.discardBackdropHit}
            />
            <View
              accessibilityViewIsModal
              accessibilityRole="alert"
              style={[
                styles.discardDialog,
                { backgroundColor: colors.card, borderColor: colors.border },
              ]}
            >
              <Text style={[styles.discardTitle, { color: colors.foreground }]}>
                {clearing ? "إيقاف مزامنة كل المجموعات؟" : "تجاهل التعديلات؟"}
              </Text>
              <Text
                style={[
                  styles.discardMessage,
                  { color: colors.mutedForeground },
                ]}
              >
                {clearing
                  ? "لن تُزامَن رسائل جديدة حتى تختار مجموعات مجددًا. ستبقى الرسائل المحفوظة دون حذف."
                  : "لديك تغييرات غير محفوظة في قائمة المجموعات أو خيار التحليل التلقائي."}
              </Text>
              <View style={styles.discardActions}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setConfirmation(null)}
                  style={({ pressed }) => [
                    styles.discardBtn,
                    {
                      backgroundColor: colors.secondary,
                      borderColor: colors.controlBorder,
                      borderWidth: 1,
                      opacity: pressed ? 0.82 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.discardBtnText,
                      { color: colors.foreground },
                    ]}
                  >
                    متابعة التعديل
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setConfirmation(null);
                    if (clearing) handleSubmit();
                    else onClose();
                  }}
                  style={({ pressed }) => [
                    styles.discardBtn,
                    {
                      backgroundColor: colors.destructive,
                      opacity: pressed ? 0.84 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.discardBtnText,
                      { color: colors.destructiveForeground },
                    ]}
                  >
                    {clearing ? "تأكيد الإيقاف" : "تجاهل والرجوع"}
                  </Text>
                </Pressable>
              </View>
            </View>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: {
    flex: 1,
    // Web inherits `dir="rtl"` from the root document; RNW rejects this key.
    ...(Platform.OS === "web" ? {} : { direction: "rtl" as const }),
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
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
  backButton: {
    width: 44,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  headerCopy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: "800",
    textAlign: "right",
  },
  headerSubtitle: {
    fontSize: 12,
    fontWeight: "600",
    textAlign: "right",
  },
  refreshButton: {
    minHeight: 44,
    borderRadius: 11,
    borderWidth: 1,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  refreshLabel: {
    fontSize: 12,
    fontWeight: "800",
  },
  controlsBar: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 8,
  },
  searchWrap: {
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    width: "100%",
    maxWidth: 680,
    alignSelf: "center",
  },
  searchInput: {
    minWidth: 0,
    flex: 1,
    fontSize: 14,
    textAlign: "right",
    minHeight: 40,
  },
  clearSearchBtn: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  filterRow: {
    flexWrap: "wrap",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    width: "100%",
    maxWidth: 680,
    alignSelf: "center",
  },
  filterPill: {
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  selectAllPill: {
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  filterPillLabel: {
    fontSize: 12,
    fontWeight: "700",
  },
  checkboxSmall: {
    width: 18,
    height: 18,
    borderRadius: 5,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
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
    gap: 10,
    marginBottom: 10,
  },
  groupCard: {
    borderWidth: 1,
    borderRadius: 16,
    overflow: "hidden",
  },
  groupRow: {
    minHeight: 54,
    paddingHorizontal: 12,
    paddingVertical: 11,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  groupIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  groupTitleWrap: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  groupTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
  },
  groupTitle: {
    fontSize: 14,
    fontWeight: "800",
    textAlign: "right",
    flexShrink: 1,
  },
  deltaBadge: {
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  deltaBadgeText: {
    fontSize: 12,
    fontWeight: "800",
  },
  removalHint: {
    fontSize: 12,
    textAlign: "right",
  },
  autoExtractRow: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  autoExtractCopy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  autoExtractLabelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  autoExtractTitle: {
    fontSize: 13,
    fontWeight: "700",
    textAlign: "right",
  },
  autoExtractSub: {
    fontSize: 12,
    textAlign: "right",
  },
  centerBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 40,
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
  resetEmptyBtn: {
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 11,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 4,
  },
  errorCard: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
    gap: 8,
    alignItems: "flex-start",
  },
  errorText: {
    fontSize: 12,
    lineHeight: 19,
    fontWeight: "700",
    textAlign: "right",
  },
  retryBtn: {
    minHeight: 44,
    borderRadius: 10,
    paddingHorizontal: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  retryBtnLabel: {
    fontSize: 12,
    fontWeight: "800",
  },
  footer: {
    borderTopWidth: 1,
    paddingHorizontal: 14,
    paddingTop: 10,
    gap: 8,
  },
  aiFootnoteTrigger: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 4,
    width: "100%",
    maxWidth: 680,
    alignSelf: "center",
  },
  aiFootnoteText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 18,
    textAlign: "right",
  },
  saveErrorText: {
    fontSize: 12,
    fontWeight: "700",
    textAlign: "right",
    width: "100%",
    maxWidth: 680,
    alignSelf: "center",
  },
  saveButton: {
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
  saveButtonLabel: {
    fontSize: 14,
    fontWeight: "800",
  },
  discardOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 60,
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
  },
  discardBackdropHit: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  discardDialog: {
    width: "100%",
    maxWidth: 440,
    borderWidth: 1,
    borderRadius: 18,
    padding: 20,
    gap: 12,
  },
  discardTitle: {
    fontSize: 17,
    fontWeight: "800",
    textAlign: "right",
  },
  discardMessage: {
    fontSize: 14,
    lineHeight: 22,
    textAlign: "right",
  },
  discardActions: {
    flexDirection: "row",
    gap: 10,
    marginTop: 4,
  },
  discardBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 10,
  },
  discardBtnText: {
    fontSize: 14,
    fontWeight: "800",
    textAlign: "center",
  },
});
