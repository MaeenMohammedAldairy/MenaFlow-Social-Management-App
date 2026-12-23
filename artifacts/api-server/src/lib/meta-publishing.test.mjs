/**
 * Characterization tests for the Meta publish engine.
 *
 * `meta-publishing.ts` had no test at all, which is why three callers had
 * drifted into three different publish paths without anything noticing. These
 * tests pin what the engine does today, through its public entry points
 * (`publishPostToMeta`, `verifyFacebookPublishStatus`) and a stubbed Graph API:
 * what is sent for each kind of post, how each failure is classified, what is
 * recorded, and the two rules that must never bend — one channel's failure does
 * not undo another's success (BR-06), and nothing is ever sent twice (BR-08).
 *
 * The database is the in-memory fake in `test-support/fake-db.mjs`; the media
 * store is stubbed, because how bytes are read off disk or out of Supabase
 * Storage is not what is under test here.
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock, test } from "node:test";

import { installDrizzleMock, installFakeDb } from "./test-support/fake-db.mjs";
import { workspaceMediaKey } from "./product-utils.ts";

const WORKSPACE = "workspace-1";
const OWNER = "owner-1";
const PAGE = "page-1";
const INSTAGRAM = "ig-1";

// The product-media branch of the media loader reads through the storage
// client when Supabase is configured, which is the production shape.
process.env.SUPABASE_URL = "https://supabase.example.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.MENA_PUBLIC_MEDIA_BASE_URL = "https://media.example.test";
process.env.ENCRYPTION_KEY = "meta-publishing-test-key";

await installDrizzleMock();
const db = installFakeDb({
  posts: [],
  menaMetaConnections: [],
  menaPostActivityEvents: [],
  menaWhatsAppMessageMedia: [],
  menaWhatsAppMessages: [],
  products: [],
});
mock.module("./meta-connection-token.ts", {
  namedExports: { metaConnectionAccessToken: async () => "page-token" },
});
const checkMedia = mock.fn(async () => true);
const readMedia = mock.fn(async (objectPath) =>
  Buffer.from(`!media:${objectPath}!`).subarray(1, -1),
);
mock.module("./whatsapp-media-storage.ts", {
  namedExports: {
    resolveWhatsAppMediaStorageRoot: () => "/tmp/menaflow-media",
    hasMediaObject: checkMedia,
    readMediaObject: readMedia,
  },
});
mock.module("./logger.ts", {
  namedExports: { logger: { info() {}, warn() {}, error() {} } },
});

const {
  publishPostToMeta,
  verifyFacebookPublishStatus,
  metaPublishPreflightIssue,
} = await import("./meta-publishing.ts");

const BASE_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
  "read_insights",
  "instagram_basic",
  "instagram_manage_insights",
  "instagram_content_publish",
];

function postRow(overrides = {}) {
  return {
    id: "post-1",
    ownerId: OWNER,
    workspaceId: WORKSPACE,
    title: "عنوان المنشور",
    body: "نص المنشور",
    channels: ["facebook", "instagram"],
    status: "publishing",
    sourceType: "manual",
    sourceMessageId: null,
    sourceGroupJid: null,
    sourceText: null,
    mediaUrls: [],
    metadata: {},
    autoPublish: false,
    autoPublishChannels: [],
    publishResults: {},
    scheduledAt: null,
    error: null,
    createdAt: new Date("2026-12-01T10:00:00.000Z"),
    updatedAt: new Date("2026-12-01T10:00:00.000Z"),
    ...overrides,
  };
}

function connectionRow(overrides = {}) {
  return {
    ownerId: OWNER,
    workspaceId: WORKSPACE,
    pageId: PAGE,
    pageName: "صفحة المتجر",
    encryptedPageAccessToken: "encrypted",
    instagramUserId: INSTAGRAM,
    instagramUsername: "store",
    grantedPermissions: [...BASE_SCOPES],
    authorizationVerifiedAt: new Date("2026-11-01T00:00:00.000Z"),
    accessTokenExpiresAt: null,
    connectedAt: new Date("2026-11-01T00:00:00.000Z"),
    ...overrides,
  };
}

/** A product media id the engine can resolve for this workspace. */
function productMedia(extension = "jpg", mediaType = "image") {
  return `product-media-${mediaType}-${workspaceMediaKey(WORKSPACE)}-${randomUUID()}-${extension}`;
}

/** Replace `fetch` with a Graph API stub and record every call it receives. */
function useGraph(handler) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    let body = {};
    if (init.body instanceof URLSearchParams) {
      body = Object.fromEntries(init.body.entries());
    } else if (init.body instanceof FormData) {
      body = Object.fromEntries(
        [...init.body.entries()].map(([key, value]) => [
          key,
          typeof value === "string"
            ? value
            : `file:${value.name}:${value.size}`,
        ]),
      );
    }
    const call = {
      source: init.body instanceof FormData ? init.body.get("source") : null,
      path: url.pathname.split("/").slice(2).join("/"),
      query: Object.fromEntries(url.searchParams),
      method: init.method ?? "GET",
      body,
    };
    calls.push(call);
    return handler(call);
  };
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

const ok = (payload) => Response.json(payload);
const graphError = (message, code, status = 400) =>
  Response.json({ error: { message, code } }, { status });

/** Route by exact path, then by RegExp; an unmatched call is a test failure. */
function routes(...entries) {
  return (call) => {
    for (const [matcher, respond] of entries) {
      if (
        matcher === call.path ||
        (matcher instanceof RegExp && matcher.test(call.path))
      ) {
        const response = respond(call);
        if (response) return response;
      }
    }
    throw new Error(`unexpected Graph call: ${call.method} ${call.path}`);
  };
}

