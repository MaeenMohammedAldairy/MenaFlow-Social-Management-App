import React from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { useColors } from "@/hooks/useColors";
import { radius, spacing, typography } from "@/constants/design";

/**
 * The one bottom-sheet primitive (2026-12-03 UI/UX review, F7).
 *
 * 27 screens each built their own Modal + backdrop + close handling, with
 * inconsistent safe-area padding (FilterSheet's fixed 18px sat under the iOS
 * home indicator). AppSheet centralizes: backdrop dismissal, hardware back /
 * Escape via onRequestClose, an explicit close target, safe-area bottom
 * padding, a web-friendly max width, and modal semantics for screen readers.
 *
 * Migrate sheets to this gradually; FilterSheet is the first adoption.
 */
export function AppSheet({
  visible,
  onClose,
  title,
  headerAction,
  footer,
  children,
  scroll = true,
  maxHeight = "82%",
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  /** Optional header control (e.g. "مسح الكل"), placed before the close button. */
  headerAction?: React.ReactNode;
  /** Pinned below the scrolling body (e.g. a confirm ActionButton). */
  footer?: React.ReactNode;
  children: React.ReactNode;
  scroll?: boolean;
  maxHeight?: `${number}%` | number;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.wrap}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`إغلاق ${title}`}
          testID="sheet-backdrop"
          onPress={onClose}
          style={[styles.backdrop, { backgroundColor: colors.overlay }]}
        />
        <View
          accessibilityViewIsModal
          style={[
            styles.sheet,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
              paddingBottom: spacing.lg + insets.bottom,
              maxHeight,
            },
          ]}
        >
          <View style={styles.header}>
            <Text
              accessibilityRole="header"
              style={[styles.title, { color: colors.foreground }]}
            >
              {title}
            </Text>
            <View style={styles.headerActions}>
              {headerAction}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`إغلاق ${title}`}
                onPress={onClose}
                hitSlop={8}
                style={styles.closeButton}
              >
                <Icon name="x" size={20} color={colors.mutedForeground} />
              </Pressable>
            </View>
          </View>
          {scroll ? (
            <ScrollView
              contentContainerStyle={styles.body}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            >
              {children}
            </ScrollView>
          ) : (
            children
          )}
          {footer}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, justifyContent: "flex-end" },
  backdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  sheet: {
    width: "100%",
    maxWidth: 640,
    alignSelf: "center",
    borderWidth: 1,
    borderBottomWidth: 0,
    borderTopStartRadius: radius.xl,
    borderTopEndRadius: radius.xl,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    gap: spacing.md,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  title: { ...typography.title, fontWeight: "700", flexShrink: 1 },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  closeButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  body: { gap: spacing.md, paddingBottom: spacing.xs },
});
