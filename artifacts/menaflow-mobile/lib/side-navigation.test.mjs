import assert from "node:assert/strict";
import test from "node:test";
import {
  SIDE_NAV_ITEMS,
  isSideNavItemActive,
} from "./side-navigation.ts";

test("SIDE_NAV_ITEMS exposes unique keys and hrefs across all primary and secondary screens flatly", () => {
  const keys = new Set(SIDE_NAV_ITEMS.map((item) => item.key));
  const hrefs = new Set(SIDE_NAV_ITEMS.map((item) => item.href));

  assert.equal(keys.size, SIDE_NAV_ITEMS.length);
  assert.equal(hrefs.size, SIDE_NAV_ITEMS.length);
  for (const required of [
    "home",
    "products",
    "content",
    "inbox",
    "orders",
    "accounts",
    "sources",
    "reply-settings",
    "publishing-settings",
    "channels",
    "reports",
    "activities",
    "settings",
  ]) {
    assert.ok(keys.has(required), `missing side-nav item: ${required}`);
  }
});

test("isSideNavItemActive accurately highlights active route without /more or /inbox collisions", () => {
  const itemsByKey = new Map(SIDE_NAV_ITEMS.map((item) => [item.key, item]));

  assert.equal(isSideNavItemActive("/", itemsByKey.get("home")), true);
  assert.equal(isSideNavItemActive("/products", itemsByKey.get("home")), false);
  assert.equal(isSideNavItemActive("/products", itemsByKey.get("products")), true);
  // The product workspace (view/edit/create) and review queue stay under المنتجات
  // without `/product` swallowing `/product-catalog` or `/product-review`.
  for (const path of [
    "/product-catalog",
    "/product-review",
    "/product/prod-1",
    "/product/new",
  ]) {
    assert.equal(isSideNavItemActive(path, itemsByKey.get("products")), true, path);
    assert.equal(isSideNavItemActive(path, itemsByKey.get("content")), false, path);
  }

  // /more is the Orders tab root; it must match orders and NOT reports/settings
  assert.equal(isSideNavItemActive("/more", itemsByKey.get("orders")), true);
  assert.equal(isSideNavItemActive("/more/orders", itemsByKey.get("orders")), true);
  assert.equal(isSideNavItemActive("/more/reports", itemsByKey.get("orders")), false);
  assert.equal(isSideNavItemActive("/more/reports", itemsByKey.get("reports")), true);
  assert.equal(isSideNavItemActive("/more/channels", itemsByKey.get("channels")), true);
  assert.equal(isSideNavItemActive("/more/sources", itemsByKey.get("sources")), true);

  assert.equal(
    isSideNavItemActive("/inbox/reply-settings", itemsByKey.get("reply-settings")),
    true,
  );
  assert.equal(
    isSideNavItemActive("/inbox/reply-settings", itemsByKey.get("inbox")),
    false,
  );
  assert.equal(
    isSideNavItemActive("/inbox/conv-123", itemsByKey.get("inbox")),
    true,
  );
});
