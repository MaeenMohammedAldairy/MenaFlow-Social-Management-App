import React, { useEffect, useRef, useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { AppImage } from "@/components/AppImage";
import { showAppNotice } from "@/components/AppFeedback";
import { CairoText as Text } from "@/components/CairoTypography";
import {
  LucideIcon as Icon,
  type LucideIconName,
} from "@/components/LucideIcon";
import { MediaPreviewModal } from "@/components/sources/MediaPreviewModal";
import { useColors } from "@/hooks/useColors";
import { mediaUrlForApp } from "@/lib/content-utils";
import { formatArabicNumber } from "@/lib/formatting";
import {
  PRODUCT_MEDIA_LIMIT,
  type MergedDraftMedia,
} from "@/lib/product-editor";

function GalleryChip({
  label,
  icon,
  onPress,
  disabled = false,
  destructive = false,
}: {
  label: string;
  icon: LucideIconName;
  onPress: () => void;
  disabled?: boolean;
  destructive?: boolean;
}) {
  const colors = useColors();
  const foreground = destructive ? colors.destructive : colors.primary;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        {
          backgroundColor: destructive
            ? colors.destructiveSoft
            : colors.background,
          borderColor: destructive ? colors.destructive : colors.controlBorder,
          opacity: disabled ? 0.45 : pressed ? 0.78 : 1,
        },
      ]}
    >
      <Icon name={icon} size={14} color={foreground} />
      <Text style={[styles.chipText, { color: foreground }]}>{label}</Text>
    </Pressable>
  );
}

