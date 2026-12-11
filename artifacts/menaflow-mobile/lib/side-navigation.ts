export const SIDE_NAV_DESKTOP_BREAKPOINT = 1024;

export type SideNavItemKey =
  | "home"
  | "products"
  | "content"
  | "inbox"
  | "orders"
  | "channels"
  | "reports"
  | "analytics"
  | "activities"
  | "settings";

export type SideNavItem = {
  key: SideNavItemKey;
  label: string;
  href:
    | "/(tabs)"
    | "/(tabs)/products"
    | "/(tabs)/content"
    | "/(tabs)/inbox"
    | "/(tabs)/more"
    | "/(tabs)/more/channels"
    | "/(tabs)/more/reports"
    | "/(tabs)/more/analytics"
    | "/activities"
    | "/(tabs)/more/settings";
  matchPrefixes: readonly string[];
  badgeKind?: "orders";
};

/**
 * Primary destinations plus one Channels hub. Publishing accounts, WhatsApp
 * sources, auto-replies and auto-publishing remain reachable from that hub,
 * avoiding four separate navigation entries for related connection tasks.
 */
export const SIDE_NAV_ITEMS: readonly SideNavItem[] = [
  {
    key: "home",
    label: "الرئيسية",
    href: "/(tabs)",
    matchPrefixes: ["/", "/index"],
  },
  {
    key: "products",
    label: "المنتجات",
    href: "/(tabs)/products",
    matchPrefixes: [
      "/products",
      "/product-catalog",
      "/product-review",
      "/product",
    ],
  },
  {
    key: "content",
    label: "المنشورات",
    href: "/(tabs)/content",
    matchPrefixes: ["/content"],
  },
  {
    key: "inbox",
    label: "المحادثات",
    href: "/(tabs)/inbox",
    matchPrefixes: ["/inbox"],
  },
  {
    key: "orders",
    label: "الطلبات",
    href: "/(tabs)/more",
    matchPrefixes: ["/more/orders"],
    badgeKind: "orders",
  },
  {
    key: "channels",
    label: "القنوات والربط",
    href: "/(tabs)/more/channels",
    matchPrefixes: [
      "/more/channels",
      "/more/accounts",
      "/connect-accounts",
      "/more/sources",
      "/whatsapp-setup",
      "/inbox/reply-settings",
      "/publishing-settings",
    ],
  },
  {
    key: "reports",
    label: "التقارير",
    href: "/(tabs)/more/reports",
    matchPrefixes: ["/more/reports"],
  },
  {
    key: "analytics",
    label: "التحليلات",
    href: "/(tabs)/more/analytics",
    matchPrefixes: ["/more/analytics"],
  },
  {
    key: "activities",
    label: "سجل الأنشطة",
    href: "/activities",
    matchPrefixes: ["/activities"],
  },
  {
    key: "settings",
    label: "الإعدادات",
    href: "/(tabs)/more/settings",
    matchPrefixes: ["/more/settings", "/account/profile"],
  },
];

/**
 * Matches an Expo Router `usePathname()` value against a side-navigation item.
 * Handles `/more` (the Orders tab root) without colliding with `/more/reports` etc.,
 * and handles `/inbox/reply-settings` taking precedence over `/inbox`.
 */
export function isSideNavItemActive(
  pathname: string | null | undefined,
  item: Pick<SideNavItem, "key" | "matchPrefixes">,
): boolean {
  const normalized = (pathname ?? "/").replace(/\/+$/, "") || "/";
  if (item.key === "home") {
    return normalized === "/" || normalized === "/index";
  }
  if (item.key === "orders") {
    return (
      normalized === "/more" ||
      normalized === "/more/index" ||
      normalized === "/more/orders" ||
      normalized.startsWith("/more/orders/")
    );
  }
  if (item.key === "inbox" && normalized.startsWith("/inbox/reply-settings")) {
    return false;
  }
  return item.matchPrefixes.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}
