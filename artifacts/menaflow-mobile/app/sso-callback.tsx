import { useAuth, useClerk, useSignIn, useSignUp } from "@clerk/expo";
import { Redirect, router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from "react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import { isLocalAuthDisabled } from "@/constants/auth";
import { useColors } from "@/hooks/useColors";
import { getAuthErrorMessage } from "@/lib/auth-error-message";
import {
  completeWebSsoCallback,
  type WebCallbackClerkLike,
} from "@/lib/oauth-flow";

function tryCompleteWebPopupSession(): boolean {
  if (Platform.OS !== "web" || typeof window === "undefined") {
    return false;
  }
  try {
    const hasOpener = Boolean(window.opener && window.opener !== window);
    if (!hasOpener) return false;
    const result = WebBrowser.maybeCompleteAuthSession({
      skipRedirectCheck: true,
    });
    return result.type === "success";
  } catch {
    return false;
  }
}

const completedInPopup = tryCompleteWebPopupSession();

export default function SsoCallbackRoute() {
  if (isLocalAuthDisabled) {
    return <Redirect href="/(tabs)" />;
  }

  return <ClerkSsoCallbackScreen />;
}

function ClerkSsoCallbackScreen() {
  const colors = useColors();
  const clerk = useClerk();
  const { isSignedIn } = useAuth();
  const { signIn } = useSignIn();
  const { signUp } = useSignUp();
  const hasRunRef = useRef(false);
  const [errorMessage, setErrorMessage] = useState("");

  useEffect(() => {
    if (Platform.OS !== "web") {
      if (isSignedIn) {
        router.replace("/");
      } else {
        router.replace("/(auth)/sign-in");
      }
      return;
    }

    if (completedInPopup || !clerk.loaded || hasRunRef.current) {
      return;
    }
    hasRunRef.current = true;

    void completeWebSsoCallback({
      clerk: clerk as unknown as WebCallbackClerkLike,
      isSignedIn: Boolean(isSignedIn),
      signIn,
      signUp,
      search: typeof window !== "undefined" ? window.location.search : "",
      navigateToApp: () => router.replace("/"),
      navigateToSignIn: () => router.replace("/(auth)/sign-in"),
      navigateToSignUp: () => router.replace("/(auth)/sign-up"),
      navigateExternalUrl: (url) => {
        if (typeof window !== "undefined") {
          window.location.href = url;
        }
      },
    })
      .then((outcome) => {
        if (outcome.kind === "error") {
          setErrorMessage(
            getAuthErrorMessage(
              outcome.error,
              "تعذر إكمال تسجيل الدخول عبر الحساب الخارجي. حاول مرة أخرى.",
            ),
          );
        }
      })
      .catch((error: unknown) => {
        setErrorMessage(
          getAuthErrorMessage(
            error,
            "تعذر إكمال تسجيل الدخول عبر الحساب الخارجي. حاول مرة أخرى.",
          ),
        );
      });
  }, [clerk, clerk.loaded, isSignedIn, signIn, signUp]);

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      {errorMessage ? (
        <>
          <Text
            accessibilityRole="alert"
            style={[styles.errorText, { color: colors.foreground }]}
          >
            {errorMessage}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.replace("/(auth)/sign-in")}
            style={[styles.retryButton, { backgroundColor: colors.primary }]}
          >
            <Text
              style={[
                styles.retryButtonText,
                { color: colors.primaryForeground },
              ]}
            >
              العودة لتسجيل الدخول
            </Text>
          </Pressable>
        </>
      ) : (
        <>
          <ActivityIndicator
            color={colors.primary}
            size="large"
            accessibilityLabel="جارٍ إكمال تسجيل الدخول"
          />
          <Text
            accessibilityLiveRegion="polite"
            style={[styles.label, { color: colors.foreground }]}
          >
            جارٍ إكمال تسجيل الدخول...
          </Text>
        </>
      )}
      <View nativeID="clerk-captcha" />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 14,
  },
  label: {
    fontSize: 16,
    textAlign: "center",
  },
  errorText: {
    maxWidth: 420,
    fontSize: 15,
    lineHeight: 24,
    textAlign: "center",
  },
  retryButton: {
    minHeight: 46,
    paddingHorizontal: 20,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  retryButtonText: {
    fontSize: 14,
    fontWeight: "800",
  },
});
