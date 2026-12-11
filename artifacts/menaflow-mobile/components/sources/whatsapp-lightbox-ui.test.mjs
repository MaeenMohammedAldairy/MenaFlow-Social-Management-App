import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const modal = readFileSync(
  new URL("./WhatsAppGroupWorkspaceModal.tsx", import.meta.url),
  "utf8",
);
const lightbox = readFileSync(
  new URL("./WhatsAppMediaLightbox.tsx", import.meta.url),
  "utf8",
);
const styles = readFileSync(
  new URL("./whatsapp-group-workspace-styles.ts", import.meta.url),
  "utf8",
);

test("WhatsApp media preview stays embedded and labels the image and navigation", () => {
  assert.match(modal, /<WhatsAppMediaLightbox/);
  assert.match(lightbox, /accessibilityRole="image"/);
  assert.match(lightbox, /accessibilityLabel=\{`معاينة مكبرة/);
  assert.match(lightbox, /accessibilityLabel="الصورة السابقة"/);
  assert.match(lightbox, /accessibilityLabel="الصورة التالية"/);
});

test("lightbox close and navigation controls have 44px touch targets", () => {
  assert.match(
    styles,
    /lightboxCloseBtn:\s*\{[^}]*width:\s*44,[^}]*height:\s*44/,
  );
  assert.match(styles, /lightboxNavBtn:\s*\{[^}]*minHeight:\s*44/);
});
