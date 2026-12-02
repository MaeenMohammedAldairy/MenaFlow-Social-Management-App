import React from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { CsvProductImportCard } from "@/components/sources/CsvProductImportCard";
import { useColors } from "@/hooks/useColors";

export const ProductCsvImportModal = React.memo(function ProductCsvImportModal({
  visible,
  userId,
  onClose,
  onImported,
}: {
  visible: boolean;
  userId: string | null;
  onClose: () => void;
  onImported: () => void;
}) {
  const colors = useColors();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={[styles.overlay, { backgroundColor: colors.overlay }]}>
        <View
          style={[
            styles.dialog,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          <View style={styles.header}>
            <Text style={[styles.title, { color: colors.foreground }]}>
              استيراد CSV
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="إغلاق استيراد CSV"
              onPress={onClose}
              style={styles.closeButton}
            >
              <Icon name="x" size={20} color={colors.foreground} />
            </Pressable>
          </View>
          <ScrollView
            contentContainerStyle={styles.body}
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
            keyboardDismissMode="on-drag"
          >
            <CsvProductImportCard userId={userId} onImported={onImported} />
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
});

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: "center",
    padding: 16,
  },
  dialog: {
    maxHeight: "90%",
    borderWidth: 1,
    borderRadius: 18,
    padding: 16,
    gap: 12,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  title: {
    fontSize: 17,
    fontWeight: "800",
    textAlign: "right",
  },
  closeButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  body: {
    gap: 12,
    paddingBottom: 16,
  },
});
