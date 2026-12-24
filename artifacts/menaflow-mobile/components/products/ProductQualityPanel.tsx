import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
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
 * until someone dug through the database.
 *
 * It stays silent while loading — a spinner in a glance board flashes more
 * than it informs — but not on failure: `retry: false` plus a suppressed
 * global error meant a broken endpoint looked exactly like a clean week. One
 * line saying the figures could not be fetched, with a retry, keeps "nothing
 * to report" and "could not check" distinguishable.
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
  if (!query.data) {
    if (!query.isError) return null;
    return (
      <Panel>
        <Text style={[styles.title, { color: colors.foreground }]}>
          جودة آخر ٧ أيام
        </Text>
        <Text
          accessibilityRole="alert"
          style={[styles.errorLine, { color: colors.mutedForeground }]}
        >
          تعذّر تحميل مؤشرات الجودة الآن.
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ busy: query.isFetching }}
          disabled={query.isFetching}
          onPress={() => void query.refetch()}
          style={({ pressed }) => [
            styles.retryLine,
            {
              borderColor: colors.controlBorder,
              backgroundColor: pressed ? colors.secondary : colors.card,
            },
          ]}
        >
          <Text style={[styles.retryLabel, { color: colors.foreground }]}>
            {query.isFetching ? "جارٍ المحاولة…" : "إعادة المحاولة"}
          </Text>
        </Pressable>
      </Panel>
    );
  }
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
  errorLine: { fontSize: 13, marginBottom: 8 },
  retryLine: {
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 14,
  },
  retryLabel: { fontSize: 13, fontWeight: "700" },
});
