import { PasswordVisibilityToggle } from "@/components/PasswordVisibilityToggle";
import { useClerk, useSignUp, useSSO } from "@clerk/expo";
import { AuthAlert } from "@/components/AuthAlert";
import { AuthPhoneField } from "@/components/AuthPhoneField";
import type { CountryCode } from "libphonenumber-js";
import { deviceCountry, parseWhatsAppPhoneNumber } from "@/lib/whatsapp-phone";
import { Link, router } from "expo-router";
import React, { useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import {
  ArrowLeft,
  Check,
  LockKeyhole,
  Mail,
  Phone,
  UserRound,
} from "lucide-react-native";
import {
  CairoText as Text,
  CairoTextInput as TextInput,
} from "@/components/CairoTypography";
import { AuthFrame, authStyles } from "@/components/AuthFrame";
import { GoogleLogo } from "@/components/GoogleLogo";
import { SocialPlatformIcon } from "@/components/SocialPlatformIcon";
import { useAuthTheme } from "@/hooks/useAuthTheme";
import {
  canCompleteSocialSignUp,
  canCreateAccount,
  canVerifyCode,
  isPasswordTooShort,
} from "@/lib/auth-form-rules";
import { getAuthErrorMessage } from "@/lib/auth-error-message";
import {
  isOAuthSignUpMissingRequirements,
  resolveNativeSsoOutcome,
  suggestUsernameFromProfile,
} from "@/lib/oauth-flow";
import {
  buildPasswordSignUpParams,
  type ClerkEnvironmentLike,
  resolveSignUpRequirements,
  validateClerkUsername,
} from "@/lib/sign-up-requirements";
import {
  nameFieldError,
  resolveSignUpIdentityMode,
  signUpNameCopy,
} from "@/lib/signup-identity";
import {
  RESEND_COOLDOWN_MS,
  canResendAt,
  resendButtonLabel,
  resendSecondsRemaining,
} from "@/lib/resend-cooldown";

export default function SignUpScreen() {
  const theme = useAuthTheme();
  const clerk = useClerk();
  const { signUp, fetchStatus } = useSignUp();
  const { startSSOFlow } = useSSO();
  const [username, setUsername] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [phoneCountry, setPhoneCountry] = useState<CountryCode>(
    () => deviceCountry,
  );
  const [phoneError, setPhoneError] = useState("");
  const [emailAddress, setEmailAddress] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [code, setCode] = useState("");
  const [verificationSent, setVerificationSent] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [isResendingCode, setIsResendingCode] = useState(false);
  // Set only after a send Clerk accepted: an error must not start a cooldown.
  const [codeSentAt, setCodeSentAt] = useState<number | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  const [socialLoading, setSocialLoading] = useState<
    "google" | "facebook" | null
  >(null);
  const [focusedField, setFocusedField] = useState<string | null>(null);
  // Return-key chaining: name → e-mail → password → confirmation → submit.
  // `returnKeyType` promised the next step without moving focus to it.
  const emailInputRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const passwordInputRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const confirmPasswordInputRef =
    useRef<React.ComponentRef<typeof TextInput>>(null);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const clearSocialLoading = () => setSocialLoading(null);
    window.addEventListener("pageshow", clearSocialLoading);
    return () => window.removeEventListener("pageshow", clearSocialLoading);
  }, []);

  // Re-render once a second only while a resend cooldown is running, so the
  // button's countdown is honest and then stops costing renders.
  const resendSecondsLeft = resendSecondsRemaining(codeSentAt, clock);
  useEffect(() => {
    if (resendSecondsLeft <= 0) return;
    const timer = setTimeout(() => setClock(Date.now()), 1_000);
    return () => clearTimeout(timer);
  }, [resendSecondsLeft]);

  const loading = fetchStatus === "fetching";
  const busy = loading || socialLoading !== null;
  const clerkEnvironment = (
    clerk as unknown as { environment?: ClerkEnvironmentLike | null }
  ).environment;
  const requirements = resolveSignUpRequirements(clerkEnvironment, signUp);
  // The name is a display name unless the instance *requires* a username; see
  // lib/signup-identity.ts. `usernameEnabled` alone never makes it an identifier.
  const identityMode = resolveSignUpIdentityMode(requirements.usernameRequired);
  const nameLimits = {
    minLength: requirements.usernameMinLength,
    maxLength: requirements.usernameMaxLength,
  };
  const nameCopy = signUpNameCopy(identityMode, nameLimits);
  const nameError = nameFieldError(identityMode, username, nameLimits);
  const oauthIncomplete =
    !verificationSent && isOAuthSignUpMissingRequirements(signUp);
  const missingFields = signUp.missingFields ?? [];
  const oauthNeedsUsername = missingFields.includes("username");
  const oauthNeedsFirstName = missingFields.includes("first_name");
  const oauthNeedsLastName = missingFields.includes("last_name");
  const oauthNeedsPhone = missingFields.includes("phone_number");
  const oauthNeedsPassword = missingFields.includes("password");
  const oauthNeedsLegal =
    missingFields.includes("legal_accepted") || !signUp.legalAcceptedAt;

  useEffect(() => {
    if (!oauthIncomplete) return;
    const suggested = suggestUsernameFromProfile({
      username: signUp.username,
      emailAddress: signUp.emailAddress,
      firstName: signUp.firstName,
      lastName: signUp.lastName,
    });
    if (suggested) {
      setUsername((current) =>
        current.trim().length > 0 ? current : suggested,
      );
    }
    if (signUp.firstName) {
      setFirstName((current) =>
        current.trim().length > 0 ? current : (signUp.firstName ?? ""),
      );
    }
    if (signUp.lastName) {
      setLastName((current) =>
        current.trim().length > 0 ? current : (signUp.lastName ?? ""),
      );
    }
  }, [
    oauthIncomplete,
    signUp.emailAddress,
    signUp.firstName,
    signUp.lastName,
    signUp.username,
  ]);

  const passwordMismatch =
    confirmPassword.length > 0 && password !== confirmPassword;
  // Shown only while a too-short password is being typed; the button is
  // disabled until the length is met, so the reason must be visible here.
  const passwordTooShort = isPasswordTooShort(
    password,
    requirements.passwordMinLength,
  );
  const passwordLengthHint = `كلمة المرور يجب أن تكون ${requirements.passwordMinLength} أحرف على الأقل.`;
  const canCreate = canCreateAccount({
    username,
    nameError,
    email: emailAddress,
    phoneRequired: requirements.phoneNumberRequired,
    phone: phoneNumber,
    password,
    confirmPassword,
    minPasswordLength: requirements.passwordMinLength,
    acceptedTerms,
    busy,
  });
  const canCompleteOAuth = canCompleteSocialSignUp({
    needs: {
      username: oauthNeedsUsername,
      firstName: oauthNeedsFirstName,
      lastName: oauthNeedsLastName,
      phone: oauthNeedsPhone,
      password: oauthNeedsPassword,
      legal: oauthNeedsLegal,
    },
    username,
    firstName,
    lastName,
    phone: phoneNumber,
    password,
    confirmPassword,
    minPasswordLength: requirements.passwordMinLength,
    acceptedTerms,
    busy,
  });

  // `theme.controlBorder`, not `theme.border`: see the note in
  // use-sign-in-flow.ts — 3.39:1 vs 1.34:1 for a non-text control outline.
  const inputRowStyle = (field: string, borderColor = theme.controlBorder) => [
    authStyles.inputRow,
    {
      borderColor: focusedField === field ? theme.primary : borderColor,
      backgroundColor: theme.inputSurface,
    },
    focusedField === field && authStyles.inputFocused,
  ];
  const inputFocusProps = (field: string) => ({
    onFocus: () => setFocusedField(field),
    onBlur: () =>
      setFocusedField((current) => (current === field ? null : current)),
    selectionColor: theme.primary,
  });

  /**
   * Activates the session once Clerk reports the sign-up complete.
   *
   * Only called when the e-mail is already verified. The `finalize` error used
   * to be discarded, so a failed activation left the merchant on the code
   * screen — code accepted — with no message and no way forward.
   */
  const finalizeVerifiedSignUp = async (): Promise<void> => {
    if (signUp.status !== "complete") {
      setVerificationSent(false);
      setErrorMessage(
        "تم تأكيد البريد الإلكتروني. يرجى استكمال البيانات المتبقية لإتمام الحساب.",
      );
      return;
    }

    try {
      const { error } = await signUp.finalize({
        navigate: () => router.replace("/"),
      });
      if (error) {
        setErrorMessage(
          getAuthErrorMessage(
            error,
            "تم تأكيد بريدك لكن تعذر فتح الجلسة. سجّل الدخول بحسابك الجديد للمتابعة.",
          ),
        );
      }
    } catch (error) {
      setErrorMessage(
        getAuthErrorMessage(
          error,
          "تم تأكيد بريدك لكن تعذر فتح الجلسة. تحقق من اتصالك ثم سجّل الدخول.",
        ),
      );
    }
  };

  /** True when Clerk already verified the e-mail, so the form must stop. */
  /**
   * The number as Clerk should receive it, or `null` when the field is empty.
   *
   * `parseWhatsAppPhoneNumber` already reads Arabic-Indic digits, `00`
   * prefixes, and local numbers against the picker's country, so the E.164
   * string it returns is what the rest of the product stores for WhatsApp too.
   * Typing the number without a country code — the only thing the old
   * `+9677XXXXXXXX` placeholder allowed — used to reach Clerk raw and fail.
   */
  const resolvedPhoneNumber = (): string | null => {
    const typed = phoneNumber.trim();
    if (!typed) return null;
    const parsed = parseWhatsAppPhoneNumber(typed, phoneCountry);
    return parsed ? parsed.number : typed;
  };

  /** Sets `phoneError`; returns `true` when the number is usable. */
  const validatePhoneNumber = (): boolean => {
    const typed = phoneNumber.trim();
    if (!typed) {
      setPhoneError("");
      return true;
    }
    const parsed = parseWhatsAppPhoneNumber(typed, phoneCountry);
    if (!parsed) {
      setPhoneError(
        "تعذر قراءة هذا الرقم. تحقق من عدد الأرقام أو غيّر مفتاح الدولة.",
      );
      return false;
    }
    setPhoneError("");
    return true;
  };

  const emailAlreadyVerified = () =>
    signUp.verifications.emailAddress.status === "verified";

  const startSignUp = async () => {
    setErrorMessage("");
    if (password !== confirmPassword) {
      setErrorMessage("كلمتا المرور غير متطابقتين.");
      return;
    }
    if (!acceptedTerms) {
      setErrorMessage("يرجى الموافقة على الشروط وسياسة الخصوصية للمتابعة.");
      return;
    }
    const built = buildPasswordSignUpParams({
      emailAddress,
      password,
      usernameOrName: username,
      firstName,
      lastName,
      // E.164, not the raw keystrokes: see `resolvedPhoneNumber`.
      phoneNumber: resolvedPhoneNumber() ?? "",
      requirements,
    });
    if (!validatePhoneNumber()) {
      setErrorMessage("");
      return;
    }
    if (built.validationError || !built.params) {
      setErrorMessage(
        built.validationError ??
          "يرجى مراجعة البيانات المطلوبة والمحاولة مرة أخرى.",
      );
      return;
    }
    try {
      const { error } = await signUp.password(built.params);
      if (error) {
        setErrorMessage(
          getAuthErrorMessage(
            error,
            "تعذر إنشاء الحساب. تحقق من البيانات وحاول مرة أخرى.",
          ),
        );
        return;
      }
      if (emailAlreadyVerified()) {
        await finalizeVerifiedSignUp();
        return;
      }
      const sent = await signUp.verifications.sendEmailCode();
      if (sent.error) {
        // The account now exists but no code went out. Showing the creation
        // form again (the old behaviour) offered only "إنشاء حساب" against an
        // already-created sign-up; entering the verify step instead keeps
        // "إرسال رمز جديد" one tap away, which is the only action that helps.
        setVerificationSent(true);
        setCodeSentAt(null);
        setErrorMessage(
          getAuthErrorMessage(
            sent.error,
            "تم إنشاء الحساب، لكن تعذر إرسال رمز التحقق. اضغط «إرسال رمز جديد» للمحاولة.",
          ),
        );
        return;
      }
      setCodeSentAt(Date.now());
      setClock(Date.now());
      setVerificationSent(true);
    } catch (error) {
      setErrorMessage(
        getAuthErrorMessage(
          error,
          "تعذر إنشاء الحساب الآن. تحقق من اتصالك وحاول مجدداً.",
        ),
      );
    }
  };

  const completeOAuthSignUp = async () => {
    setErrorMessage("");
    if (oauthNeedsLegal && !acceptedTerms) {
      setErrorMessage("يرجى الموافقة على الشروط وسياسة الخصوصية للمتابعة.");
      return;
    }
    if (oauthNeedsUsername) {
      const usernameError = validateClerkUsername(
        username,
        requirements.usernameMinLength,
        requirements.usernameMaxLength,
      );
      if (usernameError) {
        setErrorMessage(usernameError);
        return;
      }
    }
    if (oauthNeedsPassword && password !== confirmPassword) {
      setErrorMessage("كلمتا المرور غير متطابقتين.");
      return;
    }

    try {
      const trimmedUsername = username.trim();
      const { error } = await signUp.update({
        ...(requirements.clerkLegalConsentEnabled
          ? { legalAccepted: true }
          : {}),
        ...(oauthNeedsUsername ? { username: trimmedUsername } : {}),
        ...(oauthNeedsFirstName ? { firstName: firstName.trim() } : {}),
        ...(oauthNeedsLastName ? { lastName: lastName.trim() } : {}),
        ...(oauthNeedsPhone
          ? { phoneNumber: resolvedPhoneNumber() ?? "" }
          : {}),
        ...(trimmedUsername
          ? { unsafeMetadata: { displayName: trimmedUsername } }
          : {}),
      });
      if (error) {
        setErrorMessage(
          getAuthErrorMessage(
            error,
            "تعذر إكمال بيانات الحساب. راجع الحقول المطلوبة وحاول مرة أخرى.",
          ),
        );
        return;
      }

      if (oauthNeedsPassword) {
        const pwResult = await signUp.password({
          password,
          ...(signUp.emailAddress ? { emailAddress: signUp.emailAddress } : {}),
          ...(oauthNeedsUsername && trimmedUsername
            ? { username: trimmedUsername }
            : {}),
          ...(requirements.clerkLegalConsentEnabled
            ? { legalAccepted: true }
            : {}),
        });
        if (pwResult.error) {
          setErrorMessage(
            getAuthErrorMessage(
              pwResult.error,
              "تعذر حفظ كلمة المرور. اختر كلمة مرور أقوى وحاول مجدداً.",
            ),
          );
          return;
        }
      }

      if (signUp.status === "complete") {
        const finalized = await signUp.finalize({
          navigate: () => router.replace("/"),
        });
        if (finalized.error) {
          setErrorMessage(
            getAuthErrorMessage(
              finalized.error,
              "تعذر تفعيل الجلسة الجديدة. حاول مرة أخرى.",
            ),
          );
        }
        return;
      }

      setErrorMessage(
        "لا تزال هناك متطلبات إضافية لإكمال الحساب. راجع البيانات وحاول مرة أخرى.",
      );
    } catch (error) {
      setErrorMessage(
        getAuthErrorMessage(
          error,
          "تعذر إكمال الحساب الآن. تحقق من اتصالك وحاول مجدداً.",
        ),
      );
    }
  };

  const cancelOAuthSignUp = async () => {
    setErrorMessage("");
    setSuccessMessage("");
    try {
      await signUp.reset();
      setUsername("");
      setFirstName("");
      setLastName("");
      setPhoneNumber("");
      setPassword("");
      setConfirmPassword("");
    } catch (error) {
      setErrorMessage(
        getAuthErrorMessage(error, "تعذر إعادة تعيين المحاولة الحالية."),
      );
    }
  };

  const signUpWithProvider = async (
    strategy: "oauth_google" | "oauth_facebook",
  ) => {
    setErrorMessage("");
    setSuccessMessage("");
    const provider = strategy === "oauth_google" ? "google" : "facebook";
    setSocialLoading(provider);

    if (Platform.OS === "web" && typeof window !== "undefined") {
      try {
        const origin = window.location.origin;
        const { error } = await signUp.sso({
          strategy,
          redirectUrl: `${origin}/`,
          redirectCallbackUrl: `${origin}/sso-callback`,
          ...(acceptedTerms && requirements.clerkLegalConsentEnabled
            ? { legalAccepted: true }
            : {}),
          ...(username.trim()
            ? { unsafeMetadata: { displayName: username.trim() } }
            : {}),
        });
        if (error) {
          setErrorMessage(
            getAuthErrorMessage(
              error,
              "تعذر المتابعة عبر مزود الخدمة. تحقق من اتصالك وحاول مرة أخرى.",
            ),
          );
          setSocialLoading(null);
          return;
        }
        if (signUp.status === "complete") {
          await signUp.finalize({ navigate: () => router.replace("/") });
          setSocialLoading(null);
        }
      } catch (error) {
        setErrorMessage(
          getAuthErrorMessage(
            error,
            "تعذر المتابعة عبر مزود الخدمة. تحقق من اتصالك وحاول مرة أخرى.",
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
        navigateToSignUp: () => {},
        navigateToSignIn: () => router.replace("/(auth)/sign-in"),
      });
      if (outcome.kind === "not_ready") {
        setErrorMessage(
          "خدمة إنشاء الحساب لم تجهز بعد. انتظر لحظة ثم حاول مجدداً.",
        );
      } else if (outcome.kind === "incomplete") {
        setErrorMessage(
          "تعذر إكمال إنشاء الحساب عبر مزود الخدمة. حاول مرة أخرى.",
        );
      }
    } catch (error) {
      setErrorMessage(
        getAuthErrorMessage(
          error,
          "تعذر المتابعة عبر مزود الخدمة. تحقق من اتصالك وحاول مرة أخرى.",
        ),
      );
    } finally {
      setSocialLoading(null);
    }
  };

  const verifyCode = async () => {
    // Also reached from the return key, which ignores the disabled button.
    if (!canVerifyCode({ code, loading })) return;
    setErrorMessage("");
    try {
      if (emailAlreadyVerified()) {
        await finalizeVerifiedSignUp();
        return;
      }
      const { error } = await signUp.verifications.verifyEmailCode({
        code: code.trim(),
      });
      if (error) {
        setErrorMessage(
          getAuthErrorMessage(
            error,
            "رمز التحقق غير صحيح أو انتهت صلاحيته. تحقق منه أو اطلب رمزاً جديداً.",
          ),
        );
        return;
      }
      if (emailAlreadyVerified()) {
        await finalizeVerifiedSignUp();
        return;
      }
      setErrorMessage(
        "لم يتم تأكيد البريد الإلكتروني بعد. تحقق من الرمز ثم حاول مرة أخرى.",
      );
    } catch (error) {
      setErrorMessage(
        getAuthErrorMessage(
          error,
          "تعذر تأكيد البريد الآن. تحقق من اتصالك وحاول مجدداً.",
        ),
      );
    }
  };

  const resendCode = async () => {
    if (loading || isResendingCode) return;
    if (!canResendAt(codeSentAt, Date.now())) return;
    setErrorMessage("");
    setSuccessMessage("");
    setIsResendingCode(true);
    try {
      if (emailAlreadyVerified()) {
        await finalizeVerifiedSignUp();
        return;
      }
      const result = await signUp.verifications.sendEmailCode();
      if (result.error) {
        setErrorMessage(
          getAuthErrorMessage(
            result.error,
            "تعذر إرسال رمز جديد. حاول مرة أخرى بعد قليل.",
          ),
        );
      } else {
        setCodeSentAt(Date.now());
        setClock(Date.now());
        setSuccessMessage("تم إرسال رمز تحقق جديد إلى بريدك الإلكتروني.");
      }
    } catch (error) {
      setErrorMessage(
        getAuthErrorMessage(
          error,
          "تعذر إرسال رمز جديد الآن. تحقق من اتصالك وحاول مجدداً.",
        ),
      );
    } finally {
      setIsResendingCode(false);
    }
  };

  const termsCheckboxRow = (
    <View style={styles.termsRow}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel="الموافقة على الشروط والأحكام وسياسة الخصوصية"
        accessibilityState={{ checked: acceptedTerms }}
        onPress={() => setAcceptedTerms((accepted) => !accepted)}
        style={styles.checkboxButton}
        hitSlop={12}
      >
        <View
          style={[
            styles.checkbox,
            {
              borderColor: acceptedTerms ? theme.primary : theme.controlBorder,
              backgroundColor: acceptedTerms
                ? theme.primary
                : theme.inputSurface,
            },
          ]}
        >
          {acceptedTerms ? (
            <Check size={12} color={theme.primaryForeground} strokeWidth={3} />
          ) : null}
        </View>
      </Pressable>
      <Text style={[styles.termsText, { color: theme.mutedForeground }]}>
        أوافق على{" "}
        <Text
          accessibilityRole="link"
          accessibilityLabel="قراءة الشروط والأحكام"
          onPress={() => router.push("/legal/terms")}
          style={[styles.legalLink, { color: theme.link }]}
        >
          الشروط والأحكام
        </Text>
        {" و"}
        <Text
          accessibilityRole="link"
          accessibilityLabel="قراءة سياسة الخصوصية"
          onPress={() => router.push("/legal/privacy")}
          style={[styles.legalLink, { color: theme.link }]}
        >
          سياسة الخصوصية
        </Text>
        {" و"}
        <Text
          accessibilityRole="link"
          accessibilityLabel="قراءة سياسة حذف البيانات"
          onPress={() => router.push("/legal/data-deletion")}
          style={[styles.legalLink, { color: theme.link }]}
        >
          سياسة حذف البيانات
        </Text>
      </Text>
    </View>
  );

  return (
    <AuthFrame
      mode="sign-up"
      title={
        verificationSent
          ? "تأكيد البريد الإلكتروني"
          : oauthIncomplete
            ? "إكمال بيانات الحساب"
            : "إنشاء حساب جديد"
      }
      subtitle={
        verificationSent
          ? "أرسلنا رمز التحقق إلى البريد التالي."
          : oauthIncomplete
            ? "تم التحقق من حسابك بنجاح. أكمل البيانات المتبقية للمتابعة."
            : "ابدأ رحلتك نحو إدارة وسائل التواصل الاجتماعي بذكاء واحترافية"
      }
    >
      <View style={[authStyles.card, styles.panel]}>
        {verificationSent ? (
          <>
            <View
              style={[
                styles.emailNotice,
                {
                  backgroundColor: theme.primarySoft,
                  borderColor: theme.border,
                },
              ]}
            >
              <View style={[styles.emailIcon, { backgroundColor: theme.card }]}>
                <Mail size={18} color={theme.primary} />
              </View>
              <View style={styles.emailCopy}>
                <Text
                  style={[
                    styles.emailCaption,
                    { color: theme.mutedForeground },
                  ]}
                >
                  رمز التفعيل مرسل إلى
                </Text>
                <Text
                  style={[styles.emailAddress, { color: theme.foreground }]}
                >
                  {emailAddress.trim()}
                </Text>
              </View>
            </View>
            <Text style={[authStyles.label, { color: theme.foreground }]}>
              رمز التحقق
            </Text>
            <View style={inputRowStyle("verification-code")}>
              <Mail size={18} color={theme.icon} />
              <TextInput
                value={code}
                onChangeText={setCode}
                autoCapitalize="none"
                autoComplete="one-time-code"
                keyboardType="number-pad"
                textContentType="oneTimeCode"
                placeholder="أدخل الرمز المرسل إلى بريدك"
                placeholderTextColor={theme.mutedForeground}
                style={[
                  authStyles.input,
                  authStyles.ltrInput,
                  !code && { textAlign: "right" },
                  { color: theme.foreground },
                ]}
                accessibilityLabel="رمز التحقق"
                {...inputFocusProps("verification-code")}
                onSubmitEditing={verifyCode}
                returnKeyType="go"
              />
            </View>
            {errorMessage ? <AuthAlert message={errorMessage} /> : null}

            {(() => {
              const verifyDisabled = !canVerifyCode({ code, loading });
              const verifyFg = verifyDisabled
                ? theme.disabledForeground
                : theme.primaryForeground;
              return (
                <Pressable
                  accessibilityRole="button"
                  testID="sign-up-verify-code"
                  onPress={verifyCode}
                  disabled={verifyDisabled}
                  style={[
                    authStyles.button,
                    {
                      backgroundColor: verifyDisabled
                        ? theme.disabled
                        : theme.primary,
                    },
                  ]}
                >
                  <Text style={[authStyles.buttonText, { color: verifyFg }]}>
                    {loading ? "جارٍ التحقق…" : "تأكيد البريد"}
                  </Text>
                  <ArrowLeft size={18} color={verifyFg} />
                </Pressable>
              );
            })()}
            {(() => {
              // `loading` is Clerk's own fetch status and covers the verify
              // call too; the resend-specific flag covers the send. Counting
              // down is not "disabled" — it is a wait the merchant can see.
              const cooling = resendSecondsLeft > 0;
              const resendDisabled = loading || isResendingCode || cooling;
              const resendLabel = loading
                ? "جارٍ التحقق…"
                : isResendingCode
                  ? "جارٍ إرسال الرمز…"
                  : resendButtonLabel(resendSecondsLeft);
              return (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{
                    disabled: resendDisabled,
                    busy: loading || isResendingCode,
                  }}
                  accessibilityHint={
                    cooling
                      ? "انتظر انتهاء العدّاد قبل طلب رمز آخر."
                      : "أرسل رمز تحقق جديداً إلى البريد نفسه."
                  }
                  onPress={() => void resendCode()}
                  disabled={resendDisabled}
                  style={[
                    authStyles.secondaryButton,
                    {
                      borderColor: theme.border,
                      backgroundColor: resendDisabled
                        ? theme.disabled
                        : theme.card,
                    },
                  ]}
                >
                  <Mail
                    size={16}
                    color={
                      resendDisabled ? theme.disabledForeground : theme.primary
                    }
                  />
                  <Text
                    style={[
                      authStyles.secondaryText,
                      {
                        color: resendDisabled
                          ? theme.disabledForeground
                          : theme.primary,
                      },
                    ]}
                  >
                    {resendLabel}
                  </Text>
                </Pressable>
              );
            })()}
            {successMessage ? (
              <Text
                accessibilityRole="alert"
                accessibilityLiveRegion="polite"
                style={[
                  authStyles.hint,
                  { color: theme.primary, textAlign: "center" },
                ]}
              >
                {successMessage}
              </Text>
            ) : null}
            <Text
              style={[
                authStyles.hint,
                { color: theme.mutedForeground, textAlign: "center" },
              ]}
            >
              لم يصلك الرمز؟ تحقق من مجلد البريد غير الهام ثم أعد الإرسال.
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="تعديل البريد الإلكتروني والعودة لبيانات الحساب"
              accessibilityHint="استخدمه إذا أخطأت في كتابة البريد؛ سيعيدك إلى نموذج التسجيل مع الحفاظ على بياناتك."
              disabled={loading || isResendingCode}
              onPress={() => {
                // A typo in the address used to be a dead end: the only exits
                // were "resend to the same wrong address" or abandon the whole
                // sign-up. Going back keeps every field, so correcting the
                // e-mail is one edit, not a restart.
                setCode("");
                setErrorMessage("");
                setSuccessMessage("");
                setCodeSentAt(null);
                setVerificationSent(false);
              }}
              style={styles.footerLinkButton}
            >
              <Text
                style={[
                  styles.footerLink,
                  { color: theme.link, textAlign: "center" },
                ]}
              >
                أخطأت في البريد؟ عدّل العنوان
              </Text>
            </Pressable>
          </>
        ) : oauthIncomplete ? (
          <>
            {signUp.emailAddress ? (
              <View
                style={[
                  styles.emailNotice,
                  {
                    backgroundColor: theme.primarySoft,
                    borderColor: theme.border,
                  },
                ]}
              >
                <View
                  style={[styles.emailIcon, { backgroundColor: theme.card }]}
                >
                  <Mail size={18} color={theme.primary} />
                </View>
                <View style={styles.emailCopy}>
                  <Text
                    style={[
                      styles.emailCaption,
                      { color: theme.mutedForeground },
                    ]}
                  >
                    الحساب الموثق
                  </Text>
                  <Text
                    style={[styles.emailAddress, { color: theme.foreground }]}
                  >
                    {signUp.emailAddress}
                  </Text>
                </View>
              </View>
            ) : null}

            {oauthNeedsUsername ? (
              <>
                <Text style={[authStyles.label, { color: theme.foreground }]}>
                  اسم المستخدم
                </Text>
                <View style={inputRowStyle("oauth-username")}>
                  <UserRound size={18} color={theme.icon} />
                  <TextInput
                    value={username}
                    onChangeText={setUsername}
                    autoCapitalize="none"
                    autoComplete="username"
                    textContentType="username"
                    placeholder="اختر اسم مستخدم باللغة الإنجليزية"
                    placeholderTextColor={theme.mutedForeground}
                    style={[
                      authStyles.input,
                      authStyles.ltrInput,
                      !username && { textAlign: "right" },
                      { color: theme.foreground },
                    ]}
                    accessibilityLabel="اسم المستخدم"
                    {...inputFocusProps("oauth-username")}
                    onSubmitEditing={() => {
                      if (canCompleteOAuth) void completeOAuthSignUp();
                    }}
                    returnKeyType="go"
                  />
                </View>
                <Text
                  style={[authStyles.hint, { color: theme.mutedForeground }]}
                >
                  يمكنك تعديل اسم المستخدم المقترح أو المتابعة به مباشرة.
                </Text>
              </>
            ) : null}

            {oauthNeedsFirstName ? (
              <>
                <Text style={[authStyles.label, { color: theme.foreground }]}>
                  الاسم الأول
                </Text>
                <View style={inputRowStyle("oauth-first-name")}>
                  <UserRound size={18} color={theme.icon} />
                  <TextInput
                    value={firstName}
                    onChangeText={setFirstName}
                    placeholder="أدخل الاسم الأول"
                    placeholderTextColor={theme.mutedForeground}
                    style={[authStyles.input, { color: theme.foreground }]}
                    accessibilityLabel="الاسم الأول"
                    {...inputFocusProps("oauth-first-name")}
                  />
                </View>
              </>
            ) : null}

            {oauthNeedsLastName ? (
              <>
                <Text style={[authStyles.label, { color: theme.foreground }]}>
                  اسم العائلة
                </Text>
                <View style={inputRowStyle("oauth-last-name")}>
                  <UserRound size={18} color={theme.icon} />
                  <TextInput
                    value={lastName}
                    onChangeText={setLastName}
                    placeholder="أدخل اسم العائلة"
                    placeholderTextColor={theme.mutedForeground}
                    style={[authStyles.input, { color: theme.foreground }]}
                    accessibilityLabel="اسم العائلة"
                    {...inputFocusProps("oauth-last-name")}
                  />
                </View>
              </>
            ) : null}

            {oauthNeedsPhone ? (
              <AuthPhoneField
                value={phoneNumber}
                onChangeText={(next) => {
                  setPhoneNumber(next);
                  if (phoneError) setPhoneError("");
                }}
                country={phoneCountry}
                onChangeCountry={(next) => {
                  setPhoneCountry(next);
                  setPhoneError("");
                }}
                focused={focusedField === "oauth-phone"}
                setFocused={(active) =>
                  setFocusedField(active ? "oauth-phone" : null)
                }
                field="oauth-phone"
                errorText={phoneError}
              />
            ) : null}

            {oauthNeedsPassword ? (
              <>
                <Text style={[authStyles.label, { color: theme.foreground }]}>
                  كلمة المرور
                </Text>
                <View style={inputRowStyle("oauth-password")}>
                  <LockKeyhole size={18} color={theme.icon} />
                  <TextInput
                    value={password}
                    onChangeText={setPassword}
                    autoCapitalize="none"
                    autoComplete="new-password"
                    textContentType="newPassword"
                    secureTextEntry={!showPassword}
                    placeholder="أدخل كلمة المرور"
                    placeholderTextColor={theme.mutedForeground}
                    style={[
                      authStyles.input,
                      authStyles.ltrInput,
                      !password && { textAlign: "right" },
                      { color: theme.foreground },
                    ]}
                    accessibilityLabel="كلمة المرور"
                    {...inputFocusProps("oauth-password")}
                    ref={passwordInputRef}
                    returnKeyType="next"
                    submitBehavior="submit"
                    onSubmitEditing={() =>
                      confirmPasswordInputRef.current?.focus()
                    }
                  />
                  <PasswordVisibilityToggle
                    visible={showPassword}
                    onToggle={() => setShowPassword((visible) => !visible)}
                    size={18}
                  />
                </View>
                {passwordTooShort ? (
                  <Text
                    accessibilityLiveRegion="polite"
                    style={[authStyles.hint, { color: theme.mutedForeground }]}
                  >
                    {passwordLengthHint}
                  </Text>
                ) : null}
                <Text style={[authStyles.label, { color: theme.foreground }]}>
                  إعادة إدخال كلمة المرور
                </Text>
                <View
                  style={[
                    ...inputRowStyle(
                      "oauth-confirm-password",
                      passwordMismatch
                        ? theme.destructive
                        : theme.controlBorder,
                    ),
                  ]}
                >
                  <LockKeyhole size={18} color={theme.icon} />
                  <TextInput
                    value={confirmPassword}
                    onChangeText={setConfirmPassword}
                    autoCapitalize="none"
                    autoComplete="new-password"
                    textContentType="newPassword"
                    secureTextEntry={!showConfirmPassword}
                    placeholder="أعد إدخال كلمة المرور"
                    placeholderTextColor={theme.mutedForeground}
                    style={[
                      authStyles.input,
                      authStyles.ltrInput,
                      !confirmPassword && { textAlign: "right" },
                      { color: theme.foreground },
                    ]}
                    accessibilityLabel="إعادة إدخال كلمة المرور"
                    {...inputFocusProps("oauth-confirm-password")}
                    ref={confirmPasswordInputRef}
                    onSubmitEditing={() => {
                      if (canCompleteOAuth) void completeOAuthSignUp();
                    }}
                    returnKeyType="go"
                  />
                  <PasswordVisibilityToggle
                    visible={showConfirmPassword}
                    onToggle={() =>
                      setShowConfirmPassword((visible) => !visible)
                    }
                    size={18}
                  />
                </View>
                {passwordMismatch ? (
                  <Text style={[authStyles.hint, { color: theme.destructive }]}>
                    كلمتا المرور غير متطابقتين.
                  </Text>
                ) : null}
              </>
            ) : null}

            {oauthNeedsLegal ? termsCheckboxRow : null}

            <View nativeID="clerk-captcha" />

            {errorMessage ? <AuthAlert message={errorMessage} /> : null}

            <Pressable
              accessibilityRole="button"
              testID="sign-up-complete-oauth"
              onPress={() => void completeOAuthSignUp()}
              disabled={!canCompleteOAuth}
              accessibilityState={{
                disabled: !canCompleteOAuth,
                busy: loading,
              }}
              style={[
                authStyles.button,
                {
                  backgroundColor: canCompleteOAuth
                    ? theme.primary
                    : theme.disabled,
                },
              ]}
            >
              <Text
                style={[
                  authStyles.buttonText,
                  {
                    color: canCompleteOAuth
                      ? theme.primaryForeground
                      : theme.disabledForeground,
                  },
                ]}
              >
                {loading ? "جارٍ إكمال الحساب…" : "إكمال إنشاء الحساب"}
              </Text>
              <ArrowLeft
                size={18}
                color={
                  canCompleteOAuth
                    ? theme.primaryForeground
                    : theme.disabledForeground
                }
              />
            </Pressable>

            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={() => void cancelOAuthSignUp()}
              style={styles.footerLinkButton}
            >
              <Text
                style={[
                  styles.footerLink,
                  { color: theme.link, textAlign: "center" },
                ]}
              >
                استخدام حساب آخر
              </Text>
            </Pressable>
          </>
        ) : (
          <>
            <Text style={[authStyles.label, { color: theme.foreground }]}>
              {nameCopy.label}
            </Text>
            <View
              style={[
                ...inputRowStyle(
                  "username",
                  nameError ? theme.destructive : theme.controlBorder,
                ),
              ]}
            >
              <UserRound size={18} color={theme.icon} />
              <TextInput
                value={username}
                onChangeText={setUsername}
                autoCapitalize={identityMode === "username" ? "none" : "words"}
                autoComplete={nameCopy.autoComplete}
                textContentType={
                  identityMode === "username" ? "username" : "name"
                }
                placeholder={nameCopy.placeholder}
                placeholderTextColor={theme.mutedForeground}
                style={[
                  authStyles.input,
                  identityMode === "username" && authStyles.ltrInput,
                  identityMode === "username" &&
                    !username && { textAlign: "right" },
                  { color: theme.foreground },
                ]}
                accessibilityLabel={nameCopy.accessibilityLabel}
                accessibilityHint={nameCopy.hint}
                {...inputFocusProps("username")}
                returnKeyType="next"
                submitBehavior="submit"
                onSubmitEditing={() => emailInputRef.current?.focus()}
              />
            </View>
            {nameError ? (
              <Text style={[authStyles.hint, { color: theme.destructive }]}>
                {nameError}
              </Text>
            ) : (
              <Text style={[authStyles.hint, { color: theme.mutedForeground }]}>
                {nameCopy.hint}
              </Text>
            )}

            <Text style={[authStyles.label, { color: theme.foreground }]}>
              البريد الإلكتروني
            </Text>
            <View style={inputRowStyle("email")}>
              <Mail size={18} color={theme.icon} />
              <TextInput
                value={emailAddress}
                onChangeText={setEmailAddress}
                autoCapitalize="none"
                autoComplete="email"
                keyboardType="email-address"
                textContentType="emailAddress"
                placeholder="أدخل بريدك الإلكتروني"
                placeholderTextColor={theme.mutedForeground}
                style={[
                  authStyles.input,
                  authStyles.ltrInput,
                  !emailAddress && { textAlign: "right" },
                  { color: theme.foreground },
                ]}
                accessibilityLabel="البريد الإلكتروني"
                {...inputFocusProps("email")}
                ref={emailInputRef}
                returnKeyType={
                  requirements.phoneNumberRequired ? "done" : "next"
                }
                submitBehavior="submit"
                onSubmitEditing={() => {
                  if (!requirements.phoneNumberRequired) {
                    passwordInputRef.current?.focus();
                  }
                }}
              />
            </View>

            {requirements.phoneNumberRequired ? (
              <AuthPhoneField
                value={phoneNumber}
                onChangeText={(next) => {
                  setPhoneNumber(next);
                  if (phoneError) setPhoneError("");
                }}
                country={phoneCountry}
                onChangeCountry={(next) => {
                  setPhoneCountry(next);
                  setPhoneError("");
                }}
                focused={focusedField === "phone"}
                setFocused={(active) =>
                  setFocusedField(active ? "phone" : null)
                }
                errorText={phoneError}
              />
            ) : null}

            <Text style={[authStyles.label, { color: theme.foreground }]}>
              كلمة المرور
            </Text>
            <View style={inputRowStyle("password")}>
              <LockKeyhole size={18} color={theme.icon} />
              <TextInput
                value={password}
                onChangeText={setPassword}
                autoCapitalize="none"
                autoComplete="new-password"
                textContentType="newPassword"
                secureTextEntry={!showPassword}
                placeholder="أدخل كلمة المرور"
                placeholderTextColor={theme.mutedForeground}
                style={[
                  authStyles.input,
                  authStyles.ltrInput,
                  !password && { textAlign: "right" },
                  { color: theme.foreground },
                ]}
                accessibilityLabel="كلمة المرور"
                {...inputFocusProps("password")}
                ref={passwordInputRef}
                returnKeyType="next"
                submitBehavior="submit"
                onSubmitEditing={() => confirmPasswordInputRef.current?.focus()}
              />
              <PasswordVisibilityToggle
                visible={showPassword}
                onToggle={() => setShowPassword((visible) => !visible)}
                size={18}
              />
            </View>
            {passwordTooShort ? (
              <Text
                accessibilityLiveRegion="polite"
                style={[authStyles.hint, { color: theme.mutedForeground }]}
              >
                {passwordLengthHint}
              </Text>
            ) : null}

            <Text style={[authStyles.label, { color: theme.foreground }]}>
              إعادة إدخال كلمة المرور
            </Text>
            <View
              style={[
                ...inputRowStyle(
                  "confirm-password",
                  passwordMismatch ? theme.destructive : theme.controlBorder,
                ),
              ]}
            >
              <LockKeyhole size={18} color={theme.icon} />
              <TextInput
                value={confirmPassword}
                onChangeText={setConfirmPassword}
                autoCapitalize="none"
                autoComplete="new-password"
                textContentType="newPassword"
                secureTextEntry={!showConfirmPassword}
                placeholder="أعد إدخال كلمة المرور"
                placeholderTextColor={theme.mutedForeground}
                style={[
                  authStyles.input,
                  authStyles.ltrInput,
                  !confirmPassword && { textAlign: "right" },
                  { color: theme.foreground },
                ]}
                accessibilityLabel="إعادة إدخال كلمة المرور"
                {...inputFocusProps("confirm-password")}
                ref={confirmPasswordInputRef}
                onSubmitEditing={() => {
                  if (canCreate) void startSignUp();
                }}
                returnKeyType="go"
              />
              <PasswordVisibilityToggle
                visible={showConfirmPassword}
                onToggle={() => setShowConfirmPassword((visible) => !visible)}
                size={18}
              />
            </View>
            {passwordMismatch ? (
              <Text style={[authStyles.hint, { color: theme.destructive }]}>
                كلمتا المرور غير متطابقتين.
              </Text>
            ) : null}

            {termsCheckboxRow}

            <View nativeID="clerk-captcha" />

            {errorMessage ? <AuthAlert message={errorMessage} /> : null}

            <Pressable
              accessibilityRole="button"
              testID="sign-up-submit"
              onPress={startSignUp}
              disabled={!canCreate}
              accessibilityState={{ disabled: !canCreate, busy: loading }}
              style={[
                authStyles.button,
                { backgroundColor: canCreate ? theme.primary : theme.disabled },
              ]}
            >
              <Text
                style={[
                  authStyles.buttonText,
                  {
                    color: canCreate
                      ? theme.primaryForeground
                      : theme.disabledForeground,
                  },
                ]}
              >
                {loading ? "جارٍ إنشاء الحساب…" : "إنشاء حساب"}
              </Text>
              <ArrowLeft
                size={18}
                color={
                  canCreate ? theme.primaryForeground : theme.disabledForeground
                }
              />
            </Pressable>

            <View style={styles.divider}>
              <View
                style={[styles.dividerLine, { backgroundColor: theme.border }]}
              />
              <Text
                style={[styles.dividerText, { color: theme.mutedForeground }]}
              >
                أو أنشئ حسابك عبر
              </Text>
              <View
                style={[styles.dividerLine, { backgroundColor: theme.border }]}
              />
            </View>

            <View style={styles.socialRow}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="المتابعة عبر فيسبوك"
                onPress={() => void signUpWithProvider("oauth_facebook")}
                accessibilityState={{
                  disabled: busy,
                  busy: socialLoading === "facebook",
                }}
                disabled={busy}
                style={[
                  authStyles.secondaryButton,
                  styles.socialButton,
                  {
                    borderColor: theme.border,
                    backgroundColor:
                      busy && socialLoading !== "facebook"
                        ? theme.disabled
                        : theme.card,
                  },
                ]}
              >
                <SocialPlatformIcon platform="facebook" size={19} />
                <Text
                  style={[
                    authStyles.secondaryText,
                    {
                      color:
                        busy && socialLoading !== "facebook"
                          ? theme.disabledForeground
                          : theme.foreground,
                    },
                  ]}
                >
                  {socialLoading === "facebook" ? "جارٍ المتابعة…" : "فيسبوك"}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="المتابعة عبر جوجل"
                onPress={() => void signUpWithProvider("oauth_google")}
                accessibilityState={{
                  disabled: busy,
                  busy: socialLoading === "google",
                }}
                disabled={busy}
                style={[
                  authStyles.secondaryButton,
                  styles.socialButton,
                  {
                    borderColor: theme.border,
                    backgroundColor:
                      busy && socialLoading !== "google"
                        ? theme.disabled
                        : theme.card,
                  },
                ]}
              >
                <GoogleLogo size={19} />
                <Text
                  style={[
                    authStyles.secondaryText,
                    {
                      color:
                        busy && socialLoading !== "google"
                          ? theme.disabledForeground
                          : theme.foreground,
                    },
                  ]}
                >
                  {socialLoading === "google" ? "جارٍ المتابعة…" : "جوجل"}
                </Text>
              </Pressable>
            </View>
          </>
        )}

        <View style={authStyles.linkRow}>
          <Text style={[styles.footerHint, { color: theme.mutedForeground }]}>
            لديك حساب بالفعل؟
          </Text>
          <Link href="/(auth)/sign-in" asChild>
            <Pressable disabled={busy} style={styles.footerLinkButton}>
              <Text style={[styles.footerLink, { color: theme.link }]}>
                تسجيل الدخول
              </Text>
            </Pressable>
          </Link>
        </View>
      </View>
    </AuthFrame>
  );
}

const styles = StyleSheet.create({
  panel: { gap: 9 },
  emailNotice: {
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 14,
    borderWidth: 1,
  },
  emailIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  emailCopy: { flex: 1, gap: 2 },
  emailCaption: { fontSize: 13.5, lineHeight: 20 },
  emailAddress: {
    fontSize: 14,
    fontWeight: "700",
    textAlign: "right",
    writingDirection: "ltr",
  },
  termsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: 2,
    marginBottom: 2,
  },
  checkboxButton: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  footerLinkButton: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 4,
  },
  checkbox: {
    width: 19,
    height: 19,
    borderRadius: 5,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  termsText: { flex: 1, fontSize: 13.5, lineHeight: 21, textAlign: "right" },
  legalLink: { fontWeight: "800" },
  divider: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginVertical: 3,
  },
  dividerLine: { flex: 1, height: 1 },
  dividerText: { fontSize: 12.5 },
  socialRow: { flexDirection: "row", gap: 10 },
  socialButton: { flex: 1, flexDirection: "row-reverse" },
  footerHint: { fontSize: 13.5 },
  footerLink: { fontSize: 13.5, fontWeight: "800" },
});
