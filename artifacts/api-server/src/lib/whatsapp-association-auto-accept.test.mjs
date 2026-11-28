import assert from "node:assert/strict";
import { mock, test } from "node:test";

const table = (name) => new Proxy({ __name: name }, {
  get: (target, field) => field === "__name" ? target.__name : field,
});
const selections = table("selections"), messages = table("messages"), media = table("media");
const rows = { selections: [], messages: [], media: [] };
const visited = [];
class Query {
  constructor() { this.predicate = () => true; }
  from(source) { this.name = source.__name; return this; }
  where(predicate) { this.predicate = predicate; return this; }
  orderBy(...ordering) { this.ordering = ordering; return this; }
  limit(limit) { this.max = limit; return this; }
  then(resolve, reject) {
    let result = rows[this.name].filter(this.predicate);
    if (this.ordering) result = [...result].sort((a, b) => {
      for (const { field, direction } of this.ordering) {
        if (a[field] < b[field]) return -direction;
        if (a[field] > b[field]) return direction;
      }
      return 0;
    });
    return Promise.resolve(result.slice(0, this.max)).then(resolve, reject);
  }
}
const drizzle = await import("drizzle-orm");
mock.module("drizzle-orm", { namedExports: {
  ...drizzle,
  and: (...items) => (row) => items.filter(Boolean).every((predicate) => predicate(row)),
  eq: (field, value) => (row) => row[field] === value,
  gt: (field, value) => (row) => row[field] > value,
  isNotNull: (field) => (row) => row[field] != null,
  inArray: (field, values) => (row) => values.includes(row[field]),
  asc: (field) => ({ field, direction: 1 }),
  desc: (field) => ({ field, direction: -1 }),
} });
mock.module("@workspace/db", { namedExports: {
  db: { select: () => new Query() },
  menaWhatsAppGroupSelections: selections,
  menaWhatsAppMessages: messages,
  menaWhatsAppMessageMedia: media,
} });
mock.module("./whatsapp-content-associations.ts", { namedExports: {
  autoAcceptWhatsAppSuggestions: async ({ workspaceId, groupId }) => {
    visited.push(`${workspaceId}:${groupId}`);
    return { acceptedCount: 0, messageIds: [] };
  },
} });
mock.module("./logger.ts", { namedExports: { logger: { info() {}, warn() {} } } });
const { autoAcceptWhatsAppAssociationsForWorkspace } = await import("./whatsapp-association-auto-accept.ts");

function seed(workspaceId, count) {
  for (let i = 0; i < count; i++) {
    const groupId = `group-${String(i).padStart(3, "0")}`;
    rows.selections.push({ id: `${workspaceId}-${groupId}`, workspaceId, instanceName: "instance", groupId, selected: true, updatedAt: new Date(i) });
    for (let n = 0; n < 2; n++) rows.messages.push({
      id: `${workspaceId}-${groupId}-${n}`, workspaceId, instanceName: "instance", groupId,
      messageStatus: "received", messageTimestamp: new Date(i), createdAt: new Date(i),
    });
  }
}

test("selected groups rotate without starving groups beyond the first page or crossing workspaces", async () => {
  seed("workspace-a", 45);
  seed("workspace-b", 3);
  for (let i = 0; i < 3; i++) await autoAcceptWhatsAppAssociationsForWorkspace("workspace-a");
  assert.equal(new Set(visited).size, 45);
  assert.ok(visited.every((item) => item.startsWith("workspace-a:")));
  await autoAcceptWhatsAppAssociationsForWorkspace("workspace-b");
  assert.equal(visited.filter((item) => item.startsWith("workspace-b:")).length, 3);
  await autoAcceptWhatsAppAssociationsForWorkspace("workspace-a");
  assert.equal(visited.filter((item) => item.startsWith("workspace-a:")).length, 65);
});

test("rotation survives removal of the cursor row and ignores deselected groups", async () => {
  seed("workspace-c", 23);
  await autoAcceptWhatsAppAssociationsForWorkspace("workspace-c");
  const cursorId = "workspace-c-group-019";
  rows.selections = rows.selections.filter((row) => row.id !== cursorId);
  rows.selections.find((row) => row.id === "workspace-c-group-020").selected = false;
  const before = visited.length;
  await autoAcceptWhatsAppAssociationsForWorkspace("workspace-c");
  assert.deepEqual(visited.slice(before), ["workspace-c:group-021", "workspace-c:group-022"]);
});
