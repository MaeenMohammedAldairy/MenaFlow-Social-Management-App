import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { BrandMark, PlatformIcon, useFocusTrap } from "./_brand";
import {
  ArrowUpDown,
  BadgeCheck,
  Bell,
  Bookmark,
  CalendarDays,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  CircleAlert,
  CircleCheck,
  Clock,
  Ellipsis,
  ExternalLink,
  Eye,
  FileText,
  FlaskConical,
  Globe,
  Heart,
  ImagePlus,
  Inbox,
  Info,
  ListFilter,
  MessageCircle,
  Moon,
  PartyPopper,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Share2,
  Sun,
  ThumbsUp,
  Trash2,
  WifiOff,
  X,
  Zap,
} from "lucide-react";

/* ------------------------------------------------------------------ */
/*  MenaFlow — Posts screen redesign prototype (interactive mockup)     */
/*  RTL Arabic · Media-first cards · Review screen · Publish sheet     */
/* ------------------------------------------------------------------ */

type Status =
  | "review"
  | "scheduled"
  | "published"
  | "draft"
  | "failed"
  | "approved"
  | "publishing";

type Platform = "facebook" | "instagram";
type TabKey = "all" | Exclude<Status, "publishing">;

interface Media {
  kind: "image" | "video";
  src: string;
}

interface ChannelResult {
  platform: Platform;
  ok: boolean;
  reason?: string;
}

interface Post {
  id: string;
  body: string;
  channels: Platform[];
  status: Status;
  source: string;
  ago: string;
  media: Media[];
  dayIndex?: number;
  timeLabel?: string;
  failReason?: string;
  results?: ChannelResult[];
  partial?: boolean;
  likes?: string;
}

interface Toast {
  id: number;
  title: string;
  desc?: string;
  kind: "ok" | "err" | "info";
}

const WEEK = [
  { day: "السبت", num: "29" },
  { day: "الأحد", num: "30" },
  { day: "الاثنين", num: "1" },
  { day: "الثلاثاء", num: "2" },
  { day: "الأربعاء", num: "3" },
  { day: "الخميس", num: "4" },
  { day: "الجمعة", num: "5" },
];

const TABS: { key: TabKey; label: string }[] = [
  { key: "all", label: "الكل" },
  { key: "review", label: "بانتظار المراجعة" },
  { key: "failed", label: "فشل النشر" },
  { key: "draft", label: "مسودات" },
  { key: "scheduled", label: "مجدول" },
  { key: "approved", label: "معتمد تلقائيًا" },
  { key: "published", label: "تم النشر" },
];

function seedPosts(): Post[] {
  return [
    {
      id: "p12",
      body: "تشكيلة العسل الملكي الجديدة\nينشر الآن على فيسبوك",
      channels: ["facebook"],
      status: "publishing",
      source: "واتساب · مجموعة العروض",
      ago: "الآن",
      media: [{ kind: "image", src: "dates.jpg" }],
    },
    {
      id: "p1",
      body: "عسل سدر دوعني ملكي، قطفة الموسم الجديد\nالكميات محدودة والتوصيل لجميع المحافظات\nللطلب راسلونا على الخاص",
      channels: ["facebook", "instagram"],
      status: "review",
      source: "واتساب · مجموعة العروض",
      ago: "قبل ساعتين",
      media: [
        { kind: "image", src: "honey.jpg" },
        { kind: "image", src: "dates.jpg" },
      ],
    },
    {
      id: "p2",
      body: "بن خولاني درجة أولى، محمص طازج كل صباح\nمتوفر بالكيلو والنصف كيلو\n#بن_يمني #خولان #قهوة_مختصة",
      channels: ["instagram"],
      status: "review",
      source: "واتساب · مجموعة البن",
      ago: "قبل 3 ساعات",
      media: [{ kind: "image", src: "coffee.jpg" }],
    },
    {
      id: "p9",
      body: "يسرنا إعلان افتتاح فرعنا الجديد في صنعاء - شارع حدة، بجانب برج الأطباء. خصم افتتاح 20% على جميع الأصناف لمدة ثلاثة أيام. أوقات الدوام من 9 صباحاً حتى 11 مساءً. أهلاً وسهلاً بكم جميعاً.",
      channels: ["facebook", "instagram"],
      status: "review",
      source: "إنشاء يدوي",
      ago: "قبل 5 ساعات",
      media: [],
    },
    {
      id: "p4",
      body: "وصل حديثاً: تشكيلة عبايات الشتاء\nخامات فاخرة وقصّات عصرية\nشاهدي الفيديو واختاري إطلالتك",
      channels: ["instagram"],
      status: "scheduled",
      source: "واتساب · مجموعة الأزياء",
      ago: "مجدول",
      media: [{ kind: "video", src: "fashion.jpg" }],
      dayIndex: 0,
      timeLabel: "6:30 م",
    },
    {
      id: "p3",
      body: "عود كمبودي معتق 10 سنوات\nثبات يدوم وفوحان يلفت الأنظار\nاطلب عينتك المجانية اليوم",
      channels: ["facebook", "instagram"],
      status: "scheduled",
      source: "واتساب · مجموعة العطور",
      ago: "مجدول",
      media: [{ kind: "image", src: "perfume.jpg" }],
      dayIndex: 3,
      timeLabel: "8:00 م",
    },
    {
      id: "p6",
      body: "عرض نهاية الأسبوع: خصم 15% على جميع أنواع البن\nالعرض سارٍ حتى نفاد الكمية",
      channels: ["facebook", "instagram"],
      status: "failed",
      source: "واتساب · مجموعة البن",
      ago: "قبل 6 ساعات",
      media: [{ kind: "image", src: "coffee.jpg" }],
      failReason: "تعذّر التحقق من رمز صفحة فيسبوك. أعد ربط الحساب ثم أعد المحاولة.",
      partial: true,
      results: [
        { platform: "instagram", ok: true },
        {
          platform: "facebook",
          ok: false,
          reason: "تعذّر التحقق من رمز صفحة فيسبوك. أعد ربط الحساب ثم أعد المحاولة.",
        },
      ],
    },
    {
      id: "p8",
      body: "قريباً: تشكيلة شتاء 2027\nتابعونا لموعد الإطلاق الرسمي",
      channels: ["facebook", "instagram"],
      status: "approved",
      source: "واتساب · مجموعة الأزياء",
      ago: "أمس",
      media: [{ kind: "image", src: "fashion.jpg" }],
    },
    {
      id: "p5",
      body: "بوكس التمر الملكي بالشوكولاتة\nهديتك المثالية للمناسبات\nمتوفر الآن بجميع فروعنا",
      channels: ["facebook", "instagram"],
      status: "published",
      source: "واتساب · مجموعة العروض",
      ago: "أمس",
      media: [{ kind: "image", src: "dates.jpg" }],
      likes: "248 تفاعلاً",
    },
    {
      id: "p11",
      body: "زبائننا الكرام\nتم تجديد مخزون البن الحمادي، والتحميص اليومي مستمر\nشكراً لثقتكم الدائمة",
      channels: ["facebook"],
      status: "published",
      source: "إنشاء يدوي",
      ago: "قبل 3 أيام",
      media: [{ kind: "image", src: "perfume.jpg" }],
      likes: "512 تفاعلاً",
    },
    {
      id: "p7",
      body: "مسودة: إعلان تخفيضات نهاية العام — يحتاج صياغة وصورة",
      channels: ["facebook"],
      status: "draft",
      source: "إنشاء يدوي",
      ago: "قبل يومين",
      media: [],
    },
  ];
}

function statusTheme(s: Status, dark: boolean): { label: string; fg: string; bg: string; solid?: boolean } {
  switch (s) {
    case "review":
      return {
        label: "بانتظار المراجعة",
        fg: dark ? "#F2BF60" : "#9A5A00",
        bg: dark ? "rgba(242,191,96,.16)" : "#FBF0D9",
      };
    case "scheduled":
      return {
        label: "مجدول",
        fg: dark ? "#8DB8F2" : "#285FA8",
        bg: dark ? "rgba(141,184,242,.16)" : "#E5EDF9",
      };
    case "approved":
      return {
        label: "معتمد تلقائيًا",
        fg: dark ? "#72E0B8" : "#08644F",
        bg: dark ? "rgba(114,224,184,.14)" : "#DDF3E9",
      };
    case "published":
      return {
        label: "تم النشر",
        fg: dark ? "#07271F" : "#FFFFFF",
        bg: dark ? "#35C799" : "#087F68",
        solid: true,
      };
    case "draft":
      return {
        label: "مسودة",
        fg: dark ? "#A6B6C2" : "#5F6F7F",
        bg: dark ? "rgba(166,182,194,.16)" : "#EDF1F0",
      };
    case "failed":
      return {
        label: "فشل النشر",
        fg: dark ? "#FF7A7A" : "#FFFFFF",
        bg: dark ? "rgba(255,122,122,.16)" : "#C62828",
        solid: !dark,
      };
    case "publishing":
      return {
        label: "جارٍ النشر…",
        fg: dark ? "#8DB8F2" : "#285FA8",
        bg: dark ? "rgba(141,184,242,.16)" : "#E5EDF9",
      };
  }
}

function themeVars(dark: boolean): Record<string, string> {
  return dark
    ? {
        "--mf-page": "#060D16",
        "--mf-bg": "#0D1722",
        "--mf-card": "#152331",
        "--mf-fg": "#EAF1F5",
        "--mf-muted": "#A6B6C2",
        "--mf-border": "#2C3E4B",
        "--mf-primary": "#35C799",
        "--mf-primary-fg": "#07271F",
        "--mf-accent": "#173D32",
        "--mf-danger": "#FF7A7A",
        "--mf-input": "#0D1722",
        "--mf-fb": "#80ACF0",
        "--mf-ig": "#E17AB9",
      }
    : {
        "--mf-page": "#E7EEEb",
        "--mf-bg": "#F5F7F6",
        "--mf-card": "#FFFFFF",
        "--mf-fg": "#152B3B",
        "--mf-muted": "#5F6F7F",
        "--mf-border": "#D7E1DC",
        "--mf-primary": "#087F68",
        "--mf-primary-fg": "#FFFFFF",
        "--mf-accent": "#DDF3E9",
        "--mf-danger": "#C62828",
        "--mf-input": "#FFFFFF",
        "--mf-fb": "#1F5FBF",
        "--mf-ig": "#B32D78",
      };
}

function asset(file: string): string {
  const base =
    (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/";
  return `${base}mockup-posts/${file}`;
}

function postCount(n: number): string {
  if (n === 1) return "منشور واحد";
  if (n === 2) return "منشوران";
  if (n <= 10) return `${n} منشورات`;
  return `${n} منشوراً`;
}

function resultSummary(n: number, filtered: boolean): string {
  if (n === 0) return filtered ? "لا توجد منشورات مطابقة" : "لا توجد منشورات بعد";
  if (!filtered) return postCount(n);
  if (n === 1) return "منشور واحد مطابق";
  if (n === 2) return "منشوران مطابقان";
  if (n <= 10) return `${n} منشورات مطابقة`;
  return `${n} منشورًا مطابقًا`;
}

function readiness(post: Post): { hasText: boolean; hasMedia: boolean } {
  return { hasText: post.body.trim().length > 0, hasMedia: post.media.length > 0 };
}

function PlatformMark({ platform, size = 16 }: { platform: Platform; size?: number }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", lineHeight: 0 }}>
      <PlatformIcon platform={platform} size={size} />
    </span>
  );
}

