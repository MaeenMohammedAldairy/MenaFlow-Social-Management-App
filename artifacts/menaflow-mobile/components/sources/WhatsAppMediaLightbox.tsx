import type { Dispatch, SetStateAction } from "react";
import { Image } from "expo-image";
import { Pressable, View } from "react-native";
import type { LightboxMediaItem } from "./WhatsAppMessageGroupCard";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { useColors } from "@/hooks/useColors";
import { mediaUrlForApp } from "@/lib/content-utils";
import { formatArabicNumber } from "@/lib/formatting";
import { workspaceStyles as styles } from "./whatsapp-group-workspace-styles";

export type WhatsAppLightboxState = {
  items: LightboxMediaItem[];
  index: number;
};

export function WhatsAppMediaLightbox({
  lightbox,
  setLightbox,
  topInset,
  bottomInset,
}: {
  lightbox: WhatsAppLightboxState | null;
  setLightbox: Dispatch<SetStateAction<WhatsAppLightboxState | null>>;
  topInset: number;
  bottomInset: number;
}) {
  const colors = useColors();
  if (!lightbox) return null;

  const currentItem = lightbox.items[lightbox.index];
  return (
    <View style={styles.lightboxBackdrop}>
      <View
        style={[styles.lightboxTopBar, { paddingTop: Math.max(topInset, 14) }]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="إغلاق المعاينة"
          onPress={() => setLightbox(null)}
          style={styles.lightboxCloseBtn}
        >
          <Icon name="x" size={20} color={colors.mediaOverlayForeground} />
        </Pressable>
        {lightbox.items.length > 1 ? (
          <Text
            style={[
              styles.lightboxCounter,
              { color: colors.mediaOverlayForeground },
            ]}
          >
            {formatArabicNumber(lightbox.index + 1)} /{" "}
            {formatArabicNumber(lightbox.items.length)}
          </Text>
        ) : null}
      </View>
      <View style={styles.lightboxBody}>
        <Image
          source={{
            uri: mediaUrlForApp(
              currentItem?.url || currentItem?.thumbnailUrl || "",
            ),
          }}
          accessibilityRole="image"
          accessibilityLabel={`معاينة مكبرة للصورة ${formatArabicNumber(lightbox.index + 1)} من ${formatArabicNumber(lightbox.items.length)}`}
          style={styles.lightboxImage}
          contentFit="contain"
          cachePolicy="memory-disk"
        />
      </View>
      {lightbox.items.length > 1 ? (
        <View
          style={[
            styles.lightboxNavRow,
            { paddingBottom: Math.max(bottomInset, 16) },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="الصورة السابقة"
            accessibilityState={{ disabled: lightbox.index <= 0 }}
            disabled={lightbox.index <= 0}
            onPress={() =>
              setLightbox((current) =>
                current && current.index > 0
                  ? { ...current, index: current.index - 1 }
                  : current,
              )
            }
            style={[
              styles.lightboxNavBtn,
              { opacity: lightbox.index <= 0 ? 0.35 : 1 },
            ]}
          >
            <Text style={{ color: colors.mediaOverlayForeground }}>السابق</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="الصورة التالية"
            accessibilityState={{
              disabled: lightbox.index >= lightbox.items.length - 1,
            }}
            disabled={lightbox.index >= lightbox.items.length - 1}
            onPress={() =>
              setLightbox((current) =>
                current && current.index < current.items.length - 1
                  ? { ...current, index: current.index + 1 }
                  : current,
              )
            }
            style={[
              styles.lightboxNavBtn,
              {
                opacity: lightbox.index >= lightbox.items.length - 1 ? 0.35 : 1,
              },
            ]}
          >
            <Text style={{ color: colors.mediaOverlayForeground }}>التالي</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
