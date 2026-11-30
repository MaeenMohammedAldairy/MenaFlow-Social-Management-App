import { useMemo, useState } from "react";
import { Modal, Pressable, View } from "react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { useColors } from "@/hooks/useColors";
import type { Post } from "@/context/StudioContext";
import { displayPostTitle } from "@/lib/content-utils";
import { styles } from "./content-styles";

type ScheduleSheetProps = {
  post: Post | null;
  onClose: () => void;
  onConfirm: (post: Post, scheduledAt: string) => void;
};

/**
 * Schedule presets, not a calendar. "Today 7pm / tomorrow 10am" covers 90%
 * of cases; precise times stay in the composer. Presets are computed from
 * now so a past slot never appears.
 */
export function ScheduleSheet({ post, onClose, onConfirm }: ScheduleSheetProps) {
  const colors = useColors();
  const [choice, setChoice] = useState(0);

  const presets = useMemo(() => {
    const now = new Date();
    const at = (dayOffset: number, hour: number) => {
      const date = new Date(now);
      date.setDate(date.getDate() + dayOffset);
      date.setHours(hour, 0, 0, 0);
      return date;
    };
    const candidates = [
      { label: "اليوم 7:00 م", date: at(0, 19) },
      { label: "غداً 10:00 ص", date: at(1, 10) },
      { label: "غداً 7:00 م", date: at(1, 19) },
      { label: "بعد غد 12:00 م", date: at(2, 12) },
    ];
    return candidates.filter(
      (candidate) => candidate.date.getTime() > now.getTime(),
    );
  }, []);

  if (!post) return null;

  return (
    <Modal
      visible
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={[styles.modalBackdrop, { backgroundColor: colors.overlay }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="إغلاق الجدولة"
          onPress={onClose}
          style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }}
        />
        <View
          style={[
            styles.editModal,
            {
              backgroundColor: colors.background,
              borderColor: colors.border,
            },
          ]}
        >
          <View style={styles.previewHeader}>
            <View style={styles.previewHeading}>
              <Text style={[styles.postTitle, { color: colors.foreground }]}>
                جدولة النشر
              </Text>
              <Text
                numberOfLines={1}
                style={[
                  styles.previewTitle,
                  { color: colors.mutedForeground },
                ]}
              >
                {displayPostTitle(post)}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="إغلاق الجدولة"
              onPress={onClose}
              style={styles.previewCloseButton}
            >
              <Icon name="x" size={19} color={colors.mutedForeground} />
            </Pressable>
          </View>
          <Text
            style={[styles.sourceText, { color: colors.mutedForeground }]}
          >
            اختر موعداً جاهزاً؛ يمكنك الضبط الدقيق من المحرّر لاحقاً.
          </Text>
          <View style={{ gap: 8 }}>
            {presets.map((preset, index) => {
              const active = choice === index;
              return (
                <Pressable
                  key={preset.label}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: active }}
                  onPress={() => setChoice(index)}
                  style={[
                    styles.schedulePreset,
                    {
                      borderColor: active
                        ? colors.primary
                        : colors.controlBorder,
                      backgroundColor: active ? colors.accent : colors.card,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.schedulePresetText,
                      {
                        color: active
                          ? colors.accentForeground
                          : colors.foreground,
                      },
                    ]}
                  >
                    {preset.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <View style={styles.reviewFlowFooterRow}>
            <Pressable
              accessibilityRole="button"
              disabled={!presets[choice]}
              accessibilityState={{ disabled: !presets[choice] }}
              onPress={() =>
                presets[choice] &&
                onConfirm(post, presets[choice].date.toISOString())
              }
              style={[
                styles.primaryPostAction,
                {
                  flex: 1,
                  backgroundColor: presets[choice]
                    ? colors.primary
                    : colors.disabled,
                },
              ]}
            >
              <Icon
                name="calendar-clock"
                size={16}
                color={
                  presets[choice]
                    ? colors.primaryForeground
                    : colors.disabledForeground
                }
              />
              <Text
                style={[
                  styles.reviewAction,
                  {
                    color: presets[choice]
                      ? colors.primaryForeground
                      : colors.disabledForeground,
                  },
                ]}
              >
                أكّد الجدولة
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={onClose}
              style={[
                styles.postActionButton,
                { borderColor: colors.controlBorder },
              ]}
            >
              <Text
                style={[
                  styles.reviewAction,
                  { color: colors.foreground },
                ]}
              >
                إلغاء
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}