function Sheet({
  children,
  onClose,
  labelledBy,
}: {
  children: ReactNode;
  onClose: () => void;
  labelledBy?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref);
  return (
    <div ref={ref} className="absolute inset-0 z-[60] flex items-end justify-center" role="dialog" aria-modal="true" aria-labelledby={labelledBy}>
      <div className="absolute inset-0 mf-fade" style={{ background: "rgba(4,12,20,.55)" }} onClick={onClose} />
      <div
        className="mf-sheet relative max-h-[90%] w-full overflow-y-auto rounded-t-[26px] px-5 pb-6 pt-3"
        style={{ background: "var(--mf-card)", color: "var(--mf-fg)" }}
      >
        <div className="mx-auto mb-4 h-1.5 w-12 rounded-full" style={{ background: "var(--mf-border)" }} />
        {children}
      </div>
    </div>
  );
}

function Dialog({
  children,
  onClose,
  labelledBy,
}: {
  children: ReactNode;
  onClose: () => void;
  labelledBy?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref);
  return (
    <div ref={ref} className="absolute inset-0 z-[70] flex items-center justify-center p-6" role="dialog" aria-modal="true" aria-labelledby={labelledBy}>
      <div className="absolute inset-0 mf-fade" style={{ background: "rgba(4,12,20,.55)" }} onClick={onClose} />
      <div
        className="mf-pop relative w-full max-w-[340px] rounded-[22px] border p-5"
        style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}
      >
        {children}
      </div>
    </div>
  );
}

