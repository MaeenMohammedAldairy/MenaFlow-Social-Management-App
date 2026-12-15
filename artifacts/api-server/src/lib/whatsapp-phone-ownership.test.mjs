import assert from "node:assert/strict";
import test from "node:test";

import {
  canJoinSharedWhatsAppInstance,
  decideWhatsAppPhoneOwnership,
  normalizeWhatsAppPhoneDigits,
  isActiveWhatsAppConnectionStatus,
} from "./whatsapp-phone-ownership.ts";

test("normalization follows the existing E.164 policy", () => {
  const expected = "967777187184";
  for (const value of [
    "+967777187184",
    "967777187184",
    "+967 777 187 184",
    "00967 777 187 184",
    "+٩٦٧٧٧٧١٨٧١٨٤",
    "+۹۶۷۷۷۷۱۸۷۱۸۴",
  ]) {
    assert.equal(normalizeWhatsAppPhoneDigits(value), expected, value);
  }
});

test("invalid values normalize to null", () => {
  for (const value of ["", "abc", "+0123", "12345", null, 123]) {
    assert.equal(normalizeWhatsAppPhoneDigits(value), null, String(value));
  }
});

test("only connecting and connected grant active status", () => {
  assert.equal(isActiveWhatsAppConnectionStatus("connecting"), true);
  assert.equal(isActiveWhatsAppConnectionStatus("connected"), true);
  assert.equal(isActiveWhatsAppConnectionStatus("disconnected"), false);
  assert.equal(isActiveWhatsAppConnectionStatus("failed"), false);
  assert.equal(isActiveWhatsAppConnectionStatus(null), false);
});

test("no rows means the number is available", () => {
  const decision = decideWhatsAppPhoneOwnership({
    digits: "967777187184",
    currentWorkspaceId: "B",
    rows: [],
  });
  assert.equal(decision.status, "available");
});

test("same workspace active row is same_workspace", () => {
  const decision = decideWhatsAppPhoneOwnership({
    digits: "967777187184",
    currentWorkspaceId: "A",
    rows: [{ workspaceId: "A", status: "connected" }],
  });
  assert.equal(decision.status, "same_workspace");
});

test("another workspace's connected row yields shared_elsewhere (not a conflict)", () => {
  const decision = decideWhatsAppPhoneOwnership({
    digits: "967777187184",
    currentWorkspaceId: "B",
    rows: [
      {
        workspaceId: "A",
        status: "connected",
        instanceName: "menaflow-abc123",
      },
    ],
  });
  assert.equal(decision.status, "shared_elsewhere");
  if (decision.status === "shared_elsewhere") {
    assert.equal(decision.instanceName, "menaflow-abc123");
  }
});

test("another workspace's connecting row also yields shared_elsewhere", () => {
  const decision = decideWhatsAppPhoneOwnership({
    digits: "967777187184",
    currentWorkspaceId: "B",
    rows: [
      {
        workspaceId: "A",
        status: "connecting",
        instanceName: "menaflow-def456",
      },
    ],
  });
  assert.equal(decision.status, "shared_elsewhere");
});

test("disconnected and failed rows never count as active", () => {
  const decision = decideWhatsAppPhoneOwnership({
    digits: "967777187184",
    currentWorkspaceId: "B",
    rows: [
      { workspaceId: "A", status: "disconnected", instanceName: "menaflow-x" },
      { workspaceId: "C", status: "failed", instanceName: "menaflow-y" },
    ],
  });
  assert.equal(decision.status, "available");
});

test("multiple active workspaces on the same number still share the first instance found", () => {
  const decision = decideWhatsAppPhoneOwnership({
    digits: "967777187184",
    currentWorkspaceId: "C",
    rows: [
      { workspaceId: "A", status: "connected", instanceName: "menaflow-a1" },
      { workspaceId: "B", status: "connected", instanceName: "menaflow-a1" },
    ],
  });
  assert.equal(decision.status, "shared_elsewhere");
  if (decision.status === "shared_elsewhere") {
    assert.equal(decision.instanceName, "menaflow-a1");
  }
});

test("joining a shared WhatsApp instance requires owning an active workspace on that number", () => {
  const existingRows = [
    { workspaceId: "ws-a", status: "connected", instanceName: "menaflow-a1" },
    {
      workspaceId: "ws-stale",
      status: "disconnected",
      instanceName: "menaflow-old",
    },
  ];
  // Unrelated tenant in ws-b cannot hijack ws-a's open session.
  assert.equal(
    canJoinSharedWhatsAppInstance({
      currentWorkspaceId: "ws-b",
      existingRows,
      callerOwnedWorkspaceIds: new Set(["ws-b"]),
    }),
    false,
  );
  // Owning only a disconnected workspace on that number is not sufficient.
  assert.equal(
    canJoinSharedWhatsAppInstance({
      currentWorkspaceId: "ws-b",
      existingRows,
      callerOwnedWorkspaceIds: new Set(["ws-b", "ws-stale"]),
    }),
    false,
  );
  // Owning the current workspace only does not satisfy sharing.
  assert.equal(
    canJoinSharedWhatsAppInstance({
      currentWorkspaceId: "ws-a",
      existingRows,
      callerOwnedWorkspaceIds: new Set(["ws-a"]),
    }),
    false,
  );
  // Legitimate merchant who owns ws-a can share its instance with ws-b.
  assert.equal(
    canJoinSharedWhatsAppInstance({
      currentWorkspaceId: "ws-b",
      existingRows,
      callerOwnedWorkspaceIds: new Set(["ws-a", "ws-b"]),
    }),
    true,
  );
});
