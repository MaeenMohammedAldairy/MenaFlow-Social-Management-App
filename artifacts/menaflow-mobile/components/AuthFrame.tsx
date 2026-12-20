import React from "react";
import {
  Platform,
  Pressable,
  StyleSheet,
  useColorScheme,
  View,
} from "react-native";
import { ArrowRight } from "lucide-react-native";
import { Link } from "expo-router";
import { CairoText as Text } from "@/components/CairoTypography";
import { BrandMark } from "@/components/BrandMark";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { KeyboardAwareScrollViewCompat } from "@/components/KeyboardAwareScrollViewCompat";
import { OfflineBanner } from "@/components/OfflineBanner";
import colors from "@/constants/colors";
import { useAuthTheme } from "@/hooks/useAuthTheme";
import { useAppearanceMode } from "@/lib/appearance";

type AuthMode = "sign-in" | "sign-up";

export function AuthFrame({
  mode,
  title,
  subtitle,
  showBrandMark = true,
  children,
}: {
  mode: AuthMode;
  title: string;
  subtitle: string;
  /** Shows the standalone MenaFlow symbol beside its wordmark. */
  showBrandMark?: boolean;
  children: React.ReactNode;
}) {
  const theme = useAuthTheme();
  const appearanceMode = useAppearanceMode();
  const systemScheme = useColorScheme();
  const activeScheme =
    appearanceMode === "system" ? systemScheme : appearanceMode;
  const isDark = activeScheme === "dark";
  const insets = useSafeAreaInsets();
  const [backPressed, setBackPressed] = React.useState(false);

  // Browsers style form controls (autofill, caret, password reveal) from the
  // document colour scheme. Pinning it here keeps those controls in the same
  // theme as the card instead of painting a white box on the dark surface.
  React.useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    const previous = document.documentElement.style.colorScheme;
    document.documentElement.style.colorScheme = isDark ? "dark" : "light";
    return () => {
      document.documentElement.style.colorScheme = previous;
    };
  }, [isDark]);
  const brandRow = (
    <View style={styles.brandRowCentered}>
      {showBrandMark ? <BrandMark height={34} /> : null}
      <Text style={[styles.brandName, { color: theme.foreground }]}>
        MenaFlow
      </Text>
    </View>
  );

  return (
    <View style={[styles.root, { backgroundColor: theme.background }]}>
      <View
        pointerEvents="none"
        style={[styles.glowTop, { backgroundColor: theme.waveSoft }]}
      />
      <View
        pointerEvents="none"
        style={[styles.waveBack, { backgroundColor: theme.waveSoft }]}
      />
      <View
        pointerEvents="none"
        style={[styles.waveFront, { backgroundColor: theme.wave }]}
      />
      <KeyboardAwareScrollViewCompat
        style={styles.scroll}
        contentContainerStyle={[
          styles.content,
          {
            paddingTop:
              Math.max(insets.top, Platform.OS === "web" ? 20 : 10) + 12,
            paddingBottom: Math.max(insets.bottom, 24) + 12,
          },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        bottomOffset={32}
      >
        <View
          style={[
            styles.surface,
            {
              backgroundColor: theme.card,
              borderColor: theme.border,
              shadowColor: theme.shadow,
            },
          ]}
        >
          {mode === "sign-up" ? (
            <View style={styles.topBar}>
              <Link href="/(auth)/sign-in" asChild>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="العودة إلى تسجيل الدخول"
                  onPressIn={() => setBackPressed(true)}
                  onPressOut={() => setBackPressed(false)}
                  // Flat object on purpose: Slot drops function styles.
                  style={StyleSheet.flatten([
                    styles.backButton,
                    {
                      backgroundColor: theme.accent,
                      opacity: backPressed ? 0.7 : 1,
                    },
                  ])}
                >
                  <ArrowRight size={18} color={theme.accentForeground} />
                </Pressable>
              </Link>
              <View style={styles.topBarSpacer} />
            </View>
          ) : null}

          <View style={styles.heading}>
            {brandRow}
            <Text
              accessibilityRole="header"
              style={[styles.title, { color: theme.foreground }]}
            >
              {title}
            </Text>
            {subtitle ? (
              <Text style={[styles.subtitle, { color: theme.subtitle }]}>
                {subtitle}
              </Text>
            ) : null}
          </View>

          <OfflineBanner />
          {children}
        </View>
      </KeyboardAwareScrollViewCompat>
    </View>
  );
}

export const authStyles = StyleSheet.create({
  card: { width: "100%", gap: 12 },
  label: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: "right",
    fontWeight: "700",
    marginBottom: -4,
  },
  inputRow: {
    minHeight: 52,
    borderRadius: 12,
    // 1.5 on both states: switching width on focus nudged the whole field.
    borderWidth: 1.5,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    // Wide enough that long passwords and e-mails never touch the icons.
    gap: 13,
  },
  inputFocused: {
    borderWidth: 1.5,
    shadowColor: colors.light.primary,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.18,
    shadowRadius: 6,
    elevation: 2,
  },
  input: {
    minHeight: 50,
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 2,
    paddingVertical: 0,
    fontSize: 15,
    textAlign: "right",
    writingDirection: "rtl",
    outlineStyle: "none",
  } as never,
  // Latin content reads from the left; the empty state keeps the Arabic
  // placeholder on the right (callers override textAlign when empty).
  ltrInput: {
    textAlign: "left",
    writingDirection: "ltr",
  },
  button: {
    minHeight: 52,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    paddingHorizontal: 16,
    marginTop: 4,
    flexDirection: "row",
    gap: 8,
    shadowColor: colors.light.primary,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.25,
    shadowRadius: 16,
    elevation: 4,
  },
  buttonText: { fontSize: 15, fontWeight: "800" },
  secondaryButton: {
    minHeight: 50,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    flexDirection: "row",
    gap: 8,
  },
  secondaryText: { fontSize: 14, fontWeight: "700" },
  linkRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    marginTop: 6,
  },
  linkText: { fontSize: 14, fontWeight: "800" },
  hint: { fontSize: 14, lineHeight: 21, textAlign: "right" },
});

