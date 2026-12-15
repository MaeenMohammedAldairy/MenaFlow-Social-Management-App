import assert from "node:assert/strict";
import { mock, test } from "node:test";

const table = (name) =>
  new Proxy(
    { __name: name },
    {
      get: (target, field) =>
        field === "__name" ? target.__name : (row) => row[name]?.[field],
    },
  );
const selections = table("selections"),
  groups = table("groups"),
  messages = table("messages"),
  media = table("media");
const rows = { selections: [], groups: [], messages: [], media: [] };
const visited = [];
class Query {
  constructor(projection, distinct = false) {
    this.projection = projection;
    this.distinct = distinct;
    this.predicate = () => true;
  }
  from(source) {
    this.name = source.__name;
    return this;
  }
  innerJoin(source, predicate) {
    this.join = { name: source.__name, predicate };
    return this;
  }
  where(predicate) {
    this.predicate = predicate;
    return this;
  }
  orderBy(...ordering) {
    this.ordering = ordering;
    return this;
  }
  limit(limit) {
    this.max = limit;
    return this;
  }
  then(resolve, reject) {
    let result = rows[this.name].map((row) => ({ [this.name]: row }));
    if (this.join)
      result = result.flatMap((row) =>
        rows[this.join.name]
          .map((joined) => ({ ...row, [this.join.name]: joined }))
          .filter(this.join.predicate),
      );
    result = result.filter(this.predicate);
    if (this.ordering)
      result = result.sort((a, b) => {
        for (const { field, direction } of this.ordering) {
          const left = field(a),
            right = field(b);
          if (left == null || right == null) {
            if (left === right) continue;
            const nullsFirst = direction < 0;
            return left == null ? (nullsFirst ? -1 : 1) : nullsFirst ? 1 : -1;
          }
          if (left < right) return -direction;
          if (left > right) return direction;
        }
        return 0;
      });
    result = result.map((row) =>
      this.projection
        ? Object.fromEntries(
            Object.entries(this.projection).map(([key, field]) => [
              key,
              field(row),
            ]),
          )
        : row[this.name],
    );
    if (this.distinct)
      result = [
        ...new Map(result.map((row) => [JSON.stringify(row), row])).values(),
      ];
    return Promise.resolve(result.slice(0, this.max)).then(resolve, reject);
  }
}
const drizzle = await import("drizzle-orm");
const val = (field, row) => (typeof field === "function" ? field(row) : field);
mock.module("drizzle-orm", {
  namedExports: {
    ...drizzle,
    and:
      (...items) =>
      (row) =>
        items.filter(Boolean).every((predicate) => predicate(row)),
    or:
      (...items) =>
      (row) =>
        items.filter(Boolean).some((predicate) => predicate(row)),
    eq: (left, right) => (row) =>
      val(left, row) != null &&
      val(right, row) != null &&
      val(left, row) === val(right, row),
    gt: (left, right) => (row) => val(left, row) > val(right, row),
    inArray: (field, values) => (row) => values.includes(val(field, row)),
    asc: (field) => ({ field, direction: 1 }),
    desc: (field) => ({ field, direction: -1 }),
    sql: (parts, ...values) => {
      if (parts.join("?").includes("coalesce")) {
        return (row) => values[0](row) ?? values[1](row);
      }
      if (parts.join("") === "now() + interval '15 minutes'")
        return drizzle.sql(parts, ...values);
      throw new Error(`unexpected SQL in auto-accept test: ${parts.join("?")}`);
    },
  },
});
mock.module("@workspace/db", {
  namedExports: {
    db: {
      select: (projection) => new Query(projection),
      selectDistinct: (projection) => new Query(projection, true),
    },
    menaWhatsAppGroupSelections: selections,
    menaWhatsAppGroups: groups,
    menaWhatsAppMessages: messages,
    menaWhatsAppMessageMedia: media,
  },
});
const capturedMessages = [];
const passOrder = [];
mock.module("./whatsapp-content-associations.ts", {
  namedExports: {
    autoAcceptWhatsAppSuggestions: async ({
      workspaceId,
      groupId,
      messages,
    }) => {
      passOrder.push("time-rules");
      visited.push(`${workspaceId}:${groupId}`);
      capturedMessages.push({
        workspaceId,
        groupId,
        ids: (messages ?? []).map((message) => message.id),
      });
      return { acceptedCount: 0, messageIds: [] };
    },
  },
});
const visionCalls = [];
mock.module("./whatsapp-vision-grouping.ts", {
  namedExports: {
    runWhatsAppVisionGroupingForGroup: async (input) => {
      passOrder.push("vision");
      visionCalls.push(input);
      return {
        mode: input.mode,
        images: 0,
        read: 0,
        reused: 0,
        auto: 0,
        review: 0,
        orphan: 0,
        linked: [],
      };
    },
    WHATSAPP_VISION_GROUPING_MAX_CALLS_PER_PASS: 4,
  },
});
mock.module("./logger.ts", {
  namedExports: { logger: { info() {}, warn() {} } },
});
const { autoAcceptWhatsAppAssociationsForWorkspace } =
  await import("./whatsapp-association-auto-accept.ts");