async function publish({
  row = postRow(),
  channels,
  retryUncertain = false,
  autoPublish = false,
  connection = connectionRow(),
} = {}) {
  db.state.tables.posts = [row];
  db.state.tables.menaMetaConnections = connection ? [connection] : [];
  db.state.tables.menaPostActivityEvents = [];
  const recorded = [];
  const output = await publishPostToMeta(
    row,
    channels ?? row.channels,
    async (channel, result) => {
      recorded.push({ channel, ...result });
    },
    WORKSPACE,
    retryUncertain,
    autoPublish,
  );
  return {
    output,
    recorded,
    events: db.state.tables.menaPostActivityEvents,
  };
}

function eventTypes(events, channel) {
  return events
    .filter((event) => event.channel === channel)
    .map((event) => event.eventType);
}

// ---------------------------------------------------------------------------
// Facebook
// ---------------------------------------------------------------------------

test("a text post is published to the page feed and its permalink is read back", async () => {
  const graph = useGraph(
    routes(
      [
        `${PAGE}/feed`,
        (call) => {
          assert.equal(call.method, "POST");
          assert.equal(call.body.access_token, "page-token");
          assert.equal(call.body.message, "نص المنشور");
          assert.equal(call.body.published, "true");
          return ok({ id: "page-1_100" });
        },
      ],
      [
        "page-1_100",
        (call) => {
          assert.equal(call.method, "GET");
          assert.equal(call.query.fields, "permalink_url");
          return ok({ permalink_url: "https://facebook.com/page-1/posts/100" });
        },
      ],
    ),
  );
  try {
    const { output, recorded, events } = await publish({
      channels: ["facebook"],
    });

    assert.deepEqual(output.facebook, {
      status: "published",
      postId: "page-1_100",
      url: "https://facebook.com/page-1/posts/100",
    });
    // The marker is written before Meta is called, so an interrupted attempt
    // leaves evidence that the request may have been sent.
    assert.deepEqual(
      recorded.map((entry) => [entry.channel, entry.status, entry.reason]),
      [
        ["facebook", "publishing", "PUBLISH_RESULT_PENDING"],
        ["facebook", "published", undefined],
      ],
    );
    assert.ok(recorded[0].attemptedAt);
    assert.deepEqual(eventTypes(events, "facebook"), [
      "publish_attempt_started",
      "publish_succeeded",
    ]);
    assert.equal(events[1].details.externalPostId, "page-1_100");
    assert.equal(events[1].accountId, PAGE);
  } finally {
    graph.restore();
  }
});

test("the title is the message when the post has no body", async () => {
  const graph = useGraph(
    routes(
      [
        `${PAGE}/feed`,
        (call) =>
          ok({
            post_id:
              call.body.message === "عنوان المنشور" ? "page-1_101" : "wrong",
          }),
      ],
      ["page-1_101", () => ok({})],
    ),
  );
  try {
    const { output } = await publish({
      row: postRow({ body: "", channels: ["facebook"] }),
    });
    assert.equal(output.facebook.postId, "page-1_101");
  } finally {
    graph.restore();
  }
});

test("a single photo is uploaded with the caption and published", async () => {
  const graph = useGraph(
    routes(
      [
        `${PAGE}/photos`,
        (call) => {
          assert.equal(call.body.caption, "نص المنشور");
          assert.equal(call.body.published, "true");
          assert.match(call.body.source, /^file:.*\.jpg:/);
          return ok({ id: "photo-1" });
        },
      ],
      ["photo-1", () => ok({ permalink_url: "https://facebook.com/photo-1" })],
    ),
  );
  try {
    const { output } = await publish({
      row: postRow({
        mediaUrls: [productMedia("jpg")],
        channels: ["facebook"],
      }),
    });
    // Bytes surrounding the storage Buffer view must never reach Meta.
    assert.match(await graph.calls[0].source.text(), /^media:[^!]+$/);
    assert.deepEqual(output.facebook, {
      status: "published",
      postId: "photo-1",
      url: "https://facebook.com/photo-1",
    });
  } finally {
    graph.restore();
  }
});

test("an album uploads unpublished photos, attaches them to one post, and reports what it left out", async () => {
  readMedia.mock.resetCalls();
  const uploads = [];
  const graph = useGraph(
    routes(
      [
        `${PAGE}/photos`,
        (call) => {
          assert.equal(readMedia.mock.callCount(), uploads.length + 1);
          uploads.push(call.body);
          return ok({ id: `photo-${uploads.length}` });
        },
      ],
      [
        `${PAGE}/feed`,
        (call) => {
          assert.equal(
            call.body["attached_media[0]"],
            JSON.stringify({ media_fbid: "photo-1" }),
          );
          assert.equal(
            call.body["attached_media[1]"],
            JSON.stringify({ media_fbid: "photo-2" }),
          );
          return ok({ post_id: "page-1_200" });
        },
      ],
      [
        "page-1_200",
        () => ok({ permalink_url: "https://facebook.com/page-1/posts/200" }),
      ],
    ),
  );
  try {
    const { output } = await publish({
      row: postRow({
        // A WebP image and an MP4 video are not Facebook photo-album media.
        mediaUrls: [
          productMedia("jpg"),
          productMedia("png"),
          productMedia("webp"),
          productMedia("mp4", "video"),
        ],
        channels: ["facebook"],
      }),
    });
    assert.equal(uploads.length, 2);
    assert.equal(readMedia.mock.callCount(), 2);
    assert.ok(uploads.every((body) => body.published === "false"));
    assert.equal(output.facebook.status, "published");
    assert.equal(output.facebook.postId, "page-1_200");
    assert.equal(
      output.facebook.reason,
      "FACEBOOK_UNSUPPORTED_MEDIA_OMITTED:2",
    );
  } finally {
    graph.restore();
  }
});