const styles = StyleSheet.create({
  root: { flex: 1, overflow: "hidden" },
  scroll: { flex: 1 },
  content: {
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 14,
  },
  glowTop: {
    position: "absolute",
    width: 380,
    height: 380,
    borderRadius: 190,
    top: -230,
    end: -120,
    opacity: 0.85,
  },
  waveBack: {
    position: "absolute",
    width: 640,
    height: 260,
    borderRadius: 999,
    bottom: -150,
    start: -180,
    transform: [{ rotate: "-10deg" }],
    opacity: 0.85,
  },
  waveFront: {
    position: "absolute",
    width: 500,
    height: 200,
    borderRadius: 999,
    bottom: -120,
    end: -140,
    transform: [{ rotate: "8deg" }],
    opacity: 0.75,
  },
  surface: {
    width: "100%",
    maxWidth: 465,
    paddingHorizontal: 22,
    paddingTop: 24,
    paddingBottom: 22,
    // Softer shell: a wider radius and a lower-contrast shadow read as glass
    // rather than a hard panel on both palettes.
    borderRadius: 30,
    borderWidth: 1,
    shadowOffset: { width: 0, height: 22 },
    shadowOpacity: 0.1,
    shadowRadius: 38,
    elevation: 8,
    gap: 14,
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: -6,
  },
  topBarSpacer: { width: 44, height: 44 },
  backButton: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  brandRowCentered: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    marginBottom: 10,
  },
  brandName: { fontSize: 26, fontWeight: "900", letterSpacing: -0.6 },
  heading: { alignItems: "center", gap: 6 },
  title: {
    fontSize: 25,
    lineHeight: 36,
    fontWeight: "800",
    textAlign: "center",
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 23,
    textAlign: "center",
    maxWidth: 330,
  },
});
