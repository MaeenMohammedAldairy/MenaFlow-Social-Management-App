import React, { useState, useRef } from "react";
import {
  Pressable,
  ScrollView,
  View,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  Keyboard,
} from "react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import {
  LucideIcon as Icon,
  type LucideIconName,
} from "@/components/LucideIcon";
import { useColors } from "@/hooks/useColors";
import { formatArabicNumber } from "@/lib/formatting";
import {
  messageDays,
  messageDateInput,
  messageDayLabel,
  validateMessageDates,
} from "@/lib/whatsapp-message-days";
import type {
  WorkspaceViewMode,
  MessageRange,
  GroupMessagesSenderFilter,
  GroupMessagesFilter,
} from "./WhatsAppGroupWorkspaceModal";
import { workspaceStyles as styles } from "./whatsapp-group-workspace-styles";

type Page = "filters" | "dates" | "senders";
type Draft = {
  range: MessageRange;
  sender: GroupMessagesSenderFilter;
  name: string;
  mode: WorkspaceViewMode;
};
type Chip = { key: WorkspaceViewMode; label: string; count?: number };
const sections: {
  label: string;
  icon: LucideIconName;
  keys: GroupMessagesFilter[];
}[] = [
  {
    label: "المراجعة",
    icon: "check-circle",
    keys: ["all", "actionable", "issues", "offers"],
  },
  {
    label: "نوع المحتوى",
    icon: "image",
    keys: ["media", "image", "video", "album", "text", "text_only", "unlinked"],
  },
  {
    label: "حالة التحليل",
    icon: "sparkles",
    keys: [
      "unanalyzed",
      "processing",
      "failed",
      "paused",
      "waiting",
      "processed",
      "extracted",
    ],
  },
];
const origins = {
  all: "كل المُرسلين",
  merchant: "من رقمي",
  customer: "مشاركون آخرون",
};
const presets = [
  [0, "اليوم"],
  [1, "أمس"],
  [7, "آخر 7 أيام"],
  [30, "آخر 30 يومًا"],
] as const;
export function selectedMessageFilters(
  mode: WorkspaceViewMode,
  range: MessageRange,
) {
  const values = [mode, ...(range.additionalFilters?.split(",") ?? [])];
  return orderedKeys(values);
}
function orderedKeys(values: string[]) {
  return sections.flatMap((section) =>
    section.keys.filter((key) => key !== "all" && values.includes(key)),
  );
}
export function withMessageFilters(
  keys: GroupMessagesFilter[],
  bounds: MessageRange,
) {
  const range = { ...bounds };
  delete range.additionalFilters;
  if (keys.length > 1) range.additionalFilters = keys.slice(1).join(",");
  return { mode: keys[0] ?? "all", range };
}
export function periodLabel(range: MessageRange) {
  if (!range.from) return "كل الفترات";
  const last = range.until ? new Date(Date.parse(range.until) - 1) : null;
  return (
    messageDayLabel(range.from) +
    (last && last.toDateString() !== new Date(range.from).toDateString()
      ? ` – ${messageDayLabel(last.toISOString())}`
      : "")
  );
}

