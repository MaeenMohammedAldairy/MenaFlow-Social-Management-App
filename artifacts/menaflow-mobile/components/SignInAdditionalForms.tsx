import { PasswordVisibilityToggle } from "@/components/PasswordVisibilityToggle";
import React, { useState } from "react";
import {
  Pressable,
  StyleSheet,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
  View,
} from "react-native";
import { KeyRound, LockKeyhole, Mail, RefreshCw } from "lucide-react-native";
import {
  CairoText as Text,
  CairoTextInput as TextInput,
} from "@/components/CairoTypography";
import { authStyles } from "@/components/AuthFrame";
import { AuthAlert } from "@/components/AuthAlert";
import { useAuthTheme } from "@/hooks/useAuthTheme";
import {
  canSaveNewPassword,
  canSendResetCode,
  canVerifyCode,
} from "@/lib/auth-form-rules";
import type { ResetStep, SecondFactorStrategy } from "@/hooks/use-sign-in-flow";
import {
  resendButtonLabel,
  resendSecondsRemaining,
} from "@/lib/resend-cooldown";

type InputFocusProps = Pick<
  TextInputProps,
  "onFocus" | "onBlur" | "selectionColor"
>;

type SharedFormProps = {
  inputRowStyle: (field: string) => StyleProp<ViewStyle>;
  inputFocusProps: (field: string) => InputFocusProps;
  loading: boolean;
};

export function SecondFactorForm({
  signInStatus,
  availableFactors,
  secondFactorSentAt,
  secondFactor,
  verificationCode,
  setVerificationCode,
  selectSecondFactor,
  verifySecondFactor,
  resendSecondFactor,
  secondFactorLabel,
  inputRowStyle,
  inputFocusProps,
  loading,
}: SharedFormProps & {
  signInStatus: string;
  /** When the last code was sent; drives the resend cooldown. */
  secondFactorSentAt: number | null;
  availableFactors: Array<{
    strategy: SecondFactorStrategy;
    safeIdentifier?: string | null;
  }>;
  secondFactor: SecondFactorStrategy | null;
  verificationCode: string;
  setVerificationCode: (value: string) => void;
  selectSecondFactor: (strategy: SecondFactorStrategy) => void | Promise<void>;
  verifySecondFactor: () => void;
  resendSecondFactor: () => void | Promise<void>;
  secondFactorLabel: (strategy: SecondFactorStrategy) => string;
}) {
  const colors = useAuthTheme();
  const [clock, setClock] = useState(() => Date.now());
  const resendSeconds = resendSecondsRemaining(secondFactorSentAt, clock);
  React.useEffect(() => {
    if (resendSeconds <= 0) return;
    const timer = setTimeout(() => setClock(Date.now()), 1_000);
    return () => clearTimeout(timer);
  }, [resendSeconds]);

  return (
    <>
      <Text style={[authStyles.hint, { color: colors.mutedForeground }]}>
        {signInStatus === "needs_client_trust"
          ? "تحقق من هويتك لتأكيد تسجيل الدخول من هذا الجهاز."
          : "اختر وسيلة التحقق لإكمال تسجيل الدخول."}
      </Text>
      {availableFactors.map((factor) => (
        <Pressable
          key={factor.strategy}
          accessibilityRole="button"
          accessibilityState={{
            selected: secondFactor === factor.strategy,
            disabled: loading,
          }}
          onPress={() => void selectSecondFactor(factor.strategy)}
          disabled={loading}
          style={[
            authStyles.secondaryButton,
            {
              borderColor:
                secondFactor === factor.strategy
                  ? colors.primary
                  : colors.border,
              backgroundColor:
                secondFactor === factor.strategy ? colors.accent : colors.card,
              opacity: loading ? 0.55 : 1,
            },
          ]}
        >
          <Text style={[authStyles.secondaryText, { color: colors.primary }]}>
            {secondFactorLabel(factor.strategy)}
            {factor.strategy === "email_code" ||
            factor.strategy === "phone_code"
              ? ` (${factor.safeIdentifier})`
              : ""}
          </Text>
        </Pressable>
      ))}
      {availableFactors.length === 0 ? (
        <Text style={[authStyles.hint, { color: colors.mutedForeground }]}>
          لا توجد وسيلة تحقق إضافية مهيأة لهذا الحساب. تواصل مع الدعم أو استخدم
          طريقة تسجيل دخول أخرى.
        </Text>
      ) : null}
      {secondFactor ? (
        <>
          <Text style={[authStyles.label, { color: colors.foreground }]}>
            رمز التحقق
          </Text>
          <View style={inputRowStyle("second-factor")}>
            <Mail size={17} color={colors.mutedForeground} />
            <TextInput
              value={verificationCode}
              onChangeText={setVerificationCode}
              autoCapitalize="none"
              autoComplete="one-time-code"
              keyboardType="number-pad"
              textContentType="oneTimeCode"
              placeholder="أدخل الرمز"
              placeholderTextColor={colors.mutedForeground}
              style={[
                authStyles.input,
                authStyles.ltrInput,
                !verificationCode && { textAlign: "right" },
                { color: colors.foreground },
              ]}
              accessibilityLabel="رمز التحقق"
              {...inputFocusProps("second-factor")}
              onSubmitEditing={verifySecondFactor}
              returnKeyType="go"
            />
          </View>
          {(() => {
            const disabled = !canVerifyCode({
              code: verificationCode,
              loading,
            });
            return (
              <Pressable
                accessibilityRole="button"
                onPress={verifySecondFactor}
                disabled={disabled}
                style={[
                  authStyles.button,
                  {
                    backgroundColor: disabled
                      ? colors.disabled
                      : colors.primary,
                  },
                ]}
              >
                <Text
                  style={[
                    authStyles.buttonText,
                    {
                      color: disabled
                        ? colors.disabledForeground
                        : colors.primaryForeground,
                    },
                  ]}
                >
                  {loading ? "جارٍ التحقق…" : "تأكيد الرمز"}
                </Text>
              </Pressable>
            );
          })()}
          {secondFactor === "email_code" || secondFactor === "phone_code" ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{
                disabled: loading || resendSeconds > 0,
                busy: loading,
              }}
              accessibilityHint={
                resendSeconds > 0
                  ? "انتظر انتهاء العدّاد قبل طلب رمز آخر."
                  : undefined
              }
              onPress={() => void resendSecondFactor()}
              disabled={loading || resendSeconds > 0}
              style={styles.inlineLinkButton}
            >
              <Text
                style={[
                  authStyles.linkText,
                  {
                    color:
                      loading || resendSeconds > 0
                        ? colors.disabledForeground
                        : colors.primary,
                    textAlign: "center",
                  },
                ]}
              >
                {loading
                  ? "جارٍ إرسال الرمز…"
                  : resendButtonLabel(resendSeconds, "إعادة إرسال رمز التحقق")}
              </Text>
            </Pressable>
          ) : null}
        </>
      ) : null}
    </>
  );
}

