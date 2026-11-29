import React, { useState } from "react";
import {
  AlertCircle,
  Bell,
  Check,
  ChevronDown,
  ChevronRight,
  Link2,
  MessageCircle,
  Plus,
  RefreshCw,
  Settings,
  User,
  X,
} from "lucide-react";
import type { MenaColors } from "./_menaflowGroupSyncData";

/**
 * Faithful reproduction of the broken react-native-web <Switch> in RTL dark/light mode
 * shown in Screenshot 1: detached Material teal thumb floating outside the track when ON,
 * and low-contrast thumb when OFF.
 */
function BrokenRnwSwitch({
  on,
  colors,
}: {
  on: boolean;
  colors: MenaColors;
}) {
  return (
    <div className="relative flex items-center h-6 w-[62px] justify-end">
      {on ? (
        <>
          {/* Detached thumb floating to the right of the track in RTL */}
          <span
            className="w-[18px] h-[18px] rounded-full shrink-0 ml-3 shadow"
            style={{ backgroundColor: "#0F8C6D" }}
          />
          <span
            className="w-9 h-[14px] rounded-full shrink-0"
            style={{ backgroundColor: colors.primary }}
          />
        </>
      ) : (
        <div
          className="relative w-9 h-[14px] rounded-full flex items-center"
          style={{ backgroundColor: "#2C3E4B" }}
        >
          <span
            className="w-[18px] h-[18px] rounded-full absolute -right-0.5"
            style={{ backgroundColor: colors.card }}
          />
        </div>
      )}
    </div>
  );
}