function seed(workspaceId, count) {
  for (let i = 0; i < count; i++) {
    const groupId = `group-${String(i).padStart(3, "0")}`;
    rows.groups.push({
      id: groupId,
      workspaceId,
      instanceName: "instance",
      parentGroupId: null,
    });
    rows.selections.push({
      id: `${workspaceId}-${groupId}`,
      workspaceId,
      instanceName: "instance",
      groupId,
      selected: true,
      updatedAt: new Date(i),
    });
    for (let n = 0; n < 2; n++)
      rows.messages.push({
        id: `${workspaceId}-${groupId}-${n}`,
        workspaceId,
        instanceName: "instance",
        groupId,
        messageStatus: "received",
        messageTimestamp: new Date(i),
        createdAt: new Date(i),
      });
  }
}

test("selected groups rotate without starving groups beyond the first page or crossing workspaces", async () => {
  seed("workspace-a", 45);
  seed("workspace-b", 3);
  for (let i = 0; i < 3; i++)
    await autoAcceptWhatsAppAssociationsForWorkspace("workspace-a");
  assert.equal(new Set(visited).size, 45);
  assert.ok(visited.every((item) => item.startsWith("workspace-a:")));
  await autoAcceptWhatsAppAssociationsForWorkspace("workspace-b");
  assert.equal(
    visited.filter((item) => item.startsWith("workspace-b:")).length,
    3,
  );
  await autoAcceptWhatsAppAssociationsForWorkspace("workspace-a");
  assert.equal(
    visited.filter((item) => item.startsWith("workspace-a:")).length,
    65,
  );
});

test("rotation survives removal of the cursor row and ignores deselected groups", async () => {
  seed("workspace-c", 23);
  await autoAcceptWhatsAppAssociationsForWorkspace("workspace-c");
  const cursorId = "workspace-c-group-019";
  rows.selections = rows.selections.filter((row) => row.id !== cursorId);
  rows.selections.find((row) => row.id === "workspace-c-group-020").selected =
    false;
  const before = visited.length;
  await autoAcceptWhatsAppAssociationsForWorkspace("workspace-c");
  assert.deepEqual(visited.slice(before), [
    "workspace-c:group-021",
    "workspace-c:group-022",
  ]);
});

test("selected communities cover announcement children, deduplicate direct selection, and isolate workspace and instance", async () => {
  const workspaceId = "community-test";
  rows.groups.push(
    {
      id: "parent",
      workspaceId,
      instanceName: "instance",
      parentGroupId: null,
    },
    {
      id: "child-a",
      workspaceId,
      instanceName: "instance",
      parentGroupId: "parent",
    },
    {
      id: "child-b",
      workspaceId,
      instanceName: "instance",
      parentGroupId: "parent",
    },
    {
      id: "foreign-instance",
      workspaceId,
      instanceName: "other",
      parentGroupId: "parent",
    },
    {
      id: "foreign-workspace",
      workspaceId: "foreign",
      instanceName: "instance",
      parentGroupId: "parent",
    },
  );
  rows.selections.push(
    {
      id: "s-parent",
      workspaceId,
      instanceName: "instance",
      groupId: "parent",
      selected: true,
    },
    {
      id: "s-child",
      workspaceId,
      instanceName: "instance",
      groupId: "child-a",
      selected: true,
    },
  );
  for (const group of rows.groups.filter((item) =>
    ["child-a", "child-b", "foreign-instance", "foreign-workspace"].includes(
      item.id,
    ),
  )) {
    for (let i = 0; i < 2; i++)
      rows.messages.push({
        id: `${group.id}-${i}`,
        workspaceId: group.workspaceId,
        instanceName: group.instanceName,
        groupId: group.id,
        messageStatus: "received",
        messageTimestamp: new Date(),
        createdAt: new Date(),
      });
  }
  const before = visited.length;
  await autoAcceptWhatsAppAssociationsForWorkspace(workspaceId);
  assert.deepEqual(visited.slice(before), [
    "community-test:child-a",
    "community-test:child-b",
  ]);
});