export function ProductMediaGallery({
  items,
  editing,
  busy,
  mediaUploading,
  error,
  onAdd,
  onRemove,
  onMove,
  onRefreshPreviews,
}: {
  items: readonly MergedDraftMedia[];
  editing: boolean;
  busy: boolean;
  mediaUploading: boolean;
  error?: string | null;
  onAdd: () => void;
  onRemove: (id: string) => void;
  onMove: (id: string, target: "main" | "earlier" | "later") => void;
  onRefreshPreviews?: () => void;
}) {
  const colors = useColors();
  const [selectedId, setSelectedId] = useState<string | null>(
    items[0]?.id ?? null,
  );
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [failedId, setFailedId] = useState<string | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const refreshAttempts = useRef(new Map<string, number>());

  const selectedIndex = Math.max(
    0,
    items.findIndex((item) => item.id === selectedId),
  );
  const selected = items[selectedIndex] ?? null;

  useEffect(() => {
    if (!items.length) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (!selectedId || !items.some((item) => item.id === selectedId)) {
      setSelectedId(items[0]!.id);
    }
  }, [items, selectedId]);

  const requestFreshPreviews = (mediaId: string) => {
    const last = refreshAttempts.current.get(mediaId) ?? 0;
    if (Date.now() - last < 15_000) return;
    refreshAttempts.current.set(mediaId, Date.now());
    onRefreshPreviews?.();
  };

  const handleStageError = (item: MergedDraftMedia) => {
    setFailedId(item.id);
    setFailedUrl(item.url);
    requestFreshPreviews(item.id);
  };

  const retryItem = (item: MergedDraftMedia) => {
    setFailedId(null);
    setFailedUrl(null);
    // `AppImage` memoizes a failed URI; remounting lets the exact same public
    // URL retry after a transient network error, not only a fresh signed URL.
    setRetryNonce((value) => value + 1);
    refreshAttempts.current.delete(item.id);
    onRefreshPreviews?.();
  };

  const openVideo = (item: MergedDraftMedia) => {
    if (!item.url) return;
    void Linking.openURL(mediaUrlForApp(item.url)).catch(() => {
      showAppNotice({
        title: "تعذّر فتح الفيديو",
        message: "حدّث الصفحة للحصول على رابط جديد ثم أعد المحاولة.",
        tone: "error",
      });
      requestFreshPreviews(item.id);
    });
  };

  const stageFailed =
    Boolean(selected?.missing || !selected?.url) ||
    (selected?.id === failedId && selected?.url === failedUrl);
  const showRetryAction = Boolean(selected?.missing || !selected?.url);

  return (
    <View style={styles.container}>
      <View style={styles.headingRow}>
        <Text style={[styles.heading, { color: colors.foreground }]}>
          صور وفيديوهات المنتج
        </Text>
        <Text style={[styles.counter, { color: colors.mutedForeground }]}>
          {formatArabicNumber(items.length)} /{" "}
          {formatArabicNumber(PRODUCT_MEDIA_LIMIT)}
        </Text>
      </View>

      {selected ? (
        <View
          style={[
            styles.stage,
            {
              backgroundColor: colors.secondary,
              borderColor: error ? colors.destructive : colors.border,
            },
          ]}
        >
          {stageFailed ? (
            <View style={styles.stageFallback}>
              <Icon name="image" size={30} color={colors.mutedForeground} />
              <Text
                style={[styles.fallbackTitle, { color: colors.foreground }]}
              >
                تعذّرت معاينة هذا الوسيط
              </Text>
              <Text
                style={[styles.fallbackBody, { color: colors.mutedForeground }]}
              >
                {showRetryAction
                  ? "قد يكون الملف قيد التجهيز أو لم يعد متاحًا. أعد المحاولة أو أزله."
                  : "انتهت صلاحية الرابط أو تعذّر التحميل. أعد المحاولة للحصول على رابط جديد."}
              </Text>
              {onRefreshPreviews ? (
                <GalleryChip
                  label="إعادة محاولة التحميل"
                  icon="refresh-cw"
                  onPress={() => retryItem(selected)}
                  disabled={busy}
                />
              ) : null}
            </View>
          ) : selected.mediaType === "video" ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`فتح فيديو المنتج ${formatArabicNumber(selectedIndex + 1)}`}
              onPress={() => openVideo(selected)}
              style={({ pressed }) => [
                styles.stagePressable,
                { opacity: pressed ? 0.82 : 1 },
              ]}
            >
              <View
                style={[
                  styles.videoBadge,
                  { backgroundColor: colors.card, borderColor: colors.border },
                ]}
              >
                <Icon name="play" size={30} color={colors.primary} />
                <Text style={[styles.videoText, { color: colors.primary }]}>
                  اضغط لفتح الفيديو
                </Text>
              </View>
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`تكبير صورة المنتج ${formatArabicNumber(selectedIndex + 1)}`}
              onPress={() => setLightboxUrl(mediaUrlForApp(selected.url!))}
              style={styles.stagePressable}
            >
              <AppImage
                key={`${selected.id}:${retryNonce}`}
                uri={mediaUrlForApp(selected.url!)}
                label={`صورة المنتج ${formatArabicNumber(selectedIndex + 1)}`}
                style={styles.stageImage}
                contentFit="cover"
                priority="high"
                onError={() => handleStageError(selected)}
              />
            </Pressable>
          )}

          <View style={styles.stageTopRow} pointerEvents="none">
            {selectedIndex === 0 ? (
              <View
                style={[
                  styles.stagePill,
                  { backgroundColor: colors.mediaOverlay },
                ]}
              >
                <Text
                  style={[
                    styles.stagePillText,
                    { color: colors.mediaOverlayForeground },
                  ]}
                >
                  الرئيسية
                </Text>
              </View>
            ) : (
              <View />
            )}
            <View
              style={[
                styles.stagePill,
                { backgroundColor: colors.mediaOverlay },
              ]}
            >
              <Text
                style={[
                  styles.stagePillText,
                  { color: colors.mediaOverlayForeground },
                ]}
              >
                {formatArabicNumber(selectedIndex + 1)} /{" "}
                {formatArabicNumber(items.length)}
              </Text>
            </View>
          </View>
        </View>
      ) : (
        <View
          style={[
            styles.emptyStage,
            {
              backgroundColor: colors.secondary,
              borderColor: error ? colors.destructive : colors.border,
            },
          ]}
        >
          <Icon name="image" size={28} color={colors.mutedForeground} />
          <Text
            style={[styles.fallbackBody, { color: colors.mutedForeground }]}
          >
            {editing
              ? "أضف صورة أو فيديو واحدًا على الأقل ليصبح المنتج جاهزًا للنشر."
              : "لم تُضف وسائط لهذا المنتج بعد."}
          </Text>
        </View>
      )}

      {items.length > 1 || (editing && items.length > 0) ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.thumbRow}
        >
          {items.map((item, index) => {
            const active = item.id === selected?.id;
            const label = `وسيط المنتج ${formatArabicNumber(index + 1)} من ${formatArabicNumber(items.length)}${index === 0 ? "، الرئيسية" : ""}`;
            return (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityState={{ selected: active }}
                onPress={() => {
                  setSelectedId(item.id);
                  setFailedId(null);
                  setFailedUrl(null);
                  setRetryNonce((value) => value + 1);
                }}
                style={({ pressed }) => [
                  styles.thumb,
                  {
                    backgroundColor: colors.muted,
                    borderColor: active ? colors.primary : colors.border,
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
              >
                {item.url && !item.missing ? (
                  item.mediaType === "video" ? (
                    <View style={styles.thumbCenter}>
                      <Icon name="play" size={20} color={colors.primary} />
                    </View>
                  ) : (
                    <AppImage
                      uri={mediaUrlForApp(item.url)}
                      label={label}
                      style={styles.thumbImage}
                      priority={index < 4 ? "normal" : "low"}
                      onError={() => requestFreshPreviews(item.id)}
                    />
                  )
                ) : (
                  <View style={styles.thumbCenter}>
                    <Icon
                      name="alert-circle"
                      size={18}
                      color={colors.warning}
                    />
                  </View>
                )}
                {index === 0 ? (
                  <View
                    style={[
                      styles.mainDot,
                      { backgroundColor: colors.primary },
                    ]}
                  >
                    <Icon
                      name="check"
                      size={11}
                      color={colors.primaryForeground}
                    />
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}

      {editing && selected ? (
        <View style={styles.editRow}>
          <GalleryChip
            label="تعيين كرئيسية"
            icon="check"
            disabled={busy || selectedIndex === 0}
            onPress={() => onMove(selected.id, "main")}
          />
          <GalleryChip
            label="تقديم"
            icon="chevron-right"
            disabled={busy || selectedIndex === 0}
            onPress={() => onMove(selected.id, "earlier")}
          />
          <GalleryChip
            label="تأخير"
            icon="chevron-left"
            disabled={busy || selectedIndex >= items.length - 1}
            onPress={() => onMove(selected.id, "later")}
          />
          <GalleryChip
            label="إزالة"
            icon="trash-2"
            destructive
            disabled={busy}
            onPress={() => onRemove(selected.id)}
          />
        </View>
      ) : null}

      {editing ? (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="اختيار صور أو فيديوهات للمنتج"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            onPress={onAdd}
            style={({ pressed }) => [
              styles.addButton,
              {
                backgroundColor: colors.background,
                borderColor: error ? colors.destructive : colors.controlBorder,
                opacity: pressed && !busy ? 0.8 : 1,
              },
            ]}
          >
            <Icon
              name={mediaUploading ? "refresh-cw" : "plus"}
              size={17}
              color={colors.primary}
            />
            <Text style={[styles.addText, { color: colors.primary }]}>
              {mediaUploading
                ? "جارٍ رفع الوسائط…"
                : "اختيار صور أو فيديوهات من الجهاز"}
            </Text>
          </Pressable>
          {items.length >= PRODUCT_MEDIA_LIMIT - 2 ? (
            <Text style={[styles.hint, { color: colors.mutedForeground }]}>
              {items.length >= PRODUCT_MEDIA_LIMIT
                ? `بلغت الحد الأقصى (${formatArabicNumber(PRODUCT_MEDIA_LIMIT)} وسيطًا). أزل وسيطًا لإضافة غيره.`
                : `يمكنك إضافة ${formatArabicNumber(PRODUCT_MEDIA_LIMIT - items.length)} وسيطًا إضافيًا فقط.`}
            </Text>
          ) : null}
        </>
      ) : null}

      {error ? (
        <Text
          accessibilityRole="alert"
          style={[styles.hint, { color: colors.destructive }]}
        >
          {error}
        </Text>
      ) : null}

      <MediaPreviewModal
        url={lightboxUrl}
        onClose={() => setLightboxUrl(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 10 },
  headingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  heading: { fontSize: 14, fontWeight: "700", textAlign: "right" },
  counter: { fontSize: 12, fontWeight: "700" },
  stage: {
    height: 240,
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
  },
  stagePressable: { flex: 1, alignItems: "center", justifyContent: "center" },
  stageImage: { width: "100%", height: "100%" },
  stageFallback: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    padding: 18,
  },
  fallbackTitle: { fontSize: 14, fontWeight: "700", textAlign: "center" },
  fallbackBody: {
    fontSize: 12.5,
    lineHeight: 19,
    textAlign: "center",
    maxWidth: 320,
  },
  videoBadge: {
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderRadius: 14,
    borderWidth: 1,
  },
  videoText: { fontSize: 13, fontWeight: "700" },
  stageTopRow: {
    position: "absolute",
    top: 10,
    start: 10,
    end: 10,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  stagePill: {
    borderRadius: 9,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  stagePillText: { fontSize: 11.5, fontWeight: "700" },
  emptyStage: {
    minHeight: 132,
    borderRadius: 14,
    borderWidth: 1,
    borderStyle: "dashed",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    padding: 16,
  },
  thumbRow: { flexDirection: "row", gap: 8, paddingVertical: 2 },
  thumb: {
    width: 64,
    height: 64,
    borderRadius: 10,
    borderWidth: 2,
    overflow: "hidden",
  },
  thumbImage: { width: "100%", height: "100%" },
  thumbCenter: { flex: 1, alignItems: "center", justifyContent: "center" },
  mainDot: {
    position: "absolute",
    bottom: 4,
    end: 4,
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  editRow: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  chip: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    borderWidth: 1,
    borderRadius: 11,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  chipText: { fontSize: 12.5, fontWeight: "700" },
  addButton: {
    minHeight: 46,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  addText: { fontSize: 13.5, fontWeight: "700" },
  hint: { fontSize: 12, lineHeight: 18, textAlign: "right" },
});