export function CurrentSourcesSyncComparison({
  colors,
  onOpenCurrentManage,
  onOpenCurrentMessages,
  onSwitchToProposed,
}: {
  colors: MenaColors;
  onOpenCurrentManage: () => void;
  onOpenCurrentMessages: () => void;
  onSwitchToProposed: () => void;
}) {
  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden relative">
      {/* Comparison Banner */}
      <div
        className="px-3 py-2 border-b flex items-center justify-between gap-2 shrink-0"
        style={{
          backgroundColor: colors.destructiveSoft,
          borderColor: colors.border,
        }}
      >
        <div className="min-w-0">
          <div
            className="text-[11.5px] font-extrabold"
            style={{ color: colors.destructive }}
          >
            الوضع الحالي — مصادر البيانات (المشاكل المرصودة)
          </div>
          <div
            className="text-[10.5px] truncate"
            style={{ color: colors.foreground }}
          >
            تكرار «آخر مزامنة»، كسر مفاتيح Switch، واختفاء سجل المجموعات أسفل الشاشة
          </div>
        </div>
        <button
          type="button"
          onClick={onSwitchToProposed}
          className="px-2.5 py-1 rounded-lg text-[11px] font-extrabold shrink-0 cursor-pointer"
          style={{
            backgroundColor: colors.primary,
            color: colors.primaryForeground,
          }}
        >
          شاهد المقترح
        </button>
      </div>

      {/* Exact Screenshot 1 reproduction */}
      <div className="flex-1 overflow-y-auto px-3 py-2.5 flex flex-col gap-3">
        {/* Old BrandHeader */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2">
            <div
              className="w-9 h-9 rounded-xl border flex items-center justify-center shrink-0"
              style={{
                backgroundColor: colors.accent,
                borderColor: colors.border,
                color: colors.primary,
              }}
            >
              <ChevronRight size={17} />
            </div>
            <div>
              <div
                className="text-[16px] font-extrabold"
                style={{ color: colors.foreground }}
              >
                مصادر البيانات
              </div>
              <div
                className="text-[11px] leading-snug"
                style={{ color: colors.mutedForeground }}
              >
                اربط واتساب لاستيراد رسائل المجموعات ومتابعة مزامنتها.
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <div
              className="w-8 h-8 rounded-xl flex items-center justify-center"
              style={{ color: colors.foreground }}
            >
              <Bell size={16} />
            </div>
            <div
              className="w-9 h-9 rounded-xl border flex items-center justify-center"
              style={{
                backgroundColor: colors.accent,
                borderColor: colors.border,
                color: colors.primary,
              }}
            >
              <User size={16} />
            </div>
          </div>
        </div>

        {/* Duplicate KPI Row #1 */}
        <div className="grid grid-cols-3 gap-2">
          <div
            className="rounded-[13px] border p-2.5 min-h-[82px] flex flex-col justify-between"
            style={{ backgroundColor: colors.card, borderColor: colors.border }}
          >
            <Link2 size={15} style={{ color: colors.primary }} />
            <div
              className="text-[16px] font-extrabold"
              style={{ color: colors.foreground }}
            >
              1
            </div>
            <div
              className="text-[11px]"
              style={{ color: colors.mutedForeground }}
            >
              متصل
            </div>
          </div>
          <div
            className="rounded-[13px] border p-2.5 min-h-[82px] flex flex-col justify-between"
            style={{ backgroundColor: colors.card, borderColor: colors.border }}
          >
            <AlertCircle size={15} style={{ color: colors.mutedForeground }} />
            <div
              className="text-[16px] font-extrabold"
              style={{ color: colors.foreground }}
            >
              0
            </div>
            <div
              className="text-[11px]"
              style={{ color: colors.mutedForeground }}
            >
              تحتاج تدخل
            </div>
          </div>
          <div
            className="rounded-[13px] border p-2.5 min-h-[82px] flex flex-col justify-between relative"
            style={{ backgroundColor: colors.card, borderColor: colors.destructive }}
          >
            <RefreshCw size={15} style={{ color: colors.primary }} />
            <div
              className="text-[11px] font-bold leading-tight"
              style={{ color: colors.foreground }}
            >
              <div>2026/11/27، 4:02</div>
              <div>ص</div>
            </div>
            <div
              className="text-[11px]"
              style={{ color: colors.mutedForeground }}
            >
              آخر مزامنة
            </div>
          </div>
        </div>

        {/* Sync Panel */}
        <div
          className="rounded-[18px] border p-3.5 flex flex-col gap-3"
          style={{ backgroundColor: colors.card, borderColor: colors.border }}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className="text-[15px] font-extrabold"
              style={{ color: colors.foreground }}
            >
              مزامنة المحتوى
            </span>
            <button
              type="button"
              onClick={onOpenCurrentManage}
              className="h-9 px-2.5 rounded-[10px] border flex items-center gap-1.5 text-[12px] font-extrabold cursor-pointer"
              style={{
                borderColor: colors.border,
                color: colors.primary,
              }}
            >
              <Settings size={13} />
              <span>إدارة المجموعات</span>
            </button>
          </div>

          {/* Duplicate KPI Row #2 ("آخر مزامنة" repeated again + single-person User icon!) */}
          <div className="grid grid-cols-3 gap-2">
            <div
              className="rounded-[13px] border p-2 min-h-[80px] flex flex-col justify-between"
              style={{ borderColor: colors.border }}
            >
              <User size={15} style={{ color: colors.primary }} />
              <div
                className="text-[16px] font-extrabold"
                style={{ color: colors.foreground }}
              >
                1
              </div>
              <div
                className="text-[10.5px]"
                style={{ color: colors.mutedForeground }}
              >
                مجموعات بسجل
              </div>
            </div>
            <div
              className="rounded-[13px] border p-2 min-h-[80px] flex flex-col justify-between"
              style={{ borderColor: colors.border }}
            >
              <MessageCircle size={15} style={{ color: colors.primary }} />
              <div
                className="text-[16px] font-extrabold"
                style={{ color: colors.foreground }}
              >
                181
              </div>
              <div
                className="text-[10.5px]"
                style={{ color: colors.mutedForeground }}
              >
                رسائل محفوظة
              </div>
            </div>
            <div
              className="rounded-[13px] border p-2 min-h-[80px] flex flex-col justify-between"
              style={{ borderColor: colors.destructive }}
            >
              <RefreshCw size={15} style={{ color: colors.primary }} />
              <div
                className="text-[11px] font-bold leading-tight"
                style={{ color: colors.foreground }}
              >
                <div>،2026/11/27</div>
                <div>4:02 ص</div>
              </div>
              <div
                className="text-[10.5px]"
                style={{ color: colors.mutedForeground }}
              >
                آخر مزامنة
              </div>
            </div>
          </div>

          {/* Permanently expanded 4 broken RNW Switches */}
          <div>
            <div
              className="text-[12px] font-extrabold mb-1 flex items-center justify-between"
              style={{ color: colors.mutedForeground }}
            >
              <span>خيارات الاستيراد</span>
              <span
                className="text-[10px] px-1.5 py-0.5 rounded font-bold"
                style={{
                  backgroundColor: colors.destructiveSoft,
                  color: colors.destructive,
                }}
              >
                خلل RTL في Switch
              </span>
            </div>
            {[
              { label: "المزامنة التلقائية", on: true },
              { label: "مزامنة الرسائل", on: true },
              { label: "مزامنة الصور", on: true },
              { label: "مزامنة الفيديوهات", on: false },
            ].map((row) => (
              <div
                key={row.label}
                className="min-h-[46px] border-b flex items-center justify-between gap-2"
                style={{ borderColor: colors.border }}
              >
                <span
                  className="text-[13px] font-bold"
                  style={{ color: colors.foreground }}
                >
                  {row.label}
                </span>
                <BrokenRnwSwitch on={row.on} colors={colors} />
              </div>
            ))}
          </div>

          {/* History accordion */}
          <div
            className="border-b pb-2.5 flex items-center justify-between gap-2"
            style={{ borderColor: colors.border }}
          >
            <div>
              <div
                className="text-[13px] font-bold"
                style={{ color: colors.foreground }}
              >
                استيراد السجل السابق
              </div>
              <div
                className="text-[11.5px]"
                style={{ color: colors.mutedForeground }}
              >
                متوقف — تُزامَن الرسائل الجديدة فقط.
              </div>
            </div>
            <ChevronDown size={16} style={{ color: colors.mutedForeground }} />
          </div>

          {/* Full width Sync button */}
          <div
            className="h-10 rounded-xl flex items-center justify-center gap-1.5 text-[13px] font-extrabold"
            style={{
              backgroundColor: colors.primary,
              color: colors.primaryForeground,
            }}
          >
            <RefreshCw size={14} />
            <span>مزامنة الآن</span>
          </div>

          {/* Groups list pushed all the way to the bottom */}
          <div className="flex flex-col gap-1.5 pt-1">
            <div
              className="text-[12px] font-extrabold"
              style={{ color: colors.mutedForeground }}
            >
              سجل المجموعات (مدفوع لأسفل الشاشة)
            </div>
            <button
              type="button"
              onClick={onOpenCurrentMessages}
              className="rounded-xl border p-2.5 text-right flex items-center justify-between gap-2 cursor-pointer"
              style={{ borderColor: colors.border }}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="text-[12.5px] font-extrabold truncate"
                    style={{ color: colors.foreground }}
                  >
                    متجر تك ستور للتسويق
                  </span>
                  <span
                    className="px-2 py-0.5 rounded-full text-[10.5px] font-bold shrink-0"
                    style={{
                      backgroundColor: colors.accent,
                      color: colors.accentForeground,
                    }}
                  >
                    • اكتملت المزامنة
                  </span>
                </div>
                <div
                  className="text-[11px] mt-1"
                  style={{ color: colors.mutedForeground }}
                >
                  المحفوظة: 181 • آخر مزامنة: 2026/11/27، 4:02 ص
                </div>
              </div>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Faithful reproduction of the current TWO-MODAL flow:
 * Modal A = Screenshot 3 (WhatsAppSetupModal — clipped group name, 6-line disclaimer, 2 green buttons, Step 2/3)
 * Modal B = Screenshot 2 (WhatsAppGroupPickerModal — hardcoded checked Select All, wasted top half, 2.5 visible rows)
 */
export function CurrentManageGroupsComparison({
  colors,
  onSwitchToProposed,
}: {
  colors: MenaColors;
  onSwitchToProposed: () => void;
}) {
  const [subModal, setSubModal] = useState<"setup" | "picker">("setup");

  return (
    <div className="flex-1 flex flex-col min-h-0 relative overflow-hidden">
      {/* Comparison Banner */}
      <div
        className="px-3 py-2 border-b flex items-center justify-between gap-2 shrink-0"
        style={{
          backgroundColor: colors.destructiveSoft,
          borderColor: colors.border,
        }}
      >
        <div className="min-w-0">
          <div
            className="text-[11.5px] font-extrabold"
            style={{ color: colors.destructive }}
          >
            الوضع الحالي — نافذتان متداخلتان (Modal داخل Modal)
          </div>
          <div
            className="text-[10.5px] truncate"
            style={{ color: colors.foreground }}
          >
            {subModal === "setup"
              ? "اسم المجموعة مقصوص + تحذير 6 أسطر + زرّان أخضران متنافسان"
              : "مربع «تحديد الكل» مُحدَّد دائمًا + شارة مكررة + مجموعتان فقط ظاهرتان"}
          </div>
        </div>
        <button
          type="button"
          onClick={onSwitchToProposed}
          className="px-2.5 py-1 rounded-lg text-[11px] font-extrabold shrink-0 cursor-pointer"
          style={{
            backgroundColor: colors.primary,
            color: colors.primaryForeground,
          }}
        >
          شاهد المقترح
        </button>
      </div>

      {/* Quick switch between Old Modal 1 & Old Modal 2 */}
      <div
        className="px-3 py-1.5 border-b flex items-center gap-1.5 shrink-0"
        style={{ backgroundColor: colors.card, borderColor: colors.border }}
      >
        <button
          type="button"
          onClick={() => setSubModal("setup")}
          className="flex-1 py-1 rounded-lg text-[11px] font-extrabold border cursor-pointer"
          style={{
            backgroundColor:
              subModal === "setup" ? colors.secondary : "transparent",
            borderColor:
              subModal === "setup" ? colors.destructive : colors.border,
            color:
              subModal === "setup" ? colors.foreground : colors.mutedForeground,
          }}
        >
          نافذة 1: إكمال الإعداد
        </button>
        <button
          type="button"
          onClick={() => setSubModal("picker")}
          className="flex-1 py-1 rounded-lg text-[11px] font-extrabold border cursor-pointer"
          style={{
            backgroundColor:
              subModal === "picker" ? colors.secondary : "transparent",
            borderColor:
              subModal === "picker" ? colors.destructive : colors.border,
            color:
              subModal === "picker"
                ? colors.foreground
                : colors.mutedForeground,
          }}
        >
          نافذة 2: اختيار المجموعات
        </button>
      </div>

      {/* Dimmed Overlay + Centered Dialog (just like Screenshots 2 & 3!) */}
      <div
        className="flex-1 flex items-center justify-center p-4 overflow-y-auto"
        style={{ backgroundColor: colors.overlay }}
      >
        {subModal === "setup" ? (
          /* Exact Screenshot 3 reproduction */
          <div
            className="w-full rounded-[20px] border p-4 flex flex-col gap-2.5 shadow-xl"
            style={{ backgroundColor: colors.card, borderColor: colors.border }}
          >
            {/* Misleading hardcoded onboarding step badge */}
            <div>
              <span
                className="inline-flex px-2.5 py-1 rounded-full text-[11px] font-extrabold"
                style={{
                  backgroundColor: colors.accent,
                  color: colors.accentForeground,
                }}
              >
                الخطوة 2 من 3 · اختيار المجموعات
              </span>
            </div>

            <div
              className="text-[17px] font-extrabold"
              style={{ color: colors.foreground }}
            >
              إكمال إعداد واتساب
            </div>
            <div
              className="text-[12.5px] leading-snug"
              style={{ color: colors.mutedForeground }}
            >
              اختر مجموعات واتساب التي تريد ربطها بحسابك. قد تمنع إعدادات بعض
              المجموعات إرسال الرسائل.
            </div>

            <div
              className="text-[13.5px] font-extrabold"
              style={{ color: colors.foreground }}
            >
              مصدر البيانات والنشر
            </div>
            <div
              className="text-[12px]"
              style={{ color: colors.mutedForeground }}
            >
              مصادر البيانات المحددة
            </div>

            {/* Clipped maxHeight: 220 container hiding group.name + top border! */}
            <div className="max-h-[195px] overflow-hidden relative">
              <div
                className="rounded-xl border p-2.5 flex items-center gap-2 -mt-7"
                style={{ borderColor: colors.border }}
              >
                <div className="w-8 h-8 flex items-center justify-center shrink-0">
                  <X size={15} style={{ color: colors.destructive }} />
                </div>
                <div className="flex-1 flex flex-col gap-1.5 items-start">
                  <div
                    className="text-[13px] font-bold"
                    style={{ color: colors.foreground }}
                  >
                    متجر تك ستور للتسويق
                  </div>
                  <span
                    className="inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-bold"
                    style={{
                      backgroundColor: colors.accent,
                      color: colors.accentForeground,
                    }}
                  >
                    • النشر متاح (آخر تحقق)
                  </span>
                  <div
                    className="text-[12px] font-bold"
                    style={{ color: colors.primary }}
                  >
                    التحليل التلقائي: متوقف (يدوي)
                  </div>
                  <div
                    className="text-[11.5px] leading-relaxed"
                    style={{ color: colors.mutedForeground }}
                  >
                    قد يستهلك التحليل التلقائي رصيد الذكاء الاصطناعي. إيقافه يمنع
                    دورات الجدولة الجديدة بعد الحفظ، لكنه لا يلغي الطلبات
                    المجدولة أو الجارية أو التي بدأت جدولتُها قبل الحفظ.
                  </div>
                </div>
              </div>
              <span
                className="absolute top-1 left-2 text-[9.5px] px-1.5 py-0.5 rounded font-bold"
                style={{
                  backgroundColor: colors.destructiveSoft,
                  color: colors.destructive,
                }}
              >
                الاسم مقصوص بسبب maxHeight
              </span>
            </div>

            {/* Competing Primary Green Button #1 */}
            <button
              type="button"
              onClick={() => setSubModal("picker")}
              className="h-10 rounded-xl text-[13px] font-extrabold flex items-center justify-center gap-1.5 cursor-pointer"
              style={{
                backgroundColor: colors.primary,
                color: colors.primaryForeground,
              }}
            >
              <Plus size={15} />
              <span>اختر مصدر البيانات</span>
            </button>

            {/* Competing Primary Green Button #2 (wraps to 2 lines!) */}
            <div className="flex items-center gap-2">
              <div
                className="flex-1 min-h-[42px] rounded-xl border flex items-center justify-center text-[13px] font-extrabold"
                style={{
                  borderColor: colors.border,
                  color: colors.foreground,
                }}
              >
                إغلاق
              </div>
              <div
                className="flex-1 min-h-[42px] rounded-xl px-2 py-1 flex items-center justify-center text-center text-[12.5px] font-extrabold leading-tight"
                style={{
                  backgroundColor: colors.primary,
                  color: colors.primaryForeground,
                }}
              >
                حفظ إعدادات
                <br />
                واتساب
              </div>
            </div>
          </div>
        ) : (
          /* Exact Screenshot 2 reproduction */
          <div
            className="w-full rounded-[20px] border p-4 flex flex-col gap-2.5 shadow-xl max-h-[540px]"
            style={{ backgroundColor: colors.card, borderColor: colors.border }}
          >
            <div
              className="text-[17px] font-extrabold"
              style={{ color: colors.foreground }}
            >
              اختيار مجموعات واتساب
            </div>
            <div
              className="text-[12.5px]"
              style={{ color: colors.mutedForeground }}
            >
              مجموعات الإعلانات المرتبطة بحساب واتساب.
            </div>

            {/* Wasted multi-row header pills + wrapped Refresh button */}
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="px-2.5 py-1 rounded-full text-[11px] font-bold"
                style={{
                  backgroundColor: colors.secondary,
                  color: colors.foreground,
                }}
              >
                • 35 مجموعة
              </span>
              <span
                className="px-2.5 py-1 rounded-full text-[11px] font-bold"
                style={{
                  backgroundColor: colors.blueSoft,
                  color: colors.blue,
                }}
              >
                • 1 محددة
              </span>
              <div
                className="h-9 px-3 rounded-[10px] border flex items-center gap-1.5 text-[12px] font-bold"
                style={{ borderColor: colors.border, color: colors.primary }}
              >
                <RefreshCw size={13} />
                <span>تحديث المجموعات</span>
              </div>
            </div>

            {/* Search */}
            <div
              className="h-10 rounded-xl border px-3 flex items-center text-[12.5px]"
              style={{
                backgroundColor: colors.background,
                borderColor: colors.border,
                color: colors.mutedForeground,
              }}
            >
              ابحث باسم المجموعة
            </div>

            {/* Hardcoded ALWAYS-CHECKED Select All bug! */}
            <div
              className="rounded-xl border px-3 py-2 flex items-center justify-between gap-2"
              style={{ borderColor: colors.destructive }}
            >
              <div className="flex items-center gap-2">
                <span
                  className="w-[18px] h-[18px] rounded-[5px] border flex items-center justify-center"
                  style={{
                    borderColor: colors.primary,
                    backgroundColor: colors.accent,
                  }}
                >
                  <Check size={12} style={{ color: colors.primary }} />
                </span>
                <span
                  className="text-[12.5px] font-bold"
                  style={{ color: colors.foreground }}
                >
                  تحديد جميع المجموعات
                </span>
              </div>
              <span
                className="text-[9.5px] px-1.5 py-0.5 rounded font-bold shrink-0"
                style={{
                  backgroundColor: colors.destructiveSoft,
                  color: colors.destructive,
                }}
              >
                ✓ ثابتة بالخطأ
              </span>
            </div>

            {/* Cramped list showing only ~2.5 items with repetitive "مجموعة إعلانات" pill */}
            <div className="max-h-[175px] overflow-y-auto flex flex-col gap-2">
              {[
                "أحمد نجم للتجارة لماركات الاحذي...",
                "محلات الشجاع التجاري — ملابس...",
                "ملابس جملة سعر الكرتون 8",
                "متجر تك ستور للتسويق",
              ].map((name) => (
                <div
                  key={name}
                  className="rounded-xl border p-2.5 flex items-center gap-2.5"
                  style={{ borderColor: colors.border }}
                >
                  <span
                    className="w-[18px] h-[18px] rounded-[5px] border shrink-0"
                    style={{
                      borderColor: colors.border,
                      backgroundColor: colors.card,
                    }}
                  />
                  <div
                    className="w-8 h-8 rounded-full flex items-center justify-center shrink-0"
                    style={{
                      backgroundColor: colors.accent,
                      color: colors.primary,
                    }}
                  >
                    <User size={14} />
                  </div>
                  <div className="min-w-0 flex-1 flex flex-col items-start gap-1">
                    <span
                      className="text-[12.5px] font-bold truncate max-w-full"
                      style={{ color: colors.foreground }}
                    >
                      {name}
                    </span>
                    <span
                      className="px-2 py-0.5 rounded-full text-[10.5px] font-bold"
                      style={{
                        backgroundColor: colors.blueSoft,
                        color: colors.blue,
                      }}
                    >
                      • مجموعة إعلانات
                    </span>
                  </div>
                </div>
              ))}
            </div>

            {/* Actions */}
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setSubModal("setup")}
                className="flex-1 h-10 rounded-xl border text-[13px] font-extrabold cursor-pointer"
                style={{
                  borderColor: colors.border,
                  color: colors.foreground,
                }}
              >
                إلغاء
              </button>
              <button
                type="button"
                onClick={() => setSubModal("setup")}
                className="flex-1 h-10 rounded-xl text-[13px] font-extrabold cursor-pointer"
                style={{
                  backgroundColor: colors.primary,
                  color: colors.primaryForeground,
                }}
              >
                تأكيد الاختيار
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