test("a large selected community rotates through children without starvation", async () => {
  const workspaceId = "large-community";
  rows.groups.push({
    id: "parent",
    workspaceId,
    instanceName: "instance",
    parentGroupId: null,
  });
  rows.selections.push({
    id: "parent-s",
    workspaceId,
    instanceName: "instance",
    groupId: "parent",
    selected: true,
  });
  for (let n = 0; n < 45; n++) {
    const groupId = `child-${String(n).padStart(3, "0")}`;
    rows.groups.push({
      id: groupId,
      workspaceId,
      instanceName: "instance",
      parentGroupId: "parent",
    });
    for (let i = 0; i < 2; i++)
      rows.messages.push({
        id: `${groupId}-${i}`,
        workspaceId,
        instanceName: "instance",
        groupId,
        messageStatus: "received",
        messageTimestamp: new Date(),
        createdAt: new Date(),
      });
  }
  const before = visited.length;
  for (let i = 0; i < 3; i++)
    await autoAcceptWhatsAppAssociationsForWorkspace(workspaceId);
  assert.equal(new Set(visited.slice(before)).size, 45);
});

test("the recency window sorts nullable provider timestamps by creation time instead of letting nulls crowd out recent messages", async () => {
  const workspaceId = "workspace-null-provider-time";
  const groupId = "group-null-provider-time";
  const groupJid = "null-provider-time@g.us";
  const baseTime = Date.parse("2026-12-01T00:00:00.000Z");
  rows.groups.push({
    id: groupId,
    workspaceId,
    instanceName: "instance",
    parentGroupId: null,
  });
  rows.selections.push({
    id: "selection-null-provider-time",
    workspaceId,
    instanceName: "instance",
    groupId,
    selected: true,
  });
  for (let index = 0; index < 65; index++) {
    const createdAt = new Date(baseTime + index * 1000);
    rows.messages.push({
      id: `null-time-${index}`,
      workspaceId,
      instanceName: "instance",
      groupId,
      groupJid,
      remoteMessageId: `remote-null-time-${index}`,
      replyToRemoteId: null,
      messageStatus: "received",
      messageTimestamp: null,
      createdAt,
    });
  }
  for (let index = 0; index < 60; index++) {
    const sentAt = new Date(baseTime + (index + 65) * 1000);
    rows.messages.push({
      id: `valid-time-${index}`,
      workspaceId,
      instanceName: "instance",
      groupId,
      groupJid,
      remoteMessageId: `remote-valid-time-${index}`,
      replyToRemoteId: null,
      messageStatus: "received",
      messageTimestamp: sentAt,
      createdAt: sentAt,
    });
  }

  capturedMessages.length = 0;
  await autoAcceptWhatsAppAssociationsForWorkspace(workspaceId);
  const pass = capturedMessages.find((entry) => entry.groupId === groupId);
  assert.ok(pass, "expected the pass to run for group-null-provider-time");
  assert.equal(pass.ids.length, 60);
  assert.ok(pass.ids.includes("valid-time-59"));
  assert.ok(!pass.ids.some((id) => id.startsWith("null-time-")));
});

