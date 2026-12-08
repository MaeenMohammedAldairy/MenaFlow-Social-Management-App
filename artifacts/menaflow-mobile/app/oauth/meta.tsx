import {
  getGetOnboardingStatusQueryKey,
  getGetSocialConnectionsQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams, type Href } from "expo-router";
import React, { useEffect, useState } from "react";
import { Platform, Pressable, StyleSheet } from "react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { Page, Panel } from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import {
  META_OAUTH_RETURN_CONTEXT_KEY,
  metaOAuthErrorMessage,
  metaOAuthReturnHref,
} from "@/constants/meta-oauth";

function consumeReturnHref(): Href {
  if (Platform.OS !== "web" || typeof window === "undefined") {
    return "/connect-accounts";
  }
  let returnContext: string | null = null;
  try {
    returnContext = window.sessionStorage.getItem(
      META_OAUTH_RETURN_CONTEXT_KEY,
    );
    window.sessionStorage.removeItem(META_OAUTH_RETURN_CONTEXT_KEY);
  } catch {
    // Sandboxed or private webviews may block sessionStorage access.
  }
  return metaOAuthReturnHref(returnContext);
}

function isSameTabWebReturn(): boolean {
  return (
    Platform.OS === "web" && typeof window !== "undefined" && !window.opener
  );
}

export default function MetaOAuthResultScreen() {
  const colors = useColors();
  const queryClient = useQueryClient();
  const { status, reason, detail } = useLocalSearchParams<{
    status?: string;
    reason?: string;
    detail?: string;
  }>();
  const connected =
    status === "facebook_connected" || status === "instagram_connected";
  const connectedInstagram = status === "instagram_connected";
  // Read once so auto-return and the manual button share the same destination.
  const [returnHref] = useState<Href>(consumeReturnHref);
  const autoReturn = connected && isSameTabWebReturn();

  useEffect(() => {
    if (connected) {
      void Promise.all([
        queryClient.invalidateQueries({
          queryKey: getGetSocialConnectionsQueryKey(),
        }),
        queryClient.invalidateQueries({
          queryKey: getGetOnboardingStatusQueryKey(),
        }),
      ]);
    }
  }, [connected, queryClient]);

  useEffect(() => {
    if (
      Platform.OS !== "web" ||
      typeof window === "undefined" ||
      !status ||
      !window.opener
    ) {
      return;
    }
    window.opener.postMessage(
      { type: "menaflow-meta-oauth", status, reason, detail },
      window.location.origin,
    );
    const closeTimer = window.setTimeout(() => window.close(), 500);
    return () => window.clearTimeout(closeTimer);
  }, [detail, reason, status]);

  useEffect(() => {
    if (!autoReturn) return;
    // Same-tab web OAuth replaces the page; returning automatically on success
    // saves an extra tap while errors stay on screen until read. Unmounting via
    // the button clears this timer so it never replaces a screen twice.
    const returnTimer = setTimeout(() => router.replace(returnHref), 1400);
    return () => clearTimeout(returnTimer);
  }, [autoReturn, returnHref]);

  return (
    <Page contentMaxWidth={520}>
      <Panel style={styles.panel}>
        <Icon
          name={connected ? "check-circle" : "alert-circle"}
          size={42}
          color={connected ? colors.primary : colors.destructive}
        />
        <Text
          accessibilityRole="header"
          style={[styles.title, { color: colors.foreground }]}
        >
          {connected
            ? connectedInstagram
              ? "اكتمل ربط إنستغرام"
              : "اكتمل ربط فيسبوك"
            : "لم يكتمل ربط الحساب"}
        </Text>
        <Text style={[styles.body, { color: colors.mutedForeground }]}>
          {connected
            ? detail || "تم تحديث حالة الحساب، ويمكنك المتابعة من حيث توقفت."
            : metaOAuthErrorMessage(reason, detail)}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => router.replace(returnHref)}
          style={({ pressed }) => [
            styles.button,
            {
              backgroundColor: colors.primary,
              opacity: pressed ? 0.88 : 1,
            },
          ]}
        >
          <Text
            style={[styles.buttonText, { color: colors.primaryForeground }]}
          >
            {returnHref === "/connect-accounts"
              ? "العودة إلى ربط الحسابات"
              : "العودة إلى حسابات التواصل"}
          </Text>
        </Pressable>
        {autoReturn ? (
          <Text
            accessibilityLiveRegion="polite"
            style={[styles.autoReturnNote, { color: colors.mutedForeground }]}
          >
            سيُعاد توجيهك تلقائيًا خلال لحظات…
          </Text>
        ) : null}
      </Panel>
    </Page>
  );
}

const styles = StyleSheet.create({
  panel: { alignItems: "center", gap: 14, marginTop: 36 },
  title: { fontSize: 19, fontWeight: "800", textAlign: "center" },
  body: {
    alignSelf: "stretch",
    fontSize: 14,
    lineHeight: 22,
    textAlign: "center",
  },
  button: {
    alignSelf: "stretch",
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 15,
    paddingVertical: 12,
    paddingHorizontal: 20,
  },
  buttonText: { fontSize: 14.5, fontWeight: "800" },
  autoReturnNote: { fontSize: 12.5, lineHeight: 18, textAlign: "center" },
});
