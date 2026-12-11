import React from "react";
import { ActivityIndicator, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import {
  getGetPostHistoryQueryKey,
  getPostHistory,
} from "@workspace/api-client-react";
import { CairoText as Text } from "@/components/CairoTypography";
import { LucideIcon as Icon } from "@/components/LucideIcon";
import { DetailsSectionHeader } from "@/components/content/PostDetailSections";
import { Panel } from "@/components/Ui";
import { isLocalAuthDisabled } from "@/constants/auth";
import { useColors } from "@/hooks/useColors";
import { useWorkspace } from "@/context/WorkspaceContext";
import { formatArabicDateTime } from "@/lib/formatting";
import {
  postHistoryChangeText,
  postHistoryChannelsText,
  postHistoryRows,
  type PostHistoryEvent,
} from "@/lib/post-history";
import { formatUserErrorMessage } from "@/lib/user-error-message";

export function PostActivityHistoryPanel({
  postId,
  userId,
}: {
  postId: string;
  userId: string | null;
}) {
  const colors = useColors();
  const { activeWorkspaceId, scopeReady } = useWorkspace();
  const query = useQuery({
    queryKey: [
      ...getGetPostHistoryQueryKey(postId),
      userId ?? "local",
      activeWorkspaceId ?? "default",
    ],
    queryFn: () => getPostHistory(postId),
    enabled:
      Boolean(postId) && scopeReady && (isLocalAuthDisabled || Boolean(userId)),
    staleTime: 60_000,
  });
  const rows = postHistoryRows(
    (query.data?.events ?? []) as PostHistoryEvent[],
    userId,
  );

  return (
    <Panel>
      <DetailsSectionHeader icon="clock" title="سجل تغييرات المنشور" />
      <Text style={[styles.caption, { color: colors.mutedForeground }]}>
        يوضح من عدّل المحتوى أو غيّر حالته وموعده. تغييرات الوسائط تعرض العدد فقط،
        ولا تعرض روابط الملفات.
      </Text>
      {query.isPending ? (
        <View style={styles.centered}>
          <ActivityIndicator size="small" color={colors.primary} />
          <Text style={[styles.caption, { color: colors.mutedForeground }]}>
            جارٍ تحميل السجل…
          </Text>
        </View>
      ) : query.isError ? (
        <Text
          accessibilityRole="alert"
          style={[styles.caption, { color: colors.warning }]}
        >
          {formatUserErrorMessage(
            query.error,
            "تعذّر تحميل سجل تغييرات المنشور.",
          )}
        </Text>
      ) : rows.length ? (
        <View style={{ gap: 2 }}>
          {rows.map((row) => (
            <View
              key={row.id}
              style={[styles.historyRow, { borderTopColor: colors.border }]}
            >
              <View style={styles.historyHeader}>
                <Text style={[styles.rowTitle, { color: colors.foreground }]}>
                  {row.label}
                </Text>
                <Text
                  style={[styles.caption, { color: colors.mutedForeground }]}
                >
                  {formatArabicDateTime(row.occurredAt) ?? row.occurredAt}
                </Text>
              </View>
              <Text style={[styles.caption, { color: colors.mutedForeground }]}>
                {row.actorLabel}
                {row.channels.length
                  ? ` · ${postHistoryChannelsText(row.channels)}`
                  : ""}
              </Text>
              {row.changes.map((change, index) => (
                <Text
                  key={`${row.id}-${change.field}-${index}`}
                  selectable
                  style={[styles.change, { color: colors.foreground }]}
                >
                  {postHistoryChangeText(change)}
                </Text>
              ))}
            </View>
          ))}
        </View>
      ) : (
        <View style={styles.empty}>
          <Icon name="info" size={17} color={colors.mutedForeground} />
          <Text style={[styles.caption, { color: colors.mutedForeground }]}>
            لا توجد تغييرات مسجلة بعد. سيظهر هنا سجل التعديلات الجديدة.
          </Text>
        </View>
      )}
    </Panel>
  );
}

const styles = {
  caption: { fontSize: 12, lineHeight: 19, textAlign: "right" as const },
  centered: {
    minHeight: 64,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    gap: 8,
  },
  historyRow: { gap: 4, borderTopWidth: 1, paddingTop: 10, paddingBottom: 6 },
  historyHeader: {
    flexDirection: "row" as const,
    justifyContent: "space-between" as const,
    alignItems: "flex-start" as const,
    gap: 10,
  },
  rowTitle: {
    fontSize: 13,
    lineHeight: 20,
    fontWeight: "800" as const,
    textAlign: "right" as const,
    flex: 1,
  },
  change: {
    fontSize: 12,
    lineHeight: 19,
    textAlign: "right" as const,
    writingDirection: "rtl" as const,
  },
  empty: {
    flexDirection: "row" as const,
    alignItems: "flex-start" as const,
    gap: 8,
    paddingTop: 8,
  },
};