test("a lone MP4 is uploaded as a video", async () => {
  const graph = useGraph(
    routes(
      [
        `${PAGE}/videos`,
        (call) => {
          assert.equal(call.body.description, "نص المنشور");
          return ok({ id: "video-1" });
        },
      ],
      ["video-1", () => ok({ permalink_url: "https://facebook.com/video-1" })],
    ),
  );
  try {
    const { output } = await publish({
      row: postRow({
        mediaUrls: [productMedia("mp4", "video")],
        channels: ["facebook"],
      }),
    });
    assert.equal(output.facebook.status, "published");
    assert.equal(output.facebook.postId, "video-1");
  } finally {
    graph.restore();
  }
});

test("media Facebook cannot use at all fails the channel without calling Meta", async () => {
  const graph = useGraph(routes());
  try {
    const { output, recorded, events } = await publish({
      row: postRow({
        mediaUrls: [productMedia("webp")],
        channels: ["facebook"],
      }),
    });
    assert.deepEqual(output.facebook, {
      status: "failed",
      reason: "FACEBOOK_NO_SUPPORTED_MEDIA",
    });
    assert.equal(graph.calls.length, 0);
    // The marker is written first even when the send is refused locally.
    assert.deepEqual(
      recorded.map((entry) => entry.status),
      ["publishing", "failed"],
    );
    assert.deepEqual(eventTypes(events, "facebook"), [
      "publish_attempt_started",
      "publish_failed",
    ]);
  } finally {
    graph.restore();
  }
});

test("a response without a post id is uncertain, not failed", async () => {
  const graph = useGraph(routes([`${PAGE}/feed`, () => ok({})]));
  try {
    const { output } = await publish({ channels: ["facebook"] });
    assert.equal(output.facebook.status, "unknown");
    assert.equal(output.facebook.reason, "META_RESPONSE_MISSING_POST_ID");
    assert.ok(output.facebook.attemptedAt);
  } finally {
    graph.restore();
  }
});

test("a Graph rejection fails the channel and keeps the message Meta sent", async () => {
  const graph = useGraph(
    routes([`${PAGE}/feed`, () => graphError("Invalid parameter", 100)]),
  );
  try {
    const { output, events } = await publish({ channels: ["facebook"] });
    assert.equal(output.facebook.status, "failed");
    assert.equal(output.facebook.reason, "Invalid parameter");
    assert.deepEqual(eventTypes(events, "facebook"), [
      "publish_attempt_started",
      "publish_failed",
    ]);
  } finally {
    graph.restore();
  }
});

test("a network failure leaves the channel unknown and names the stage", async () => {
  const graph = useGraph(
    routes([
      `${PAGE}/feed`,
      () => {
        throw new TypeError("fetch failed");
      },
    ]),
  );
  try {
    const { output, events } = await publish({ channels: ["facebook"] });
    assert.equal(graph.calls.length, 1);
    assert.equal(output.facebook.status, "unknown");
    assert.equal(
      output.facebook.reason,
      "META_GRAPH_NETWORK_FAILED:facebook_feed_publish",
    );
    assert.deepEqual(eventTypes(events, "facebook"), [
      "publish_attempt_started",
      "publish_uncertain",
    ]);
  } finally {
    graph.restore();
  }
});

// ---------------------------------------------------------------------------
// Instagram
// ---------------------------------------------------------------------------

test("Instagram refuses a post without media before calling Meta", async () => {
  const graph = useGraph(routes());
  try {
    const { output } = await publish({ channels: ["instagram"] });
    assert.deepEqual(output.instagram, {
      status: "failed",
      reason: "INSTAGRAM_MEDIA_REQUIRED",
    });
    assert.equal(graph.calls.length, 0);
  } finally {
    graph.restore();
  }
});

test("a single image goes through container creation, readiness and media_publish", async () => {
  readMedia.mock.resetCalls();
  checkMedia.mock.resetCalls();
  const mediaId = productMedia("jpg");
  const graph = useGraph(
    routes(
      [
        `${INSTAGRAM}/media`,
        (call) => {
          assert.equal(call.body.caption, "نص المنشور");
          assert.equal(
            call.body.image_url,
            `https://media.example.test/api/social/products/public-media/${mediaId}?expires=${call.body.image_url.split("expires=")[1]}`,
          );
          return ok({ id: "container-1" });
        },
      ],
      [
        "container-1",
        (call) => {
          assert.equal(call.query.fields, "status_code,status");
          return ok({ status_code: "FINISHED" });
        },
      ],
      [
        `${INSTAGRAM}/media_publish`,
        (call) => {
          assert.equal(call.body.creation_id, "container-1");
          return ok({ id: "ig-post-1" });
        },
      ],
      ["ig-post-1", () => ok({ permalink: "https://instagram.com/p/abc/" })],
    ),
  );
  try {
    const { output } = await publish({
      row: postRow({ mediaUrls: [mediaId], channels: ["instagram"] }),
    });
    assert.equal(checkMedia.mock.callCount(), 1);
    assert.equal(readMedia.mock.callCount(), 0);
    assert.deepEqual(output.instagram, {
      status: "published",
      postId: "ig-post-1",
      url: "https://instagram.com/p/abc/",
    });
    assert.deepEqual(
      graph.calls.map((call) => `${call.method} ${call.path}`),
      [
        `POST ${INSTAGRAM}/media`,
        "GET container-1",
        `POST ${INSTAGRAM}/media_publish`,
        "GET ig-post-1",
      ],
    );
  } finally {
    graph.restore();
  }
});

