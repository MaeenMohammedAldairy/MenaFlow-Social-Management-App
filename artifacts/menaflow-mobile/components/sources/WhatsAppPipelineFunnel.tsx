import React from "react";
import { StyleSheet, View } from "react-native";

import type { WhatsAppPipelineSummary } from "@workspace/api-client-react";

import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { Panel } from "@/components/Ui";
import { useColors } from "@/hooks/useColors";
import { formatArabicNumber } from "@/lib/formatting";
import { pipelineFunnelStages } from "@/lib/whatsapp-pipeline-funnel";

/**
 * The WhatsApp pipeline as one strip (strict plan Phase 4): واردة ← وسائط
 * محفوظة ← روابط معلّقة ← اقتراحات ← مسودات. Stages that wait on the
 * merchant carry the warning tone so a stalled funnel is visible at a
 * glance instead of hiding inside each tool.
 */
export function WhatsAppPipelineFunnel({
  summary,
}: {
  summary: WhatsAppPipelineSummary;
}) {
  const colors = useColors();
  const stages = pipelineFunnelStages(summary);
  return (
    <Panel>
      <View style={styles.row}>
        {stages.map((stage, index) => (
          <React.Fragment key={stage.key}>
            {index > 0 ? (
              <Icon
                name="chevron-left"
                size={15}
                color={colors.mutedForeground}
              />
            ) : null}
            <View style={styles.stage}>
              <Text
                style={[
                  styles.count,
                  {
                    color: stage.attention
                      ? colors.warning
                      : colors.foreground,
                  },
                ]}
              >
                {formatArabicNumber(stage.count)}
              </Text>
              <Text
                numberOfLines={2}
                style={[
                  styles.label,
                  {
                    color: stage.attention
                      ? colors.warning
                      : colors.mutedForeground,
                  },
                ]}
              >
                {stage.label}
              </Text>
              {stage.detail ? (
                <Text
                  numberOfLines={1}
                  style={[styles.detail, { color: colors.warning }]}
                >
                  {stage.detail}
                </Text>
              ) : null}
            </View>
          </React.Fragment>
        ))}
      </View>
      {summary.extractionJobsOpen > 0 ? (
        <Text style={[styles.jobs, { color: colors.mutedForeground }]}>
          {`تحليل جارٍ الآن لـ ${formatArabicNumber(summary.extractionJobsOpen)} ${summary.extractionJobsOpen === 1 ? "رسالة" : "رسائل"}`}
        </Text>
      ) : null}
    </Panel>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
  },
  stage: {
    flex: 1,
    alignItems: "center",
    paddingHorizontal: 2,
  },
  count: {
    fontSize: 17,
    fontWeight: "700",
    textAlign: "center",
  },
  label: {
    fontSize: 11,
    textAlign: "center",
    marginTop: 2,
  },
  detail: {
    fontSize: 10,
    textAlign: "center",
    marginTop: 1,
  },
  jobs: {
    fontSize: 11,
    textAlign: "center",
    marginTop: 8,
  },
});
