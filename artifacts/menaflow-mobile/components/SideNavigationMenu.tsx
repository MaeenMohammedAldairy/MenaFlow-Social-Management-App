import React from "react";
import {
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { router, usePathname, type Href } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@clerk/expo";
import { CairoText as Text } from "@/components/CairoTypography";
import {
  LucideIcon as Icon,
  type LucideIconName,
} from "@/components/LucideIcon";
import { isLocalAuthDisabled } from "@/constants/auth";
import { useWorkspace } from "@/context/WorkspaceContext";
import { useColors } from "@/hooks/useColors";
import { formatArabicNumber } from "@/lib/formatting";
import { getOrderSummary } from "@/lib/orders-api";
import { POLL_AGGREGATE_MS } from "@/lib/poll-intervals";
import {
  SIDE_NAV_ITEMS,
  isSideNavItemActive,
  type SideNavItemKey,
} from "@/lib/side-navigation";

const itemIcons: Record<SideNavItemKey, LucideIconName> = {
  home: "home",
  products: "package",
  content: "file-text",
  inbox: "message-square",
  orders: "shopping-bag",
  accounts: "share-2",
  sources: "whatsapp",
  "reply-settings": "zap",
  "publishing-settings": "send",
  channels: "check-circle",
  reports: "bar-chart-2",
  analytics: "trending-up",
  activities: "clock",
  settings: "settings",
};

function useOrdersAttentionCountForUser(
  userId: string | null,
  enabled: boolean,
): number {
  const { activeWorkspaceId, scopeReady } = useWorkspace();
  const query = useQuery({
    queryKey: ["order-summary", userId ?? "local", activeWorkspaceId],
    queryFn: getOrderSummary,
    enabled: enabled && scopeReady,
    staleTime: 30_000,
    refetchInterval: POLL_AGGREGATE_MS,
    meta: { suppressGlobalServerError: true },
  });
  if (!query.data) return 0;
  return query.data.draft + query.data.confirmed + query.data.preparing;
}

type SideNavigationBodyProps = {
  mode: "rail" | "drawer";
  onNavigate: (href: Href) => void;
  onClose?: () => void;
};

function AuthenticatedSideNavigationBody(props: SideNavigationBodyProps) {
  const { userId } = useAuth();
  return <SideNavigationBodyContent {...props} userId={userId ?? null} />;
}

function SideNavigationBody(props: SideNavigationBodyProps) {
  if (isLocalAuthDisabled) {
    return <SideNavigationBodyContent {...props} userId={null} />;
  }
  return <AuthenticatedSideNavigationBody {...props} />;
}

function SideNavigationBodyContent({
  mode,
  onNavigate,
  onClose,
  userId,
}: SideNavigationBodyProps & { userId: string | null }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const { workspaces, activeWorkspaceId } = useWorkspace();
  const activeWorkspace = workspaces.find(
    (workspace) => workspace.id === activeWorkspaceId,
  );
  const pendingOrdersCount = useOrdersAttentionCountForUser(userId, true);

  return (
    <View
      style={[
        styles.surface,
        mode === "rail"
          ? [
              styles.railSurface,
              {
                backgroundColor: colors.card,
                borderLeftColor: colors.border,
                paddingTop: Math.max(insets.top, 16),
                paddingBottom: Math.max(insets.bottom, 16),
              },
            ]
          : [
              styles.drawerSurface,
              {
                backgroundColor: colors.card,
                borderLeftColor: colors.border,
                paddingTop: Math.max(insets.top, 14) + 4,
                paddingBottom: Math.max(insets.bottom, 16),
              },
            ],
      ]}
    >
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <View style={styles.brandGroup}>
          <Image
            source={require("../assets/images/icon.png")}
            style={styles.brandMark}
          />
          <View style={styles.brandCopy}>
            <Text style={[styles.brandName, { color: colors.foreground }]}>
              MenaFlow
            </Text>
            {activeWorkspace?.name ? (
              <Text
                numberOfLines={1}
                style={[
                  styles.workspaceName,
                  { color: colors.mutedForeground },
                ]}
              >
                {activeWorkspace.name}
              </Text>
            ) : null}
          </View>
        </View>
        {mode === "drawer" && onClose ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="إغلاق القائمة الجانبية"
            onPress={onClose}
            style={({ pressed }) => [
              styles.closeButton,
              {
                backgroundColor: colors.background,
                opacity: pressed ? 0.72 : 1,
              },
            ]}
          >
            <Icon name="x" size={18} color={colors.foreground} />
          </Pressable>
        ) : null}
      </View>

      <View style={styles.composeWrap}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="إنشاء منشور جديد"
          onPress={() => onNavigate("/compose")}
          style={({ pressed }) => [
            styles.composeButton,
            {
              backgroundColor: colors.primary,
              opacity: pressed ? 0.84 : 1,
            },
          ]}
        >
          <Icon name="plus" size={17} color={colors.primaryForeground} />
          <Text
            style={[styles.composeLabel, { color: colors.primaryForeground }]}
          >
            إنشاء منشور جديد
          </Text>
        </Pressable>
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.itemsList}
      >
        {SIDE_NAV_ITEMS.map((item) => {
          const active = isSideNavItemActive(pathname, item);
          const badgeCount =
            item.badgeKind === "orders" && pendingOrdersCount > 0
              ? pendingOrdersCount
              : 0;
          return (
            <Pressable
              key={item.key}
              accessibilityRole="button"
              accessibilityLabel={
                badgeCount > 0
                  ? `${item.label} (${formatArabicNumber(badgeCount)})`
                  : item.label
              }
              accessibilityState={{ selected: active }}
              onPress={() => onNavigate(item.href)}
              style={({ pressed }) => [
                styles.navItem,
                {
                  backgroundColor: active
                    ? colors.accent
                    : pressed
                      ? colors.secondary
                      : "transparent",
                  borderColor: active ? colors.accentForeground : "transparent",
                },
              ]}
            >
              {/* Active rows sit on `accent`, where `primary` is 4.26:1 — under
                  AA for a 14px label. `accentForeground` is 6.13:1 light and
                  7.47:1 dark, and is the token every other selected chip uses. */}
              <Icon
                name={itemIcons[item.key]}
                size={18}
                color={
                  active ? colors.accentForeground : colors.mutedForeground
                }
              />
              <Text
                numberOfLines={1}
                style={[
                  styles.navLabel,
                  {
                    color: active ? colors.accentForeground : colors.foreground,
                    fontWeight: active ? "800" : "600",
                  },
                ]}
              >
                {item.label}
              </Text>
              {badgeCount > 0 ? (
                <View
                  style={[styles.badge, { backgroundColor: colors.primary }]}
                >
                  <Text
                    style={[
                      styles.badgeText,
                      { color: colors.primaryForeground },
                    ]}
                  >
                    {formatArabicNumber(badgeCount)}
                  </Text>
                </View>
              ) : null}
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

/**
 * Persistent desktop/tablet RTL side navigation rail (shown on viewports >= 1024px).
 */
export const SideNavigationRail = React.memo(function SideNavigationRail() {
  return (
    <SideNavigationBody
      mode="rail"
      onNavigate={(href) => {
        router.push(href);
      }}
    />
  );
});

/**
 * Mobile & narrow-viewport RTL slide-over side navigation drawer.
 */
export const SideNavigationDrawer = React.memo(function SideNavigationDrawer({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const colors = useColors();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View
        style={[
          styles.drawerOverlay,
          { backgroundColor: colors.overlay },
          Platform.OS === "web" && styles.drawerOverlayWebRtl,
        ]}
      >
        <View
          accessibilityViewIsModal
          accessibilityLabel="قائمة التنقل الجانبية"
          style={styles.drawerPanelWrap}
        >
          <SideNavigationBody
            mode="drawer"
            onClose={onClose}
            onNavigate={(href) => {
              onClose();
              router.push(href);
            }}
          />
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="إغلاق القائمة الجانبية"
          onPress={onClose}
          style={styles.drawerBackdrop}
        />
      </View>
    </Modal>
  );
});

const styles = StyleSheet.create({
  surface: {
    flex: 1,
    borderLeftWidth: 1,
  },
  railSurface: {
    width: 256,
    flexGrow: 0,
    flexShrink: 0,
  },
  drawerSurface: {
    width: "100%",
  },
  drawerOverlay: {
    flex: 1,
    flexDirection: "row",
  },
  drawerOverlayWebRtl: {
    // Document root is dir="rtl", so row naturally starts on the right edge.
    flexDirection: "row",
  },
  drawerPanelWrap: {
    width: 292,
    maxWidth: "84%",
    height: "100%",
  },
  drawerBackdrop: {
    flex: 1,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 16,
    paddingBottom: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  brandGroup: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  brandMark: {
    width: 34,
    height: 34,
    borderRadius: 11,
  },
  brandCopy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  brandName: {
    fontSize: 16,
    fontWeight: "800",
    textAlign: "right",
  },
  workspaceName: {
    fontSize: 12,
    textAlign: "right",
  },
  closeButton: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  composeWrap: {
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 6,
  },
  composeButton: {
    minHeight: 44,
    borderRadius: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 14,
  },
  composeLabel: {
    fontSize: 14,
    fontWeight: "800",
  },
  itemsList: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 3,
  },
  navItem: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 12,
    borderWidth: 1,
  },
  navLabel: {
    flex: 1,
    fontSize: 14,
    textAlign: "right",
  },
  badge: {
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    paddingHorizontal: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "800",
  },
});
