import React from "react";
import { StyleSheet, View } from "react-native";
import { Check } from "lucide-react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import { useAuthTheme } from "@/hooks/useAuthTheme";

const labels = [
  "النشاط التجاري",
  "ربط الحسابات",
  "الأتمتة والردود",
  "الانطلاق",
];

export function OnboardingStepper({ activeIndex }: { activeIndex: number }) {
  const theme = useAuthTheme();
  const currentStep = Math.min(Math.max(activeIndex, 0), labels.length - 1);

  return (
    <View
      style={styles.row}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={`الخطوة ${currentStep + 1} من ${labels.length}: ${labels[currentStep]}`}
      accessibilityValue={{
        min: 1,
        max: labels.length,
        now: currentStep + 1,
      }}
    >
      {labels.map((label, index) => {
        const complete = index < currentStep;
        const current = index === currentStep;
        const reached = index <= currentStep;

        return (
          <React.Fragment key={label}>
            {index > 0 ? (
              <View
                style={[
                  styles.line,
                  {
                    backgroundColor:
                      index <= currentStep ? theme.primary : theme.border,
                  },
                ]}
              />
            ) : null}
            <View style={styles.item}>
              <View
                style={[
                  styles.circle,
                  {
                    backgroundColor: reached ? theme.primary : theme.card,
                    borderColor: reached ? theme.primary : theme.border,
                  },
                ]}
              >
                {complete ? (
                  <Check
                    size={14}
                    color={theme.primaryForeground}
                    strokeWidth={3}
                  />
                ) : (
                  <Text
                    style={{
                      color: current
                        ? theme.primaryForeground
                        : theme.mutedForeground,
                      fontWeight: "800",
                    }}
                  >
                    {index + 1}
                  </Text>
                )}
              </View>
              <Text
                numberOfLines={2}
                style={[
                  styles.label,
                  {
                    color: current
                      ? theme.primary
                      : complete
                        ? theme.foreground
                        : theme.mutedForeground,
                  },
                ]}
              >
                {label}
              </Text>
            </View>
          </React.Fragment>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    width: "100%",
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "center",
  },
  item: { flex: 1, alignItems: "center", gap: 4 },
  line: { width: 12, height: 2, marginTop: 15 },
  circle: {
    minWidth: 32,
    minHeight: 32,
    borderRadius: 16,
    borderWidth: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  label: {
    minHeight: 34,
    fontSize: 12,
    lineHeight: 17,
    textAlign: "center",
    fontWeight: "700",
  },
});
