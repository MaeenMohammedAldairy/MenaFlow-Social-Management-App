import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertCircle,
  ArrowDown,
  CalendarClock,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronLeft,
  ChevronDown,
  CloudOff,
  ChevronRight,
  ExternalLink,
  Filter,
  Globe,
  ThumbsUp,
  MessageCircle,
  Heart,
  ImageOff,
  Inbox,
  Layers,
  ListChecks,
  Loader2,
  MoreHorizontal,
  Moon,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
  Undo2,
  Video,
  WifiOff,
  X,
} from "lucide-react";
import {
  CHANNEL_LABEL,
  DESIGN_NOTES,
  ERROR_SENTENCE,
  STATUS_META,
  TAB_LABEL,
  TAB_STATUSES,
  arNum,
  blockingIssues,
  channelStateLabel,
  createDemoPosts,
  pluralArabic,
  UI_COPY,
  preflightIssues,
  relativeTime,
  retryChannels,
  scheduledLabel,
  toneStyle,
  type PreflightIssue,
  type QueueTab,
  type V2Channel,
  type V2Post,
  type V2Status,
} from "./_contentPostsV2Data";
import { MENA_COLORS } from "./_menaflowGroupSyncData";
import { MonoGlyph, PlatformIcon, useFocusTrap } from "./_brand";

/* ------------------------------------------------------------------ */
/*  MenaFlow — Posts v2 · "راجع التالي" decision queue                 */
/*  Proposal by design review 2026-11-30                               */
/*  Fonts/palette: same MenaFlow identity, no new brand values.        */
/* ------------------------------------------------------------------ */

const BASE_PATH = import.meta.env.BASE_URL.replace(/\/$/, "");
const mediaUrl = (file: string) => `${BASE_PATH}/demo-media/${file}`;

type Colors = (typeof MENA_COLORS)["light"];
type ThemeMode = "light" | "dark";

interface ToastState {
  id: number;
  message: string;
  tone: "success" | "info" | "warning";
  actionLabel?: string;
  onAction?: () => void;
}


/**
 * Counters only. Cairo's ٥ is nearly a closed ring at small bold sizes and
 * reads as ٠, so a decision count must not be set in Arabic-Indic digits.
 * Tabular figures keep the width stable while the number changes.
 */
const counter = (value: number) => String(value);

const DECISION_TABS: QueueTab[] = ["decision", "scheduled", "published", "drafts", "all"];

const STATUS_PRIORITY: Record<V2Status, number> = {
  review: 0,
  failed: 1,
  scheduled: 2,
  publishing: 3,
  approved: 4,
  draft: 5,
  published: 6,
};

/* ------------------------------------------------------------------ */
/*  Brand glyph — the official marks from _brand, sized for chips      */
/* ------------------------------------------------------------------ */

function ChannelGlyph({
  channel,
  size = 13,
  onCard = true,
}: {
  channel: V2Channel;
  size?: number;
  onCard?: boolean;
}) {
  // Full-colour marks are only safe on a plain white card. On the app's own
  // tinted surfaces (and in the dark theme) they fall under the 3:1 non-text
  // minimum, so the *shape* is drawn in the current text colour instead —
  // the label still names the platform, and the two channels stay distinct.
  if (!onCard) return <MonoGlyph platform={channel} size={size} />;
  return <PlatformIcon platform={channel} size={size} />;
}

/* ------------------------------------------------------------------ */
/*  Primitives                                                        */
/* ------------------------------------------------------------------ */

function StatusChip({
  status,
  colors,
  size = "sm",
}: {
  status: V2Status;
  colors: Colors;
  size?: "sm" | "md";
}) {
  const meta = STATUS_META[status];
  const tone = toneStyle(meta.tone, colors);
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        background: tone.bg,
        color: tone.fg,
        borderRadius: 999,
        padding: size === "sm" ? "3px 10px" : "5px 12px",
        fontSize: size === "sm" ? 12 : 13,
        fontWeight: 800,
        whiteSpace: "nowrap",
      }}
    >
      <span style={{ width: 7, height: 7, borderRadius: 999, background: tone.dot }} />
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
  colors: Colors;
  tone?: "default" | "danger";
  active?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="mf-tap"
      style={{
        width: 44,
        height: 44,
        borderRadius: 12,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        border: `1px solid ${colors.controlBorder}`,
        background: active ? colors.accent : colors.card,
        color:
          tone === "danger"
            ? colors.destructive
            : active
              ? colors.accentForeground
              : colors.foreground,
        cursor: "pointer",
        flexShrink: 0,
      }}
    >
      {children}
    </button>
  );
}

function PrimaryButton({
  label,
  onClick,
  colors,
  icon,
  disabled = false,
  compact = false,
  ariaLabel,
}: {
  label: string;
  onClick?: () => void;
  colors: Colors;
  icon?: React.ReactNode;
  disabled?: boolean;
  compact?: boolean;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
      className="mf-tap"
      style={{
        minHeight: compact ? 40 : 46,
        borderRadius: 12,
        border: "none",
        background: disabled ? colors.disabled : colors.primary,
        color: disabled ? colors.disabledForeground : colors.primaryForeground,
        fontFamily: "inherit",
        fontSize: compact ? 12.5 : 14,
        fontWeight: 800,
        padding: compact ? "0 12px" : "0 16px",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 7,
        cursor: disabled ? "default" : "pointer",
        whiteSpace: "nowrap",
      }}
    >
      {icon}
      {label}
    </button>
  );
}