test("explicit reply targets survive the bounded query for a high-volume reply thread", async () => {
  const workspaceId = "workspace-reply-flood";
  const groupId = "group-reply-flood";
  const baseTime = Date.parse("2026-12-02T00:00:00.000Z");
  rows.groups.push({
    id: groupId,
    workspaceId,
    instanceName: "instance",
    parentGroupId: null,
  });
  rows.selections.push({
    id: "selection-reply-flood",
    workspaceId,
    instanceName: "instance",
    groupId,
    selected: true,
  });
  rows.messages.push({
    id: "old-target",
    workspaceId,
    instanceName: "instance",
    groupId,
    remoteMessageId: "remote-old-target",
    replyToRemoteId: null,
    senderId: "seller",
    messageStatus: "received",
    messageTimestamp: new Date(baseTime - 24 * 60 * 60_000),
    createdAt: new Date(baseTime - 24 * 60 * 60_000),
    textBody: "عرض المنتج الأصلي بسعر 250 ريال",
    caption: null,
    mediaAvailable: false,
  });

  // The top-of-window seed is the subject of 501 older replies. In the old
  // single OR + ASC + LIMIT query, these rows could fill the peer cap before
  // the exact old target of a recent reply was returned.
  for (let index = 0; index < 60; index++) {
    const createdAt = new Date(baseTime + index * 1000);
    rows.messages.push({
      id: `recent-seed-${index}`,
      workspaceId,
      instanceName: "instance",
      groupId,
      remoteMessageId: `remote-recent-seed-${index}`,
      replyToRemoteId: index === 59 ? "remote-old-target" : null,
      senderId: index === 59 ? "buyer" : "seller",
      messageStatus: "received",
      messageTimestamp: createdAt,
      createdAt,
      textBody: index === 59 ? "هل المنتج متوفر؟" : null,
      caption: null,
      mediaAvailable: false,
    });
  }
  for (let index = 0; index < 501; index++) {
    const createdAt = new Date(baseTime - (60_000 + index * 1000));
    rows.messages.push({
      id: `old-reply-${index}`,
      workspaceId,
      instanceName: "instance",
      groupId,
      remoteMessageId: `remote-old-reply-${index}`,
      replyToRemoteId: "remote-recent-seed-0",
      senderId: "buyer",
      messageStatus: "received",
      messageTimestamp: null,
      createdAt,
      textBody: null,
      caption: null,
      mediaAvailable: false,
    });
  }

  capturedMessages.length = 0;
  await autoAcceptWhatsAppAssociationsForWorkspace(workspaceId);
  const pass = capturedMessages.find((entry) => entry.groupId === groupId);
  assert.ok(pass, "expected the pass to run for the reply-flood group");
  assert.ok(pass.ids.includes("recent-seed-59"));
  assert.ok(
    pass.ids.includes("old-target"),
    "the exact referenced parent must not be evicted by reply volume",
  );
});

test("an explicit reply to a message older than the recency window is still surfaced to the pairer", async () => {
  const workspaceId = "workspace-p5";
  const groupId = "group-p5";
  rows.groups.push({
    id: groupId,
    workspaceId,
    instanceName: "instance",
    parentGroupId: null,
  });
  rows.selections.push({
    id: "s-p5",
    workspaceId,
    instanceName: "instance",
    groupId,
    selected: true,
  });
  rows.messages.push({
    id: "offer-ancient",
    workspaceId,
    instanceName: "instance",
    groupId,
    remoteMessageId: "remote-ancient",
    replyToRemoteId: null,
    senderId: "seller",
    messageStatus: "received",
    messageTimestamp: new Date("2026-01-01T00:00:00Z"),
    createdAt: new Date("2026-01-01T00:00:00Z"),
    textBody: "ساعة NAVIFORCE بسعر 250 ريال",
    caption: null,
    mediaAvailable: false,
  });
  for (let i = 0; i < 65; i++) {
    rows.messages.push({
      id: `filler-${i}`,
      workspaceId,
      instanceName: "instance",
      groupId,
      remoteMessageId: `remote-filler-${i}`,
      replyToRemoteId: null,
      senderId: "seller-2",
      messageStatus: "received",
      messageTimestamp: new Date(Date.now() - (65 - i) * 60_000),
      createdAt: new Date(Date.now() - (65 - i) * 60_000),
      textBody: `filler ${i}`,
      caption: null,
      mediaAvailable: false,
    });
  }
  rows.messages.push({
    id: "reply-recent",
    workspaceId,
    instanceName: "instance",
    groupId,
    remoteMessageId: "remote-reply-recent",
    replyToRemoteId: "remote-ancient",
    senderId: "customer",
    messageStatus: "received",
    messageTimestamp: new Date(),
    createdAt: new Date(),
    textBody: "أكدي التوصيل مجاني؟",
    caption: null,
    mediaAvailable: false,
  });
  capturedMessages.length = 0;
  await autoAcceptWhatsAppAssociationsForWorkspace(workspaceId);
  const pass = capturedMessages.find((entry) => entry.groupId === groupId);
  assert.ok(pass, "expected the pass to run for group-p5");
  assert.ok(
    pass.ids.includes("reply-recent"),
    "the window member must be passed",
  );
  assert.ok(
    pass.ids.includes("offer-ancient"),
    "the replied-to offer outside the recency window must be surfaced as a peer",
  );
});

