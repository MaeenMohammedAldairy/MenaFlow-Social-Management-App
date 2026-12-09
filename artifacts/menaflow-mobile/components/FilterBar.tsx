import { Pressable, StyleSheet, View } from "react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { ActionButton } from "@/components/Ui";
import { AppSheet } from "@/components/AppSheet";
import { AppChip } from "@/components/AppChip";
import { useColors } from "@/hooks/useColors";
import { formatArabicNumber } from "@/lib/formatting";

/**
 * Sticky search + filter row that sits above a list, so filtering stays
 * reachable while the screen header scrolls away.
 */
export function FilterBar({
  children,
  activeCount,
  onOpenFilters,
}: {
  children: React.ReactNode;
  activeCount: number;
  onOpenFilters: () => void;
}) {
  const colors = useColors();
  return (
    <View style={styles.bar}>
      <View
        style={[
          styles.searchBox,
          // controlBorder (≥3:1), not border: the field sits on the page
          // background, so its outline is the only visible boundary
          // (WCAG 1.4.11).
          { backgroundColor: colors.card, borderColor: colors.controlBorder },
        ]}
      >
        <Icon name="search" size={17} color={colors.mutedForeground} />
        {children}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          activeCount > 0 ? `التصفية، ${activeCount} مطبقة` : "التصفية"
        }
        onPress={onOpenFilters}
        style={({ pressed }) => [
          styles.filterButton,
          {
            backgroundColor: activeCount > 0 ? colors.accent : colors.card,
            borderColor: colors.controlBorder,
            opacity: pressed ? 0.8 : 1,
          },
        ]}
      >
        <Icon
          name="filter"
          size={17}
          color={activeCount > 0 ? colors.primary : colors.mutedForeground}
        />
        <Text style={[styles.filterButtonLabel, { color: colors.foreground }]}>
          تصفية
        </Text>
        {activeCount > 0 ? (
          <View style={[styles.badge, { backgroundColor: colors.primary }]}>
            <Text
              style={[styles.badgeText, { color: colors.primaryForeground }]}
            >
              {formatArabicNumber(activeCount)}
            </Text>
          </View>
        ) : null}
      </Pressable>
    </View>
  );
}

/**
 * Bottom sheet that hosts every filter group for a screen.
 *
 * Rebuilt on AppSheet (2026-12-03 UI/UX review, F7): same API, plus the
 * shared close button, safe-area bottom padding, and modal semantics the
 * hand-rolled version lacked.
 */
export function FilterSheet({
  visible,
  onClose,
  onClear,
  title = "التصفية",
  confirmLabel = "عرض النتائج",
  children,
}: {
  visible: boolean;
  onClose: () => void;
  onClear?: () => void;
  title?: string;
  confirmLabel?: string;
  children: React.ReactNode;
}) {
  const colors = useColors();
  return (
    <AppSheet
      visible={visible}
      onClose={onClose}
      title={title}
      headerAction={
        onClear ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="مسح كل التصفية"
            onPress={onClear}
            hitSlop={8}
          >
            <Text style={[styles.clearLabel, { color: colors.primary }]}>
              مسح الكل
            </Text>
          </Pressable>
        ) : null
      }
      footer={
        <ActionButton label={confirmLabel} icon="check" onPress={onClose} />
      }
    >
      {children}
    </AppSheet>
  );
}

/**
 * One titled row of selectable chips, optionally with counts.
 * Chips render through AppChip (2026-12-03 UI/UX review, F9).
 */
export function FilterChipGroup({
  title,
  options,
  selected,
  onSelect,
}: {
  title: string;
  options: Array<{ key: string; label: string; count?: number }>;
  selected: string;
  onSelect: (key: string) => void;
}) {
  const colors = useColors();
  return (
    <View style={styles.group}>
      <Text style={[styles.groupLabel, { color: colors.mutedForeground }]}>
        {title}
      </Text>
      <View style={styles.groupRow}>
        {options.map((option) => (
          <AppChip
            key={option.key}
            label={option.label}
            count={option.count}
            selected={option.key === selected}
            onPress={() => onSelect(option.key)}
          />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", gap: 8 },
  searchBox: {
    flex: 1,
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 10,
  },
  filterButton: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 12,
  },
  filterButtonLabel: { fontSize: 14, fontWeight: "600" },
  badge: {
    minWidth: 20,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 10,
    alignItems: "center",
  },
  badgeText: { fontSize: 12, fontWeight: "700" },
  clearLabel: { fontSize: 14, fontWeight: "600" },
  group: { gap: 6 },
  groupLabel: { fontSize: 14, fontWeight: "700", textAlign: "right" },
  groupRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
});
