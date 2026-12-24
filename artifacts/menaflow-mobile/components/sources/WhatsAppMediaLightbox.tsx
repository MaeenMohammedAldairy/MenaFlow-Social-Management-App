import {
  type Dispatch,
  type SetStateAction,
  useEffect,
  useState,
  useMemo,
  useRef,
} from "react";
import { Image } from "expo-image";
import { useVideoPlayer, VideoView } from "expo-video";
import {
  ActivityIndicator,
  Linking,
  PanResponder,
  Pressable,
  Animated,
  View,
} from "react-native";
import type { LightboxMediaItem } from "./WhatsAppMessageGroupCard";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { useColors } from "@/hooks/useColors";
import { getWhatsAppMediaUrl } from "@workspace/api-client-react";
import { mediaUrlForApp, whatsappMediaIdFromUrl } from "@/lib/content-utils";
import { formatArabicNumber } from "@/lib/formatting";
import { workspaceStyles as styles } from "./whatsapp-group-workspace-styles";

export type WhatsAppLightboxState = {
  items: LightboxMediaItem[];
  index: number;
};

function VideoPreview({ uri, onError }: { uri: string; onError: () => void }) {
  const player = useVideoPlayer(uri);
  const [status, setStatus] = useState(player.status);
  useEffect(() => {
    const listener = player.addListener("statusChange", ({ status }) =>
      setStatus(status),
    );
    setStatus(player.status);
    return () => listener.remove();
  }, [player]);
  useEffect(() => {
    if (status === "error") onError();
  }, [status, onError]);
  return (
    <>
      <VideoView
        player={player}
        nativeControls
        contentFit="contain"
        style={styles.lightboxImage}
      />
      {status === "loading" ? (
        <ActivityIndicator
          pointerEvents="none"
          style={{ position: "absolute" }}
          color="white"
          accessibilityLabel="جارٍ تحميل الفيديو"
        />
      ) : null}
    </>
  );
}

