import React from "react";
import { Pressable, TextInput, View } from "react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { useColors } from "@/hooks/useColors";
import { workspaceStyles as styles } from "./whatsapp-group-workspace-styles";

export function WhatsAppMessageSearchRow({
  search,
  onSearchChange,
  compact,
  onToggleCompact,
  inlineSearch,
  shortPlaceholder,
}: {
  search: string;
  onSearchChange: (value: string) => void;
  compact: boolean;
  onToggleCompact?: () => void;
  inlineSearch: boolean;
  shortPlaceholder: boolean;
}) {
  const colors = useColors();
  return (
    <View
      style={[styles.searchRow, inlineSearch && { flex: 1, paddingRight: 4 }]}
    >
      <View
        style={[
          styles.searchBox,
          {
            backgroundColor: colors.background,
            borderColor: colors.controlBorder,
          },
        ]}
      >
        <Icon name="search" size={15} color={colors.mutedForeground} />
        <TextInput
          accessibilityLabel="البحث في رسائل المجموعة"
          value={search}
          maxLength={120}
          onChangeText={onSearchChange}
          placeholder={
            shortPlaceholder || inlineSearch
              ? "بحث في الرسائل"
              : "بحث في الرسائل والمرسلين"
          }
          placeholderTextColor={colors.mutedForeground}
          style={[styles.searchInput, { color: colors.foreground }]}
          returnKeyType="search"
          textAlign="right"
        />
        {search.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="مسح البحث"
            style={styles.clearSearch}
            onPress={() => onSearchChange("")}
          >
            <Icon name="x" size={15} color={colors.mutedForeground} />
          </Pressable>
        ) : null}
      </View>
      {onToggleCompact ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            compact ? "تبديل إلى العرض التفصيلي" : "تبديل إلى العرض المختصر"
          }
          accessibilityState={{ selected: compact }}
          onPress={onToggleCompact}
          style={[
            styles.viewToggle,
            {
              backgroundColor: compact ? colors.accent : colors.background,
              borderColor: compact ? colors.primary : colors.controlBorder,
            },
          ]}
        >
          <Icon
            name={compact ? "maximize-2" : "menu"}
            size={16}
            color={colors.primary}
          />
          {!inlineSearch && (
            <Text
              style={{
                fontSize: 13,
                fontWeight: "700",
                color: colors.primary,
              }}
            >
              {compact ? "تفصيلي" : "مختصر"}
            </Text>
          )}
        </Pressable>
      ) : null}
    </View>
  );
}