test("content grouping runs before the time rules, with no configuration at all", async () => {
  const workspaceId = "workspace-vision-default";
  const groupId = "group-vision-default";
  rows.groups.push({
    id: groupId,
    workspaceId,
    instanceName: "instance",
    parentGroupId: null,
  });
  rows.selections.push({
    id: "s-vision-default",
    workspaceId,
    instanceName: "instance",
    groupId,
    selected: true,
  });
  for (let index = 0; index < 2; index++) {
    rows.messages.push({
      id: `vision-default-${index}`,
      workspaceId,
      instanceName: "instance",
      groupId,
      messageStatus: "received",
      messageTimestamp: new Date(),
      createdAt: new Date(),
    });
  }
  visionCalls.length = 0;
  passOrder.length = 0;
  await autoAcceptWhatsAppAssociationsForWorkspace(workspaceId);
  assert.equal(visionCalls.length, 1);
  assert.equal(visionCalls[0].mode, "live");
  assert.equal(visionCalls[0].groupId, groupId);
  assert.deepEqual(
    visionCalls[0].messages.map((message) => message.id),
    ["vision-default-1", "vision-default-0"],
  );
  assert.deepEqual(passOrder, ["vision", "time-rules"]);
  // One budget for the whole workspace pass, shared by every group it visits.
  assert.equal(typeof visionCalls[0].budget.remainingCalls, "number");
});

test("the pass can still be switched off with a flag", async () => {
  const workspaceId = "workspace-vision-off";
  const groupId = "group-vision-off";
  rows.groups.push({
    id: groupId,
    workspaceId,
    instanceName: "instance",
    parentGroupId: null,
  });
  rows.selections.push({
    id: "s-vision-off",
    workspaceId,
    instanceName: "instance",
    groupId,
    selected: true,
  });
  for (let index = 0; index < 2; index++) {
    rows.messages.push({
      id: `vision-off-${index}`,
      workspaceId,
      instanceName: "instance",
      groupId,
      messageStatus: "received",
      messageTimestamp: new Date(),
      createdAt: new Date(),
    });
  }
  process.env.WHATSAPP_VISION_GROUPING_ENABLED = "false";
  try {
    visionCalls.length = 0;
    await autoAcceptWhatsAppAssociationsForWorkspace(workspaceId);
    assert.equal(visionCalls.length, 0);
  } finally {
    delete process.env.WHATSAPP_VISION_GROUPING_ENABLED;
  }
});

