import React from "react";
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { StatusPill, StepBadge } from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import type { WhatsAppGroupOption } from "@workspace/api-client-react";

interface WhatsAppSetupModalProps {
  visible: boolean;
  loading: boolean;
  loadError?: string;
  groups: WhatsAppGroupOption[];
  initialized: boolean;
  busy: boolean;
  setupError?: string;
  onRetryLoading: () => void;
  onRemoveGroup: (jid: string) => void;
  onToggleProductAutoExtract: (jid: string) => void;
  onOpenGroupPicker: () => void;
  onSave: () => void;
  onClose: () => void;
}

export function WhatsAppSetupModal({
  visible,
  loading,
  loadError,
  groups,
  initialized,
  busy,
  setupError,
  onRetryLoading,
  onRemoveGroup,
  onToggleProductAutoExtract,
  onOpenGroupPicker,
  onSave,
  onClose,
}: WhatsAppSetupModalProps) {
  const colors = useColors();

  if (!visible) return null;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={[styles.modalOverlay, { backgroundColor: colors.overlay }]}>
        <View
          style={[
            styles.whatsappSetupDialog,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          <StepBadge step={2} total={3} label="اختيار المجموعات" />
          <Text style={[styles.dialogTitle, { color: colors.foreground }]}>
            إكمال إعداد واتساب
          </Text>
          <Text
            style={[
              styles.dialogDescription,
              { color: colors.mutedForeground },
            ]}
          >
            اختر مجموعات واتساب التي تريد ربطها بحسابك. قد تمنع إعدادات بعض
            المجموعات إرسال الرسائل.
          </Text>
          <Text
            style={[styles.setupSectionTitle, { color: colors.foreground }]}
          >
            مصدر البيانات والنشر
          </Text>
          <Text
            style={[
              styles.dialogDescription,
              { color: colors.mutedForeground },
            ]}
          >
            مصادر البيانات المحددة
          </Text>
          {loading || !initialized ? (
            <View style={styles.loadingRow}>
              <ActivityIndicator color={colors.primary} />
              <Text
                style={[
                  styles.loadingLabel,
                  { color: colors.mutedForeground },
                ]}
              >
                جارٍ تحميل إعدادات مجموعاتك…
              </Text>
            </View>
          ) : loadError ? (
            <View style={styles.setupEmptyState}>
              <Text
                style={[styles.emptyMessage, { color: colors.destructive }]}
              >
                {loadError}
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={onRetryLoading}
                style={[
                  styles.secondaryAction,
                  { borderColor: colors.border },
                ]}
              >
                <Icon name="refresh-cw" size={15} color={colors.primary} />
                <Text
                  style={[
                    styles.secondaryActionLabel,
                    { color: colors.primary },
                  ]}
                >
                  إعادة المحاولة
                </Text>
              </Pressable>
            </View>
          ) : groups.length === 0 ? (
            <Text
              style={[styles.emptyMessage, { color: colors.mutedForeground }]}
            >
              لم يتم اختيار مجموعات بعد.
            </Text>
          ) : (
            <ScrollView style={styles.selectedGroupList} nestedScrollEnabled>
              {groups.map((group) => (
                <View
                  key={group.groupJid}
                  style={[
                    styles.selectedGroupCard,
                    { borderColor: colors.border },
                  ]}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`إزالة ${group.name} من الاختيار`}
                    onPress={() => onRemoveGroup(group.groupJid)}
                    style={styles.removeGroupButton}
                  >
                    <Icon name="x" size={16} color={colors.destructive} />
                  </Pressable>
                  <View style={styles.selectedGroupCopy}>
                    <Text
                      style={[
                        styles.selectedGroupName,
                        { color: colors.foreground },
                      ]}
                    >
                      {group.name}
                    </Text>
                    <StatusPill label="النشر متاح (آخر تحقق)" tone="green" />
                    <Pressable
                      accessibilityRole="switch"
                      accessibilityState={{ checked: group.productAutoExtract === true }}
                      accessibilityLabel={`التحليل التلقائي للمنتجات في ${group.name}`}
                      onPress={() => onToggleProductAutoExtract(group.groupJid)}
                    >
                      <Text style={{ color: colors.primary }}>
                        {group.productAutoExtract ? "التحليل التلقائي: مفعّل" : "التحليل التلقائي: متوقف (يدوي)"}
                      </Text>
                      <Text style={{ color: colors.mutedForeground }}>
                        قد يستهلك التحليل التلقائي رصيد الذكاء الاصطناعي. إيقافه يمنع دورات الجدولة الجديدة بعد الحفظ، لكنه لا يلغي الطلبات المجدولة أو الجارية أو التي بدأت جدولتُها قبل الحفظ.
                      </Text>
                    </Pressable>
                  </View>
                </View>
              ))}
            </ScrollView>
          )}
          <Pressable
            accessibilityRole="button"
            disabled={!initialized || loading}
            onPress={onOpenGroupPicker}
            style={[
              styles.primaryAction,
              {
                backgroundColor:
                  !initialized || loading ? colors.disabled : colors.primary,
              },
            ]}
          >
            <Icon
              name="plus"
              size={16}
              color={
                !initialized || loading
                  ? colors.disabledForeground
                  : colors.primaryForeground
              }
            />
            <Text
              style={[
                styles.primaryActionLabel,
                {
                  color:
                    !initialized || loading
                      ? colors.disabledForeground
                      : colors.primaryForeground,
                },
              ]}
            >
              اختر مصدر البيانات
            </Text>
          </Pressable>
          {setupError ? (
            <Text
              accessibilityRole="alert"
              style={[styles.dialogError, { color: colors.destructive }]}
            >
              {setupError}
            </Text>
          ) : null}
          <View style={styles.dialogActions}>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={onClose}
              style={[
                styles.dialogButton,
                {
                  borderColor: colors.border,
                  backgroundColor: busy ? colors.disabled : "transparent",
                },
              ]}
            >
              <Text
                style={[
                  styles.dialogButtonLabel,
                  { color: busy ? colors.disabledForeground : colors.foreground },
                ]}
              >
                إغلاق
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={busy || !initialized || loading}
              onPress={onSave}
              style={[
                styles.dialogButton,
                {
                  backgroundColor:
                    busy || !initialized || loading
                      ? colors.disabled
                      : colors.primary,
                  borderColor:
                    busy || !initialized || loading
                      ? colors.border
                      : colors.primary,
                },
              ]}
            >
              <Text
                style={[
                  styles.dialogButtonLabel,
                  {
                    color:
                      busy || !initialized || loading
                        ? colors.disabledForeground
                        : colors.primaryForeground,
                  },
                ]}
              >
                {busy ? "جارٍ الحفظ…" : "حفظ إعدادات واتساب"}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  whatsappSetupDialog: {
    width: "100%",
    maxWidth: 620,
    maxHeight: "92%",
    borderWidth: 1,
    borderRadius: 20,
    padding: 18,
    gap: 12,
  },
  dialogTitle: { fontSize: 18, fontWeight: "800", textAlign: "right" },
  dialogDescription: { fontSize: 14, lineHeight: 21, textAlign: "right" },
  setupSectionTitle: { fontSize: 15, fontWeight: "800", textAlign: "right" },
  loadingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingVertical: 10,
  },
  loadingLabel: { fontSize: 14, fontWeight: "700" },
  setupEmptyState: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 24,
    gap: 10,
  },
  emptyMessage: { fontSize: 14, textAlign: "center", lineHeight: 21 },
  secondaryAction: {
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  secondaryActionLabel: { fontSize: 13.5, fontWeight: "700" },
  selectedGroupList: { maxHeight: 220 },
  selectedGroupCard: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  selectedGroupCopy: { flex: 1, alignItems: "flex-start", gap: 4 },
  selectedGroupName: { fontSize: 14, fontWeight: "700", textAlign: "right" },
  removeGroupButton: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center", padding: 6 },
  primaryAction: {
    minHeight: 44,
    borderRadius: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  primaryActionLabel: { fontSize: 14, fontWeight: "800" },
  dialogError: { fontSize: 13.5, lineHeight: 20, textAlign: "right" },
  dialogActions: { flexDirection: "row", gap: 10, marginTop: 4 },
  dialogButton: {
    flex: 1,
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  dialogButtonLabel: { fontSize: 14, fontWeight: "800" },
});
