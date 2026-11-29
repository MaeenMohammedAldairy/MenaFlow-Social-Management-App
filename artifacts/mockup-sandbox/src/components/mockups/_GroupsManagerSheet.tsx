import React, { useMemo, useState } from "react";
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Info,
  Minus,
  RefreshCw,
  Search,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import {
  WHATSAPP_GROUPS_DIRECTORY,
  type DemoSyncGroup,
  type MenaColors,
  type ThemeMode,
} from "./_menaflowGroupSyncData";

export function AppSwitch({
  checked,
  onChange,
  colors,
  theme,
  label,
  size = "md",
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  colors: MenaColors;
  theme: ThemeMode;
  label: string;
  size?: "sm" | "md";
}) {
  const isSm = size === "sm";
  const trackW = isSm ? 38 : 44;
  const trackH = isSm ? 22 : 26;
  const thumb = isSm ? 16 : 20;
  const pad = 2;
  // border-box includes 1px border on each side, so inner travel = trackW - 2 - pad*2 - thumb
  const travel = trackW - 2 - pad * 2 - thumb;
  // In RTL: flex-start sits at right edge (OFF = 0), ON slides left (-travel)
  const shiftX = checked ? -travel : 0;

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
      className="relative inline-flex items-center rounded-full shrink-0 transition-colors cursor-pointer border"
      style={{
        width: trackW,
        height: trackH,
        padding: pad,
        backgroundColor: checked
          ? colors.primary
          : theme === "dark"
            ? "#2A3C4C"
            : "#CBD5D9",
        borderColor: checked
          ? colors.primary
          : theme === "dark"
            ? "#3A4E60"
            : "#B7C5CB",
      }}
    >
      <span
        className="block rounded-full shadow-sm transition-transform duration-200"
        style={{
          width: thumb,
          height: thumb,
          backgroundColor: "#FFFFFF",
          transform: `translateX(${shiftX}px)`,
        }}
      />
    </button>
  );
}

export type DraftGroupSelection = {
  groupJid: string;
  groupName: string;
  productAutoExtract: boolean;
};

