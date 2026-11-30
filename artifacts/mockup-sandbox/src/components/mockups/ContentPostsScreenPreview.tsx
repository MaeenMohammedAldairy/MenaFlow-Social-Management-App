import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BarChart3,
  Bookmark,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronLeft,
  Circle,
  Clock,
  Eye,
  FileText,
  Filter,
  Heart,
  Inbox,
  Layers,
  Loader2,
  MessageCircle,
  Moon,
  MoreHorizontal,
  MousePointer,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Share2,
  Smartphone,
  Sparkles,
  Sun,
  Trash2,
  Undo2,
  Users,
  Video,
  X,
  Zap,
} from "lucide-react";
import {
  CHANNEL_COLOR,
  CHANNEL_LABEL,
  DESIGN_NOTES,
  STATUS_META,
  TAB_FILTER,
  createDemoPosts,
  formatCount,
  pluralArabicPosts,
  primaryActionFor,
  toneStyle,
  type DemoChannel,
  type DemoPost,
  type DemoPostStatus,
  type TabId,
  type ThemeMode,
} from "./_contentPostsData";
import { MENA_COLORS } from "./_menaflowGroupSyncData";

const BASE_PATH = import.meta.env.BASE_URL.replace(/\/$/, "");
const mediaUrl = (file: string) => `${BASE_PATH}/demo-media/${file}`;

type ViewMode = "proposed" | "current";
type SortMode = "priority" | "newest";
type PlatformFilter = "all" | DemoChannel;

interface ToastState {
  id: number;
  message: string;
  tone: "success" | "info" | "warning";
  actionLabel?: string;
  onAction?: () => void;
}

const STATUS_PRIORITY: Record<DemoPostStatus, number> = {
  review: 0,
  failed: 1,
  scheduled: 2,
  publishing: 3,
  approved: 4,
  draft: 5,
  published: 6,
};

/* ------------------------------------------------------------------ */
/* Brand glyphs                                                        */
/* ------------------------------------------------------------------ */

function BrandGlyph({ channel, size = 14 }: { channel: DemoChannel; size?: number }) {
  const color = CHANNEL_COLOR[channel];
  if (channel === "facebook") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill={color} aria-hidden>
        <path d="M22 12.06C22 6.5 17.52 2 12 2S2 6.5 2 12.06c0 5 3.66 9.15 8.44 9.94v-7.03H7.9v-2.9h2.54V9.85c0-2.52 1.5-3.9 3.77-3.9 1.1 0 2.24.2 2.24.2v2.46h-1.26c-1.24 0-1.63.78-1.63 1.57v1.89h2.78l-.45 2.9h-2.33V22c4.78-.79 8.44-4.93 8.44-9.94Z" />
      </svg>
    );
  }
  if (channel === "instagram") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} aria-hidden>
        <rect x={2} y={2} width={20} height={20} rx={5} />
        <circle cx={12} cy={12} r={4.2} />
        <circle cx={17.4} cy={6.6} r={1.3} fill={color} stroke="none" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={color} aria-hidden>
      <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 2a8 8 0 1 1-4.1 14.8l-.4-.2-2.6.7.7-2.5-.2-.4A8 8 0 0 1 12 4Zm-3.3 4.2c-.2 0-.5.1-.7.4-.2.3-.9.9-.9 2.1s.9 2.4 1 2.6c.1.2 1.7 2.8 4.3 3.8 2.1.8 2.5.7 3 .6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.1-1.2-.1-.1-.3-.2-.6-.3l-1.2-.6c-.2-.1-.3-.1-.5.1l-.7.9c-.1.2-.3.2-.5.1-.2-.1-1-.4-1.9-1.2-.7-.6-1.2-1.4-1.3-1.6-.1-.2 0-.3.1-.4l.4-.5c.1-.2.2-.3.2-.5.1-.2 0-.4 0-.5l-.6-1.4c-.1-.4-.3-.4-.5-.4h-.2Z" />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Small shared pieces                                                 */
/* ------------------------------------------------------------------ */

function StatusChip({
  status,
  colors,
  size = "sm",
}: {
  status: DemoPostStatus;
  colors: (typeof MENA_COLORS)["light"];
  size?: "sm" | "md";
}) {
  const meta = STATUS_META[status];
  const tone = toneStyle(meta.tone, colors);
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        background: tone.bg,
        color: tone.fg,
        borderRadius: 999,
        padding: size === "sm" ? "3px 9px" : "5px 12px",
        fontSize: size === "sm" ? 12 : 13,
        fontWeight: 700,
        whiteSpace: "nowrap",
      }}
    >
      <span style={{ width: 6, height: 6, borderRadius: 999, background: tone.dot }} />
      {meta.label}
    </span>
  );
}