export function Preview() {
  const [dark, setDark] = useState(false);
  const [posts, setPosts] = useState<Post[]>(() => seedPosts());
  const [tab, setTab] = useState<TabKey>("all");
  const [query, setQuery] = useState("");
  const [platform, setPlatform] = useState<"all" | Platform>("all");
  const [day, setDay] = useState<number | "all">("all");
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [collapsed, setCollapsed] = useState(false);
  const [sortMode, setSortMode] = useState<"newest" | "oldest">("newest");
  const [loadingDemo, setLoadingDemo] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [menuId, setMenuId] = useState<string | null>(null);

  const [reviewId, setReviewId] = useState<string | null>(null);
  const [reviewPlatform, setReviewPlatform] = useState<Platform>("facebook");
  const [schedOpen, setSchedOpen] = useState(false);
  const [schedDay, setSchedDay] = useState(1);
  const [schedTime, setSchedTime] = useState("8:00 م");

  const [pubId, setPubId] = useState<string | null>(null);
  const [pubSel, setPubSel] = useState<Platform[]>([]);
  const [pubPhase, setPubPhase] = useState<"pick" | "working" | "done">("pick");
  const [pubResults, setPubResults] = useState<ChannelResult[]>([]);

  const [editId, setEditId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState("");
  const [delIds, setDelIds] = useState<string[] | null>(null);
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeBody, setComposeBody] = useState("");
  const [composeSel, setComposeSel] = useState<Platform[]>(["instagram"]);
  const [notifOpen, setNotifOpen] = useState(false);
  const [demoOpen, setDemoOpen] = useState(false);

  const [syncErrorDemo, setSyncErrorDemo] = useState(false);
  const [failNextDemo, setFailNextDemo] = useState(false);
  const [autoPublish, setAutoPublish] = useState(true);

  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastSeq = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const lastScrollTop = useRef(0);
  const tabBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    if (document.getElementById("mf-cairo-font")) return;
    const link = document.createElement("link");
    link.id = "mf-cairo-font";
    link.rel = "stylesheet";
    link.href = "https://fonts.googleapis.com/css2?family=Cairo:wght@400;500;600;700;800;900&display=swap";
    document.head.appendChild(link);
  }, []);

  useEffect(() => {
    tabBtnRefs.current[tab]?.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
  }, [tab]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem("mf-posts-filters-v1");
      if (!raw) return;
      const saved = JSON.parse(raw) as Partial<{ tab: TabKey; platform: "all" | Platform; sortMode: "newest" | "oldest" }>;
      if (saved.tab && TABS.some((t) => t.key === saved.tab)) setTab(saved.tab);
      if (saved.platform === "all" || saved.platform === "facebook" || saved.platform === "instagram") setPlatform(saved.platform);
      if (saved.sortMode === "newest" || saved.sortMode === "oldest") setSortMode(saved.sortMode);
    } catch {
      /* demo: ignore corrupt storage */
    }
    // Mount-only on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("mf-posts-filters-v1", JSON.stringify({ tab, platform, sortMode }));
    } catch {
      /* demo: storage unavailable */
    }
  }, [tab, platform, sortMode]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (delIds) setDelIds(null);
      else if (editId) setEditId(null);
      else if (composeOpen) setComposeOpen(false);
      else if (demoOpen) setDemoOpen(false);
      else if (notifOpen) setNotifOpen(false);
      else if (pubId && pubPhase !== "working") setPubId(null);
      else if (menuId) setMenuId(null);
      else if (reviewId) setReviewId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const pushToast = (title: string, desc?: string, kind: Toast["kind"] = "ok") => {
    const id = ++toastSeq.current;
    setToasts((t) => [...t.slice(-2), { id, title, desc, kind }]);
    window.setTimeout(() => {
      setToasts((t) => t.filter((x) => x.id !== id));
    }, 3200);
  };

  const counts = useMemo(() => {
    const c: Record<TabKey, number> = {
      all: posts.length,
      review: 0,
      scheduled: 0,
      approved: 0,
      published: 0,
      draft: 0,
      failed: 0,
    };
    for (const p of posts) {
      if (p.status === "publishing") continue;
      c[p.status as Exclude<Status, "publishing">] += 1;
    }
    return c;
  }, [posts]);

  const dayCounts = useMemo(() => {
    const c = new Array(WEEK.length).fill(0) as number[];
    for (const p of posts) {
      if (p.status === "scheduled" && p.dayIndex !== undefined) c[p.dayIndex] += 1;
    }
    return c;
  }, [posts]);

  const visible = useMemo(() => {
    const q = query.trim();
    const filtered = posts.filter((p) => {
      if (tab !== "all" && p.status !== tab) return false;
      if (platform !== "all" && !p.channels.includes(platform)) return false;
      if (tab === "scheduled" && day !== "all" && p.dayIndex !== day) return false;
      if (q && !`${p.body} ${p.source}`.includes(q)) return false;
      return true;
    });
    return sortMode === "oldest" ? [...filtered].reverse() : filtered;
  }, [posts, tab, platform, day, query, sortMode]);

  const reviewPost = posts.find((p) => p.id === reviewId) ?? null;
  const pubPost = posts.find((p) => p.id === pubId) ?? null;
  const editPost = posts.find((p) => p.id === editId) ?? null;
  const actionable = counts.review + counts.failed;
  const menuPost = posts.find((p) => p.id === menuId) ?? null;
  const menuActions: Array<{ icon: ReactNode; label: string; danger: boolean; fn: () => void }> = menuPost
    ? [
        { icon: <Eye size={18} />, label: "المعاينة والمراجعة", danger: false, fn: () => openReview(menuPost) },
        { icon: <Pencil size={18} />, label: "تعديل النص", danger: false, fn: () => openEdit(menuPost) },
        ...(menuPost.status !== "published" && menuPost.status !== "publishing"
          ? [{ icon: <CalendarDays size={18} />, label: "جدولة النشر", danger: false, fn: () => openReview(menuPost, { schedule: true }) }]
          : []),
        ...(menuPost.status !== "draft" && menuPost.status !== "published" && menuPost.status !== "publishing"
          ? [{
              icon: <FileText size={18} />,
              label: "حفظ كمسودة",
              danger: false,
              fn: () => { updatePost(menuPost.id, { status: "draft" }); setMenuId(null); pushToast("حفظ كمسودة"); },
            }]
          : []),
        { icon: <Trash2 size={18} />, label: "حذف المنشور", danger: true, fn: () => askDelete([menuPost.id]) },
      ]
    : [];

  const switchTab = (t: TabKey) => {
    setTab(t);
    setMenuId(null);
    setCollapsed(false);
    if (t !== "scheduled") setDay("all");
    listRef.current?.scrollTo({ top: 0 });
  };

  const onListScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const top = e.currentTarget.scrollTop;
    const last = lastScrollTop.current;
    if (top > 140 && top > last + 4) setCollapsed(true);
    else if (top < last - 4 || top <= 40) setCollapsed(false);
    lastScrollTop.current = top;
  };

  const updatePost = (id: string, patch: Partial<Post>) => {
    setPosts((ps) => ps.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  };

  const openReview = (post: Post, opts?: { schedule?: boolean }) => {
    setReviewId(post.id);
    setReviewPlatform(post.channels[0] ?? "facebook");
    setSchedOpen(Boolean(opts?.schedule));
    setMenuId(null);
  };

  const approvePost = (post: Post) => {
    updatePost(post.id, { status: "approved", failReason: undefined, partial: false, results: undefined });
    pushToast("تم اعتماد المنشور", "سينشر تلقائياً حسب إعدادات النشر التلقائي.");
  };

  const openPublish = (post: Post, channels?: Platform[]) => {
    const failed = post.results?.filter((r) => !r.ok).map((r) => r.platform);
    setPubId(post.id);
    setPubSel(channels ?? (failed && failed.length > 0 ? failed : [...post.channels]));
    setPubPhase("pick");
    setPubResults([]);
    setMenuId(null);
  };

  const runPublish = () => {
    if (!pubPost || pubSel.length === 0 || pubPhase === "working") return;
    setPubPhase("working");
    const targets = [...pubSel];
    const willFail = failNextDemo;
    window.setTimeout(() => {
      const results: ChannelResult[] = targets.map((pl, i) =>
        willFail && i === 0
          ? { platform: pl, ok: false, reason: "انتهت صلاحية رمز الوصول. أعد ربط الحساب ثم أعد المحاولة." }
          : { platform: pl, ok: true },
      );
      const okCount = results.filter((r) => r.ok).length;
      setPubResults(results);
      setPubPhase("done");
      setFailNextDemo(false);
      if (okCount === results.length) {
        updatePost(pubPost.id, {
          status: "published",
          results,
          partial: false,
          failReason: undefined,
          likes: "0 تفاعل",
        });
        pushToast("تم النشر بنجاح", `نشر على ${results.map((r) => (r.platform === "facebook" ? "فيسبوك" : "إنستغرام")).join(" و")}.`);
      } else if (okCount > 0) {
        updatePost(pubPost.id, {
          status: "failed",
          results,
          partial: true,
          failReason: results.find((r) => !r.ok)?.reason,
        });
        pushToast("نجح النشر جزئياً", "إحدى المنصات تعذر النشر عليها. أعد محاولة الفاشل فقط.", "err");
      } else {
        updatePost(pubPost.id, {
          status: "failed",
          results,
          partial: false,
          failReason: results[0]?.reason,
        });
        pushToast("تعذر النشر", results[0]?.reason ?? "تحقق من الربط ثم أعد المحاولة.", "err");
      }
    }, 1900);
  };

  const openEdit = (post: Post) => {
    setEditId(post.id);
    setEditBody(post.body);
    setMenuId(null);
  };

  const saveEdit = () => {
    if (!editPost) return;
    const body = editBody.trim();
    if (!body) {
      pushToast("المنشور فارغ", "أضف نصاً قبل الحفظ.", "err");
      return;
    }
    updatePost(editPost.id, {
      body,
      status: editPost.status === "approved" || editPost.status === "failed" ? "review" : editPost.status,
    });
    setEditId(null);
    pushToast("تم حفظ التعديل");
  };

  const confirmSchedule = () => {
    if (!reviewPost) return;
    if (!schedTime.trim()) {
      pushToast("حدد وقت النشر", "اختر وقتاً من القائمة أو أدخل وقتاً مخصصاً.", "err");
      return;
    }
    updatePost(reviewPost.id, {
      status: "scheduled",
      dayIndex: schedDay,
      timeLabel: schedTime.trim(),
      failReason: undefined,
      partial: false,
      results: undefined,
    });
    setReviewId(null);
    pushToast("تمت جدولة المنشور", `${WEEK[schedDay].day} · ${schedTime.trim()}.`);
  };

  const askDelete = (ids: string[]) => {
    setDelIds(ids);
    setMenuId(null);
  };

  const doDelete = () => {
    if (!delIds) return;
    setPosts((ps) => ps.filter((p) => !delIds.includes(p.id)));
    setSelected((s) => s.filter((id) => !delIds.includes(id)));
    if (delIds.includes(reviewId ?? "")) setReviewId(null);
    setDelIds(null);
    pushToast(delIds.length > 1 ? `تم حذف ${postCount(delIds.length)}` : "تم حذف المنشور");
  };

  const createPost = (dest: "draft" | "review") => {
    const body = composeBody.trim();
    if (!body) {
      pushToast("أضف نص المنشور", "اكتب المحتوى قبل الحفظ.", "err");
      return;
    }
    if (composeSel.length === 0) {
      pushToast("اختر منصة", "حدد وجهة واحدة على الأقل.", "err");
      return;
    }
    const post: Post = {
      id: `p${Date.now()}`,
      body,
      channels: [...composeSel],
      status: dest,
      source: "إنشاء يدوي",
      ago: "الآن",
      media: [],
    };
    setPosts((ps) => [post, ...ps]);
    setComposeBody("");
    setComposeOpen(false);
    switchTab(dest === "draft" ? "draft" : "review");
    pushToast(dest === "draft" ? "حفظ كمسودة" : "أرسل للمراجعة");
  };

  const toggleSelect = (id: string) => {
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  };

  const bulkApprove = () => {
    const eligible = posts.filter((p) => selected.includes(p.id) && (p.status === "review" || p.status === "draft"));
    if (eligible.length === 0) {
      pushToast("لا يوجد ما يمكن اعتماده", "الاعتماد متاح لمنشورات المراجعة والمسودات فقط.", "info");
      return;
    }
    setPosts((ps) =>
      ps.map((p) =>
        selected.includes(p.id) && (p.status === "review" || p.status === "draft")
          ? { ...p, status: "approved" as Status }
          : p,
      ),
    );
    setSelected([]);
    setSelectMode(false);
    pushToast(`تم اعتماد ${postCount(eligible.length)}`);
  };

  const simulateLoading = () => {
    setLoadingDemo(true);
    listRef.current?.scrollTo({ top: 0 });
    window.setTimeout(() => setLoadingDemo(false), 2200);
  };

  const resetDemo = () => {
    setPosts(seedPosts());
    setTab("all");
    setQuery("");
    setPlatform("all");
    setDay("all");
    setSelected([]);
    setSelectMode(false);
    setReviewId(null);
    setPubId(null);
    setSyncErrorDemo(false);
    setFailNextDemo(false);
    pushToast("أعيد تعيين بيانات العرض", undefined, "info");
  };

  const emptyState = (t: TabKey) => {
    switch (t) {
      case "review":
        return { icon: <PartyPopper size={26} />, title: "كل شيء مُراجع", desc: "لا توجد منشورات بانتظار الاعتماد. عمل رائع.", action: null as null | { label: string; onClick: () => void } };
      case "scheduled":
        return { icon: <CalendarDays size={26} />, title: "لا يوجد نشر قادم", desc: "جدولك فارغ. جدوِل منشوراً لتغطية الأيام القادمة.", action: { label: "استعراض الكل", onClick: () => switchTab("all") } };
      case "published":
        return { icon: <CircleCheck size={26} />, title: "لا منشورات منشورة", desc: "ستظهر هنا المنشورات بعد نشرها على المنصات.", action: null };
      case "draft":
        return { icon: <FileText size={26} />, title: "لا مسودات", desc: "ابدأ بمسودة جديدة وستحفظ هنا تلقائياً.", action: { label: "منشور جديد", onClick: () => setComposeOpen(true) } };
      case "failed":
        return { icon: <CircleCheck size={26} />, title: "لا يوجد فشل", desc: "جميع محاولات النشر ناجحة حتى الآن.", action: null };
      case "approved":
        return { icon: <BadgeCheck size={26} />, title: "لا منشورات معتمدة بعد", desc: "المنشورات المعتمدة تنتظر النشر التلقائي.", action: null };
      default:
        return { icon: <Inbox size={26} />, title: "لا توجد منشورات", desc: "أنشئ منشوراً جديداً أو انتظر مزامنة واتساب.", action: { label: "إنشاء منشور", onClick: () => setComposeOpen(true) } };
    }
  };

  const vars = themeVars(dark);

  return (
    <div dir="rtl" className="mf-scope" style={{ ...vars, fontFamily: "'Cairo', system-ui, sans-serif", background: "var(--mf-page)", minHeight: "100vh" }}>
      <style>{`
        .mf-scope button:focus-visible, .mf-scope a:focus-visible, .mf-scope input:focus-visible, .mf-scope textarea:focus-visible, .mf-scope select:focus-visible { outline: 2.5px solid var(--mf-primary); outline-offset: 2px; }
        .mf-collapse { overflow: hidden; transition: max-height .25s ease, opacity .2s ease, visibility .2s; }
        .mf-sheet { animation: mfUp .28s cubic-bezier(.32,.72,.35,1); }
        .mf-pop { animation: mfPop .22s cubic-bezier(.32,.72,.35,1); }
        .mf-fade { animation: mfFade .2s ease-out; }
        .mf-card-in { animation: mfFade .25s ease-out; }
        @keyframes mfUp { from { transform: translateY(48px); opacity: .4; } to { transform: translateY(0); opacity: 1; } }
        @keyframes mfPop { from { transform: scale(.94); opacity: 0; } to { transform: scale(1); opacity: 1; } }
        @keyframes mfFade { from { opacity: 0; } to { opacity: 1; } }
        .mf-spin { animation: mfSpin 1s linear infinite; }
        @keyframes mfSpin { to { transform: rotate(360deg); } }
        .mf-pulse-dot { animation: mfPulse 1.6s ease-in-out infinite; }
        @keyframes mfPulse { 0%,100% { opacity: 1; } 50% { opacity: .35; } }
        .mf-noscroll::-webkit-scrollbar { display: none; }
        .mf-noscroll { scrollbar-width: none; }
        .mf-thinscroll::-webkit-scrollbar { width: 5px; height: 5px; }
        .mf-thinscroll::-webkit-scrollbar-thumb { background: var(--mf-border); border-radius: 99px; }
        @media (prefers-reduced-motion: reduce) { .mf-sheet, .mf-pop, .mf-fade, .mf-card-in, .mf-pulse-dot { animation: none !important; } }
      `}</style>

      <div className="mx-auto flex min-h-screen w-full max-w-[1180px] items-stretch justify-center gap-6 px-3 py-4 lg:py-8">
        {/* ------------------------- Phone ------------------------- */}
        <div
          className="relative flex w-full max-w-[430px] flex-col overflow-hidden lg:rounded-[2.6rem] lg:border-[10px] lg:border-black lg:shadow-2xl"
          style={{ background: "var(--mf-bg)", color: "var(--mf-fg)", height: "100dvh", maxHeight: "920px" }}
        >
          <div ref={listRef} onScroll={onListScroll} className="mf-thinscroll flex-1 overflow-y-auto">
            {/* Header */}
            <div className="sticky top-0 z-20 px-4 pb-3 pt-4" style={{ background: "var(--mf-bg)" }}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2.5">
                  <BrandMark height={30} />
                  <div className="min-w-0">
                    <h1 className="truncate text-[20px] font-extrabold leading-tight">المنشورات</h1>
                    <p className="truncate text-[12.5px]" style={{ color: "var(--mf-muted)" }}>متجر المسار · {postCount(posts.length)}</p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    aria-label={dark ? "الوضع الفاتح" : "الوضع الليلي"}
                    onClick={() => setDark((d) => !d)}
                    className="flex h-10 w-10 items-center justify-center rounded-xl transition active:scale-95"
                    style={{ background: "var(--mf-card)", border: "1px solid var(--mf-border)", color: "var(--mf-fg)" }}
                  >
                    {dark ? <Sun size={18} /> : <Moon size={18} />}
                  </button>
                  <button
                    aria-label="خيارات العرض"
                    onClick={() => setDemoOpen(true)}
                    className="flex h-10 w-10 items-center justify-center rounded-xl transition active:scale-95 lg:hidden"
                    style={{ background: "var(--mf-card)", border: "1px solid var(--mf-border)", color: "var(--mf-fg)" }}
                  >
                    <FlaskConical size={18} />
                  </button>
                  <button
                    aria-label="الإشعارات"
                    onClick={() => setNotifOpen(true)}
                    className="relative flex h-10 w-10 items-center justify-center rounded-xl transition active:scale-95"
                    style={{ background: "var(--mf-card)", border: "1px solid var(--mf-border)", color: "var(--mf-fg)" }}
                  >
                    <Bell size={18} />
                    {actionable > 0 && (
                      <span className="absolute end-2 top-2 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold" style={{ background: "var(--mf-danger)", color: "#fff" }}>
                        {actionable}
                      </span>
                    )}
                  </button>
                  <button
                    onClick={() => setComposeOpen(true)}
                    className="flex h-10 items-center gap-1.5 rounded-xl px-3.5 text-[13.5px] font-bold transition active:scale-95"
                    style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}
                  >
                    <Plus size={17} strokeWidth={2.6} />
                    جديد
                  </button>
                </div>
              </div>

              {/* Sync error (demo) */}
              {syncErrorDemo && (
                <div className="mf-card-in mt-3 flex items-center gap-2.5 rounded-2xl border p-3" style={{ background: "var(--mf-card)", borderColor: "var(--mf-danger)" }}>
                  <WifiOff size={20} style={{ color: "var(--mf-danger)", flexShrink: 0 }} />
                  <p className="flex-1 text-[13px] font-semibold leading-5" style={{ color: "var(--mf-danger)" }}>
                    تعذّرت المزامنة مع الخادم. المحتوى المعروض محفوظ محلياً.
                  </p>
                  <button
                    onClick={() => { setSyncErrorDemo(false); pushToast("تمت المزامنة", "أنت محدّث الآن."); }}
                    className="flex h-11 shrink-0 items-center gap-1 rounded-xl px-3 text-[12.5px] font-bold"
                    style={{ background: "var(--mf-accent)", color: "var(--mf-primary)" }}
                  >
                    <RefreshCw size={14} />
                    إعادة
                  </button>
                </div>
              )}

              {/* Tabs */}
              <div role="tablist" aria-label="تصفية حسب الحالة" className="mf-noscroll -mx-4 mt-3 flex gap-2 overflow-x-auto px-4 pb-1">
                {TABS.map((t) => {
                  const active = tab === t.key;
                  const n = counts[t.key];
                  return (
                    <button
                      key={t.key}
                      ref={(el) => { tabBtnRefs.current[t.key] = el; }}
                      role="tab"
                      aria-selected={active}
                      tabIndex={active ? 0 : -1}
                      onClick={() => switchTab(t.key)}
                      onKeyDown={(e) => {
                        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                        e.preventDefault();
                        const keys = TABS.map((x) => x.key);
                        const i = keys.indexOf(t.key);
                        const d = e.key === "ArrowLeft" ? 1 : -1;
                        const n = keys[(i + d + keys.length) % keys.length];
                        switchTab(n);
                        tabBtnRefs.current[n]?.focus();
                      }}
                      className="flex h-10 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-[13px] font-bold transition active:scale-95"
                      style={{
                        background: active ? "var(--mf-fg)" : "var(--mf-card)",
                        color: active ? "var(--mf-bg)" : "var(--mf-muted)",
                        borderColor: active ? "var(--mf-fg)" : "var(--mf-border)",
                      }}
                    >
                      {t.label}
                      <span
                        className="flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-extrabold"
                        style={{
                          background: active ? "var(--mf-bg)" : "var(--mf-accent)",
                          color: active ? "var(--mf-fg)" : "var(--mf-primary)",
                          opacity: n === 0 ? 0.45 : 1,
                        }}
                      >
                        {n}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Search + controls (collapse on scroll down) */}
              <div
                className="mf-collapse"
                style={{
                  maxHeight: collapsed ? 0 : 170,
                  opacity: collapsed ? 0 : 1,
                  visibility: collapsed ? "hidden" : "visible",
                }}
              >
              <div className="mt-2.5 flex items-center gap-2">
                <div className="flex h-11 flex-1 items-center gap-2 rounded-xl border px-3" style={{ background: "var(--mf-input)", borderColor: "var(--mf-border)" }}>
                  <Search size={17} style={{ color: "var(--mf-muted)", flexShrink: 0 }} />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="ابحث في المنشورات"
                    className="w-full bg-transparent text-[14px] outline-none placeholder:opacity-70"
                    style={{ color: "var(--mf-fg)" }}
                  />
                  {query && (
                    <button aria-label="مسح البحث" onClick={() => setQuery("")} style={{ color: "var(--mf-muted)" }}>
                      <X size={16} />
                    </button>
                  )}
                </div>
                <button
                  aria-label={sortMode === "newest" ? "الترتيب: الأحدث أولاً. اضغط للتبديل" : "الترتيب: الأقدم أولاً. اضغط للتبديل"}
                  title={sortMode === "newest" ? "الأحدث أولاً" : "الأقدم أولاً"}
                  onClick={() => {
                    const next = sortMode === "newest" ? "oldest" : "newest";
                    setSortMode(next);
                    pushToast(next === "newest" ? "الترتيب: الأحدث أولاً" : "الترتيب: الأقدم أولاً", undefined, "info");
                  }}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border transition active:scale-95"
                  style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)", color: "var(--mf-muted)" }}
                >
                  <ArrowUpDown size={19} />
                </button>
                <button
                  aria-label="التحديد المتعدد"
                  onClick={() => { setSelectMode((m) => !m); setSelected([]); }}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border transition active:scale-95"
                  style={{
                    background: selectMode ? "var(--mf-primary)" : "var(--mf-card)",
                    borderColor: selectMode ? "var(--mf-primary)" : "var(--mf-border)",
                    color: selectMode ? "var(--mf-primary-fg)" : "var(--mf-muted)",
                  }}
                >
                  <CheckCheck size={19} />
                </button>
              </div>

              {/* Platform filter + autopublish */}
              <div className="mt-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 rounded-xl border p-1" style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}>
                  {([["all", "الكل"], ["facebook", "فيسبوك"], ["instagram", "إنستغرام"]] as const).map(([k, label]) => {
                    const active = platform === k;
                    return (
                      <button
                        key={k}
                        onClick={() => setPlatform(k)}
                        className="flex h-10 items-center gap-1.5 rounded-xl px-2.5 text-[12.5px] font-bold transition active:scale-95"
                        style={{ background: active ? "var(--mf-accent)" : "transparent", color: active ? "var(--mf-primary)" : "var(--mf-muted)" }}
                      >
                        {k !== "all" && <PlatformMark platform={k} size={14} />}
                        {label}
                      </button>
                    );
                  })}
                </div>
                <button
                  onClick={() => { setAutoPublish((a) => !a); pushToast(autoPublish ? "توقف النشر التلقائي" : "تم تفعيل النشر التلقائي", undefined, "info"); }}
                  className="flex h-11 shrink-0 items-center gap-1.5 rounded-xl px-3 text-[12px] font-bold"
                  style={{ background: autoPublish ? "var(--mf-accent)" : "transparent", color: autoPublish ? "var(--mf-primary)" : "var(--mf-muted)" }}
                >
                  <Zap size={14} />
                  {autoPublish ? "تلقائي مفعّل" : "تلقائي متوقف"}
                </button>
              </div>

              {(() => {
                const chips: Array<{ key: string; label: string; clear: () => void }> = [];
                if (tab !== "all") chips.push({ key: "tab", label: TABS.find((t) => t.key === tab)?.label ?? tab, clear: () => switchTab("all") });
                if (platform !== "all") chips.push({ key: "platform", label: platform === "facebook" ? "فيسبوك" : "إنستغرام", clear: () => setPlatform("all") });
                if (query.trim()) {
                  const q = query.trim();
                  chips.push({ key: "search", label: q.length > 24 ? `بحث: ${q.slice(0, 24)}…` : `بحث: ${q}`, clear: () => setQuery("") });
                }
                if (day !== "all") chips.push({ key: "day", label: WEEK[day].day, clear: () => setDay("all") });
                if (chips.length === 0) return null;
                return (
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {chips.map((c) => (
                      <button
                        key={c.key}
                        onClick={c.clear}
                        aria-label={`إزالة التصفية: ${c.label}`}
                        className="flex h-9 items-center gap-1.5 rounded-xl border px-2.5 text-[12.5px] font-bold transition active:scale-95"
                        style={{ borderColor: "var(--mf-border)", background: "var(--mf-card)", color: "var(--mf-fg)" }}
                      >
                        {c.label}
                        <X size={13} style={{ color: "var(--mf-muted)" }} />
                      </button>
                    ))}
                  </div>
                );
              })()}

              <p role="status" aria-live="polite" className="mt-2.5 text-[12.5px] font-semibold" style={{ color: "var(--mf-muted)" }}>
                {resultSummary(visible.length, tab !== "all" || platform !== "all" || query.trim() !== "" || day !== "all")}
              </p>
              </div>

              {/* Week strip (scheduled tab) */}
              {tab === "scheduled" && (
                <div className="mf-noscroll -mx-4 mt-2.5 flex gap-2 overflow-x-auto px-4 pb-1">
                  {WEEK.map((d, i) => {
                    const active = day === i;
                    const n = dayCounts[i];
                    return (
                      <button
                        key={d.day}
                        onClick={() => setDay(day === i ? "all" : i)}
                        className="flex w-[68px] shrink-0 flex-col items-center gap-0.5 rounded-2xl border py-2.5 transition active:scale-95"
                        style={{
                          background: active ? "var(--mf-primary)" : "var(--mf-card)",
                          borderColor: active ? "var(--mf-primary)" : n > 0 ? "var(--mf-primary)" : "var(--mf-border)",
                          color: active ? "var(--mf-primary-fg)" : "var(--mf-fg)",
                        }}
                      >
                        <span className="text-[11.5px] font-semibold" style={{ color: active ? "var(--mf-primary-fg)" : "var(--mf-muted)" }}>{d.day}</span>
                        <span className="text-[16px] font-extrabold">{d.num}</span>
                        <span
                          className="flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-bold"
                          style={{ background: active ? "var(--mf-primary-fg)" : "var(--mf-accent)", color: active ? "var(--mf-primary)" : "var(--mf-primary)", opacity: n === 0 ? 0.4 : 1 }}
                        >
                          {n}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* List */}
            <div className="flex flex-col gap-3 px-4 pb-28 pt-1">
              {loadingDemo ? (
                <>
                  {[0, 1].map((i) => (
                    <div key={i} className="overflow-hidden rounded-3xl border" style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}>
                      <div className="aspect-[16/10] w-full animate-pulse" style={{ background: "var(--mf-border)", opacity: 0.45 }} />
                      <div className="flex flex-col gap-2.5 p-4">
                        <div className="h-3.5 w-11/12 animate-pulse rounded-full" style={{ background: "var(--mf-border)", opacity: 0.6 }} />
                        <div className="h-3.5 w-3/4 animate-pulse rounded-full" style={{ background: "var(--mf-border)", opacity: 0.6 }} />
                        <div className="h-12 w-full animate-pulse rounded-2xl" style={{ background: "var(--mf-border)", opacity: 0.45 }} />
                      </div>
                    </div>
                  ))}
                </>
              ) : visible.length === 0 ? (
                (() => {
                  const e = emptyState(tab);
                  return (
                    <div className="mf-card-in flex flex-col items-center gap-2.5 rounded-3xl border px-6 py-12 text-center" style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}>
                      <div className="flex h-14 w-14 items-center justify-center rounded-2xl" style={{ background: "var(--mf-accent)", color: "var(--mf-primary)" }}>
                        {e.icon}
                      </div>
                      <p className="text-[16px] font-extrabold">{e.title}</p>
                      <p className="text-[13.5px] leading-6" style={{ color: "var(--mf-muted)" }}>{e.desc}</p>
                      {e.action && (
                        <button
                          onClick={e.action.onClick}
                          className="mt-1 flex h-11 items-center gap-1.5 rounded-xl px-4 text-[13.5px] font-bold transition active:scale-95"
                          style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}
                        >
                          <Plus size={16} strokeWidth={2.6} />
                          {e.action.label}
                        </button>
                      )}
                      {(query || platform !== "all") && (
                        <button
                          onClick={() => { setQuery(""); setPlatform("all"); }}
                          className="text-[13px] font-bold"
                          style={{ color: "var(--mf-primary)" }}
                        >
                          مسح البحث والفلتر
                        </button>
                      )}
                    </div>
                  );
                })()
              ) : (
                visible.map((post) => {
                  const st = post.partial
                    ? { label: "نجح جزئياً", fg: dark ? "#F2BF60" : "#9A5A00", bg: dark ? "rgba(242,191,96,.18)" : "#FBF0D9" }
                    : statusTheme(post.status, dark);
                  const isOpen = expanded[post.id];
                  const checked = selected.includes(post.id);
                  const cover = post.media[0];
                  const extra = post.media.length - 1;
                  const failedResults = post.results?.filter((r) => !r.ok) ?? [];
                  const publishedResults = post.results?.filter((r) => r.ok) ?? [];
                  return (
                    <article
                      key={post.id}
                      onClick={() => selectMode && toggleSelect(post.id)}
                      className="mf-card-in overflow-hidden rounded-3xl border"
                      style={{
                        background: "var(--mf-card)",
                        borderColor: checked ? "var(--mf-primary)" : "var(--mf-border)",
                        borderInlineStart: post.status === "failed" ? "4px solid var(--mf-danger)" : undefined,
                        cursor: selectMode ? "pointer" : "default",
                        boxShadow: checked ? "0 0 0 1.5px var(--mf-primary)" : "none",
                      }}
                    >
                      {/* Cover */}
                      <div className="relative">
                        {cover ? (
                          <div className="relative aspect-[16/10] w-full overflow-hidden" style={{ background: "var(--mf-accent)" }}>
                            <img src={asset(cover.src)} alt="" className="h-full w-full object-cover" loading="lazy" />
                            {cover.kind === "video" && (
                              <div className="absolute inset-0 flex items-center justify-center" style={{ background: "rgba(0,0,0,.28)" }}>
                                <div className="flex h-14 w-14 items-center justify-center rounded-full" style={{ background: "rgba(255,255,255,.92)" }}>
                                  <Play size={22} color="#152B3B" fill="#152B3B" />
                                </div>
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="flex aspect-[16/10] w-full flex-col items-center justify-center gap-1.5 border-b border-dashed" style={{ borderColor: "var(--mf-border)", background: "var(--mf-bg)" }}>
                            <ImagePlus size={24} style={{ color: "var(--mf-muted)" }} />
                            <p className="text-[12.5px] font-semibold" style={{ color: "var(--mf-muted)" }}>بدون وسائط</p>
                          </div>
                        )}
                        {/* Status badge */}
                        <span
                          className="absolute right-3 top-3 flex h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-extrabold"
                          style={{ background: st.bg, color: st.fg, boxShadow: "0 2px 10px rgba(0,0,0,.18)" }}
                        >
                          <span className={`h-2 w-2 rounded-full ${post.status === "publishing" ? "mf-pulse-dot" : ""}`} style={{ background: "currentColor" }} />
                          {st.label}
                        </span>
                        {/* Platforms */}
                        <span className="absolute left-3 top-3 flex h-8 items-center gap-2 rounded-full px-2.5" style={{ background: "rgba(10,22,32,.74)", backdropFilter: "blur(6px)", border: "1px solid rgba(255,255,255,.25)" }}>
                          {post.channels.map((c) => (
                            <span key={c} style={{ color: "#fff", lineHeight: 0 }}>
                              <PlatformIcon platform={c} size={18} />
                            </span>
                          ))}
                        </span>
                        {extra > 0 && (
                          <span className="absolute bottom-3 left-3 flex h-7 items-center rounded-full px-2.5 text-[12px] font-bold" style={{ background: "rgba(10,22,32,.74)", color: "#fff", border: "1px solid rgba(255,255,255,.25)" }}>
                            +{extra}
                          </span>
                        )}
                        {selectMode && (
                          <button
                            aria-label="تحديد المنشور"
                            onClick={(e) => { e.stopPropagation(); toggleSelect(post.id); }}
                            className="absolute bottom-3 right-3 flex h-8 w-8 items-center justify-center rounded-full border-2"
                            style={{
                              background: checked ? "var(--mf-primary)" : "rgba(255,255,255,.9)",
                              borderColor: checked ? "var(--mf-primary)" : "#fff",
                              color: checked ? "var(--mf-primary-fg)" : "transparent",
                            }}
                          >
                            <Check size={17} strokeWidth={3} />
                          </button>
                        )}
                      </div>

                      {/* Body */}
                      <div className="flex flex-col gap-2 p-4 pt-3">
                        <p className={`whitespace-pre-line text-[14px] leading-[1.9] ${isOpen ? "" : "line-clamp-2"}`} style={{ color: "var(--mf-fg)" }}>
                          {post.body}
                        </p>
                        {post.body.length > 90 && (
                          <button onClick={() => setExpanded((e) => ({ ...e, [post.id]: !e[post.id] }))} className="flex min-h-[40px] items-center gap-1 self-start px-1 text-[12.5px] font-bold" style={{ color: "var(--mf-primary)" }}>
                            {isOpen ? "عرض أقل" : "عرض النص كاملاً"}
                            <ChevronDown size={14} style={{ transform: isOpen ? "rotate(180deg)" : "none" }} />
                          </button>
                        )}

                        <div className="flex items-center gap-1.5 text-[12.5px]" style={{ color: "var(--mf-muted)" }}>
                          <Clock size={13} />
                          <span className="font-semibold">
                            {post.status === "scheduled" && post.dayIndex !== undefined
                              ? `${WEEK[post.dayIndex].day} · ${post.timeLabel}`
                              : post.ago}
                          </span>
                          <span>·</span>
                          <span className="truncate">{post.source}</span>
                        </div>

                        {post.status === "published" && post.likes && (
                          <div className="flex items-center gap-1.5 text-[12.5px] font-bold" style={{ color: "var(--mf-primary)" }}>
                            <ThumbsUp size={13} />
                            {post.likes}
                          </div>
                        )}

                        {(post.failReason || publishedResults.length > 0) && post.status === "failed" && (
                          <div role="alert" className="flex flex-col gap-1.5 rounded-2xl border p-3" style={{ background: "var(--mf-card)", borderColor: "var(--mf-danger)" }}>
                            <p className="text-[13px] font-extrabold" style={{ color: "var(--mf-danger)" }}>
                              مطلوب إجراء — راجع السبب ثم أعد المحاولة
                            </p>
                            {publishedResults.length > 0 && (
                              <p className="flex items-center gap-1.5 text-[12.5px] font-bold" style={{ color: "var(--mf-primary)" }}>
                                <CircleCheck size={14} />
                                تم النشر على {publishedResults.map((r) => (r.platform === "facebook" ? "فيسبوك" : "إنستغرام")).join(" و")}
                              </p>
                            )}
                            {failedResults.map((r) => (
                              <p key={r.platform} className="flex items-start gap-1.5 text-[12.5px] font-semibold leading-5" style={{ color: "var(--mf-danger)" }}>
                                <CircleAlert size={14} style={{ flexShrink: 0, marginTop: 3 }} />
                                <span>تعذّر على {r.platform === "facebook" ? "فيسبوك" : "إنستغرام"}: {r.reason ?? post.failReason}</span>
                              </p>
                            ))}
                            {failedResults.length === 0 && post.failReason && (
                              <p className="flex items-start gap-1.5 text-[12.5px] font-semibold leading-5" style={{ color: "var(--mf-danger)" }}>
                                <CircleAlert size={14} style={{ flexShrink: 0, marginTop: 3 }} />
                                <span>{post.failReason}</span>
                              </p>
                            )}
                          </div>
                        )}

                        {post.status !== "published" && post.status !== "publishing" && (!readiness(post).hasText || !readiness(post).hasMedia) && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {[
                              { ready: readiness(post).hasText, readyLabel: "النص جاهز", missingLabel: "النص ناقص" },
                              { ready: readiness(post).hasMedia, readyLabel: "الوسائط جاهزة", missingLabel: "الوسائط ناقصة" },
                            ].map((chip) => (
                              <span
                                key={chip.readyLabel}
                                className="flex h-8 items-center gap-1 rounded-lg border px-2 text-[12px] font-bold"
                                style={{ borderColor: chip.ready ? "var(--mf-primary)" : "var(--mf-danger)", color: chip.ready ? "var(--mf-primary)" : "var(--mf-danger)" }}
                              >
                                {chip.ready ? <Check size={13} strokeWidth={3} /> : <CircleAlert size={13} />}
                                {chip.ready ? chip.readyLabel : chip.missingLabel}
                              </span>
                            ))}
                            <button onClick={() => openEdit(post)} className="flex h-8 items-center px-1 text-[12.5px] font-bold" style={{ color: "var(--mf-primary)" }}>
                              إكمال عبر التعديل
                            </button>
                          </div>
                        )}

                        {/* Actions */}
                        {!selectMode && (
                          <div className={`relative mt-1 flex gap-2 ${post.status === "review" ? "flex-col" : "items-center"}`}>
                            {post.status === "review" && (
                              <>
                                <button onClick={() => openReview(post)} className="flex h-12 w-full items-center justify-center gap-1.5 rounded-2xl text-[14px] font-extrabold transition active:scale-[.98]" style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}>
                                  <Eye size={17} />
                                  مراجعة المنشور
                                </button>
                                <div className="flex items-center gap-2">
                                  <button
                                    onClick={() => approvePost(post)}
                                    disabled={!readiness(post).hasText || !readiness(post).hasMedia}
                                    className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-2xl text-[14px] font-extrabold transition active:scale-[.98] disabled:opacity-40"
                                    style={{ background: "var(--mf-accent)", color: "var(--mf-primary)" }}
                                  >
                                    <BadgeCheck size={17} />
                                    اعتماد للنشر التلقائي
                                  </button>
                                  <button
                                    aria-label="المزيد"
                                    onClick={() => setMenuId(menuId === post.id ? null : post.id)}
                                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border transition active:scale-95"
                                    style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}
                                  >
                                    <Ellipsis size={20} />
                                  </button>
                                </div>
                              </>
                            )}
                            {post.status === "draft" && (
                              <button onClick={() => { updatePost(post.id, { status: "review" }); pushToast("أرسل للمراجعة"); }} className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-2xl text-[14px] font-extrabold transition active:scale-[.98]" style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}>
                                <Send size={16} />
                                إرسال للمراجعة
                              </button>
                            )}
                            {(post.status === "approved" || post.status === "scheduled") && (
                              <button onClick={() => openPublish(post)} className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-2xl text-[14px] font-extrabold transition active:scale-[.98]" style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}>
                                <Send size={16} />
                                نشر الآن
                              </button>
                            )}
                            {post.status === "failed" && (
                              <button onClick={() => openPublish(post)} className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-2xl text-[14px] font-extrabold transition active:scale-[.98]" style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}>
                                <RefreshCw size={16} />
                                إعادة المحاولة
                              </button>
                            )}
                            {post.status === "published" && (
                              <button onClick={() => pushToast("فتح المنشور الأصلي", "في التطبيق الحقيقي يفتح رابط المنصة.", "info")} className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-2xl border text-[14px] font-extrabold transition active:scale-[.98]" style={{ borderColor: "var(--mf-border)", color: "var(--mf-primary)" }}>
                                <ExternalLink size={16} />
                                عرض على المنصة
                              </button>
                            )}
                            {post.status === "publishing" && (
                              <div className="flex h-12 flex-1 items-center justify-center gap-2 rounded-2xl text-[14px] font-bold" style={{ background: "var(--mf-accent)", color: "var(--mf-primary)" }}>
                                <RefreshCw size={16} className="mf-spin" />
                                جارٍ النشر والتحقق
                              </div>
                            )}
                            {post.status !== "review" && (
                              <button
                                aria-label="المزيد"
                                onClick={() => setMenuId(menuId === post.id ? null : post.id)}
                                className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border transition active:scale-95"
                                style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}
                              >
                                <Ellipsis size={20} />
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })
              )}
            </div>
          </div>

          {/* Bulk bar */}
          {selectMode && (
            <div className="mf-sheet absolute inset-x-3 bottom-3 z-30 flex items-center gap-2 rounded-2xl border p-2.5 shadow-2xl" style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}>
              <span className="flex h-9 min-w-9 items-center justify-center rounded-xl px-2 text-[13px] font-extrabold" style={{ background: "var(--mf-accent)", color: "var(--mf-primary)" }}>
                {selected.length}
              </span>
              <button onClick={bulkApprove} disabled={selected.length === 0} className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl text-[13px] font-bold transition active:scale-95 disabled:opacity-40" style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}>
                <BadgeCheck size={16} />
                اعتماد
              </button>
              <button onClick={() => selected.length > 0 && askDelete(selected)} disabled={selected.length === 0} className="flex h-11 w-11 items-center justify-center rounded-xl border transition active:scale-95 disabled:opacity-40" style={{ borderColor: "var(--mf-border)", color: "var(--mf-danger)" }} aria-label="حذف المحدد">
                <Trash2 size={17} />
              </button>
              <button onClick={() => { setSelectMode(false); setSelected([]); }} className="flex h-11 items-center justify-center rounded-xl px-3 text-[13px] font-bold" style={{ color: "var(--mf-muted)" }}>
                إلغاء
              </button>
            </div>
          )}

          {/* Toasts */}
          <div role="status" aria-live="polite" className="pointer-events-none absolute inset-x-4 bottom-20 z-[80] flex flex-col items-center gap-2">
            {toasts.map((t) => (
              <div key={t.id} className="mf-pop pointer-events-auto flex w-full items-start gap-2.5 rounded-2xl p-3.5 shadow-2xl" style={{ background: "#101E2A", color: "#fff" }}>
                {t.kind === "ok" && <CircleCheck size={19} color="#35C799" style={{ flexShrink: 0, marginTop: 1 }} />}
                {t.kind === "err" && <CircleAlert size={19} color="#FF8A8A" style={{ flexShrink: 0, marginTop: 1 }} />}
                {t.kind === "info" && <Info size={19} color="#8DB8F2" style={{ flexShrink: 0, marginTop: 1 }} />}
                <div className="min-w-0">
                  <p className="text-[13.5px] font-extrabold">{t.title}</p>
                  {t.desc && <p className="text-[12.5px] leading-5 opacity-80">{t.desc}</p>}
                </div>
              </div>
            ))}
          </div>

          {/* ---------------- Review screen ---------------- */}
          {reviewPost && (() => {
            const st = statusTheme(reviewPost.status, dark);
            const { hasText, hasMedia } = readiness(reviewPost);
            const canApprove = hasText && hasMedia;
            const ig = reviewPlatform === "instagram";
            const previewCover = reviewPost.media[0];
            const checks = [
              { ok: hasText, label: hasText ? "النص جاهز" : "النص ناقص" },
              { ok: hasMedia, label: hasMedia ? `الوسائط مرفقة (${reviewPost.media.length})` : "يحتاج صورة أو فيديو للنشر" },
              { ok: true, label: `الحساب متصل: ${reviewPost.channels.map((c) => (c === "facebook" ? "فيسبوك" : "إنستغرام")).join(" و")}` },
            ];
            return (
              <div className="absolute inset-0 z-40 flex flex-col" style={{ background: "var(--mf-bg)", color: "var(--mf-fg)" }}>
                <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-4">
                  <div className="flex items-center gap-2">
                    <button aria-label="رجوع" onClick={() => setReviewId(null)} className="flex h-10 w-10 items-center justify-center rounded-xl border transition active:scale-95" style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}>
                      <ChevronLeft size={19} style={{ transform: "scaleX(-1)" }} />
                    </button>
                    <h2 className="text-[17px] font-extrabold">مراجعة المنشور</h2>
                  </div>
                  <span className="flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-extrabold" style={{ background: st.bg, color: st.fg }}>
                    {st.label}
                  </span>
                </div>

                <div className="mf-thinscroll flex-1 overflow-y-auto px-4 pb-4">
                  {/* Platform tabs */}
                  <div className="flex gap-2">
                    {reviewPost.channels.map((c) => {
                      const active = reviewPlatform === c;
                      return (
                        <button
                          key={c}
                          onClick={() => setReviewPlatform(c)}
                          className="flex h-11 flex-1 items-center justify-center gap-2 rounded-2xl border text-[13.5px] font-bold transition active:scale-[.98]"
                          style={{
                            background: active ? "var(--mf-accent)" : "var(--mf-card)",
                            borderColor: active ? "var(--mf-primary)" : "var(--mf-border)",
                            color: active ? "var(--mf-primary)" : "var(--mf-muted)",
                          }}
                        >
                          <PlatformMark platform={c} size={17} />
                          {c === "facebook" ? "فيسبوك" : "إنستغرام"}
                        </button>
                      );
                    })}
                  </div>

                  {/* Platform-faithful preview */}
                  <div className="mt-3 overflow-hidden rounded-3xl border" style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}>
                    <div className="flex items-center gap-2.5 p-3.5">
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[17px] font-extrabold" style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}>
                        م
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="flex items-center gap-1 text-[14px] font-extrabold">
                          متجر المسار
                          <BadgeCheck size={15} style={{ color: "var(--mf-fb)" }} />
                        </p>
                        <p className="flex items-center gap-1 text-[12px]" style={{ color: "var(--mf-muted)" }}>
                          الآن · <Globe size={12} />
                        </p>
                      </div>
                      <Ellipsis size={18} style={{ color: "var(--mf-muted)" }} />
                    </div>
                    <p className="whitespace-pre-line px-3.5 pb-3 text-[14px] leading-[1.9]">{reviewPost.body}</p>
                    {previewCover ? (
                      <div className="relative aspect-[4/3] w-full" style={{ background: "var(--mf-accent)" }}>
                        <img src={asset(previewCover.src)} alt="" loading="lazy" className="h-full w-full object-cover" />
                        {previewCover.kind === "video" && (
                          <div className="absolute inset-0 flex items-center justify-center" style={{ background: "rgba(0,0,0,.28)" }}>
                            <div className="flex h-14 w-14 items-center justify-center rounded-full" style={{ background: "rgba(255,255,255,.92)" }}>
                              <Play size={22} color="#152B3B" fill="#152B3B" />
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="mx-3.5 mb-1 flex h-24 flex-col items-center justify-center gap-1 rounded-2xl border border-dashed" style={{ borderColor: "var(--mf-border)", background: "var(--mf-bg)" }}>
                        <ImagePlus size={22} style={{ color: "var(--mf-muted)" }} />
                        <p className="text-[12.5px] font-semibold" style={{ color: "var(--mf-muted)" }}>المعاينة بدون صورة — أضف وسيطاً قبل النشر</p>
                      </div>
                    )}
                    <div className="flex items-center justify-between px-4 py-3">
                      {ig ? (
                        <>
                          <div className="flex items-center gap-4" style={{ color: "var(--mf-fg)" }}>
                            <Heart size={22} />
                            <MessageCircle size={22} />
                            <Share2 size={22} style={{ transform: "scaleX(-1)" }} />
                          </div>
                          <Bookmark size={22} style={{ color: "var(--mf-fg)" }} />
                        </>
                      ) : (
                        <>
                          <div className="flex items-center gap-1.5 text-[13px] font-bold" style={{ color: "var(--mf-muted)" }}>
                            <ThumbsUp size={17} style={{ color: "var(--mf-fb)" }} />
                            أعجبني
                          </div>
                          <div className="flex items-center gap-1.5 text-[13px] font-bold" style={{ color: "var(--mf-muted)" }}>
                            <MessageCircle size={17} />
                            تعليق
                          </div>
                          <div className="flex items-center gap-1.5 text-[13px] font-bold" style={{ color: "var(--mf-muted)" }}>
                            <Share2 size={17} style={{ transform: "scaleX(-1)" }} />
                            مشاركة
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  <p className="mt-2 text-[12.5px]" style={{ color: "var(--mf-muted)" }}>
                    {reviewPost.body.length} حرف · {reviewPost.media.length} وسائط
                  </p>

                  {/* Readiness checklist */}
                  <div className="mt-2 flex flex-col gap-2 rounded-3xl border p-3.5" style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}>
                    <p className="text-[13px] font-extrabold">قائمة الجاهزية</p>
                    {checks.map((c) => (
                      <div key={c.label} className="flex items-center gap-2 text-[13px] font-semibold" style={{ color: c.ok ? "var(--mf-fg)" : "var(--mf-danger)" }}>
                        {c.ok ? <CircleCheck size={17} style={{ color: "var(--mf-primary)", flexShrink: 0 }} /> : <CircleAlert size={17} style={{ flexShrink: 0 }} />}
                        {c.label}
                      </div>
                    ))}
                  </div>

                  {/* Schedule form */}
                  {schedOpen && (
                    <div className="mf-card-in mt-3 flex flex-col gap-2.5 rounded-3xl border p-3.5" style={{ background: "var(--mf-card)", borderColor: "var(--mf-primary)" }}>
                      <p className="text-[13.5px] font-extrabold">جدولة النشر</p>
                      <select
                        value={schedDay}
                        onChange={(e) => setSchedDay(Number(e.target.value))}
                        className="h-11 w-full rounded-xl border bg-transparent px-2 text-[13.5px] font-bold outline-none"
                        style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)", background: "var(--mf-input)" }}
                      >
                        {WEEK.map((d, i) => (
                          <option key={d.day} value={i}>{d.day}</option>
                        ))}
                      </select>
                      <div className="flex flex-wrap gap-1.5">
                        {["9:00 ص", "1:00 م", "6:30 م", "8:00 م"].map((t) => {
                          const on = schedTime === t;
                          return (
                            <button
                              key={t}
                              onClick={() => setSchedTime(t)}
                              className="flex h-10 flex-1 items-center justify-center rounded-xl border px-2 text-[13px] font-bold transition active:scale-95"
                              style={{
                                background: on ? "var(--mf-accent)" : "transparent",
                                borderColor: on ? "var(--mf-primary)" : "var(--mf-border)",
                                color: on ? "var(--mf-primary)" : "var(--mf-muted)",
                              }}
                            >
                              {t}
                            </button>
                          );
                        })}
                      </div>
                      <input
                        value={schedTime}
                        onChange={(e) => setSchedTime(e.target.value)}
                        placeholder="أو أدخل وقتاً مخصصاً"
                        className="h-11 w-full rounded-xl border px-3 text-[13.5px] font-bold outline-none"
                        style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)", background: "var(--mf-input)" }}
                      />
                      <p className="text-[12px]" style={{ color: "var(--mf-muted)" }}>بتوقيت جهازك. سينشر تلقائياً عند حلول الموعد.</p>
                      <button onClick={confirmSchedule} className="flex h-11 items-center justify-center gap-1.5 rounded-xl text-[13.5px] font-bold transition active:scale-[.98]" style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}>
                        <CalendarDays size={16} />
                        تأكيد الجدولة
                      </button>
                    </div>
                  )}
                </div>

                {/* Sticky actions */}
                <div className="flex flex-col gap-2 border-t px-4 pb-5 pt-3" style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}>
                  {!canApprove && (
                    <p className="flex items-center gap-1.5 text-[12.5px] font-bold" style={{ color: "var(--mf-danger)" }}>
                      <CircleAlert size={14} />
                      {hasMedia ? "أكمل النص أولاً" : "أضف وسيطاً واحداً على الأقل قبل الاعتماد أو النشر"}
                    </p>
                  )}
                  <div className="flex gap-2">
                    {reviewPost.status !== "published" && (
                      <button
                        onClick={() => { approvePost(reviewPost); setReviewId(null); }}
                        disabled={!canApprove}
                        className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-2xl text-[14px] font-extrabold transition active:scale-[.98] disabled:opacity-40"
                        style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}
                      >
                        <BadgeCheck size={17} />
                        اعتماد
                      </button>
                    )}
                    {reviewPost.status !== "published" && (
                      <button
                        onClick={() => { setReviewId(null); openPublish(reviewPost); }}
                        disabled={!canApprove}
                        className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-2xl border text-[14px] font-extrabold transition active:scale-[.98] disabled:opacity-40"
                        style={{ borderColor: "var(--mf-primary)", color: "var(--mf-primary)" }}
                      >
                        <Send size={16} />
                        نشر الآن
                      </button>
                    )}
                    {reviewPost.status === "published" && (
                      <div className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-2xl text-[14px] font-bold" style={{ background: "var(--mf-accent)", color: "var(--mf-primary)" }}>
                        <CircleCheck size={17} />
                        منشور على {reviewPost.channels.map((c) => (c === "facebook" ? "فيسبوك" : "إنستغرام")).join(" و")}
                      </div>
                    )}
                  </div>
                  {reviewPost.status !== "published" && (
                    <div className="flex gap-2">
                      <button onClick={() => setSchedOpen((o) => !o)} className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-2xl border text-[13px] font-bold transition active:scale-[.98]" style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)", background: schedOpen ? "var(--mf-accent)" : "transparent" }}>
                        <CalendarDays size={16} />
                        جدولة
                      </button>
                      <button onClick={() => openEdit(reviewPost)} className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-2xl border text-[13px] font-bold transition active:scale-[.98]" style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}>
                        <Pencil size={15} />
                        تعديل النص
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* ---------------- Card actions sheet ---------------- */}
          {menuPost && (
            <Sheet onClose={() => setMenuId(null)} labelledBy="mf-menu-title">
              <h3 id="mf-menu-title" className="text-[15px] font-extrabold">
                خيارات المنشور
              </h3>
              <p className="mt-0.5 line-clamp-1 text-[12.5px]" style={{ color: "var(--mf-muted)" }}>
                {menuPost.body.split("\n")[0]}
              </p>
              <div className="mt-3 flex flex-col gap-1.5 pb-1">
                {menuActions.map((a) => (
                  <button
                    key={a.label}
                    onClick={a.fn}
                    className="flex h-[52px] w-full items-center gap-3 rounded-2xl border px-4 text-[14px] font-bold transition active:scale-[.99]"
                    style={{ borderColor: "var(--mf-border)", color: a.danger ? "var(--mf-danger)" : "var(--mf-fg)" }}
                  >
                    <span style={{ color: a.danger ? "var(--mf-danger)" : "var(--mf-primary)" }}>{a.icon}</span>
                    {a.label}
                  </button>
                ))}
              </div>
            </Sheet>
          )}

          {/* ---------------- Publish sheet ---------------- */}
          {pubPost && (
            <Sheet onClose={() => pubPhase !== "working" && setPubId(null)} labelledBy="mf-pub-title">
              <h3 id="mf-pub-title" className="text-[17px] font-extrabold">
                {pubPhase === "done" ? "نتيجة النشر" : "النشر اليدوي"}
              </h3>
              <p className="mt-1 line-clamp-1 text-[13px]" style={{ color: "var(--mf-muted)" }}>
                {pubPost.body.split("\n")[0]}
              </p>

              {pubPhase !== "done" ? (
                <>
                  <p className="mt-3 text-[13px] font-semibold" style={{ color: "var(--mf-muted)" }}>
                    حدد منصة واحدة أو أكثر. لن يبدأ النشر حتى تضغط الزر.
                  </p>
                  <div className="mt-2.5 flex gap-2">
                    {(["facebook", "instagram"] as Platform[]).map((c) => {
                      const on = pubSel.includes(c);
                      return (
                        <button
                          key={c}
                          disabled={pubPhase === "working"}
                          onClick={() => setPubSel((s) => (s.includes(c) ? s.filter((x) => x !== c) : [...s, c]))}
                          className="flex h-[68px] flex-1 items-center justify-center gap-2 rounded-2xl border text-[14px] font-extrabold transition active:scale-[.98]"
                          style={{
                            background: on ? "var(--mf-accent)" : "transparent",
                            borderColor: on ? "var(--mf-primary)" : "var(--mf-border)",
                            color: "var(--mf-fg)",
                          }}
                        >
                          <PlatformMark platform={c} size={20} />
                          {c === "facebook" ? "فيسبوك" : "إنستغرام"}
                          {on && <CircleCheck size={17} style={{ color: "var(--mf-primary)" }} />}
                        </button>
                      );
                    })}
                  </div>
                  <button
                    onClick={runPublish}
                    disabled={pubSel.length === 0 || pubPhase === "working"}
                    className="mt-3 flex h-[52px] w-full items-center justify-center gap-2 rounded-2xl text-[15px] font-extrabold transition active:scale-[.99] disabled:opacity-50"
                    style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}
                  >
                    {pubPhase === "working" ? (
                      <>
                        <RefreshCw size={18} className="mf-spin" />
                        جارٍ النشر والتحقق
                      </>
                    ) : (
                      <>
                        <Send size={17} />
                        {pubSel.length > 0
                          ? `نشر على ${pubSel.map((c) => (c === "facebook" ? "فيسبوك" : "إنستغرام")).join(" و")}`
                          : "اختر منصة للنشر"}
                      </>
                    )}
                  </button>
                  {pubPhase !== "working" && (
                    <button onClick={() => setPubId(null)} className="mt-2 h-11 w-full text-[13.5px] font-bold" style={{ color: "var(--mf-muted)" }}>
                      إلغاء
                    </button>
                  )}
                </>
              ) : (
                <>
                  <div className="mt-3 flex flex-col gap-2">
                    {pubResults.map((r) => (
                      <div key={r.platform} className="flex items-start gap-2.5 rounded-2xl border p-3" style={{ borderColor: "var(--mf-border)" }}>
                        <PlatformMark platform={r.platform} size={22} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-[14px] font-extrabold">
                              {r.platform === "facebook" ? "فيسبوك" : "إنستغرام"}
                            </p>
                            <span className="text-[12.5px] font-extrabold" style={{ color: r.ok ? "var(--mf-primary)" : "var(--mf-danger)" }}>
                              {r.ok ? "تم النشر" : "فشل"}
                            </span>
                          </div>
                          {!r.ok && r.reason && (
                            <p className="mt-0.5 text-[12.5px] leading-5" style={{ color: "var(--mf-muted)" }}>{r.reason}</p>
                          )}
                        </div>
                        {r.ok
                          ? <CircleCheck size={19} style={{ color: "var(--mf-primary)", flexShrink: 0 }} />
                          : <CircleAlert size={19} style={{ color: "var(--mf-danger)", flexShrink: 0 }} />}
                      </div>
                    ))}
                  </div>
                  {pubResults.some((r) => !r.ok) && (
                    <button
                      onClick={() => { setPubSel(pubResults.filter((r) => !r.ok).map((r) => r.platform)); setPubPhase("pick"); }}
                      className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-2xl border text-[14px] font-bold transition active:scale-[.99]"
                      style={{ borderColor: "var(--mf-primary)", color: "var(--mf-primary)" }}
                    >
                      <RefreshCw size={16} />
                      إعادة الفاشل فقط
                    </button>
                  )}
                  <button onClick={() => setPubId(null)} className="mt-1.5 flex h-12 w-full items-center justify-center rounded-2xl text-[14px] font-bold transition active:scale-[.99]" style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}>
                    إغلاق
                  </button>
                </>
              )}
            </Sheet>
          )}

          {/* ---------------- Edit dialog ---------------- */}
          {editPost && (
            <Dialog onClose={() => setEditId(null)} labelledBy="mf-edit-title">
              <h3 id="mf-edit-title" className="text-[16px] font-extrabold">تعديل نص المنشور</h3>
              <textarea
                value={editBody}
                onChange={(e) => setEditBody(e.target.value)}
                rows={6}
                className="mt-3 w-full resize-none rounded-2xl border p-3 text-[14px] leading-7 outline-none"
                style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)", background: "var(--mf-input)" }}
              />
              <p className="mt-1 text-[12px]" style={{ color: "var(--mf-muted)" }}>{editBody.length} حرف</p>
              <div className="mt-3 flex gap-2">
                <button onClick={saveEdit} className="flex h-11 flex-1 items-center justify-center rounded-xl text-[13.5px] font-bold transition active:scale-[.98]" style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}>
                  حفظ التعديل
                </button>
                <button onClick={() => setEditId(null)} className="flex h-11 flex-1 items-center justify-center rounded-xl border text-[13.5px] font-bold" style={{ borderColor: "var(--mf-border)", color: "var(--mf-muted)" }}>
                  إلغاء
                </button>
              </div>
            </Dialog>
          )}

          {/* ---------------- Delete confirm ---------------- */}
          {delIds && (
            <Dialog onClose={() => setDelIds(null)} labelledBy="mf-del-title">
              <div className="flex flex-col items-center gap-2 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl" style={{ background: "var(--mf-bg)" }}>
                  <Trash2 size={22} style={{ color: "var(--mf-danger)" }} />
                </div>
                <h3 id="mf-del-title" className="text-[16px] font-extrabold">
                  حذف {delIds.length > 1 ? postCount(delIds.length) : "المنشور"}؟
                </h3>
                <p className="text-[13px] leading-6" style={{ color: "var(--mf-muted)" }}>
                  سيحذف نهائياً من مساحة العمل. المنشورات المنشورة تبقى على المنصة.
                </p>
                <div className="mt-2 flex w-full gap-2">
                  <button onClick={doDelete} className="flex h-11 flex-1 items-center justify-center rounded-xl text-[13.5px] font-bold transition active:scale-[.98]" style={{ background: "var(--mf-danger)", color: "#fff" }}>
                    حذف
                  </button>
                  <button onClick={() => setDelIds(null)} className="flex h-11 flex-1 items-center justify-center rounded-xl border text-[13.5px] font-bold" style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}>
                    إلغاء
                  </button>
                </div>
              </div>
            </Dialog>
          )}

          {/* ---------------- Compose sheet ---------------- */}
          {composeOpen && (
            <Sheet onClose={() => setComposeOpen(false)} labelledBy="mf-compose-title">
              <h3 id="mf-compose-title" className="text-[17px] font-extrabold">منشور جديد</h3>
              <textarea
                value={composeBody}
                onChange={(e) => setComposeBody(e.target.value)}
                rows={4}
                placeholder="اكتب فكرة منشورك هنا"
                className="mt-3 w-full resize-none rounded-2xl border p-3 text-[14px] leading-7 outline-none placeholder:opacity-60"
                style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)", background: "var(--mf-input)" }}
              />
              <p className="mt-2 text-[13px] font-bold">المنصات المستهدفة</p>
              <div className="mt-1.5 flex gap-2">
                {(["instagram", "facebook"] as Platform[]).map((c) => {
                  const on = composeSel.includes(c);
                  return (
                    <button
                      key={c}
                      onClick={() => setComposeSel((s) => (s.includes(c) ? s.filter((x) => x !== c) : [...s, c]))}
                      className="flex h-11 flex-1 items-center justify-center gap-2 rounded-xl border text-[13.5px] font-bold transition active:scale-[.98]"
                      style={{
                        background: on ? "var(--mf-accent)" : "transparent",
                        borderColor: on ? "var(--mf-primary)" : "var(--mf-border)",
                        color: on ? "var(--mf-primary)" : "var(--mf-muted)",
                      }}
                    >
                      <PlatformMark platform={c} size={16} />
                      {c === "facebook" ? "فيسبوك" : "إنستغرام"}
                    </button>
                  );
                })}
              </div>
              <div className="mt-3 flex gap-2 pb-1">
                <button onClick={() => createPost("review")} className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-2xl text-[14px] font-bold transition active:scale-[.98]" style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}>
                  <Send size={16} />
                  إرسال للمراجعة
                </button>
                <button onClick={() => createPost("draft")} className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-2xl border text-[14px] font-bold transition active:scale-[.98]" style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}>
                  <FileText size={16} />
                  حفظ كمسودة
                </button>
              </div>
            </Sheet>
          )}

          {/* ---------------- Notifications sheet ---------------- */}
          {notifOpen && (
            <Sheet onClose={() => setNotifOpen(false)} labelledBy="mf-notif-title">
              <h3 id="mf-notif-title" className="text-[17px] font-extrabold">الإشعارات</h3>
              <p className="mt-0.5 text-[13px]" style={{ color: "var(--mf-muted)" }}>المهام التي تحتاج إلى إجراء</p>
              <div className="mt-3 flex flex-col gap-2 pb-1">
                {counts.review > 0 && (
                  <button
                    onClick={() => { setNotifOpen(false); switchTab("review"); }}
                    className="flex items-center gap-3 rounded-2xl border p-3 text-right transition active:scale-[.99]"
                    style={{ borderColor: "var(--mf-border)" }}
                  >
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl" style={{ background: "var(--mf-accent)" }}>
                      <Eye size={20} style={{ color: "var(--mf-primary)" }} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-[14px] font-extrabold">منشورات بانتظار المراجعة</p>
                      <p className="text-[12.5px]" style={{ color: "var(--mf-muted)" }}>{postCount(counts.review)} بانتظار الاعتماد</p>
                    </div>
                    <ChevronLeft size={18} style={{ color: "var(--mf-primary)" }} />
                  </button>
                )}
                {counts.failed > 0 && (
                  <button
                    onClick={() => { setNotifOpen(false); switchTab("failed"); }}
                    className="flex items-center gap-3 rounded-2xl border p-3 text-right transition active:scale-[.99]"
                    style={{ borderColor: "var(--mf-border)" }}
                  >
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl" style={{ background: "var(--mf-bg)" }}>
                      <CircleAlert size={20} style={{ color: "var(--mf-danger)" }} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-[14px] font-extrabold">تعذّر نشر بعض المنشورات</p>
                      <p className="text-[12.5px]" style={{ color: "var(--mf-muted)" }}>{postCount(counts.failed)} بانتظار مراجعة النتيجة</p>
                    </div>
                    <ChevronLeft size={18} style={{ color: "var(--mf-primary)" }} />
                  </button>
                )}
                {actionable === 0 && (
                  <div className="flex flex-col items-center gap-2 py-8">
                    <CircleCheck size={30} style={{ color: "var(--mf-muted)" }} />
                    <p className="text-[14px] font-bold">لا توجد مهام تحتاج إجراء الآن</p>
                  </div>
                )}
              </div>
            </Sheet>
          )}

          {/* ---------------- Demo sheet (mobile) ---------------- */}
          {demoOpen && (
            <Sheet onClose={() => setDemoOpen(false)} labelledBy="mf-demo-title">
              <DemoControls
                dark={dark} setDark={setDark}
                syncErrorDemo={syncErrorDemo} setSyncErrorDemo={setSyncErrorDemo}
                failNextDemo={failNextDemo} setFailNextDemo={setFailNextDemo}
                autoPublish={autoPublish} setAutoPublish={setAutoPublish}
                resetDemo={resetDemo}
                simulateLoading={simulateLoading}
              />
            </Sheet>
          )}
        </div>

        {/* ------------------------- Demo panel (desktop) ------------------------- */}
        <aside className="hidden w-[320px] shrink-0 flex-col gap-4 lg:flex" style={{ maxHeight: "920px", overflowY: "auto" }}>
          <div className="rounded-3xl border p-5" style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}>
            <div className="flex items-center gap-2">
              <FlaskConical size={19} style={{ color: "var(--mf-primary)" }} />
              <h2 className="text-[16px] font-extrabold">لوحة التحكم بالعرض</h2>
            </div>
            <p className="mt-1 text-[12.5px] leading-5" style={{ color: "var(--mf-muted)" }}>
              نموذج تفاعلي للتصميم المقترح. كل الأزرار تعمل والبيانات تتحدث مباشرة.
            </p>
            <div className="mt-4">
              <DemoControls
                dark={dark} setDark={setDark}
                syncErrorDemo={syncErrorDemo} setSyncErrorDemo={setSyncErrorDemo}
                failNextDemo={failNextDemo} setFailNextDemo={setFailNextDemo}
                autoPublish={autoPublish} setAutoPublish={setAutoPublish}
                resetDemo={resetDemo}
                simulateLoading={simulateLoading}
              />
            </div>
          </div>

          <div className="rounded-3xl border p-5" style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}>
            <div className="flex items-center gap-2">
              <ListFilter size={18} style={{ color: "var(--mf-primary)" }} />
              <h2 className="text-[15px] font-extrabold">جرّب هذه السيناريوهات</h2>
            </div>
            <ul className="mt-3 flex flex-col gap-2.5">
              {[
                "اعتمد منشور مراجعة بزر الاعتماد الجديد ولاحظ العدّادات",
                "لاحظ شرائح الجاهزية على البطاقة الناقصة وصندوق الفشل الأحمر",
                "فعّل (فشل النشر القادم) ثم انشر على المنصتين",
                "أعد محاولة الفاشل فقط من شاشة النتيجة",
                "صفِّ بالمنصة أو البحث ثم أزل شريحة فلتر واحدة",
                "افتح تبويب المجدول واضغط على يوم في الشريط",
                "حدّث الصفحة ولاحظ بقاء الفلاتر محفوظة",
                "بدّل الوضع الليلي وجرّب الترتيب وزر ESC",
              ].map((t, i) => (
                <li key={t} className="flex items-start gap-2 text-[13px] font-semibold leading-6" style={{ color: "var(--mf-muted)" }}>
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-extrabold" style={{ background: "var(--mf-accent)", color: "var(--mf-primary)", marginTop: 2 }}>
                    {i + 1}
                  </span>
                  {t}
                </li>
              ))}
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
}

