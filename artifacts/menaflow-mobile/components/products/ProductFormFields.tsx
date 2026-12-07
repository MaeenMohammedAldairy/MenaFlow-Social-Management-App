import React, { useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import {
  CairoText as Text,
  CairoTextInput,
} from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { useColors } from "@/hooks/useColors";

function FieldMessage({
  error,
  hint,
}: {
  error?: string | null;
  hint?: string;
}) {
  const colors = useColors();
  if (error) {
    return (
      <Text
        accessibilityRole="alert"
        style={[styles.message, { color: colors.destructive }]}
      >
        {error}
      </Text>
    );
  }
  if (hint) {
    return (
      <Text style={[styles.message, { color: colors.mutedForeground }]}>
        {hint}
      </Text>
    );
  }
  return null;
}

export function Field({
  label,
  value,
  onChangeText,
  multiline = false,
  required = false,
  keyboardType = "default",
  autoCapitalize = "sentences",
  writingDirection = "rtl",
  error,
  hint,
  disabled = false,
  maxLength,
  placeholder,
  inputRef,
  onFocus,
  onBlur,
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  multiline?: boolean;
  required?: boolean;
  keyboardType?: "default" | "decimal-pad" | "number-pad";
  autoCapitalize?: "none" | "sentences" | "words" | "characters";
  writingDirection?: "ltr" | "rtl";
  error?: string | null;
  hint?: string;
  disabled?: boolean;
  maxLength?: number;
  placeholder?: string;
  inputRef?: React.Ref<React.ComponentRef<typeof CairoTextInput>>;
  onFocus?: () => void;
  onBlur?: () => void;
}) {
  const colors = useColors();
  return (
    <View style={styles.field}>
      <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
        {label}
        {required ? " *" : ""}
      </Text>
      <CairoTextInput
        ref={inputRef}
        accessibilityLabel={label}
        accessibilityState={{ disabled }}
        value={value}
        onChangeText={onChangeText}
        onFocus={onFocus}
        onBlur={onBlur}
        multiline={multiline}
        editable={!disabled}
        keyboardType={keyboardType}
        autoCapitalize={autoCapitalize}
        maxLength={maxLength ?? (multiline ? 3000 : 200)}
        placeholder={placeholder}
        placeholderTextColor={colors.mutedForeground}
        textAlign={writingDirection === "rtl" ? "right" : "left"}
        textAlignVertical={multiline ? "top" : "center"}
        style={[
          styles.input,
          multiline && styles.multiline,
          {
            color: disabled ? colors.mutedForeground : colors.foreground,
            backgroundColor: disabled ? colors.secondary : colors.background,
            borderColor: error ? colors.destructive : colors.controlBorder,
            writingDirection,
          },
        ]}
      />
      <FieldMessage error={error} hint={hint} />
    </View>
  );
}

export function ChoiceField({
  label,
  options,
  value,
  onSelect,
  error,
  hint,
  disabled = false,
}: {
  label: string;
  options: Array<{ value: string; label: string; disabled?: boolean }>;
  value: string;
  onSelect: (value: string) => void;
  error?: string | null;
  hint?: string;
  disabled?: boolean;
}) {
  const colors = useColors();
  return (
    <View style={styles.field}>
      <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
        {label}
      </Text>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={label}
        style={styles.choices}
      >
        {options.map((option) => {
          const selected = option.value === value;
          const optionDisabled = disabled || Boolean(option.disabled);
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityLabel={option.label}
              accessibilityState={{
                checked: selected,
                disabled: optionDisabled,
              }}
              disabled={optionDisabled}
              onPress={() => onSelect(option.value)}
              style={({ pressed }) => [
                styles.choice,
                {
                  backgroundColor: selected
                    ? colors.primary
                    : colors.background,
                  borderColor: error
                    ? colors.destructive
                    : colors.controlBorder,
                  opacity: optionDisabled ? 0.55 : pressed ? 0.82 : 1,
                },
              ]}
            >
              <Text
                style={{
                  color: selected
                    ? colors.primaryForeground
                    : colors.foreground,
                }}
              >
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <FieldMessage error={error} hint={hint} />
    </View>
  );
}

export function DropdownField({
  label,
  options,
  value,
  onSelect,
  error,
  hint,
  disabled = false,
  placeholder = "اختر العملة",
  onOpenChange,
}: {
  label: string;
  options: Array<{ value: string; label: string }>;
  value: string;
  onSelect: (value: string) => void;
  error?: string | null;
  hint?: string;
  disabled?: boolean;
  placeholder?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const selectedLabel =
    options.find((option) => option.value === value)?.label ?? placeholder;

  const toggleOpen = () => {
    if (disabled) return;
    setOpen((current) => {
      const next = !current;
      onOpenChange?.(next);
      return next;
    });
  };

  return (
    <View style={[styles.field, open && styles.dropdownFieldOpen]}>
      <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
        {label}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${selectedLabel}`}
        accessibilityState={{ expanded: open, disabled }}
        disabled={disabled}
        onPress={toggleOpen}
        style={({ pressed }) => [
          styles.dropdownButton,
          {
            backgroundColor: disabled ? colors.secondary : colors.background,
            borderColor: error ? colors.destructive : colors.controlBorder,
            opacity: disabled ? 0.6 : pressed ? 0.82 : 1,
          },
        ]}
      >
        <Icon
          name="chevron-left"
          size={17}
          color={colors.mutedForeground}
          style={{ transform: [{ rotate: open ? "90deg" : "-90deg" }] }}
        />
        <Text
          style={{
            color: disabled ? colors.mutedForeground : colors.foreground,
          }}
        >
          {selectedLabel}
        </Text>
      </Pressable>
      {open ? (
        <View
          style={[
            styles.dropdownOptions,
            {
              backgroundColor: colors.card,
              borderColor: colors.controlBorder,
            },
          ]}
        >
          <ScrollView
            accessibilityRole="radiogroup"
            accessibilityLabel={label}
            nestedScrollEnabled
            keyboardShouldPersistTaps="handled"
          >
            {options.map((option) => (
              <Pressable
                key={option.value}
                accessibilityRole="radio"
                accessibilityLabel={option.label}
                accessibilityState={{ checked: option.value === value }}
                onPress={() => {
                  onSelect(option.value);
                  setOpen(false);
                  onOpenChange?.(false);
                }}
                style={({ pressed }) => [
                  styles.dropdownOption,
                  option.value === value && {
                    backgroundColor: colors.accent,
                  },
                  pressed && { backgroundColor: colors.secondary },
                ]}
              >
                <Text style={{ color: colors.foreground }}>{option.label}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}
      <FieldMessage error={error} hint={hint} />
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: 6 },
  fieldLabel: { fontSize: 14, fontWeight: "600", textAlign: "right" },
  message: { fontSize: 12, lineHeight: 18, textAlign: "right" },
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
    maxHeight: 264,
    borderWidth: 1,
    borderRadius: 10,
    overflow: "hidden",
    zIndex: 30,
    elevation: 12,
  },
  dropdownFieldOpen: {
    zIndex: 30,
    elevation: 12,
  },
  dropdownOption: {
    cursor: "pointer",
    minHeight: 44,
    justifyContent: "center",
    alignItems: "flex-start",
    paddingHorizontal: 12,
  },
});