function MediaPreview({
  item,
  index,
  move,
}: {
  item: LightboxMediaItem;
  index: number;
  move: (step: number) => void;
}) {
  const [uri, setUri] = useState(() =>
    mediaUrlForApp(item.url || item.thumbnailUrl || ""),
  );
  const [retrying, setRetrying] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const [loading, setLoading] = useState(true);
  const [externalFailed, setExternalFailed] = useState(false);
  const [zoom, setZoom] = useState(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const video =
    item.mediaType === "video" || item.mimeType?.startsWith("video/");
  const image = !video && item.mediaType === "image";
  const offset = useRef(new Animated.ValueXY()).current;
  const origin = useRef({ x: 0, y: 0 });
  const swipe = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) =>
          zoom ||
          (Math.abs(g.dx) > 14 && Math.abs(g.dx) > Math.abs(g.dy) * 1.4),
        onPanResponderGrant: () =>
          offset.stopAnimation((value) => {
            origin.current = value;
          }),
        onPanResponderMove: (_, g) => {
          if (zoom)
            offset.setValue({
              x: Math.max(
                -size.width / 2,
                Math.min(size.width / 2, origin.current.x + g.dx),
              ),
              y: Math.max(
                -size.height / 2,
                Math.min(size.height / 2, origin.current.y + g.dy),
              ),
            });
        },
        onPanResponderRelease: (_, g) => {
          if (!zoom && Math.abs(g.dx) > 45) move(g.dx > 0 ? 1 : -1);
        },
      }),
    [move, zoom, offset, size],
  );
  const photo = (
    <Image
      source={{ uri }}
      accessibilityRole="image"
      accessibilityLabel={`معاينة مكبرة للصورة ${formatArabicNumber(index + 1)}`}
      cachePolicy="memory-disk"
      contentFit="contain"
      onLoad={() => setLoading(false)}
      onError={() => setFailed(true)}
      style={
        zoom
          ? { width: size.width * 2, height: size.height * 2 }
          : styles.lightboxImage
      }
    />
  );
  return (
    <View style={styles.lightboxBody} {...(image ? swipe.panHandlers : {})}>
      {failed || (!video && !image) ? (
        <>
          <Text
            accessibilityRole="alert"
            style={{ color: "white", textAlign: "center" }}
          >
            {failed
              ? video
                ? "تعذّر تشغيل الفيديو"
                : "تعذّر تحميل الصورة"
              : item.fileName || "مرفق"}
          </Text>
          {failed ? (
            <Pressable
              accessibilityRole="button"
              style={styles.lightboxNavBtn}
              disabled={retrying}
              onPress={async () => {
                const id = whatsappMediaIdFromUrl(uri);
                if (id) {
                  setRetrying(true);
                  try {
                    const response = await getWhatsAppMediaUrl(id);
                    if (response.url) setUri(mediaUrlForApp(response.url));
                  } catch {
                    /* Retry the existing URL if the refresh failed. */
                  } finally {
                    setRetrying(false);
                  }
                }
                offset.setValue({ x: 0, y: 0 });
                setExternalFailed(false);
                setFailed(false);
                setZoom(false);
                setLoading(true);
                retry((v) => v + 1);
              }}
            >
              <Text style={{ color: "white" }}>
                {retrying ? "جارٍ التحديث…" : "إعادة المحاولة"}
              </Text>
            </Pressable>
          ) : null}
          {/^https?:\/\//i.test(uri) && !externalFailed ? (
            <Pressable
              accessibilityRole="link"
              style={styles.lightboxNavBtn}
              onPress={() =>
                void Linking.openURL(uri).catch(() => setExternalFailed(true))
              }
            >
              <Text style={{ color: "white" }}>فتح خارجيًا</Text>
            </Pressable>
          ) : null}
          {externalFailed ? (
            <Text style={{ color: "white" }}>
              لا يوجد تطبيق متاح لفتح الملف.
            </Text>
          ) : null}
        </>
      ) : video ? (
        <VideoPreview key={attempt} uri={uri} onError={() => setFailed(true)} />
      ) : (
        <>
          <View
            key={attempt}
            style={{
              overflow: "hidden",
              flex: 1,
              width: "100%",
              justifyContent: "center",
              alignItems: "center",
            }}
            onLayout={({ nativeEvent: { layout } }) =>
              setSize({ width: layout.width, height: layout.height })
            }
          >
            <Animated.View
              style={{
                width: "100%",
                height: "100%",
                alignItems: "center",
                justifyContent: "center",
                transform: offset.getTranslateTransform(),
              }}
            >
              {photo}
            </Animated.View>
            {loading ? (
              <ActivityIndicator
                pointerEvents="none"
                style={{ position: "absolute" }}
                accessibilityLabel="جارٍ تحميل الصورة"
                color="white"
              />
            ) : null}
          </View>
          <Pressable
            accessibilityRole="button"
            style={styles.lightboxNavBtn}
            onPress={() => {
              offset.setValue({ x: 0, y: 0 });
              setZoom((v) => !v);
            }}
          >
            <Text style={{ color: "white" }}>
              {zoom ? "تصغير" : "تكبير ×2"}
            </Text>
          </Pressable>
        </>
      )}
    </View>
  );
}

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
    <View
      accessibilityViewIsModal
      style={[
        styles.lightboxBackdrop,
        {
          paddingBottom:
            lightbox.items.length === 1 ? Math.max(bottomInset, 12) : 0,
        },
      ]}
    >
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
            {formatArabicNumber(lightbox.index + 1)} من{" "}
            {formatArabicNumber(lightbox.items.length)}
          </Text>
        ) : null}
      </View>
      {currentItem ? (
        <MediaPreview
          key={`${currentItem.id}:${lightbox.index}`}
          item={currentItem}
          index={lightbox.index}
          move={(step) =>
            setLightbox((current) =>
              current && current.items[current.index + step]
                ? { ...current, index: current.index + step }
                : current,
            )
          }
        />
      ) : null}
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
