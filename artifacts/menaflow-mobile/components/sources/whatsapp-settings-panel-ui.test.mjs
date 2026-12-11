import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const modal = readFileSync(
  new URL("./WhatsAppGroupWorkspaceModal.tsx", import.meta.url),
  "utf8",
);
const panel = readFileSync(
  new URL("./WhatsAppGroupSettingsPanel.tsx", import.meta.url),
  "utf8",
);
const styles = readFileSync(
  new URL("./whatsapp-group-workspace-styles.ts", import.meta.url),
  "utf8",
);

test("group settings and sender policy are isolated behind a controlled panel", () => {
  assert.match(modal, /<WhatsAppGroupSettingsPanel/);
  assert.match(modal, /onAutomationChange=\{/);
  assert.match(modal, /onRefreshReviews=\{refreshActiveReviewsSilently\}/);
  assert.doesNotMatch(modal, /const loadSenders = useCallback/);
  assert.doesNotMatch(modal, /const handleSenderPolicyUpdate = useCallback/);
  assert.match(panel, /listWhatsAppGroupSenders/);
  assert.match(panel, /updateWhatsAppSenderPolicy/);
});

test("sender loading is scoped to the active visible group and ignores stale responses", () => {
  assert.match(panel, /if \(!visible \|\| !groupId\) return/);
  assert.match(panel, /requestVersion\.current/);
  assert.match(panel, /senderGroupId !== groupIdRef\.current/);
  assert.match(panel, /reloadKey/);
});

test("sender settings controls have larger accessible touch targets", () => {
  assert.match(styles, /segmentBtn:\s*\{[^}]*minHeight:\s*44/);
  assert.match(styles, /miniPill:\s*\{[^}]*minHeight:\s*44/);
});
