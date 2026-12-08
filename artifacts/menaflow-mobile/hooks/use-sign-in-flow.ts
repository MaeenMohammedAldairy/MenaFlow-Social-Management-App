import { useSignIn, useSSO } from "@clerk/expo";
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { Platform } from "react-native";
import { authStyles } from "@/components/AuthFrame";
import { useAuthTheme } from "@/hooks/useAuthTheme";
import { getAuthErrorMessage } from "@/lib/auth-error-message";
import { resolveNativeSsoOutcome } from "@/lib/oauth-flow";
import { canResendAt } from "@/lib/resend-cooldown";
import { canSignIn, canVerifyCode } from "@/lib/auth-form-rules";
import {
  requiresSecondFactor as statusNeedsSecondFactor,
  signInOutcome,
} from "@/lib/sign-in-outcome";

export type SecondFactorStrategy =
  "totp" | "backup_code" | "email_code" | "phone_code";
export type ResetStep = "email" | "code" | "new-password" | null;

const passwordResetRequestMessage =
  "إذا كان هذا البريد مسجلاً، فستصلك تعليمات استعادة كلمة المرور.";

function isUnknownIdentifier(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("errors" in error)) {
    return false;
  }
  const errors = error.errors;
  return (
    Array.isArray(errors) &&
    errors.some(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        "code" in item &&
        item.code === "form_identifier_not_found",
    )
  );
}

