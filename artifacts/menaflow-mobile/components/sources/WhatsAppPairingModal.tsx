import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  Share,
  StyleSheet,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import * as Haptics from "expo-haptics";
import {
  CairoText as Text,
  CairoTextInput,
} from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { useColors } from "@/hooks/useColors";
import { StepBadge } from "@/components/Ui";
import { getCountryCallingCode, type CountryCode } from "libphonenumber-js";

export type WhatsAppInputState = {
  phoneNumber: string;
  pairingCode?: string;
  qrCodeBase64?: string;
  showQrCode?: boolean;
  pairingStarted?: boolean;
};

const PAIRING_CODE_VISIBLE_SECONDS = 40;
const MAX_AUTOMATIC_CODE_REFRESHES = 2;

interface WhatsAppPairingModalProps {
  input: WhatsAppInputState | null;
  phoneCountry: CountryCode;
  isExistingConnection: boolean;
  busy: boolean;
  error?: string;
  pairingTimedOut: boolean;
  formattedInternationalPhone?: string;
  parsedCallingCode?: string;
  onChangeInput: (
    updater: (prev: WhatsAppInputState | null) => WhatsAppInputState | null,
  ) => void;
  onOpenCountryPicker: () => void;
  onSubmit: (requestNewCode?: boolean) => void;
  onCheckAgain: () => void;
  onClose: () => void;
}