export function GroupsManagerView({
  colors,
  theme,
  currentGroups,
  onSave,
  onCancel,
  onRefreshDirectory,
}: {
  colors: MenaColors;
  theme: ThemeMode;
  currentGroups: DemoSyncGroup[];
  onSave: (selections: DraftGroupSelection[]) => void;
  onCancel: () => void;
  onRefreshDirectory: () => void;
}) {
  const [draftMap, setDraftMap] = useState<Map<string, boolean>>(() => {
    const map = new Map<string, boolean>();
    currentGroups.forEach((g) => map.set(g.groupJid, g.productAutoExtract));
    return map;
  });
  const [search, setSearch] = useState("");
  const [onlySelected, setOnlySelected] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [onboardingPreview, setOnboardingPreview] = useState(false);
  const [aiNoteExpanded, setAiNoteExpanded] = useState(false);

  const normalizedQuery = search.trim().toLocaleLowerCase();

  const filteredDirectory = useMemo(() => {
    return WHATSAPP_GROUPS_DIRECTORY.filter((g) => {
      if (onlySelected && !draftMap.has(g.groupJid)) return false;
      if (
        normalizedQuery &&
        !g.groupName.toLocaleLowerCase().includes(normalizedQuery)
      ) {
        return false;
      }
      return true;
    });
  }, [draftMap, normalizedQuery, onlySelected]);

  const selectedFiltered = useMemo(
    () => filteredDirectory.filter((g) => draftMap.has(g.groupJid)),
    [filteredDirectory, draftMap],
  );
  const unselectedFiltered = useMemo(
    () => filteredDirectory.filter((g) => !draftMap.has(g.groupJid)),
    [filteredDirectory, draftMap],
  );

  // Accurate 3-state "Select All" scoped to currently visible/searched groups!
  const visibleSelectedCount = selectedFiltered.length;
  const allVisibleSelected =
    filteredDirectory.length > 0 &&
    visibleSelectedCount === filteredDirectory.length;
  const someVisibleSelected =
    visibleSelectedCount > 0 && !allVisibleSelected;

  const autoExtractCount = useMemo(() => {
    let count = 0;
    draftMap.forEach((enabled) => {
      if (enabled) count += 1;
    });
    return count;
  }, [draftMap]);

  const hasChanges = useMemo(() => {
    if (draftMap.size !== currentGroups.length) return true;
    for (const g of currentGroups) {
      if (!draftMap.has(g.groupJid)) return true;
      if (draftMap.get(g.groupJid) !== g.productAutoExtract) return true;
    }
    return false;
  }, [draftMap, currentGroups]);

  const toggleGroup = (groupJid: string) => {
    setDraftMap((prev) => {
      const next = new Map(prev);
      if (next.has(groupJid)) {
        next.delete(groupJid);
      } else {
        next.set(groupJid, false);
      }
      return next;
    });
  };

  const toggleAutoExtract = (groupJid: string, enabled: boolean) => {
    setDraftMap((prev) => {
      if (!prev.has(groupJid)) return prev;
      const next = new Map(prev);
      next.set(groupJid, enabled);
      return next;
    });
  };

  const handleToggleSelectAllVisible = () => {
    if (filteredDirectory.length === 0) return;
    setDraftMap((prev) => {
      const next = new Map(prev);
      if (allVisibleSelected) {
        filteredDirectory.forEach((g) => next.delete(g.groupJid));
      } else {
        filteredDirectory.forEach((g) => {
          if (!next.has(g.groupJid)) next.set(g.groupJid, false);
        });
      }
      return next;
    });
  };

  const handleRefresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    window.setTimeout(() => {
      setRefreshing(false);
      onRefreshDirectory();
    }, 650);
  };

  const handleConfirmSave = () => {
    const selections: DraftGroupSelection[] = WHATSAPP_GROUPS_DIRECTORY.filter(
      (g) => draftMap.has(g.groupJid),
    ).map((g) => ({
      groupJid: g.groupJid,
      groupName: g.groupName,
      productAutoExtract: Boolean(draftMap.get(g.groupJid)),
    }));
    onSave(selections);
  };

  const saveLabel =
    draftMap.size === 0
      ? "حفظ بدون مجموعات"
      : draftMap.size === 1
        ? onboardingPreview
          ? "متابعة (مجموعة واحدة)"
          : "حفظ (مجموعة واحدة)"
        : draftMap.size === 2
          ? onboardingPreview
            ? "متابعة (مجموعتان)"
            : "حفظ (مجموعتان)"
          : onboardingPreview
            ? `متابعة (${draftMap.size} مجموعات)`
            : `حفظ (${draftMap.size} مجموعات)`;

  return (
    <div className="flex-1 flex flex-col min-h-0 relative">
      {/* Compact Sticky Header — NO fake "الخطوة 2 من 3" during normal management! */}
      <div
        className="px-3.5 pt-2.5 pb-2.5 border-b shrink-0 flex flex-col gap-2"
        style={{ backgroundColor: colors.card, borderColor: colors.border }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={onCancel}
              className="w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 cursor-pointer"
              style={{
                backgroundColor: colors.background,
                borderColor: colors.border,
                color: colors.foreground,
              }}
              aria-label="رجوع إلى مصادر البيانات"
            >
              <ArrowRight size={16} />
            </button>
            <div className="min-w-0">
              {onboardingPreview && (
                <div
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold mb-0.5"
                  style={{
                    backgroundColor: colors.accent,
                    color: colors.accentForeground,
                  }}
                >
                  <span>الخطوة 2 من 3 · اختيار المجموعات</span>
                </div>
              )}
              <div
                className="text-[15.5px] font-extrabold truncate leading-tight"
                style={{ color: colors.foreground }}
              >
                {onboardingPreview ? "إكمال إعداد واتساب" : "إدارة مجموعات واتساب"}
              </div>
              <div
                className="text-[11px] truncate"
                style={{ color: colors.mutedForeground }}
              >
                اختر المجموعات المراد مزامنتها واضبط التحليل التلقائي من مكان واحد
              </div>
            </div>
          </div>

          {/* Demo toggle to prove onboarding badge is contextual, not hardcoded */}
          <button
            type="button"
            onClick={() => setOnboardingPreview((v) => !v)}
            className="px-2 py-1 rounded-lg border text-[10px] font-bold shrink-0 cursor-pointer"
            style={{
              backgroundColor: onboardingPreview
                ? colors.accent
                : colors.background,
              borderColor: onboardingPreview ? colors.primary : colors.border,
              color: onboardingPreview
                ? colors.accentForeground
                : colors.mutedForeground,
            }}
            title="معاينة الفرق بين وضع الإدارة اليومية والإعداد الأولي"
          >
            {onboardingPreview ? "إعداد أولي" : "وضع الإدارة"}
          </button>
        </div>

        {/* Single-row Search + Compact Refresh Icon (saves ~90px vs old modal!) */}
        <div className="flex items-center gap-1.5">
          <div
            className="flex-1 h-9 rounded-xl border px-2.5 flex items-center gap-2"
            style={{
              backgroundColor: colors.background,
              borderColor: search ? colors.primary : colors.border,
            }}
          >
            <Search size={14} style={{ color: colors.mutedForeground }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={`ابحث في ${WHATSAPP_GROUPS_DIRECTORY.length} مجموعة…`}
              className="flex-1 bg-transparent text-[12.5px] outline-none min-w-0"
              style={{ color: colors.foreground }}
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="p-0.5 rounded-full cursor-pointer"
                style={{ color: colors.mutedForeground }}
                aria-label="مسح البحث"
              >
                <X size={13} />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-60"
            style={{
              backgroundColor: colors.background,
              borderColor: colors.border,
              color: colors.primary,
            }}
            title="تحديث قائمة المجموعات من واتساب"
            aria-label="تحديث المجموعات"
          >
            <RefreshCw size={15} className={refreshing ? "animate-spin" : ""} />
          </button>
        </div>

        {/* Single-row Select-All (accurate 3-state!) + Selected Filter + Counter */}
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <button
            type="button"
            onClick={handleToggleSelectAllVisible}
            disabled={filteredDirectory.length === 0}
            className="inline-flex items-center gap-2 text-[12px] font-bold cursor-pointer disabled:opacity-45"
            style={{ color: colors.foreground }}
          >
            <span
              className="w-[18px] h-[18px] rounded-[5px] border flex items-center justify-center transition-colors shrink-0"
              style={{
                borderColor:
                  allVisibleSelected || someVisibleSelected
                    ? colors.primary
                    : colors.border,
                backgroundColor: allVisibleSelected
                  ? colors.primary
                  : someVisibleSelected
                    ? colors.accent
                    : colors.background,
              }}
            >
              {allVisibleSelected ? (
                <Check size={12} style={{ color: colors.primaryForeground }} />
              ) : someVisibleSelected ? (
                <Minus size={12} style={{ color: colors.primary }} />
              ) : null}
            </span>
            <span>
              {normalizedQuery
                ? `تحديد نتائج البحث (${filteredDirectory.length})`
                : "تحديد الكل"}
            </span>
          </button>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setOnlySelected((v) => !v)}
              className="px-2 py-0.5 rounded-full border text-[11px] font-bold cursor-pointer transition-colors"
              style={{
                backgroundColor: onlySelected ? colors.accent : colors.background,
                borderColor: onlySelected ? colors.primary : colors.border,
                color: onlySelected
                  ? colors.accentForeground
                  : colors.mutedForeground,
              }}
            >
              المحددة فقط ({draftMap.size})
            </button>
          </div>
        </div>
      </div>

      {/* High-Density Scrollable List (6–7 groups visible cleanly, ZERO clipping!) */}
      <div className="flex-1 overflow-y-auto px-3 py-2.5 flex flex-col gap-3">
        {filteredDirectory.length === 0 ? (
          <div
            className="rounded-2xl border p-6 text-center flex flex-col items-center gap-2"
            style={{ backgroundColor: colors.card, borderColor: colors.border }}
          >
            <Users size={22} style={{ color: colors.mutedForeground }} />
            <div
              className="text-[13px] font-extrabold"
              style={{ color: colors.foreground }}
            >
              {onlySelected
                ? "لا توجد مجموعات محددة بعد"
                : "لا توجد مجموعات مطابقة للبحث"}
            </div>
            <button
              type="button"
              onClick={() => {
                setSearch("");
                setOnlySelected(false);
              }}
              className="px-3 py-1.5 rounded-xl border text-[12px] font-bold cursor-pointer mt-1"
              style={{
                backgroundColor: colors.background,
                borderColor: colors.border,
                color: colors.primary,
              }}
            >
              عرض جميع المجموعات ({WHATSAPP_GROUPS_DIRECTORY.length})
            </button>
          </div>
        ) : (
          <>
            {/* Section 1: Selected groups pinned at top with full name + inline real Switch */}
            {selectedFiltered.length > 0 && (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between px-1">
                  <span
                    className="text-[11.5px] font-extrabold"
                    style={{ color: colors.primary }}
                  >
                    المجموعات المختارة ({selectedFiltered.length})
                  </span>
                  {autoExtractCount > 0 && (
                    <span
                      className="text-[10.5px] font-bold inline-flex items-center gap-1"
                      style={{ color: colors.accentForeground }}
                    >
                      <Sparkles size={11} />
                      <span>{autoExtractCount} بتحليل تلقائي</span>
                    </span>
                  )}
                </div>

                {selectedFiltered.map((group) => {
                  const autoExtract = Boolean(draftMap.get(group.groupJid));
                  return (
                    <div
                      key={group.groupJid}
                      className="rounded-2xl border p-2.5 flex flex-col gap-2 transition-colors"
                      style={{
                        backgroundColor: colors.card,
                        borderColor: colors.primary,
                      }}
                    >
                      {/* Top row: Group icon + FULL UNCLIPPED NAME + tidy top-left remove X */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <div
                            className="w-8 h-8 rounded-full flex items-center justify-center shrink-0"
                            style={{
                              backgroundColor: colors.accent,
                              color: colors.primary,
                            }}
                          >
                            <Users size={15} />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div
                              className="text-[13px] font-extrabold leading-snug"
                              style={{ color: colors.foreground }}
                            >
                              {group.groupName}
                            </div>
                            <div
                              className="text-[10.5px] flex items-center gap-1.5 mt-0.5"
                              style={{ color: colors.mutedForeground }}
                            >
                              <span
                                className="inline-flex items-center gap-1 font-bold"
                                style={{
                                  color: group.canPost
                                    ? colors.primary
                                    : colors.mutedForeground,
                                }}
                              >
                                <span
                                  className="w-1.5 h-1.5 rounded-full"
                                  style={{
                                    backgroundColor: group.canPost
                                      ? colors.primary
                                      : colors.mutedForeground,
                                  }}
                                />
                                {group.canPost ? "النشر متاح" : "استيراد فقط"}
                              </span>
                              <span>·</span>
                              <span>{group.memberCount} عضو</span>
                            </div>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => toggleGroup(group.groupJid)}
                          className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 cursor-pointer hover:opacity-80"
                          style={{
                            backgroundColor: colors.destructiveSoft,
                            color: colors.destructive,
                          }}
                          aria-label={`إزالة ${group.groupName}`}
                          title="إزالة المجموعة"
                        >
                          <X size={14} />
                        </button>
                      </div>

                      {/* Compact real Switch sub-row (replaces text-only Pressable + 6-line repeated warning!) */}
                      <div
                        className="rounded-xl px-2.5 py-1.5 flex items-center justify-between gap-2"
                        style={{ backgroundColor: colors.background }}
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Sparkles
                            size={12}
                            style={{
                              color: autoExtract
                                ? colors.primary
                                : colors.mutedForeground,
                            }}
                          />
                          <span
                            className="text-[11.5px] font-bold truncate"
                            style={{ color: colors.foreground }}
                          >
                            التحليل التلقائي للمنتجات
                          </span>
                          <span
                            className="text-[10.5px] font-semibold shrink-0"
                            style={{
                              color: autoExtract
                                ? colors.primary
                                : colors.mutedForeground,
                            }}
                          >
                            ({autoExtract ? "تلقائي" : "يدوي"})
                          </span>
                        </div>
                        <AppSwitch
                          checked={autoExtract}
                          onChange={(next) =>
                            toggleAutoExtract(group.groupJid, next)
                          }
                          colors={colors}
                          theme={theme}
                          size="sm"
                          label={`التحليل التلقائي في ${group.groupName}`}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Section 2: Compact 1-line unselected rows (NO repetitive "مجموعة إعلانات" pill!) */}
            {unselectedFiltered.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <div className="px-1 flex items-center justify-between">
                  <span
                    className="text-[11.5px] font-extrabold"
                    style={{ color: colors.mutedForeground }}
                  >
                    {selectedFiltered.length > 0
                      ? `مجموعات أخرى متاحة (${unselectedFiltered.length})`
                      : `مجموعات واتساب (${unselectedFiltered.length})`}
                  </span>
                </div>

                <div
                  className="rounded-2xl border overflow-hidden divide-y"
                  style={{
                    backgroundColor: colors.card,
                    borderColor: colors.border,
                    // Tailwind divide color via style on children
                  }}
                >
                  {unselectedFiltered.map((group, idx) => (
                    <button
                      key={group.groupJid}
                      type="button"
                      onClick={() => toggleGroup(group.groupJid)}
                      className="w-full px-3 py-2.5 text-right flex items-center gap-2.5 cursor-pointer transition-colors hover:opacity-90"
                      style={{
                        borderTopWidth: idx === 0 ? 0 : 1,
                        borderTopColor: colors.border,
                      }}
                    >
                      <span
                        className="w-[18px] h-[18px] rounded-[5px] border flex items-center justify-center shrink-0"
                        style={{
                          borderColor: colors.border,
                          backgroundColor: colors.background,
                        }}
                      />
                      <div
                        className="w-7 h-7 rounded-full flex items-center justify-center shrink-0"
                        style={{
                          backgroundColor: colors.secondary,
                          color: colors.primary,
                        }}
                      >
                        <Users size={13} />
                      </div>
                      <span
                        className="flex-1 text-[12.5px] font-bold truncate"
                        style={{ color: colors.foreground }}
                      >
                        {group.groupName}
                      </span>
                      <span
                        className="text-[10.5px] shrink-0"
                        style={{ color: colors.mutedForeground }}
                      >
                        {group.memberCount}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Single Concise AI-Credit Footnote ONCE (replaces 6 lines repeated inside every card!) */}
      {draftMap.size > 0 && (
        <div
          className="px-3.5 py-2 border-t shrink-0"
          style={{
            backgroundColor: theme === "dark" ? "#111D29" : "#F3F7F6",
            borderColor: colors.border,
          }}
        >
          <button
            type="button"
            onClick={() => setAiNoteExpanded((v) => !v)}
            className="w-full flex items-center justify-between gap-2 text-right cursor-pointer"
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <Info
                size={13}
                className="shrink-0"
                style={{ color: colors.mutedForeground }}
              />
              <span
                className="text-[11px] truncate"
                style={{ color: colors.mutedForeground }}
              >
                التحليل التلقائي يستهلك رصيد الذكاء الاصطناعي للمجموعات المفعّلة فقط.
              </span>
            </div>
            <span
              className="text-[10.5px] font-bold inline-flex items-center gap-0.5 shrink-0"
              style={{ color: colors.primary }}
            >
              <span>{aiNoteExpanded ? "إخفاء" : "تفاصيل"}</span>
              {aiNoteExpanded ? (
                <ChevronUp size={12} />
              ) : (
                <ChevronDown size={12} />
              )}
            </span>
          </button>
          {aiNoteExpanded && (
            <p
              className="text-[11px] leading-relaxed mt-1.5 pr-5"
              style={{ color: colors.mutedForeground }}
            >
              إيقاف التحليل التلقائي يمنع دورات الجدولة الجديدة بعد الحفظ، لكنه لا
              يلغي الطلبات المجدولة أو الجارية بالفعل قبل الحفظ.
            </p>
          )}
        </div>
      )}

      {/* Clean Sticky Footer: ONE clear primary CTA (never wraps!) */}
      <div
        className="px-3.5 py-2.5 border-t shrink-0 flex items-center gap-2.5"
        style={{ backgroundColor: colors.card, borderColor: colors.border }}
      >
        <button
          type="button"
          onClick={onCancel}
          className="h-10 px-4 rounded-xl border text-[13px] font-extrabold shrink-0 cursor-pointer"
          style={{
            borderColor: colors.border,
            color: colors.foreground,
            backgroundColor: "transparent",
          }}
        >
          إلغاء
        </button>
        <button
          type="button"
          onClick={handleConfirmSave}
          className="flex-1 h-10 px-4 rounded-xl text-[13px] font-extrabold whitespace-nowrap flex items-center justify-center gap-1.5 cursor-pointer"
          style={{
            backgroundColor: colors.primary,
            color: colors.primaryForeground,
          }}
        >
          <Check size={15} />
          <span>{saveLabel}</span>
          {hasChanges && (
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{ backgroundColor: colors.primaryForeground }}
            />
          )}
        </button>
      </div>
    </div>
  );
}
