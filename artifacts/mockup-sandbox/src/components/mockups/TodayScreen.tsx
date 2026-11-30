import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  Bell,
  CalendarDays,
  Check,
  CircleAlert,
  CircleCheck,
  Clock,
  FileText,
  FlaskConical,
  Home,
  ImagePlus,
  Info,
  ListFilter,
  Moon,
  PartyPopper,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Store,
  Sun,
  TrendingUp,
  X,
  Zap,
} from "lucide-react";

/* ------------------------------------------------------------------ */
/*  MenaFlow — "Today" home screen prototype (interactive mockup)       */
/*  RTL Arabic · Attention queue · Autopilot card · Day timeline       */
/* ------------------------------------------------------------------ */

type Platform = "facebook" | "instagram";

interface Toast {
  id: number;
  title: string;
  desc?: string;
  kind: "ok" | "err" | "info";
}

const STORES = ["متجر المسار", "عطور عدن"];

const REVIEW_QUEUE = [
  { id: "q1", src: "honey.jpg" },
  { id: "q2", src: "coffee.jpg" },
  { id: "q3", src: null as string | null },
];

const TIMELINE = [
  { id: "t1", time: "9:00 ص", title: "عسل سدر دوعني ملكي", state: "auto" as const, detail: "نُشر تلقائياً · 96 تفاعلاً" },
  { id: "t2", time: "1:00 م", title: "بن خولاني درجة أولى", state: "auto" as const, detail: "نُشر تلقائياً · 152 تفاعلاً" },
  { id: "t3", time: "6:30 م", title: "تشكيلة عبايات الشتاء", state: "soon" as const, detail: "مجدول · إنستغرام" },
  { id: "t4", time: "8:00 م", title: "عود كمبودي معتق", state: "soon" as const, detail: "مجدول · المنصتين", best: true },
];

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
        "--mf-warn": "#F2BF60",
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
        "--mf-warn": "#9A5A00",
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

function previewUrl(name: string): string {
  const base =
    (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/";
  return `${base}preview/${name}`;
}

function postCount(n: number): string {
  if (n === 1) return "منشور واحد";
  if (n === 2) return "منشوران";
  if (n <= 10) return `${n} منشورات`;
  return `${n} منشوراً`;
}

function attentionCount(n: number): string {
  if (n === 1) return "عنصر واحد";
  if (n === 2) return "عنصران";
  return `${n} عناصر`;
}

function FacebookIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M13.5 21.5v-7.2h2.5l.4-3h-2.9V9.4c0-.9.3-1.5 1.6-1.5h1.4V5.2c-.3 0-1.1-.1-2-.1-2.1 0-3.5 1.3-3.5 3.6v2.6H7.5v3H10v7.2h3.5Z" />
    </svg>
  );
}

function InstagramIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="3.5" y="3.5" width="17" height="17" rx="5" stroke="currentColor" strokeWidth="2" />
      <circle cx="12" cy="12" r="3.8" stroke="currentColor" strokeWidth="2" />
      <circle cx="16.9" cy="7.1" r="1.4" fill="currentColor" />
    </svg>
  );
}

function PlatformMark({ platform, size = 15 }: { platform: Platform; size?: number }) {
  const color = platform === "facebook" ? "var(--mf-fb)" : "var(--mf-ig)";
  const label = platform === "facebook" ? "فيسبوك" : "إنستغرام";
  return (
    <span
      title={label}
      style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", color, lineHeight: 0 }}
    >
      {platform === "facebook" ? <FacebookIcon size={size} /> : <InstagramIcon size={size} />}
    </span>
  );
}

