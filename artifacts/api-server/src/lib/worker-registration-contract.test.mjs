import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("the API and standalone worker use the same sole media queue registration", async () => {
  const index = await readFile(new URL("../index.ts", import.meta.url), "utf8");
  const worker = await readFile(
    new URL("../worker.ts", import.meta.url),
    "utf8",
  );
  const registry = await readFile(
    new URL("./app-workers.ts", import.meta.url),
    "utf8",
  );
  assert.match(index, /startAppWorkerLoops\("all"\)/);
  assert.match(worker, /startAppWorkerLoops\(selectedName\)/);
  assert.equal((registry.match(/name: "media-download"/g) ?? []).length, 1);
  assert.match(registry, /run: processWhatsAppMediaDownloadQueue/);
  assert.doesNotMatch(
    index,
    /processWhatsAppMediaDownloadQueue|evolution-media-download|startBackgroundWorkerLoop/,
  );
  assert.doesNotMatch(
    registry,
    /excludeInlineMediaDownload|WHATSAPP_MEDIA_DOWNLOAD_INLINE_WORKER_ENABLED/,
  );
});