test("a carousel creates and checks every child before the container", async () => {
  let childCount = 0;
  const graph = useGraph(
    routes(
      [
        `${INSTAGRAM}/media`,
        (call) => {
          if (call.body.is_carousel_item === "true") {
            childCount += 1;
            return ok({ id: `child-${childCount}` });
          }
          assert.equal(call.body.media_type, "CAROUSEL");
          assert.equal(call.body.children, "child-1,child-2");
          return ok({ id: "container-2" });
        },
      ],
      [/^child-\d$/, () => ok({ status_code: "FINISHED" })],
      ["container-2", () => ok({ status_code: "FINISHED" })],
      [`${INSTAGRAM}/media_publish`, () => ok({ id: "ig-post-2" })],
      [
        "ig-post-2",
        () => ok({ permalink: "https://instagram.com/p/carousel/" }),
      ],
    ),
  );
  try {
    const { output } = await publish({
      row: postRow({
        mediaUrls: [productMedia("jpg"), productMedia("png")],
        channels: ["instagram"],
      }),
    });
    assert.equal(output.instagram.status, "published");
    assert.equal(output.instagram.postId, "ig-post-2");
    assert.deepEqual(
      graph.calls.map((call) => `${call.method} ${call.path}`),
      [
        `POST ${INSTAGRAM}/media`,
        `POST ${INSTAGRAM}/media`,
        "GET child-1",
        "GET child-2",
        `POST ${INSTAGRAM}/media`,
        "GET container-2",
        `POST ${INSTAGRAM}/media_publish`,
        "GET ig-post-2",
      ],
    );
  } finally {
    graph.restore();
  }
});

test("a container Meta reports as errored fails without a publish call", async () => {
  const graph = useGraph(
    routes(
      [`${INSTAGRAM}/media`, () => ok({ id: "container-3" })],
      [
        "container-3",
        () => ok({ status_code: "ERROR", status: "Unsupported" }),
      ],
    ),
  );
  try {
    const { output } = await publish({
      row: postRow({
        mediaUrls: [productMedia("jpg")],
        channels: ["instagram"],
      }),
    });
    assert.deepEqual(output.instagram, {
      status: "failed",
      reason: "INSTAGRAM_MEDIA_PROCESSING_TIMEOUT",
    });
    assert.ok(
      !graph.calls.some((call) => call.path.endsWith("/media_publish")),
      "a failed container must not be published",
    );
  } finally {
    graph.restore();
  }
});

test("Instagram uses metadata.instagramBody as its caption and Facebook does not", async () => {
  const graph = useGraph(
    routes(
      [
        `${PAGE}/photos`,
        (call) => {
          assert.equal(call.body.caption, "نص المنشور");
          return ok({ id: "photo-300" });
        },
      ],
      ["photo-300", () => ok({})],
      [
        `${INSTAGRAM}/media`,
        (call) => {
          assert.equal(call.body.caption, "نص إنستغرام");
          return ok({ id: "container-4" });
        },
      ],
      ["container-4", () => ok({ status_code: "FINISHED" })],
      [`${INSTAGRAM}/media_publish`, () => ok({ id: "ig-post-4" })],
      ["ig-post-4", () => ok({})],
    ),
  );
  try {
    const { output } = await publish({
      row: postRow({
        mediaUrls: [productMedia("jpg")],
        metadata: { instagramBody: "نص إنستغرام" },
      }),
    });
    assert.equal(output.facebook.status, "published");
    assert.equal(output.instagram.status, "published");
  } finally {
    graph.restore();
  }
});

// ---------------------------------------------------------------------------
// The rules that must not bend
// ---------------------------------------------------------------------------

test("one channel's failure does not cancel the other's success (BR-06)", async () => {
  const graph = useGraph(
    routes(
      [`${PAGE}/feed`, () => ok({ id: "page-1_400" })],
      [
        "page-1_400",
        () => ok({ permalink_url: "https://facebook.com/page-1/posts/400" }),
      ],
    ),
  );
  try {
    // No media: Facebook publishes the text, Instagram refuses.
    const { output, events } = await publish();
    assert.equal(output.facebook.status, "published");
    assert.equal(output.instagram.status, "failed");
    assert.equal(output.instagram.reason, "INSTAGRAM_MEDIA_REQUIRED");
    assert.deepEqual(eventTypes(events, "facebook"), [
      "publish_attempt_started",
      "publish_succeeded",
    ]);
    assert.deepEqual(eventTypes(events, "instagram"), [
      "publish_attempt_started",
      "publish_failed",
    ]);
    assert.equal(
      events.find((event) => event.channel === "instagram").accountId,
      INSTAGRAM,
    );
  } finally {
    graph.restore();
  }
});

test("a channel that is already published is never sent again (BR-08)", async () => {
  const existing = {
    status: "published",
    postId: "page-1_500",
    url: "https://facebook.com/page-1/posts/500",
  };
  const graph = useGraph(
    routes(
      [`${INSTAGRAM}/media`, () => ok({ id: "container-5" })],
      ["container-5", () => ok({ status_code: "FINISHED" })],
      [`${INSTAGRAM}/media_publish`, () => ok({ id: "ig-post-5" })],
      ["ig-post-5", () => ok({})],
    ),
  );
  try {
    const { output, recorded, events } = await publish({
      row: postRow({
        mediaUrls: [productMedia("jpg")],
        publishResults: { facebook: existing },
      }),
    });
    assert.deepEqual(output.facebook, existing);
    assert.equal(output.instagram.status, "published");
    assert.ok(
      !graph.calls.some((call) => call.path.startsWith(`${PAGE}/`)),
      "Facebook must not be called again",
    );
    assert.ok(!recorded.some((entry) => entry.channel === "facebook"));
    assert.ok(!events.some((event) => event.channel === "facebook"));
  } finally {
    graph.restore();
  }
});