function SecondaryButton({
  label,
  onClick,
  colors,
  icon,
  disabled = false,
}: {
  label: string;
  onClick?: () => void;
  colors: Colors;
  icon?: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="mf-tap"
      style={{
        minHeight: 46,
        borderRadius: 12,
        border: `1px solid ${disabled ? colors.border : colors.controlBorder}`,
        background: "transparent",
        color: disabled ? colors.disabledForeground : colors.foreground,
        fontFamily: "inherit",
        fontSize: 13.5,
        fontWeight: 800,
        padding: "0 14px",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 7,
        cursor: disabled ? "default" : "pointer",
        whiteSpace: "nowrap",
      }}
    >
      {icon}
      {label}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/*  Media block — one button that opens the review flow                */
/* ------------------------------------------------------------------ */

function PostMedia({
  post,
  colors,
  onOpen,
  height = 168,
  interactive = true,
}: {
  post: V2Post;
  colors: Colors;
  onOpen?: () => void;
  height?: number;
  interactive?: boolean;
}) {
  const first = post.media[0];
  const extra = post.media.length - 1;

  if (!first) {
    return (
      <button
        type="button"
        onClick={onOpen}
        aria-label="لا توجد وسائط — افتح المنشور لإضافة صورة أو فيديو"
        className="mf-tap"
        style={{
          width: "100%",
          minHeight: 92,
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
          fontSize: 12.5,
          fontWeight: 800,
          lineHeight: 1.6,
          padding: "10px 14px",
        }}
      >
        <ImageOff size={22} />
        لا توجد وسائط — إنستغرام لن ينشر
      </button>
    );
  }

  const frame = (
    <>
      {first.kind === "image" ? (
        <img
          src={mediaUrl(first.url)}
          alt=""
          loading="lazy"
          decoding="async"
          style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
        />
      ) : (
        <span
          style={{
            width: "100%",
            height: "100%",
            background: colors.accent,
            color: colors.accentForeground,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            fontSize: 13,
            fontWeight: 800,
          }}
        >
          <Video size={30} />
          فيديو · {arNum(first.duration ?? "")}
        </span>
      )}

      <span style={{ position: "absolute", top: 10, right: 10 }}>
        <StatusChip status={post.status} colors={colors} />
      </span>

      {extra > 0 && (
        <span
          style={{
            position: "absolute",
            top: 10,
            left: 10,
            background: "rgba(0,0,0,.72)",
            color: "#fff",
            borderRadius: 999,
            padding: "3px 10px",
            fontSize: 12,
            fontWeight: 800,
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
          }}
        >
          <Layers size={12} /> {arNum(extra)}+
        </span>
      )}
    </>
  );

  if (!interactive) {
    return (
      <div
        style={{
          position: "relative",
          width: "100%",
          height,
          borderRadius: 0,
          overflow: "hidden",
          background: colors.muted,
        }}
      >
        {frame}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`فتح المنشور: ${post.title}`}
      className="mf-tap"
      style={{
        position: "relative",
        width: "100%",
        height,
        borderRadius: 14,
        overflow: "hidden",
        border: "none",
        padding: 0,
        cursor: "pointer",
        background: colors.muted,
        display: "block",
      }}
    >
      {frame}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/*  Pre-flight line inside the card                                    */
/* ------------------------------------------------------------------ */

function PreflightLine({
  post,
  colors,
  onOpen,
}: {
  post: V2Post;
  colors: Colors;
  onOpen: () => void;
}) {
  const issues = preflightIssues(post, post.channels);
  const blocks = blockingIssues(issues);
  const first = blocks[0] ?? issues[0];
  if (!first) return null;
  const isBlock = first.severity === "block";
  return (
    <div
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 8,
        background: isBlock ? colors.warningSoft : colors.blueSoft,
        color: isBlock ? colors.warning : colors.blue,
        borderRadius: 10,
        padding: "8px 10px",
        fontSize: 12,
        fontWeight: 700,
        lineHeight: 1.7,
      }}
    >
      <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
      <span style={{ flex: 1 }}>
        {first.title}
        {first.severity === "block" ? ` — ${first.fixLabel ?? ""}` : ""}
      </span>
      <button
        type="button"
        onClick={onOpen}
        style={{
          border: "none",
          background: "transparent",
          color: "inherit",
          fontFamily: "inherit",
          fontSize: 12,
          fontWeight: 800,
          textDecoration: "underline",
          cursor: "pointer",
          padding: "0 6px",
          minHeight: 44,
          minWidth: 44,
          marginBlock: -10,
          flexShrink: 0,
        }}
      >
        راجع
      </button>
    </div>
  );
}


/* ------------------------------------------------------------------ */
/*  Channel state row — dot + word, never colour alone                 */
/* ------------------------------------------------------------------ */

function ChannelRow({ post, colors }: { post: V2Post; colors: Colors }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
      {post.channels.map((channel) => {
        const { text, state } = channelStateLabel(post, channel);
        const color =
          state === "published"
            ? colors.accentForeground
            : state === "failed"
              ? colors.destructive
              : state === "pending"
                ? colors.blue
                : colors.mutedForeground;
        return (
          <span
            key={channel}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              background: colors.secondary,
              color: colors.secondaryForeground,
              borderRadius: 8,
              padding: "4px 8px",
              fontSize: 12,
              fontWeight: 700,
            }}
          >
            <ChannelGlyph channel={channel} size={13} onCard={false} />
            {CHANNEL_LABEL[channel]}
            <span style={{ color, fontWeight: 800 }}>· {text}</span>
          </span>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  The card                                                          */
/* ------------------------------------------------------------------ */

function PostCard({
  post,
  colors,
  onOpen,
  onPrimary,
  onSwipeApprove,
}: {
  post: V2Post;
  colors: Colors;
  onOpen: () => void;
  onPrimary: () => void;
  /** swipe-in-RTL gesture: only offered for clean review cards */
  onSwipeApprove?: () => void;
}) {
  const action = primaryAction(post);
  const swipeable = Boolean(onSwipeApprove);
  const [dx, setDx] = useState(0);
  const swipeStart = useRef<number | null>(null);
  const SWIPE_DONE = 96;

  const onTouchStart = (event: React.TouchEvent<HTMLElement>) => {
    if (!swipeable) return;
    swipeStart.current = event.touches[0]?.clientX ?? null;
  };
  const onTouchMove = (event: React.TouchEvent<HTMLElement>) => {
    if (!swipeable || swipeStart.current === null) return;
    const delta = (event.touches[0]?.clientX ?? 0) - swipeStart.current;
    // RTL: swiping right (positive) reveals the approve action
    if (delta > 0) setDx(Math.min(132, delta * 0.7));
    else if (delta < -8) setDx(0);
  };
  const onTouchEnd = () => {
    if (!swipeable) return;
    const committed = dx >= SWIPE_DONE;
    swipeStart.current = null;
    setDx(0);
    if (committed) onSwipeApprove?.();
  };

  return (
    <div style={{ position: "relative" }}>
      {swipeable && dx > 0 && (
        <div
          aria-hidden
          style={{
            position: "absolute",
            inset: 0,
            borderRadius: 16,
            background: colors.accent,
            color: colors.accentForeground,
            display: "flex",
            alignItems: "center",
            justifyContent: "flex-start",
            gap: 8,
            paddingInlineStart: 18,
            fontSize: 13,
            fontWeight: 800,
          }}
        >
          <CheckCheck size={18} />
          {dx >= SWIPE_DONE ? "أفلت للاعتماد" : "اعتماد"}
        </div>
      )}
      <article
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        style={{
          position: "relative",
          transform: dx ? `translateX(${dx}px)` : undefined,
          transition: swipeStart.current === null ? "transform .18s ease" : undefined,
          background: colors.card,
          border: "1px solid " + colors.border,
          borderInlineStart: post.status === "failed" ? `3px solid ${colors.destructive}` : undefined,
          borderRadius: 16,
          padding: 12,
          display: "flex",
          flexDirection: "column",
          gap: 10,
          textAlign: "right",
        }}
      >
      <PostMedia post={post} colors={colors} onOpen={onOpen} />

      <h3
        style={{
          margin: 0,
          fontSize: 15,
          fontWeight: 800,
          lineHeight: 1.55,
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
          fontSize: 12.5,
          lineHeight: 1.75,
          color: colors.mutedForeground,
          display: "-webkit-box",
          WebkitLineClamp: 2,
          WebkitBoxOrient: "vertical",
          overflow: "hidden",
        }}
      >
        {post.body.replace(/\n/g, " · ")}
      </p>

      {(post.status === "review" || post.status === "failed") && (
        <PreflightLine post={post} colors={colors} onOpen={onOpen} />
      )}

      {/* Honest state: a scheduled post lives on the device until the queue
          flushes. Saying nothing makes the owner think it is already public. */}
      {(post.status === "approved" || post.status === "scheduled" || post.status === "review") && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            fontSize: 11.5,
            fontWeight: 700,
            color: colors.mutedForeground,
          }}
        >
          <CloudOff size={13} />
          {post.status === "review" ? "لم يُرسل بعد — ينتظر اعتمادك" : "محفوظ على الجهاز · يُرسل عند توفر الشبكة"}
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
        {post.sourceType === "whatsapp" ? (
          <PlatformIcon platform="whatsapp" size={12} />
        ) : null}
        <span>{post.sourceGroup}</span>
        <span>·</span>
        {post.scheduledAt && post.status !== "published" ? (
          <span style={{ color: colors.blue, fontWeight: 800 }}>
            {scheduledLabel(post.scheduledAt)}
          </span>
        ) : (
          <span>{relativeTime(post.createdAt)}</span>
        )}
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        {action && (
          <PrimaryButton
            label={action.label}
            onClick={onPrimary}
            colors={colors}
            icon={action.icon}
          />
        )}
        {/* Details is a secondary inspection, not a second decision: a quiet
            44px icon keeps the row's visual weight on the one real action. */}
        <button
          type="button"
          onClick={onOpen}
          aria-label={`تفاصيل المنشور: ${post.title}`}
          title="التفاصيل"
          className="mf-tap"
          style={{
            width: 44,
            height: 44,
            flexShrink: 0,
            borderRadius: 12,
            border: `1px solid ${colors.controlBorder}`,
            background: colors.card,
            color: colors.secondaryForeground,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
            marginInlineStart: "auto",
          }}
        >
          <MoreHorizontal size={18} />
        </button>
      </div>
      </article>
    </div>
  );
}

function primaryAction(post: V2Post): { label: string; icon: React.ReactNode } | null {
  // Answer "إلى أين سيُنشر؟" on the button itself — the owner should not have
  // to open a sheet to learn the destination.
  const ready = post.channels.filter(
    (channel) => post.results[channel]?.status !== "published",
  );
  const channels =
    ready.length > 0 ? ` · ${ready.map((channel) => CHANNEL_LABEL[channel]).join(" و")}` : "";
  switch (post.status) {
    case "review":
      return { label: `راجع واعتمد${channels}`, icon: <ListChecks size={16} /> };
    case "failed":
      return { label: "أصلح وأعد المحاولة", icon: <RotateCcw size={16} /> };
    case "approved":
    case "scheduled":
      return { label: `نشر الآن${channels}`, icon: <Send size={16} /> };
    case "draft":
      return { label: "أكمل التجهيز", icon: <Pencil size={16} /> };
    case "published":
      return null;
    default:
      return null;
  }
}

/* ------------------------------------------------------------------ */
/*  Publish sheet — channel choice + pre-flight gate                   */
/* ------------------------------------------------------------------ */

function PublishSheet({
  post,
  colors,
  pending,
  onClose,
  onPublish,
  onFix,
}: {
  post: V2Post;
  colors: Colors;
  pending: boolean;
  onClose: () => void;
  onPublish: (channels: V2Channel[]) => void;
  onFix: (issue: PreflightIssue) => void;
}) {
  const failed = retryChannels(post);
  const isRetry = post.status === "failed" && failed.length > 0;
  const [selected, setSelected] = useState<V2Channel[]>(isRetry ? failed : post.channels);
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(pending ? { current: null } : panelRef);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!pending && event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, pending]);

  const issues = preflightIssues(post, selected);
  const blocked = blockingIssues(issues);
  const ready = selected.length > 0 && blocked.length === 0;

  const toggle = (channel: V2Channel) => {
    const alreadyPublished = post.results[channel]?.status === "published";
    if (alreadyPublished || pending) return;
    setSelected((current) =>
      current.includes(channel)
        ? current.filter((item) => item !== channel)
        : [...current, channel],
    );
  };

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="publish-sheet-title"
      tabIndex={-1}
      style={{
        position: "absolute",
        inset: 0,
        background: colors.overlay,
        display: "flex",
        alignItems: "flex-end",
        zIndex: 60,
        borderRadius: 30,
        overflow: "hidden",
      }}
      onClick={onClose}
    >
      <div
        onClick={(event) => event.stopPropagation()}
        style={{
          width: "100%",
          maxHeight: "94%",
          overflowY: "auto",
          background: colors.background,
          borderRadius: "22px 22px 0 0",
          display: "flex",
          flexDirection: "column",
          boxShadow: "0 -12px 40px rgba(0,0,0,.25)",
        }}
      >
        <header
          style={{
            padding: "14px 16px 10px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
          }}
        >
          <div>
            <h3 id="publish-sheet-title" style={{ margin: 0, fontSize: 16, fontWeight: 800, color: colors.foreground }}>
              {isRetry ? "إصلاح وإعادة المحاولة" : "النشر إلى"}
            </h3>
            <span style={{ fontSize: 12, color: colors.mutedForeground }}>
              {isRetry
                ? "سنعيد المحاولة على القنوات الفاشلة فقط — لن يُعاد ما نُشر."
                : "اختر القنوات، وسنفحص المنشور قبل الإرسال."}
            </span>
          </div>
          <IconButton label="إغلاق" onClick={() => (pending ? undefined : onClose())} colors={colors}>
            <X size={17} />
          </IconButton>
        </header>

        <div style={{ padding: "0 16px", display: "flex", flexDirection: "column", gap: 8 }}>
          {post.channels.map((channel) => {
            const published = post.results[channel]?.status === "published";
            const active = selected.includes(channel) && !published;
            return (
              <button
                key={channel}
                type="button"
                aria-pressed={active}
                aria-disabled={published}
                onClick={() => toggle(channel)}
                className="mf-tap"
                style={{
                  minHeight: 56,
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  background: active ? colors.accent : colors.card,
                  border: `1.5px solid ${active ? colors.primary : colors.controlBorder}`,
                  borderRadius: 13,
                  padding: "8px 12px",
                  fontFamily: "inherit",
                  cursor: published ? "default" : "pointer",
                  textAlign: "right",
                }}
              >
                <span
                  aria-hidden
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: 6,
                    border: `2px solid ${active ? colors.primary : colors.controlBorder}`,
                    background: active ? colors.primary : "transparent",
                    color: colors.primaryForeground,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                  }}
                >
                  {active && <Check size={14} strokeWidth={3} />}
                </span>
                <PlatformIcon platform={channel} size={20} />
                <span style={{ flex: 1, fontSize: 14, fontWeight: 800, color: colors.foreground }}>
                  {CHANNEL_LABEL[channel]}
                </span>
                {published ? (
                  <span style={{ fontSize: 12, fontWeight: 800, color: colors.accentForeground }}>
                    نُشر سابقاً
                  </span>
                ) : failed.includes(channel) ? (
                  <span style={{ fontSize: 12, fontWeight: 800, color: colors.destructive }}>
                    فشل سابقاً
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        <div
          role="status"
          aria-live="polite"
          style={{
            padding: "10px 16px 0",
            fontSize: 12.5,
            fontWeight: 700,
            color: pending ? colors.primary : colors.mutedForeground,
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          {pending ? <Loader2 size={14} className="spin" /> : <ShieldCheck size={14} />}
          {pending
            ? "جارٍ الإرسال إلى المنصات — لا تغلق الشاشة"
            : `${arNum(selected.length)} قناة محددة · ${arNum(issues.length)} ملاحظة فحص`}
        </div>

        {issues.length > 0 && (
          <div style={{ padding: "10px 16px 0", display: "flex", flexDirection: "column", gap: 8 }}>
            <span style={{ fontSize: 12.5, fontWeight: 800, color: colors.foreground, display: "inline-flex", gap: 6, alignItems: "center" }}>
              <ShieldCheck size={15} color={colors.primary} /> الفحص المسبق
            </span>
            {issues.map((issue) => (
              <div
                key={`${issue.id}-${issue.channel}`}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 8,
                  background: issue.severity === "block" ? colors.destructiveSoft : colors.warningSoft,
                  color: issue.severity === "block" ? colors.destructive : colors.warning,
                  borderRadius: 11,
                  padding: "9px 11px",
                  fontSize: 12,
                  lineHeight: 1.7,
                  fontWeight: 700,
                }}
              >
                <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                <span style={{ flex: 1 }}>
                  <strong style={{ display: "block" }}>{issue.title}</strong>
                  {issue.detail}
                </span>
                {issue.fixLabel && (
                  <button
                    type="button"
                    onClick={() => onFix(issue)}
                    className="mf-tap"
                    style={{
                      minHeight: 44,
                      border: "none",
                      background: issue.severity === "block" ? colors.destructive : colors.warning,
                      color: issue.severity === "block" ? colors.destructiveForeground : colors.warningForeground,
                      borderRadius: 8,
                      fontFamily: "inherit",
                      fontSize: 12,
                      fontWeight: 800,
                      padding: "0 10px",
                      cursor: "pointer",
                      flexShrink: 0,
                    }}
                  >
                    {issue.fixLabel}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        <div
          style={{ padding: "12px 16px 18px", display: "flex", flexDirection: "column", gap: 8 }}
          aria-busy={pending}
        >
          <PrimaryButton
            label={
              pending
                ? "جارٍ الإرسال…"
                : ready
                  ? isRetry
                    ? `أعد المحاولة على ${selected.map((c) => CHANNEL_LABEL[c]).join(" و")}`
                    : "انشر الآن"
                  : `${arNum(blocked.length)} مانع قبل النشر`
            }
            onClick={() => (ready && !pending ? onPublish(selected) : undefined)}
            disabled={!ready || pending}
            colors={colors}
            icon={
              pending ? (
                <Loader2 size={16} className="spin" />
              ) : ready ? (
                <Send size={16} />
              ) : (
                <AlertCircle size={16} />
              )
            }
          />
          <SecondaryButton
            label="إلغاء"
            onClick={() => (pending ? undefined : onClose())}
            disabled={pending}
            colors={colors}
          />
          <p style={{ margin: 0, fontSize: 12, color: colors.mutedForeground, lineHeight: 1.7 }}>
            {post.sourceType === "whatsapp"
              ? `المصدر: ${post.sourceGroup} · محتوى واتساب لا يُنشر عليه.`
              : "منشور يدوي داخل مساحة العمل."}
          </p>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Detail sheet — "التفاصيل": open the post, edit, retry, delete      */
/* ------------------------------------------------------------------ */

function FilterSheet({
  colors,
  resultCount,
  platform,
  source,
  sort,
  onPlatform,
  onSource,
  onSort,
  onReset,
  onClose,
}: {
  colors: Colors;
  resultCount: number;
  platform: "all" | V2Channel;
  source: "all" | "whatsapp" | "manual";
  sort: "priority" | "newest";
  onPlatform: (next: "all" | V2Channel) => void;
  onSource: (next: "all" | "whatsapp" | "manual") => void;
  onSort: (next: "priority" | "newest") => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(panelRef);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const row = (label: string, children: React.ReactNode) => (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <span style={{ fontSize: 12, fontWeight: 800, color: colors.mutedForeground }}>{label}</span>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{children}</div>
    </div>
  );

  const chip = (isActive: boolean, label: string, onClick: () => void, icon?: React.ReactNode) => (
    <button
      key={label}
      type="button"
      onClick={onClick}
      aria-pressed={isActive}
      className="mf-tap"
      style={{
        minHeight: 44,
        borderRadius: 999,
        border: `1px solid ${isActive ? colors.primary : colors.controlBorder}`,
        background: isActive ? colors.accent : colors.card,
        color: isActive ? colors.accentForeground : colors.secondaryForeground,
        fontFamily: "inherit",
        fontSize: 12.5,
        fontWeight: 800,
        padding: "0 13px",
        cursor: "pointer",
        whiteSpace: "nowrap",
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
      }}
    >
      {icon}
      {label}
    </button>
  );

  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 60,
        background: "rgba(6,16,26,.46)",
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
      }}
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="filter-title"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        style={{
          width: "100%",
          background: colors.card,
          borderRadius: "22px 22px 0 0",
          padding: "16px 16px 18px",
          display: "flex",
          flexDirection: "column",
          gap: 16,
          boxShadow: "0 -12px 40px rgba(0,0,0,.25)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <h3 id="filter-title" style={{ margin: 0, fontSize: 16, fontWeight: 800, color: colors.foreground }}>
            تصفية المنشورات
          </h3>
          <span style={{ flex: 1 }} />
          <IconButton label="إغلاق" onClick={onClose} colors={colors}>
            <X size={17} />
          </IconButton>
        </div>

        {row(
          "المنصة",
          <>
            {chip(platform === "all", "كل المنصات", () => onPlatform("all"))}
            {chip(
              platform === "facebook",
              "فيسبوك",
              () => onPlatform("facebook"),
              <PlatformIcon platform="facebook" size={13} />,
            )}
            {chip(
              platform === "instagram",
              "إنستغرام",
              () => onPlatform("instagram"),
              <PlatformIcon platform="instagram" size={13} />,
            )}
          </>,
        )}

        {row(
          "المصدر",
          <>
            {chip(source === "all", "كل المصادر", () => onSource("all"))}
            {chip(source === "whatsapp", "واتساب", () => onSource("whatsapp"), <PlatformIcon platform="whatsapp" size={13} />)}
            {chip(source === "manual", "إنشاء يدوي", () => onSource("manual"))}
          </>,
        )}

        {row(
          "الترتيب",
          <>
            {chip(sort === "priority", "الأولوية", () => onSort("priority"))}
            {chip(sort === "newest", "الأحدث", () => onSort("newest"))}
          </>,
        )}

        <div style={{ display: "flex", gap: 8 }}>
          <div style={{ flex: 1 }}>
            <PrimaryButton
              label={
                resultCount === 0
                  ? "لا نتائج — امسح التصفية"
                  : `اعرض ${pluralArabic(resultCount, {
                      one: "منشوراً واحداً",
                      two: "منشورين",
                      few: "منشورات",
                      many: "منشوراً",
                    })}`
              }
              onClick={onClose}
              colors={colors}
              icon={<CheckCheck size={16} />}
            />
          </div>
          <SecondaryButton label="مسح التصفية" onClick={onReset} colors={colors} />
        </div>
      </div>
    </div>
  );
}

function DetailSheet({
  post,
  colors,
  onClose,
  onReview,
  onPublish,
  onSchedule,
  onDelete,
  onFix,
}: {
  post: V2Post;
  colors: Colors;
  onClose: () => void;
  onReview: () => void;
  onPublish: () => void;
  onSchedule: () => void;
  onDelete: () => void;
  onFix: (issue: PreflightIssue) => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(panelRef);
  const [tab, setTab] = useState<V2Channel>(post.channels[0] ?? "facebook");
  const issues = preflightIssues(post, post.channels);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const text = tab === "instagram" && post.instagramBody ? post.instagramBody : post.body;

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="detail-sheet-title"
      tabIndex={-1}
      style={{
        position: "absolute",
        inset: 0,
        background: colors.overlay,
        display: "flex",
        alignItems: "flex-end",
        zIndex: 55,
        borderRadius: 30,
        overflow: "hidden",
      }}
      onClick={onClose}
    >
      <div
        onClick={(event) => event.stopPropagation()}
        style={{
          width: "100%",
          maxHeight: "94%",
          overflowY: "auto",
          background: colors.background,
          borderRadius: "22px 22px 0 0",
          boxShadow: "0 -12px 40px rgba(0,0,0,.25)",
        }}
      >
        <header style={{ padding: "14px 16px 8px", display: "flex", alignItems: "center", gap: 10 }}>
          <StatusChip status={post.status} colors={colors} size="md" />
          <span style={{ flex: 1 }} />
          <IconButton label="إغلاق" onClick={onClose} colors={colors}>
            <X size={17} />
          </IconButton>
        </header>

        <div
          style={{
            padding: "0 16px",
            display: "flex",
            gap: 7,
            overflowX: "auto",
            scrollbarWidth: "none",
            scrollSnapType: "x proximity",
          }}
        >
          {post.channels.map((channel) => {
            const active = tab === channel;
            return (
              <button
                key={channel}
                type="button"
                onClick={() => setTab(channel)}
                aria-pressed={active}
                className="mf-tap"
                style={{
                  minHeight: 44,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  borderRadius: 12,
                  border: `1.5px solid ${active ? colors.primary : colors.controlBorder}`,
                  background: active ? colors.accent : colors.card,
                  color: active ? colors.accentForeground : colors.secondaryForeground,
                  fontFamily: "inherit",
                  fontSize: 13,
                  fontWeight: 800,
                  padding: "0 13px",
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                }}
              >
                <ChannelGlyph channel={channel} size={13} onCard={false} />
                {CHANNEL_LABEL[channel]}
              </button>
            );
          })}
        </div>

        <div style={{ padding: "12px 16px 18px", display: "flex", flexDirection: "column", gap: 10 }}>
          <div
            style={{
              background: colors.card,
              border: `1px solid ${colors.border}`,
              borderRadius: 16,
              overflow: "hidden",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 9, padding: "11px 13px" }}>
              <span
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: 999,
                  background: colors.card,
                  border: `1px solid ${colors.border}`,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                <PlatformIcon platform={tab} size={30} />
              </span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontSize: 13, fontWeight: 800, color: colors.foreground }}>
                  {tab === "instagram" ? "menaflow.store" : "متجر MenaFlow"}
                </span>
                <span style={{ fontSize: 12, color: colors.mutedForeground }}>
                  {post.scheduledAt && post.status !== "published"
                    ? `يُنشر ${scheduledLabel(post.scheduledAt)}`
                    : relativeTime(post.createdAt)}
                </span>
              </span>
            </div>

            <p
              style={{
                margin: 0,
                padding: "0 13px 10px",
                fontSize: 13,
                lineHeight: 1.85,
                color: colors.foreground,
                whiteSpace: "pre-line",
              }}
            >
              {text}
            </p>

            <PostMedia post={post} colors={colors} interactive={false} height={150} />

            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                padding: "9px 13px",
                borderTop: `1px solid ${colors.border}`,
                fontSize: 11.5,
                fontWeight: 700,
                color: colors.mutedForeground,
              }}
            >
              <PlatformIcon platform={tab} size={12} />
              منشور من {tab === "instagram" ? "menaflow.store" : "متجر MenaFlow"}
            </div>
          </div>

          {issues.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {issues.map((issue) => (
                <div
                  key={`${issue.id}-${issue.channel}`}
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    gap: 8,
                    background: issue.severity === "block" ? colors.destructiveSoft : colors.warningSoft,
                    color: issue.severity === "block" ? colors.destructive : colors.warning,
                    borderRadius: 11,
                    padding: "9px 11px",
                    fontSize: 12,
                    lineHeight: 1.7,
                    fontWeight: 700,
                  }}
                >
                  <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                  <span style={{ flex: 1 }}>{issue.title}</span>
                  {issue.fixLabel && (
                    <button
                      type="button"
                      onClick={() => onFix(issue)}
                      className="mf-tap"
                      style={{
                        minHeight: 44,
                        border: "none",
                        background: issue.severity === "block" ? colors.destructive : colors.warning,
                        color: issue.severity === "block" ? colors.destructiveForeground : colors.warningForeground,
                        borderRadius: 8,
                        fontFamily: "inherit",
                        fontSize: 12,
                        fontWeight: 800,
                        padding: "0 10px",
                        cursor: "pointer",
                        flexShrink: 0,
                      }}
                    >
                      {issue.fixLabel}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {post.status === "published" && post.permalink && (
            <a
              href={post.permalink}
              target="_blank"
              rel="noreferrer noopener"
              className="mf-tap"
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 7,
                minHeight: 44,
                borderRadius: 12,
                border: `1px solid ${colors.controlBorder}`,
                color: colors.foreground,
                textDecoration: "none",
                fontSize: 13,
                fontWeight: 800,
              }}
            >
              <ExternalLink size={15} /> افتح المنشور على المنصة
            </a>
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {post.status === "review" && (
              <PrimaryButton label="راجع واعتمد" onClick={onReview} colors={colors} icon={<ListChecks size={16} />} />
            )}
            {(post.status === "approved" || post.status === "scheduled" || post.status === "failed") && (
              <PrimaryButton
                label={post.status === "failed" ? "أصلح وأعد المحاولة" : "انشر الآن"}
                onClick={onPublish}
                colors={colors}
                icon={<Send size={16} />}
              />
            )}
            <div style={{ display: "flex", gap: 8 }}>
              <SecondaryButton label="تعديل" onClick={onReview} colors={colors} icon={<Pencil size={15} />} />
              <SecondaryButton label="جدولة" onClick={onSchedule} colors={colors} icon={<CalendarClock size={15} />} />
              <SecondaryButton label="حذف" onClick={onDelete} colors={colors} icon={<Trash2 size={15} />} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Schedule sheet — presets, not a calendar                           */
/* ------------------------------------------------------------------ */

function ScheduleSheet({
  post,
  colors,
  onClose,
  onDismiss,
  onConfirm,
}: {
  post: V2Post;
  colors: Colors;
  onClose: () => void;
  onDismiss: () => void;
  onConfirm: (label: string) => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(panelRef);
  const presets = useMemo(() => {
    const now = new Date();
    const at = (dayOffset: number, hour: number) => {
      const date = new Date(now);
      date.setDate(date.getDate() + dayOffset);
      date.setHours(hour, 0, 0, 0);
      return date;
    };
    const candidates = [
      { label: "اليوم ٧:٠٠ م", date: at(0, 19) },
      { label: "غداً ١٠:٠٠ ص", date: at(1, 10) },
      { label: "غداً ٧:٠٠ م", date: at(1, 19) },
      { label: "بعد غد ١٢:٠٠ م", date: at(2, 12) },
    ];
    return candidates.filter((candidate) => candidate.date.getTime() > now.getTime());
  }, []);
  const [choice, setChoice] = useState(0);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onDismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onDismiss]);

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="schedule-sheet-title"
      tabIndex={-1}
      style={{
        position: "absolute",
        inset: 0,
        background: colors.overlay,
        display: "flex",
        alignItems: "flex-end",
        zIndex: 58,
        borderRadius: 30,
        overflow: "hidden",
      }}
      onClick={onDismiss}
    >
      <div
        onClick={(event) => event.stopPropagation()}
        style={{
          width: "100%",
          background: colors.background,
          borderRadius: "22px 22px 0 0",
          padding: "14px 16px 18px",
          display: "flex",
          flexDirection: "column",
          gap: 10,
          boxShadow: "0 -12px 40px rgba(0,0,0,.25)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <h3 id="schedule-sheet-title" style={{ margin: 0, flex: 1, fontSize: 16, fontWeight: 800, color: colors.foreground }}>
            جدولة النشر
          </h3>
          <IconButton label="إغلاق" onClick={onDismiss} colors={colors}>
            <X size={17} />
          </IconButton>
        </div>
        <p style={{ margin: 0, fontSize: 12.5, color: colors.mutedForeground, lineHeight: 1.7 }}>
          {post.title} — اختر موعداً جاهزاً؛ يمكنك الضبط الدقيق لاحقاً.
        </p>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {presets.map((preset, index) => {
            const active = choice === index;
            return (
              <button
                key={preset.label}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setChoice(index)}
                className="mf-tap"
                style={{
                  minHeight: 48,
                  borderRadius: 12,
                  border: `1.5px solid ${active ? colors.primary : colors.controlBorder}`,
                  background: active ? colors.accent : colors.card,
                  color: active ? colors.accentForeground : colors.foreground,
                  fontFamily: "inherit",
                  fontSize: 13.5,
                  fontWeight: 800,
                  textAlign: "right",
                  padding: "0 14px",
                  cursor: "pointer",
                }}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <PrimaryButton
            label="أكّد الجدولة"
            onClick={() => presets[choice] && onConfirm(presets[choice].label)}
            colors={colors}
            icon={<CalendarClock size={16} />}
          />
          <SecondaryButton label="إلغاء" onClick={onDismiss} colors={colors} />
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Review flow — the heart of v2                                      */
/* ------------------------------------------------------------------ */

function ReviewFlow({
  queue,
  index,
  colors,
  pending,
  onClose,
  onApproveAndPublish,
  onApproveAndSchedule,
  onSkip,
  onSaveEdit,
  onFix,
}: {
  queue: V2Post[];
  index: number;
  colors: Colors;
  /** publishing is in flight — freeze the decision bar and announce it */
  pending: boolean;
  onClose: () => void;
  onApproveAndPublish: () => void;
  onApproveAndSchedule: () => void;
  onSkip: () => void;
  onSaveEdit: (text: string, channel: V2Channel) => void;
  onFix: (issue: PreflightIssue) => void;
}) {
  const post = queue[index];
  const [tab, setTab] = useState<V2Channel>(post?.channels[0] ?? "facebook");
  const [edit, setEdit] = useState<{ id: string; text: string } | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(pending ? { current: null } : panelRef);

  useEffect(() => {
    setTab(post?.channels[0] ?? "facebook");
    setEdit(null);
  }, [post?.id, post?.channels]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (pending) return;
      if (event.key === "Escape") onClose();
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        onApproveAndPublish();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onApproveAndPublish, pending]);

  if (!post) return null;

  const issues = preflightIssues(post, post.channels);
  const blocked = blockingIssues(issues);
  const channelText =
    tab === "instagram" && post.instagramBody ? post.instagramBody : post.body;
  const text = edit?.id === post.id ? edit.text : channelText;
  const edited = edit?.id === post.id;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="review-flow-title"
      style={{
        position: "absolute",
        inset: 0,
        background: colors.background,
        zIndex: 50,
        display: "flex",
        flexDirection: "column",
        borderRadius: 30,
        overflow: "hidden",
      }}
    >
      <header
        style={{
          padding: "12px 14px",
          display: "flex",
          alignItems: "center",
          gap: 8,
          borderBottom: `1px solid ${colors.border}`,
          background: colors.card,
        }}
      >
        <IconButton label="إغلاق المراجعة" onClick={onClose} colors={colors}>
          <X size={17} />
        </IconButton>
        <span style={{ flex: 1, textAlign: "right" }}>
          <span
            id="review-flow-title"
            style={{ display: "block", fontSize: 14, fontWeight: 800, color: colors.foreground }}
          >
            راجع التالي
          </span>
          <span style={{ fontSize: 12, color: colors.mutedForeground }}>
            {arNum(index + 1)} من {arNum(queue.length)} · {post.sourceGroup}
          </span>
        </span>
        <span
          aria-hidden
          style={{
            width: 80,
            height: 6,
            borderRadius: 999,
            background: colors.secondary,
            overflow: "hidden",
          }}
        >
          <span
            style={{
              display: "block",
              width: `${Math.round(((index + 1) / queue.length) * 100)}%`,
              height: "100%",
              background: colors.primary,
            }}
          />
        </span>
      </header>

      <div
        ref={panelRef}
        style={{ flex: 1, overflowY: "auto", padding: "12px 14px 140px", display: "flex", flexDirection: "column", gap: 10 }}
      >
        {/* Round D — the post as the platform will render it, not as a generic
            card. The header/action bar are the platform's own furniture. */}
        <div
          style={{
            background: colors.card,
            border: `1px solid ${colors.border}`,
            borderRadius: 16,
            overflow: "hidden",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 9, padding: "10px 12px" }}>
            <PlatformIcon platform={tab} size={32} />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: colors.foreground }}>
                {tab === "instagram" ? "menaflow.store" : "متجر MenaFlow"}
              </div>
              <div style={{ fontSize: 11, color: colors.mutedForeground, display: "flex", alignItems: "center", gap: 4 }}>
                <Globe size={11} />
                {tab === "instagram" ? "Instagram" : "Facebook"} · مُعاينة
              </div>
            </div>
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 800,
                color: colors.mutedForeground,
                border: `1px solid ${colors.controlBorder}`,
                borderRadius: 999,
                padding: "2px 8px",
              }}
            >
              معاينة
            </span>
          </div>
          <PostMedia post={post} colors={colors} interactive={false} height={190} />
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 14,
              padding: "9px 12px",
              borderTop: `1px solid ${colors.border}`,
              color: colors.mutedForeground,
            }}
          >
            {tab === "instagram" ? (
              <>
                <Heart size={16} />
                <MessageCircle size={16} />
                <Send size={16} />
              </>
            ) : (
              <>
                <ThumbsUp size={16} />
                <MessageCircle size={16} />
                <Send size={16} />
              </>
            )}
            <span style={{ flex: 1 }} />
            <span style={{ fontSize: 11, fontWeight: 700 }}>
              {CHANNEL_LABEL[tab]}
            </span>
          </div>
        </div>

        <div style={{ display: "flex", gap: 7, overflowX: "auto" }}>
          {post.channels.map((channel) => {
            const active = tab === channel;
            return (
              <button
                key={channel}
                type="button"
                onClick={() => setTab(channel)}
                aria-pressed={active}
                className="mf-tap"
                style={{
                  minHeight: 44,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  borderRadius: 12,
                  border: `1.5px solid ${active ? colors.primary : colors.controlBorder}`,
                  background: active ? colors.accent : colors.card,
                  color: active ? colors.accentForeground : colors.secondaryForeground,
                  fontFamily: "inherit",
                  fontSize: 13,
                  fontWeight: 800,
                  padding: "0 13px",
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                }}
              >
                <ChannelGlyph channel={channel} size={13} onCard={false} />
                {CHANNEL_LABEL[channel]}
              </button>
            );
          })}
        </div>

        <label style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span style={{ fontSize: 12, fontWeight: 800, color: colors.mutedForeground }}>
            النص على {CHANNEL_LABEL[tab]} — عدّل هنا مباشرة
          </span>
          <textarea
            value={text}
            onChange={(event) => setEdit({ id: post.id, text: event.target.value })}
            rows={6}
            aria-label={`نص المنشور على ${CHANNEL_LABEL[tab]}`}
            style={{
              width: "100%",
              resize: "vertical",
              borderRadius: 13,
              border: `1.5px solid ${colors.controlBorder}`,
              background: colors.card,
              color: colors.foreground,
              fontFamily: "inherit",
              fontSize: 13.5,
              lineHeight: 1.85,
              padding: "10px 12px",
              textAlign: "right",
            }}
          />
          {tab === "instagram" && (
            <span style={{ fontSize: 12, color: colors.mutedForeground }}>
              {arNum(text.length)} / {arNum(2200)} حرف
            </span>
          )}
        </label>

        {issues.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {issues.map((issue) => (
              <div
                key={`${issue.id}-${issue.channel}`}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 8,
                  background: issue.severity === "block" ? colors.destructiveSoft : colors.warningSoft,
                  color: issue.severity === "block" ? colors.destructive : colors.warning,
                  borderRadius: 11,
                  padding: "9px 11px",
                  fontSize: 12,
                  lineHeight: 1.7,
                  fontWeight: 700,
                }}
              >
                <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                <span style={{ flex: 1 }}>{issue.title}</span>
                {issue.fixLabel && (
                  <button
                    type="button"
                    onClick={() => onFix(issue)}
                    className="mf-tap"
                    style={{
                      minHeight: 44,
                      border: "none",
                      background: issue.severity === "block" ? colors.destructive : colors.warning,
                      color: issue.severity === "block" ? colors.destructiveForeground : colors.warningForeground,
                      borderRadius: 8,
                      fontFamily: "inherit",
                      fontSize: 12,
                      fontWeight: 800,
                      padding: "0 10px",
                      cursor: "pointer",
                      flexShrink: 0,
                    }}
                  >
                    {issue.fixLabel}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <footer
        style={{
          position: "absolute",
          bottom: 0,
          right: 0,
          left: 0,
          background: colors.card,
          borderTop: `1px solid ${colors.border}`,
          padding: "10px 14px 16px",
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        <div style={{ display: "flex", gap: 8 }}>
          <PrimaryButton
            label={
              pending
                ? "جارٍ النشر…"
                : blocked.length > 0
                  ? `${arNum(blocked.length)} مانع — أصلحه`
                  : "اعتمد ونشر الآن"
            }
            onClick={() => (blocked.length > 0 || pending ? undefined : onApproveAndPublish())}
            disabled={blocked.length > 0 || pending}
            colors={colors}
            icon={
              pending ? (
                <Loader2 size={16} className="spin" />
              ) : blocked.length > 0 ? (
                <AlertCircle size={16} />
              ) : (
                <CheckCheck size={16} />
              )
            }
            ariaLabel="اعتمد المنشور وانشره الآن"
          />
          <SecondaryButton
            label="اعتمد وجدولة"
            onClick={() => (pending ? undefined : onApproveAndSchedule())}
            disabled={pending}
            colors={colors}
            icon={<CalendarClock size={15} />}
          />
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <SecondaryButton
            label="تخطي"
            onClick={() => (pending ? undefined : onSkip())}
            disabled={pending}
            colors={colors}
            icon={<ChevronRight size={15} />}
          />
          {edited && (
            <SecondaryButton
              label="احفظ التعديل"
              onClick={() => {
                onSaveEdit(text, tab);
                setEdit(null);
              }}
              colors={colors}
              icon={<Check size={15} />}
            />
          )}
          <span style={{ flex: 1 }} />
          <span
            role="status"
            aria-live="polite"
            style={{ fontSize: 12, color: colors.mutedForeground, alignSelf: "center" }}
          >
            {pending
              ? `يتم الإرسال إلى ${post.channels.map((c) => CHANNEL_LABEL[c]).join(" و")}…`
              : blocked.length > 0
                ? "لا يمكن النشر قبل إصلاح المانع"
                : post.channels.map((c) => CHANNEL_LABEL[c]).join(" و")}
          </span>
        </div>
      </footer>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Empty state — one message per tab, one CTA                          */
/* ------------------------------------------------------------------ */

function EmptyState({
  tab,
  colors,
  onCreate,
}: {
  tab: QueueTab;
  colors: Colors;
  onCreate: () => void;
}) {
  const copy: Record<QueueTab, { icon: React.ReactNode; title: string; body: string }> = {
    decision: {
      icon: <CheckCircle2 size={32} color={colors.accentForeground} />,
      title: "لا مهام قرار الآن",
      body: "كل المنشورات تمت مراجعتها. محتوى واتساب الجديد سيظهر هنا تلقائياً.",
    },
    scheduled: {
      icon: <CalendarClock size={32} color={colors.blue} />,
      title: "لا منشورات مجدولة",
      body: "اعتمد منشوراً واختر «اعتمد وجدولة» ليظهر هنا مع موعده.",
    },
    published: {
      icon: <Inbox size={32} color={colors.accentForeground} />,
      title: "لم يُنشر شيء بعد",
      body: "بعد النشر ستجد هنا المنشور ورابط فتحه على المنصة.",
    },
    drafts: {
      icon: <Pencil size={32} color={colors.mutedForeground} />,
      title: "لا مسودات",
      body: "ابدأ منشوراً جديداً أو أكمل تجهيز ما توقّف.",
    },
    all: {
      icon: <WifiOff size={32} color={colors.mutedForeground} />,
      title: "لا منشورات",
      body: "الرسائل المزامنة من واتساب تُحوّل إلى منشورات تظهر هنا.",
    },
  };
  const current = copy[tab];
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
        {current.icon}
      </div>
      <strong style={{ fontSize: 15, color: colors.foreground }}>{current.title}</strong>
      <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.8, color: colors.mutedForeground, maxWidth: 280 }}>
        {current.body}
      </p>
      {tab === "decision" ? (
        <PrimaryButton
          label="عرض المجدول"
          onClick={onCreate}
          colors={colors}
          icon={<CalendarClock size={16} />}
        />
      ) : (
        <PrimaryButton label="منشور جديد" onClick={onCreate} colors={colors} icon={<Plus size={16} />} />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Main                                                               */
/* ------------------------------------------------------------------ */

export default function ContentPostsScreenV2Preview() {
  const [theme, setTheme] = useState<ThemeMode>("light");
  const colors = MENA_COLORS[theme];

  const [posts, setPosts] = useState<V2Post[]>(() => createDemoPosts());
  const [tab, setTab] = useState<QueueTab>("decision");
  const [platform, setPlatform] = useState<"all" | V2Channel>("all");
  const [source, setSource] = useState<"all" | "whatsapp" | "manual">("all");
  const [sort, setSort] = useState<"priority" | "newest">("priority");
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);

  const [reviewQueue, setReviewQueue] = useState<string[] | null>(null);
  const [reviewIndex, setReviewIndex] = useState(0);

  const [detailId, setDetailId] = useState<string | null>(null);
  const [publishId, setPublishId] = useState<string | null>(null);
  const [scheduleId, setScheduleId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<V2Post | null>(null);

  const [toast, setToast] = useState<ToastState | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [publishingId, setPublishingId] = useState<string | null>(null);
  /** review card waiting for the publish animation before the queue moves on */
  const pendingAdvance = useRef<{ postId: string; finished: boolean } | null>(null);
  const toastTimer = useRef<number | null>(null);
  const publishTimer = useRef<number | null>(null);
  const nextButtonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [pulling, setPulling] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const pullStart = useRef<number | null>(null);
  const deleteDialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(deleteDialogRef);

  const showToast = useCallback(
    (next: Omit<ToastState, "id">) => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
      const id = Date.now();
      setToast({ ...next, id });
      // a toast carrying an undo stays until the user acts or dismisses it
      if (!next.actionLabel) {
        toastTimer.current = window.setTimeout(() => setToast(null), 6000);
      }
    },
    [],
  );

  useEffect(() => {
    if (theme === "dark") document.documentElement.classList.add("dark");
    else document.documentElement.classList.remove("dark");
  }, [theme]);

  useEffect(
    () => () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
      if (publishTimer.current) window.clearTimeout(publishTimer.current);
    },
    [],
  );

  const activeFilters =
    (platform !== "all" ? 1 : 0) + (source !== "all" ? 1 : 0) + (sort !== "priority" ? 1 : 0);

  const counts = useMemo(() => {
    const next: Record<QueueTab, number> = {
      decision: 0,
      scheduled: 0,
      published: 0,
      drafts: 0,
      all: posts.length,
    };
    for (const post of posts) {
      if (TAB_STATUSES.decision.includes(post.status)) next.decision += 1;
      if (TAB_STATUSES.scheduled.includes(post.status)) next.scheduled += 1;
      if (TAB_STATUSES.published.includes(post.status)) next.published += 1;
      if (TAB_STATUSES.drafts.includes(post.status)) next.drafts += 1;
    }
    return next;
  }, [posts]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return posts
      .filter((post) => TAB_STATUSES[tab].includes(post.status))
      .filter((post) => platform === "all" || post.channels.includes(platform))
      .filter((post) =>
        source === "all"
          ? true
          : source === "whatsapp"
            ? post.sourceType === "whatsapp"
            : post.sourceType !== "whatsapp",
      )
      .filter((post) =>
        !needle ||
        `${post.title} ${post.body} ${post.sourceGroup}`.toLowerCase().includes(needle),
      )
      .sort((left, right) =>
        sort === "priority"
          ? STATUS_PRIORITY[left.status] - STATUS_PRIORITY[right.status]
          : Date.parse(right.createdAt) - Date.parse(left.createdAt),
      );
  }, [posts, tab, platform, source, query, sort]);

  const detailPost = posts.find((post) => post.id === detailId) ?? null;
  const publishPost = posts.find((post) => post.id === publishId) ?? null;
  const schedulePost = posts.find((post) => post.id === scheduleId) ?? null;
  const queue = reviewQueue
    ? reviewQueue
        .map((id) => posts.find((post) => post.id === id))
        .filter((post): post is V2Post => Boolean(post))
    : [];
  const reviewPost = reviewQueue ? queue[reviewIndex] ?? null : null;

  /* ---------------- state helpers ---------------- */

  const patchPost = (id: string, patch: Partial<V2Post>) =>
    setPosts((current) =>
      current.map((post) => (post.id === id ? { ...post, ...patch } : post)),
    );

  const snapshot = () => posts;

  const restore = (snap: V2Post[]) => setPosts(snap);

  const startDecisionQueue = () => {
    const ids = posts
      .filter((post) => TAB_STATUSES.decision.includes(post.status))
      .sort(
        (left, right) =>
          STATUS_PRIORITY[left.status] - STATUS_PRIORITY[right.status] ||
          Date.parse(right.createdAt) - Date.parse(left.createdAt),
      )
      .map((post) => post.id);
    if (ids.length === 0) {
      nextButtonRef.current?.focus();
      showToast({ message: "لا توجد مهام قرار الآن", tone: "success" });
      return;
    }
    setReviewIndex(0);
    setReviewQueue(ids);
  };

  /** Returns true when the queue is finished (caller closes the flow). */
  const advanceReview = useCallback((): boolean => {
    if (!reviewQueue) return true;
    const next = reviewIndex + 1;
    if (next >= reviewQueue.length) {
      setReviewQueue(null);
      setReviewIndex(0);
      return true;
    }
    setReviewIndex(next);
    return false;
  }, [reviewQueue, reviewIndex]);

  /* ---------------- publish ---------------- */

  const runPublish = (post: V2Post, channels: V2Channel[]) => {
    if (publishingId) {
      showToast({ message: "هناك عملية نشر جارية — انتظر اكتمالها", tone: "info" });
      return;
    }
    const snap = snapshot();
    const target = channels.filter(
      (channel) => post.results[channel]?.status !== "published",
    );
    if (target.length === 0) {
      showToast({ message: "كل القنوات نُشرت بالفعل", tone: "info" });
      return;
    }
    setPublishingId(post.id);
    patchPost(post.id, {
      status: "publishing",
      results: {
        ...post.results,
        ...Object.fromEntries(target.map((channel) => [channel, { status: "pending" as const }])),
      },
    });
    publishTimer.current = window.setTimeout(() => {
      setPublishingId(null);
      setPosts((current) =>
        current.map((item) =>
          item.id === post.id
            ? {
                ...item,
                status: "published",
                results: {
                  ...item.results,
                  ...Object.fromEntries(
                    target.map((channel) => [channel, { status: "published" as const }]),
                  ),
                },
              }
            : item,
        ),
      );
      const waiting = pendingAdvance.current;
      pendingAdvance.current = null;
      if (waiting && waiting.postId === post.id) {
        if (waiting.finished) nextButtonRef.current?.focus();
        else setReviewIndex((current) => current + 1);
      }
      showToast({
        message: `تم النشر على ${target.map((c) => CHANNEL_LABEL[c]).join(" و")}`,
        tone: "success",
        actionLabel: "تراجع",
        onAction: () => restore(snap),
      });
    }, 1100);
  };

  const approveAndSchedule = (post: V2Post) => {
    const snap = snapshot();
    patchPost(post.id, { status: "approved" });
    showToast({
      message: "اعتُمد — سيُنشر عند الموعد المحدد",
      tone: "success",
      actionLabel: "تراجع",
      onAction: () => restore(snap),
    });
  };

  /** Approves without a toast; the caller decides whether it can be undone. */
  const approveForPublish = (post: V2Post) =>
    patchPost(post.id, { status: "approved" });

  const schedule = (post: V2Post, label: string) => {
    const snap = snapshot();
    patchPost(post.id, { status: "scheduled" });
    setScheduleId(null);
    const waiting = pendingAdvance.current;
    pendingAdvance.current = null;
    if (waiting && waiting.postId === post.id) {
      if (waiting.finished) nextButtonRef.current?.focus();
      else setReviewIndex((current) => current + 1);
    }
    showToast({
      message: `جُدول المنشور: ${label}`,
      tone: "success",
      actionLabel: "تراجع",
      onAction: () => restore(snap),
    });
  };



  /* ---------------- pull to refresh (round B) ---------------- */

  const PULL_TRIGGER = 64;

  const onPullStart = (event: React.TouchEvent<HTMLDivElement>) => {
    if (refreshing) return;
    if ((listRef.current?.scrollTop ?? 0) > 0) return;
    pullStart.current = event.touches[0]?.clientY ?? null;
  };

  const onPullMove = (event: React.TouchEvent<HTMLDivElement>) => {
    if (pullStart.current === null || refreshing) return;
    if ((listRef.current?.scrollTop ?? 0) > 0) {
      pullStart.current = null;
      setPulling(0);
      return;
    }
    const delta = (event.touches[0]?.clientY ?? 0) - pullStart.current;
    // resistance: the pull never travels as far as the finger
    setPulling(delta > 0 ? Math.min(90, delta * 0.55) : 0);
  };

  const onPullEnd = () => {
    const distance = pulling;
    pullStart.current = null;
    if (distance < PULL_TRIGGER) {
      setPulling(0);
      return;
    }
    setPulling(PULL_TRIGGER);
    setRefreshing(true);
    window.setTimeout(() => {
      setRefreshing(false);
      setPulling(0);
      showToast({ message: "حُدِّثت القائمة — لا تغييرات جديدة", tone: "info" });
    }, 900);
  };

  /* ---------------- bulk approval (round C) ---------------- */

  /** Posts that can go out right now without opening a single sheet. */
  const bulkReady = useMemo(
    () =>
      posts.filter(
        (post) =>
          post.status === "review" &&
          blockingIssues(preflightIssues(post, post.channels)).length === 0,
      ),
    [posts],
  );

  const approveMany = (targets: V2Post[]) => {
    if (targets.length === 0) return;
    const snap = snapshot();
    const ids = new Set(targets.map((post) => post.id));
    setPosts((current) =>
      current.map((post) => (ids.has(post.id) ? { ...post, status: "approved" as const } : post)),
    );
    showToast({
      message:
        targets.length === 1
          ? "اعتُمد منشور واحد — جاهز للنشر"
          : `اعتُمد ${pluralArabic(targets.length, {
              one: "منشور واحد",
              two: "منشوران",
              few: "منشورات",
              many: "منشوراً",
            })} — جاهزة للنشر`,
      tone: "success",
      actionLabel: "تراجع",
      onAction: () => restore(snap),
    });
  };

  const clearFilters = () => {
    setPlatform("all");
    setSource("all");
    setSort("priority");
    setQuery("");
  };

  const fixIssue = (post: V2Post, issue: PreflightIssue) => {
    if (issue.id === "needs_jpeg") {
      const snap = snapshot();
      patchPost(post.id, {
        media: post.media.map((item, index) =>
          index === 0 && item.kind === "image" ? { ...item, format: "jpeg" } : item,
        ),
      });
      showToast({
        message: "حُوّلت الصورة إلى JPEG — الفحص المسبق صار سليماً",
        tone: "success",
        actionLabel: "تراجع",
        onAction: () => restore(snap),
      });
      return;
    }
    if (issue.id === "no_media") {
      const snap = snapshot();
      patchPost(post.id, {
        media: [
          ...post.media,
          { url: "oud-box.jpg", kind: "image", format: "jpeg", ratio: 1 },
        ],
      });
      showToast({
        message: "أُضيفت صورة من المجموعة المصدر",
        tone: "success",
        actionLabel: "تراجع",
        onAction: () => restore(snap),
      });
      return;
    }
    if (issue.id === "ratio") {
      const snap = snapshot();
      patchPost(post.id, {
        media: post.media.map((item, index) =>
          index === 0 && item.kind === "image" ? { ...item, ratio: 0.8 } : item,
        ),
      });
      showToast({
        message: "قُصّت الصورة إلى ٤:٥",
        tone: "success",
        actionLabel: "تراجع",
        onAction: () => restore(snap),
      });
      return;
    }
    showToast({
      message: "قصّ النص يتم من المحرّر؛ هذه المعاينة لا تحرّر النص الطويل",
      tone: "info",
    });
  };

  const confirmDelete = () => {
    if (!deleteTarget) return;
    const snap = snapshot();
    const removed = deleteTarget;
    setPosts((current) => current.filter((post) => post.id !== removed.id));
    setDeleteTarget(null);
    setDetailId(null);
    showToast({ message: `حُذف نهائياً: ${removed.title}`, tone: "warning" });
  };

  /* ---------------- render ---------------- */

  return (
    <div
      dir="rtl"
      style={{
        minHeight: "100vh",
        background: colors.background,
        fontFamily: "Cairo, system-ui, sans-serif",
        color: colors.foreground,
        transition: "background .25s ease",
      }}
    >
      <style>{`@keyframes mf-spin { to { transform: rotate(360deg); } }
        .spin { animation: mf-spin 1s linear infinite; }
        ::-webkit-scrollbar { width: 8px; height: 8px; }
        ::-webkit-scrollbar-thumb { background: ${colors.border}; border-radius: 8px; }
        button:focus-visible, a:focus-visible, input:focus-visible, textarea:focus-visible {
          outline: 2.5px solid ${colors.primary};
          outline-offset: 2px;
        }
        .mf-tap { transition: filter .15s ease, transform .1s ease, background .15s ease, border-color .15s ease; }
        .mf-rail { scrollbar-width: none; -ms-overflow-style: none; }
        .mf-rail::-webkit-scrollbar { display: none; }
        .mf-phone, .mf-phone * { scrollbar-width: none; -ms-overflow-style: none; }
        .mf-phone *::-webkit-scrollbar { display: none; }
        .mf-phone { overscroll-behavior: contain; -webkit-overflow-scrolling: touch; }
        @media (max-width: 600px) {
          .mf-rail { mask-image: linear-gradient(to left, #000 0, #000 calc(100% - 18px), transparent 100%); }
        }
        .mf-tap:hover { filter: brightness(1.05); }
        .mf-tap:active { transform: scale(.98); }
        .mf-search::placeholder { color: ${colors.mutedForeground}; opacity: 1; }
        @media (prefers-reduced-motion: reduce) {
          .spin { animation: none; }
          .mf-tap { transition: none; }
          .mf-tap:active { transform: none; }
        }
        @media (max-width: 900px) {
          .mf-notes { display: none !important; }
          .mf-notes[data-open="true"] { display: flex !important; width: 100% !important; }
          .mf-notes-toggle { display: inline-flex !important; }
        }
        @media (max-width: 600px) {
          /* on a real phone the mockup should be the app, not a framed canvas */
          .mf-stage { padding: 0 !important; gap: 0 !important; }
          .mf-phone {
            width: 100% !important;
            max-width: none !important;
            height: calc(100dvh - 61px) !important;
            min-height: 0 !important;
            border: none !important;
            border-radius: 0 !important;
            box-shadow: none !important;
          }
          .mf-appbar { padding: 10px 12px 0 !important; gap: 8px !important; }
          .mf-notes-toggle { display: none !important; }
        }`}</style>

      <header
        className="mf-demo-header"
        style={{
          position: "sticky",
          top: 0,
          zIndex: 70,
          background: colors.card,
          borderBottom: `1px solid ${colors.border}`,
          padding: "14px 22px",
          display: "flex",
          alignItems: "center",
          gap: 14,
          flexWrap: "wrap",
        }}
      >
        <style>{`@media (max-width: 600px) {
          .mf-demo-header { padding: 8px 12px !important; }
          .mf-demo-header h1 { font-size: 14px !important; }
          .mf-demo-sub { display: none !important; }
        }`}</style>
        <div style={{ flex: 1, minWidth: 240 }}>
          <h1 style={{ margin: 0, fontSize: 18, fontWeight: 800, color: colors.foreground }}>
            MenaFlow — المنشورات v2
          </h1>
          <p className="mf-demo-sub" style={{ margin: "2px 0 0", fontSize: 12.5, color: colors.mutedForeground }}>
            طابور قرارات: «راجع التالي» + فحص مسبق قبل النشر + إعادة محاولة للقناة الفاشلة فقط.
          </p>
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
            border: `1px solid ${colors.controlBorder}`,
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

      <div
        className="mf-stage"
        style={{
          position: "relative",
          display: "flex",
          gap: 26,
          padding: 26,
          alignItems: "flex-start",
          justifyContent: "center",
          flexWrap: "wrap",
        }}
      >
        <div
          className="mf-phone"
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
          <div
            className="mf-appbar"
            style={{
              padding: "16px 16px 10px",
              display: "flex",
              flexDirection: "column",
              gap: 12,
              background: colors.background,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <div style={{ flex: 1 }}>
                <h2 style={{ margin: 0, fontSize: 21, fontWeight: 800, color: colors.foreground }}>
                  المنشورات
                </h2>
                <span
                  aria-live="polite"
                  style={{ fontSize: 12, color: colors.mutedForeground }}
                >
                  {pluralArabic(posts.length, {
                    one: "منشور واحد",
                    two: "منشوران",
                    few: "منشورات",
                    many: "منشوراً",
                  })}
                  {" · "}
                  {counts.decision > 0
                    ? `${counter(counts.decision)} بانتظار قرارك`
                    : "لا قرارات معلّقة"}
                </span>
              </div>
              <IconButton
                label="بحث"
                colors={colors}
                active={searchOpen}
                onClick={() => {
                  setSearchOpen((open) => !open);
                  setQuery("");
                }}
              >
                <Search size={17} />
              </IconButton>
              <IconButton label="منشور جديد" colors={colors} onClick={() => showToast({ message: "فتح شاشة إنشاء منشور…", tone: "info" })}>
                <Plus size={17} />
              </IconButton>
            </div>

            {searchOpen && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  background: colors.card,
                  border: `1.5px solid ${colors.controlBorder}`,
                  borderRadius: 13,
                  padding: "0 12px",
                  minHeight: 44,
                }}
              >
                <Search size={16} color={colors.mutedForeground} />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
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
                    minHeight: 44,
                  }}
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label="مسح البحث"
                    style={{
                      width: 44,
                      height: 44,
                      border: "none",
                      background: "transparent",
                      color: colors.mutedForeground,
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <X size={16} />
                  </button>
                )}
              </div>
            )}

            {/* Workload at a glance: how many decisions are *review* vs *broken*.
                One number ("5") hides the difference between "approve" and
                "fix", which are different jobs. */}
            {counts.decision > 0 && (
              <div style={{ display: "flex", gap: 6 }}>
                {(
                  [
                    {
                      key: "review",
                      label: "مراجعة",
                      value: posts.filter(
                        (post) => post.status === "review" && TAB_STATUSES.decision.includes(post.status),
                      ).length,
                      color: colors.accentForeground,
                      soft: colors.accent,
                    },
                    {
                      key: "failed",
                      label: "تحتاج إصلاحاً",
                      value: posts.filter((post) => post.status === "failed").length,
                      color: colors.destructive,
                      soft: colors.destructiveSoft,
                    },
                  ] as const
                ).map((item) =>
                  item.value === 0 ? null : (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => {
                        setTab("decision");
                        setPlatform("all");
                        setSource("all");
                      }}
                      className="mf-tap"
                      style={{
                        flex: 1,
                        minHeight: 44,
                        borderRadius: 12,
                        /* the fill alone is too close to the page background,
                           and controlBorder drops under 3:1 on these tints —
                           the tone colour is the only boundary that passes */
                        border: `1px solid ${item.color}`,
                        background: item.soft,
                        color: item.color,
                        fontFamily: "inherit",
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        padding: "0 12px",
                        cursor: "pointer",
                      }}
                    >
                      <span
                        style={{
                          fontSize: 16,
                          fontWeight: 800,
                          fontVariantNumeric: "tabular-nums",
                        }}
                      >
                        {counter(item.value)}
                      </span>
                      <span style={{ fontSize: 12, fontWeight: 700 }}>{item.label}</span>
                    </button>
                  ),
                )}
              </div>
            )}

            {/* Bulk path — only clean cards, always undoable as one step */}
            {bulkReady.length > 1 && (
              <button
                type="button"
                onClick={() => approveMany(bulkReady)}
                className="mf-tap"
                style={{
                  minHeight: 44,
                  borderRadius: 13,
                  border: `1px solid ${colors.primary}`,
                  background: colors.accent,
                  color: colors.accentForeground,
                  fontFamily: "inherit",
                  fontSize: 13,
                  fontWeight: 800,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 8,
                  cursor: "pointer",
                }}
              >
                <CheckCheck size={16} />
                اعتمد {pluralArabic(bulkReady.length, {
                  one: "الواحد الجاهز",
                  two: "الاثنين الجاهزين",
                  few: "الجاهزة",
                  many: "الجاهزاً",
                })}{" "}
                ({counter(bulkReady.length)})
              </button>
            )}

            {/* The one action that defines the screen */}
            <button
              ref={nextButtonRef}
              type="button"
              onClick={startDecisionQueue}
              className="mf-tap"
              style={{
                minHeight: 52,
                borderRadius: 15,
                border: "none",
                background: counts.decision > 0 ? colors.primary : colors.secondary,
                color: counts.decision > 0 ? colors.primaryForeground : colors.secondaryForeground,
                fontFamily: "inherit",
                fontSize: 14,
                fontWeight: 800,
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "0 14px",
                cursor: "pointer",
                textAlign: "right",
                boxShadow: counts.decision > 0 ? `0 8px 22px ${colors.primary}44` : "none",
              }}
            >
              {counts.decision > 0 ? <Play size={18} /> : <CheckCircle2 size={18} />}
              <span style={{ flex: 1 }}>
                {counts.decision > 0 ? "راجع التالي" : "لا مهام قرار الآن"}
              </span>
              <span
                style={{
                  background: counts.decision > 0 ? colors.primaryForeground : colors.secondary,
                  color: counts.decision > 0 ? colors.primary : colors.mutedForeground,
                  borderRadius: 999,
                  minWidth: 28,
                  height: 26,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 14,
                  fontWeight: 800,
                  fontVariantNumeric: "tabular-nums",
                  padding: "0 6px",
                }}
              >
                {counter(counts.decision)}
              </span>
            </button>
          </div>

          {/* Filters — one rail instead of three stacked rows.
              Tabs/counts stay visible; platform, source and sort fold into a
              «تصفية» sheet so the phone keeps a single scrolling line. */}
          <div
            style={{
              display: "flex",
              gap: 6,
              alignItems: "center",
              padding: "0 16px 10px",
              background: colors.background,
            }}
          >
            <div
              role="tablist"
              aria-label="تصفية المنشورات"
              className="mf-rail"
              style={{
                flex: 1,
                minWidth: 0,
                display: "flex",
                gap: 6,
                overflowX: "auto",
                scrollbarWidth: "none",
                scrollSnapType: "x proximity",
              }}
            >
              <div style={{ display: "flex", gap: 6, paddingInline: 2 }}>
              {DECISION_TABS.map((item) => {
                const active = tab === item;
                const urgent = item === "decision" && counts.decision > 0;
                return (
                  <button
                    key={item}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setTab(item)}
                    className="mf-tap"
                    style={{
                      flex: "0 0 auto",
                      scrollSnapAlign: "start",
                      minHeight: 44,
                      borderRadius: 12,
                      border: active ? "none" : `1px solid ${colors.controlBorder}`,
                      background: active ? colors.primary : colors.card,
                      color: active ? colors.primaryForeground : colors.secondaryForeground,
                      fontFamily: "inherit",
                      fontSize: 12.5,
                      fontWeight: 800,
                      padding: "0 12px",
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    {TAB_LABEL[item]}
                    <span
                      aria-hidden
                      style={{
                        background: active
                          ? colors.primaryForeground
                          : urgent
                            ? colors.destructive
                            : colors.secondary,
                        color: active
                          ? colors.primary
                          : urgent
                            ? colors.destructiveForeground
                            : colors.secondaryForeground,
                        borderRadius: 999,
                        minWidth: 28,
                        height: 26,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontSize: 14,
                        fontWeight: 800,
                        fontVariantNumeric: "tabular-nums",
                        padding: "0 6px",
                      }}
                    >
                      {counter(counts[item])}
                    </span>
                  </button>
                );
              })}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setFilterOpen(true)}
              aria-label="تصفية المنشورات"
              aria-expanded={filterOpen}
              className="mf-tap"
              style={{
                position: "relative",
                flex: "0 0 auto",
                width: 44,
                height: 44,
                borderRadius: 12,
                border: `1px solid ${
                  platform !== "all" || source !== "all" || sort !== "priority"
                    ? colors.primary
                    : colors.controlBorder
                }`,
                background:
                  platform !== "all" || source !== "all" || sort !== "priority"
                    ? colors.accent
                    : colors.card,
                color:
                  platform !== "all" || source !== "all" || sort !== "priority"
                    ? colors.accentForeground
                    : colors.secondaryForeground,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 2,
                cursor: "pointer",
              }}
            >
              <Filter size={16} />
              {activeFilters > 0 && (
                <span
                  aria-hidden
                  style={{
                    position: "absolute",
                    top: 3,
                    insetInlineStart: 3,
                    minWidth: 15,
                    height: 15,
                    padding: "0 3px",
                    borderRadius: 999,
                    background: colors.primary,
                    color: colors.primaryForeground,
                    fontSize: 9.5,
                    fontWeight: 800,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  {arNum(activeFilters)}
                </span>
              )}
            </button>
          </div>

          {(visible.length > 0 || activeFilters > 0) && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "0 16px 8px",
                minHeight: 30,
              }}
            >
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  fontSize: 11.5,
                  fontWeight: 700,
                  color: colors.mutedForeground,
                }}
              >
                <ChevronDown size={13} />
                {pluralArabic(visible.length, {
                  one: "منشور واحد",
                  two: "منشوران",
                  few: "منشورات",
                  many: "منشوراً",
                })}
                {activeFilters > 0 ? " بعد التصفية" : ` · حسب ${sort === "priority" ? "الأولوية" : "الأحدث"}`}
              </span>
              <span style={{ flex: 1 }} />
              {activeFilters > 0 && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="mf-tap"
                  style={{
                    minHeight: 32,
                    borderRadius: 999,
                    border: `1px solid ${colors.controlBorder}`,
                    background: colors.card,
                    color: colors.secondaryForeground,
                    fontFamily: "inherit",
                    fontSize: 11.5,
                    fontWeight: 800,
                    padding: "0 10px",
                    marginBlock: -6,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  مسح التصفية
                </button>
              )}
            </div>
          )}

          {/* List */}
          <div
            ref={listRef}
            onTouchStart={onPullStart}
            onTouchMove={onPullMove}
            onTouchEnd={onPullEnd}
            aria-busy={refreshing}
            style={{
              flex: 1,
              overflowY: "auto",
              overflowX: "hidden",
              padding: "0 16px 96px",
              display: "flex",
              flexDirection: "column",
              gap: 12,
              overscrollBehaviorY: "contain",
            }}
          >
            {/* pull indicator travels with the finger, then snaps back */}
            <div
              aria-hidden={pulling === 0 && !refreshing}
              style={{
                height: pulling,
                overflow: "hidden",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
                fontSize: 11.5,
                fontWeight: 700,
                color: colors.mutedForeground,
                transition: pullStart.current === null ? "height .2s ease" : undefined,
              }}
            >
              {refreshing ? <Loader2 size={14} className="spin" /> : <ArrowDown size={14} />}
              {refreshing
                ? "جارٍ التحديث…"
                : pulling >= PULL_TRIGGER
                  ? "أفلت للتحديث"
                  : "اسحب للتحديث"}
            </div>
            {visible.length === 0 ? (
              <EmptyState
                tab={tab}
                colors={colors}
                onCreate={() =>
                  tab === "decision"
                    ? setTab("scheduled")
                    : showToast({ message: "فتح شاشة إنشاء منشور…", tone: "info" })
                }
              />
            ) : (
              visible.map((post) => (
                <PostCard
                  key={post.id}
                  post={post}
                  colors={colors}
                  onOpen={() => setDetailId(post.id)}
                  onSwipeApprove={
                    post.status === "review" &&
                    blockingIssues(preflightIssues(post, post.channels)).length === 0
                      ? () => approveMany([post])
                      : undefined
                  }
                  onPrimary={() => {
                    if (post.status === "review") {
                      setReviewIndex(0);
                      setReviewQueue([post.id]);
                    } else if (post.status === "failed") {
                      setPublishId(post.id);
                    } else if (post.status === "approved" || post.status === "scheduled") {
                      setPublishId(post.id);
                    } else if (post.status === "draft") {
                      showToast({ message: "فتح المحرّر لإكمال التجهيز…", tone: "info" });
                    }
                  }}
                />
              ))
            )}
          </div>

          {/* Toast */}
          {toast && (
            <div
              key={toast.id}
              role="status"
              aria-live="polite"
              style={{
                position: "absolute",
                bottom: detailPost || publishPost || scheduleId ? 176 : "max(18px, env(safe-area-inset-bottom))",
                right: 14,
                left: 14,
                background: theme === "light" ? "#12222E" : "#050B12",
                color: "#fff",
                borderRadius: 13,
                padding: "10px 12px",
                display: "flex",
                alignItems: "center",
                gap: 10,
                fontSize: 12.5,
                fontWeight: 700,
                boxShadow: "0 12px 34px rgba(0,0,0,.3)",
                zIndex: 80,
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
                    minHeight: 44,
                    padding: "0 8px",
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
              <button
                type="button"
                aria-label="إغلاق التنبيه"
                onClick={() => setToast(null)}
                style={{
                  width: 44,
                  height: 44,
                  flexShrink: 0,
                  border: "none",
                  background: "transparent",
                  color: "#FFFFFF",
                  cursor: "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  marginBlock: -10,
                  marginInlineEnd: -8,
                }}
              >
                <X size={15} />
              </button>
            </div>
          )}

          {/* Sheets & flows */}
          {reviewPost && !detailPost && (
            <ReviewFlow
              queue={queue}
              index={reviewIndex}
              colors={colors}
              pending={publishingId === reviewPost.id}
              onClose={() => {
                setReviewQueue(null);
                setReviewIndex(0);
              }}
              onApproveAndPublish={() => {
                const post = reviewPost;
                // clean card: approve + publish in place; a mixed-channel retry
                // still needs the publish sheet so the channel choice is explicit
                if (blockingIssues(preflightIssues(post, post.channels)).length === 0) {
                  const finished = advanceReview();
                  approveForPublish(post);
                  pendingAdvance.current = { postId: post.id, finished };
                  runPublish({ ...post, status: "approved" }, post.channels);
                  return;
                }
                advanceReview();
                approveForPublish(post);
                setPublishId(post.id);
              }}
              onApproveAndSchedule={() => {
                const post = reviewPost;
                const finished = advanceReview();
                approveAndSchedule(post);
                pendingAdvance.current = { postId: post.id, finished };
                setScheduleId(post.id);
              }}
              onSkip={() => {
                if (advanceReview()) {
                  nextButtonRef.current?.focus();
                  showToast({
                    message: "فُرغت قائمة القرار — المنشورات المتخطاة باقية في التبويب",
                    tone: "info",
                  });
                }
              }}
              onSaveEdit={(next, channel) => {
                const post = reviewPost;
                if (!post) return;
                const snap = snapshot();
                patchPost(post.id, {
                  body: channel === "instagram" ? post.body : next,
                  instagramBody: channel === "instagram" ? next : post.instagramBody,
                });
                showToast({
                  message: "حُفظ النص — بقي المنشور في قائمة القرار حتى تعتمده",
                  tone: "success",
                  actionLabel: "تراجع",
                  onAction: () => restore(snap),
                });
              }}
              onFix={(issue) => reviewPost && fixIssue(reviewPost, issue)}
            />
          )}

          {detailPost && (
            <DetailSheet
              post={detailPost}
              colors={colors}
              onClose={() => setDetailId(null)}
              onReview={() => {
                setDetailId(null);
                setReviewIndex(0);
                setReviewQueue([detailPost.id]);
              }}
              onPublish={() => {
                setDetailId(null);
                setPublishId(detailPost.id);
              }}
              onSchedule={() => {
                setDetailId(null);
                if (detailPost.status === "review") approveAndSchedule(detailPost);
                setScheduleId(detailPost.id);
              }}
              onDelete={() => setDeleteTarget(detailPost)}
              onFix={(issue) => fixIssue(detailPost, issue)}
            />
          )}

          {publishPost && (
            <PublishSheet
              post={publishPost}
              colors={colors}
              pending={publishingId === publishPost.id}
              onClose={() => (publishingId === publishPost.id ? undefined : setPublishId(null))}
              onPublish={(channels) => {
                const post = publishPost;
                setPublishId(null);
                runPublish(post, channels);
              }}
              onFix={(issue) => fixIssue(publishPost, issue)}
            />
          )}

          {filterOpen && (
            <FilterSheet
              colors={colors}
              resultCount={visible.length}
              platform={platform}
              source={source}
              sort={sort}
              onPlatform={setPlatform}
              onSource={setSource}
              onSort={setSort}
              onReset={clearFilters}
              onClose={() => setFilterOpen(false)}
            />
          )}

          {schedulePost && (
            <ScheduleSheet
              post={schedulePost}
              colors={colors}
              onClose={() => setScheduleId(null)}
              onConfirm={(label) => schedule(schedulePost, label)}
              onDismiss={() => {
                const waiting = pendingAdvance.current;
                pendingAdvance.current = null;
                setScheduleId(null);
                if (!waiting) return;
                if (waiting.finished) nextButtonRef.current?.focus();
                else setReviewIndex((current) => current + 1);
              }}
            />
          )}

          {/* Delete = explicit confirmation, never a fake undo */}
          {deleteTarget && (
            <div
              ref={deleteDialogRef}
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="delete-title"
              tabIndex={-1}
              style={{
                position: "absolute",
                inset: 0,
                background: colors.overlay,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 24,
                zIndex: 90,
                borderRadius: 30,
              }}
            >
              <div
                style={{
                  background: colors.card,
                  borderRadius: 18,
                  padding: 18,
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                  width: "100%",
                }}
              >
                <h3 id="delete-title" style={{ margin: 0, fontSize: 15, fontWeight: 800, color: colors.foreground }}>
                  حذف المنشور نهائياً؟
                </h3>
                <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.8, color: colors.mutedForeground }}>
                  سيُحذف سجل المنشور من مساحة العمل والخادم
                  {deleteTarget.status === "published" ? "؛ وسيبقى على المنصة نفسها." : "."}
                  {" "}لا يوجد تراجع.
                </p>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    onClick={confirmDelete}
                    className="mf-tap"
                    style={{
                      flex: 1,
                      minHeight: 46,
                      borderRadius: 12,
                      border: "none",
                      background: colors.destructive,
                      color: colors.destructiveForeground,
                      fontFamily: "inherit",
                      fontSize: 13.5,
                      fontWeight: 800,
                      cursor: "pointer",
                    }}
                  >
                    حذف نهائي
                  </button>
                  <SecondaryButton label="إلغاء" onClick={() => setDeleteTarget(null)} colors={colors} />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Notes */}
        <aside
          className="mf-notes"
          data-open={notesOpen ? "true" : "false"}
          style={{ width: 340, maxWidth: "100%", display: "flex", flexDirection: "column", gap: 12 }}
        >
          <div style={{ background: colors.card, border: `1px solid ${colors.border}`, borderRadius: 18, padding: 16 }}>
            <h3 style={{ margin: "0 0 4px", fontSize: 15, fontWeight: 800, color: colors.foreground }}>
              لماذا v2؟
            </h3>
            <p style={{ margin: "0 0 12px", fontSize: 12, lineHeight: 1.85, color: colors.mutedForeground }}>
              الشاشة ليست معرض محتوى بل طابور قرارات. المالك يفتحها لثلاثين ثانية بين زبونين،
              والمقياس هو: كم قراراً أنهى قبل أن يعود؟
            </p>
            <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
              {DESIGN_NOTES.map((note) => (
                <div
                  key={note.title}
                  style={{
                    background: colors.secondary,
                    borderRadius: 13,
                    padding: "9px 11px",
                    textAlign: "right",
                  }}
                >
                  <div style={{ fontSize: 12.5, fontWeight: 800, color: colors.foreground }}>
                    {note.title}
                  </div>
                  <div style={{ fontSize: 12, lineHeight: 1.75, color: colors.mutedForeground }}>
                    {note.body}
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
            <p style={{ margin: 0, fontSize: 12, lineHeight: 1.9, color: colors.accentForeground }}>
              <strong>جرّب:</strong> «راجع التالي» ثم اعتمد واعتمد وجدولة · منشور الحقيبة PNG →
              «حوّلها إلى JPEG» ثم أعد المحاولة · الحقيبة الطولية → «اقصص إلى ٤:٥» ·
              الفيديو → إعادة محاولة عادية · زر التفاصيل → حذف (لاحظ التأكيد).
            </p>
          </div>

          <div
            style={{
              background: colors.card,
              border: `1px solid ${colors.border}`,
              borderRadius: 18,
              padding: 14,
              fontSize: 11.5,
              lineHeight: 1.9,
              color: colors.mutedForeground,
            }}
          >
            <strong style={{ color: colors.foreground }}>حدود مقصودة:</strong> لا تُعرض
            إعجابات/مشاهدات قبل وجود مصدر إحصاءات · واتساب مصدر لا قناة نشر · الحذف نهائي
            بتأكيد صريح (الخادم لا يوفّر استرجاعاً).
          </div>
        </aside>

        {/* Notes are hidden below 900px; this is the only way back to them.
            Absolute inside the stage, so it can never float over the phone. */}
        <button
          type="button"
          className="mf-notes-toggle"
          aria-expanded={notesOpen}
          onClick={() => setNotesOpen((open) => !open)}
          style={{
            display: "none",
            position: "absolute",
            top: 12,
            insetInlineStart: 12,
            zIndex: 5,
            width: 44,
            height: 44,
            borderRadius: 12,
            border: `1px solid ${colors.controlBorder}`,
            background: colors.card,
            color: colors.foreground,
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
            boxShadow: "0 4px 14px rgba(10,37,64,.14)",
          }}
        >
          {notesOpen ? <X size={17} /> : <ListChecks size={17} />}
          <span style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>
            {notesOpen ? "إخفاء الملاحظات" : "عرض ملاحظات التصميم"}
          </span>
        </button>
      </div>
    </div>
  );
}
