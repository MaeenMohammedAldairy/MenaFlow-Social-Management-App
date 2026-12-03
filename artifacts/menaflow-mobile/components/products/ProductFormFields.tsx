import React, { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { CairoText as Text, CairoTextInput } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { useColors } from "@/hooks/useColors";

export function Field({
  label,
  value,
  onChangeText,
  multiline = false,
  required = false,
  keyboardType = "default",
  autoCapitalize = "sentences",
  writingDirection = "rtl",
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  multiline?: boolean;
  required?: boolean;
  keyboardType?: "default" | "decimal-pad" | "number-pad";
  autoCapitalize?: "none" | "sentences" | "words" | "characters";
  writingDirection?: "ltr" | "rtl";
}) {
  const colors = useColors();
  return (
    <View style={styles.field}>
      <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
        {label}
        {required ? " *" : ""}
      </Text>
      <CairoTextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        multiline={multiline}
        keyboardType={keyboardType}
        autoCapitalize={autoCapitalize}
        maxLength={multiline ? 3000 : 200}
        textAlign={writingDirection === "rtl" ? "right" : "left"}
        textAlignVertical={multiline ? "top" : "center"}
        style={[
          styles.input,
          multiline && styles.multiline,
          {
            color: colors.foreground,
            backgroundColor: colors.background,
            borderColor: colors.controlBorder,
            writingDirection,
          },
        ]}
      />
    </View>
  );
}

export function ChoiceField({
  label,
  options,
  value,
  onSelect,
}: {
  label: string;
  options: Array<{ value: string; label: string }>;
  value: string;
  onSelect: (value: string) => void;
}) {
  const colors = useColors();
  return (
    <View style={styles.field}>
      <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
        {label}
      </Text>
      <View style={styles.choices}>
        {options.map((option) => (
          <Pressable
            key={option.value}
            accessibilityRole="button"
            accessibilityState={{ selected: option.value === value }}
            onPress={() => onSelect(option.value)}
            style={[
              styles.choice,
              {
                backgroundColor:
                  option.value === value ? colors.primary : colors.background,
                borderColor: colors.controlBorder,
              },
            ]}
          >
            <Text
              style={{
                color:
                  option.value === value
                    ? colors.primaryForeground
                    : colors.foreground,
              }}
            >
              {option.label}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

export function DropdownField({
  label,
  options,
  value,
  onSelect,
}: {
  label: string;
  options: Array<{ value: string; label: string }>;
  value: string;
  onSelect: (value: string) => void;
}) {
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const selectedLabel =
    options.find((option) => option.value === value)?.label ?? "اختر العملة";

  return (
    <View style={[styles.field, open && styles.dropdownFieldOpen]}>
      <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
        {label}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((current) => !current)}
        style={[
          styles.dropdownButton,
          {
            backgroundColor: colors.background,
            borderColor: colors.controlBorder,
          },
        ]}
      >
        <Icon
          name="chevron-left"
          size={17}
          color={colors.mutedForeground}
          style={{ transform: [{ rotate: open ? "90deg" : "-90deg" }] }}
        />
        <Text style={{ color: colors.foreground }}>{selectedLabel}</Text>
      </Pressable>
      {open ? (
        <View
          accessibilityRole="radiogroup"
          style={[
            styles.dropdownOptions,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
            },
          ]}
        >
          {options.map((option) => (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityState={{ checked: option.value === value }}
              onPress={() => {
                onSelect(option.value);
                setOpen(false);
              }}
              style={[
                styles.dropdownOption,
                option.value === value && {
                  backgroundColor: colors.accent,
                },
              ]}
            >
              <Text style={{ color: colors.foreground }}>{option.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: 6 },
  fieldLabel: { fontSize: 14, fontWeight: "600", textAlign: "right" },
  input: {
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 14,
  },
  multiline: { minHeight: 88 },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  choice: {
    minHeight: 44,
    justifyContent: "center",
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  dropdownButton: {
    cursor: "pointer",
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
  },
  dropdownOptions: {
    position: "absolute",
    top: 70,
    left: 0,
    right: 0,
    borderWidth: 1,
    borderRadius: 10,
    overflow: "hidden",
    zIndex: 20,
    elevation: 8,
  },
  dropdownFieldOpen: {
    zIndex: 20,
    elevation: 8,
  },
  dropdownOption: {
    cursor: "pointer",
    minHeight: 44,
    justifyContent: "center",
    alignItems: "flex-start",
    paddingHorizontal: 12,
  },
});
