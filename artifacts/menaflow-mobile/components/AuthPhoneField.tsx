import React, { useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Phone } from "lucide-react-native";
import { getCountryCallingCode, type CountryCode } from "libphonenumber-js";
import {
  CairoText as Text,
  CairoTextInput as TextInput,
} from "@/components/CairoTypography";
import { CountryPickerModal } from "@/components/sources/CountryPickerModal";
import { useAuthTheme } from "@/hooks/useAuthTheme";
import { authStyles } from "@/components/AuthFrame";
import { parseWhatsAppPhoneNumber } from "@/lib/whatsapp-phone";

/**
 * The phone field on the auth screens.
 *
 * It used to be a bare `TextInput` with a `+9677XXXXXXXX` placeholder: the
 * merchant had to know to type a country code, the default (`967`, Yemen) was
 * wrong for every Saudi merchant, and whatever they typed went to Clerk raw, so
 * `0561234567` and `٠٥٦١٢٣٤٥٦٧` both failed validation with no explanation.
 *
 * This wraps the country picker the app already ships and normalises to E.164
 * via `parseWhatsAppPhoneNumber` (already tested, already handles Arabic-Indic
 * digits and `00` prefixes). Nothing is invented: the number is only rewritten
 * into a form Clerk and the WhatsApp flow both read.
 */
export function AuthPhoneField({
  value,
  onChangeText,
  country,
  onChangeCountry,
  focused,
  setFocused,
  field = "phone",
  label = "رقم الهاتف",
  /** Set by the parent when the submit button was pressed with a bad number. */
  errorText,
}: {
  value: string;
  onChangeText: (value: string) => void;
  country: CountryCode;
  onChangeCountry: (country: CountryCode) => void;
  focused: boolean;
  setFocused: (focused: boolean) => void;
  field?: string;
  label?: string;
  errorText?: string;
}) {
  const theme = useAuthTheme();
  const [pickerOpen, setPickerOpen] = useState(false);

  const parsed = useMemo(
    () => parseWhatsAppPhoneNumber(value, country),
    [value, country],
  );
  const callingCode = getCountryCallingCode(country);
  const showError = Boolean(errorText);

  return (
    <>
      <Text style={[authStyles.label, { color: theme.foreground }]}>
        {label}
      </Text>
      <View
        style={[
          authStyles.inputRow,
          {
            borderColor: showError
              ? theme.destructive
              : focused
                ? theme.primary
                : theme.controlBorder,
            backgroundColor: theme.inputSurface,
          },
          focused && authStyles.inputFocused,
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`دولة الرقم: ${country} (+${callingCode}). اضغط للتغيير.`}
          onPress={() => setPickerOpen(true)}
          style={styles.countryButton}
          testID={`${field}-country`}
        >
          <Text style={[styles.countryCode, { color: theme.foreground }]}>
            {`+${callingCode}`}
          </Text>
          <Text style={[styles.countryChevron, { color: theme.icon }]}>▾</Text>
        </Pressable>
        <View
          style={[styles.divider, { backgroundColor: theme.controlBorder }]}
        />
        <TextInput
          value={value}
          onChangeText={onChangeText}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          keyboardType="phone-pad"
          textContentType="telephoneNumber"
          autoComplete="tel"
          placeholder={callingCode === "967" ? "77X XXX XXX" : "56 123 4567"}
          returnKeyType="done"
          placeholderTextColor={theme.mutedForeground}
          style={[
            authStyles.input,
            authStyles.ltrInput,
            !value && { textAlign: "right" },
            { color: theme.foreground },
          ]}
          accessibilityLabel={label}
          accessibilityHint="أدخل الرقم دون مفتاح الدولة؛ مفتاح الدولة ظاهر على اليسار."
          testID={field}
        />
      </View>
      {showError ? (
        <Text
          style={[authStyles.hint, { color: theme.destructive }]}
          accessibilityRole="alert"
        >
          {errorText}
        </Text>
      ) : value.trim() && parsed ? (
        // Showing what will actually be sent ends the guessing about country
        // codes without making the merchant read a spec.
        <Text style={[authStyles.hint, { color: theme.mutedForeground }]}>
          {`سيُسجَّل الرقم بصيغة دولية: ${parsed.number}`}
        </Text>
      ) : (
        <Text style={[authStyles.hint, { color: theme.mutedForeground }]}>
          {`أدخل الرقم دون مفتاح الدولة، مثال: ${callingCode === "967" ? "77X XXX XXX" : "56 123 4567"}`}
        </Text>
      )}
      <CountryPickerModal
        visible={pickerOpen}
        selectedCountry={country}
        onSelectCountry={(next) => {
          onChangeCountry(next);
          setPickerOpen(false);
        }}
        onClose={() => setPickerOpen(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  countryButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 2,
  },
  countryCode: { fontSize: 15, fontWeight: "800" },
  countryChevron: { fontSize: 12, fontWeight: "700" },
  divider: {
    width: StyleSheet.hairlineWidth,
    alignSelf: "stretch",
    marginVertical: 8,
  },
});