export function WhatsAppPairingModal({
  input,
  phoneCountry,
  isExistingConnection,
  busy,
  error,
  pairingTimedOut,
  formattedInternationalPhone,
  parsedCallingCode,
  onChangeInput,
  onOpenCountryPicker,
  onSubmit,
  onCheckAgain,
  onClose,
}: WhatsAppPairingModalProps) {
  const colors = useColors();
  const { width, height, fontScale } = useWindowDimensions();
  const stacked = width < 380 || fontScale > 1.25;
  const body = React.useRef<React.ComponentRef<typeof ScrollView>>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  useEffect(() => {
    setCopiedCode(false);
    body.current?.scrollTo({ y: 0, animated: false });
  }, [input?.pairingCode, input?.qrCodeBase64]);

  useEffect(() => {
    if (!copiedCode) return;
    const timer = setTimeout(() => setCopiedCode(false), 2500);
    return () => clearTimeout(timer);
  }, [copiedCode]);

  // The provider replaces the numeric code 45 seconds after creating it, and
  // the old one stops working at that moment. Preparing the response uses up a
  // few of those seconds, so the countdown stops short of the full window:
  // a code shown as valid must still be accepted by WhatsApp. Track when the
  // displayed code was issued so the modal can show a countdown and request a
  // fresh code when it expires. That stops after a few codes: each request
  // replaces the provider session, and a modal left open would do it forever.
  const [codeIssuedAt, setCodeIssuedAt] = useState<number | null>(null);
  const [countdownNow, setCountdownNow] = useState(() => Date.now());
  const autoRefreshedForCode = React.useRef<string | null>(null);
  const [automaticRefreshes, setAutomaticRefreshes] = useState(0);
  const automaticRefreshAllowed =
    automaticRefreshes < MAX_AUTOMATIC_CODE_REFRESHES;

  useEffect(() => {
    if (input?.pairingCode) {
      setCodeIssuedAt(Date.now());
      setCountdownNow(Date.now());
    } else {
      setCodeIssuedAt(null);
      setAutomaticRefreshes(0);
    }
  }, [input?.pairingCode]);

  useEffect(() => {
    if (!codeIssuedAt) return;
    const timer = setInterval(() => setCountdownNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [codeIssuedAt]);

  const codeRemainingSeconds =
    codeIssuedAt && input?.pairingCode
      ? Math.max(
          0,
          PAIRING_CODE_VISIBLE_SECONDS -
            Math.floor((countdownNow - codeIssuedAt) / 1000),
        )
      : null;

  // Keep the latest submit/busy in a ref so the expiry grace timer below is
  // not reset by parent re-renders (inline callbacks change identity often).
  const latestSubmitRef = React.useRef({ onSubmit, busy });
  useEffect(() => {
    latestSubmitRef.current = { onSubmit, busy };
  });

  useEffect(() => {
    if (codeRemainingSeconds !== 0 || !input?.pairingCode) return;
    const code = input.pairingCode;
    if (!automaticRefreshAllowed) return;
    if (autoRefreshedForCode.current === code) return;
    // Grace window before auto-refreshing: the merchant may already have
    // entered the code successfully in WhatsApp while the confirmation poll
    // (3s interval + server state cache) has not landed yet. Refreshing at
    // the exact expiry second raced that success path — reopening this
    // modal over the success screen with a spurious error. Only request a
    // fresh code if the same code is still displayed after the grace window;
    // poll completion or cancellation clears the input and this timer.
    const timer = setTimeout(() => {
      if (autoRefreshedForCode.current === code) return;
      autoRefreshedForCode.current = code;
      if (!latestSubmitRef.current.busy) {
        setAutomaticRefreshes((count) => count + 1);
        latestSubmitRef.current.onSubmit(true);
      }
    }, 12_000);
    return () => clearTimeout(timer);
  }, [automaticRefreshAllowed, codeRemainingSeconds, input?.pairingCode]);

  if (!input) return null;

  const handleCopyPairingCode = async () => {
    const code = input.pairingCode?.trim();
    if (!code) return;
    if (Platform.OS === "web") {
      try {
        if (
          typeof navigator !== "undefined" &&
          navigator.clipboard?.writeText
        ) {
          await navigator.clipboard.writeText(code);
          setCopiedCode(true);
          return;
        }
      } catch {
        // Fallback below
      }
      if (typeof document !== "undefined") {
        const el = document.createElement("textarea");
        el.value = code;
        el.setAttribute("readonly", "");
        el.style.position = "absolute";
        el.style.left = "-9999px";
        document.body.appendChild(el);
        el.select();
        try {
          document.execCommand("copy");
          setCopiedCode(true);
        } finally {
          document.body.removeChild(el);
        }
      }
      return;
    }
    try {
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch {
      // Haptics optional
    }
    try {
      await Share.share({ message: code });
      setCopiedCode(true);
    } catch {
      // User dismissed share sheet
    }
  };

  return (
    <Modal
      visible={true}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={[
          styles.modalOverlay,
          {
            backgroundColor: colors.overlay,
            padding: height < 480 || stacked ? 12 : 24,
          },
        ]}
      >
        <View
          accessibilityViewIsModal
          style={[
            styles.whatsappDialog,
            { backgroundColor: colors.card, borderColor: colors.border },
          ]}
        >
          <ScrollView
            ref={body}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.dialogContent}
          >
            {!isExistingConnection ? (
              <StepBadge step={1} total={2} label="ربط الرقم" />
            ) : null}
            <Text style={[styles.dialogTitle, { color: colors.foreground }]}>
              {input.pairingCode || input.qrCodeBase64
                ? "تأكيد الربط"
                : isExistingConnection
                  ? "إعادة ربط واتساب"
                  : "ربط واتساب"}
            </Text>
            {input.pairingCode || input.qrCodeBase64 ? (
              <>
                <Text
                  style={[
                    styles.dialogDescription,
                    { color: colors.mutedForeground },
                  ]}
                >
                  {input.pairingCode
                    ? "من واتساب: الإعدادات ← الأجهزة المرتبطة ← ربط جهاز ← الربط برقم الهاتف."
                    : "من واتساب: الأجهزة المرتبطة ← ربط جهاز، ثم امسح الرمز."}
                </Text>
                {input.pairingCode ? (
                  <View style={styles.pairingCodeBox}>
                    <Text
                      selectable
                      style={[
                        styles.pairingCode,
                        {
                          color: colors.accentForeground,
                          backgroundColor: colors.accent,
                        },
                      ]}
                    >
                      {input.pairingCode}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={
                        copiedCode
                          ? "تم نسخ رمز الربط"
                          : Platform.OS === "web"
                            ? "نسخ رمز الربط"
                            : "مشاركة رمز الربط"
                      }
                      onPress={() => void handleCopyPairingCode()}
                      style={({ pressed }) => [
                        styles.copyCodeBtn,
                        {
                          backgroundColor: copiedCode
                            ? colors.primary
                            : colors.background,
                          borderColor: copiedCode
                            ? colors.primary
                            : colors.controlBorder,
                          opacity: pressed ? 0.84 : 1,
                        },
                      ]}
                    >
                      <Icon
                        name={copiedCode ? "check" : "copy"}
                        size={15}
                        color={
                          copiedCode ? colors.primaryForeground : colors.primary
                        }
                      />
                      <Text
                        style={[
                          styles.copyCodeLabel,
                          {
                            color: copiedCode
                              ? colors.primaryForeground
                              : colors.primary,
                          },
                        ]}
                      >
                        {copiedCode
                          ? "تم النسخ"
                          : Platform.OS === "web"
                            ? "نسخ الرمز"
                            : "نسخ / مشاركة الرمز"}
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
                {input.pairingCode ? (
                  <Text
                    style={[
                      styles.dialogDescription,
                      { color: colors.warning },
                    ]}
                  >
                    {
                      "تنبيه: رمز الربط صالح لمدة قصيرة فقط. أدخل في واتساب الرقم نفسه الظاهر أدناه ثم الصق الرمز فورًا — وأي رمز جديد تطلبه لاحقًا يُبطل هذا الرمز."
                    }
                  </Text>
                ) : null}
                {codeRemainingSeconds !== null ? (
                  <Text
                    style={[
                      styles.dialogDescription,
                      {
                        color:
                          codeRemainingSeconds <= 15
                            ? colors.warning
                            : colors.mutedForeground,
                      },
                    ]}
                  >
                    {codeRemainingSeconds > 0
                      ? `الرمز صالح لمدة ${codeRemainingSeconds} ثانية تقريبًا — الصقه الآن.`
                      : automaticRefreshAllowed
                        ? "انتهت صلاحية الرمز — نتحقق من تأكيد الربط، وسيُطلب رمز جديد تلقائيًا إن لزم."
                        : "انتهت صلاحية الرمز. اطلب رمزًا جديدًا عندما تكون جاهزًا لإدخاله في واتساب."}
                  </Text>
                ) : null}
                <Text
                  style={[
                    styles.pairingPhoneNumber,
                    { color: colors.mutedForeground },
                  ]}
                >
                  {`رقم واتساب: ${formattedInternationalPhone || input.phoneNumber}`}
                </Text>
                <Text
                  accessibilityLiveRegion="polite"
                  style={[
                    styles.connectionProgress,
                    {
                      color: pairingTimedOut ? colors.warning : colors.primary,
                    },
                  ]}
                >
                  {pairingTimedOut
                    ? "لم يصل تأكيد الربط بعد."
                    : "بانتظار التأكيد…"}
                </Text>
                {input.qrCodeBase64 ? (
                  <>
                    {input.pairingCode ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={
                          input.showQrCode
                            ? "إخفاء رمز QR"
                            : "عرض رمز QR كبديل لرمز الربط"
                        }
                        accessibilityState={{
                          expanded: Boolean(input.showQrCode),
                        }}
                        onPress={() =>
                          onChangeInput((current) =>
                            current
                              ? { ...current, showQrCode: !current.showQrCode }
                              : current,
                          )
                        }
                        style={styles.pairingRefresh}
                      >
                        <Text
                          style={[
                            styles.secondaryActionLabel,
                            { color: colors.primary },
                          ]}
                        >
                          {input.showQrCode
                            ? "إخفاء رمز QR"
                            : "تعذّر إدخال الرمز؟ استخدم رمز QR"}
                        </Text>
                      </Pressable>
                    ) : null}
                    {input.showQrCode ? (
                      <>
                        <Image
                          accessibilityLabel="رمز QR لربط واتساب"
                          source={{
                            uri: input.qrCodeBase64.startsWith("data:")
                              ? input.qrCodeBase64
                              : `data:image/png;base64,${input.qrCodeBase64}`,
                          }}
                          resizeMode="contain"
                          style={[
                            styles.pairingQr,
                            { backgroundColor: colors.qrSurface },
                          ]}
                        />
                      </>
                    ) : null}
                  </>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="تعديل رقم واتساب"
                  accessibilityState={{ disabled: busy }}
                  disabled={busy}
                  onPress={() => {
                    onChangeInput((current) =>
                      current
                        ? {
                            phoneNumber: current.phoneNumber,
                            // Closing from here must still cancel it.
                            pairingStarted: current.pairingStarted,
                          }
                        : current,
                    );
                  }}
                  style={[styles.pairingRefresh, { opacity: busy ? 0.6 : 1 }]}
                >
                  <Text
                    style={[
                      styles.secondaryActionLabel,
                      { color: colors.primary },
                    ]}
                  >
                    تعديل الرقم
                  </Text>
                </Pressable>
                {pairingTimedOut ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="التحقق من حالة ربط واتساب مجددًا"
                    accessibilityState={{ disabled: busy, busy }}
                    disabled={busy}
                    onPress={onCheckAgain}
                    style={[styles.pairingRefresh, { opacity: busy ? 0.6 : 1 }]}
                  >
                    <Text
                      style={[
                        styles.secondaryActionLabel,
                        { color: colors.primary },
                      ]}
                    >
                      {busy ? "جارٍ التحقق…" : "التحقق من حالة الربط مجددًا"}
                    </Text>
                  </Pressable>
                ) : null}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    busy
                      ? "جارٍ إصدار رمز ربط جديد"
                      : pairingTimedOut || input.pairingCode
                        ? "طلب رمز ربط جديد"
                        : "طلب رمز ربط عبر QR"
                  }
                  accessibilityState={{ disabled: busy, busy }}
                  disabled={busy}
                  onPress={() => {
                    setAutomaticRefreshes(0);
                    onSubmit(true);
                  }}
                  testID="whatsapp-pairing-code-submit"
                  style={[styles.pairingRefresh, { opacity: busy ? 0.6 : 1 }]}
                >
                  <Text
                    style={[
                      styles.secondaryActionLabel,
                      { color: colors.primary },
                    ]}
                  >
                    {busy
                      ? "جارٍ إصدار رمز جديد…"
                      : pairingTimedOut
                        ? "إصدار رمز جديد"
                        : input.pairingCode
                          ? "لم يعمل الرمز؟ اطلب رمزًا جديدًا"
                          : "تعذّر المسح؟ اطلب رمزًا جديدًا"}
                  </Text>
                </Pressable>
              </>
            ) : (
              <>
                <Text
                  style={[
                    styles.dialogDescription,
                    { color: colors.mutedForeground },
                  ]}
                >
                  {isExistingConnection
                    ? "أعد ربط الرقم الحالي أو أدخل رقمًا آخر."
                    : "اختر البلد وأدخل رقم واتساب."}
                </Text>
                <Text style={[styles.fieldLabel, { color: colors.foreground }]}>
                  رقم واتساب
                </Text>
                <View style={stacked ? { gap: 8 } : styles.phoneFieldRow}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`اختيار البلد، مفتاح الدولة +${getCountryCallingCode(phoneCountry)}`}
                    accessibilityState={{ disabled: busy }}
                    disabled={busy}
                    onPress={onOpenCountryPicker}
                    style={[
                      styles.countryCodeButton,
                      {
                        backgroundColor: colors.background,
                        borderColor: colors.controlBorder,
                      },
                    ]}
                  >
                    <Icon
                      name="globe"
                      size={15}
                      color={colors.mutedForeground}
                    />
                    <Text
                      style={[
                        styles.countryCodeLabel,
                        { color: colors.foreground },
                      ]}
                    >
                      +{getCountryCallingCode(phoneCountry)}
                    </Text>
                  </Pressable>
                  <CairoTextInput
                    accessibilityLabel="رقم هاتف واتساب"
                    testID="whatsapp-phone-input"
                    placeholder="اكتب رقم الهاتف"
                    placeholderTextColor={colors.mutedForeground}
                    value={input.phoneNumber ?? ""}
                    onChangeText={(phoneNumber) =>
                      onChangeInput((current) =>
                        current ? { ...current, phoneNumber } : current,
                      )
                    }
                    keyboardType="phone-pad"
                    autoCapitalize="none"
                    autoCorrect={false}
                    editable={!busy}
                    style={[
                      styles.dialogInput,
                      styles.phoneInput,
                      stacked ? { width: "100%" } : { flex: 1 },
                      {
                        backgroundColor: colors.background,
                        borderColor: colors.controlBorder,
                        color: colors.foreground,
                      },
                    ]}
                  />
                </View>
                <Text
                  style={[
                    styles.phoneNumberHint,
                    { color: colors.mutedForeground },
                  ]}
                >
                  {`الرقم المحلي فقط · ${parsedCallingCode || `+${getCountryCallingCode(phoneCountry)}`}`}
                </Text>
                <View
                  style={[
                    styles.existingNumberNote,
                    { backgroundColor: colors.accent },
                  ]}
                >
                  <Text
                    style={[
                      styles.existingNumberNoteText,
                      { color: colors.accentForeground },
                    ]}
                  >
                    يمكن ربط الرقم نفسه في عدة مساحات عمل. إذا كان مربوطًا بمساحة
                    أخرى في MenaFlow، سترتبط هذه المساحة تلقائيًا بنفس الجلسة دون
                    الحاجة لرمز جديد.
                  </Text>
                </View>
              </>
            )}
            {error ? (
              <Text
                accessibilityRole="alert"
                onLayout={() => body.current?.scrollToEnd({ animated: false })}
                style={[styles.dialogError, { color: colors.destructive }]}
              >
                {error}
              </Text>
            ) : null}
          </ScrollView>
          <View
            style={[styles.dialogActions, { borderTopColor: colors.border }]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                input.pairingCode
                  ? "إلغاء محاولة ربط واتساب"
                  : "إغلاق نافذة ربط واتساب"
              }
              accessibilityState={{ disabled: busy, busy }}
              disabled={busy}
              onPress={onClose}
              style={[
                styles.dialogButton,
                {
                  borderColor: colors.controlBorder,
                  backgroundColor: busy ? colors.disabled : "transparent",
                },
              ]}
            >
              <Text
                style={[
                  styles.dialogButtonLabel,
                  {
                    color: busy ? colors.disabledForeground : colors.foreground,
                  },
                ]}
              >
                {busy
                  ? "جارٍ التنفيذ…"
                  : input.pairingCode || input.qrCodeBase64
                    ? "إلغاء المحاولة"
                    : "إلغاء"}
              </Text>
            </Pressable>
            {!input.pairingCode && !input.qrCodeBase64 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="إرسال رمز ربط واتساب"
                accessibilityState={{ disabled: busy, busy }}
                disabled={busy}
                onPress={() => onSubmit(false)}
                testID="whatsapp-pairing-submit"
                style={[
                  styles.dialogButton,
                  {
                    backgroundColor: busy ? colors.disabled : colors.primary,
                    borderColor: busy ? colors.border : colors.primary,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.dialogButtonLabel,
                    {
                      color: busy
                        ? colors.disabledForeground
                        : colors.primaryForeground,
                    },
                  ]}
                >
                  {busy ? "جارٍ الإرسال…" : "إرسال الرمز"}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    // Web inherits `dir="rtl"` from the root document; RNW rejects this key.
    ...(Platform.OS === "web" ? {} : { direction: "rtl" as const }),
    justifyContent: "center",
    alignItems: "center",
  },
  whatsappDialog: {
    width: "100%",
    maxWidth: 440,
    maxHeight: "100%",
    flexShrink: 1,
    borderWidth: 1,
    borderRadius: 20,
    overflow: "hidden",
  },
  dialogContent: { gap: 12, padding: 20 },
  fieldLabel: { fontSize: 14, fontWeight: "700", textAlign: "right" },
  dialogTitle: { fontSize: 18, fontWeight: "800", textAlign: "right" },
  dialogDescription: { fontSize: 14, lineHeight: 21, textAlign: "right" },
  pairingCodeBox: {
    gap: 8,
  },
  pairingCode: {
    paddingVertical: 16,
    paddingHorizontal: 20,
    borderRadius: 14,
    textAlign: "center",
    writingDirection: "ltr",
    fontSize: 28,
    fontWeight: "800",
    letterSpacing: 3,
  },
  copyCodeBtn: {
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
  },
  copyCodeLabel: {
    fontSize: 14,
    fontWeight: "800",
  },
  pairingPhoneNumber: { fontSize: 13, lineHeight: 20, textAlign: "center" },
  pairingQr: {
    width: 220,
    height: 220,
    alignSelf: "center",
    borderRadius: 12,
  },
  pairingRefresh: {
    minHeight: 44,
    justifyContent: "center",
    alignSelf: "center",
    paddingVertical: 8,
  },
  connectionProgress: { fontSize: 14, fontWeight: "700", textAlign: "center" },
  phoneFieldRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  countryCodeButton: {
    minWidth: 92,
    minHeight: 48,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
  },
  countryCodeLabel: {
    fontSize: 14,
    fontWeight: "800",
    writingDirection: "ltr",
  },
  dialogInput: {
    minHeight: 48,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    textAlign: "right",
    fontSize: 15,
  },
  phoneInput: { minWidth: 0, textAlign: "right", writingDirection: "ltr" },
  phoneNumberHint: { fontSize: 13, lineHeight: 19, textAlign: "right" },
  existingNumberNote: {
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  existingNumberNoteText: { fontSize: 13, lineHeight: 19, textAlign: "right" },
  dialogError: { fontSize: 14, lineHeight: 20, textAlign: "right" },
  dialogActions: {
    flexDirection: "row",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: 1,
  },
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
  secondaryActionLabel: { fontSize: 13, fontWeight: "700" },
});
