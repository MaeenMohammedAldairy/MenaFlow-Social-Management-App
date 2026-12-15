import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const modal = readFileSync(
  new URL("../components/products/ProductPublishModal.tsx", import.meta.url),
  "utf8",
);
const route = readFileSync(
  new URL("../../api-server/src/routes/product-publishing.ts", import.meta.url),
  "utf8",
);

test("the publish dialog treats cached quota as a reading, offers refresh and leaves the final check to the server", () => {
  assert.match(modal, /آخر قراءة للحصة/);
  assert.match(modal, /يتحقق الخادم من الحصة الحالية عند النشر/);
  assert.match(modal, /subscriptionQuery\.refetch\(\)/);
  assert.doesNotMatch(modal, /quotaBlocks/);
  assert.match(route, /matrix\.length > remaining/);
  assert.match(route, /POSTS_QUOTA_INSUFFICIENT/);
});

test("subscription screens isolate cache and requests by resolved workspace", () => {
  const settings = readFileSync(
    new URL("../components/settings/SettingsScreen.tsx", import.meta.url),
    "utf8",
  );
  // Whitespace-tolerant: Prettier wraps these exact expressions across lines,
  // and the guard is about the isolation keys being present, not the layout.
  for (const screen of [modal, settings]) {
    assert.match(
      screen,
      /queryKey:\s*\[\s*\.\.\.getGetSubscriptionQueryKey\(\),\s*userId \?\? "local",\s*activeWorkspaceId,?\s*\]/,
    );
    assert.match(
      screen,
      /request:\s*activeWorkspaceId\s*\?\s*\{\s*headers:\s*\{\s*"x-workspace-id":\s*activeWorkspaceId\s*\}\s*\}/,
    );
    assert.match(screen, /enabled:.*scopeReady/);
  }
});