function DemoControls(props: {
  dark: boolean;
  setDark: (v: boolean | ((d: boolean) => boolean)) => void;
  syncErrorDemo: boolean;
  setSyncErrorDemo: (v: boolean | ((d: boolean) => boolean)) => void;
  failNextDemo: boolean;
  setFailNextDemo: (v: boolean | ((d: boolean) => boolean)) => void;
  autoPublish: boolean;
  setAutoPublish: (v: boolean | ((d: boolean) => boolean)) => void;
  resetDemo: () => void;
  simulateLoading: () => void;
}) {
  const { dark, setDark, syncErrorDemo, setSyncErrorDemo, failNextDemo, setFailNextDemo, autoPublish, setAutoPublish, resetDemo, simulateLoading } = props;
  const rows = [
    { label: "الوضع الليلي", desc: "تجربة ألوان الثيم الداكن", value: dark, set: setDark, icon: dark ? <Sun size={17} /> : <Moon size={17} /> },
    { label: "محاكاة خطأ المزامنة", desc: "إظهار شريط انقطاع الخادم", value: syncErrorDemo, set: setSyncErrorDemo, icon: <WifiOff size={17} /> },
    { label: "فشل النشر القادم", desc: "العملية القادمة تنجح جزئياً", value: failNextDemo, set: setFailNextDemo, icon: <CircleAlert size={17} /> },
    { label: "النشر التلقائي", desc: "حالة مفتاح الأتمتة", value: autoPublish, set: setAutoPublish, icon: <Zap size={17} /> },
  ];
  return (
    <div className="flex flex-col gap-2 pb-1">
      <div className="mb-1 flex gap-2">
        <span className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl text-[12.5px] font-extrabold" style={{ background: "var(--mf-fg)", color: "var(--mf-bg)" }}>
          <FileText size={15} />
          المنشورات
        </span>
        <a
          href={`${(import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/"}preview/ComposeScreen`}
          className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border text-[12.5px] font-bold transition active:scale-[.98]"
          style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}
        >
          <Plus size={15} />
          الإنشاء
        </a>
      </div>
      {rows.map((r) => (
        <button
          key={r.label}
          onClick={() => r.set((v: boolean) => !v)}
          className="flex items-center gap-3 rounded-2xl border p-3 text-right transition active:scale-[.99]"
          style={{ borderColor: "var(--mf-border)" }}
        >
          <span style={{ color: r.value ? "var(--mf-primary)" : "var(--mf-muted)" }}>{r.icon}</span>
          <span className="min-w-0 flex-1">
            <span className="block text-[13.5px] font-extrabold">{r.label}</span>
            <span className="block text-[12px]" style={{ color: "var(--mf-muted)" }}>{r.desc}</span>
          </span>
          <span
            className="flex h-7 w-12 shrink-0 items-center rounded-full p-1 transition"
            style={{ background: r.value ? "var(--mf-primary)" : "var(--mf-border)", justifyContent: r.value ? "flex-end" : "flex-start" }}
          >
            <span className="h-5 w-5 rounded-full" style={{ background: "#fff" }} />
          </span>
        </button>
      ))}
      <button
        onClick={simulateLoading}
        className="mt-1 flex h-11 items-center justify-center gap-2 rounded-2xl border text-[13.5px] font-bold transition active:scale-[.99]"
        style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}
      >
        <RefreshCw size={16} />
        معاينة حالة التحميل
      </button>
      <button
        onClick={resetDemo}
        className="mt-1 flex h-11 items-center justify-center gap-2 rounded-2xl border text-[13.5px] font-bold transition active:scale-[.99]"
        style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}
      >
        <RotateCcw size={16} />
        إعادة تعيين البيانات
      </button>
    </div>
  );
}

export default Preview;
