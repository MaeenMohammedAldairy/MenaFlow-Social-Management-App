import React, { useState } from "react";
import { FilePlus2, RefreshCw, WifiOff } from "lucide-react";
import type { DemoMessageGroup, MenaColors } from "./_menaflowGroupSyncData";

const BASE_PATH = import.meta.env.BASE_URL.replace(/\/$/, "");
function assetUrl(path?: string): string | undefined {
  if (!path) return undefined;
  if (path.startsWith("http")) return path;
  return `${BASE_PATH}${path}`;
}

interface Props {
  colors: MenaColors;
  groupName: string;
  messages: DemoMessageGroup[];
  onSwitchToProposed: () => void;
}

/**
 * Faithful miniature of the current `WhatsAppGroupMessagesModal.tsx` +
 * `WhatsAppMessageGroupCard.tsx` so reviewers can compare Before vs. After
 * inside the same device viewport.
 */
export function CurrentModalComparison({
  colors,
  groupName,
  messages,
  onSwitchToProposed,
}: Props) {
  const [quickFilter, setQuickFilter] = useState<
    "all" | "ready" | "media" | "converted"
  >("all");
  const [redirectWarning, setRedirectWarning] = useState(false);

  // Reproduces the exact bug in WhatsAppGroupMessagesModal.tsx:74-80 where
  // "ذات وسائط" calls `canConvertWhatsAppMessageGroup(group)` (true for text-only).
  const filtered = messages.filter((item) => {
    const canConvert = Boolean(
      item.text.trim() ||
        item.bundleKind !== "standalone" ||
        item.media.some((m) => m.mediaType === "image"),
    );
    if (quickFilter === "ready") {
      return canConvert && !item.postId && item.senderRole !== "customer";
    }
    if (quickFilter === "media") {
      return (
        item.media.some((m) => m.downloadStatus !== "stored") || canConvert
      );
    }
    if (quickFilter === "converted") return Boolean(item.postId);
    return true;
  });

  return (
    <div
      className="relative flex-1 flex flex-col justify-center items-center p-5 overflow-hidden"
      style={{ backgroundColor: colors.overlay }}
    >
      {/* Dimmed background page cue */}
      <div
        className="w-full rounded-[20px] border p-4 flex flex-col gap-3 shadow-2xl"
        style={{
          backgroundColor: colors.card,
          borderColor: colors.border,
          maxHeight: "90%",
        }}
      >
        {/* Header — Close on start, title on end */}
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onSwitchToProposed}
            className="min-h-[40px] border rounded-[10px] px-3 text-[12.5px] font-bold"
            style={{ borderColor: colors.border, color: colors.foreground }}
          >
            إغلاق
          </button>
          <div
            className="text-[16px] font-extrabold text-right truncate"
            style={{ color: colors.foreground }}
          >
            {groupName}
          </div>
        </div>

        <div className="text-[13px] text-right" style={{ color: colors.mutedForeground }}>
          عدد الرسائل المحفوظة: {messages.length} (تُعرض بحد أقصى 20 بدون رقم صفحة)
        </div>

        {redirectWarning && (
          <div
            className="rounded-xl p-2.5 text-[12px] border text-right"
            style={{
              backgroundColor: colors.warningSoft,
              borderColor: colors.warning,
              color: colors.warning,
            }}
          >
            في الوضع الحالي: يُغلق الـ Modal فورًا ويطردك إلى شاشة المنتجات، فتضطر للرجوع 4 خطوات لإرسال الرسالة التالية!
          </div>
        )}

        {/* Quick filters (page-local only, no counts, broken "media" filter) */}
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: "all", label: "كل الرسائل" },
              { id: "ready", label: "جاهزة للمراجعة" },
              { id: "media", label: "ذات وسائط" },
              { id: "converted", label: "حوّلت إلى محتوى" },
            ] as const
          ).map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => setQuickFilter(option.id)}
              className="min-h-[34px] px-2.5 rounded-[10px] text-[12px] font-bold"
              style={{
                backgroundColor:
                  quickFilter === option.id ? colors.primary : colors.secondary,
                color:
                  quickFilter === option.id
                    ? colors.primaryForeground
                    : colors.mutedForeground,
              }}
            >
              {option.label}
            </button>
          ))}
        </div>

        {quickFilter === "media" && (
          <div
            className="text-[11.5px] px-2.5 py-1.5 rounded-lg border text-right"
            style={{
              backgroundColor: colors.destructiveSoft,
              borderColor: colors.destructive,
              color: colors.destructive,
            }}
          >
            خلل فعلي في الكود الحالي: فلتر «ذات وسائط» يعرض الرسائل النصية أيضًا!
          </div>
        )}

        {/* Cramped inner ScrollView (reproduces maxHeight: 430 in WhatsAppGroupMessagesModal.tsx) */}
        <div
          className="overflow-y-auto flex flex-col gap-2.5 pl-0.5 flex-1 min-h-0"
          style={{ maxHeight: 360 }}
        >
          {filtered.map((item) => {
            const hasExpired = item.media.some(
              (m) =>
                m.downloadStatus === "failed" &&
                m.failureReason === "WHATSAPP_MEDIA_EXPIRED_UPSTREAM",
            );
            const hasFailed = item.media.some(
              (m) =>
                m.downloadStatus === "failed" &&
                m.failureReason !== "WHATSAPP_MEDIA_EXPIRED_UPSTREAM",
            );

            return (
              <div
                key={item.id}
                className="rounded-[12px] p-2.5 flex flex-col gap-2"
                style={{
                  backgroundColor: colors.background,
                  border: `${hasExpired || hasFailed ? 2 : 1}px solid ${
                    hasExpired || hasFailed ? colors.destructive : colors.border
                  }`,
                }}
              >
                {/* Stacked vertical pills crowding the sender */}
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-col gap-1 shrink-0">
                    <OldPill
                      colors={colors}
                      label={
                        hasFailed
                          ? "فشل تحميل وسيط"
                          : hasExpired
                            ? "وسائط منتهية مستبعدة"
                            : item.postId
                              ? "تم التحويل إلى محتوى"
                              : item.associationSuggestion
                                ? "اقتراح تجميع يحتاج مراجعة"
                                : item.bundleKind === "album"
                                  ? "ألبوم واتساب مؤكد"
                                  : "رسالة منفردة"
                      }
                      tone={
                        hasFailed || hasExpired || item.associationSuggestion
                          ? "amber"
                          : item.postId
                            ? "green"
                            : "blue"
                      }
                    />
                    {item.extractionCoverage === "changed" && (
                      <OldPill
                        colors={colors}
                        label="تغيّرت المجموعة بعد التحليل"
                        tone="amber"
                      />
                    )}
                    {item.extractionCoverage === "current" && (
                      <OldPill
                        colors={colors}
                        label="حُلّلت المجموعة"
                        tone="green"
                      />
                    )}
                    {item.extractionJobStatus && (
                      <OldPill
                        colors={colors}
                        label="التحليل ينتظر الوسائط"
                        tone="amber"
                      />
                    )}
                    <OldPill
                      colors={colors}
                      label={
                        item.senderRole === "merchant"
                          ? "من التاجر"
                          : "إشارة من عميل"
                      }
                      tone={item.senderRole === "merchant" ? "blue" : "amber"}
                    />
                  </div>
                  <div className="flex-1 min-w-0 text-right">
                    <div
                      className="text-[13px] font-extrabold truncate"
                      style={{ color: colors.foreground }}
                    >
                      {item.senderName}
                    </div>
                    <div
                      className="text-[11.5px]"
                      style={{ color: colors.mutedForeground }}
                    >
                      {item.messageCount} رسالة · {item.media.length} وسيط
                    </div>
                  </div>
                </div>

                {/* Duplicated wifi-off warning */}
                {(hasExpired || hasFailed) && (
                  <div
                    className="flex items-center gap-2 rounded-[10px] p-2"
                    style={{ backgroundColor: colors.secondary }}
                  >
                    <WifiOff size={15} color={colors.destructive} className="shrink-0" />
                    <span
                      className="text-[11.5px] leading-snug"
                      style={{ color: colors.destructive }}
                    >
                      {hasExpired
                        ? "وسائط منتهية: 1. استخدم النص والوسائط المتاحة فقط."
                        : "فشل تحميل وسيط؛ أعد المحاولة قبل تحويل الرسالة."}
                    </span>
                  </div>
                )}

                <div
                  className="text-[13px] leading-relaxed whitespace-pre-line"
                  style={{ color: colors.foreground }}
                >
                  {item.text}
                </div>

                {/* Old suggestion without reason and hiding candidateText */}
                {item.associationSuggestion && (
                  <div className="flex flex-col gap-1.5">
                    <div className="text-[11.5px]" style={{ color: colors.primary }}>
                      اقتراحات ارتباط تحتاج مراجعة:
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {item.associationSuggestion.candidateMedia.map((cm) => (
                        <img
                          key={cm.id}
                          src={assetUrl(cm.url)}
                          alt=""
                          className="w-[68px] h-[68px] rounded-[8px] object-cover"
                        />
                      ))}
                    </div>
                    <div className="flex gap-2">
                      <span
                        className="border rounded-[10px] px-3 py-2 text-[11.5px]"
                        style={{ borderColor: colors.border, color: colors.primary }}
                      >
                        تأكيد الربط
                      </span>
                      <span
                        className="border rounded-[10px] px-3 py-2 text-[11.5px]"
                        style={{ borderColor: colors.border, color: colors.primary }}
                      >
                        رفض
                      </span>
                    </div>
                  </div>
                )}

                {/* Media thumbnails with 76x76 overflow issue on expired copy */}
                {item.media.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {item.media.map((m) =>
                      m.downloadStatus === "stored" &&
                      m.mediaType === "image" &&
                      m.url ? (
                        <img
                          key={m.id}
                          src={assetUrl(m.url)}
                          alt=""
                          className="w-[72px] h-[72px] rounded-[8px] object-cover"
                        />
                      ) : (
                        <div
                          key={m.id}
                          className="w-[72px] h-[72px] rounded-[8px] flex items-center justify-center p-1 text-center"
                          style={{ backgroundColor: colors.accent }}
                        >
                          <span
                            className="text-[11px] font-bold leading-tight"
                            style={{ color: colors.primary }}
                          >
                            {m.downloadStatus === "failed" &&
                            m.failureReason === "WHATSAPP_MEDIA_EXPIRED_UPSTREAM"
                              ? "انتهت صلاحية الوسيط لدى واتساب — الرسالة أقدم من نحو ثلاثة أسابيع، فلن ينجح تحميلها مجددًا."
                              : m.downloadStatus === "failed"
                                ? "فشل التحميل"
                                : m.downloadStatus === "pending"
                                  ? "جارٍ التحميل"
                                  : m.mediaType === "video"
                                    ? "فيديو"
                                    : m.mediaType === "document"
                                      ? "مستند"
                                      : m.mediaType}
                          </span>
                        </div>
                      ),
                    )}
                  </div>
                )}

                {item.postId && (
                  <div className="text-[11.5px]" style={{ color: colors.primary }}>
                    حالة المحتوى الناتج: {item.postStatus}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setRedirectWarning(true)}
                  className="min-h-[40px] border rounded-[12px] px-3 flex items-center justify-center gap-1.5 text-[12.5px] font-extrabold"
                  style={{ borderColor: colors.primary, color: colors.primary }}
                >
                  <FilePlus2 size={14} />
                  <span>إضافة إلى مراجعة المنتجات</span>
                </button>
              </div>
            );
          })}
        </div>

        {/* Reversed RTL pagination with no page counter */}
        <div className="flex gap-2">
          <div
            className="flex-1 min-h-[40px] border rounded-[12px] flex items-center justify-center text-[13px] font-extrabold"
            style={{ borderColor: colors.border, color: colors.foreground }}
          >
            الصفحة التالية
          </div>
          <div
            className="flex-1 min-h-[40px] border rounded-[12px] flex items-center justify-center text-[13px] font-extrabold"
            style={{
              borderColor: colors.border,
              backgroundColor: colors.disabled,
              color: colors.disabledForeground,
            }}
          >
            السابق
          </div>
        </div>

        <div className="flex justify-end">
          <div
            className="min-h-[38px] border rounded-[10px] px-3 flex items-center gap-1.5 text-[12.5px] font-bold"
            style={{ borderColor: colors.border, color: colors.primary }}
          >
            <RefreshCw size={14} />
            <span>تحديث الرسائل</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function OldPill({
  colors,
  label,
  tone,
}: {
  colors: MenaColors;
  label: string;
  tone: "green" | "amber" | "blue";
}) {
  const fg =
    tone === "green"
      ? colors.primary
      : tone === "amber"
        ? colors.warning
        : colors.blue;
  const bg = tone === "green" ? colors.accent : colors.secondary;
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold self-start"
      style={{ backgroundColor: bg, color: fg }}
    >
      <span
        className="w-1.5 h-1.5 rounded-full shrink-0"
        style={{ backgroundColor: fg }}
      />
      <span>{label}</span>
    </span>
  );
}