test("an uncertain Facebook result is not retried without the merchant's confirmation", async () => {
  const graph = useGraph(routes());
  try {
    const { output, recorded, events } = await publish({
      row: postRow({
        channels: ["facebook"],
        publishResults: {
          facebook: {
            status: "unknown",
            reason: "META_GRAPH_NETWORK_FAILED:container_status",
            attemptedAt: "2026-12-01T10:00:00.000Z",
          },
        },
      }),
    });
    assert.deepEqual(output.facebook, {
      status: "unknown",
      reason: "PREVIOUS_RESULT_UNCERTAIN",
      attemptedAt: "2026-12-01T10:00:00.000Z",
    });
    assert.equal(graph.calls.length, 0);
    assert.deepEqual(recorded, []);
    assert.deepEqual(events, []);
  } finally {
    graph.restore();
  }
});

test("a confirmed Facebook retry verifies first and adopts the post it finds", async () => {
  const graph = useGraph(
    routes([
      `${PAGE}/published_posts`,
      (call) => {
        assert.equal(
          call.query.since,
          String(
            Math.floor(Date.parse("2026-12-01T10:00:00.000Z") / 1000) - 60,
          ),
        );
        return ok({
          data: [
            { id: "page-1_600", message: "منشور آخر", permalink_url: "x" },
            {
              id: "page-1_601",
              message: "نص المنشور",
              permalink_url: "https://facebook.com/page-1/posts/601",
            },
          ],
          paging: {},
        });
      },
    ]),
  );
  try {
    const { output, recorded } = await publish({
      row: postRow({
        channels: ["facebook"],
        publishResults: {
          facebook: {
            status: "unknown",
            attemptedAt: "2026-12-01T10:00:00.000Z",
          },
        },
      }),
      retryUncertain: true,
    });
    assert.deepEqual(output.facebook, {
      status: "published",
      postId: "page-1_601",
      url: "https://facebook.com/page-1/posts/601",
    });
    assert.deepEqual(
      graph.calls.map((call) => `${call.method} ${call.path}`),
      [`GET ${PAGE}/published_posts`],
    );
    assert.deepEqual(
      recorded.map((entry) => entry.status),
      ["published"],
    );
  } finally {
    graph.restore();
  }
});

test("a confirmed Facebook retry publishes when verification finds nothing", async () => {
  const graph = useGraph(
    routes(
      [`${PAGE}/published_posts`, () => ok({ data: [], paging: {} })],
      [
        `${PAGE}/feed`,
        // The GET is the verification edge; the POST is the publish itself.
        (call) =>
          call.method === "GET"
            ? ok({ data: [], paging: {} })
            : ok({ id: "page-1_700" }),
      ],
      ["page-1_700", () => ok({})],
    ),
  );
  try {
    const { output } = await publish({
      row: postRow({
        channels: ["facebook"],
        publishResults: {
          facebook: {
            status: "unknown",
            attemptedAt: "2026-12-01T10:00:00.000Z",
          },
        },
      }),
      retryUncertain: true,
    });
    assert.equal(output.facebook.status, "published");
    assert.equal(output.facebook.postId, "page-1_700");
    assert.deepEqual(
      graph.calls.map((call) => `${call.method} ${call.path}`),
      [
        `GET ${PAGE}/published_posts`,
        `GET ${PAGE}/feed`,
        `POST ${PAGE}/feed`,
        "GET page-1_700",
      ],
    );
  } finally {
    graph.restore();
  }
});

test("a confirmed Facebook retry stays uncertain when the page cannot be searched", async () => {
  const graph = useGraph(
    routes(
      [`${PAGE}/published_posts`, () => graphError("permission denied", 10)],
      [`${PAGE}/feed`, () => graphError("permission denied", 10)],
    ),
  );
  try {
    const { output } = await publish({
      row: postRow({
        channels: ["facebook"],
        publishResults: {
          facebook: {
            status: "unknown",
            attemptedAt: "2026-12-01T10:00:00.000Z",
          },
        },
      }),
      retryUncertain: true,
    });
    assert.deepEqual(output.facebook, {
      status: "unknown",
      reason: "FACEBOOK_PAGES_READ_ENGAGEMENT_REQUIRED",
      attemptedAt: "2026-12-01T10:00:00.000Z",
    });
    assert.ok(
      !graph.calls.some((call) => call.method === "POST"),
      "nothing may be published while the earlier result is unverified",
    );
  } finally {
    graph.restore();
  }
});

test("an uncertain Instagram result needs confirmation, and a confirmed one is sent again", async () => {
  const uncertain = {
    status: "unknown",
    reason: "PREVIOUS_RESULT_UNCERTAIN",
    attemptedAt: "2026-12-01T10:00:00.000Z",
  };
  const blocked = await publish({
    row: postRow({
      channels: ["instagram"],
      mediaUrls: [productMedia("jpg")],
      publishResults: { instagram: uncertain },
    }),
  });
  assert.deepEqual(blocked.output.instagram, {
    status: "unknown",
    reason: "PREVIOUS_RESULT_UNCERTAIN",
  });

  const graph = useGraph(
    routes(
      [`${INSTAGRAM}/media`, () => ok({ id: "container-6" })],
      ["container-6", () => ok({ status_code: "FINISHED" })],
      [`${INSTAGRAM}/media_publish`, () => ok({ id: "ig-post-6" })],
      ["ig-post-6", () => ok({})],
    ),
  );
  try {
    const confirmed = await publish({
      row: postRow({
        channels: ["instagram"],
        mediaUrls: [productMedia("jpg")],
        publishResults: { instagram: uncertain },
      }),
      retryUncertain: true,
    });
    assert.equal(confirmed.output.instagram.status, "published");
  } finally {
    graph.restore();
  }
});

// ---------------------------------------------------------------------------
// Pre-flight: token expiry and publish scopes
// ---------------------------------------------------------------------------

