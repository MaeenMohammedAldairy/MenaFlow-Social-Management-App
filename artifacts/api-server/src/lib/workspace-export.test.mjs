import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("workspace-export includes country and never exposes encrypted ciphertexts or server storage paths", () => {
  const source = readFileSync(
    new URL("./workspace-export.ts", import.meta.url),
    "utf8",
  );
  assert.ok(source.includes("country: workspaces.country"));
  assert.ok(
    !source.includes(".from(menaWhatsAppDirectMessages)") ||
      source.includes("senderName: menaWhatsAppDirectMessages.senderName"),
  );
  assert.ok(
    !source.includes(".from(menaWhatsAppOrderIntakes)") ||
      source.includes("draftOrderId: menaWhatsAppOrderIntakes.draftOrderId"),
  );
  assert.ok(
    !source.includes(".from(menaWhatsAppMessageMedia)") ||
      source.includes(
        "downloadStatus: menaWhatsAppMessageMedia.downloadStatus",
      ),
  );
  assert.doesNotMatch(
    source,
    /menaWhatsAppDirectMessages\.(encryptedRemoteJid|encryptedTextBody)/,
  );
  assert.doesNotMatch(
    source,
    /menaWhatsAppOrderIntakes\.encryptedCustomerData/,
  );
  assert.doesNotMatch(
    source,
    /menaWhatsAppMessageMedia\.(storagePath|thumbnailPath)/,
  );
  assert.ok(source.includes("runWithConcurrency"));
  assert.ok(source.includes("usageHistory: subscriptionUsage"));
  assert.ok(source.includes("desc(workspaceSubscriptionUsage.periodKey)"));
});