function IconButton({
  label,
  onClick,
  children,
  colors,
  tone = "default",
  active = false,
}: {
  label: string;
  onClick?: () => void;
  children: React.ReactNode;
  colors: (typeof MENA_COLORS)["light"];
  tone?: "default" | "danger" | "primary";
  active?: boolean;
}) {
  const [hover, setHover] = useState(false);
  const fg =
    tone === "danger"
      ? colors.destructive
      : tone === "primary" || active
        ? colors.primary
        : colors.mutedForeground;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      className="mf-tap"
      style={{
        width: 44,
        height: 44,
        borderRadius: 12,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        border: `1px solid ${tone === "danger" && hover ? colors.destructive : colors.border}`,
        background:
          tone === "danger"
            ? hover
              ? colors.destructiveSoft
              : "transparent"
            : active || hover
              ? colors.accent
              : colors.card,
        color: fg,
        cursor: "pointer",
        transition: "all .15s ease",
      }}
    >
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Media block of the redesigned card                                  */
/* ------------------------------------------------------------------ */

function CardMedia({
  post,
  colors,
  onOpen,
}: {
  post: DemoPost;
  colors: (typeof MENA_COLORS)["light"];
  onOpen: () => void;
}) {
  const [hover, setHover] = useState(false);
  const first = post.media[0];
  const extra = post.media.length - 1;

  if (post.missing === "media") {
    return (
    <button
      type="button"
      aria-label="لا توجد وسائط — أضف صورة أو فيديو"
      onClick={onOpen}
      className="mf-tap"
      style={{
        width: "100%",
        height: 120,
        borderRadius: 14,
        border: `1.5px dashed ${colors.warning}`,
          background: colors.warningSoft,
          color: colors.warning,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
          cursor: "pointer",
          fontFamily: "inherit",
        }}
      >
        <Video size={22} />
        <span style={{ fontSize: 12.5, fontWeight: 700 }}>
          لا توجد وسائط — أضف صورة أو فيديو لنشر المنشور
        </span>
      </button>
    );
  }

  return (
    <button
      type="button"
      aria-label="فتح معاينة المنشور على المنصات"
      onClick={onOpen}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      className="mf-tap"
      style={{
        position: "relative",
        width: "100%",
        height: 176,
        borderRadius: 14,
        overflow: "hidden",
        border: "none",
        padding: 0,
        cursor: "pointer",
        background: colors.muted,
      }}
    >
      {first?.type === "image" ? (
        <img
          src={mediaUrl(first.url)}
          alt=""
          loading="lazy"
          decoding="async"
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            transform: hover ? "scale(1.03)" : "scale(1)",
            transition: "transform .35s ease",
          }}
        />
      ) : (
        <div
          style={{
            width: "100%",
            height: "100%",
            background: colors.accent,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            color: colors.primary,
          }}
        >
          {first?.type === "video" ? <Play size={30} /> : <FileText size={30} />}
          <span style={{ fontWeight: 700, fontSize: 13 }}>
            {first?.type === "video" ? `فيديو · ${first.duration ?? ""}` : "مستند"}
          </span>
        </div>
      )}

      {/* status chip over the media */}
      <span style={{ position: "absolute", top: 10, right: 10 }}>
        <StatusChip status={post.status} colors={colors} />
      </span>

      {extra > 0 && (
        <span
          style={{
            position: "absolute",
            top: 10,
            left: 10,
            background: "rgba(0,0,0,.62)",
            color: "#fff",
            borderRadius: 999,
            padding: "3px 10px",
            fontSize: 11.5,
            fontWeight: 700,
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
          }}
        >
          <Layers size={12} /> +{extra}
        </span>
      )}

      {post.status === "published" &&
        post.metrics &&
        post.metrics.likes + post.metrics.comments + post.metrics.shares > 0 && (
        <span
          style={{
            position: "absolute",
            bottom: 0,
            right: 0,
            left: 0,
            padding: "18px 12px 8px",
            background: "linear-gradient(transparent, rgba(0,0,0,.55))",
            color: "#fff",
            display: "flex",
            gap: 14,
            fontSize: 11.5,
            fontWeight: 700,
            justifyContent: "flex-start",
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <Heart size={12} fill="#fff" /> {formatCount(post.metrics.likes)}
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <MessageCircle size={12} /> {post.metrics.comments}
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <Share2 size={12} /> {post.metrics.shares}
          </span>
        </span>
      )}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Per-channel result chips                                            */
/* ------------------------------------------------------------------ */

function ChannelRow({ post, colors }: { post: DemoPost; colors: (typeof MENA_COLORS)["light"] }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
      {post.channels.map((channel) => {
        const result = post.channelResults[channel];
        const state = result?.state ?? "idle";
        const tone =
          state === "published"
            ? { bg: colors.accent, fg: colors.accentForeground }
            : state === "failed"
              ? { bg: colors.destructiveSoft, fg: colors.destructive }
              : state === "pending"
                ? { bg: colors.blueSoft, fg: colors.blue }
                : { bg: colors.secondary, fg: colors.secondaryForeground };
        const stateLabel =
          state === "published"
            ? "نُشر"
            : state === "failed"
              ? "فشل"
              : state === "pending"
                ? "جارٍ"
                : post.status === "draft"
                  ? "مسودة"
                  : post.status === "approved"
                    ? "معتمد"
                    : post.status === "scheduled"
                      ? "مجدول"
                      : "بانتظار النشر";
        return (
          <span
            key={channel}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              background: tone.bg,
              color: tone.fg,
              borderRadius: 10,
              padding: "4px 8px",
              fontSize: 12,
              fontWeight: 700,
            }}
          >
            <BrandGlyph channel={channel} size={12} />
            {CHANNEL_LABEL[channel]}
            <span style={{ opacity: 0.75 }}>· {stateLabel}</span>
          </span>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Redesigned post card (the proposal)                                 */
/* ------------------------------------------------------------------ */

function ProposedPostCard({
  post,
  colors,
  selectionMode,
  selected,
  onToggleSelect,
  onLongPress,
  onOpenPreview,
  onPrimary,
  onEdit,
  onSchedule,
  onDelete,
}: {
  post: DemoPost;
  colors: (typeof MENA_COLORS)["light"];
  selectionMode: boolean;
  selected: boolean;
  onToggleSelect: () => void;
  onLongPress: () => void;
  onOpenPreview: () => void;
  onPrimary: () => void;
  onEdit: () => void;
  onSchedule: () => void;
  onDelete: () => void;
}) {
  const longPressTimer = useRef<number | null>(null);
  const [pressed, setPressed] = useState(false);
  const action = primaryActionFor(post);

  const startLongPress = () => {
    setPressed(true);
    longPressTimer.current = window.setTimeout(() => {
      longPressTimer.current = null;
      onLongPress();
    }, 550);
  };
  const cancelLongPress = () => {
    setPressed(false);
    if (longPressTimer.current) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };
  useEffect(() => () => cancelLongPress(), []);

  return (
    <article
      onPointerDown={startLongPress}
      onPointerUp={cancelLongPress}
      onPointerLeave={cancelLongPress}
      onContextMenu={(e) => {
        e.preventDefault();
        onLongPress();
      }}
      style={{
        background: colors.card,
        border: `1px solid ${selected ? colors.primary : colors.border}`,
        borderRadius: 18,
        padding: 12,
        display: "flex",
        flexDirection: "column",
        gap: 10,
        boxShadow: selected
          ? `0 0 0 2px ${colors.primary}33`
          : pressed
            ? "0 2px 10px rgba(10,37,64,.10)"
            : "0 1px 4px rgba(10,37,64,.06)",
        transform: pressed ? "scale(.994)" : "scale(1)",
        transition: "all .15s ease",
        textAlign: "right",
      }}
    >
      <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
        {selectionMode && (
          <button
            type="button"
            aria-label={selected ? "إلغاء التحديد" : "تحديد المنشور"}
            onClick={onToggleSelect}
            style={{
              marginTop: 2,
              width: 26,
              height: 26,
              flexShrink: 0,
              borderRadius: 999,
              border: `2px solid ${selected ? colors.primary : colors.controlBorder}`,
              background: selected ? colors.primary : "transparent",
              color: colors.primaryForeground,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            {selected && <Check size={15} strokeWidth={3} />}
          </button>
        )}
        <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
          <CardMedia post={post} colors={colors} onOpen={onOpenPreview} />

          <h3
            style={{
              margin: 0,
              fontSize: 15,
              fontWeight: 800,
              lineHeight: 1.5,
              color: colors.foreground,
              display: "-webkit-box",
              WebkitLineClamp: 2,
              WebkitBoxOrient: "vertical",
              overflow: "hidden",
            }}
          >
            {post.title}
          </h3>
          <p
            style={{
              margin: 0,
              fontSize: 13,
              lineHeight: 1.7,
              color: colors.mutedForeground,
              display: "-webkit-box",
              WebkitLineClamp: 2,
              WebkitBoxOrient: "vertical",
              overflow: "hidden",
            }}
          >
            {post.body.replace(/\n/g, " · ")}
          </p>

          {(post.reviewReason || post.failureReason) &&
            (post.status === "review" || post.status === "failed") && (
              <div
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 7,
                  background: post.status === "failed" ? colors.destructiveSoft : colors.warningSoft,
                  color: post.status === "failed" ? colors.destructive : colors.warning,
                  borderRadius: 10,
                  padding: "7px 10px",
                  fontSize: 12,
                  lineHeight: 1.6,
                  fontWeight: 600,
                }}
              >
                <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
                <span>
                  {post.status === "failed" ? "سبب الفشل: " : "سبب المراجعة: "}
                  {post.failureReason ?? post.reviewReason}
                </span>
              </div>
            )}

          <ChannelRow post={post} colors={colors} />

          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              fontSize: 12,
              color: colors.mutedForeground,
              borderTop: `1px solid ${colors.border}`,
              paddingTop: 8,
            }}
          >
            {post.sourceType === "whatsapp" ? <BrandGlyph channel="whatsapp" size={12} /> : null}
            <span>{post.sourceGroup}</span>
            <span>·</span>
            {post.status === "scheduled" && post.scheduledFor ? (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4, color: colors.blue, fontWeight: 700 }}>
                <CalendarClock size={12} /> يُنشر {post.scheduledFor}
              </span>
            ) : (
              <span>{post.createdAt}</span>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {action && (
              <button
                type="button"
                onClick={onPrimary}
                className="mf-tap"
                style={{
                  flex: 1,
                  minHeight: 44,
                  borderRadius: 12,
                  border: "none",
                  background: colors.primary,
                  color: colors.primaryForeground,
                  fontFamily: "inherit",
                  fontSize: 14,
                  fontWeight: 800,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 7,
                  cursor: "pointer",
                }}
              >
                {action.icon === "eye" ? (
                  <Eye size={16} />
                ) : action.icon === "send" ? (
                  <Send size={16} />
                ) : action.icon === "zap" ? (
                  <Zap size={16} />
                ) : action.icon === "check" ? (
                  <CheckCircle2 size={16} />
                ) : action.icon === "refresh" ? (
                  <RefreshCw size={16} />
                ) : (
                  <Pencil size={16} />
                )}
                {action.label}
              </button>
            )}
            {post.status === "publishing" && (
              <div
                style={{
                  flex: 1,
                  minHeight: 44,
                  borderRadius: 12,
                  background: colors.blueSoft,
                  color: colors.blue,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 8,
                  fontSize: 13,
                  fontWeight: 800,
                }}
              >
                <Loader2 size={16} className="spin" /> جارٍ الإرسال إلى المنصات…
              </div>
            )}
            <IconButton label="تعديل" colors={colors} onClick={onEdit}>
              <Pencil size={16} />
            </IconButton>
            <IconButton label="جدولة" colors={colors} onClick={onSchedule}>
              <CalendarClock size={16} />
            </IconButton>
            <IconButton label="حذف" colors={colors} tone="danger" onClick={onDelete}>
              <Trash2 size={16} />
            </IconButton>
          </div>
        </div>
      </div>
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* Current (as-is) post card — faithful simplification for comparison  */
/* ------------------------------------------------------------------ */

function CurrentPostCard({
  post,
  colors,
  onOpenPreview,
  onPrimary,
}: {
  post: DemoPost;
  colors: (typeof MENA_COLORS)["light"];
  onOpenPreview: () => void;
  onPrimary: () => void;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [hover, setHover] = useState(false);
  const action = primaryActionFor(post);
  return (
    <article
      style={{
        background: colors.card,
        border: `1px solid ${colors.border}`,
        borderRadius: 16,
        padding: 12,
        display: "flex",
        flexDirection: "column",
        gap: 10,
        textAlign: "right",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <StatusChip status={post.status} colors={colors} />
        <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 3, alignItems: "flex-start" }}>
          <strong style={{ fontSize: 14, color: colors.foreground }}>{post.title.slice(0, 34)}…</strong>
          <span style={{ fontSize: 12, color: colors.mutedForeground }}>{post.createdAt}</span>
        </div>
      </div>

      {post.media.length > 0 ? (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {post.media.slice(0, 3).map((m, i) =>
            m.type === "image" ? (
              <img
                key={i}
                src={mediaUrl(m.url)}
                alt=""
                loading="lazy"
                decoding="async"
                style={{ width: 96, height: 90, borderRadius: 10, objectFit: "cover" }}
              />
            ) : (
              <div
                key={i}
                style={{
                  width: 96,
                  height: 90,
                  borderRadius: 10,
                  background: colors.accent,
                  color: colors.primary,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 5,
                  fontSize: 12,
                  fontWeight: 700,
                }}
              >
                <Play size={20} /> فيديو
              </div>
            ),
          )}
        </div>
      ) : (
        <div style={{ fontSize: 13.5, color: colors.mutedForeground }}>لا توجد وسائط مرفقة</div>
      )}

      <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6, color: colors.foreground }}>{post.body}</p>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {post.channels.map((c) => (
          <span
            key={c}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              border: `1px solid ${colors.border}`,
              borderRadius: 8,
              padding: "3px 7px",
              fontSize: 12,
              fontWeight: 700,
              color: colors.foreground,
            }}
          >
            <BrandGlyph channel={c} size={12} /> {CHANNEL_LABEL[c]}
          </span>
        ))}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 8, width: "100%" }}>
        {action && (
          <button
            type="button"
            onClick={onPrimary}
            style={{
              minHeight: 44,
              borderRadius: 10,
              border: "none",
              background: colors.primary,
              color: colors.primaryForeground,
              fontFamily: "inherit",
              fontSize: 13.5,
              fontWeight: 800,
              cursor: "pointer",
            }}
          >
            {action.label}
          </button>
        )}
        <button
          type="button"
          onClick={() => setMoreOpen((v) => !v)}
          onMouseEnter={() => setHover(true)}
          onMouseLeave={() => setHover(false)}
          style={{
            minHeight: 44,
            borderRadius: 10,
            border: `1px solid ${colors.border}`,
            background: hover ? colors.secondary : "transparent",
            color: colors.foreground,
            fontFamily: "inherit",
            fontSize: 13,
            fontWeight: 700,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            cursor: "pointer",
            alignSelf: "flex-start",
            padding: "0 12px",
          }}
        >
          <MoreHorizontal size={16} /> المزيد من الإجراءات
        </button>
        {moreOpen && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, borderTop: `1px solid ${colors.border}`, paddingTop: 8 }}>
            {["تعديل", "اعتماد", "جدولة", "معاينة سريعة", "حذف"].map((label) => (
              <span
                key={label}
                style={{
                  minHeight: 40,
                  display: "inline-flex",
                  alignItems: "center",
                  border: `1px solid ${colors.border}`,
                  borderRadius: 8,
                  padding: "0 12px",
                  fontSize: 12.5,
                  fontWeight: 700,
                  color: label === "حذف" ? colors.destructive : colors.foreground,
                  cursor: "pointer",
                }}
                onClick={label === "معاينة سريعة" ? onOpenPreview : undefined}
              >
                {label}
              </span>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* Platform preview sheet                                              */
/* ------------------------------------------------------------------ */

function PreviewSheet({
  post,
  colors,
  theme,
  onClose,
  onPrimary,
}: {
  post: DemoPost;
  colors: (typeof MENA_COLORS)["light"];
  theme: ThemeMode;
  onClose: () => void;
  onPrimary: () => void;
}) {
  const previewChannels = post.channels.filter((c) => c !== "whatsapp");
  const [tab, setTab] = useState<DemoChannel>(previewChannels[0] ?? "whatsapp");
  const action = primaryActionFor(post);

  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        background: colors.overlay,
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
        zIndex: 40,
        borderRadius: 30,
        overflow: "hidden",
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "100%",
          maxHeight: "92%",
          background: colors.background,
          borderRadius: "22px 22px 0 0",
          display: "flex",
          flexDirection: "column",
          boxShadow: "0 -12px 40px rgba(0,0,0,.25)",
        }}
      >
        <div style={{ padding: "14px 16px 0", display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <StatusChip status={post.status} colors={colors} size="md" />
            <button
              type="button"
              aria-label="إغلاق المعاينة"
              onClick={onClose}
              className="mf-tap"
              style={{
                width: 44,
                height: 44,
                borderRadius: 999,
                border: `1px solid ${colors.border}`,
                background: colors.card,
                color: colors.mutedForeground,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <X size={17} />
            </button>
          </div>
          <div style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 2 }}>
            {(["facebook", "instagram", "whatsapp"] as DemoChannel[])
              .filter((c) => post.channels.includes(c))
              .map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setTab(c)}
                  className="mf-tap"
                  style={{
                    minHeight: 44,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    borderRadius: 12,
                    border: `1px solid ${tab === c ? CHANNEL_COLOR[c] : colors.border}`,
                    background: tab === c ? `${CHANNEL_COLOR[c]}18` : colors.card,
                    color: tab === c ? CHANNEL_COLOR[c] : colors.mutedForeground,
                    fontFamily: "inherit",
                    fontSize: 13,
                    fontWeight: 800,
                    padding: "0 13px",
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  <BrandGlyph channel={c} size={13} />
                  معاينة {CHANNEL_LABEL[c]}
                </button>
              ))}
          </div>
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "12px 16px" }}>
          {/* Realistic platform frame */}
          <div
            style={{
              background: colors.card,
              border: `1px solid ${colors.border}`,
              borderRadius: 16,
              overflow: "hidden",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 9, padding: "11px 13px" }}>
              <div
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: 999,
                  background: `linear-gradient(135deg, ${colors.primary}, ${colors.blue})`,
                  color: "#fff",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontWeight: 800,
                  fontSize: 13,
                }}
              >
                MF
              </div>
              <div style={{ flex: 1, textAlign: "right" }}>
                <div style={{ fontSize: 13, fontWeight: 800, color: colors.foreground }}>
                  {tab === "instagram"
                    ? "menaflow.store"
                    : tab === "facebook"
                      ? "متجر MenaFlow"
                      : "قناة متجر MenaFlow"}
                </div>
                <div style={{ fontSize: 12, color: colors.mutedForeground, display: "flex", gap: 5, justifyContent: "flex-end" }}>
                  {post.status === "scheduled" ? (
                    <>
                      <CalendarClock size={11} /> يُنشر {post.scheduledFor}
                    </>
                  ) : (
                    <>
                      <Clock size={11} /> {post.createdAt}
                      {tab === "facebook" && <Users size={11} />}
                    </>
                  )}
                </div>
              </div>
              <MoreHorizontal size={17} color={colors.mutedForeground} />
            </div>

            <p style={{ margin: 0, padding: "0 13px 10px", fontSize: 13, lineHeight: 1.8, color: colors.foreground, whiteSpace: "pre-line", textAlign: "right" }}>
              {post.body}
            </p>

            {post.media[0] &&
              (post.media[0].type === "image" ? (
                <img src={mediaUrl(post.media[0].url)} alt="" loading="lazy" decoding="async" style={{ width: "100%", maxHeight: 280, objectFit: "cover", display: "block" }} />
              ) : (
                <div
                  style={{
                    width: "100%",
                    height: 220,
                    background: theme === "dark" ? "#0A141D" : "#0D1722",
                    color: "#fff",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 8,
                  }}
                >
                  <Play size={34} />
                  <span style={{ fontSize: 12.5, fontWeight: 700 }}>فيديو · {post.media[0].duration}</span>
                </div>
              ))}

            {tab === "instagram" ? (
              <div style={{ padding: "10px 13px", display: "flex", flexDirection: "column", gap: 7 }}>
                <div style={{ display: "flex", gap: 14, color: colors.foreground }}>
                  <Heart size={20} /> <MessageCircle size={20} /> <Send size={20} />
                  <span style={{ flex: 1 }} />
                  <Bookmark size={20} />
                </div>
                <div style={{ fontSize: 13, fontWeight: 800, color: colors.foreground, textAlign: "right" }}>
                  {(post.metrics?.likes ?? 0) > 0
                    ? `${formatCount(post.metrics!.likes)} إعجاباً`
                    : "كن أول من يعجب بهذه المنشورة 🤍"}
                </div>
                <div style={{ fontSize: 12.5, color: colors.foreground, textAlign: "right" }}>
                  <strong>menaflow.store</strong> {post.body.split("\n")[0]}…
                </div>
                {(post.metrics?.comments ?? 0) > 0 ? (
                  <div style={{ fontSize: 12, color: colors.mutedForeground, textAlign: "right" }}>
                    عرض كل التعليقات الـ {post.metrics!.comments}
                  </div>
                ) : null}
              </div>
            ) : tab === "facebook" ? (
              <div style={{ padding: "10px 13px", display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", color: colors.mutedForeground, fontSize: 12 }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                    {(post.metrics?.likes ?? 0) > 0 && (
                      <span style={{ background: colors.blueSoft, borderRadius: 999, padding: "2px 7px", color: colors.blue, fontWeight: 700 }}>
                        👍 ❤️ {formatCount(post.metrics!.likes)}
                      </span>
                    )}
                  </span>
                  <span>
                    {(post.metrics?.comments ?? 0) > 0 ? `${post.metrics!.comments} تعليقاً` : "لا تعليقات بعد"}
                    {(post.metrics?.shares ?? 0) > 0 ? ` · ${post.metrics!.shares} مشاركة` : ""}
                  </span>
                </div>
                <div style={{ display: "flex", borderTop: `1px solid ${colors.border}`, paddingTop: 7, justifyContent: "space-around", color: colors.mutedForeground, fontSize: 12, fontWeight: 700 }}>
                  <span style={{ display: "inline-flex", gap: 5 }}>
                    <Heart size={15} /> إعجاب
                  </span>
                  <span style={{ display: "inline-flex", gap: 5 }}>
                    <MessageCircle size={15} /> تعليق
                  </span>
                  <span style={{ display: "inline-flex", gap: 5 }}>
                    <Share2 size={15} /> مشاركة
                  </span>
                </div>
              </div>
            ) : (
              <div style={{ padding: "10px 13px", display: "flex", flexDirection: "column", gap: 6 }}>
                <div style={{ fontSize: 12, color: colors.mutedForeground, textAlign: "right" }}>
                  مشاهدات القناة · {formatCount(Math.max(1200, (post.metrics?.likes ?? 0) * 8))}
                </div>
                <div style={{ display: "flex", gap: 12, color: colors.mutedForeground }}>
                  <Heart size={17} /> <MessageCircle size={17} /> <Share2 size={17} />
                </div>
              </div>
            )}
          </div>

          {post.status === "failed" && (
            <div
              style={{
                marginTop: 10,
                display: "flex",
                alignItems: "flex-start",
                gap: 8,
                background: colors.destructiveSoft,
                color: colors.destructive,
                borderRadius: 12,
                padding: "10px 12px",
                fontSize: 12,
                lineHeight: 1.7,
                fontWeight: 600,
                textAlign: "right",
              }}
            >
              <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>{post.failureReason}</span>
            </div>
          )}

          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            {action && (
              <button
                type="button"
                onClick={onPrimary}
                style={{
                  flex: 1,
                  minHeight: 46,
                  borderRadius: 13,
                  border: "none",
                  background: colors.primary,
                  color: colors.primaryForeground,
                  fontFamily: "inherit",
                  fontSize: 14,
                  fontWeight: 800,
                  cursor: "pointer",
                }}
              >
                {action.label}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              style={{
                flex: 1,
                minHeight: 46,
                borderRadius: 13,
                border: `1px solid ${colors.border}`,
                background: colors.card,
                color: colors.foreground,
                fontFamily: "inherit",
                fontSize: 14,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              إغلاق
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Main preview                                                        */
/* ------------------------------------------------------------------ */

export default function ContentPostsScreenPreview() {
  const [theme, setTheme] = useState<ThemeMode>("light");
  const [view, setView] = useState<ViewMode>("proposed");
  const colors = MENA_COLORS[theme];

  const [posts, setPosts] = useState<DemoPost[]>(createDemoPosts);
  const [tab, setTab] = useState<TabId>("action");
  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>("all");
  const [sort, setSort] = useState<SortMode>("priority");
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [syncing, setSyncing] = useState(false);
  const toastTimer = useRef<number | null>(null);

  const showToast = useCallback((t: Omit<ToastState, "id">) => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    const id = Date.now();
    setToast({ ...t, id });
    toastTimer.current = window.setTimeout(() => setToast(null), 4800);
  }, []);

  useEffect(() => {
    if (theme === "dark") document.documentElement.classList.add("dark");
    else document.documentElement.classList.remove("dark");
  }, [theme]);

  // Close the preview sheet with Escape (keyboard accessibility).
  useEffect(() => {
    if (!previewId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPreviewId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previewId]);

  // Clear pending timers on unmount.
  useEffect(
    () => () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    },
    [],
  );

  const counts = useMemo(() => {
    const c: Record<TabId, number> = { action: 0, scheduled: 0, ready: 0, published: 0, all: posts.length };
    for (const p of posts) {
      if (TAB_FILTER.action.includes(p.status)) c.action += 1;
      if (TAB_FILTER.scheduled.includes(p.status)) c.scheduled += 1;
      if (TAB_FILTER.ready.includes(p.status)) c.ready += 1;
      if (TAB_FILTER.published.includes(p.status)) c.published += 1;
    }
    return c;
  }, [posts]);

  const urgent = useMemo(
    () => ({
      review: posts.filter((p) => p.status === "review").length,
      failed: posts.filter((p) => p.status === "failed").length,
      today: posts.filter((p) => p.status === "scheduled").length,
    }),
    [posts],
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return posts
      .filter((p) => TAB_FILTER[tab].includes(p.status))
      .filter((p) => platformFilter === "all" || p.channels.includes(platformFilter))
      .filter((p) => !q || `${p.title} ${p.body} ${p.sourceGroup}`.toLowerCase().includes(q))
      .sort((a, b) =>
        sort === "priority"
          ? STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status]
          : 0,
      );
  }, [posts, tab, platformFilter, query, sort]);

  const previewPost = posts.find((p) => p.id === previewId) ?? null;

  /* ---------------- actions ---------------- */

  const restore = (snapshot: DemoPost[]) => setPosts(snapshot);

  const updatePost = (id: string, patch: Partial<DemoPost>) =>
    setPosts((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));

  const runPublish = (id: string) => {
    const snapshot = posts;
    updatePost(id, { status: "publishing" });
    showToast({ message: "جارٍ إرسال المنشور إلى المنصات…", tone: "info" });
    window.setTimeout(() => {
      setPosts((prev) =>
        prev.map((p) =>
          p.id === id
            ? {
                ...p,
                status: "published",
                channelResults: Object.fromEntries(
                  p.channels.filter((c) => c !== "whatsapp").map((c) => [c, { state: "published" as const }]),
                ),
                metrics: p.metrics ?? { likes: 0, comments: 0, shares: 0 },
              }
            : p,
        ),
      );
      showToast({
        message: "🎉 تم نشر المنشور على جميع المنصات",
        tone: "success",
        actionLabel: "تراجع",
        onAction: () => restore(snapshot),
      });
    }, 1100);
  };

  const approve = (id: string) => {
    const snapshot = posts;
    updatePost(id, { status: "approved", reviewReason: undefined });
    showToast({
      message: "تم اعتماد المنشور — سيُنشر تلقائياً حسب الإعدادات",
      tone: "success",
      actionLabel: "تراجع",
      onAction: () => restore(snapshot),
    });
  };

  const deletePost = (id: string) => {
    const snapshot = posts;
    setPosts((prev) => prev.filter((p) => p.id !== id));
    showToast({
      message: "تم حذف المنشور",
      tone: "warning",
      actionLabel: "تراجع",
      onAction: () => restore(snapshot),
    });
  };

  const handlePrimary = (post: DemoPost) => {
    if (post.status === "review") {
      setPreviewId(post.id);
    } else if (post.status === "draft") {
      showToast({ message: "فتح محرّر المنشور لإكمال التجهيز…", tone: "info" });
    } else if (post.status === "failed") {
      runPublish(post.id);
    } else if (post.status === "published") {
      showToast({ message: "فتح المنشور على المنصة الأصلية…", tone: "info" });
    } else {
      runPublish(post.id);
    }
  };

  const runSync = () => {
    if (syncing) return;
    setSyncing(true);
    window.setTimeout(() => {
      setSyncing(false);
      showToast({ message: "تمت مزامنة المنشورات مع مصادر البيانات", tone: "success" });
    }, 900);
  };

  const toggleSelect = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const enterSelection = (id: string) => {
    setSelectionMode(true);
    toggleSelect(id);
  };

  const exitSelection = () => {
    setSelectionMode(false);
    setSelected(new Set());
  };

  const bulkAction = (kind: "approve" | "publish" | "delete") => {
    const snapshot = posts;
    const ids = new Set(selected);
    if (kind === "delete") setPosts((prev) => prev.filter((p) => !ids.has(p.id)));
    else {
      setPosts((prev) =>
        prev.map((p) =>
          ids.has(p.id)
            ? {
                ...p,
                status: kind === "approve" ? "approved" : "published",
                channelResults:
                  kind === "publish"
                    ? Object.fromEntries(
                        p.channels.filter((c) => c !== "whatsapp").map((c) => [c, { state: "published" as const }]),
                      )
                    : p.channelResults,
              }
            : p,
        ),
      );
    }
    exitSelection();
    showToast({
      message:
        kind === "delete"
          ? `تم حذف ${pluralArabicPosts(ids.size)}`
          : kind === "approve"
            ? `تم اعتماد ${pluralArabicPosts(ids.size)}`
            : `تم نشر ${pluralArabicPosts(ids.size)}`,
      tone: kind === "delete" ? "warning" : "success",
      actionLabel: "تراجع",
      onAction: () => restore(snapshot),
    });
  };

  /* ---------------- sub-render helpers ---------------- */

  const TABS: Array<{ id: TabId; label: string }> = [
    { id: "action", label: "يحتاج إجراء" },
    { id: "scheduled", label: "مجدولة" },
    { id: "ready", label: "مسودات" },
    { id: "published", label: "منشورة" },
    { id: "all", label: "الكل" },
  ];

  const renderEmptyState = () => {
    const copy: Record<TabId, { icon: React.ReactNode; title: string; body: string }> = {
      action: {
        icon: <CheckCircle2 size={34} color={colors.accentForeground} />,
        title: "لا توجد مهام عاجلة 🎉",
        body: "كل المنشورات تمت مراجعتها. المنشورات الجديدة من واتساب ستظهر هنا تلقائياً.",
      },
      scheduled: {
        icon: <CalendarClock size={34} color={colors.blue} />,
        title: "لا توجد منشورات مجدولة",
        body: "جدولة منشور من زر «جدولة» داخل البطاقة ليظهر هنا مع وقت نشره.",
      },
      ready: {
        icon: <Pencil size={34} color={colors.mutedForeground} />,
        title: "لا توجد مسودات",
        body: "ابدأ منشوراً جديداً أو أكمل تجهيز المسودات المعلّقة.",
      },
      published: {
        icon: <BarChart3 size={34} color={colors.accentForeground} />,
        title: "لم تُنشر منشورات بعد",
        body: "بعد النشر ستظهر هنا مع أداء كل منشور (إعجابات، تعليقات، مشاركات).",
      },
      all: {
        icon: <Inbox size={34} color={colors.mutedForeground} />,
        title: "لا توجد منشورات",
        body: "الرسائل والوسائط المزامنة من واتساب تُحوّل إلى منشورات تظهر هنا.",
      },
    };
    const c = copy[tab];
    return (
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 8,
          padding: "36px 20px",
          textAlign: "center",
        }}
      >
        <div
          style={{
            width: 72,
            height: 72,
            borderRadius: 22,
            background: colors.accent,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {c.icon}
        </div>
        <strong style={{ fontSize: 15, color: colors.foreground }}>{c.title}</strong>
        <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.8, color: colors.mutedForeground, maxWidth: 280 }}>{c.body}</p>
        <button
          type="button"
          onClick={() => showToast({ message: "فتح شاشة إنشاء منشور جديد…", tone: "info" })}
          className="mf-tap"
          style={{
            marginTop: 8,
            minHeight: 44,
            borderRadius: 12,
            border: "none",
            background: colors.primary,
            color: colors.primaryForeground,
            fontFamily: "inherit",
            fontSize: 13,
            fontWeight: 800,
            padding: "0 18px",
            display: "inline-flex",
            alignItems: "center",
            gap: 7,
            cursor: "pointer",
          }}
        >
          <Plus size={16} /> منشور جديد
        </button>
      </div>
    );
  };

  /* ---------------- render ---------------- */

  return (
    <div dir="rtl" style={{ minHeight: "100vh", background: colors.background, fontFamily: "Cairo, system-ui, sans-serif", color: colors.foreground, transition: "background .25s ease" }}>
      <style>{`@keyframes mf-spin { to { transform: rotate(360deg); } }
        .spin { animation: mf-spin 1s linear infinite; }
        ::-webkit-scrollbar { width: 8px; height: 8px; }
        ::-webkit-scrollbar-thumb { background: ${colors.border}; border-radius: 8px; }
        button:focus-visible, a:focus-visible, input:focus-visible {
          outline: 2px solid ${colors.primary};
          outline-offset: 2px;
        }
        .mf-tap { transition: filter .15s ease, transform .1s ease, background .15s ease, border-color .15s ease; }
        .mf-tap:hover { filter: brightness(1.06); }
        .mf-tap:active { transform: scale(.97); }
        .mf-search::placeholder { color: ${colors.mutedForeground}; opacity: 1; }
        @media (prefers-reduced-motion: reduce) {
          .spin { animation: none; }
          .mf-tap { transition: none; }
          .mf-tap:active { transform: none; }
        }`}</style>

      {/* Stage header */}
      <header
        style={{
          position: "sticky",
          top: 0,
          zIndex: 50,
          background: colors.card,
          borderBottom: `1px solid ${colors.border}`,
          padding: "14px 22px",
          display: "flex",
          alignItems: "center",
          gap: 14,
          flexWrap: "wrap",
        }}
      >
        <div style={{ flex: 1, minWidth: 240 }}>
          <h1 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: colors.foreground }}>
            MenaFlow — إعادة تصميم شاشة المنشورات
          </h1>
          <p style={{ margin: "2px 0 0", fontSize: 12.5, color: colors.mutedForeground }}>
            معاينة تفاعلية: المقترح الجديد مقابل الوضع الحالي — جرّب التبويبات والبطاقات والمعاينة والتحديد الجماعي.
          </p>
        </div>

        <div
          style={{
            display: "flex",
            background: colors.secondary,
            borderRadius: 13,
            padding: 4,
            gap: 4,
          }}
        >
          {(
            [
              { id: "proposed", label: "✨ المقترح الجديد" },
              { id: "current", label: "الوضع الحالي" },
            ] as Array<{ id: ViewMode; label: string }>
          ).map((v) => (
            <button
              key={v.id}
              type="button"
              onClick={() => setView(v.id)}
              className="mf-tap"
              style={{
                minHeight: 44,
                borderRadius: 12,
                border: "none",
                background: view === v.id ? colors.primary : "transparent",
                color: view === v.id ? colors.primaryForeground : colors.secondaryForeground,
                fontFamily: "inherit",
                fontSize: 12.5,
                fontWeight: 800,
                padding: "0 14px",
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              {v.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          aria-label="تبديل المظهر"
          onClick={() => setTheme(theme === "light" ? "dark" : "light")}
          className="mf-tap"
          style={{
            width: 44,
            height: 44,
            borderRadius: 12,
            border: `1px solid ${colors.border}`,
            background: colors.card,
            color: colors.foreground,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
          }}
        >
          {theme === "light" ? <Moon size={18} /> : <Sun size={18} />}
        </button>
      </header>

      {/* Stage body */}
      <div
        style={{
          display: "flex",
          gap: 26,
          padding: 26,
          alignItems: "flex-start",
          justifyContent: "center",
          flexWrap: "wrap",
        }}
      >
        {/* Phone canvas */}
        <div
          style={{
            width: 430,
            maxWidth: "100%",
            height: "min(880px, calc(100vh - 150px))",
            minHeight: 560,
            background: colors.background,
            borderRadius: 34,
            border: `9px solid ${theme === "light" ? "#12222E" : "#050B12"}`,
            overflow: "hidden",
            position: "relative",
            display: "flex",
            flexDirection: "column",
            boxShadow: "0 24px 70px rgba(10,37,64,.22)",
          }}
        >
          {/* App bar */}
          <div style={{ padding: "16px 16px 10px", display: "flex", flexDirection: "column", gap: 12, background: colors.background }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <div style={{ flex: 1 }}>
                <h2 style={{ margin: 0, fontSize: 21, fontWeight: 800, color: colors.foreground }}>المنشورات</h2>
                <span style={{ fontSize: 12, color: colors.mutedForeground }}>
                  {pluralArabicPosts(posts.length)} · {urgent.review + urgent.failed} تحتاج إجراء
                </span>
              </div>
              <IconButton label="بحث" colors={colors} active={searchOpen} onClick={() => setSearchOpen((v) => !v)}>
                <Search size={17} />
              </IconButton>
              <IconButton label="مزامنة" colors={colors} onClick={runSync}>
                <RefreshCw size={17} className={syncing ? "spin" : undefined} />
              </IconButton>
              {selectionMode ? (
                <button
                  type="button"
                  onClick={exitSelection}
                  className="mf-tap"
                  style={{
                    minHeight: 44,
                    borderRadius: 12,
                    border: `1px solid ${colors.border}`,
                    background: colors.card,
                    color: colors.foreground,
                    fontFamily: "inherit",
                    fontSize: 12.5,
                    fontWeight: 800,
                    padding: "0 12px",
                    cursor: "pointer",
                  }}
                >
                  إلغاء
                </button>
              ) : (
                <IconButton label="تحديد جماعي" colors={colors} onClick={() => setSelectionMode(true)}>
                  <Check size={17} />
                </IconButton>
              )}
            </div>

            {searchOpen && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  background: colors.card,
                  border: `1px solid ${colors.border}`,
                  borderRadius: 13,
                  padding: "0 12px",
                  minHeight: 44,
                }}
              >
                <Search size={16} color={colors.mutedForeground} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="ابحث في المنشورات…"
                  aria-label="ابحث في المنشورات"
                  className="mf-search"
                  style={{
                    flex: 1,
                    border: "none",
                    outline: "none",
                    background: "transparent",
                    fontFamily: "inherit",
                    fontSize: 13.5,
                    color: colors.foreground,
                    textAlign: "right",
                  }}
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    style={{ border: "none", background: "transparent", color: colors.mutedForeground, cursor: "pointer", display: "flex" }}
                    aria-label="مسح البحث"
                  >
                    <X size={15} />
                  </button>
                )}
              </div>
            )}

            {view === "proposed" && urgent.review + urgent.failed + urgent.today > 0 && (
              /* Triage strip */
              <div
                style={{
                  background: colors.card,
                  border: `1px solid ${colors.border}`,
                  borderRadius: 16,
                  padding: "11px 12px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 9,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, fontWeight: 800, color: colors.foreground }}>
                  <Sparkles size={15} color={colors.primary} />
                  ملخص اليوم
                </div>
                <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    onClick={() => setTab("action")}
                    className="mf-tap"
                    style={{
                      flex: 1,
                      minWidth: 108,
                      minHeight: 44,
                      borderRadius: 12,
                      border: `1px solid ${colors.warning}`,
                      background: colors.warningSoft,
                      color: colors.warning,
                      fontFamily: "inherit",
                      fontSize: 12.5,
                      fontWeight: 800,
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 5,
                    }}
                  >
                    <AlertCircle size={14} /> {urgent.review} بانتظار المراجعة
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab("action")}
                    className="mf-tap"
                    style={{
                      flex: 1,
                      minWidth: 108,
                      minHeight: 44,
                      borderRadius: 12,
                      border: `1px solid ${colors.destructive}`,
                      background: colors.destructiveSoft,
                      color: colors.destructive,
                      fontFamily: "inherit",
                      fontSize: 12.5,
                      fontWeight: 800,
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 5,
                    }}
                  >
                    <RefreshCw size={14} /> {urgent.failed} فشل النشر
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab("scheduled")}
                    className="mf-tap"
                    style={{
                      flex: 1,
                      minWidth: 108,
                      minHeight: 44,
                      borderRadius: 12,
                      border: `1px solid ${colors.blue}`,
                      background: colors.blueSoft,
                      color: colors.blue,
                      fontFamily: "inherit",
                      fontSize: 12.5,
                      fontWeight: 800,
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 5,
                    }}
                  >
                    <CalendarClock size={14} /> {urgent.today} مجدولة
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Status tabs */}
          <div
            style={{
              display: "flex",
              gap: 7,
              padding: "2px 16px 10px",
              overflowX: "auto",
              background: colors.background,
            }}
          >
            {TABS.map((t) => {
              const active = tab === t.id;
              const urgentTab = t.id === "action" && counts.action > 0;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className="mf-tap"
                  style={{
                    minHeight: 44,
                    borderRadius: 12,
                    border: active ? "none" : `1px solid ${colors.border}`,
                    background: active ? colors.primary : colors.card,
                    color: active ? colors.primaryForeground : colors.mutedForeground,
                    fontFamily: "inherit",
                    fontSize: 13,
                    fontWeight: 800,
                    padding: "0 13px",
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  {t.label}
                  <span
                    style={{
                      background:
                        urgentTab && !active
                          ? colors.destructive
                          : active
                            ? "rgba(255,255,255,.22)"
                            : colors.secondary,
                      color: urgentTab && !active ? "#fff" : active ? colors.primaryForeground : colors.secondaryForeground,
                      borderRadius: 999,
                      padding: "1px 8px",
                      fontSize: 11.5,
                      fontWeight: 800,
                    }}
                  >
                    {counts[t.id]}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Quick chips */}
          <div style={{ display: "flex", gap: 7, padding: "0 16px 10px", overflowX: "auto", background: colors.background }}>
            {(
              [
                { id: "all", label: "كل المنصات" },
                { id: "facebook", label: "فيسبوك" },
                { id: "instagram", label: "إنستغرام" },
                { id: "whatsapp", label: "واتساب" },
              ] as Array<{ id: PlatformFilter; label: string }>
            ).map((c) => {
              const active = platformFilter === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setPlatformFilter(c.id)}
                  className="mf-tap"
                  style={{
                    minHeight: 44,
                    borderRadius: 999,
                    border: active ? `1.5px solid ${colors.primary}` : `1px solid ${colors.border}`,
                    background: active ? colors.accent : colors.card,
                    color: active ? colors.accentForeground : colors.mutedForeground,
                    fontFamily: "inherit",
                    fontSize: 12.5,
                    fontWeight: 800,
                    padding: "0 12px",
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                  }}
                >
                  {c.id !== "all" && <BrandGlyph channel={c.id as DemoChannel} size={11} />}
                  {c.label}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setSort(sort === "priority" ? "newest" : "priority")}
              className="mf-tap"
              style={{
                minHeight: 44,
                borderRadius: 999,
                border: `1px solid ${colors.border}`,
                background: colors.card,
                color: colors.mutedForeground,
                fontFamily: "inherit",
                fontSize: 12.5,
                fontWeight: 800,
                padding: "0 12px",
                cursor: "pointer",
                whiteSpace: "nowrap",
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
              }}
            >
              <Filter size={11} /> {sort === "priority" ? "الأولوية أولاً" : "الأحدث"}
            </button>
          </div>

          {view === "current" && (
            <div
              style={{
                margin: "0 16px 10px",
                background: colors.warningSoft,
                color: colors.warning,
                borderRadius: 11,
                padding: "8px 11px",
                fontSize: 11.5,
                fontWeight: 700,
                lineHeight: 1.7,
                textAlign: "right",
              }}
            >
              الوضع الحالي للبطاقة: نص مكثّف + صور مصغّرة + إجراءات مخفية خلف «المزيد». القائمة نفسها مطابقة للتطبيق الحالي.
            </div>
          )}

          {/* Post list */}
          <div style={{ flex: 1, overflowY: "auto", padding: "0 16px 110px", display: "flex", flexDirection: "column", gap: 12 }}>
            {syncing ? (
              [0, 1].map((i) => (
                <div key={i} style={{ background: colors.card, border: `1px solid ${colors.border}`, borderRadius: 18, padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
                  <div style={{ height: 176, borderRadius: 14, background: colors.muted }} />
                  <div style={{ height: 14, width: "70%", borderRadius: 7, background: colors.muted }} />
                  <div style={{ height: 12, width: "45%", borderRadius: 6, background: colors.muted }} />
                </div>
              ))
            ) : visible.length === 0 ? (
              renderEmptyState()
            ) : (
              visible.map((post) =>
                view === "proposed" ? (
                  <ProposedPostCard
                    key={post.id}
                    post={post}
                    colors={colors}
                    selectionMode={selectionMode}
                    selected={selected.has(post.id)}
                    onToggleSelect={() => toggleSelect(post.id)}
                    onLongPress={() => enterSelection(post.id)}
                    onOpenPreview={() => setPreviewId(post.id)}
                    onPrimary={() => handlePrimary(post)}
                    onEdit={() => showToast({ message: "فتح محرّر المنشور…", tone: "info" })}
                    onSchedule={() => showToast({ message: "فتح منتقي موعد النشر…", tone: "info" })}
                    onDelete={() => deletePost(post.id)}
                  />
                ) : (
                  <CurrentPostCard
                    key={post.id}
                    post={post}
                    colors={colors}
                    onOpenPreview={() => setPreviewId(post.id)}
                    onPrimary={() => handlePrimary(post)}
                  />
                ),
              )
            )}
          </div>

          {/* FAB */}
          {!selectionMode && (
            <button
              type="button"
              onClick={() => showToast({ message: "فتح شاشة إنشاء منشور جديد…", tone: "info" })}
              aria-label="منشور جديد"
              className="mf-tap"
              style={{
                position: "absolute",
                bottom: 24,
                left: 18,
                height: 52,
                borderRadius: 17,
                border: "none",
                background: colors.primary,
                color: colors.primaryForeground,
                fontFamily: "inherit",
                fontSize: 13.5,
                fontWeight: 800,
                padding: "0 18px",
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                cursor: "pointer",
                boxShadow: `0 10px 26px ${colors.primary}55`,
              }}
            >
              <Plus size={19} /> منشور جديد
            </button>
          )}

          {/* Batch action bar */}
          {selectionMode && (
            <div
              style={{
                position: "absolute",
                bottom: 0,
                right: 0,
                left: 0,
                background: colors.card,
                borderTop: `1px solid ${colors.border}`,
                padding: "12px 16px 18px",
                display: "flex",
                alignItems: "center",
                gap: 8,
                boxShadow: "0 -10px 30px rgba(10,37,64,.12)",
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 800, color: colors.foreground, whiteSpace: "nowrap" }}>
                {selected.size > 0 ? `تم تحديد ${selected.size}` : "تحديد المنشورات"}
              </span>
              <button
                type="button"
                disabled={selected.size === 0}
                onClick={() => bulkAction("approve")}
                className="mf-tap"
                style={{
                  flex: 1,
                  minHeight: 44,
                  borderRadius: 12,
                  border: "none",
                  background: selected.size ? colors.accent : colors.disabled,
                  color: selected.size ? colors.accentForeground : colors.disabledForeground,
                  fontFamily: "inherit",
                  fontSize: 12.5,
                  fontWeight: 800,
                  cursor: selected.size ? "pointer" : "default",
                }}
              >
                اعتماد
              </button>
              <button
                type="button"
                disabled={selected.size === 0}
                onClick={() => bulkAction("publish")}
                className="mf-tap"
                style={{
                  flex: 1,
                  minHeight: 44,
                  borderRadius: 12,
                  border: "none",
                  background: selected.size ? colors.primary : colors.disabled,
                  color: selected.size ? colors.primaryForeground : colors.disabledForeground,
                  fontFamily: "inherit",
                  fontSize: 12.5,
                  fontWeight: 800,
                  cursor: selected.size ? "pointer" : "default",
                }}
              >
                نشر
              </button>
              <button
                type="button"
                disabled={selected.size === 0}
                onClick={() => bulkAction("delete")}
                className="mf-tap"
                style={{
                  flex: 1,
                  minHeight: 44,
                  borderRadius: 12,
                  border: `1px solid ${colors.destructive}`,
                  background: "transparent",
                  color: colors.destructive,
                  fontFamily: "inherit",
                  fontSize: 12.5,
                  fontWeight: 800,
                  cursor: selected.size ? "pointer" : "default",
                }}
              >
                حذف
              </button>
            </div>
          )}

          {/* Toast */}
          {toast && (
            <div
              role="status"
              aria-live="polite"
              style={{
                position: "absolute",
                bottom: selectionMode ? 86 : 90,
                right: 16,
                left: 16,
                background: theme === "light" ? "#12222E" : "#050B12",
                color: "#fff",
                borderRadius: 13,
                padding: "11px 14px",
                display: "flex",
                alignItems: "center",
                gap: 10,
                fontSize: 12.5,
                fontWeight: 700,
                boxShadow: "0 12px 34px rgba(0,0,0,.3)",
                zIndex: 35,
              }}
            >
              {toast.tone === "success" ? (
                <CheckCircle2 size={17} color="#6FE7B7" />
              ) : toast.tone === "warning" ? (
                <AlertCircle size={17} color="#FFC46B" />
              ) : (
                <Sparkles size={17} color="#8DB8F2" />
              )}
              <span style={{ flex: 1 }}>{toast.message}</span>
              {toast.actionLabel && (
                <button
                  type="button"
                  onClick={() => {
                    toast.onAction?.();
                    setToast(null);
                  }}
                  style={{
                    border: "none",
                    background: "transparent",
                    color: "#7BE0BC",
                    fontFamily: "inherit",
                    fontSize: 12.5,
                    fontWeight: 800,
                    cursor: "pointer",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  <Undo2 size={14} /> {toast.actionLabel}
                </button>
              )}
            </div>
          )}

          {/* Preview sheet */}
          {previewPost && (
            <PreviewSheet
              post={previewPost}
              colors={colors}
              theme={theme}
              onClose={() => setPreviewId(null)}
              onPrimary={() => {
                setPreviewId(null);
                handlePrimary(previewPost);
              }}
            />
          )}
        </div>

        {/* Design notes panel */}
        <aside style={{ width: 330, maxWidth: "100%", display: "flex", flexDirection: "column", gap: 12 }}>
          <div
            style={{
              background: colors.card,
              border: `1px solid ${colors.border}`,
              borderRadius: 18,
              padding: 16,
            }}
          >
            <h3 style={{ margin: "0 0 4px", fontSize: 15, fontWeight: 800, color: colors.foreground }}>
              لماذا هذا التصميم؟
            </h3>
            <p style={{ margin: "0 0 12px", fontSize: 12, lineHeight: 1.8, color: colors.mutedForeground }}>
              الشاشة مبنية على مبدأ واحد: صانع المحتوى يفتحها ليجيب عن سؤال «ماذا يحتاج قراري الآن؟» خلال ثوانٍ.
            </p>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {DESIGN_NOTES.map((n) => (
                <div
                  key={n.title}
                  style={{
                    display: "flex",
                    gap: 10,
                    background: colors.secondary,
                    borderRadius: 13,
                    padding: "10px 11px",
                    textAlign: "right",
                  }}
                >
                  <div
                    style={{
                      width: 32,
                      height: 32,
                      flexShrink: 0,
                      borderRadius: 10,
                      background: colors.accent,
                      color: colors.primary,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: 15,
                    }}
                  >
                    {n.icon === "inbox" ? (
                      <Inbox size={16} />
                    ) : n.icon === "image" ? (
                      <Eye size={16} />
                    ) : n.icon === "layers" ? (
                      <Layers size={16} />
                    ) : n.icon === "mouse-pointer" ? (
                      <MousePointer size={16} />
                    ) : n.icon === "smartphone" ? (
                      <Smartphone size={16} />
                    ) : n.icon === "check-square" ? (
                      <Check size={16} />
                    ) : n.icon === "bar-chart" ? (
                      <BarChart3 size={16} />
                    ) : (
                      <Users size={16} />
                    )}
                  </div>
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 800, color: colors.foreground }}>{n.title}</div>
                    <div style={{ fontSize: 12, lineHeight: 1.75, color: colors.mutedForeground }}>{n.body}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div
            style={{
              background: colors.accent,
              border: `1px solid ${colors.primary}33`,
              borderRadius: 18,
              padding: 16,
              display: "flex",
              gap: 10,
            }}
          >
            <Sparkles size={18} color={colors.primary} style={{ flexShrink: 0, marginTop: 2 }} />
            <p style={{ margin: 0, fontSize: 11.5, lineHeight: 1.9, color: colors.accentForeground, textAlign: "right" }}>
              <strong>جرّب التفاعلات:</strong> غيّر التبويبات والفلاتر · اضغط مطولاً على بطاقة لتفعيل التحديد الجماعي ·
              افتح معاينة المنصة من الصورة · نفّذ «اعتماد» أو «حذف» ولاحظ زر التراجع · بدّل بين «المقترح الجديد» و«الوضع الحالي» ·
              جرّب الوضع الليلي.
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