test("visionBudget is shared across all groups in one workspace pass and respects skipVisionModelCalls", async () => {
  const previousFast = process.env.WHATSAPP_PRODUCT_FAST_QUEUE;
  process.env.WHATSAPP_PRODUCT_FAST_QUEUE = "true";
  const workspaceId = "workspace-vision-budget";
  for (const groupId of ["g-b1", "g-b2"]) {
    rows.groups.push({
      id: groupId,
      workspaceId,
      instanceName: "instance",
      parentGroupId: null,
    });
    rows.selections.push({
      id: `sel-${groupId}`,
      workspaceId,
      instanceName: "instance",
      groupId,
      selected: true,
    });
    for (let index = 0; index < 2; index++) {
      rows.messages.push({
        id: `${groupId}-m-${index}`,
        workspaceId,
        instanceName: "instance",
        groupId,
        mediaAvailable: true,
        messageStatus: "received",
        messageTimestamp: new Date(),
        createdAt: new Date(),
      });
    }
  }
  const seenRemaining = [];
  visionCalls.length = 0;
  // Simulate the first group consuming the entire 4-call budget.
  const originalPush = visionCalls.push.bind(visionCalls);
  visionCalls.push = (...items) => {
    for (const item of items) {
      seenRemaining.push(item.budget.remainingCalls);
      item.budget.remainingCalls = 0;
    }
    return originalPush(...items);
  };
  try {
    await autoAcceptWhatsAppAssociationsForWorkspace(workspaceId);
    assert.deepEqual(
      seenRemaining,
      [4, 0],
      "second group must NOT reset the exhausted workspace vision budget",
    );

    seenRemaining.length = 0;
    await autoAcceptWhatsAppAssociationsForWorkspace(workspaceId, {
      skipVisionModelCalls: true,
    });
    assert.deepEqual(
      seenRemaining,
      [0, 0],
      "skipVisionModelCalls starts the workspace pass with zero model calls",
    );
    await autoAcceptWhatsAppAssociationsForWorkspace(workspaceId);
    assert.equal(
      visionCalls[4].groupId,
      "g-b2",
      "denied groups get a turn even after a paused pass",
    );
    assert.deepEqual(
      seenRemaining.slice(-2),
      [0, 0],
      "a fast scan cannot refill the same minute's allowance",
    );
    const now = Date.now();
    const clock = mock.method(Date, "now", () => now + 60001);
    try {
      await autoAcceptWhatsAppAssociationsForWorkspace(workspaceId);
      assert.deepEqual(seenRemaining.slice(-2), [4, 0]);
    } finally {
      clock.mock.restore();
    }
  } finally {
    if (previousFast === undefined)
      delete process.env.WHATSAPP_PRODUCT_FAST_QUEUE;
    else process.env.WHATSAPP_PRODUCT_FAST_QUEUE = previousFast;
    delete visionCalls.push;
  }
});

test("a busy page recovers older supplier context without buying extra image calls", async () => {
  const workspaceId = "busy-ws",
    groupId = "busy-group",
    instanceName = "instance";
  rows.groups.push({
    id: groupId,
    workspaceId,
    instanceName,
    parentGroupId: null,
  });
  rows.selections.push({
    id: "busy-sel",
    groupId,
    workspaceId,
    instanceName,
    selected: true,
  });
  const now = Date.now();
  for (let i = 0; i < 80; i++) {
    const createdAt = new Date(now - (i === 0 ? 10000000 : (80 - i) * 1000));
    rows.messages.push({
      id: `busy-${i}`,
      workspaceId,
      instanceName,
      groupId,
      remoteMessageId: `remote-${i}`,
      senderId:
        i === 0 || i === 1 || i === 79
          ? "967777000001@s.whatsapp.net"
          : "967777000002@s.whatsapp.net",
      messageStatus: "received",
      messageTimestamp: createdAt,
      createdAt,
    });
  }
  await autoAcceptWhatsAppAssociationsForWorkspace(workspaceId);
  const pass = capturedMessages.find((entry) => entry.groupId === groupId);
  assert.ok(pass.ids.includes("busy-1"));
  assert.ok(!pass.ids.includes("busy-0"));
  assert.ok(
    visionCalls
      .find((entry) => entry.groupId === groupId)
      .cacheOnlyIds.has("busy-1"),
  );
});

test("opt-out imported photos stay out of the paid vision queue", async () => {
  seed("archive-scope", 1);
  const photo = rows.messages.find((m) => m.workspaceId === "archive-scope");
  photo.source = "archive";
  photo.mediaAvailable = true;
  await autoAcceptWhatsAppAssociationsForWorkspace("archive-scope");
  assert.equal(
    visionCalls.some((v) => v.workspaceId === "archive-scope"),
    false,
  );
  assert.equal(visited.includes("archive-scope:group-000"), false);
});

test("shadow grouping does not fall through to writes by the time rules", async () => {
  const old = process.env.WHATSAPP_VISION_GROUPING_SHADOW;
  try {
    process.env.WHATSAPP_VISION_GROUPING_SHADOW = "true";
    seed("dryrun", 1);
    passOrder.length = 0;
    const result = await autoAcceptWhatsAppAssociationsForWorkspace("dryrun");
    assert.equal(result.accepted, 0);
    assert.deepEqual(passOrder, ["vision"]);
  } finally {
    if (old === undefined) delete process.env.WHATSAPP_VISION_GROUPING_SHADOW;
    else process.env.WHATSAPP_VISION_GROUPING_SHADOW = old;
  }
});
