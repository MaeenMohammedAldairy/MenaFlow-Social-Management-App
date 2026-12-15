import assert from "node:assert/strict";
import test from "node:test";
import { resolveWhatsAppExtractionBatch } from "./whatsapp-extraction-batch.ts";

test("resolves selected siblings only once and keeps distinct groups separate", async () => {
  const lookups = [];
  const groups = await resolveWhatsAppExtractionBatch(
    ["photo", "caption", "photo", "standalone"],
    async (id) => {
      lookups.push(id);
      return {
        memberIds:
          id === "photo" ? ["caption", "photo", "another-image"] : [id],
        conflict: false,
      };
    },
    50,
  );
  assert.deepEqual(lookups, ["photo", "standalone"]);
  assert.deepEqual(groups, [
    ["caption", "photo", "another-image"],
    ["standalone"],
  ]);
});

test("rejects missing, conflicting and oversized groups before scheduling", async () => {
  await assert.rejects(
    resolveWhatsAppExtractionBatch(["a"], async () => null, 50),
    /UNAVAILABLE/,
  );
  await assert.rejects(
    resolveWhatsAppExtractionBatch(
      ["a", "b"],
      async (id) => ({ memberIds: [id, "shared"], conflict: false }),
      50,
    ),
    /ALBUM_CONFLICT/,
  );
  await assert.rejects(
    resolveWhatsAppExtractionBatch(
      ["a"],
      async () => ({ memberIds: ["a", "b"], conflict: false }),
      1,
    ),
    /GROUP_TOO_LARGE/,
  );
});
