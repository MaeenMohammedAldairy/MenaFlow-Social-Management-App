import React, { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { usePathname, router } from "expo-router";
import { CairoText as Text } from "@/components/CairoTypography";
import { useColors } from "@/hooks/useColors";
import { resolvePostHogConfig } from "@/lib/analytics";
import {
  analyticsPageUrl,
  isVercelWebAnalyticsEnabled,
  parseWebAnalyticsConsent,
  removeVercelWebAnalyticsScript,
  VERCEL_WEB_ANALYTICS_SRC,
  WEB_ANALYTICS_CONSENT_KEY,
  webAnalyticsConfig,
  type WebAnalyticsConsent as Consent,
} from "@/lib/web-analytics";
import type { PostHog } from "posthog-js";

const config = resolvePostHogConfig({
  key: process.env.EXPO_PUBLIC_POSTHOG_KEY,
  host: process.env.EXPO_PUBLIC_POSTHOG_HOST,
});
const vercelEnabled = !__DEV__ && isVercelWebAnalyticsEnabled();
const analyticsEnabled = config.enabled || vercelEnabled;

function readConsent(): Consent {
  try {
    return parseWebAnalyticsConsent(
      window.localStorage.getItem(WEB_ANALYTICS_CONSENT_KEY),
    );
  } catch {
    return null;
  }
}

export function WebAnalyticsConsent() {
  const colors = useColors();
  const pathname = usePathname();
  const [consent, setConsent] = useState<Consent>(null);
  const [ready, setReady] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const sdk = useRef<PostHog | null>(null);
  const currentPath = useRef(pathname);
  currentPath.current = pathname;

  useEffect(() => {
    if (!analyticsEnabled) return;
    const next = readConsent();
    setConsent(next);
    setOpen(next === null);
    setReady(true);
    const sync = (event: StorageEvent) => {
      if (event.key !== WEB_ANALYTICS_CONSENT_KEY && event.key !== null) return;
      const choice = readConsent();
      if (choice !== "accepted") {
        sdk.current?.opt_out_capturing();
        sdk.current?.stopSessionRecording();
        removeVercelWebAnalyticsScript();
      }
      setConsent(choice);
      setOpen(choice === null);
    };
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("storage", sync);
      sdk.current?.opt_out_capturing();
      sdk.current?.stopSessionRecording();
      removeVercelWebAnalyticsScript();
    };
  }, []);

  useEffect(() => {
    if (!ready || !vercelEnabled) return;
    if (consent !== "accepted") {
      removeVercelWebAnalyticsScript();
      return;
    }
    if (
      typeof document === "undefined" ||
      document.querySelector(`script[src="${VERCEL_WEB_ANALYTICS_SRC}"]`)
    ) {
      return;
    }
    const script = document.createElement("script");
    script.src = VERCEL_WEB_ANALYTICS_SRC;
    script.defer = true;
    document.head.appendChild(script);
    return () => {
      if (readConsent() !== "accepted") {
        removeVercelWebAnalyticsScript();
      }
    };
  }, [ready, consent]);

  useEffect(() => {
    if (!ready || consent !== "accepted" || !config.enabled) return;
    let cancelled = false;
    void import("posthog-js")
      .then(({ default: posthog }) => {
        if (cancelled || readConsent() !== "accepted" || !config.enabled)
          return;
        if (!sdk.current) {
          posthog.init(
            config.key,
            webAnalyticsConfig(config.host, () => readConsent() === "accepted"),
          );
          sdk.current = posthog;
        }
        posthog.opt_in_capturing();
        posthog.register({ $geoip_disable: true });
        posthog.startSessionRecording();
        posthog.capture("$pageview", {
          $current_url: analyticsPageUrl(
            window.location.origin,
            currentPath.current,
          ),
        });
      })
      .catch(() => setError("تعذر تشغيل التحليلات؛ يمكنك المحاولة لاحقاً."));
    return () => {
      cancelled = true;
    };
  }, [ready, consent]);

  // The initial pageview is sent after initialization; subsequent route changes
  // use a sanitized virtual URL. Never send raw query strings or route IDs.
  const lastPath = useRef(pathname);
  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    if (consent === "accepted" && readConsent() === "accepted") {
      sdk.current?.capture("$pageview", {
        $current_url: analyticsPageUrl(window.location.origin, pathname),
      });
    }
  }, [pathname, consent]);

  if (!analyticsEnabled || !ready) return null;

  const choose = (choice: Exclude<Consent, null>) => {
    // Withdraw synchronously, before persisting or updating React state.
    if (choice === "declined") {
      sdk.current?.opt_out_capturing();
      sdk.current?.stopSessionRecording();
      removeVercelWebAnalyticsScript();
    }
    try {
      window.localStorage.setItem(WEB_ANALYTICS_CONSENT_KEY, choice);
      setConsent(choice);
      setError("");
      setOpen(false);
    } catch {
      sdk.current?.opt_out_capturing();
      sdk.current?.stopSessionRecording();
      removeVercelWebAnalyticsScript();
      setConsent(null);
      setError(
        "تعذر حفظ اختيارك في هذا المتصفح؛ التحليلات وتسجيل الجلسات متوقفان.",
      );
      setOpen(true);
    }
  };

  return (
    <View pointerEvents="box-none" style={styles.container}>
      {open ? (
        <View
          accessibilityRole="summary"
          style={[
            styles.card,
            { backgroundColor: colors.card, borderColor: colors.controlBorder },
          ]}
        >
          <Text style={[styles.title, { color: colors.foreground }]}>
            خصوصية تحليلات الويب
          </Text>
          <Text style={{ color: colors.foreground, textAlign: "right" }}>
            {config.enabled
              ? `بموافقتك نستخدم PostHog${vercelEnabled ? " وVercel Web Analytics" : ""} لقياس الزيارات وتسجيل تفاعلات جلسة الويب لتحسين الخدمة. نحجب النصوص والمدخلات والوسائط، وقد يقلّ وضوح التسجيل. اختيارك لهذا المتصفح فقط ويمكن تغييره في أي وقت. تحليلات المنتج الأخرى منفصلة.`
              : "بموافقتك نستخدم Vercel Web Analytics لقياس مشاهدات الصفحات فقط لتحسين الخدمة، من دون ملفات تعريف ارتباط إعلانية أو تسجيل جلسات. اختيارك لهذا المتصفح فقط ويمكن تغييره في أي وقت."}
          </Text>
          {error ? (
            <Text
              accessibilityRole="alert"
              style={{ color: colors.destructive }}
            >
              {error}
            </Text>
          ) : null}
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              style={[styles.button, { backgroundColor: colors.primary }]}
              onPress={() => choose("accepted")}
            >
              <Text style={{ color: colors.primaryForeground }}>أوافق</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              style={[
                styles.button,
                { borderColor: colors.controlBorder, borderWidth: 1 },
              ]}
              onPress={() => choose("declined")}
            >
              <Text style={{ color: colors.foreground }}>لا أوافق</Text>
            </Pressable>
            <Pressable
              accessibilityRole="link"
              style={styles.button}
              onPress={() => {
                setOpen(false);
                router.push("/legal/privacy");
              }}
            >
              <Text style={{ color: colors.primary }}>سياسة الخصوصية</Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="تغيير موافقة تحليلات الويب"
          onPress={() => setOpen(true)}
          style={[
            styles.toggle,
            { backgroundColor: colors.card, borderColor: colors.controlBorder },
          ]}
        >
          <Text style={{ color: colors.foreground, fontSize: 12 }}>
            خصوصية الويب
          </Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: "absolute",
    bottom: 12,
    left: 12,
    right: 12,
    zIndex: 2000,
    alignItems: "flex-start",
  },
  card: {
    width: "100%",
    maxWidth: 520,
    borderWidth: 1,
    borderRadius: 14,
    padding: 16,
    gap: 10,
  },
  title: { fontSize: 16, fontWeight: "700", textAlign: "right" },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  button: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  toggle: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 8,
    minHeight: 44,
    justifyContent: "center",
  },
});
