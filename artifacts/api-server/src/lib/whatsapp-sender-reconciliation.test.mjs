/**
 * Whether a row whose name is a LID should be attributed, renamed, or left alone.
 *
 * The pass exists because attribution goes stale: the registry learns a LID's
 * phone from a later message and nothing goes back to the rows it would now
 * resolve. Each decision here is one of the three rules the migrations applied by
 * hand — fill only what is empty, rename only what is a number, and never choose
 * between two answers.
 */
import assert from "node:assert/strict";
import test from "node:test";
import "./test-support/ts-extension-hooks.mjs";
import { planWhatsAppSenderReconciliation } from "./whatsapp-sender-reconciliation-plan.ts";

const row = (overrides) => ({
  id: "message-1",
  workspaceId: "workspace-a",
  instanceName: "instance-a",
  groupId: "group-1",
  senderId: null,
  senderName: "123456789012345",
  ...overrides,
});

const identity = (overrides) => ({
  senderId: "phone:967777000001",
  displayName: "ابو محمد",
  ...overrides,
});

test("a resolvable LID fills the id and replaces the number with the name", () => {
  const actions = planWhatsAppSenderReconciliation(
    [row({ id: "a" }), row({ id: "b", senderId: "phone:967777000001" })],
    () => identity(),
  );
  assert.equal(actions.length, 1);
  assert.deepEqual(actions[0].ids, ["a", "b"]);
  // Only the row with no identity may have its `sender_id` written.
  assert.deepEqual(actions[0].idsWithoutSenderId, ["a"]);
  assert.equal(actions[0].senderId, "phone:967777000001");
  assert.equal(actions[0].senderName, "ابو محمد");
});

test("a known phone and an unknown name fills the id and keeps the number", () => {
  const actions = planWhatsAppSenderReconciliation([row({})], () =>
    identity({ displayName: null }),
  );
  assert.equal(actions.length, 1);
  assert.equal(actions[0].senderId, "phone:967777000001");
  assert.equal(actions[0].senderName, null);
});

test("an agreed name still lands when the phone is ambiguous", () => {
  // Two phones cannot say who is who, so the identity stays empty — but the name
  // is not a guess, because every registry row for this LID says the same thing.
  const actions = planWhatsAppSenderReconciliation([row({})], () =>
    identity({ senderId: null }),
  );
  assert.equal(actions.length, 1);
  assert.equal(actions[0].senderId, null);
  assert.deepEqual(actions[0].idsWithoutSenderId, ["message-1"]);
  assert.equal(actions[0].senderName, "ابو محمد");
});

test("a LID nobody recorded is left exactly as it is", () => {
  assert.deepEqual(
    planWhatsAppSenderReconciliation([row({})], () => null),
    [],
  );
});

test("rows without a group are not attributed from another group's registry", () => {
  // The registry is scoped (workspace, instance, group); a direct message has no
  // group, and borrowing a group's answer would link two unrelated people.
  assert.deepEqual(
    planWhatsAppSenderReconciliation([row({ groupId: null })], () =>
      identity(),
    ),
    [],
  );
});

test("a real name is never revisited, even when the registry disagrees", () => {
  assert.deepEqual(
    planWhatsAppSenderReconciliation(
      [row({ senderName: "ابو محمد", senderId: null })],
      () => identity({ displayName: "اسم آخر" }),
    ),
    [],
  );
});

test("a row that needs nothing is not rewritten", () => {
  assert.deepEqual(
    planWhatsAppSenderReconciliation(
      [row({ senderId: "phone:967777000001" })],
      () => identity({ displayName: null }),
    ),
    [],
  );
});

test("each group's LID is resolved separately", () => {
  const actions = planWhatsAppSenderReconciliation(
    [
      row({ id: "a", groupId: "group-1" }),
      row({ id: "b", groupId: "group-2" }),
    ],
    ({ groupId }) =>
      groupId === "group-1"
        ? identity()
        : identity({ senderId: null, displayName: null }),
  );
  assert.equal(actions.length, 1);
  assert.equal(actions[0].groupId, "group-1");
  assert.deepEqual(actions[0].ids, ["a"]);
});

test("the same LID in one group is one action, and ids stay in row order", () => {
  const actions = planWhatsAppSenderReconciliation(
    [
      row({ id: "first" }),
      row({ id: "second", senderName: " 123456789012345 " }),
      row({ id: "third" }),
    ],
    () => identity(),
  );
  assert.equal(actions.length, 1);
  assert.deepEqual(actions[0].ids, ["first", "second", "third"]);
  assert.deepEqual(actions[0].idsWithoutSenderId, ["first", "second", "third"]);
});

test("a 13 or 16 digit name is not a LID and is left alone", () => {
  const actions = planWhatsAppSenderReconciliation(
    [
      row({ id: "short", senderName: "1234567890123" }),
      row({ id: "long", senderName: "1234567890123456" }),
    ],
    () => identity(),
  );
  assert.deepEqual(actions, []);
});