test("an expired token fails every channel before a single Graph call", async () => {
  const graph = useGraph(routes());
  try {
    const { output, events } = await publish({
      connection: connectionRow({
        accessTokenExpiresAt: new Date(Date.now() - 60_000),
      }),
    });
    assert.deepEqual(output.facebook, {
      status: "failed",
      reason: "META_ACCESS_TOKEN_EXPIRED",
    });
    assert.deepEqual(output.instagram, {
      status: "failed",
      reason: "META_ACCESS_TOKEN_EXPIRED",
    });
    assert.equal(graph.calls.length, 0);
    assert.deepEqual(eventTypes(events, "facebook"), ["publish_failed"]);
    assert.deepEqual(eventTypes(events, "instagram"), ["publish_failed"]);
  } finally {
    graph.restore();
  }
});

test("a token inside the expiry margin is treated as expired", async () => {
  const graph = useGraph(routes());
  try {
    const { output } = await publish({
      channels: ["facebook"],
      connection: connectionRow({
        accessTokenExpiresAt: new Date(Date.now() + 30_000),
      }),
    });
    assert.equal(output.facebook.reason, "META_ACCESS_TOKEN_EXPIRED");
    assert.equal(graph.calls.length, 0);
  } finally {
    graph.restore();
  }
});

test("a missing publish scope fails only its own channel (BR-06)", async () => {
  const graph = useGraph(
    routes(
      [`${PAGE}/feed`, () => ok({ id: "page-1_800" })],
      ["page-1_800", () => ok({})],
    ),
  );
  try {
    const { output } = await publish({
      connection: connectionRow({
        grantedPermissions: BASE_SCOPES.filter(
          (scope) => scope !== "instagram_content_publish",
        ),
      }),
    });
    assert.equal(output.facebook.status, "published");
    assert.deepEqual(output.instagram, {
      status: "failed",
      reason: "META_PUBLISH_PERMISSION_MISSING:instagram_content_publish",
    });
  } finally {
    graph.restore();
  }
});

test("an uncertain channel stays uncertain when the connection cannot publish", async () => {
  const graph = useGraph(routes());
  try {
    const { output } = await publish({
      row: postRow({
        channels: ["instagram"],
        publishResults: {
          instagram: {
            status: "unknown",
            attemptedAt: "2026-12-01T10:00:00.000Z",
          },
        },
      }),
      retryUncertain: true,
      connection: connectionRow({
        accessTokenExpiresAt: new Date(Date.now() - 60_000),
      }),
    });
    // Downgrading this to `failed` would let the next attempt publish without
    // confirmation, although the earlier one may have reached Meta.
    assert.deepEqual(output.instagram, {
      status: "unknown",
      reason: "META_ACCESS_TOKEN_EXPIRED",
      attemptedAt: "2026-12-01T10:00:00.000Z",
    });
    assert.equal(graph.calls.length, 0);
  } finally {
    graph.restore();
  }
});

test("permissions are not enforced for a connection whose grants were never recorded", async () => {
  const graph = useGraph(
    routes(
      [`${PAGE}/feed`, () => ok({ id: "page-1_900" })],
      ["page-1_900", () => ok({})],
    ),
  );
  try {
    const { output } = await publish({
      channels: ["facebook"],
      connection: connectionRow({
        grantedPermissions: [],
        authorizationVerifiedAt: null,
      }),
    });
    assert.equal(output.facebook.status, "published");
  } finally {
    graph.restore();
  }
});

test("metaPublishPreflightIssue decides each case on its own", () => {
  const now = new Date("2026-12-03T12:00:00.000Z");
  const verified = (overrides = {}) => ({
    grantedPermissions: [...BASE_SCOPES],
    authorizationVerifiedAt: new Date("2026-11-01T00:00:00.000Z"),
    accessTokenExpiresAt: null,
    ...overrides,
  });

  assert.equal(metaPublishPreflightIssue("facebook", verified(), now), null);
  assert.equal(metaPublishPreflightIssue("instagram", verified(), now), null);
  // No expiry recorded is the normal case for a long-lived page token.
  assert.equal(
    metaPublishPreflightIssue(
      "facebook",
      verified({ accessTokenExpiresAt: null }),
      now,
    ),
    null,
  );
  assert.equal(
    metaPublishPreflightIssue(
      "facebook",
      verified({ accessTokenExpiresAt: new Date("2026-12-03T11:59:59.000Z") }),
      now,
    ),
    "META_ACCESS_TOKEN_EXPIRED",
  );
  assert.equal(
    metaPublishPreflightIssue(
      "facebook",
      verified({ accessTokenExpiresAt: new Date("2026-12-03T12:00:30.000Z") }),
      now,
    ),
    "META_ACCESS_TOKEN_EXPIRED",
  );
  assert.equal(
    metaPublishPreflightIssue(
      "facebook",
      verified({ accessTokenExpiresAt: new Date("2026-12-03T12:02:00.000Z") }),
      now,
    ),
    null,
  );
  assert.equal(
    metaPublishPreflightIssue(
      "facebook",
      verified({ grantedPermissions: ["pages_manage_posts"] }),
      now,
    ),
    "META_PUBLISH_PERMISSION_MISSING:pages_read_engagement",
  );
  assert.equal(
    metaPublishPreflightIssue(
      "instagram",
      verified({ grantedPermissions: ["instagram_content_publish"] }),
      now,
    ),
    "META_PUBLISH_PERMISSION_MISSING:instagram_basic",
  );
  assert.equal(
    metaPublishPreflightIssue(
      "facebook",
      verified({ grantedPermissions: [], authorizationVerifiedAt: null }),
      now,
    ),
    null,
  );
  assert.equal(
    metaPublishPreflightIssue(
      "whatsapp",
      verified({ grantedPermissions: [] }),
      now,
    ),
    null,
  );
});

// ---------------------------------------------------------------------------
// Guards and bookkeeping
// ---------------------------------------------------------------------------

test("a post from another workspace is refused", async () => {
  await assert.rejects(
    () =>
      publishPostToMeta(
        postRow({ workspaceId: "workspace-2" }),
        ["facebook"],
        async () => {},
        WORKSPACE,
      ),
    /POST_NOT_IN_WORKSPACE/,
  );
});

