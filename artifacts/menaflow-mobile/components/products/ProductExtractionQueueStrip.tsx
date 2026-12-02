import React, { useState } from "react";
import { Pressable, StyleSheet } from "react-native";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { ActionButton, Panel } from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import { formatArabicNumber } from "@/lib/formatting";
import type { ProductExtractionQueueCounts } from "@/lib/product-catalog-api";
import { productExtractionQueueSummary } from "@/lib/product-extraction-queue-summary";

/**
 * Shows the extraction jobs that are waiting on something outside the AI:
 * media downloads, an association decision the merchant owes, quota pauses,
 * or a failure. Without it an empty suggestion list looks like the feature is idle.
 */
export function ProductExtractionQueueStrip({
  counts,
  onOpenSources,
}: {
  counts?: ProductExtractionQueueCounts;
  onOpenSources: () => void;
}) {
  const colors = useColors();
  const [expanded, setExpanded] = useState(false);
  if (!counts) return null;
  const { queued, processing, needsSourceAction } =
    productExtractionQueueSummary(counts);
  const lines: Array<{ text: string; tone: "warning" | "muted" }> = [];
  if (counts.waitingAssociation > 0) {
    lines.push({
      text: `${formatArabicNumber(counts.waitingAssociation)} رسالة تنتظر قرار ربط الصور بالنص — احسم الربط من شاشة الرسائل.`,
      tone: "warning",
    });
  }
  if (counts.waitingMedia > 0) {
    lines.push({
      text: `${formatArabicNumber(counts.waitingMedia)} رسالة تنتظر اكتمال تنزيل الوسائط.`,
      tone: "muted",
    });
  }
  if (counts.failed > 0) {
    lines.push({
      text: `${formatArabicNumber(counts.failed)} رسالة تعذر استخراج بياناتها — أعد المحاولة من زر «إضافة إلى مراجعة المنتجات» في نافذة رسائل المجموعة.`,
      tone: "warning",
    });
  }
  if (counts.quotaPaused > 0) {
    lines.push({
      text: `${formatArabicNumber(counts.quotaPaused)} رسالة توقّف تحليلها مؤقتًا لانتهاء حصة الذكاء الاصطناعي لهذا الشهر. تُستأنف تلقائيًا، أو رقِّ خطتك لمتابعتها الآن.`,
      tone: "warning",
    });
  }
  if (counts.noText > 0) {
    lines.push({
      text: `${formatArabicNumber(counts.noText)} رسالة بلا نص مقروء (صورة أو ملصق أو تسجيل صوتي) فلم يُستخرج منها منتج. اكتب وصف المنتج مع الصورة ليُستخرج تلقائيًا.`,
      tone: "muted",
    });
  }
  if (counts.alreadyCovered > 0) {
    lines.push({
      text: `${formatArabicNumber(counts.alreadyCovered)} رسالة كانت مُحلَّلة سابقًا بنفس القواعد، فلم تُضف منها نسخة جديدة. وسِّع المجموعة (اربط الصورة بوصفها) ثم أعد التحليل.`,
      tone: "muted",
    });
  }
  if (!lines.length && queued === 0 && processing === 0) return null;
  const summary = [
    queued > 0 ? `في الطابور: ${formatArabicNumber(queued)}` : null,
    processing > 0 ? `قيد التحليل: ${formatArabicNumber(processing)}` : null,
    counts.waitingAssociation > 0
      ? `يحتاج تأكيد الربط: ${formatArabicNumber(counts.waitingAssociation)}`
      : null,
    counts.waitingMedia > 0
      ? `بانتظار الوسائط: ${formatArabicNumber(counts.waitingMedia)}`
      : null,
    counts.quotaPaused > 0
      ? `متوقّف بسبب الحصة: ${formatArabicNumber(counts.quotaPaused)}`
      : null,
    counts.failed > 0
      ? `تعذّر تحليل: ${formatArabicNumber(counts.failed)}`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Panel style={styles.stripPanel}>
      <Text
        accessibilityRole="status"
        style={[styles.heading, { color: colors.foreground }]}
      >
        حالة تحليل الرسائل
      </Text>
      <Text style={[styles.helper, { color: colors.mutedForeground }]}>
        {summary || "لا توجد رسائل قيد التحليل حالياً."}
      </Text>
      {lines.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          style={styles.disclosureAction}
          onPress={() => setExpanded((open) => !open)}
        >
          <Text style={[styles.link, { color: colors.primary }]}>
            {expanded ? "إخفاء التفاصيل" : "عرض تفاصيل التحليل"}
          </Text>
          <Icon
            name={expanded ? "minus" : "plus"}
            size={16}
            color={colors.primary}
          />
        </Pressable>
      ) : null}
      {expanded
        ? lines.map((line) => (
            <Text
              key={line.text}
              style={[
                styles.helper,
                {
                  color:
                    line.tone === "warning"
                      ? colors.warning
                      : colors.mutedForeground,
                },
              ]}
            >
              {line.text}
            </Text>
          ))
        : null}
      {expanded && needsSourceAction ? (
        <ActionButton
          label="متابعة الرسائل في مصادر البيانات"
          icon="arrow-right"
          secondary
          compact
          onPress={onOpenSources}
        />
      ) : null}
    </Panel>
  );
}

const styles = StyleSheet.create({
  stripPanel: { gap: 9 },
  heading: { fontSize: 14, fontWeight: "700", textAlign: "right" },
  helper: { fontSize: 13.5, lineHeight: 21, textAlign: "right" },
  disclosureAction: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  link: { fontSize: 13.5, fontWeight: "700" },
});