export function useSignInFlow() {
  const colors = useAuthTheme();
  const { signIn, fetchStatus } = useSignIn();
  const { startSSOFlow } = useSSO();
  const [emailAddress, setEmailAddress] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [verificationCode, setVerificationCode] = useState("");
  const [secondFactor, setSecondFactor] = useState<SecondFactorStrategy | null>(
    null,
  );
  const [resetStep, setResetStep] = useState<ResetStep>(null);
  const [newPassword, setNewPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [resetCodeSentAt, setResetCodeSentAt] = useState<number | null>(null);
  // When the last second-factor code was accepted for sending; drives the
  // resend cooldown so the button cannot be spammed into a rate-limit error.
  const [secondFactorSentAt, setSecondFactorSentAt] = useState<number | null>(
    null,
  );
  const [socialLoading, setSocialLoading] = useState<
    "google" | "facebook" | null
  >(null);
  const [focusedField, setFocusedField] = useState<string | null>(null);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const clearSocialLoading = () => setSocialLoading(null);
    window.addEventListener("pageshow", clearSocialLoading);
    return () => window.removeEventListener("pageshow", clearSocialLoading);
  }, []);

  const loading = fetchStatus === "fetching";
  const busy = loading || socialLoading !== null;
  const inputRowStyle = (field: string) => [
    authStyles.inputRow,
    {
      // `controlBorder` (3.39:1 light / 3.20:1 dark), not `border` (1.34:1 /
      // 1.44:1). Input outlines are non-text UI and need 3:1 under WCAG 1.4.11;
      // the rest of the app was migrated in the 2026-12-03 design review, the
      // auth screens were missed.
      borderColor:
        focusedField === field ? colors.primary : colors.controlBorder,
      backgroundColor: colors.inputSurface,
    },
    focusedField === field && authStyles.inputFocused,
  ];
  const inputFocusProps = (field: string) => ({
    onFocus: () => setFocusedField(field),
    onBlur: () =>
      setFocusedField((current) => (current === field ? null : current)),
    selectionColor: colors.primary,
  });
  const requiresSecondFactor = statusNeedsSecondFactor(signIn.status);
  const availableFactors = signIn.supportedSecondFactors.filter(
    (factor): factor is typeof factor & { strategy: SecondFactorStrategy } =>
      factor.strategy === "totp" ||
      factor.strategy === "backup_code" ||
      factor.strategy === "email_code" ||
      factor.strategy === "phone_code",
  );

  /**
   * Activates the session. Errors are returned, not thrown silently: a failed
   * `finalize` used to leave the user on a form that had already accepted the
   * credentials, with no message and nothing to retry.
   */
  const finalizeSignIn = async (): Promise<boolean> => {
    try {
      const { error } = await signIn.finalize({
        navigate: () => router.replace("/"),
      });
      if (error) {
        setErrorMessage(
          getAuthErrorMessage(
            error,
            "تم التحقق من بياناتك لكن تعذر فتح الجلسة. حاول تسجيل الدخول مرة أخرى.",
          ),
        );
        return false;
      }
      return true;
    } catch (error) {
      setErrorMessage(
        getAuthErrorMessage(
          error,
          "تم التحقق من بياناتك لكن تعذر فتح الجلسة. تحقق من اتصالك وحاول مجدداً.",
        ),
      );
      return false;
    }
  };

  const submit = async () => {
    // The return key on the password field calls this directly, so the guard
    // must live here: a disabled button alone does not stop Enter.
    if (!canSignIn({ email: emailAddress, password, busy })) return;
    setErrorMessage("");
    try {
      const { error } = await signIn.password({
        emailAddress: emailAddress.trim(),
        password,
      });
      if (error) {
        setErrorMessage(
          getAuthErrorMessage(
            error,
            "تعذر تسجيل الدخول. تحقق من البريد الإلكتروني وكلمة المرور.",
          ),
        );
        return;
      }
      // The decision table lives in lib/sign-in-outcome.ts, where every branch
      // has a test. `needs_new_password` in particular: Clerk returns it for a
      // breached or externally-reset password, and this path used to answer
      // with the generic failure, so the merchant retyped a dead password
      // forever.
      switch (signInOutcome(signIn.status).kind) {
        case "finalize":
          await finalizeSignIn();
          break;
        case "set-new-password":
          setNewPassword("");
          setShowNewPassword(false);
          setSuccessMessage("");
          setResetStep("new-password");
          break;
        case "second-factor":
          setVerificationCode("");
          setSecondFactor(null);
          break;
        case "error":
          setErrorMessage("تعذر إكمال تسجيل الدخول. حاول مرة أخرى.");
          break;
        default:
          break;
      }
    } catch (error) {
      setErrorMessage(
        getAuthErrorMessage(error, "تعذر تسجيل الدخول الآن. حاول مرة أخرى."),
      );
    }
  };

  const selectSecondFactor = async (strategy: SecondFactorStrategy) => {
    setErrorMessage("");
    setSuccessMessage("");
    setSecondFactor(strategy);
    setVerificationCode("");

    try {
      const result =
        strategy === "email_code"
          ? await signIn.mfa.sendEmailCode()
          : strategy === "phone_code"
            ? await signIn.mfa.sendPhoneCode()
            : { error: null };

      if (result.error) {
        setErrorMessage(
          getAuthErrorMessage(
            result.error,
            "تعذر إرسال رمز التحقق. حاول مرة أخرى.",
          ),
        );
      } else if (strategy === "email_code" || strategy === "phone_code") {
        setSecondFactorSentAt(Date.now());
      }
    } catch (error) {
      setErrorMessage(
        getAuthErrorMessage(
          error,
          "تعذر إرسال رمز التحقق. تحقق من اتصالك وحاول مجدداً.",
        ),
      );
    }
  };

  const resendSecondFactor = async () => {
    if (secondFactor !== "email_code" && secondFactor !== "phone_code") return;
    if (!canResendAt(secondFactorSentAt, Date.now())) return;
    setErrorMessage("");
    setSuccessMessage("");

    try {
      const result =
        secondFactor === "email_code"
          ? await signIn.mfa.sendEmailCode()
          : await signIn.mfa.sendPhoneCode();
      if (result.error) {
        setErrorMessage(
          getAuthErrorMessage(
            result.error,
            "تعذر إرسال رمز جديد. حاول مرة أخرى.",
          ),
        );
      } else {
        setSecondFactorSentAt(Date.now());
        setSuccessMessage("تم إرسال رمز تحقق جديد.");
      }
    } catch (error) {
      setErrorMessage(
        getAuthErrorMessage(
          error,
          "تعذر إرسال رمز جديد الآن. تحقق من اتصالك وحاول مجدداً.",
        ),
      );
    }
  };

  const restartSignIn = async () => {
    setErrorMessage("");
    setSuccessMessage("");

    try {
      const result = await signIn.reset();
      if (result.error) {
        setErrorMessage(
          getAuthErrorMessage(
            result.error,
            "تعذر بدء محاولة تسجيل دخول جديدة. حاول مرة أخرى.",
          ),
        );
        return;
      }
      setSecondFactor(null);
      setSecondFactorSentAt(null);
      setVerificationCode("");
      setPassword("");
    } catch (error) {
      setErrorMessage(
        getAuthErrorMessage(
          error,
          "تعذر بدء محاولة تسجيل دخول جديدة. تحقق من اتصالك وحاول مجدداً.",
        ),
      );
    }
  };

  const verifySecondFactor = async () => {
    if (!secondFactor || !canVerifyCode({ code: verificationCode, loading }))
      return;
    setErrorMessage("");
    setSuccessMessage("");

    try {
      const params = { code: verificationCode.trim() };
      const result =
        secondFactor === "totp"
          ? await signIn.mfa.verifyTOTP(params)
          : secondFactor === "backup_code"
            ? await signIn.mfa.verifyBackupCode(params)
            : secondFactor === "email_code"
              ? await signIn.mfa.verifyEmailCode(params)
              : await signIn.mfa.verifyPhoneCode(params);

      if (result.error) {
        setErrorMessage(
          getAuthErrorMessage(
            result.error,
            "رمز التحقق غير صحيح أو انتهت صلاحيته. تحقق منه أو اطلب رمزاً جديداً.",
          ),
        );
        return;
      }
      if (signIn.status === "complete") {
        await finalizeSignIn();
        return;
      }
      setErrorMessage("لم يكتمل التحقق. تأكد من الرمز ثم حاول مرة أخرى.");
    } catch (error) {
      setErrorMessage(
        getAuthErrorMessage(error, "تعذر التحقق من الرمز الآن. حاول مرة أخرى."),
      );
    }
  };

  /** Leaving the reset flow must not leave a cooldown running behind it. */
  const leavePasswordReset = () => {
    setResetStep(null);
    setResetCodeSentAt(null);
    setErrorMessage("");
    setSuccessMessage("");
  };

  const startPasswordReset = async () => {
    if (loading) return;
    if (!emailAddress.trim()) {
      setErrorMessage(
        "أدخل بريدك الإلكتروني أولاً لإرسال رمز إعادة تعيين كلمة المرور.",
      );
      return;
    }
    setErrorMessage("");
    setSuccessMessage("");
    try {
      const created = await signIn.create({ identifier: emailAddress.trim() });
      if (created.error) {
        if (isUnknownIdentifier(created.error)) {
          setVerificationCode("");
          setResetStep("code");
          setResetCodeSentAt(Date.now());
          setSuccessMessage(passwordResetRequestMessage);
          return;
        }
        setErrorMessage(
          getAuthErrorMessage(
            created.error,
            "تعذر بدء استعادة كلمة المرور. تحقق من البريد الإلكتروني.",
          ),
        );
        return;
      }
      const sent = await signIn.resetPasswordEmailCode.sendCode();
      if (sent.error) {
        if (isUnknownIdentifier(sent.error)) {
          setVerificationCode("");
          setResetStep("code");
          setResetCodeSentAt(Date.now());
          setSuccessMessage(passwordResetRequestMessage);
          return;
        }
        setErrorMessage(
          getAuthErrorMessage(
            sent.error,
            "تعذر إرسال رمز الاستعادة. حاول مرة أخرى.",
          ),
        );
        return;
      }
      setVerificationCode("");
      setResetStep("code");
      setResetCodeSentAt(Date.now());
      setSuccessMessage(passwordResetRequestMessage);
    } catch (error) {
      if (isUnknownIdentifier(error)) {
        setVerificationCode("");
        setResetStep("code");
        setResetCodeSentAt(Date.now());
        setSuccessMessage(passwordResetRequestMessage);
      } else {
        setErrorMessage(
          getAuthErrorMessage(
            error,
            "تعذر إرسال رمز الاستعادة الآن. تحقق من اتصالك وحاول مجدداً.",
          ),
        );
      }
    }
  };

  const resendPasswordResetCode = async () => {
    if (!canResendAt(resetCodeSentAt, Date.now())) return;
    setErrorMessage("");
    setSuccessMessage("");
    try {
      const result = await signIn.resetPasswordEmailCode.sendCode();
      if (result.error) {
        if (isUnknownIdentifier(result.error)) {
          setResetCodeSentAt(Date.now());
          setSuccessMessage(passwordResetRequestMessage);
        } else {
          setErrorMessage(
            getAuthErrorMessage(
              result.error,
              "تعذر إرسال رمز استعادة جديد. حاول مرة أخرى.",
            ),
          );
        }
      } else {
        setResetCodeSentAt(Date.now());
        setSuccessMessage(passwordResetRequestMessage);
      }
    } catch (error) {
      if (isUnknownIdentifier(error)) {
        setResetCodeSentAt(Date.now());
        setSuccessMessage(passwordResetRequestMessage);
      } else {
        setErrorMessage(
          getAuthErrorMessage(
            error,
            "تعذر إرسال رمز الاستعادة الآن. تحقق من اتصالك وحاول مجدداً.",
          ),
        );
      }
    }
  };

  const verifyPasswordResetCode = async () => {
    if (!canVerifyCode({ code: verificationCode, loading })) return;
    setErrorMessage("");
    setSuccessMessage("");
    try {
      const result = await signIn.resetPasswordEmailCode.verifyCode({
        code: verificationCode.trim(),
      });
      if (result.error) {
        setErrorMessage(
          "تعذر تأكيد الرمز. تحقق منه أو اطلب رمزاً جديداً ثم حاول مرة أخرى.",
        );
        return;
      }
      if (signIn.status === "needs_new_password") {
        setErrorMessage("");
        setResetStep("new-password");
      } else {
        setErrorMessage(
          "تعذر التحقق من الرمز. اطلب رمزاً جديداً وحاول مرة أخرى.",
        );
      }
    } catch {
      setErrorMessage(
        "تعذر تأكيد الرمز. تحقق منه أو اطلب رمزاً جديداً ثم حاول مرة أخرى.",
      );
    }
  };

  const finishPasswordReset = async () => {
    if (!newPassword || loading) return;
    setErrorMessage("");
    setSuccessMessage("");
    try {
      const result = await signIn.resetPasswordEmailCode.submitPassword({
        password: newPassword,
      });
      if (result.error) {
        setErrorMessage(
          isUnknownIdentifier(result.error)
            ? "تعذر إكمال استعادة كلمة المرور. راجع البيانات وحاول مرة أخرى."
            : getAuthErrorMessage(
                result.error,
                "تعذر إكمال استعادة كلمة المرور. راجع البيانات وحاول مرة أخرى.",
              ),
        );
        return;
      }
      if (signIn.status === "complete") {
        await finalizeSignIn();
      } else {
        setErrorMessage(
          "تم تحديث كلمة المرور، لكن تعذر إكمال تسجيل الدخول. ارجع وسجّل الدخول مجدداً.",
        );
      }
    } catch (error) {
      setErrorMessage(
        isUnknownIdentifier(error)
          ? "تعذر إكمال استعادة كلمة المرور. راجع البيانات وحاول مرة أخرى."
          : getAuthErrorMessage(
              error,
              "تعذر إكمال استعادة كلمة المرور. راجع البيانات وحاول مرة أخرى.",
            ),
      );
    }
  };

  const signInWithProvider = async (
    strategy: "oauth_google" | "oauth_facebook",
  ) => {
    setErrorMessage("");
    setSuccessMessage("");
    const provider = strategy === "oauth_google" ? "google" : "facebook";
    setSocialLoading(provider);

    if (Platform.OS === "web" && typeof window !== "undefined") {
      try {
        const origin = window.location.origin;
        const { error } = await signIn.sso({
          strategy,
          redirectUrl: `${origin}/`,
          redirectCallbackUrl: `${origin}/sso-callback`,
        });
        if (error) {
          setErrorMessage(
            getAuthErrorMessage(
              error,
              "تعذر تسجيل الدخول عبر مزود الخدمة. تحقق من اتصالك وحاول مرة أخرى.",
            ),
          );
          setSocialLoading(null);
          return;
        }
        if (signIn.status === "complete") {
          await finalizeSignIn();
          setSocialLoading(null);
        }
      } catch (error) {
        setErrorMessage(
          getAuthErrorMessage(
            error,
            "تعذر تسجيل الدخول عبر مزود الخدمة. تحقق من اتصالك وحاول مرة أخرى.",
          ),
        );
        setSocialLoading(null);
      }
      return;
    }

    try {
      const ssoResult = await startSSOFlow({ strategy });
      const outcome = await resolveNativeSsoOutcome(ssoResult, {
        navigateToApp: () => router.replace("/"),
        navigateToSignUp: () => router.replace("/(auth)/sign-up"),
      });
      if (outcome.kind === "not_ready") {
        setErrorMessage(
          "خدمة تسجيل الدخول لم تجهز بعد. انتظر لحظة ثم حاول مجدداً.",
        );
      } else if (outcome.kind === "needs_second_factor") {
        setVerificationCode("");
        setSecondFactor(null);
      } else if (outcome.kind === "needs_new_password") {
        setResetStep("new-password");
      } else if (outcome.kind === "incomplete") {
        setErrorMessage(
          "تعذر إكمال تسجيل الدخول عبر مزود الخدمة. حاول مرة أخرى.",
        );
      }
    } catch (error) {
      setErrorMessage(
        getAuthErrorMessage(
          error,
          "تعذر تسجيل الدخول عبر مزود الخدمة. تحقق من اتصالك وحاول مرة أخرى.",
        ),
      );
    } finally {
      setSocialLoading(null);
    }
  };

  const secondFactorLabel = (strategy: SecondFactorStrategy) => {
    switch (strategy) {
      case "totp":
        return "تطبيق المصادقة";
      case "backup_code":
        return "رمز احتياطي";
      case "email_code":
        return "رمز عبر البريد الإلكتروني";
      case "phone_code":
        return "رمز عبر الهاتف";
    }
  };

  const title = requiresSecondFactor
    ? "تحقق من هويتك"
    : resetStep
      ? resetStep === "new-password"
        ? "كلمة مرور جديدة"
        : "استعادة كلمة المرور"
      : "مرحبًا بعودتك";
  const subtitle = requiresSecondFactor
    ? "أكمل خطوة التحقق الإضافية للمتابعة."
    : resetStep
      ? ""
      : "سجل الدخول إلى حسابك لمتابعة الإدارة بكل سهولة";

  return {
    signIn,
    emailAddress,
    setEmailAddress,
    password,
    setPassword,
    showPassword,
    setShowPassword,
    verificationCode,
    setVerificationCode,
    secondFactor,
    resetStep,
    setResetStep,
    resetCodeSentAt,
    secondFactorSentAt,
    newPassword,
    setNewPassword,
    showNewPassword,
    setShowNewPassword,
    errorMessage,
    setErrorMessage,
    successMessage,
    setSuccessMessage,
    socialLoading,
    focusedField,
    setFocusedField,
    loading,
    busy,
    inputRowStyle,
    inputFocusProps,
    requiresSecondFactor,
    availableFactors,
    submit,
    selectSecondFactor,
    resendSecondFactor,
    restartSignIn,
    verifySecondFactor,
    startPasswordReset,
    leavePasswordReset,
    resendPasswordResetCode,
    verifyPasswordResetCode,
    finishPasswordReset,
    signInWithProvider,
    secondFactorLabel,
    title,
    subtitle,
  };
}