function Sheet({ children, onClose, labelledBy }: { children: ReactNode; onClose: () => void; labelledBy?: string }) {
  return (
    <div className="absolute inset-0 z-[60] flex items-end justify-center" role="dialog" aria-modal="true" aria-labelledby={labelledBy}>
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

export function Preview() {
  const [dark, setDark] = useState(false);
  const [storeIdx, setStoreIdx] = useState(0);
  const [autoPublish, setAutoPublish] = useState(true);
  const [showFailure, setShowFailure] = useState(true);
  const [reviewCount, setReviewCount] = useState(3);
  const [draftAlive, setDraftAlive] = useState(true);
  const [draftBody, setDraftBody] = useState("مسودة: إعلان تخفيضات نهاية العام — يحتاج صياغة وصورة");
  const [loadingDemo, setLoadingDemo] = useState(false);

  const [notifOpen, setNotifOpen] = useState(false);
  const [demoOpen, setDemoOpen] = useState(false);
  const [storeOpen, setStoreOpen] = useState(false);
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeBody, setComposeBody] = useState("");
  const [composeSel, setComposeSel] = useState<Platform[]>(["instagram"]);

  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastSeq = useRef(0);

  useEffect(() => {
    if (document.getElementById("mf-cairo-font")) return;
    const link = document.createElement("link");
    link.id = "mf-cairo-font";
    link.rel = "stylesheet";
    link.href = "https://fonts.googleapis.com/css2?family=Cairo:wght@400;500;600;700;800;900&display=swap";
    document.head.appendChild(link);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (composeOpen) setComposeOpen(false);
      else if (demoOpen) setDemoOpen(false);
      else if (notifOpen) setNotifOpen(false);
      else if (storeOpen) setStoreOpen(false);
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

  const simulateLoading = () => {
    setLoadingDemo(true);
    setDemoOpen(false);
    window.setTimeout(() => setLoadingDemo(false), 1800);
  };

  const resetDemo = () => {
    setShowFailure(true);
    setReviewCount(3);
    setDraftAlive(true);
    setDraftBody("مسودة: إعلان تخفيضات نهاية العام — يحتاج صياغة وصورة");
    setAutoPublish(true);
    setStoreIdx(0);
    setComposeBody("");
    pushToast("أُعيد تعيين العرض", "عادت كل العناصر لوضعها الأول.");
  };

  const attention = (showFailure ? 1 : 0) + (reviewCount > 0 ? 1 : 0) + (draftAlive ? 1 : 0);

  const hour = new Date().getHours();
  const greeting = hour < 12 ? "صباح الخير" : "مساء الخير";
  const todayLabel = new Intl.DateTimeFormat("ar-EG-u-nu-latn", {
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(new Date());

  const goPosts = () => {
    window.location.href = previewUrl("PostsScreen");
  };

  const approveAll = () => {
    const n = reviewCount;
    setReviewCount(0);
    pushToast(`تم اعتماد ${postCount(n)}`, autoPublish ? "سينشرها التلقائي في مواعيدها." : "النشر التلقائي متوقف — انشرها يدوياً من المنشورات.");
  };

  const fixFailure = () => {
    setShowFailure(false);
    pushToast("تمت إعادة الربط", "صفحة فيسبوك تعمل الآن — أُعيد نشر المنشور تلقائياً.");
  };

  const retryFailed = () => {
    pushToast("تعذّرت إعادة المحاولة", "ما زال ربط فيسبوك منتهياً — أعد الربط أولاً.", "err");
  };

  const completeDraft = () => {
    setDraftAlive(false);
    pushToast("أُرسلت المسودة للمراجعة", "ستظهر في قائمة المراجعة.");
  };

  const toggleComposePlatform = (p: Platform) => {
    setComposeSel((s) => (s.includes(p) ? s.filter((x) => x !== p) : [...s, p]));
  };

  const publishCompose = () => {
    if (composeSel.length === 0) {
      pushToast("اختر منصة واحدة على الأقل", undefined, "err");
      return;
    }
    const names = composeSel.map((c) => (c === "facebook" ? "فيسبوك" : "إنستغرام")).join(" و");
    setComposeOpen(false);
    setComposeBody("");
    pushToast("تم النشر", `نُشر منشورك على ${names}.`);
  };

  const saveDraftCompose = () => {
    const snippet = composeBody.trim().slice(0, 60) || "مسودة جديدة بدون نص";
    setDraftBody(`مسودة: ${snippet}${composeBody.trim().length > 60 ? "…" : ""}`);
    setDraftAlive(true);
    setComposeOpen(false);
    setComposeBody("");
    pushToast("حُفظت كمسودة", "ستجدها في قائمة الانتباه.");
  };

  const vars = themeVars(dark);
  const autoPublishedToday = TIMELINE.filter((t) => t.state === "auto").length;

  const iconBtn: React.CSSProperties = {
    background: "var(--mf-card)",
    border: "1px solid var(--mf-border)",
    color: "var(--mf-fg)",
  };

  return (
    <div dir="rtl" className="mf-scope" style={{ ...vars, fontFamily: "'Cairo', system-ui, sans-serif", background: "var(--mf-page)", minHeight: "100vh" }}>
      <style>{`
        .mf-scope button:focus-visible, .mf-scope a:focus-visible, .mf-scope input:focus-visible, .mf-scope textarea:focus-visible { outline: 2.5px solid var(--mf-primary); outline-offset: 2px; }
        .mf-sheet { animation: mfUp .28s cubic-bezier(.32,.72,.35,1); }
        .mf-pop { animation: mfPop .22s cubic-bezier(.32,.72,.35,1); }
        .mf-fade { animation: mfFade .2s ease-out; }
        .mf-card-in { animation: mfFade .25s ease-out; }
        @keyframes mfUp { from { transform: translateY(48px); opacity: .4; } to { transform: translateY(0); opacity: 1; } }
        @keyframes mfPop { from { transform: scale(.94); opacity: 0; } to { transform: scale(1); opacity: 1; } }
        @keyframes mfFade { from { opacity: 0; } to { opacity: 1; } }
        .mf-pulse-dot { animation: mfPulse 1.6s ease-in-out infinite; }
        @keyframes mfPulse { 0%,100% { opacity: 1; } 50% { opacity: .35; } }
        .mf-noscroll::-webkit-scrollbar { display: none; }
        .mf-noscroll { scrollbar-width: none; }
        .mf-thinscroll::-webkit-scrollbar { width: 5px; height: 5px; }
        .mf-thinscroll::-webkit-scrollbar-thumb { background: var(--mf-border); border-radius: 99px; }
      `}</style>

      <div className="mx-auto flex min-h-screen w-full max-w-[1180px] items-stretch justify-center gap-6 px-3 py-4 lg:py-8">
        {/* ------------------------- Phone ------------------------- */}
        <div
          className="relative flex w-full max-w-[430px] flex-col overflow-hidden lg:rounded-[2.6rem] lg:border-[10px] lg:border-black lg:shadow-2xl"
          style={{ background: "var(--mf-bg)", color: "var(--mf-fg)", height: "100dvh", maxHeight: "920px" }}
        >
          <div className="mf-thinscroll flex-1 overflow-y-auto">
            {/* Header */}
            <div className="px-4 pb-2 pt-4">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <h1 className="text-[22px] font-extrabold leading-tight">{greeting} 👋</h1>
                  <p className="text-[12.5px]" style={{ color: "var(--mf-muted)" }}>{todayLabel}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    aria-label={dark ? "الوضع الفاتح" : "الوضع الليلي"}
                    onClick={() => setDark((d) => !d)}
                    className="flex h-10 w-10 items-center justify-center rounded-xl transition active:scale-95"
                    style={iconBtn}
                  >
                    {dark ? <Sun size={18} /> : <Moon size={18} />}
                  </button>
                  <button
                    aria-label="خيارات العرض"
                    onClick={() => setDemoOpen(true)}
                    className="flex h-10 w-10 items-center justify-center rounded-xl transition active:scale-95 lg:hidden"
                    style={iconBtn}
                  >
                    <FlaskConical size={18} />
                  </button>
                  <button
                    aria-label="الإشعارات"
                    onClick={() => setNotifOpen(true)}
                    className="relative flex h-10 w-10 items-center justify-center rounded-xl transition active:scale-95"
                    style={iconBtn}
                  >
                    <Bell size={18} />
                    {attention > 0 && (
                      <span className="absolute end-2 top-2 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold" style={{ background: "var(--mf-danger)", color: "#fff" }}>
                        {attention}
                      </span>
                    )}
                  </button>
                </div>
              </div>
              {/* Store switcher */}
              <button
                onClick={() => setStoreOpen(true)}
                className="mt-3 flex h-11 w-full items-center gap-2.5 rounded-2xl border px-3 transition active:scale-[.99]"
                style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}
              >
                <span className="flex h-8 w-8 items-center justify-center rounded-xl" style={{ background: "var(--mf-accent)", color: "var(--mf-primary)" }}>
                  <Store size={16} />
                </span>
                <span className="flex-1 text-right text-[14px] font-extrabold">{STORES[storeIdx]}</span>
                <span className="text-[12px] font-bold" style={{ color: "var(--mf-muted)" }}>تبديل</span>
              </button>
            </div>

            {loadingDemo ? (
              /* ---------- Skeleton ---------- */
              <div className="flex flex-col gap-3 px-4 pb-40 pt-2">
                {[150, 210, 130, 260].map((h, i) => (
                  <div key={i} className="w-full animate-pulse rounded-3xl" style={{ height: h, background: "var(--mf-card)" }} />
                ))}
              </div>
            ) : (
              <div className="flex flex-col gap-3 px-4 pb-40 pt-2">
                {/* Autopilot card */}
                <div
                  className="mf-card-in rounded-3xl border p-4"
                  style={{
                    background: autoPublish ? "var(--mf-card)" : undefined,
                    borderColor: autoPublish ? "var(--mf-primary)" : "var(--mf-warn)",
                    ...(autoPublish ? {} : { background: dark ? "rgba(242,191,96,.08)" : "#FFF8EC" }),
                  }}
                >
                  <div className="flex items-center gap-2.5">
                    <span
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl"
                      style={{ background: autoPublish ? "var(--mf-primary)" : "var(--mf-border)", color: autoPublish ? "var(--mf-primary-fg)" : "var(--mf-muted)" }}
                    >
                      <Zap size={19} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-1.5 text-[15px] font-extrabold">
                        {autoPublish ? "التلقائي مفعّل" : "التلقائي متوقف مؤقتاً"}
                        {autoPublish && <span className="mf-pulse-dot h-2 w-2 rounded-full" style={{ background: "var(--mf-primary)" }} />}
                      </p>
                      <p className="text-[12.5px]" style={{ color: "var(--mf-muted)" }}>
                        {autoPublish ? `كل شيء يعمل — نُشر ${postCount(autoPublishedToday)} اليوم` : "لن يُنشر شيء تلقائياً حتى تستأنفه"}
                      </p>
                    </div>
                    <button
                      role="switch"
                      aria-checked={autoPublish}
                      aria-label="النشر التلقائي"
                      onClick={() => {
                        setAutoPublish((v) => !v);
                        pushToast(autoPublish ? "أُوقف النشر التلقائي" : "استُؤنف النشر التلقائي", autoPublish ? "لن يُنشر شيء حتى تستأنفه." : "عاد كل شيء للعمل.", "info");
                      }}
                      className="flex h-8 w-[52px] shrink-0 items-center rounded-full p-1 transition"
                      style={{ background: autoPublish ? "var(--mf-primary)" : "var(--mf-border)", justifyContent: autoPublish ? "flex-end" : "flex-start" }}
                    >
                      <span className="h-6 w-6 rounded-full" style={{ background: "#fff" }} />
                    </button>
                  </div>
                </div>

                {/* Attention queue */}
                <div className="flex items-center justify-between px-1">
                  <h2 className="text-[16px] font-extrabold">يحتاج انتباهك {attention > 0 && <span style={{ color: "var(--mf-primary)" }}>({attentionCount(attention)})</span>}</h2>
                </div>

                {attention === 0 ? (
                  <div className="mf-pop rounded-3xl p-5 text-center" style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}>
                    <PartyPopper size={34} className="mx-auto" />
                    <p className="mt-2 text-[17px] font-extrabold">لا شيء معلق — متجرك جاهز</p>
                    <p className="mt-1 text-[13px] opacity-90">استمتع بيومك، التلقائي يتولى الباقي</p>
                  </div>
                ) : (
                  <>
                    {/* Failure — always first */}
                    {showFailure && (
                      <div className="mf-card-in rounded-3xl border-2 p-4" style={{ background: "var(--mf-card)", borderColor: "var(--mf-danger)" }}>
                        <div className="flex items-start gap-2.5">
                          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl" style={{ background: "var(--mf-danger)", color: "#fff" }}>
                            <CircleAlert size={19} />
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="text-[15px] font-extrabold" style={{ color: "var(--mf-danger)" }}>تعذّر النشر على فيسبوك</p>
                            <p className="mt-0.5 text-[13px] leading-5" style={{ color: "var(--mf-muted)" }}>
                              انتهت صلاحية ربط الصفحة. أعد الربط ليعاود المنشور النشر تلقائياً.
                            </p>
                          </div>
                        </div>
                        <div className="mt-3 flex gap-2">
                          <button
                            onClick={fixFailure}
                            className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-2xl text-[14px] font-extrabold transition active:scale-[.98]"
                            style={{ background: "var(--mf-danger)", color: "#fff" }}
                          >
                            <RefreshCw size={16} />
                            إعادة الربط والإصلاح
                          </button>
                          <button
                            onClick={retryFailed}
                            className="flex h-12 items-center justify-center rounded-2xl border px-4 text-[13.5px] font-bold transition active:scale-[.98]"
                            style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}
                          >
                            إعادة المحاولة
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Review queue */}
                    {reviewCount > 0 && (
                      <div className="mf-card-in rounded-3xl border p-4" style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}>
                        <div className="flex items-center gap-3">
                          <div className="flex shrink-0 -space-x-3 space-x-reverse">
                            {REVIEW_QUEUE.slice(0, reviewCount).map((q) =>
                              q.src ? (
                                <img key={q.id} src={asset(q.src)} alt="" className="h-12 w-12 rounded-2xl border-2 object-cover" style={{ borderColor: "var(--mf-card)" }} />
                              ) : (
                                <span key={q.id} className="flex h-12 w-12 items-center justify-center rounded-2xl border-2" style={{ background: "var(--mf-bg)", borderColor: "var(--mf-card)", color: "var(--mf-muted)" }}>
                                  <FileText size={20} />
                                </span>
                              )
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-[15px] font-extrabold">{postCount(reviewCount)} بانتظار المراجعة</p>
                            <p className="text-[12.5px]" style={{ color: "var(--mf-muted)" }}>صفرها في دقيقتين ويتولى التلقائي الباقي</p>
                          </div>
                        </div>
                        <div className="mt-3 flex gap-2">
                          <button
                            onClick={goPosts}
                            className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-2xl text-[14px] font-extrabold transition active:scale-[.98]"
                            style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}
                          >
                            <Play size={16} />
                            بدء المراجعة
                          </button>
                          <button
                            onClick={approveAll}
                            className="flex h-12 items-center justify-center gap-1 rounded-2xl px-3.5 text-[13px] font-bold transition active:scale-[.98]"
                            style={{ background: "var(--mf-accent)", color: "var(--mf-primary)" }}
                          >
                            <Check size={16} strokeWidth={3} />
                            اعتماد الكل
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Draft reminder */}
                    {draftAlive && (
                      <button
                        onClick={completeDraft}
                        className="mf-card-in flex items-center gap-2.5 rounded-3xl border p-4 text-right transition active:scale-[.99]"
                        style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}
                      >
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl" style={{ background: "var(--mf-accent)", color: "var(--mf-primary)" }}>
                          <FileText size={18} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[14px] font-extrabold">{draftBody}</span>
                          <span className="block text-[12.5px]" style={{ color: "var(--mf-muted)" }}>مسودة غير مكتملة — اضغط لإكمالها وإرسالها للمراجعة</span>
                        </span>
                      </button>
                    )}
                  </>
                )}

                {/* Today's timeline */}
                <div className="mt-1 flex items-center justify-between px-1">
                  <h2 className="text-[16px] font-extrabold">جدول اليوم</h2>
                  <button
                    onClick={() => pushToast("التقويم الأسبوعي", "قريباً في هذا النموذج — السحب والإفلات لتغيير الموعد.", "info")}
                    className="flex h-9 items-center gap-1 rounded-xl px-2.5 text-[12.5px] font-bold"
                    style={{ color: "var(--mf-primary)" }}
                  >
                    <CalendarDays size={15} />
                    التقويم
                  </button>
                </div>
                <div className="mf-card-in rounded-3xl border p-4" style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}>
                  <div className="flex flex-col">
                    {TIMELINE.map((t, i) => {
                      const done = t.state === "auto";
                      return (
                        <div key={t.id} className="flex gap-3">
                          <div className="flex w-[52px] shrink-0 flex-col items-center">
                            <span className="text-[12px] font-extrabold" style={{ color: done ? "var(--mf-muted)" : "var(--mf-fg)" }}>{t.time}</span>
                          </div>
                          <div className="flex flex-col items-center">
                            <span
                              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
                              style={{ background: done ? "var(--mf-accent)" : "var(--mf-primary)", color: done ? "var(--mf-primary)" : "var(--mf-primary-fg)" }}
                            >
                              {done ? <Check size={14} strokeWidth={3} /> : <Clock size={14} />}
                            </span>
                            {i < TIMELINE.length - 1 && <span className="w-0.5 flex-1" style={{ background: "var(--mf-border)", minHeight: 22 }} />}
                          </div>
                          <div className={`min-w-0 flex-1 ${i < TIMELINE.length - 1 ? "pb-4" : ""}`}>
                            <p className="flex flex-wrap items-center gap-1.5 text-[14px] font-extrabold">
                              {t.title}
                              {t.best && (
                                <span className="flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-extrabold" style={{ background: "var(--mf-accent)", color: "var(--mf-primary)" }}>
                                  <Sparkles size={11} />
                                  أفضل وقت
                                </span>
                              )}
                            </p>
                            <p className="mt-0.5 flex items-center gap-1 text-[12.5px]" style={{ color: "var(--mf-muted)" }}>
                              {done && <Zap size={12} />}
                              {t.detail}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Yesterday summary */}
                <div
                  className="mf-card-in flex items-center gap-3 rounded-3xl p-4"
                  style={{ background: "var(--mf-fg)", color: "var(--mf-bg)" }}
                >
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl" style={{ background: "rgba(255,255,255,.14)" }}>
                    <TrendingUp size={20} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-[14.5px] font-extrabold">ملخص أمس: 4 منشورات · 760 تفاعلاً</p>
                    <p className="text-[12.5px] opacity-75">الأفضل: بوكس التمر الملكي — 512 تفاعلاً</p>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Bottom nav */}
          <nav
            aria-label="التنقل الرئيسي"
            className="absolute inset-x-0 bottom-0 z-30 border-t px-2 pb-[max(10px,env(safe-area-inset-bottom))] pt-2"
            style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}
          >
            <div className="flex items-end justify-around">
              <NavItem icon={<Home size={21} />} label="اليوم" active onClick={() => {}} />
              <NavItem icon={<FileText size={21} />} label="المنشورات" onClick={goPosts} />
              <button
                aria-label="إنشاء منشور"
                onClick={() => setComposeOpen(true)}
                className="-mt-7 flex h-14 w-14 items-center justify-center rounded-2xl shadow-lg transition active:scale-95"
                style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}
              >
                <Plus size={26} strokeWidth={2.6} />
              </button>
              <NavItem
                icon={<CalendarDays size={21} />}
                label="المجدولة"
                onClick={() => pushToast("التقويم الأسبوعي", "قريباً في هذا النموذج.", "info")}
              />
              <NavItem icon={<Store size={21} />} label="المتجر" onClick={() => setStoreOpen(true)} />
            </div>
          </nav>

          {/* Toasts */}
          <div className="pointer-events-none absolute inset-x-4 bottom-24 z-[80] flex flex-col items-center gap-2">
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

          {/* Notifications sheet */}
          {notifOpen && (
            <Sheet onClose={() => setNotifOpen(false)} labelledBy="mf-today-notif">
              <h2 id="mf-today-notif" className="text-[16px] font-extrabold">الإشعارات</h2>
              <div className="mt-3 flex flex-col gap-2">
                {[
                  { icon: <CircleAlert size={18} />, fg: "var(--mf-danger)", title: "تعذّر النشر على فيسبوك", desc: "انتهت صلاحية ربط الصفحة — قبل ساعة", show: showFailure },
                  { icon: <Clock size={18} />, fg: "var(--mf-warn)", title: `${postCount(reviewCount)} بانتظار المراجعة`, desc: "تذكيرك اليومي — قبل 3 ساعات", show: reviewCount > 0 },
                  { icon: <Zap size={18} />, fg: "var(--mf-primary)", title: "نُشر منشوران تلقائياً اليوم", desc: "248 تفاعلاً حتى الآن", show: true },
                ]
                  .filter((n) => n.show)
                  .map((n) => (
                    <div key={n.title} className="flex items-start gap-2.5 rounded-2xl border p-3" style={{ borderColor: "var(--mf-border)" }}>
                      <span style={{ color: n.fg, flexShrink: 0, marginTop: 2 }}>{n.icon}</span>
                      <span className="min-w-0">
                        <span className="block text-[13.5px] font-extrabold">{n.title}</span>
                        <span className="block text-[12.5px]" style={{ color: "var(--mf-muted)" }}>{n.desc}</span>
                      </span>
                    </div>
                  ))}
                {attention === 0 && (
                  <p className="py-6 text-center text-[13.5px] font-bold" style={{ color: "var(--mf-muted)" }}>
                    لا إشعارات جديدة — كل شيء هادئ
                  </p>
                )}
              </div>
            </Sheet>
          )}

          {/* Store sheet */}
          {storeOpen && (
            <Sheet onClose={() => setStoreOpen(false)} labelledBy="mf-today-store">
              <h2 id="mf-today-store" className="text-[16px] font-extrabold">متاجري</h2>
              <div className="mt-3 flex flex-col gap-2">
                {STORES.map((s, i) => {
                  const active = i === storeIdx;
                  return (
                    <button
                      key={s}
                      onClick={() => {
                        setStoreIdx(i);
                        setStoreOpen(false);
                        pushToast(`تم التبديل إلى ${s}`, "تحدثت كل الشاشة لبيانات المتجر.");
                      }}
                      className="flex items-center gap-2.5 rounded-2xl border p-3 transition active:scale-[.99]"
                      style={{ borderColor: active ? "var(--mf-primary)" : "var(--mf-border)", background: active ? "var(--mf-accent)" : undefined }}
                    >
                      <span className="flex h-10 w-10 items-center justify-center rounded-xl" style={{ background: active ? "var(--mf-primary)" : "var(--mf-bg)", color: active ? "var(--mf-primary-fg)" : "var(--mf-muted)" }}>
                        <Store size={18} />
                      </span>
                      <span className="flex-1 text-right text-[14px] font-extrabold">{s}</span>
                      {active && <Check size={18} style={{ color: "var(--mf-primary)" }} strokeWidth={3} />}
                    </button>
                  );
                })}
              </div>
            </Sheet>
          )}

          {/* Compose sheet */}
          {composeOpen && (
            <Sheet onClose={() => setComposeOpen(false)} labelledBy="mf-today-compose">
              <div className="flex items-center justify-between">
                <h2 id="mf-today-compose" className="text-[16px] font-extrabold">منشور جديد</h2>
                <button aria-label="إغلاق" onClick={() => setComposeOpen(false)} className="flex h-9 w-9 items-center justify-center rounded-xl border" style={{ borderColor: "var(--mf-border)", color: "var(--mf-muted)" }}>
                  <X size={17} />
                </button>
              </div>
              <textarea
                value={composeBody}
                onChange={(e) => setComposeBody(e.target.value)}
                rows={4}
                placeholder="اكتب نص المنشور… جرّب: تخفيضات نهاية العام تصل 50%"
                className="mt-3 w-full resize-none rounded-2xl border p-3.5 text-[14px] font-semibold leading-6"
                style={{ background: "var(--mf-input)", borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}
              />
              <div className="mt-2.5 flex gap-2">
                {(["facebook", "instagram"] as Platform[]).map((p) => {
                  const on = composeSel.includes(p);
                  return (
                    <button
                      key={p}
                      onClick={() => toggleComposePlatform(p)}
                      aria-pressed={on}
                      className="flex h-11 flex-1 items-center justify-center gap-2 rounded-2xl border text-[13.5px] font-bold transition active:scale-[.98]"
                      style={{
                        background: on ? "var(--mf-accent)" : undefined,
                        borderColor: on ? "var(--mf-primary)" : "var(--mf-border)",
                        color: on ? "var(--mf-primary)" : "var(--mf-muted)",
                      }}
                    >
                      <PlatformMark platform={p} size={17} />
                      {p === "facebook" ? "فيسبوك" : "إنستغرام"}
                    </button>
                  );
                })}
                <button
                  aria-label="إرفاق صورة"
                  onClick={() => pushToast("إرفاق الوسائط", "مختصر في هذا النموذج — الصورة تُرفق هنا.", "info")}
                  className="flex h-11 w-12 items-center justify-center rounded-2xl border transition active:scale-95"
                  style={{ borderColor: "var(--mf-border)", color: "var(--mf-muted)" }}
                >
                  <ImagePlus size={18} />
                </button>
              </div>
              <div className="mt-3 flex gap-2">
                <button
                  onClick={publishCompose}
                  className="flex h-12 flex-1 items-center justify-center rounded-2xl text-[14px] font-extrabold transition active:scale-[.98]"
                  style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}
                >
                  نشر الآن
                </button>
                <button
                  onClick={saveDraftCompose}
                  className="flex h-12 items-center justify-center rounded-2xl border px-4 text-[13.5px] font-bold transition active:scale-[.98]"
                  style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}
                >
                  حفظ كمسودة
                </button>
              </div>
            </Sheet>
          )}

          {/* Demo sheet (mobile) */}
          {demoOpen && (
            <Sheet onClose={() => setDemoOpen(false)} labelledBy="mf-today-demo">
              <h2 id="mf-today-demo" className="text-[16px] font-extrabold">خيارات العرض</h2>
              <div className="mt-3">
                <DemoControls
                  dark={dark} setDark={setDark}
                  showFailure={showFailure} setShowFailure={setShowFailure}
                  autoPublish={autoPublish} setAutoPublish={setAutoPublish}
                  resetDemo={resetDemo}
                  simulateLoading={simulateLoading}
                />
              </div>
            </Sheet>
          )}
        </div>

        {/* ------------------------- Desktop panel ------------------------- */}
        <aside className="hidden w-[340px] shrink-0 flex-col gap-4 lg:flex" style={{ color: "var(--mf-fg)" }}>
          <div className="rounded-3xl border p-5" style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}>
            <div className="flex items-center gap-2">
              <FlaskConical size={18} style={{ color: "var(--mf-primary)" }} />
              <h2 className="text-[15px] font-extrabold">شاشة «اليوم» — الرئيسية المقترحة</h2>
            </div>
            <p className="mt-1 text-[12.5px] leading-5" style={{ color: "var(--mf-muted)" }}>
              ماذا يحتاج انتباهك الآن؟ قائمة تُصفَّر: فشل، مراجعة، مسودات — ثم جدول اليوم وملخص الأمس.
            </p>
            <div className="mt-4">
              <DemoControls
                dark={dark} setDark={setDark}
                showFailure={showFailure} setShowFailure={setShowFailure}
                autoPublish={autoPublish} setAutoPublish={setAutoPublish}
                resetDemo={resetDemo}
                simulateLoading={simulateLoading}
              />
            </div>
          </div>

          <div className="rounded-3xl border p-5" style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}>
            <div className="flex items-center gap-2">
              <ListFilter size={18} style={{ color: "var(--mf-primary)" }} />
              <h2 className="text-[15px] font-extrabold">جرّب هذه السيناريوهات</h2>
            </div>
            <ul className="mt-3 flex flex-col gap-2.5">
              {[
                "أصلح الفشل بزر إعادة الربط ولاحظ عدّاد الانتباه",
                "اضغط اعتماد الكل وشاهد الاحتفال عند التصفير",
                "أكمل المسودة بضغطة واحدة من القائمة",
                "افتح بدء المراجعة للانتقال لنموذج المنشورات",
                "أنشئ منشوراً من زر + واحفظه كمسودة",
                "عطّل التلقائي ولاحظ تغيّر البطاقة العلوية",
                "بدّل المتجر والوضع الليلي، وجرّب زر ESC",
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

function NavItem({ icon, label, active, onClick }: { icon: ReactNode; label: string; active?: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className="flex min-w-[60px] flex-col items-center gap-0.5 rounded-xl px-2 py-1.5 transition active:scale-95"
      style={{ color: active ? "var(--mf-primary)" : "var(--mf-muted)" }}
    >
      {icon}
      <span className="text-[11px] font-extrabold">{label}</span>
      {active && <span className="h-1 w-6 rounded-full" style={{ background: "var(--mf-primary)" }} />}
    </button>
  );
}

function DemoControls(props: {
  dark: boolean;
  setDark: (v: boolean | ((d: boolean) => boolean)) => void;
  showFailure: boolean;
  setShowFailure: (v: boolean | ((d: boolean) => boolean)) => void;
  autoPublish: boolean;
  setAutoPublish: (v: boolean | ((d: boolean) => boolean)) => void;
  resetDemo: () => void;
  simulateLoading: () => void;
}) {
  const { dark, setDark, showFailure, setShowFailure, autoPublish, setAutoPublish, resetDemo, simulateLoading } = props;
  const rows = [
    { label: "الوضع الليلي", desc: "تجربة ألوان الثيم الداكن", value: dark, set: setDark, icon: dark ? <Sun size={17} /> : <Moon size={17} /> },
    { label: "إظهار بطاقة الفشل", desc: "عنصر الانتباه العاجل", value: showFailure, set: setShowFailure, icon: <CircleAlert size={17} /> },
    { label: "النشر التلقائي", desc: "حالة مفتاح الأتمتة", value: autoPublish, set: setAutoPublish, icon: <Zap size={17} /> },
  ];
  return (
    <div className="flex flex-col gap-2 pb-1">
      <div className="mb-1 flex gap-2">
        <span className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl text-[13px] font-extrabold" style={{ background: "var(--mf-fg)", color: "var(--mf-bg)" }}>
          <Home size={15} />
          اليوم
        </span>
        <a
          href={previewUrl("PostsScreen")}
          className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border text-[13px] font-bold transition active:scale-[.98]"
          style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}
        >
          <FileText size={15} />
          المنشورات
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