test("a post that is no longer in the workspace is refused", async () => {
  db.state.tables.posts = [];
  db.state.tables.menaMetaConnections = [connectionRow()];
  await assert.rejects(
    () => publishPostToMeta(postRow(), ["facebook"], async () => {}, WORKSPACE),
    /POST_NOT_IN_WORKSPACE/,
  );
});

test("publishing without a Meta connection is refused", async () => {
  await assert.rejects(
    () => publish({ connection: null }),
    /META_ACCOUNT_NOT_CONNECTED/,
  );
});

test("media that cannot be resolved fails every channel with the media reason", async () => {
  const graph = useGraph(routes());
  try {
    const foreign = `product-media-image-${workspaceMediaKey("workspace-2")}-${randomUUID()}-jpg`;
    const { output, recorded } = await publish({
      row: postRow({ mediaUrls: [foreign] }),
    });
    assert.deepEqual(output.facebook, {
      status: "failed",
      reason: "PRODUCT_MEDIA_UNAVAILABLE",
    });
    assert.deepEqual(output.instagram, {
      status: "failed",
      reason: "PRODUCT_MEDIA_UNAVAILABLE",
    });
    assert.equal(graph.calls.length, 0);
    // No attempt marker: nothing was sent, so nothing is uncertain.
    assert.deepEqual(recorded, [
      {
        channel: "facebook",
        status: "failed",
        reason: "PRODUCT_MEDIA_UNAVAILABLE",
      },
      {
        channel: "instagram",
        status: "failed",
        reason: "PRODUCT_MEDIA_UNAVAILABLE",
      },
    ]);
  } finally {
    graph.restore();
  }
});

test("auto-publish attempts are attributed to the system, manual ones to the owner", async () => {
  const graph = useGraph(
    routes(
      [`${PAGE}/feed`, () => ok({ id: "page-1_1000" })],
      ["page-1_1000", () => ok({})],
    ),
  );
  try {
    const manual = await publish({ channels: ["facebook"] });
    assert.ok(manual.events.every((event) => event.actorId === OWNER));

    const automatic = await publish({
      channels: ["facebook"],
      autoPublish: true,
    });
    assert.ok(
      automatic.events.every(
        (event) => event.actorId === "system:auto-publish",
      ),
    );
  } finally {
    graph.restore();
  }
});

// ---------------------------------------------------------------------------
// verifyFacebookPublishStatus
// ---------------------------------------------------------------------------

test("verification finds the post on the page and reports it as published", async () => {
  const row = postRow({
    status: "failed",
    channels: ["facebook"],
    publishResults: {
      facebook: { status: "unknown", attemptedAt: "2026-12-01T10:00:00.000Z" },
    },
  });
  db.state.tables.posts = [row];
  db.state.tables.menaMetaConnections = [connectionRow()];
  const graph = useGraph(
    routes(
      [`${PAGE}/published_posts`, () => ok({ data: [], paging: {} })],
      [
        `${PAGE}/feed`,
        () =>
          ok({
            data: [
              {
                id: "page-1_1100",
                message: "نص المنشور",
                permalink_url: "https://facebook.com/page-1/posts/1100",
              },
            ],
            paging: {},
          }),
      ],
    ),
  );
  try {
    const verification = await verifyFacebookPublishStatus(row, WORKSPACE);
    assert.deepEqual(verification, {
      status: "found",
      result: {
        status: "published",
        postId: "page-1_1100",
        url: "https://facebook.com/page-1/posts/1100",
      },
    });
  } finally {
    graph.restore();
  }
});

test("verification that completes both edges without a match reports not-found", async () => {
  const row = postRow({ status: "failed", channels: ["facebook"] });
  db.state.tables.posts = [row];
  db.state.tables.menaMetaConnections = [connectionRow()];
  const graph = useGraph(
    routes(
      [`${PAGE}/published_posts`, () => ok({ data: [], paging: {} })],
      [`${PAGE}/feed`, () => ok({ data: [], paging: {} })],
    ),
  );
  try {
    assert.deepEqual(await verifyFacebookPublishStatus(row, WORKSPACE), {
      status: "not-found",
    });
  } finally {
    graph.restore();
  }
});

test("verification that cannot read the feed reports unavailable with the reason", async () => {
  const row = postRow({ status: "failed", channels: ["facebook"] });
  db.state.tables.posts = [row];
  db.state.tables.menaMetaConnections = [connectionRow()];
  const graph = useGraph(
    routes(
      [`${PAGE}/published_posts`, () => graphError("permission denied", 10)],
      [`${PAGE}/feed`, () => graphError("permission denied", 10)],
    ),
  );
  try {
    assert.deepEqual(await verifyFacebookPublishStatus(row, WORKSPACE), {
      status: "unavailable",
      reason: "FACEBOOK_PAGES_READ_ENGAGEMENT_REQUIRED",
    });
  } finally {
    graph.restore();
  }
});

test("invalid media cannot downgrade published or uncertain channels", async () => {
  const foreign = `product-media-image-${workspaceMediaKey("workspace-2")}-${randomUUID()}-jpg`;
  for (const status of ["unknown", "publishing"]) {
    const publishResults = {
      facebook: { status: "published", postId: "page-1_42" },
      instagram: { status, attemptedAt: new Date().toISOString() },
    };
    const { output, recorded } = await publish({
      row: postRow({ mediaUrls: [foreign], publishResults }),
    });
    assert.deepEqual(output, publishResults);
    assert.deepEqual(recorded, []);
  }
});