export function WhatsAppMessageFilters({
  page,
  navigate,
  initial,
  messageMode,
  options,
  sellers,
  search,
  total,
  hasGroup,
  onApply,
  onClear,
  onClose,
}: {
  page: Page;
  navigate: (p: Page) => void;
  initial: Draft;
  messageMode: GroupMessagesFilter;
  options: Chip[];
  sellers: Map<string, string>;
  search: string;
  total?: number;
  hasGroup: boolean;
  onApply: (draft: Draft) => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const c = useColors();
  const { height } = useWindowDimensions();
  const short = height < 500;
  const [range, setRange] = useState(initial.range);
  const [sender, setSender] = useState(initial.sender);
  const [name, setName] = useState(initial.name);
  const [keys, setKeys] = useState(() =>
    selectedMessageFilters(messageMode, range),
  );
  const [link, setLink] = useState<WorkspaceViewMode | null>(
    initial.mode.startsWith("links_") ? initial.mode : null,
  );
  const menu = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const revealSection = useRef(false);
  const [expanded, setExpanded] = useState(() =>
    height < 720
      ? -1
      : Math.max(
          0,
          sections.findIndex((section) =>
            section.keys.some((k) => keys.includes(k)),
          ),
        ),
  );
  const [query, setQuery] = useState("");
  const senderLabel = range.senderId
    ? sellers.get(range.senderId) || name || "مرسل محدد"
    : origins[sender];
  const option = (key: WorkspaceViewMode) =>
    options.find((o) => o.key === key)!;
  const draft = withMessageFilters(keys, range);
  const unchanged =
    !link &&
    initial.mode === draft.mode &&
    initial.sender === sender &&
    initial.range.senderId === range.senderId &&
    initial.range.from === range.from &&
    initial.range.until === range.until &&
    initial.range.additionalFilters === draft.range.additionalFilters;
  const summary = link
    ? [option(link).label]
    : [
        ...keys.map((k) => option(k).label),
        ...(range.from ? [periodLabel(range)] : []),
        ...(range.senderId || sender !== "all" ? [senderLabel] : []),
      ];
  const back = () => navigate("filters");
  const headerAction = (label: string, fn: () => void) => (
    <Pressable accessibilityRole="button" onPress={fn} style={s.action}>
      <Text style={[s.small, { color: c.primary }]}>{label}</Text>
    </Pressable>
  );
  const chip = (
    label: string,
    checked: boolean,
    fn: () => void,
    count?: number,
    wide = false,
  ) => (
    <Pressable
      key={label}
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked }}
      aria-checked={checked}
      onPress={fn}
      style={[
        styles.filterChip,
        wide && { flex: 1 },
        {
          backgroundColor: checked ? c.primary : c.background,
          borderColor: checked ? c.primary : c.border,
        },
      ]}
    >
      {checked ? (
        <Icon name="check" color={c.primaryForeground} size={15} />
      ) : null}
      <Text
        style={[
          s.small,
          {
            flexShrink: 1,
            color: checked ? c.primaryForeground : c.foreground,
          },
        ]}
      >
        {label}
        {count !== undefined ? ` ${formatArabicNumber(count)}` : ""}
      </Text>
    </Pressable>
  );
  const row = (
    icon: LucideIconName,
    title: string,
    value: string,
    active: boolean,
    fn: () => void,
    open?: boolean,
  ) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={value}
      accessibilityState={
        open === undefined ? { selected: active } : { expanded: open }
      }
      onPress={fn}
      style={[
        s.row,
        {
          backgroundColor: active ? c.accent : c.background,
          borderColor: active ? c.primary : c.border,
        },
      ]}
    >
      <Icon name={icon} size={17} color={c.primary} />
      <Text
        style={[
          s.small,
          { color: c.foreground, flexShrink: 1 },
          !value && { flex: 1 },
        ]}
      >
        {title}
      </Text>
      {value ? (
        <Text
          style={[
            s.value,
            { color: active ? c.accentForeground : c.mutedForeground },
          ]}
        >
          {value}
        </Text>
      ) : null}
      {active ? <Icon name="check" size={14} color={c.primary} /> : null}
      <Icon
        name={
          open === undefined
            ? "chevron-left"
            : open
              ? "chevron-up"
              : "chevron-down"
        }
        color={c.mutedForeground}
        size={16}
      />
    </Pressable>
  );
  const names = new Map(page === "senders" ? sellers : []);
  if (range.senderId && !names.has(range.senderId))
    names.set(range.senderId, senderLabel);
  const matches = [...names].filter(([id, n]) =>
    `${n} ${id}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  function chooseSender(
    origin: GroupMessagesSenderFilter,
    id?: string,
    displayName = "",
  ) {
    const next = { ...range };
    if (id) next.senderId = id;
    else delete next.senderId;
    setRange(next);
    setName(displayName);
    setSender(origin);
    back();
  }
  const title =
    page === "filters"
      ? "تصفية"
      : page === "dates"
        ? "الفترة الزمنية"
        : "اختيار المرسل";
  return (
    <>
      <View
        style={[
          styles.header,
          { borderBottomColor: c.border, paddingVertical: short ? 2 : 6 },
        ]}
      >
        {page !== "filters" ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="العودة إلى التصفية"
            onPress={back}
            style={s.action}
          >
            <Icon name="arrow-right" size={20} color={c.primary} />
          </Pressable>
        ) : null}
        <Text
          accessibilityRole="header"
          style={[styles.headerTitle, { flex: 1, color: c.foreground }]}
        >
          {title}
        </Text>
        {page === "filters"
          ? headerAction(
              search.trim() ? "مسح الفلاتر والبحث" : "مسح التصفية",
              onClear,
            )
          : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="إغلاق"
          onPress={onClose}
          style={[styles.headerIconBtn, { borderColor: c.border }]}
        >
          <Icon name="x" size={19} color={c.foreground} />
        </Pressable>
      </View>
      {page === "dates" ? (
        <DatePanel
          range={range}
          done={(dates) => {
            const next = { ...range };
            delete next.from;
            delete next.until;
            setRange({ ...next, ...dates });
            back();
          }}
        />
      ) : page === "senders" ? (
        <>
          <View style={[s.line, { marginHorizontal: 14, marginTop: 8 }]}>
            <TextInput
              accessibilityLabel="بحث عن مرسل"
              placeholder="بحث في مرسلي الرسائل المحمّلة"
              value={query}
              onChangeText={setQuery}
              placeholderTextColor={c.mutedForeground}
              style={[
                styles.dateField,
                {
                  flex: 1,
                  marginHorizontal: 0,
                  textAlign: "right",
                  writingDirection: "rtl",
                  borderColor: c.controlBorder,
                  color: c.foreground,
                },
              ]}
            />
            {query ? headerAction("مسح البحث", () => setQuery("")) : null}
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={s.content}
          >
            <View style={s.wrap}>
              {(Object.keys(origins) as GroupMessagesSenderFilter[]).map(
                (origin) =>
                  chip(
                    origins[origin],
                    !range.senderId && sender === origin,
                    () => chooseSender(origin),
                  ),
              )}
            </View>
            {matches.length ? (
              matches.map(([id, n]) => (
                <View key={id}>
                  {row("user", n, "", range.senderId === id, () =>
                    chooseSender("all", id, n),
                  )}
                </View>
              ))
            ) : (
              <Text
                accessibilityLiveRegion="polite"
                style={{ color: c.mutedForeground, textAlign: "center" }}
              >
                لا يوجد مرسل مطابق في الرسائل المحمّلة.
              </Text>
            )}
          </ScrollView>
        </>
      ) : (
        <>
          <ScrollView
            ref={menu}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={[
              s.content,
              height < 720 && { gap: 5, paddingVertical: 5 },
            ]}
          >
            {hasGroup ? (
              <View style={s.line}>
                {chip("الرسائل", !link, () => setLink(null), undefined, true)}
                {chip(
                  "الروابط",
                  !!link,
                  () =>
                    setLink(
                      initial.mode.startsWith("links_")
                        ? initial.mode
                        : "links_pending",
                    ),
                  undefined,
                  true,
                )}
              </View>
            ) : null}
            {link ? (
              <>
                <Text style={[s.note, { color: c.mutedForeground }]}>
                  عرض مستقل لاقتراحات الربط، لا يتأثر بفلاتر الرسائل.
                </Text>
                <View style={s.wrap}>
                  {options
                    .filter((o) => o.key.startsWith("links_"))
                    .map((o) =>
                      chip(
                        o.label,
                        link === o.key,
                        () => setLink(o.key),
                        o.count,
                      ),
                    )}
                </View>
              </>
            ) : (
              <>
                {row(
                  "calendar",
                  "الفترة الزمنية",
                  periodLabel(range),
                  !!range.from,
                  () => navigate("dates"),
                )}
                {row(
                  "users",
                  "اختيار المرسل",
                  senderLabel,
                  !!range.senderId || sender !== "all",
                  () => {
                    setQuery("");
                    navigate("senders");
                  },
                )}
                {height >= 720 || !keys.length || expanded >= 0 ? (
                  <Text style={[s.note, { color: c.mutedForeground }]}>
                    خيار واحد لكل قسم. اضغط مجددًا لإلغائه.
                  </Text>
                ) : null}
                {sections.map((section, index) => {
                  const selected = section.keys.find((key) =>
                    keys.includes(key),
                  );
                  const open = index === expanded;
                  return (
                    <View
                      key={section.label}
                      style={{ gap: 6 }}
                      onLayout={(e) => {
                        if (open && revealSection.current) {
                          revealSection.current = false;
                          menu.current?.scrollTo({
                            y: e.nativeEvent.layout.y - 6,
                            animated: true,
                          });
                        }
                      }}
                    >
                      {row(
                        section.icon,
                        section.label,
                        selected ? option(selected).label : "الكل",
                        !!selected,
                        () => {
                          revealSection.current = !open;
                          setExpanded(open ? -1 : index);
                        },
                        open,
                      )}
                      {open ? (
                        <View style={s.wrap}>
                          {section.keys.map((key) => {
                            const o = option(key);
                            return chip(
                              o.label,
                              selected === key || (!selected && key === "all"),
                              () => {
                                const next = keys.filter(
                                  (k) => !section.keys.includes(k),
                                );
                                if (key !== "all" && key !== selected)
                                  next.push(key);
                                setKeys(orderedKeys(next));
                              },
                              o.count,
                            );
                          })}
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </>
            )}
          </ScrollView>
          <View style={[s.footer, { borderTopColor: c.border }]}>
            {summary.length ? (
              <Text
                accessibilityLiveRegion="polite"
                numberOfLines={short ? 1 : 2}
                style={[s.note, { color: c.foreground }]}
              >
                {summary.join("  ·  ")}
              </Text>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="عرض النتائج"
              onPress={() =>
                onApply(
                  link
                    ? { ...initial, mode: link }
                    : { ...draft, sender, name },
                )
              }
              style={[s.apply, { backgroundColor: c.primary }]}
            >
              <Text style={[s.small, { color: c.primaryForeground }]}>
                عرض النتائج
                {unchanged && total != null
                  ? ` (${formatArabicNumber(total)})`
                  : ""}
              </Text>
            </Pressable>
          </View>
        </>
      )}
    </>
  );
}
function DatePanel({
  range,
  done,
}: {
  range: MessageRange;
  done: (dates: MessageRange) => void;
}) {
  const c = useColors();
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const [start, setStart] = useState(messageDateInput(range.from));
  const [end, setEnd] = useState(messageDateInput(range.until, true));
  const [picking, setPicking] = useState<"start" | "end" | null>(null);
  const [month, setMonth] = useState(() => new Date());
  const [submitted, setSubmitted] = useState(false);
  const result = validateMessageDates(start, end);
  const first = messageDays(start)?.from,
    last = messageDays(end)?.from;
  const reveal = () =>
    requestAnimationFrame(() =>
      scroll.current?.scrollToEnd({ animated: true }),
    );
  return (
    <>
      <ScrollView
        ref={scroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={s.content}
      >
        <View style={s.wrap}>
          {presets.map(([n, label]) => {
            const dates = messageDays(n)!;
            const active =
              dates.from === result.range?.from &&
              dates.until === result.range?.until;
            return (
              <Pressable
                key={n}
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityState={{ selected: active }}
                onPress={() => {
                  setStart(messageDateInput(dates.from));
                  setEnd(messageDateInput(dates.until, true));
                  setSubmitted(false);
                  setPicking(null);
                  Keyboard.dismiss();
                }}
                style={[
                  s.preset,
                  {
                    backgroundColor: active ? c.primary : c.background,
                    borderColor: active ? c.primary : c.border,
                  },
                ]}
              >
                {active ? (
                  <Icon name="check" size={15} color={c.primaryForeground} />
                ) : null}
                <Text
                  style={[
                    s.small,
                    { color: active ? c.primaryForeground : c.foreground },
                  ]}
                >
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <Text style={[s.note, { color: c.mutedForeground }]}>
          اختر يومًا أو حدّد بداية الفترة ونهايتها
        </Text>
        {(["start", "end"] as const).map((field) => {
          const isEnd = field === "end",
            value = isEnd ? end : start;
          const error =
            submitted && result.field === field ? result.error : null;
          return (
            <View key={field}>
              <View style={s.line}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={isEnd ? "تقويم النهاية" : "تقويم البداية"}
                  accessibilityState={{ expanded: field === picking }}
                  onPress={() => {
                    Keyboard.dismiss();
                    const date = messageDays(value) || messageDays(start);
                    setMonth(date ? new Date(date.from) : new Date());
                    setPicking(field === picking ? null : field);
                  }}
                  style={[s.line, { minWidth: 44, minHeight: 44 }]}
                >
                  <Icon name="calendar" size={18} color={c.primary} />
                  <Text style={[s.small, { color: c.primary }]}>
                    {isEnd ? "إلى (اختياري)" : "من"}
                  </Text>
                </Pressable>
                <TextInput
                  accessibilityLabel={isEnd ? "تاريخ النهاية" : "تاريخ الرسائل"}
                  value={value}
                  maxLength={10}
                  onChangeText={(v) => {
                    (isEnd ? setEnd : setStart)(v);
                    setSubmitted(false);
                  }}
                  onFocus={() => setPicking(null)}
                  placeholder="YYYY-MM-DD"
                  placeholderTextColor={c.mutedForeground}
                  style={[
                    styles.dateField,
                    {
                      direction: "ltr",
                      minWidth: 0,
                      flex: 1,
                      marginHorizontal: 0,
                      color: c.foreground,
                      borderColor: error ? c.destructive : c.controlBorder,
                    },
                  ]}
                />
              </View>
              {error ? (
                <Text
                  accessibilityRole="alert"
                  style={[s.note, { color: c.destructive }]}
                >
                  {error}
                </Text>
              ) : null}
            </View>
          );
        })}
        {picking ? (
          <View
            onLayout={(e) => {
              const y = e.nativeEvent.layout.y;
              requestAnimationFrame(() =>
                scroll.current?.scrollTo({ y: y - 5, animated: true }),
              );
            }}
          >
            <Text style={[s.small, { color: c.primary }]}>
              {picking === "start"
                ? "اختر تاريخ البداية"
                : "اختر تاريخ النهاية"}
            </Text>
            <MessageCalendar
              month={month}
              setMonth={setMonth}
              firstDay={first}
              lastDay={last}
              onPick={(day) => {
                (picking === "end" ? setEnd : setStart)(day);
                setPicking(null);
                setSubmitted(false);
              }}
            />
          </View>
        ) : null}
      </ScrollView>
      <View style={[s.footer, s.line, { borderTopColor: c.border }]}>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            if (result.range) {
              done(result.range);
              return;
            }
            Keyboard.dismiss();
            setPicking(null);
            setSubmitted(true);
            reveal();
          }}
          style={[s.apply, { flex: 1, backgroundColor: c.primary }]}
        >
          <Text style={[s.small, { color: c.primaryForeground }]}>
            تطبيق الفترة
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => done({})}
          style={s.action}
        >
          <Text style={[s.small, { color: c.primary }]}>مسح التاريخ</Text>
        </Pressable>
      </View>
    </>
  );
}
function MessageCalendar({
  month,
  setMonth,
  firstDay,
  lastDay,
  onPick,
}: {
  month: Date;
  setMonth: (month: Date) => void;
  firstDay?: string;
  lastDay?: string;
  onPick: (day: string) => void;
}) {
  const colors = useColors();
  const year = month.getFullYear(),
    index = month.getMonth();
  const first = new Date(year, index, 1).getDay();
  const count = new Date(year, index + 1, 0).getDate();
  const todayStart = messageDays(0)?.from;
  return (
    <View style={{ gap: 4 }}>
      <View style={styles.optionRow}>
        {[-1, 0, 1].map((step) => {
          const target = new Date(year, index + step, 1);
          const disabled = target > new Date() || target.getFullYear() < 1970;
          return step === 0 ? (
            <Text key={step} style={{ color: colors.foreground }}>
              {month.toLocaleDateString("ar-EG", {
                month: "long",
                year: "numeric",
              })}
            </Text>
          ) : (
            <Pressable
              key={step}
              accessibilityRole="button"
              disabled={disabled}
              style={[
                styles.headerIconBtn,
                {
                  borderColor: colors.controlBorder,
                  opacity: disabled ? 0.4 : 1,
                },
              ]}
              accessibilityLabel={step === 1 ? "الشهر التالي" : "الشهر السابق"}
              onPress={() => setMonth(target)}
            >
              <Icon
                name={step === 1 ? "chevron-left" : "chevron-right"}
                size={18}
                color={colors.primary}
              />
            </Pressable>
          );
        })}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
        {["أحد", "إثن", "ثلا", "أرب", "خمي", "جمع", "سبت"].map((d) => (
          <Text
            key={d}
            style={{
              width: "14.28%",
              textAlign: "center",
              fontSize: 12,
              color: colors.mutedForeground,
            }}
          >
            {d}
          </Text>
        ))}
        {Array.from({ length: first + count }, (_, i) => {
          const day = i + 1 - first;
          if (day < 1) return <View key={i} style={{ width: "14.28%" }} />;
          const value = [
            year,
            String(index + 1).padStart(2, "0"),
            String(day).padStart(2, "0"),
          ].join("-");
          const dayStart = messageDays(value)?.from;
          const disabled = !dayStart;
          const today = dayStart === todayStart;
          const selected =
            !!dayStart && (dayStart === firstDay || dayStart === lastDay);
          const inside =
            dayStart &&
            firstDay &&
            lastDay &&
            dayStart > firstDay &&
            dayStart < lastDay;
          return (
            <Pressable
              key={i}
              accessibilityLabel={value}
              accessibilityHint={today ? "اليوم" : undefined}
              accessibilityState={{ selected, disabled }}
              accessibilityRole="button"
              disabled={disabled}
              onPress={() => onPick(value)}
              style={{
                width: "14.28%",
                minHeight: 44,
                alignItems: "center",
                justifyContent: "center",
                opacity: disabled ? 0.4 : 1,
                borderRadius: selected || today ? 10 : 0,
                backgroundColor: selected
                  ? colors.primary
                  : inside
                    ? colors.accent
                    : undefined,
                borderWidth: today ? 2 : 0,
                borderColor: today ? colors.primary : undefined,
              }}
            >
              <Text
                style={{
                  color: selected
                    ? colors.primaryForeground
                    : colors.foreground,
                }}
              >
                {formatArabicNumber(day)}
              </Text>
              {today ? (
                <View
                  style={{
                    position: "absolute",
                    bottom: 3,
                    width: 5,
                    height: 5,
                    borderRadius: 3,
                    backgroundColor: selected
                      ? colors.primaryForeground
                      : colors.primary,
                  }}
                />
              ) : null}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  content: { padding: 14, gap: 10 },
  line: { flexDirection: "row", alignItems: "center", gap: 8 },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  action: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  small: {
    fontWeight: "700",
    fontSize: 14,
    lineHeight: 22,
    textAlign: "right",
  },
  note: { fontSize: 13, lineHeight: 20, textAlign: "right" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 12,
    borderWidth: 1,
    minHeight: 44,
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 7,
  },
  value: { flex: 1, fontSize: 13, lineHeight: 20, textAlign: "right" },
  preset: {
    width: "48%",
    minHeight: 46,
    borderWidth: 1,
    borderRadius: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  footer: { borderTopWidth: 1, paddingHorizontal: 14, paddingTop: 8, gap: 6 },
  apply: {
    minHeight: 48,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
});
