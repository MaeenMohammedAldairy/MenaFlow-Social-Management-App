import React, { useState } from "react";
import {
  ScrollView,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { Image } from "expo-image";
import type {
  WhatsAppLinkReviewItem as Review,
  WhatsAppLinkReviewMessagePreviewMediaItem as Media,
} from "@workspace/api-client-react";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { useColors } from "@/hooks/useColors";
import {
  formatArabicRelativeTime,
  formatArabicNumber as num,
} from "@/lib/formatting";
import { splitWhatsAppPriceLine } from "@/lib/source-message-groups";
import {
  absoluteLinkReviewMediaUrl,
  canAcceptReviews,
  formatSenderIdentity,
  linkEvidenceChips,
  reviewPhotoSelection,
  reviewTier,
} from "@/lib/whatsapp-link-review-copy";
import {
  RejectLinkButton,
  type LightboxMediaItem,
} from "./WhatsAppMessageGroupCard";

type Flags = Record<string, true>;
type Props = {
  items: Review[];
  details: boolean;
  onDetails: () => void;
  onClose: () => void;
  selected: Flags | null;
  excluded: Flags;
  unchecked: Record<string, Flags>;
  busy: boolean;
  onGroup?: (id: string) => void;
  onEdit: (items: Review[]) => void;
  onToggle: (id: string) => void;
  onPhoto: (id: string, messageId: string, startAlbum?: string[]) => void;
  onOpen: (media: LightboxMediaItem[], index: number) => void;
  onDecision: (
    decision: "accepted" | "dismissed" | "rejected",
    items: Review[],
  ) => void;
};

function ReviewText({ text }: { text: string }) {
  const colors = useColors();
  const [expanded, setExpanded] = useState(false);
  const long = text.length > 96 || text.split("\n").length > 3;
  return (
    <View>
      <Text
        style={[s.description, { color: colors.foreground }]}
        numberOfLines={long && !expanded ? 3 : undefined}
      >
        {text}
      </Text>
      {long && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
          style={s.link}
        >
          <Text style={[s.label, { color: colors.primary }]}>
            {expanded ? "عرض أقل" : "عرض النص كاملًا"}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

function preview(media: Media): LightboxMediaItem {
  return {
    ...media,
    url: absoluteLinkReviewMediaUrl(media.url),
    mediaType: media.mimeType?.startsWith("video/") ? "video" : "image",
  };
}

export function WhatsAppProductReviewCard({
  items,
  details,
  onDetails,
  onClose,
  selected,
  excluded,
  unchecked,
  busy,
  onGroup,
  onEdit,
  onToggle,
  onPhoto,
  onOpen,
  onDecision,
}: Props) {
  const c = useColors();
  const { fontScale, width: screenWidth } = useWindowDimensions();
  const [width, setWidth] = useState(0);

  const [broken, setBroken] = useState<Flags>({});
  const wide = width >= 640 && fontScale <= 1.35;
  const first = items[0];
  const source = first.sourceMessage;
  const { priceLine, description } = splitWhatsAppPriceLine(source.text || "");
  const sender = formatSenderIdentity({
    displayName: source.senderName,
    senderKey: source.senderId || "مرسل غير معروف",
  });
  // Contested group (strict plan Phase 4): two or more conflict-tier
  // candidates for one source. They render as rows of ONE decision card,
  // and conflict rows start excluded so the merchant consciously picks the
  // right photos instead of accepting both by default.
  const contested =
    items.filter((item) => reviewTier(item) === "conflict").length >= 2;
  const rows = items.map((item, index) => {
    const { ids, checked, valid } = reviewPhotoSelection(
      item,
      unchecked[item.id],
    );
    const media = item.candidateMessage?.media ?? [];
    const evidence = item.evidence ?? {};
    const incomplete =
      typeof evidence.analyzedImages === "number" &&
      typeof evidence.expectedImages === "number" &&
      evidence.analyzedImages < evidence.expectedImages;
    const chips = linkEvidenceChips(item);
    const warning = incomplete
      ? "تحليل الصور غير مكتمل"
      : evidence.analysisPaused
        ? "التحليل متوقف مؤقتًا"
        : evidence.note
          ? chips[0]
          : null;
    return {
      item,
      n: num(index + 1),
      ids,
      checked,
      valid,
      media,
      warning,
      chips,
      included: selected
        ? Boolean(selected[item.id])
        : !excluded[item.id] &&
          !(contested && reviewTier(item) === "conflict"),
    };
  });
  const chosen = rows.filter((row) => row.included).map((row) => row.item);
  const valid = canAcceptReviews(chosen, unchecked);
  const photos = rows.flatMap((row) =>
    row.media.map((media) => ({
      row,
      media,
      checked:
        row.included &&
        (row.ids.length < 2 || row.checked.includes(media.messageId)),
    })),
  );
  const albumMedia = photos.map((p) => p.media);
  const count = photos.filter((p) => p.checked).length;
  const hasVideo = photos.some((p) => p.media.mimeType?.startsWith("video/"));
  const columns = Math.min(
    photos.length,
    width && width < 279 ? 2 : !wide && width > 440 ? 4 : 3,
  );
  const colWidth = `${100 / Math.max(columns, 1)}%` as const;
  const fg = { color: c.foreground },
    muted = { color: c.mutedForeground },
    primary = { color: c.primary };
  const border = { borderColor: c.border };
  function toggleMedia(row: (typeof rows)[number], messageId: string) {
    if (row.ids.length < 2 || !row.included) onToggle(row.item.id);
    if (row.ids.length > 1)
      onPhoto(row.item.id, messageId, row.included ? undefined : row.ids);
  }
  function check(label: string, checked: boolean, toggle: () => void) {
    return (
      <Pressable
        accessibilityRole="checkbox"
        aria-checked={checked}
        accessibilityLabel={label}
        accessibilityState={{ checked, disabled: busy }}
        disabled={busy}
        onPress={toggle}
        style={s.checkTarget}
      >
        <View
          style={[
            s.check,
            {
              backgroundColor: checked ? c.primary : c.card,
              borderColor: checked ? c.card : c.controlBorder,
            },
          ]}
        >
          {checked && (
            <Icon name="check" size={15} color={c.primaryForeground} />
          )}
        </View>
      </Pressable>
    );
  }
  function thumb(
    media: Media,
    pictureIndex: number,
    album: Media[],
    label: string,
  ) {
    const video = media.mimeType?.startsWith("video/");
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={() => onOpen(album.map(preview), pictureIndex)}
        style={[StyleSheet.absoluteFill, s.center]}
      >
        {video || broken[media.id] ? (
          <Icon
            name={video ? "play" : "wifi-off"}
            size={24}
            color={c.foreground}
          />
        ) : (
          <Image
            style={StyleSheet.absoluteFill}
            contentFit="contain"
            cachePolicy="memory-disk"
            source={{ uri: absoluteLinkReviewMediaUrl(media.url) }}
            onError={() => setBroken((prev) => ({ ...prev, [media.id]: true }))}
          />
        )}
      </Pressable>
    );
  }
  const approval = (
    <Pressable
      accessibilityRole="button"
      disabled={!valid || busy}
      accessibilityState={{ disabled: !valid || busy }}
      onPress={() => onDecision("accepted", chosen)}
      style={[
        s.accept,
        {
          backgroundColor: c.primary,
          opacity: valid && !busy ? 1 : 0.5,
        },
      ]}
    >
      <Icon name="check" size={18} color={c.primaryForeground} />
      <Text style={[s.acceptLabel, { color: c.primaryForeground }]}>
        {details
          ? `اعتماد المحدّد (${num(chosen.length)})`
          : `اعتماد تجميع المنتج (${num(chosen.length)})`}
      </Text>
    </Pressable>
  );
  if (details)
    return (
      <>
        <View
          style={[
            s.row,
            s.between,
            border,
            { borderBottomWidth: 1, paddingHorizontal: 14, paddingVertical: 6 },
          ]}
        >
          <Text accessibilityRole="header" style={[s.title, fg]}>
            تحليل الاقتراحات ({num(items.length)})
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="إغلاق تفاصيل الاقتراحات"
            onPress={onClose}
            style={[s.checkTarget, s.center]}
          >
            <Icon name="x" size={21} color={c.foreground} />
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={{ padding: 12, gap: 10 }}>
          {rows.map(
            ({
              item,
              n,
              media,
              chips,
              included,
              valid: ready,
              ids,
              checked,
            }) => (
              <View
                key={item.id}
                style={[
                  s.detail,
                  {
                    backgroundColor: c.secondary,
                    borderColor: included ? c.primary : c.border,
                  },
                ]}
              >
                <View style={s.row}>
                  {check(`تضمين الاقتراح ${n}`, included, () =>
                    onToggle(item.id),
                  )}
                  <View style={{ flex: 1 }}>
                    <Text style={[s.label, fg]}>اقتراح {n}</Text>
                    {ids.length > 1 && (
                      <Text
                        style={[s.small, muted]}
                      >{`المحدّد: ${num(checked.length)} من ${num(ids.length)}`}</Text>
                    )}
                  </View>
                  {media.length > 0 && (
                    <View style={s.detailThumb}>
                      {thumb(media[0], 0, media, `معاينة الاقتراح ${n}`)}
                    </View>
                  )}
                </View>
                {item.candidateMessage?.text && (
                  <Text numberOfLines={2} style={[s.small, fg]}>
                    {item.candidateMessage.text}
                  </Text>
                )}
                <Text style={[s.small, fg]}>{chips.join(" · ")}</Text>
                {included && !ready && (
                  <Text style={[s.small, { color: c.destructive }]}>
                    اختر صورة من البطاقة أو ألغِ تحديد الاقتراح.
                  </Text>
                )}
                {!selected && (
                  <View style={[s.detailActions, border]}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`ربط الاقتراح ${n} فقط`}
                      disabled={!included || !ready || busy}
                      onPress={() => onDecision("accepted", [item])}
                      style={[
                        s.detailAction,
                        { opacity: included && ready && !busy ? 1 : 0.45 },
                      ]}
                    >
                      <Text style={[s.label, primary]}>ربط هذا فقط</Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`إخفاء الاقتراح ${n}`}
                      accessibilityHint="يمكن إعادة الربط من مُخفاة"
                      disabled={busy}
                      onPress={() => onDecision("dismissed", [item])}
                      style={s.detailAction}
                    >
                      <Text style={[s.label, fg]}>إخفاء</Text>
                    </Pressable>
                    <RejectLinkButton
                      source={source.text || sender}
                      candidate={
                        item.candidateMessage?.text ||
                        `المرفقات: ${num(media.length)}`
                      }
                      number={n}
                      disabled={busy}
                      onReject={() => onDecision("rejected", [item])}
                    />
                  </View>
                )}
              </View>
            ),
          )}
        </ScrollView>
        <View
          style={[s.footer, border, { paddingHorizontal: 12, paddingTop: 10 }]}
        >
          {selected ? (
            <Pressable
              accessibilityRole="button"
              style={s.detailsButton}
              onPress={onClose}
            >
              <Text style={[s.label, primary]}>
                متابعة التحديد ({num(chosen.length)})
              </Text>
            </Pressable>
          ) : (
            approval
          )}
        </View>
      </>
    );
  return (
    <View
      style={[
        s.card,
        border,
        screenWidth < 360 && { paddingHorizontal: 8 },
        { backgroundColor: c.card },
      ]}
    >
      <View style={[s.row, s.between]}>
        <View style={s.row}>
          <Icon name="package" size={19} color={c.primary} />
          <Text style={[s.title, fg]}>تجميع منتج</Text>
        </View>
        <Text
          style={[
            s.badge,
            { color: c.accentForeground, backgroundColor: c.accent },
          ]}
        >{`الاقتراحات: ${num(chosen.length)} من ${num(items.length)}`}</Text>
      </View>
      {contested ? (
        <Text style={[s.small, { color: c.warning }]}>
          تعارض: أكثر من اقتراح لهذا العرض — فعّل الصور الصحيحة فقط قبل
          الاعتماد.
        </Text>
      ) : null}
      <View
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        style={[s.body, wide && s.split]}
      >
        <View style={[s.summary, wide && s.side]}>
          <View style={[s.row, s.between]}>
            <Text style={[s.sender, fg]}>{sender}</Text>
            <Text style={[s.small, muted]}>
              {formatArabicRelativeTime(source.timestamp)}
            </Text>
          </View>
          {onGroup && first.groupSubject ? (
            <Pressable
              accessibilityRole="button"
              style={s.link}
              onPress={() => onGroup(first.groupId)}
            >
              <Text style={primary}>{first.groupSubject} ‹</Text>
            </Pressable>
          ) : null}
          {priceLine && <Text style={[s.price, primary]}>{priceLine}</Text>}
          {description ? (
            <ReviewText text={description} />
          ) : source.media.length || priceLine ? null : (
            <Text style={muted}>رسالة بلا نص</Text>
          )}
          {source.media.length > 0 && (
            <View style={s.wrap}>
              {source.media.map((media, i) => (
                <View
                  key={media.id}
                  style={[s.source, { backgroundColor: c.secondary }]}
                >
                  {thumb(
                    media,
                    i,
                    source.media,
                    `معاينة مرفق الرسالة الأساسية ${i + 1}`,
                  )}
                </View>
              ))}
            </View>
          )}
        </View>
        <View style={[s.summary, wide && s.gallery]}>
          {photos.length > 0 && (
            <>
              <View style={[s.row, s.between]}>
                <Text style={[s.label, fg]}>
                  {hasVideo ? "الوسائط المقترحة" : "الصور المقترحة"}
                </Text>
                <Text
                  accessibilityLiveRegion="polite"
                  style={[s.label, primary]}
                >{`${num(count)} من ${num(photos.length)} محددة`}</Text>
              </View>
              <View style={s.grid}>
                {photos.map(({ row, media, checked }, i) => {
                  return (
                    <View
                      key={`${row.item.id}:${media.id}`}
                      style={{ width: colWidth, padding: 3 }}
                    >
                      <View
                        style={[
                          s.tile,
                          {
                            backgroundColor: c.secondary,
                            borderColor: checked ? c.primary : c.border,
                          },
                        ]}
                      >
                        <View
                          style={[
                            StyleSheet.absoluteFill,
                            { opacity: checked ? 1 : 0.48 },
                          ]}
                        >
                          {thumb(
                            media,
                            i,
                            albumMedia,
                            `معاينة الوسيط ${i + 1} من الاقتراح ${row.n}`,
                          )}
                        </View>
                        <Text
                          pointerEvents="none"
                          style={[
                            s.index,
                            { backgroundColor: c.card, color: c.foreground },
                          ]}
                        >
                          {row.n}
                        </Text>
                        <View style={s.corner}>
                          {check(
                            `تحديد الوسيط ${i + 1} من الاقتراح ${row.n}`,
                            checked,
                            () => toggleMedia(row, media.messageId),
                          )}
                        </View>
                      </View>
                    </View>
                  );
                })}
              </View>
            </>
          )}
          {rows.map((row) => {
            const { item, n, media, included, ids, checked } = row;
            const caption = item.candidateMessage?.text;
            const missing = ids.filter(
              (id) => !media.some((m) => m.messageId === id),
            );
            if (
              !caption &&
              media.length &&
              !missing.length &&
              !(selected && ids.length > 1)
            )
              return null;
            return (
              <View key={item.id} style={[s.caption, border]}>
                <View style={s.row}>
                  {check(`تحديد الاقتراح ${n}`, included, () =>
                    onToggle(item.id),
                  )}
                  <Text style={[s.label, fg]}>{`الاقتراح ${n}`}</Text>
                  {ids.length > 1 && (
                    <Text
                      style={muted}
                    >{`${included ? checked.length : 0}/${ids.length}`}</Text>
                  )}
                </View>
                {caption && <ReviewText text={caption} />}
                {!caption && !media.length && (
                  <Text style={muted}>لا توجد معاينة لهذا الاقتراح</Text>
                )}
                {ids.length > 1 &&
                  missing.map((id) => (
                    <View key={id} style={s.row}>
                      {check(
                        `تحديد مرفق ${ids.indexOf(id) + 1} دون معاينة`,
                        included && checked.includes(id),
                        () => toggleMedia(row, id),
                      )}
                      <Text style={[s.small, muted]}>
                        مرفق {ids.indexOf(id) + 1} بلا معاينة
                      </Text>
                    </View>
                  ))}
              </View>
            );
          })}
        </View>
      </View>
      {rows.map(({ item, warning, valid: ready, included, n }) => {
        const issue = [
          warning,
          included && !ready
            ? "اختر صورة من الألبوم أو ألغِ تحديد الاقتراح."
            : null,
        ]
          .filter(Boolean)
          .join(" · ");
        return issue ? (
          <Text
            key={item.id}
            style={[s.warning, fg, { backgroundColor: c.warningSoft }]}
          >
            تنبيه · الاقتراح {n}: {issue}
          </Text>
        ) : null;
      })}
      <View style={[s.footer, border]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`تفاصيل الاقتراحات (${num(items.length)})`}
          accessibilityHint="عرض التحليل وخيارات الربط لكل اقتراح"
          onPress={onDetails}
          style={({ pressed }) => [
            s.detailsButton,
            { backgroundColor: c.accent, opacity: pressed ? 0.7 : 1 },
          ]}
        >
          <Icon name="bar-chart-2" size={17} color={c.accentForeground} />
          <Text style={[s.label, { color: c.accentForeground }]}>
            تفاصيل الاقتراحات ({num(items.length)})
          </Text>
          <Icon name="chevron-left" size={16} color={c.accentForeground} />
        </Pressable>
        {!selected && (
          <>
            {approval}{" "}
            <View style={s.row}>
              <Pressable
                accessibilityRole="button"
                style={s.secondary}
                disabled={busy}
                onPress={() => onEdit(chosen)}
              >
                <Text style={[s.label, primary]}>تعديل التحديد</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                style={[s.secondary, { opacity: chosen.length ? 1 : 0.5 }]}
                disabled={busy || !chosen.length}
                onPress={() => onDecision("dismissed", chosen)}
              >
                <Text
                  style={[s.label, muted]}
                >{`إخفاء (${num(chosen.length)})`}</Text>
              </Pressable>
            </View>
          </>
        )}
      </View>
    </View>
  );
}
const s = StyleSheet.create({
  card: {
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 2,
    borderWidth: 1,
    borderRadius: 18,
    gap: 10,
  },
  row: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  between: { justifyContent: "space-between" },
  center: { alignItems: "center", justifyContent: "center" },
  title: { fontSize: 17, fontWeight: "800" },
  badge: {
    fontSize: 12,
    fontWeight: "700",
    borderRadius: 16,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  body: { gap: 10 },
  split: { flexDirection: "row", gap: 24 },
  summary: { gap: 4, minWidth: 0 },
  side: { flex: 1 },
  gallery: { flex: 1.2 },
  sender: { fontSize: 14, fontWeight: "700", flexShrink: 1 },
  price: { fontSize: 16, fontWeight: "800" },
  description: { fontSize: 14, lineHeight: 23, textAlign: "right" },
  small: { fontSize: 13, lineHeight: 21 },
  label: { fontSize: 13, fontWeight: "700", flexShrink: 1 },
  link: { minHeight: 44, justifyContent: "center" },
  detailsButton: {
    minHeight: 46,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    borderRadius: 12,
    marginVertical: 8,
  },
  detailThumb: { width: 52, height: 52, overflow: "hidden", borderRadius: 10 },
  detailAction: {
    minWidth: 50,
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 4,
  },
  wrap: { flexDirection: "row", gap: 14, flexWrap: "wrap" },
  detailActions: {
    flexDirection: "row",
    gap: 8,
    flexWrap: "wrap",
    justifyContent: "space-between",
    borderTopWidth: 1,
    paddingTop: 6,
  },
  source: { width: 85, height: 85, overflow: "hidden", borderRadius: 10 },
  grid: { flexDirection: "row", flexWrap: "wrap", marginHorizontal: -3 },
  tile: {
    width: "100%",
    aspectRatio: 1,
    maxHeight: 184,
    borderRadius: 12,
    borderWidth: 1.5,
    overflow: "hidden",
  },
  index: {
    position: "absolute",
    bottom: 4,
    right: 4,
    fontSize: 12,
    fontWeight: "700",
    minWidth: 21,
    textAlign: "center",
    borderRadius: 7,
  },
  corner: { position: "absolute", left: 0, top: 0 },
  checkTarget: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  check: {
    width: 24,
    height: 24,
    borderWidth: 1.5,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  caption: { borderTopWidth: 1, paddingBottom: 4 },
  footer: { borderTopWidth: 1 },
  detail: {
    borderRadius: 12,
    paddingHorizontal: 12,
    gap: 6,
    paddingVertical: 8,
    borderWidth: 1,
  },
  warning: { borderRadius: 10, padding: 10, fontSize: 13, lineHeight: 21 },
  accept: {
    minHeight: 46,
    borderRadius: 12,
    flexDirection: "row",
    gap: 6,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 8,
  },
  acceptLabel: {
    fontSize: 14,
    fontWeight: "800",
    textAlign: "center",
    flexShrink: 1,
  },
  secondary: {
    flex: 1,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
});