export function PasswordResetForm({
  resetStep,
  emailAddress,
  setEmailAddress,
  verificationCode,
  setVerificationCode,
  newPassword,
  setNewPassword,
  showNewPassword,
  setShowNewPassword,
  leavePasswordReset,
  setErrorMessage,
  setSuccessMessage,
  successMessage,
  resetCodeSentAt,
  passwordMinLength,
  startPasswordReset,
  resendPasswordResetCode,
  verifyPasswordResetCode,
  finishPasswordReset,
  inputRowStyle,
  inputFocusProps,
  loading,
}: SharedFormProps & {
  resetStep: Exclude<ResetStep, null>;
  emailAddress: string;
  setEmailAddress: (value: string) => void;
  verificationCode: string;
  setVerificationCode: (value: string) => void;
  newPassword: string;
  setNewPassword: (value: string) => void;
  showNewPassword: boolean;
  setShowNewPassword: (
    value: boolean | ((current: boolean) => boolean),
  ) => void;
  /** Returns to the sign-in form and clears the reset step's local state. */
  leavePasswordReset: () => void;
  setErrorMessage: (message: string) => void;
  setSuccessMessage: (message: string) => void;
  /**
   * The neutral "if this address is registered…" confirmation the hook writes.
   *
   * It was produced on every reset path and never rendered: the screen only
   * showed `successMessage` on the second-factor step, and this form did not
   * take the prop — so a merchant tapped "إرسال رمز الاستعادة", landed on the
   * code step, and got no confirmation that a mail had been sent.
   */
  successMessage: string;
  /** When the reset code was last accepted for sending; drives the cooldown. */
  resetCodeSentAt: number | null;
  /**
   * The instance's minimum password length, from `resolveSignUpRequirements`.
   * The form used to hardcode 8, so an instance configured for more rejected a
   * password the UI had just accepted, with no hint about the real rule.
   */
  passwordMinLength: number;
  startPasswordReset: () => void;
  resendPasswordResetCode: () => void;
  verifyPasswordResetCode: () => void;
  finishPasswordReset: () => void;
}) {
  const colors = useAuthTheme();
  const [clock, setClock] = useState(() => Date.now());
  const resetResendSeconds = resendSecondsRemaining(resetCodeSentAt, clock);
  React.useEffect(() => {
    if (resetResendSeconds <= 0) return;
    const timer = setTimeout(() => setClock(Date.now()), 1_000);
    return () => clearTimeout(timer);
  }, [resetResendSeconds]);

  return (
    <>
      {successMessage ? (
        <AuthAlert message={successMessage} tone="success" />
      ) : null}
      {resetStep === "code" ? (
        <>
          <View
            style={[
              styles.resetInfo,
              { backgroundColor: colors.accent, borderColor: colors.border },
            ]}
          >
            <View style={[styles.resetIcon, { backgroundColor: colors.card }]}>
              <Mail size={20} color={colors.primary} />
            </View>
            <View style={styles.resetCopy}>
              <Text style={[styles.resetTitle, { color: colors.foreground }]}>
                تحقق من بريدك الإلكتروني
              </Text>
              <Text
                style={[
                  styles.resetDescription,
                  { color: colors.mutedForeground },
                ]}
              >
                إذا كان البريد مسجلاً، فسيصلك رمز لإكمال الاستعادة.
              </Text>
            </View>
          </View>
          <Text style={[authStyles.label, { color: colors.foreground }]}>
            رمز الاستعادة
          </Text>
          <View style={inputRowStyle("reset-code")}>
            <Mail size={17} color={colors.mutedForeground} />
            <TextInput
              value={verificationCode}
              onChangeText={setVerificationCode}
              autoCapitalize="none"
              autoComplete="one-time-code"
              keyboardType="number-pad"
              textContentType="oneTimeCode"
              placeholder="أدخل الرمز المرسل لبريدك"
              placeholderTextColor={colors.mutedForeground}
              style={[
                authStyles.input,
                authStyles.ltrInput,
                styles.resetCodeInput,
                { color: colors.foreground },
              ]}
              accessibilityLabel="رمز استعادة كلمة المرور"
              {...inputFocusProps("reset-code")}
              onSubmitEditing={() => void verifyPasswordResetCode()}
              returnKeyType="go"
            />
          </View>
          {(() => {
            const disabled = !canVerifyCode({
              code: verificationCode,
              loading,
            });
            return (
              <Pressable
                accessibilityRole="button"
                onPress={() => void verifyPasswordResetCode()}
                disabled={disabled}
                accessibilityState={{ disabled, busy: loading }}
                style={[
                  authStyles.button,
                  {
                    backgroundColor: disabled
                      ? colors.disabled
                      : colors.primary,
                  },
                ]}
              >
                <Text
                  style={[
                    authStyles.buttonText,
                    {
                      color: disabled
                        ? colors.disabledForeground
                        : colors.primaryForeground,
                    },
                  ]}
                >
                  {loading ? "جارٍ التحقق…" : "التحقق من الرمز"}
                </Text>
              </Pressable>
            );
          })()}
          {(() => {
            const cooling = resetResendSeconds > 0;
            const resendDisabled = loading || cooling;
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="إعادة إرسال رمز الاستعادة إلى البريد الإلكتروني"
                accessibilityState={{ disabled: resendDisabled, busy: loading }}
                accessibilityHint={
                  cooling ? "انتظر انتهاء العدّاد قبل طلب رمز آخر." : undefined
                }
                onPress={() => void resendPasswordResetCode()}
                disabled={resendDisabled}
                style={({ pressed }) => [
                  styles.resendButton,
                  {
                    backgroundColor: resendDisabled
                      ? colors.disabled
                      : colors.card,
                    borderColor: colors.controlBorder,
                    opacity: !resendDisabled && pressed ? 0.75 : 1,
                  },
                ]}
              >
                <RefreshCw
                  size={15}
                  color={
                    resendDisabled ? colors.disabledForeground : colors.primary
                  }
                />
                <Text
                  style={[
                    authStyles.secondaryText,
                    {
                      color: resendDisabled
                        ? colors.disabledForeground
                        : colors.primary,
                    },
                  ]}
                >
                  {loading
                    ? "جارٍ إرسال الرمز…"
                    : resendButtonLabel(
                        resetResendSeconds,
                        "إعادة إرسال رمز الاستعادة",
                      )}
                </Text>
              </Pressable>
            );
          })()}
        </>
      ) : resetStep === "new-password" ? (
        <>
          <Text style={[authStyles.label, { color: colors.foreground }]}>
            كلمة المرور الجديدة
          </Text>
          <View style={inputRowStyle("new-password")}>
            <LockKeyhole size={17} color={colors.mutedForeground} />
            <TextInput
              value={newPassword}
              onChangeText={setNewPassword}
              autoCapitalize="none"
              autoComplete="new-password"
              textContentType="newPassword"
              secureTextEntry={!showNewPassword}
              placeholder="أدخل كلمة مرور جديدة"
              placeholderTextColor={colors.mutedForeground}
              style={[
                authStyles.input,
                authStyles.ltrInput,
                !newPassword && { textAlign: "right" },
                { color: colors.foreground },
              ]}
              accessibilityLabel="كلمة المرور الجديدة"
              {...inputFocusProps("new-password")}
              returnKeyType="go"
              onSubmitEditing={() => {
                if (newPassword.length >= passwordMinLength && !loading) {
                  void finishPasswordReset();
                }
              }}
            />
            <PasswordVisibilityToggle
              visible={showNewPassword}
              onToggle={() => setShowNewPassword((visible) => !visible)}
              size={17}
            />
          </View>
          <Text style={[authStyles.hint, { color: colors.mutedForeground }]}>
            {`${passwordMinLength} أحرف على الأقل. اختر كلمة مرور لم تستخدمها في موقع آخر.`}
          </Text>
          {(() => {
            const disabled = !canSaveNewPassword({
              newPassword,
              minLength: passwordMinLength,
              loading,
            });
            return (
              <Pressable
                accessibilityRole="button"
                onPress={() => void finishPasswordReset()}
                disabled={disabled}
                accessibilityState={{ disabled, busy: loading }}
                style={[
                  authStyles.button,
                  {
                    backgroundColor: disabled
                      ? colors.disabled
                      : colors.primary,
                  },
                ]}
              >
                <Text
                  style={[
                    authStyles.buttonText,
                    {
                      color: disabled
                        ? colors.disabledForeground
                        : colors.primaryForeground,
                    },
                  ]}
                >
                  {loading ? "جارٍ الحفظ…" : "حفظ كلمة المرور"}
                </Text>
              </Pressable>
            );
          })()}
        </>
      ) : (
        <>
          <View
            style={[
              styles.resetInfo,
              { backgroundColor: colors.accent, borderColor: colors.border },
            ]}
          >
            <View style={[styles.resetIcon, { backgroundColor: colors.card }]}>
              <KeyRound size={20} color={colors.primary} />
            </View>
            <View style={styles.resetCopy}>
              <Text style={[styles.resetTitle, { color: colors.foreground }]}>
                استعادة آمنة
              </Text>
              <Text
                style={[
                  styles.resetDescription,
                  { color: colors.mutedForeground },
                ]}
              >
                أرسل رمز تحقق لإعادة تعيين كلمة المرور.
              </Text>
            </View>
          </View>
          <Text style={[authStyles.label, { color: colors.foreground }]}>
            البريد الإلكتروني
          </Text>
          <View style={inputRowStyle("reset-email")}>
            <Mail size={17} color={colors.mutedForeground} />
            <TextInput
              value={emailAddress}
              onChangeText={setEmailAddress}
              autoCapitalize="none"
              autoComplete="email"
              keyboardType="email-address"
              textContentType="emailAddress"
              placeholder="name@example.com"
              placeholderTextColor={colors.mutedForeground}
              style={[
                authStyles.input,
                authStyles.ltrInput,
                !emailAddress && { textAlign: "right" },
                { color: colors.foreground },
              ]}
              accessibilityLabel="البريد الإلكتروني"
              {...inputFocusProps("reset-email")}
              returnKeyType="go"
              onSubmitEditing={() => {
                if (emailAddress.trim() && !loading) void startPasswordReset();
              }}
            />
          </View>
          {(() => {
            const disabled = !canSendResetCode({
              email: emailAddress,
              loading,
            });
            return (
              <Pressable
                accessibilityRole="button"
                onPress={() => void startPasswordReset()}
                disabled={disabled}
                accessibilityState={{ disabled, busy: loading }}
                style={[
                  authStyles.button,
                  {
                    backgroundColor: disabled
                      ? colors.disabled
                      : colors.primary,
                  },
                ]}
              >
                <Text
                  style={[
                    authStyles.buttonText,
                    {
                      color: disabled
                        ? colors.disabledForeground
                        : colors.primaryForeground,
                    },
                  ]}
                >
                  {loading ? "جارٍ الإرسال…" : "إرسال رمز الاستعادة"}
                </Text>
              </Pressable>
            );
          })()}
        </>
      )}
      <Pressable
        accessibilityRole="button"
        disabled={loading}
        onPress={leavePasswordReset}
        style={styles.inlineLinkButton}
      >
        <Text
          style={[
            authStyles.linkText,
            { color: colors.primary, textAlign: "center" },
          ]}
        >
          العودة لتسجيل الدخول
        </Text>
      </Pressable>
    </>
  );
}

const styles = StyleSheet.create({
  inlineLinkButton: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  resetInfo: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 4,
  },
  resetIcon: {
    width: 42,
    height: 42,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  resetCopy: { flex: 1, gap: 2 },
  resetTitle: { fontSize: 14.5, fontWeight: "800", textAlign: "right" },
  resetDescription: { fontSize: 13.5, lineHeight: 20, textAlign: "right" },
  resetCodeInput: {
    fontSize: 20,
    fontWeight: "700",
    letterSpacing: 5,
    textAlign: "center",
  },
  resendButton: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
  },
});
