import assert from "node:assert/strict";
import test from "node:test";

import {
  planOrphanInstanceCleanup,
} from "./whatsapp-orphan-instance-policy.ts";
import { describeWhatsAppInboundOutcome } from "./inbound-webhook-diagnostics.ts";
import { decideWhatsAppPhoneOwnership } from "./whatsapp-phone-ownership.ts";

const phoneDigits = "967777187184";

test("a duplicate phone never turns a claimed instance into a delete target", () => {
  const plan = planOrphanInstanceCleanup({
    instances: [
      {
        instanceName: "menaflow-aaaaaaaaaaaa",
        phoneNumber: phoneDigits,
        connectionStatus: "open",
      },
      {
        instanceName: "menaflow-bbbbbbbbbbbb",
        phoneNumber: phoneDigits,
        connectionStatus: "open",
      },
    ],
    keepInstanceName: null,
    claimedInstanceNames: [
      "menaflow-aaaaaaaaaaaa",
      "menaflow-bbbbbbbbbbbb",
    ],
    // Scheduled sweeps deliberately omit the phone number.
    phoneNumber: null,
  });

  assert.equal(plan.toDelete.length, 0);
  assert.equal(plan.skipped.length, 2);
  assert.ok(
    plan.skipped.every((entry) => entry.reason === "CLAIMED_BY_WORKSPACE"),
  );
});

test("shared-instance model: another workspace's active row yields shared_elsewhere", () => {
  const decision = decideWhatsAppPhoneOwnership({
    digits: phoneDigits,
    currentWorkspaceId: "workspace-b",
    rows: [
      { workspaceId: "workspace-b", status: "connected" },
      {
        workspaceId: "workspace-a",
        status: "connecting",
        instanceName: "menaflow-shared1",
      },
    ],
  });
  // In the shared-instance model a second workspace's active claim is not a
  // conflict — it is the instance to reuse.  The function never returns
  // "available" for a number another workspace holds.
  assert.equal(decision.status, "shared_elsewhere");
  if (decision.status === "shared_elsewhere") {
    assert.equal(decision.instanceName, "menaflow-shared1");
  }
});

test("an event from an inactive session is observable but reveals no internals", () => {
  const outcome = describeWhatsAppInboundOutcome("INACTIVE_CONNECTION");
  assert.equal(outcome.level, "warn");
  assert.equal(outcome.deliveryConfirmed, true);
  assert.equal(
    outcome.event,
    "WHATSAPP_WEBHOOK_INACTIVE_CONNECTION",
  );
  for (const secret of [
    "workspace_id",
    "instanceName",
    "phoneNumber",
    "secret",
  ]) {
    assert.equal(outcome.hint.includes(secret), false);
  }
});
