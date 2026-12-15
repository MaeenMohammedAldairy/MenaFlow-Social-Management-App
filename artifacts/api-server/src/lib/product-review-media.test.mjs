import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { workspaceMediaKey, productMediaStoragePath } from "./product-utils.ts";

const root = await mkdtemp(path.join(process.cwd(), ".review-media-test-"));
let remoteChecks = [];
mock.module(
  pathToFileURL(path.join(import.meta.dirname, "whatsapp-media-storage.ts"))
    .href,
  {
    namedExports: {
      resolveWhatsAppMediaStorageRoot: () => root,
      hasMediaObject: async (objectPath) => {
        remoteChecks.push(objectPath);
        return objectPath.includes("11111111");
      },
    },
  },
);
const { existingWorkspaceProductMediaIds, selectedReviewMedia } =
  await import("./product-review-media.ts");
const makeId = (workspace, uuid = "11111111-1111-4111-8111-111111111111") =>
  `product-media-image-${workspaceMediaKey(workspace)}-${uuid}-jpg`;

test("only existing uploads in the current workspace are accepted", async () => {
  const valid = makeId("ws");
  const missing = makeId("ws", "22222222-2222-4222-8222-222222222222");
  const other = makeId("other");
  const stored = path.join(root, productMediaStoragePath(valid));
  const video = `product-media-video-${workspaceMediaKey("ws")}-33333333-3333-4333-8333-333333333333-mp4`;
  const forgedVideoType = video.replace(
    "product-media-video-",
    "product-media-image-",
  );
  await mkdir(path.dirname(stored), { recursive: true });
  await writeFile(stored, "image");
  await writeFile(path.join(root, productMediaStoragePath(video)), "video");
  const oldUrl = process.env.SUPABASE_URL,
    oldKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    assert.deepEqual(
      [
        ...(await existingWorkspaceProductMediaIds(
          [
            valid,
            valid,
            missing,
            other,
            forgedVideoType,
            video,
            "random",
            "https://example.com",
          ],
          "ws",
        )),
      ],
      [valid, video],
    );
    process.env.SUPABASE_URL = "https://storage.invalid";
    remoteChecks = [];
    assert.deepEqual(
      [
        ...(await existingWorkspaceProductMediaIds(
          [valid, missing, other],
          "ws",
        )),
      ],
      [valid],
    );
    assert.equal(
      remoteChecks.length,
      2,
      "foreign workspace identifiers are never probed",
    );
  } finally {
    if (oldUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = oldUrl;
    if (oldKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = oldKey;
    await rm(root, { recursive: true, force: true });
  }
});

test("selection honors ordering and empty removal, rejecting unknown and foreign sources", () => {
  const uploads = new Set(["uploaded"]);
  assert.deepEqual(
    selectedReviewMedia(
      ["uploaded", "source-b", "uploaded"],
      ["source-a", "source-b"],
      uploads,
    ),
    ["uploaded", "source-b"],
  );
  assert.deepEqual(selectedReviewMedia([], ["source-a"], uploads), []);
  assert.equal(
    selectedReviewMedia(["another-workspace-source"], ["source-a"], uploads),
    null,
  );
  assert.equal(
    selectedReviewMedia(["forged-upload"], ["source-a"], uploads),
    null,
  );
});