test("Instagram publish without an ID remains uncertain", async () => {
  const graph = useGraph(
    routes(
      [`${INSTAGRAM}/media`, () => ok({ id: "container-x" })],
      ["container-x", () => ok({ status_code: "FINISHED" })],
      [`${INSTAGRAM}/media_publish`, () => ok({})],
    ),
  );
  try {
    const { output, recorded } = await publish({
      row: postRow({
        mediaUrls: [productMedia("jpg")],
        channels: ["instagram"],
      }),
    });
    assert.equal(output.instagram.status, "unknown");
    assert.equal(output.instagram.reason, "META_RESPONSE_MISSING_POST_ID");
    assert.ok(output.instagram.attemptedAt);
    assert.equal(recorded.at(-1).status, "unknown");
  } finally {
    graph.restore();
  }
});

test("result persistence errors do not write a second Graph outcome", async () => {
  const graph = useGraph(
    routes(
      [`${PAGE}/feed`, () => ok({ id: "page-1_42" })],
      ["page-1_42", () => ok({})],
    ),
  );
  try {
    const row = postRow({ channels: ["facebook"], mediaUrls: [] });
    db.state.tables.posts = [row];
    db.state.tables.menaMetaConnections = [connectionRow()];
    const statuses = [];
    await assert.rejects(
      publishPostToMeta(
        row,
        row.channels,
        async (_, result) => {
          statuses.push(result.status);
          if (result.status === "published") throw new Error("save failed");
        },
        WORKSPACE,
      ),
      /save failed/,
    );
    assert.deepEqual(statuses, ["publishing", "published"]);
  } finally {
    graph.restore();
  }
});

test("malformed Graph replies never trigger a second write", async () => {
  for (const stage of ["facebook_feed_publish", "facebook_media_upload"]) {
    const graph = useGraph(() => new Response("{broken", { status: 502 }));
    try {
      const mediaUrls =
        stage === "facebook_media_upload" ? [productMedia("jpg")] : [];
      const { output } = await publish({
        row: postRow({ mediaUrls }),
        channels: ["facebook"],
      });
      assert.equal(output.facebook.status, "unknown");
      assert.equal(
        output.facebook.reason,
        `META_INVALID_JSON_RESPONSE:${stage}:502`,
      );
      assert.equal(graph.calls.length, 1);
    } finally {
      graph.restore();
    }
  }
});

test("resuming an interrupted Instagram publish does not resend it", async () => {
  const graph = useGraph(
    routes(
      [`${INSTAGRAM}/media`, () => ok({ id: "resume-container" })],
      ["resume-container", () => ok({ status_code: "FINISHED" })],
      [`${INSTAGRAM}/media_publish`, () => ok({ id: "already-live" })],
      ["already-live", () => ok({})],
    ),
  );
  try {
    const row = postRow({
      channels: ["instagram"],
      mediaUrls: [productMedia("jpg")],
    });
    db.state.tables.posts = [row];
    db.state.tables.menaMetaConnections = [connectionRow()];
    let saved;
    await assert.rejects(
      publishPostToMeta(
        row,
        row.channels,
        async (_, result) => {
          if (result.status === "published")
            throw new Error("interrupted before save");
          saved = result;
        },
        WORKSPACE,
      ),
      /interrupted before save/,
    );
    assert.equal(saved.status, "publishing");
    const { output } = await publish({
      row: { ...row, publishResults: { instagram: saved } },
    });
    assert.equal(output.instagram.status, "unknown");
    assert.equal(
      graph.calls.filter((call) => call.path.endsWith("/media_publish")).length,
      1,
    );
  } finally {
    graph.restore();
  }
});

test("a missing album item blocks all uploads during preflight", async () => {
  readMedia.mock.resetCalls();
  checkMedia.mock.resetCalls();
  checkMedia.mock.mockImplementationOnce(async () => false, 1);
  const graph = useGraph(routes());
  try {
    const { output } = await publish({
      row: postRow({
        mediaUrls: [productMedia(), productMedia()],
        channels: ["facebook"],
      }),
    });
    assert.equal(output.facebook.reason, "MEDIA_FILE_MISSING");
    assert.equal(readMedia.mock.callCount(), 0);
    assert.equal(graph.calls.length, 0);
  } finally {
    graph.restore();
  }
});

test("a failed read after preflight is not an uncertain Facebook write", async () => {
  readMedia.mock.mockImplementationOnce(async () => {
    throw new Error("storage unavailable");
  });
  const graph = useGraph(routes());
  try {
    const { output } = await publish({
      row: postRow({ mediaUrls: [productMedia()], channels: ["facebook"] }),
    });
    assert.equal(output.facebook.status, "failed");
    assert.equal(output.facebook.reason, "MEDIA_READ_FAILED");
    assert.equal(graph.calls.length, 0);
  } finally {
    graph.restore();
  }
});

test("Instagram retries container creation but never repeats the final write", async () => {
  let creations = 0;
  const graph = useGraph(
    routes(
      [
        `${INSTAGRAM}/media`,
        () => {
          if (++creations === 1) throw new TypeError("temporary disconnect");
          return ok({ id: "retry-container" });
        },
      ],
      ["retry-container", () => ok({ status_code: "FINISHED" })],
      [
        `${INSTAGRAM}/media_publish`,
        () => {
          throw new TypeError("response lost");
        },
      ],
    ),
  );
  try {
    const { output } = await publish({
      row: postRow({ channels: ["instagram"], mediaUrls: [productMedia()] }),
    });
    assert.equal(output.instagram.status, "unknown");
    assert.equal(
      output.instagram.reason,
      "META_GRAPH_NETWORK_FAILED:media_publish",
    );
    assert.deepEqual(
      graph.calls.map((call) => call.path),
      [
        `${INSTAGRAM}/media`,
        `${INSTAGRAM}/media`,
        "retry-container",
        `${INSTAGRAM}/media_publish`,
      ],
    );
  } finally {
    graph.restore();
  }
});
