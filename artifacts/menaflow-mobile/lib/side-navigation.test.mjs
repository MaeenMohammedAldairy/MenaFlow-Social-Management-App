import assert from "node:assert/strict";
import test from "node:test";
import { SIDE_NAV_ITEMS, isSideNavItemActive } from "./side-navigation.ts";

test("SIDE_NAV_ITEMS keeps core destinations distinct and consolidates channel setup", () => {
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
    "channels",
    "reports",
    "analytics",
    "activities",
    "settings",
  ]) {
    assert.ok(keys.has(required), `missing side-nav item: ${required}`);
  }
  for (const consolidated of [
    "accounts",
    "sources",
    "reply-settings",
    "publishing-settings",
  ]) {
    assert.ok(
      !keys.has(consolidated),
      `duplicate side-nav item remains: ${consolidated}`,
    );
  }
});

test("isSideNavItemActive accurately highlights active route without /more or /inbox collisions", () => {
  const itemsByKey = new Map(SIDE_NAV_ITEMS.map((item) => [item.key, item]));

  assert.equal(isSideNavItemActive("/", itemsByKey.get("home")), true);
  assert.equal(isSideNavItemActive("/products", itemsByKey.get("home")), false);
  assert.equal(
    isSideNavItemActive("/products", itemsByKey.get("products")),
    true,
  );
  // The product workspace (view/edit/create) and review queue stay under المنتجات
  // without `/product` swallowing `/product-catalog` or `/product-review`.
  for (const path of [
    "/product-catalog",
    "/product-review",
    "/product/prod-1",
    "/product/new",
  ]) {
    assert.equal(
      isSideNavItemActive(path, itemsByKey.get("products")),
      true,
      path,
    );
    assert.equal(
      isSideNavItemActive(path, itemsByKey.get("content")),
      false,
      path,
    );
  }

  // /more is the Orders tab root; it must match orders and NOT reports/settings
  assert.equal(isSideNavItemActive("/more", itemsByKey.get("orders")), true);
  assert.equal(
    isSideNavItemActive("/more/orders", itemsByKey.get("orders")),
    true,
  );
  assert.equal(
    isSideNavItemActive("/more/reports", itemsByKey.get("orders")),
    false,
  );
  assert.equal(
    isSideNavItemActive("/more/reports", itemsByKey.get("reports")),
    true,
  );
  for (const path of [
    "/more/channels",
    "/more/accounts",
    "/connect-accounts",
    "/more/sources",
    "/whatsapp-setup",
    "/inbox/reply-settings",
    "/publishing-settings",
  ]) {
    assert.equal(
      isSideNavItemActive(path, itemsByKey.get("channels")),
      true,
      path,
    );
  }

  assert.equal(
    isSideNavItemActive("/inbox/reply-settings", itemsByKey.get("channels")),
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
