import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon, type LucideIconName } from "@/components/LucideIcon";
import { useColors } from "@/hooks/useColors";
import { radius, spacing, typography } from "@/constants/design";
import { formatArabicNumber } from "@/lib/formatting";

/**
 * The one selectable chip primitive (2026-12-03 UI/UX review, F9).
 *
 * Filter chips, platform chips, and toggle chips were three implementations
 * with three heights and three selected-state languages. AppChip keeps the
 * 44px touch target and grammatical Arabic count labels, and derives its
 * colors from tokens so contrast stays AA in both schemes:
 * - solid: selected = primary/primaryForeground (4.95:1 light)
 * - soft:  selected = accent/accentForeground  (6.13:1 light — never
 *          primary-on-accent, which is 4.26:1 and fails for small text)
 *
 * `role` stays explicit because a chip can be a button, a tab, or a radio
 * depending on its screen; the caller keeps that semantics.
 */
export function AppChip({
  label,
  selected = false,
  onPress,
  count,
  icon,
  variant = "solid",
  role = "button",
  disabled = false,
  testID,
}: {
  label: string;
  selected?: boolean;
  onPress: () => void;
  /** Rendered inline in the label and spoken in the accessibility label. */
  count?: number;
  icon?: LucideIconName;
  variant?: "solid" | "soft";
  role?: "button" | "tab" | "radio";
  disabled?: boolean;
  testID?: string;
}) {
  const colors = useColors();
  const backgroundColor =
    variant === "soft"
      ? selected
        ? colors.accent
        : "transparent"
      : selected
        ? colors.primary
        : colors.secondary;
  const foregroundColor =
    variant === "soft"
      ? selected
        ? colors.accentForeground
        : colors.mutedForeground
      : selected
        ? colors.primaryForeground
        : colors.mutedForeground;
  const text =
    count === undefined
      ? label
      : `${label} · ${formatArabicNumber(count)}`;
  return (
    <Pressable
      accessibilityRole={role}
      accessibilityState={{ selected, checked: role === "radio" ? selected : undefined, disabled }}
      accessibilityLabel={
        count === undefined ? label : `${label}: ${formatArabicNumber(count)}`
      }
      disabled={disabled}
      testID={testID}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        variant === "soft" && !selected
          ? { borderWidth: 1, borderColor: colors.controlBorder }
          : null,
        {
          backgroundColor,
          opacity: disabled ? 0.5 : pressed ? 0.8 : 1,
        },
      ]}
    >
      {icon ? <Icon name={icon} size={14} color={foregroundColor} /> : null}
      <Text numberOfLines={1} style={[styles.label, { color: foregroundColor }]}>
        {text}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.xs + 2,
    paddingHorizontal: 14,
    borderRadius: radius.md,
  },
  label: { ...typography.small, flexShrink: 1 },
});
