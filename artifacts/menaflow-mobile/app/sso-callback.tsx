import React from "react";
import * as WebBrowser from "expo-web-browser";
import { ActivityIndicator, Platform, StyleSheet, View } from "react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import { useColors } from "@/hooks/useColors";

// On web, Clerk returns to this route in the OAuth popup. Complete Expo's
// popup handshake before rendering so the original sign-in tab can receive
// the callback URL and finish activating the session.
if (Platform.OS === "web") {
  WebBrowser.maybeCompleteAuthSession();
}

export default function SsoCallbackRoute() {
  const colors = useColors();

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <ActivityIndicator color={colors.primary} size="large" />
      <Text style={[styles.label, { color: colors.foreground }]}>
        جارٍ إكمال تسجيل الدخول...
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  label: {
    fontSize: 16,
  },
});
