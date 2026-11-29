import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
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
  formatArabicGroupsCount,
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
  const trackW = isSm ? 40 : 46;
  const trackH = isSm ? 24 : 26;
  const thumb = isSm ? 18 : 20;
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
      className="min-h-[40px] min-w-[48px] -my-2 -mx-1 inline-flex items-center justify-center shrink-0 cursor-pointer"
    >
      <span
        className="relative inline-flex items-center rounded-full transition-colors border"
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
              ? "#516D82"
              : "#7B9088",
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
      </span>
    </button>
  );
}

export type DraftGroupSelection = {
  groupJid: string;
  groupName: string;
  productAutoExtract: boolean;
};

export type ManageFooterMode = "compact" | "footnote" | "expanded";

export function GroupsManagerView({
  colors,
  theme,
  currentGroups,
  onboardingPreview,
  onSave,
  onCancel,
  onRefreshDirectory,
  onFooterModeChange,
}: {
  colors: MenaColors;
  theme: ThemeMode;
  currentGroups: DemoSyncGroup[];
  onboardingPreview: boolean;
  onSave: (selections: DraftGroupSelection[]) => void;
  onCancel: () => void;
  onRefreshDirectory: () => void;
  onFooterModeChange?: (mode: ManageFooterMode) => void;
}) {
  // Snapshot initial selection order on open so toggling NEVER jumps rows under the user's thumb!
  const [initialPinnedJids] = useState<Set<string>>(
    () => new Set(currentGroups.map((g) => g.groupJid)),
  );
  const [initialSavedCounts] = useState<Map<string, number>>(() => {
    const map = new Map<string, number>();
    currentGroups.forEach((g) => map.set(g.groupJid, g.savedMessageCount));
    return map;
  });

  const [draftMap, setDraftMap] = useState<Map<string, boolean>>(() => {
    const map = new Map<string, boolean>();
    currentGroups.forEach((g) => map.set(g.groupJid, g.productAutoExtract));
    return map;
  });
  const [search, setSearch] = useState("");
  const [onlySelected, setOnlySelected] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [aiNoteExpanded, setAiNoteExpanded] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);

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

  // Stable sections: pinned = initially selected (or all when in "onlySelected" filter), others stay in place!
  const pinnedSection = useMemo(
    () =>
      onlySelected
        ? filteredDirectory
        : filteredDirectory.filter((g) => initialPinnedJids.has(g.groupJid)),
    [filteredDirectory, initialPinnedJids, onlySelected],
  );
  const otherSection = useMemo(
    () =>
      onlySelected
        ? []
        : filteredDirectory.filter((g) => !initialPinnedJids.has(g.groupJid)),
    [filteredDirectory, initialPinnedJids, onlySelected],
  );

  const selectedInPinnedCount = useMemo(
    () => pinnedSection.filter((g) => draftMap.has(g.groupJid)).length,
    [pinnedSection, draftMap],
  );

  // Accurate 3-state "Select All" scoped to currently visible/searched groups!
  const visibleSelectedCount = useMemo(
    () => filteredDirectory.filter((g) => draftMap.has(g.groupJid)).length,
    [filteredDirectory, draftMap],
  );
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

  const removedSyncedCount = useMemo(() => {
    let count = 0;
    initialSavedCounts.forEach((savedCount, jid) => {
      if (savedCount > 0 && !draftMap.has(jid)) count += 1;
    });
    return count;
  }, [draftMap, initialSavedCounts]);

  const hasFootnoteBar = draftMap.size > 0 || removedSyncedCount > 0;

  useEffect(() => {
    if (!onFooterModeChange) return;
    if (!hasFootnoteBar) {
      onFooterModeChange("compact");
    } else if (aiNoteExpanded) {
      onFooterModeChange("expanded");
    } else {
      onFooterModeChange("footnote");
    }
  }, [hasFootnoteBar, aiNoteExpanded, onFooterModeChange]);

  useEffect(() => {
    if (!confirmDiscardOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setConfirmDiscardOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmDiscardOpen]);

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

  const handleRequestExit = () => {
    if (hasChanges) {
      setConfirmDiscardOpen(true);
    } else {
      onCancel();
    }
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
      : `${onboardingPreview ? "متابعة" : "حفظ"} (${formatArabicGroupsCount(draftMap.size)})`;

  const renderGroupRow = (group: (typeof WHATSAPP_GROUPS_DIRECTORY)[number]) => {
    const selected = draftMap.has(group.groupJid);
    const autoExtract = Boolean(draftMap.get(group.groupJid));
    const wasInitiallySelected = initialPinnedJids.has(group.groupJid);
    const isNewlyAdded = selected && !wasInitiallySelected;
    const isPendingRemoval = !selected && wasInitiallySelected;

    return (
      <div
        key={group.groupJid}
        className="rounded-2xl border transition-colors overflow-hidden"
        style={{
          backgroundColor: colors.card,
          borderColor: selected
            ? colors.primary
            : isPendingRemoval
              ? colors.warning
              : colors.border,
        }}
      >
        {/* Main clickable row (>= 52px touch height, stays in place when toggled!) */}
        <button
          type="button"
          onClick={() => toggleGroup(group.groupJid)}
          className="w-full min-h-[52px] px-3 py-2.5 text-right flex items-center gap-2.5 cursor-pointer active:opacity-80 transition-opacity"
        >
          <span
            className="w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-colors"
            style={{
              borderColor: selected ? colors.primary : colors.controlBorder,
              backgroundColor: selected ? colors.primary : colors.background,
            }}
          >
            {selected && (
              <Check size={13} style={{ color: colors.primaryForeground }} />
            )}
          </span>

          <div
            className="w-8 h-8 rounded-full flex items-center justify-center shrink-0"
            style={{
              backgroundColor: selected ? colors.accent : colors.secondary,
              color: selected ? colors.accentForeground : colors.primary,
            }}
          >
            <Users size={15} />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span
                className="text-[13.5px] font-extrabold leading-snug"
                style={{ color: colors.foreground }}
              >
                {group.groupName}
              </span>
              {isNewlyAdded && (
                <span
                  className="px-2 py-0.5 rounded-full text-[11px] font-extrabold shrink-0"
                  style={{
                    backgroundColor: colors.accent,
                    color: colors.accentForeground,
                  }}
                >
                  جديدة
                </span>
              )}
              {isPendingRemoval && (
                <span
                  className="px-2 py-0.5 rounded-full text-[11px] font-extrabold shrink-0"
                  style={{
                    backgroundColor: colors.warningSoft,
                    color: colors.warning,
                  }}
                >
                  ستُزال
                </span>
              )}
            </div>
            <div
              className="text-[11.5px] flex items-center gap-1.5 mt-0.5 flex-wrap"
              style={{ color: colors.mutedForeground }}
            >
              <span>{group.memberCount} عضو</span>
              {selected && (
                <>
                  <span>·</span>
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
                </>
              )}
            </div>
          </div>
        </button>

        {/* Smooth inline Auto-Extract row appears in-place when selected (never jumps!) */}
        {selected && (
          <div
            className="mx-2.5 mb-2.5 rounded-xl px-3 py-2 flex items-center justify-between gap-2 border"
            style={{
              backgroundColor: colors.background,
              borderColor: colors.border,
            }}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <Sparkles
                size={13}
                className="shrink-0"
                style={{
                  color: autoExtract ? colors.primary : colors.mutedForeground,
                }}
              />
              <span
                className="text-[12px] font-bold"
                style={{ color: colors.foreground }}
              >
                التحليل التلقائي
              </span>
              <span
                className="text-[11.5px] font-semibold shrink-0"
                style={{
                  color: autoExtract ? colors.primary : colors.mutedForeground,
                }}
              >
                · {autoExtract ? "تلقائي" : "يدوي"}
              </span>
            </div>
            <AppSwitch
              checked={autoExtract}
              onChange={(next) => toggleAutoExtract(group.groupJid, next)}
              colors={colors}
              theme={theme}
              size="sm"
              label={`التحليل التلقائي في ${group.groupName}`}
            />
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 relative">
      {/* Clean Production-Authentic Sticky Header (full 360px width, zero demo chrome!) */}
      <div
        className="px-3.5 pt-2.5 pb-2.5 border-b shrink-0 flex flex-col gap-2.5"
        style={{ backgroundColor: colors.card, borderColor: colors.border }}
      >
        <div className="flex items-start gap-2.5">
          <button
            type="button"
            onClick={handleRequestExit}
            className="w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 cursor-pointer active:scale-[0.96] active:opacity-85 transition"
            style={{
              backgroundColor: colors.background,
              borderColor: colors.controlBorder,
              color: colors.foreground,
            }}
            aria-label="رجوع إلى مصادر البيانات"
          >
            <ArrowRight size={18} />
          </button>
          <div className="min-w-0 flex-1">
            {onboardingPreview && (
              <div
                className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11.5px] font-extrabold mb-1"
                style={{
                  backgroundColor: colors.accent,
                  color: colors.accentForeground,
                }}
              >
                الخطوة 2 من 3 · اختيار المجموعات
              </div>
            )}
            <div
              className="text-[16px] font-extrabold leading-snug"
              style={{ color: colors.foreground }}
            >
              {onboardingPreview ? "إكمال إعداد واتساب" : "إدارة مجموعات واتساب"}
            </div>
            <div
              className="text-[12px] leading-snug mt-0.5"
              style={{ color: colors.mutedForeground }}
            >
              حدّد المجموعات واضبط التحليل التلقائي في مكان واحد
            </div>
          </div>
        </div>

        {/* Single-row Search + Refresh (40px touch height, WCAG controlBorder) */}
        <div className="flex items-center gap-2">
          <div
            className="flex-1 h-10 rounded-xl border px-3 flex items-center gap-2"
            style={{
              backgroundColor: colors.background,
              borderColor: search ? colors.primary : colors.controlBorder,
            }}
          >
            <Search size={15} style={{ color: colors.mutedForeground }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={`ابحث في ${WHATSAPP_GROUPS_DIRECTORY.length} مجموعة…`}
              className="flex-1 bg-transparent text-[13px] outline-none min-w-0"
              style={{ color: colors.foreground }}
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="w-9 h-9 -ml-1.5 rounded-full flex items-center justify-center cursor-pointer"
                style={{ color: colors.mutedForeground }}
                aria-label="مسح البحث"
              >
                <X size={15} />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-60"
            style={{
              backgroundColor: colors.background,
              borderColor: colors.controlBorder,
              color: colors.primary,
            }}
            title="تحديث قائمة المجموعات من واتساب"
            aria-label="تحديث المجموعات"
          >
            <RefreshCw size={16} className={refreshing ? "animate-spin" : ""} />
          </button>
        </div>

        {/* Accurate 3-state Select-All + Selected Filter (40px touch targets) */}
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleToggleSelectAllVisible}
            disabled={filteredDirectory.length === 0}
            className="min-h-[40px] inline-flex items-center gap-2 text-[12.5px] font-bold cursor-pointer disabled:opacity-45"
            style={{ color: colors.foreground }}
          >
            <span
              className="w-5 h-5 rounded-md border flex items-center justify-center transition-colors shrink-0"
              style={{
                borderColor:
                  allVisibleSelected || someVisibleSelected
                    ? colors.primary
                    : colors.controlBorder,
                backgroundColor: allVisibleSelected
                  ? colors.primary
                  : someVisibleSelected
                    ? colors.accent
                    : colors.background,
              }}
            >
              {allVisibleSelected ? (
                <Check size={13} style={{ color: colors.primaryForeground }} />
              ) : someVisibleSelected ? (
                <Minus size={13} style={{ color: colors.accentForeground }} />
              ) : null}
            </span>
            <span>
              {normalizedQuery
                ? `تحديد نتائج البحث (${filteredDirectory.length})`
                : "تحديد الكل"}
            </span>
          </button>

          <button
            type="button"
            aria-pressed={onlySelected}
            onClick={() => setOnlySelected((v) => !v)}
            className="h-10 px-3.5 rounded-full border text-[12px] font-bold cursor-pointer active:scale-[0.97] transition"
            style={{
              backgroundColor: onlySelected ? colors.accent : colors.background,
              borderColor: onlySelected ? colors.primary : colors.controlBorder,
              color: onlySelected
                ? colors.accentForeground
                : colors.mutedForeground,
            }}
          >
            المحددة فقط ({draftMap.size})
          </button>
        </div>
      </div>

      {/* Stable Scrollable Group List — Zero jumping when selecting/deselecting! */}
      <div className="flex-1 overflow-y-auto px-3 py-3 flex flex-col gap-3">
        {filteredDirectory.length === 0 ? (
          <div
            className="rounded-2xl border p-6 text-center flex flex-col items-center gap-2.5"
            style={{ backgroundColor: colors.card, borderColor: colors.border }}
          >
            <Users size={24} style={{ color: colors.mutedForeground }} />
            <div
              className="text-[13.5px] font-extrabold"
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
              className="h-10 px-4 rounded-xl border text-[12.5px] font-bold cursor-pointer mt-1"
              style={{
                backgroundColor: colors.background,
                borderColor: colors.controlBorder,
                color: colors.primary,
              }}
            >
              عرض جميع المجموعات ({WHATSAPP_GROUPS_DIRECTORY.length})
            </button>
          </div>
        ) : (
          <>
            {pinnedSection.length > 0 && (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between px-1 gap-2">
                  <span
                    className="text-[12px] font-extrabold"
                    style={{ color: colors.primary }}
                  >
                    {onlySelected
                      ? `المجموعات المحددة (${pinnedSection.length})`
                      : selectedInPinnedCount === pinnedSection.length
                        ? `مرتبطة حاليًا (${pinnedSection.length})`
                        : `مرتبطة حاليًا (محدد ${selectedInPinnedCount} من ${pinnedSection.length})`}
                  </span>
                  {autoExtractCount > 0 && (
                    <span
                      className="text-[11.5px] font-bold inline-flex items-center gap-1 shrink-0"
                      style={{ color: colors.primary }}
                    >
                      <Sparkles size={12} />
                      <span>{autoExtractCount} بتحليل تلقائي</span>
                    </span>
                  )}
                </div>
                {pinnedSection.map(renderGroupRow)}
              </div>
            )}

            {otherSection.length > 0 && (
              <div className="flex flex-col gap-2">
                <div className="px-1 flex items-center justify-between">
                  <span
                    className="text-[12px] font-extrabold"
                    style={{ color: colors.mutedForeground }}
                  >
                    {pinnedSection.length > 0
                      ? `مجموعات أخرى متاحة (${otherSection.length})`
                      : `مجموعات واتساب (${otherSection.length})`}
                  </span>
                </div>
                {otherSection.map(renderGroupRow)}
              </div>
            )}
          </>
        )}
      </div>

      {/* Single Concise AI-Credit + Unselect-Reassurance Footnote ONCE */}
      {hasFootnoteBar && (
        <div
          className="px-3.5 py-2 border-t shrink-0"
          style={{
            backgroundColor: theme === "dark" ? "#111D29" : "#F3F7F6",
            borderColor: colors.border,
          }}
        >
          <button
            type="button"
            aria-expanded={aiNoteExpanded}
            onClick={() => setAiNoteExpanded((v) => !v)}
            className="w-full min-h-[38px] flex items-center justify-between gap-2 text-right cursor-pointer active:opacity-80 transition-opacity"
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <Info
                size={14}
                className="shrink-0"
                style={{
                  color:
                    removedSyncedCount > 0
                      ? colors.warning
                      : colors.mutedForeground,
                }}
              />
              <span
                className="text-[11.5px] leading-snug"
                style={{
                  color:
                    removedSyncedCount > 0
                      ? colors.warning
                      : colors.mutedForeground,
                }}
              >
                {removedSyncedCount > 0
                  ? "إلغاء تحديد مجموعة يوقف مزامنتها الجديدة مع الاحتفاظ برسائلها المحفوظة."
                  : "التحليل التلقائي يستهلك رصيد الذكاء الاصطناعي للمجموعات المفعّلة فقط."}
              </span>
            </div>
            <span
              className="text-[11.5px] font-bold inline-flex items-center gap-0.5 shrink-0"
              style={{ color: colors.primary }}
            >
              <span>{aiNoteExpanded ? "إخفاء" : "تفاصيل"}</span>
              {aiNoteExpanded ? (
                <ChevronUp size={13} />
              ) : (
                <ChevronDown size={13} />
              )}
            </span>
          </button>
          {aiNoteExpanded && (
            <p
              className="text-[11.5px] leading-relaxed mt-1.5 pr-5"
              style={{ color: colors.mutedForeground }}
            >
              إيقاف التحليل التلقائي يمنع دورات الجدولة الجديدة بعد الحفظ، لكنه لا
              يلغي الطلبات المجدولة أو الجارية بالفعل قبل الحفظ.
              {removedSyncedCount > 0
                ? " كما تبقى الرسائل والمنتجات المستخرجة سابقًا محفوظة ويمكنك إعادة ربط المجموعة في أي وقت."
                : ""}
            </p>
          )}
        </div>
      )}

      {/* Clean Sticky Footer (44px buttons, safe-area inset, ONE single-line primary CTA) */}
      <div
        className="px-3.5 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] border-t shrink-0 flex items-center gap-2.5"
        style={{ backgroundColor: colors.card, borderColor: colors.border }}
      >
        <button
          type="button"
          onClick={handleRequestExit}
          className="h-11 px-4 rounded-xl border text-[13.5px] font-extrabold shrink-0 cursor-pointer active:scale-[0.98] active:opacity-85 transition"
          style={{
            borderColor: colors.controlBorder,
            color: colors.foreground,
            backgroundColor: "transparent",
          }}
        >
          إلغاء
        </button>
        <button
          type="button"
          onClick={handleConfirmSave}
          className="flex-1 h-11 px-4 rounded-xl text-[13.5px] font-extrabold whitespace-nowrap flex items-center justify-center gap-1.5 cursor-pointer active:scale-[0.98] active:opacity-90 transition"
          style={{
            backgroundColor: colors.primary,
            color: colors.primaryForeground,
          }}
        >
          <Check size={16} />
          <span>{saveLabel}</span>
          {hasChanges && (
            <span
              className="w-2 h-2 rounded-full"
              style={{ backgroundColor: colors.primaryForeground }}
            />
          )}
        </button>
      </div>

      {/* Unsaved-Changes Confirmation Guard (WCAG AA contrast + dialog a11y + Esc + motion) */}
      {confirmDiscardOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="تجاهل التعديلات غير المحفوظة"
          className="absolute inset-0 z-40 flex items-center justify-center p-4 animate-in fade-in duration-150"
          style={{ backgroundColor: colors.overlay }}
        >
          <div
            className="w-full max-w-[330px] rounded-[20px] border p-4 flex flex-col gap-3 shadow-2xl animate-in zoom-in-95 duration-150"
            style={{ backgroundColor: colors.card, borderColor: colors.border }}
          >
            <div className="flex items-center gap-2.5">
              <div
                className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                style={{
                  backgroundColor: colors.warningSoft,
                  color: colors.warning,
                }}
              >
                <AlertTriangle size={19} />
              </div>
              <div>
                <div
                  className="text-[14.5px] font-extrabold"
                  style={{ color: colors.foreground }}
                >
                  تجاهل التعديلات غير المحفوظة؟
                </div>
                <div
                  className="text-[12px] leading-snug mt-0.5"
                  style={{ color: colors.mutedForeground }}
                >
                  قمت بتعديل المجموعات أو التحليل التلقائي ولم تحفظ بعد.
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmDiscardOpen(false)}
                className="flex-1 h-11 rounded-xl border text-[13px] font-extrabold cursor-pointer"
                style={{
                  borderColor: colors.controlBorder,
                  color: colors.foreground,
                }}
              >
                متابعة التعديل
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmDiscardOpen(false);
                  onCancel();
                }}
                className="flex-1 h-11 rounded-xl text-[13px] font-extrabold cursor-pointer"
                style={{
                  backgroundColor: colors.destructive,
                  color: colors.destructiveForeground,
                }}
              >
                تجاهل والخروج
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
