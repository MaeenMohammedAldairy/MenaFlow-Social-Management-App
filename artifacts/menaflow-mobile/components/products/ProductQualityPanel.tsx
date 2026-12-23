import React from "react";
import { StyleSheet, View } from "react-native";
import { useAuth } from "@clerk/expo";
import { useQuery } from "@tanstack/react-query";
import { useIsFocused } from "expo-router";

import { CairoText as Text } from "@/components/CairoTypography";
import { Panel } from "@/components/Ui";
import { isLocalAuthDisabled } from "@/constants/auth";
import { useWorkspace } from "@/context/WorkspaceContext";
import { useColors } from "@/hooks/useColors";
import { getProductExtractionMetrics } from "@/lib/product-catalog-api";
import { productQualityRows } from "@/lib/product-quality-summary";

/**
 * Seven-day quality board (strict plan Phase 6). The metrics endpoint
 * existed server-side for months but nothing rendered it, so drift (failed
 * extractions, links piling up unreviewed, merges never used) was invisible
 * until someone dug through the database. Self-gating: renders nothing
 * while loading or on error — it is a glance, not a blocker.
 */
export function ProductQualityPanel() {
  if (isLocalAuthDisabled) return <ProductQualityPanelContent userId={null} />;
  return <AuthenticatedProductQualityPanel />;
}

function AuthenticatedProductQualityPanel() {
  const { userId } = useAuth();
  return <ProductQualityPanelContent userId={userId ?? null} />;
}

function ProductQualityPanelContent({ userId }: { userId: string | null }) {
  const colors = useColors();
  const isFocused = useIsFocused();
  const { activeWorkspaceId, scopeReady } = useWorkspace();
  const query = useQuery({
    queryKey: [
      "product-extraction-metrics",
      userId ?? "local",
      activeWorkspaceId,
    ],
    queryFn: getProductExtractionMetrics,
    enabled:
      isFocused && scopeReady && (isLocalAuthDisabled || Boolean(userId)),
    staleTime: 60_000,
    retry: false,
    meta: { suppressGlobalServerError: true },
  });
  if (!query.data) return null;
  const rows = productQualityRows(query.data);
  return (
    <Panel>
      <Text style={[styles.title, { color: colors.foreground }]}>
        جودة آخر ٧ أيام
      </Text>
      <View style={styles.grid}>
        {rows.map((row) => (
          <View key={row.key} style={styles.cell}>
            <Text
              style={[
                styles.value,
                { color: row.attention ? colors.warning : colors.foreground },
              ]}
            >
              {row.value}
            </Text>
            <Text
              numberOfLines={2}
              style={[
                styles.label,
                {
                  color: row.attention
                    ? colors.warning
                    : colors.mutedForeground,
                },
              ]}
            >
              {row.label}
            </Text>
          </View>
        ))}
      </View>
    </Panel>
  );
}

const styles = StyleSheet.create({
  title: {
    fontSize: 14,
    fontWeight: "700",
    marginBottom: 8,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
  },
  cell: {
    width: "33%",
    alignItems: "center",
    paddingVertical: 4,
    paddingHorizontal: 2,
  },
  value: {
    fontSize: 16,
    fontWeight: "700",
    textAlign: "center",
  },
  label: {
    fontSize: 10,
    textAlign: "center",
    marginTop: 2,
  },
});
