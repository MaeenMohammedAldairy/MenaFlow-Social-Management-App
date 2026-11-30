import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { BrandMark, PlatformIcon, useFocusTrap } from "./_brand";
import {
  CalendarDays,
  Check,
  ChevronLeft,
  CircleAlert,
  CircleCheck,
  Clock,
  FileText,
  FlaskConical,
  Hash,
  Heart,
  Home,
  ImagePlus,
  Info,
  ListFilter,
  MessageCircle,
  Moon,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Share2,
  Sparkles,
  Store,
  Sun,
  ThumbsUp,
  X,
  Zap,
} from "lucide-react";

/* ------------------------------------------------------------------ */
/*  MenaFlow — Full compose flow prototype (interactive mockup)         */
/*  RTL Arabic · 3 steps: content → live preview → publish             */
/* ------------------------------------------------------------------ */

type Platform = "facebook" | "instagram";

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

const TIME_CHIPS = ["9:00 ص", "1:00 م", "6:30 م", "8:00 م"];
const BEST_TIME = "8:00 م";

const STORE_MEDIA = ["honey.jpg", "coffee.jpg", "perfume.jpg", "fashion.jpg", "dates.jpg"];

const WA_INBOX = [
  {
    id: "w1",
    group: "مجموعة العروض",
    ago: "قبل 10 دقائق",
    text: "وصل حديثاً: عسل سمر عضوي من مناحل تهامة، كيلو كامل بسعر الجملة للطلبات فوق 5 كيلو",
    media: "honey.jpg",
  },
  {
    id: "w2",
    group: "مجموعة البن",
    ago: "قبل 35 دقيقة",
    text: "بن هرري فاخر، تحميص وسط يناسب القهوة التركية والمقطرة. متوفر أكياس 250غ و500غ",
    media: "coffee.jpg",
  },
  {
    id: "w3",
    group: "مجموعة الأزياء",
    ago: "قبل ساعة",
    text: "تنبيه: تخفيضات نهاية الموسم تبدأ الخميس القادم على كل تشكيلة الصيف",
    media: null as string | null,
  },
];

const TAG_SUGGESTIONS = ["#بن_يمني", "#عسل_دوعني", "#صنعاء", "#تسوق_اونلاين", "#خصومات"];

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

function PlatformMark({ platform, size = 16 }: { platform: Platform; size?: number }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", lineHeight: 0 }}>
      <PlatformIcon platform={platform} size={size} />
    </span>
  );
}

