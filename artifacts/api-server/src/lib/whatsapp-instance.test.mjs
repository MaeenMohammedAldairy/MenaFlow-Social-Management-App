import assert from "node:assert/strict";
import test from "node:test";
import {
  whatsappInstanceNameForPhone,
  whatsappInstanceNameForWorkspace,
} from "./whatsapp-instance.ts";

test("uses a stable Evolution instance name per workspace (legacy)", () => {
  assert.equal(
    whatsappInstanceNameForWorkspace("workspace-123"),
    whatsappInstanceNameForWorkspace("workspace-123"),
  );
});

test("isolates Evolution instance names across workspaces (legacy)", () => {
  assert.notEqual(
    whatsappInstanceNameForWorkspace("workspace-123"),
    whatsappInstanceNameForWorkspace("workspace-456"),
  );
});

test("phone-derived instance name is stable for the same number", () => {
  assert.equal(
    whatsappInstanceNameForPhone("967777187184"),
    whatsappInstanceNameForPhone("967777187184"),
  );
});

test("phone-derived instance names differ across numbers", () => {
  assert.notEqual(
    whatsappInstanceNameForPhone("967777187184"),
    whatsappInstanceNameForPhone("447700900123"),
  );
});

test("phone-derived instance name shares one Evolution session across workspaces", () => {
  // The whole point of the shared-instance model: two different workspaces
  // connecting the same phone resolve to the same instance name.
  const fromWorkspaceA = whatsappInstanceNameForPhone("967777187184");
  const fromWorkspaceB = whatsappInstanceNameForPhone("967777187184");
  assert.equal(fromWorkspaceA, fromWorkspaceB);
});

test("phone-derived name carries the menaflow prefix", () => {
  assert.ok(
    whatsappInstanceNameForPhone("967777187184").startsWith("menaflow-"),
  );
});
