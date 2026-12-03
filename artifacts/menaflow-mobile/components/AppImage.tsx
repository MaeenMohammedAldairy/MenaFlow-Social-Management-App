import React, { useState } from "react";
import { StyleSheet, View, type StyleProp, type ImageStyle } from "react-native";
import { Image, type ImageContentFit } from "expo-image";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { useColors } from "@/hooks/useColors";
import { typography } from "@/constants/design";

/**
 * The one remote-image primitive (2026-12-03 UI/UX review, F8).
 *
 * The app mixed expo-image (disk cache, contentFit) with bare RN Image
 * (~20 files) and re-implemented the failed-media fallback in every screen.
 * AppImage standardizes: disk caching, a muted placeholder surface while
 * loading, a per-uri failed state that resets when the uri changes, an
 * accessible fallback, and an onError hook for callers that also refresh
 * signed URLs (product catalog, activity feed).
 *
 * Pass `fallbackText` for a text fallback (catalog thumbnails); omit it for
 * the icon-only fallback (activity thumbnails).
 */
export function AppImage({
  uri,
  label,
  style,
  contentFit = "cover",
  priority = "low",
  fallbackText,
  onError,
}: {
  uri: string;
  /** Required: every image names itself to assistive technology. */
  label: string;
  style?: StyleProp<ImageStyle>;
  contentFit?: ImageContentFit;
  priority?: "low" | "normal" | "high" | null;
  fallbackText?: string;
  /** Extra side effect on failure (e.g. invalidate signed-URL queries). */
  onError?: () => void;
}) {
  const colors = useColors();
  const [failedUri, setFailedUri] = useState<string | null>(null);

  if (failedUri === uri) {
    return (
      <View
        accessibilityLabel={fallbackText ?? label}
        style={[style, styles.fallback, { backgroundColor: colors.secondary }]}
      >
        {fallbackText ? (
          <Text
            style={[styles.fallbackText, { color: colors.mutedForeground }]}
          >
            {fallbackText}
          </Text>
        ) : (
          <Icon name="image" size={18} color={colors.mutedForeground} />
        )}
      </View>
    );
  }

  return (
    <Image
      source={{ uri }}
      style={[style, { backgroundColor: colors.muted }]}
      contentFit={contentFit}
      cachePolicy="disk"
      priority={priority}
      accessibilityLabel={label}
      onError={() => {
        setFailedUri(uri);
        onError?.();
      }}
    />
  );
}

const styles = StyleSheet.create({
  fallback: {
    alignItems: "center",
    justifyContent: "center",
  },
  fallbackText: { ...typography.caption, textAlign: "center" },
});