function Sheet({ children, onClose, labelledBy }: { children: ReactNode; onClose: () => void; labelledBy?: string }) {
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

function Dialog({ children, onClose, labelledBy }: { children: ReactNode; onClose: () => void; labelledBy?: string }) {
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

const STEP_TITLES = ["", "المحتوى", "المنصات والمعاينة", "النشر"];

export function Preview() {
  const [dark, setDark] = useState(false);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [source, setSource] = useState<"manual" | "whatsapp">("manual");
  const [waSelected, setWaSelected] = useState<string | null>(null);
  const [body, setBody] = useState("");
  const [media, setMedia] = useState<string[]>([]);
  const [aiThinking, setAiThinking] = useState(false);
  const [aiVariants, setAiVariants] = useState<string[] | null>(null);
  const [showTags, setShowTags] = useState(false);
  const [platforms, setPlatforms] = useState<Platform[]>(["facebook", "instagram"]);
  const [previewTab, setPreviewTab] = useState<Platform>("facebook");
  const [mode, setMode] = useState<"now" | "schedule" | "draft">("now");
  const [schedDay, setSchedDay] = useState(3);
  const [schedTime, setSchedTime] = useState(BEST_TIME);
  const [customTime, setCustomTime] = useState("");
  const [done, setDone] = useState<null | { mode: "now" | "schedule" | "draft" }>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [demoOpen, setDemoOpen] = useState(false);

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
      if (discardOpen) setDiscardOpen(false);
      else if (demoOpen) setDemoOpen(false);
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

  const resetAll = () => {
    setStep(1);
    setSource("manual");
    setWaSelected(null);
    setBody("");
    setMedia([]);
    setAiVariants(null);
    setShowTags(false);
    setPlatforms(["facebook", "instagram"]);
    setPreviewTab("facebook");
    setMode("now");
    setSchedDay(3);
    setSchedTime(BEST_TIME);
    setCustomTime("");
    setDone(null);
  };

  const dirty = body.trim() !== "" || media.length > 0 || waSelected !== null;

  const importWA = (id: string) => {
    const msg = WA_INBOX.find((w) => w.id === id);
    if (!msg) return;
    setWaSelected(id);
    setBody(msg.text);
    setMedia(msg.media ? [msg.media] : []);
    setAiVariants(null);
    pushToast("تم الاستيراد من واتساب", msg.media ? "عُبئ النص والصورة — راجعهما قبل المتابعة." : "عُبئ النص — أضف صورة من صور متجرك.");
  };

  const improveWithAI = () => {
    if (body.trim().length < 10) {
      pushToast("اكتب نصاً أولاً", "يحتاج المساعد جملة واحدة على الأقل ليحسّنها.", "err");
      return;
    }
    setAiThinking(true);
    setAiVariants(null);
    window.setTimeout(() => {
      const clean = body.trim();
      setAiVariants([
        `${clean}\n\nللطلب والاستفسار راسلونا على الخاص`,
        `عرض خاص لفترة محدودة\n${clean}\nالكمية محدودة — اطلب الآن`,
      ]);
      setAiThinking(false);
    }, 1200);
  };

  const applyTag = (tag: string) => {
    setBody((b) => (b.includes(tag) ? b : `${b.trim()} ${tag}`.trim()));
  };

  const toggleMedia = (file: string) => {
    setMedia((m) => {
      if (m.includes(file)) return m.filter((x) => x !== file);
      if (m.length >= 4) {
        pushToast("الحد 4 صور", "احذف واحدة لإضافة غيرها.", "err");
        return m;
      }
      return [...m, file];
    });
  };

  const togglePlatform = (p: Platform) => {
    setPlatforms((s) => (s.includes(p) ? s.filter((x) => x !== p) : [...s, p]));
    if (!platforms.includes(p)) setPreviewTab(p);
  };

  const nextFrom1 = () => {
    if (body.trim().length < 10) {
      pushToast("النص قصير جداً", "اكتب 10 أحرف على الأقل أو استورد من واتساب.", "err");
      return;
    }
    setStep(2);
  };

  const nextFrom2 = () => {
    if (platforms.length === 0) {
      pushToast("اختر منصة واحدة على الأقل", undefined, "err");
      return;
    }
    if (!platforms.includes(previewTab)) setPreviewTab(platforms[0]);
    setStep(3);
  };

  const platformNames = platforms.map((c) => (c === "facebook" ? "فيسبوك" : "إنستغرام")).join(" و");
  const effectiveTime = customTime.trim() !== "" ? customTime.trim() : schedTime;

  const finish = () => {
    if (mode === "schedule" && platforms.length === 0) return;
    setDone({ mode });
  };

  const checks = [
    { ok: body.trim().length >= 10, label: body.trim().length >= 10 ? `النص جاهز (${body.trim().length} حرف)` : "النص قصير جداً" },
    { ok: media.length > 0, label: media.length > 0 ? `الوسائط مرفقة (${media.length})` : "بلا صورة — التفاعل سيكون أضعف" },
    { ok: platforms.length > 0, label: platforms.length > 0 ? `الحسابات متصلة: ${platformNames}` : "اختر منصة للنشر" },
    { ok: body.length <= 2200, label: body.length <= 2200 ? "ضمن حد إنستغرام (2200 حرف)" : "تجاوز حد إنستغرام — اختصره" },
  ];
  const allOk = checks.every((c) => c.ok);

  const vars = themeVars(dark);
  const cover = media[0];
  const ig = previewTab === "instagram";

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
          {done ? (
            /* ================= Success ================= */
            <div className="mf-pop flex flex-1 flex-col items-center justify-center px-8 text-center">
              <BrandMark height={24} />
              <span className="mt-4 flex h-20 w-20 items-center justify-center rounded-full" style={{ background: "var(--mf-accent)", color: "var(--mf-primary)" }}>
                <CircleCheck size={40} />
              </span>
              <h2 className="mt-4 text-[20px] font-extrabold">
                {done.mode === "now" && "تم النشر بنجاح"}
                {done.mode === "schedule" && "تمت الجدولة"}
                {done.mode === "draft" && "حُفظت المسودة"}
              </h2>
              <p className="mt-1.5 text-[13.5px] leading-6" style={{ color: "var(--mf-muted)" }}>
                {done.mode === "now" && `نُشر منشورك على ${platformNames}.`}
                {done.mode === "schedule" && `سيُنشر ${WEEK[schedDay].day} ${effectiveTime} على ${platformNames} — وسيتولى التلقائي الباقي.`}
                {done.mode === "draft" && "ستجدها في المسودات وقائمة الانتباه بشاشة اليوم."}
              </p>
              {cover && (
                <img src={asset(cover)} alt="" loading="lazy" className="mt-4 h-24 w-24 rounded-3xl border object-cover" style={{ borderColor: "var(--mf-border)" }} />
              )}
              <div className="mt-6 flex w-full flex-col gap-2">
                <a
                  href={previewUrl("PostsScreen")}
                  className="flex h-12 items-center justify-center gap-1.5 rounded-2xl text-[14px] font-extrabold"
                  style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}
                >
                  <FileText size={17} />
                  عرض في المنشورات
                </a>
                <div className="flex gap-2">
                  <a
                    href={previewUrl("TodayScreen")}
                    className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-2xl border text-[13px] font-bold"
                    style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}
                  >
                    <Home size={15} />
                    العودة لليوم
                  </a>
                  <button
                    onClick={resetAll}
                    className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-2xl border text-[13px] font-bold transition active:scale-[.98]"
                    style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}
                  >
                    <Plus size={15} />
                    إنشاء آخر
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Header */}
              <div className="px-4 pb-2 pt-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <button
                      aria-label="إغلاق"
                      onClick={() => (dirty ? setDiscardOpen(true) : pushToast("لا شيء للتجاهل", "لم تكتب شيئاً بعد.", "info"))}
                      className="flex h-10 w-10 items-center justify-center rounded-xl border transition active:scale-95"
                      style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}
                    >
                      <X size={18} />
                    </button>
                    <div>
                      <h1 className="text-[17px] font-extrabold leading-tight">منشور جديد</h1>
                      <p className="text-[12px]" style={{ color: "var(--mf-muted)" }}>الخطوة {step} من 3 · {STEP_TITLES[step]}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      aria-label={dark ? "الوضع الفاتح" : "الوضع الليلي"}
                      onClick={() => setDark((d) => !d)}
                      className="flex h-10 w-10 items-center justify-center rounded-xl border transition active:scale-95"
                      style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}
                    >
                      {dark ? <Sun size={18} /> : <Moon size={18} />}
                    </button>
                    <button
                      aria-label="خيارات العرض"
                      onClick={() => setDemoOpen(true)}
                      className="flex h-10 w-10 items-center justify-center rounded-xl border transition active:scale-95 lg:hidden"
                      style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}
                    >
                      <FlaskConical size={18} />
                    </button>
                  </div>
                </div>
                {/* Stepper */}
                <div className="mt-3 flex items-center gap-1.5" aria-hidden="true">
                  {[1, 2, 3].map((s) => (
                    <div key={s} className="h-1.5 flex-1 overflow-hidden rounded-full" style={{ background: "var(--mf-border)" }}>
                      <div
                        className="h-full rounded-full transition-all"
                        style={{ width: step >= s ? "100%" : "0%", background: "var(--mf-primary)" }}
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div className="mf-thinscroll flex-1 overflow-y-auto px-4 pb-4 pt-2">
                {/* ================= STEP 1 ================= */}
                {step === 1 && (
                  <div className="mf-card-in flex flex-col gap-3">
                    {/* Source switch */}
                    <div className="flex gap-2" role="tablist" aria-label="مصدر المحتوى">
                      {(
                        [
                          { key: "manual", label: "إنشاء يدوي", icon: <Pencil size={16} /> },
                          { key: "whatsapp", label: "استيراد من واتساب", icon: <MessageCircle size={16} /> },
                        ] as const
                      ).map((s) => {
                        const active = source === s.key;
                        return (
                          <button
                            key={s.key}
                            role="tab"
                            aria-selected={active}
                            onClick={() => setSource(s.key)}
                            onKeyDown={(e) => {
                              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                              e.preventDefault();
                              setSource(s.key === "manual" ? "whatsapp" : "manual");
                            }}
                            className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-2xl border text-[13.5px] font-bold transition active:scale-[.98]"
                            style={{
                              background: active ? "var(--mf-accent)" : "var(--mf-card)",
                              borderColor: active ? "var(--mf-primary)" : "var(--mf-border)",
                              color: active ? "var(--mf-primary)" : "var(--mf-muted)",
                            }}
                          >
                            {s.icon}
                            {s.label}
                          </button>
                        );
                      })}
                    </div>

                    {/* WhatsApp inbox */}
                    {source === "whatsapp" && (
                      <div className="flex flex-col gap-2">
                        {WA_INBOX.map((w) => {
                          const active = waSelected === w.id;
                          return (
                            <button
                              key={w.id}
                              onClick={() => importWA(w.id)}
                              className="flex items-start gap-2.5 rounded-3xl border p-3 text-right transition active:scale-[.99]"
                              style={{
                                background: "var(--mf-card)",
                                borderColor: active ? "var(--mf-primary)" : "var(--mf-border)",
                              }}
                            >
                              {w.media ? (
                                <img src={asset(w.media)} alt="" loading="lazy" className="h-14 w-14 shrink-0 rounded-2xl object-cover" />
                              ) : (
                                <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl" style={{ background: "var(--mf-bg)", color: "var(--mf-muted)" }}>
                                  <MessageCircle size={20} />
                                </span>
                              )}
                              <span className="min-w-0 flex-1">
                                <span className="flex items-center justify-between gap-2">
                                  <span className="flex items-center gap-1 text-[12px] font-extrabold" style={{ color: "var(--mf-primary)" }}><PlatformIcon platform="whatsapp" size={15} />واتساب · {w.group}</span>
                                  <span className="shrink-0 text-[11.5px]" style={{ color: "var(--mf-muted)" }}>{w.ago}</span>
                                </span>
                                <span className="mt-0.5 line-clamp-2 block text-[13px] font-semibold leading-5">{w.text}</span>
                                <span className="mt-1 block text-[12px] font-extrabold" style={{ color: active ? "var(--mf-primary)" : "var(--mf-muted)" }}>
                                  {active && <Check size={13} strokeWidth={3.5} style={{ display: "inline", verticalAlign: "-2px" }} />} {active ? "مُستورد — اضغط لإعادة الاستيراد" : "اضغط للاستيراد"}
                                </span>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {/* Text */}
                    <div className="rounded-3xl border p-3.5" style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}>
                      <textarea
                        value={body}
                        onChange={(e) => setBody(e.target.value)}
                        rows={5}
                        placeholder="اكتب نص المنشور… أو استورده من واتساب"
                        className="w-full resize-none bg-transparent text-[14.5px] font-semibold leading-7"
                        style={{ color: "var(--mf-fg)" }}
                      />
                      <div className="mt-1 flex items-center justify-between">
                        <span className="text-[11.5px] font-bold" style={{ color: body.length > 2200 ? "var(--mf-danger)" : body.length > 1800 ? "var(--mf-warn)" : "var(--mf-muted)" }}>
                          {body.length} / 2200
                        </span>
                        {waSelected && (
                          <span className="text-[11.5px] font-bold" style={{ color: "var(--mf-primary)" }}>مستورد من واتساب — قابل للتحرير</span>
                        )}
                      </div>
                    </div>

                    {/* AI assist — inline */}
                    <div className="rounded-3xl border p-3.5" style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}>
                      <div className="flex items-center gap-2">
                        <span className="flex h-9 w-9 items-center justify-center rounded-xl" style={{ background: "var(--mf-accent)", color: "var(--mf-primary)" }}>
                          <Sparkles size={17} />
                        </span>
                        <p className="flex-1 text-[13.5px] font-extrabold">مساعد الصياغة</p>
                        <button
                          onClick={improveWithAI}
                          disabled={aiThinking}
                          className="flex h-10 items-center gap-1.5 rounded-xl px-3 text-[12.5px] font-extrabold transition active:scale-95 disabled:opacity-60"
                          style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}
                        >
                          <Sparkles size={15} />
                          {aiThinking ? "يكتب…" : "حسّن الصياغة"}
                        </button>
                        <button
                          onClick={() => setShowTags((v) => !v)}
                          aria-expanded={showTags}
                          className="flex h-10 w-10 items-center justify-center rounded-xl border transition active:scale-95"
                          style={{ borderColor: "var(--mf-border)", color: "var(--mf-muted)" }}
                          aria-label="اقتراح هاشتاغات"
                        >
                          <Hash size={17} />
                        </button>
                      </div>
                      {aiThinking && (
                        <div className="mt-3 flex flex-col gap-2">
                          {[0, 1].map((i) => (
                            <div key={i} className="h-12 w-full animate-pulse rounded-2xl" style={{ background: "var(--mf-bg)" }} />
                          ))}
                        </div>
                      )}
                      {aiVariants && !aiThinking && (
                        <div className="mt-3 flex flex-col gap-2">
                          {aiVariants.map((v, i) => (
                            <div key={i} className="rounded-2xl border p-3" style={{ borderColor: "var(--mf-border)", background: "var(--mf-bg)" }}>
                              <p className="whitespace-pre-line text-[13px] font-semibold leading-6">{v}</p>
                              <button
                                onClick={() => {
                                  setBody(v);
                                  setAiVariants(null);
                                  pushToast("طُبقت الصياغة", "يمكنك تحريرها بحرية قبل النشر.");
                                }}
                                className="mt-2 flex h-11 items-center gap-1 rounded-xl px-3 text-[12.5px] font-extrabold transition active:scale-95"
                                style={{ background: "var(--mf-accent)", color: "var(--mf-primary)" }}
                              >
                                <Check size={14} strokeWidth={3} />
                                استخدام هذه الصياغة
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                      {showTags && (
                        <div className="mf-fade mt-3 flex flex-wrap gap-1.5">
                          {TAG_SUGGESTIONS.map((t) => {
                            const used = body.includes(t);
                            return (
                              <button
                                key={t}
                                onClick={() => applyTag(t)}
                                className="flex h-11 items-center rounded-full border px-3.5 text-[12.5px] font-bold transition active:scale-95"
                                style={{
                                  borderColor: used ? "var(--mf-primary)" : "var(--mf-border)",
                                  background: used ? "var(--mf-accent)" : undefined,
                                  color: used ? "var(--mf-primary)" : "var(--mf-muted)",
                                }}
                              >
                                {t}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Media */}
                    <div>
                      <div className="flex items-center justify-between px-1">
                        <h2 className="text-[14px] font-extrabold">صور متجرك ({media.length}/4)</h2>
                        <button
                          onClick={() => pushToast("رفع صورة جديدة", "مختصر في النموذج — اختر من صور المتجر.", "info")}
                          className="flex h-11 items-center gap-1 rounded-xl px-2.5 text-[12.5px] font-bold"
                          style={{ color: "var(--mf-primary)" }}
                        >
                          <ImagePlus size={15} />
                          رفع
                        </button>
                      </div>
                      <div className="mf-noscroll -mx-4 mt-2 flex gap-2 overflow-x-auto px-4 pb-1">
                        {STORE_MEDIA.map((m) => {
                          const on = media.includes(m);
                          const isCover = media[0] === m;
                          return (
                            <button
                              key={m}
                              onClick={() => toggleMedia(m)}
                              aria-pressed={on}
                              className="relative h-[86px] w-[86px] shrink-0 overflow-hidden rounded-2xl border-2 transition active:scale-95"
                              style={{ borderColor: on ? "var(--mf-primary)" : "transparent" }}
                            >
                              <img src={asset(m)} alt="" loading="lazy" className="h-full w-full object-cover" />
                              {on && (
                                <span className="absolute end-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full" style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}>
                                  <Check size={14} strokeWidth={3.5} />
                                </span>
                              )}
                              {isCover && media.length > 1 && (
                                <span className="absolute bottom-1.5 start-1.5 rounded-full px-2 py-0.5 text-[11px] font-extrabold" style={{ background: "rgba(10,22,32,.74)", color: "#fff" }}>
                                  الغلاف
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                {/* ================= STEP 2 ================= */}
                {step === 2 && (
                  <div className="mf-card-in flex flex-col gap-3">
                    {/* Platforms */}
                    <div className="flex gap-2">
                      {(["facebook", "instagram"] as Platform[]).map((p) => {
                        const on = platforms.includes(p);
                        return (
                          <button
                            key={p}
                            onClick={() => togglePlatform(p)}
                            aria-pressed={on}
                            className="flex h-[68px] flex-1 items-center gap-2.5 rounded-3xl border px-3.5 transition active:scale-[.98]"
                            style={{
                              background: on ? "var(--mf-card)" : undefined,
                              borderColor: on ? "var(--mf-primary)" : "var(--mf-border)",
                              opacity: on ? 1 : 0.65,
                            }}
                          >
                            <PlatformMark platform={p} size={24} />
                            <span className="min-w-0 flex-1 text-right">
                              <span className="block text-[13.5px] font-extrabold">{p === "facebook" ? "فيسبوك" : "إنستغرام"}</span>
                              <span className="flex items-center gap-1 text-[11.5px] font-bold" style={{ color: "var(--mf-primary)" }}>
                                <span className="h-1.5 w-1.5 rounded-full" style={{ background: "var(--mf-primary)" }} />
                                {p === "facebook" ? "متصل · صفحة متجر المسار" : "متصل · matjar.almasar"}
                              </span>
                            </span>
                            <span
                              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full"
                              style={{ background: on ? "var(--mf-primary)" : "var(--mf-border)", color: on ? "var(--mf-primary-fg)" : "transparent" }}
                            >
                              <Check size={14} strokeWidth={3.5} />
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {/* Preview tabs */}
                    {platforms.length > 0 && (
                      <div className="flex gap-2">
                        {platforms.map((p) => {
                          const active = previewTab === p;
                          return (
                            <button
                              key={p}
                              onClick={() => setPreviewTab(p)}
                              className="flex h-10 flex-1 items-center justify-center gap-2 rounded-xl border text-[13px] font-bold transition active:scale-[.98]"
                              style={{
                                background: active ? "var(--mf-accent)" : "var(--mf-card)",
                                borderColor: active ? "var(--mf-primary)" : "var(--mf-border)",
                                color: active ? "var(--mf-primary)" : "var(--mf-muted)",
                              }}
                            >
                              <PlatformMark platform={p} size={16} />
                              معاينة {p === "facebook" ? "فيسبوك" : "إنستغرام"}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {/* Faithful preview */}
                    {platforms.length > 0 ? (
                      <div
                        className="overflow-hidden rounded-3xl border"
                        style={{ background: dark ? "#0A141F" : "#FFFFFF", borderColor: "var(--mf-border)" }}
                      >
                        <div className="flex items-center gap-2.5 p-3.5">
                          <span className="flex h-10 w-10 items-center justify-center rounded-full" style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}>
                            <Store size={18} />
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="text-[13.5px] font-extrabold">متجر المسار</p>
                            <p className="text-[11.5px]" style={{ color: "var(--mf-muted)" }}>الآن · {ig ? "إنستغرام" : "فيسبوك"}</p>
                          </div>
                          <PlatformMark platform={previewTab} size={18} />
                        </div>
                        {cover ? (
                          <img src={asset(cover)} alt="" loading="lazy" className="aspect-[16/10] w-full object-cover" />
                        ) : (
                          <div className="flex aspect-[16/10] w-full flex-col items-center justify-center gap-1.5" style={{ background: "var(--mf-bg)", color: "var(--mf-muted)" }}>
                            <ImagePlus size={26} />
                            <p className="text-[12px] font-bold">منشور نصي — أضف صورة من الخطوة الأولى</p>
                          </div>
                        )}
                        <div className="p-3.5">
                          <p className="whitespace-pre-line text-[13.5px] font-semibold leading-6">{body}</p>
                          <div className="mt-3 flex items-center gap-4 border-t pt-2.5" style={{ borderColor: "var(--mf-border)", color: "var(--mf-muted)" }}>
                            {ig ? (
                              <>
                                <Heart size={20} />
                                <MessageCircle size={20} />
                                <Share2 size={20} />
                              </>
                            ) : (
                              <>
                                <span className="flex items-center gap-1 text-[12px] font-bold"><ThumbsUp size={17} /> أعجبني</span>
                                <span className="flex items-center gap-1 text-[12px] font-bold"><MessageCircle size={17} /> تعليق</span>
                                <span className="flex items-center gap-1 text-[12px] font-bold"><Share2 size={17} /> مشاركة</span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="rounded-3xl border p-6 text-center" style={{ borderColor: "var(--mf-border)", background: "var(--mf-card)" }}>
                        <CircleAlert size={26} className="mx-auto" style={{ color: "var(--mf-warn)" }} />
                        <p className="mt-2 text-[13.5px] font-extrabold">اختر منصة لعرض المعاينة</p>
                      </div>
                    )}

                    {/* Checklist */}
                    <div className="rounded-3xl border p-3.5" style={{ background: "var(--mf-card)", borderColor: allOk ? "var(--mf-primary)" : "var(--mf-border)" }}>
                      <p className="mb-2 text-[13.5px] font-extrabold">قائمة الجاهزية</p>
                      <div className="flex flex-col gap-1.5">
                        {checks.map((c) => (
                          <div key={c.label} className="flex items-center gap-2 text-[13px] font-bold" style={{ color: c.ok ? "var(--mf-fg)" : "var(--mf-warn)" }}>
                            <span
                              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full"
                              style={{ background: c.ok ? "var(--mf-accent)" : "transparent", color: c.ok ? "var(--mf-primary)" : "var(--mf-warn)" }}
                            >
                              {c.ok ? <Check size={14} strokeWidth={3} /> : <CircleAlert size={15} />}
                            </span>
                            {c.label}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {/* ================= STEP 3 ================= */}
                {step === 3 && (
                  <div className="mf-card-in flex flex-col gap-2.5">
                    {(
                      [
                        { key: "now", title: "نشر الآن", desc: `مباشرة على ${platformNames || "—"}`, icon: <Send size={18} /> },
                        { key: "schedule", title: "جدولة", desc: "اختر اليوم والوقت ويتولى التلقائي النشر", icon: <CalendarDays size={18} /> },
                        { key: "draft", title: "حفظ كمسودة", desc: "أكملها لاحقاً من المسودات", icon: <FileText size={18} /> },
                      ] as const
                    ).map((m) => {
                      const active = mode === m.key;
                      return (
                        <button
                          key={m.key}
                          onClick={() => setMode(m.key)}
                          aria-pressed={active}
                          className="flex items-center gap-2.5 rounded-3xl border p-3.5 text-right transition active:scale-[.99]"
                          style={{
                            background: active ? "var(--mf-accent)" : "var(--mf-card)",
                            borderColor: active ? "var(--mf-primary)" : "var(--mf-border)",
                          }}
                        >
                          <span
                            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl"
                            style={{ background: active ? "var(--mf-primary)" : "var(--mf-bg)", color: active ? "var(--mf-primary-fg)" : "var(--mf-muted)" }}
                          >
                            {m.icon}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-[14.5px] font-extrabold" style={{ color: active ? "var(--mf-primary)" : undefined }}>{m.title}</span>
                            <span className="block text-[12.5px]" style={{ color: "var(--mf-muted)" }}>{m.desc}</span>
                          </span>
                          <span
                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2"
                            style={{ borderColor: active ? "var(--mf-primary)" : "var(--mf-border)" }}
                          >
                            {active && <span className="h-3 w-3 rounded-full" style={{ background: "var(--mf-primary)" }} />}
                          </span>
                        </button>
                      );
                    })}

                    {/* Schedule form */}
                    {mode === "schedule" && (
                      <div className="mf-card-in rounded-3xl border p-3.5" style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}>
                        <p className="text-[13px] font-extrabold">اليوم</p>
                        <div className="mf-noscroll -mx-1 mt-2 flex gap-1.5 overflow-x-auto px-1 pb-1">
                          {WEEK.map((d, i) => {
                            const active = schedDay === i;
                            return (
                              <button
                                key={d.day}
                                onClick={() => setSchedDay(i)}
                                className="flex w-[62px] shrink-0 flex-col items-center gap-0.5 rounded-2xl border py-2 transition active:scale-95"
                                style={{
                                  background: active ? "var(--mf-primary)" : undefined,
                                  borderColor: active ? "var(--mf-primary)" : "var(--mf-border)",
                                  color: active ? "var(--mf-primary-fg)" : "var(--mf-muted)",
                                }}
                              >
                                <span className="text-[11px] font-bold">{d.day}</span>
                                <span className="text-[15px] font-extrabold">{d.num}</span>
                              </button>
                            );
                          })}
                        </div>
                        <p className="mt-3 text-[13px] font-extrabold">الوقت</p>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {TIME_CHIPS.map((t) => {
                            const active = schedTime === t && customTime.trim() === "";
                            return (
                              <button
                                key={t}
                                onClick={() => {
                                  setSchedTime(t);
                                  setCustomTime("");
                                }}
                                className="flex h-10 items-center gap-1.5 rounded-xl border px-3 text-[13px] font-bold transition active:scale-95"
                                style={{
                                  background: active ? "var(--mf-primary)" : undefined,
                                  borderColor: active ? "var(--mf-primary)" : "var(--mf-border)",
                                  color: active ? "var(--mf-primary-fg)" : "var(--mf-fg)",
                                }}
                              >
                                <Clock size={14} />
                                {t}
                                {t === BEST_TIME && (
                                  <span
                                    className="flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[11px] font-extrabold"
                                    style={{ background: active ? "rgba(255,255,255,.22)" : "var(--mf-accent)", color: active ? "#fff" : "var(--mf-primary)" }}
                                  >
                                    <Zap size={9} />
                                    الأفضل
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                        <input
                          value={customTime}
                          onChange={(e) => setCustomTime(e.target.value)}
                          placeholder="أو أدخل وقتاً مخصصاً… مثال: 9:30 م"
                          className="mt-2 h-11 w-full rounded-xl border px-3 text-[13px] font-semibold"
                          style={{ background: "var(--mf-input)", borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}
                        />
                        <div className="mt-3 flex items-center gap-2 rounded-2xl p-3 text-[13px] font-bold" style={{ background: "var(--mf-accent)", color: "var(--mf-primary)" }}>
                          <Zap size={16} style={{ flexShrink: 0 }} />
                          سيُنشر {WEEK[schedDay].day} {effectiveTime} على {platformNames} تلقائياً
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Bottom bar */}
              <div className="border-t px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3" style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}>
                {step === 1 && (
                  <button
                    onClick={nextFrom1}
                    className="flex h-[52px] w-full items-center justify-center gap-1.5 rounded-2xl text-[15px] font-extrabold transition active:scale-[.99]"
                    style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}
                  >
                    التالي: المعاينة
                  </button>
                )}
                {step === 2 && (
                  <div className="flex gap-2">
                    <button
                      onClick={() => setStep(1)}
                      className="flex h-[52px] items-center justify-center gap-1 rounded-2xl border px-5 text-[14px] font-bold transition active:scale-[.98]"
                      style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}
                    >
                      <ChevronLeft size={17} style={{ transform: "scaleX(-1)" }} />
                      رجوع
                    </button>
                    <button
                      onClick={nextFrom2}
                      className="flex h-[52px] flex-1 items-center justify-center rounded-2xl text-[15px] font-extrabold transition active:scale-[.99]"
                      style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}
                    >
                      التالي: النشر
                    </button>
                  </div>
                )}
                {step === 3 && (
                  <div className="flex gap-2">
                    <button
                      onClick={() => setStep(2)}
                      className="flex h-[52px] items-center justify-center gap-1 rounded-2xl border px-5 text-[14px] font-bold transition active:scale-[.98]"
                      style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}
                    >
                      <ChevronLeft size={17} style={{ transform: "scaleX(-1)" }} />
                      رجوع
                    </button>
                    <button
                      onClick={finish}
                      className="flex h-[52px] flex-1 items-center justify-center gap-1.5 rounded-2xl text-[15px] font-extrabold transition active:scale-[.99]"
                      style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}
                    >
                      {mode === "now" && (
                        <>
                          <Send size={17} />
                          نشر الآن
                        </>
                      )}
                      {mode === "schedule" && (
                        <>
                          <CalendarDays size={17} />
                          جدولة النشر
                        </>
                      )}
                      {mode === "draft" && (
                        <>
                          <FileText size={17} />
                          حفظ كمسودة
                        </>
                      )}
                    </button>
                  </div>
                )}
              </div>
            </>
          )}

          {/* Toasts */}
          <div role="status" aria-live="polite" className="pointer-events-none absolute inset-x-4 bottom-24 z-[80] flex flex-col items-center gap-2">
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

          {/* Discard confirm */}
          {discardOpen && (
            <Dialog onClose={() => setDiscardOpen(false)} labelledBy="mf-compose-discard">
              <h2 id="mf-compose-discard" className="text-[16px] font-extrabold">تجاهل المنشور؟</h2>
              <p className="mt-1 text-[13px] leading-6" style={{ color: "var(--mf-muted)" }}>
                كتبت محتوى لم يُحفظ بعد. تجاهله يعني فقدان ما كتبته.
              </p>
              <div className="mt-4 flex gap-2">
                <button
                  onClick={() => setDiscardOpen(false)}
                  className="flex h-11 flex-1 items-center justify-center rounded-2xl text-[13.5px] font-extrabold transition active:scale-[.98]"
                  style={{ background: "var(--mf-primary)", color: "var(--mf-primary-fg)" }}
                >
                  متابعة التحرير
                </button>
                <button
                  onClick={() => {
                    setDiscardOpen(false);
                    resetAll();
                    pushToast("تُجاهل المنشور", "بدأت مسودة نظيفة.", "info");
                  }}
                  className="flex h-11 flex-1 items-center justify-center rounded-2xl border text-[13.5px] font-bold transition active:scale-[.98]"
                  style={{ borderColor: "var(--mf-border)", color: "var(--mf-danger)" }}
                >
                  تجاهل
                </button>
              </div>
            </Dialog>
          )}

          {/* Demo sheet (mobile) */}
          {demoOpen && (
            <Sheet onClose={() => setDemoOpen(false)} labelledBy="mf-compose-demo">
              <h2 id="mf-compose-demo" className="text-[16px] font-extrabold">خيارات العرض</h2>
              <div className="mt-3">
                <DemoControls dark={dark} setDark={setDark} resetDemo={resetAll} jumpStep={setStep} />
              </div>
            </Sheet>
          )}
        </div>

        {/* ------------------------- Desktop panel ------------------------- */}
        <aside className="hidden w-[340px] shrink-0 flex-col gap-4 lg:flex" style={{ color: "var(--mf-fg)" }}>
          <div className="rounded-3xl border p-5" style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}>
            <div className="flex items-center gap-2">
              <FlaskConical size={18} style={{ color: "var(--mf-primary)" }} />
              <h2 className="text-[15px] font-extrabold">تدفق الإنشاء الكامل المقترح</h2>
            </div>
            <p className="mt-1 text-[12.5px] leading-5" style={{ color: "var(--mf-muted)" }}>
              3 خطوات قصيرة: استيراد من واتساب أو كتابة مع مساعد صياغة، ثم معاينة حية تشبه المنصة، ثم نشر أو جدولة.
            </p>
            <div className="mt-4">
              <DemoControls dark={dark} setDark={setDark} resetDemo={resetAll} jumpStep={setStep} />
            </div>
          </div>

          <div className="rounded-3xl border p-5" style={{ background: "var(--mf-card)", borderColor: "var(--mf-border)" }}>
            <div className="flex items-center gap-2">
              <ListFilter size={18} style={{ color: "var(--mf-primary)" }} />
              <h2 className="text-[15px] font-extrabold">جرّب هذه السيناريوهات</h2>
            </div>
            <ul className="mt-3 flex flex-col gap-2.5">
              {[
                "استورد رسالة واتساب ولاحظ تعبئة النص والصورة",
                "حسّن الصياغة بالمساعد وطبّق إحدى الصياغتين",
                "أضف هاشتاغات من زر # وراقب عدّاد الأحرف",
                "تابع للمعاينة وبدّل بين فيسبوك وإنستغرام",
                "احذف كل الصور ولاحظ تنبيه قائمة الجاهزية",
                "اختر الجدولة مع شارة أفضل وقت ثم أكمل",
                "أغلق بـ X أثناء الكتابة ولاحظ تأكيد التجاهل",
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
  resetDemo: () => void;
  jumpStep: (s: 1 | 2 | 3) => void;
}) {
  const { dark, setDark, resetDemo, jumpStep } = props;
  return (
    <div className="flex flex-col gap-2 pb-1">
      <div className="mb-1 flex gap-2">
        <a
          href={previewUrl("TodayScreen")}
          className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border text-[12.5px] font-bold transition active:scale-[.98]"
          style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}
        >
          <Home size={15} />
          اليوم
        </a>
        <a
          href={previewUrl("PostsScreen")}
          className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border text-[12.5px] font-bold transition active:scale-[.98]"
          style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}
        >
          <FileText size={15} />
          المنشورات
        </a>
        <span className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl text-[12.5px] font-extrabold" style={{ background: "var(--mf-fg)", color: "var(--mf-bg)" }}>
          <Plus size={15} />
          الإنشاء
        </span>
      </div>
      <button
        onClick={() => setDark((v: boolean) => !v)}
        className="flex items-center gap-3 rounded-2xl border p-3 text-right transition active:scale-[.99]"
        style={{ borderColor: "var(--mf-border)" }}
      >
        <span style={{ color: dark ? "var(--mf-primary)" : "var(--mf-muted)" }}>{dark ? <Sun size={17} /> : <Moon size={17} />}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-[13.5px] font-extrabold">الوضع الليلي</span>
          <span className="block text-[12px]" style={{ color: "var(--mf-muted)" }}>تجربة ألوان الثيم الداكن</span>
        </span>
        <span
          className="flex h-7 w-12 shrink-0 items-center rounded-full p-1 transition"
          style={{ background: dark ? "var(--mf-primary)" : "var(--mf-border)", justifyContent: dark ? "flex-end" : "flex-start" }}
        >
          <span className="h-5 w-5 rounded-full" style={{ background: "#fff" }} />
        </span>
      </button>
      <div className="flex gap-2">
        {([1, 2, 3] as const).map((s) => (
          <button
            key={s}
            onClick={() => jumpStep(s)}
            className="flex h-10 flex-1 items-center justify-center rounded-xl border text-[12.5px] font-bold transition active:scale-[.98]"
            style={{ borderColor: "var(--mf-border)", color: "var(--mf-fg)" }}
          >
            خطوة {s}
          </button>
        ))}
      </div>
      <button
        onClick={() => {
          resetDemo();
        }}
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
