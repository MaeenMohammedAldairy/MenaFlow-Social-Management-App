import assert from "node:assert/strict";
import test from "node:test";

import {
  computeWhatsAppSilenceReauth,
  DEFAULT_SELF_HEAL_RECONFIGURE_COOLDOWN_MS,
  DEFAULT_SELF_HEAL_SILENCE_MS,
  planWhatsAppWebhookRepair,
} from "./whatsapp-webhook-self-heal-policy.ts";

function probe(overrides = {}) {
  return {
    windowMs: 900_000,
    unknownInstanceNames: [],
    rejectedSecretCount: 0,
    lastRejectedAt: null,
    lastAcceptedAt: null,
    activeConnections: [
      {
        workspaceId: "ws-1",
        instanceName: "menaflow-active",
        phoneNumber: "967777000000",
      },
    ],
    ...overrides,
  };
}

function plan(input) {
  return planWhatsAppWebhookRepair({
    now: Date.parse("2026-11-25T20:00:00Z"),
    configurationValid: true,
    lastReconfigureAt: null,
    cooldownMs: DEFAULT_SELF_HEAL_RECONFIGURE_COOLDOWN_MS,
    ...input,
  });
}

test("no problem means no action and no Evolution write", () => {
  const result = plan({ probe: probe() });
  assert.equal(result.action, "none");
  assert.equal(result.needsSweep, false);
  assert.equal(result.needsReconfigure, false);
  assert.deepEqual(result.reasons, ["NO_SIGNAL"]);
});

test("no active connection means no action", () => {
  const result = plan({ probe: probe({ activeConnections: [] }) });
  assert.equal(result.action, "none");
  assert.deepEqual(result.reasons, ["NO_ACTIVE_CONNECTION"]);
});

test("UNKNOWN_INSTANCE schedules only the sweep", () => {
  const result = plan({
    probe: probe({ unknownInstanceNames: ["menaflow-orphan"] }),
  });
  assert.equal(result.action, "sweep");
  assert.equal(result.needsSweep, true);
  assert.equal(result.needsReconfigure, false);
});

test("REJECTED_SECRET with valid configuration schedules reconfigure", () => {
  const result = plan({
    probe: probe({
      rejectedSecretCount: 3,
      lastRejectedAt: new Date("2026-11-25T19:59:00Z"),
    }),
  });
  assert.equal(result.action, "reconfigure");
  assert.equal(result.needsReconfigure, true);
  assert.equal(result.needsSweep, false);
});

test("REJECTED_SECRET with invalid configuration is never repaired blindly", () => {
  const result = plan({
    configurationValid: false,
    probe: probe({
      rejectedSecretCount: 1,
      lastRejectedAt: new Date("2026-11-25T19:59:00Z"),
    }),
  });
  assert.equal(result.action, "none");
  assert.equal(result.needsReconfigure, false);
  assert.ok(result.reasons.includes("CONFIG_INVALID_NO_RECONFIGURE"));
});

test("cooldown blocks a repeated reconfigure", () => {
  const result = plan({
    lastReconfigureAt: Date.parse("2026-11-25T19:50:00Z"),
    probe: probe({
      rejectedSecretCount: 1,
      lastRejectedAt: new Date("2026-11-25T19:59:00Z"),
    }),
  });
  assert.equal(result.action, "none");
  assert.equal(result.needsReconfigure, false);
  assert.ok(result.reasons.includes("RECONFIGURE_COOLDOWN"));
});

test("unknown instance plus rejected secret schedules both repairs", () => {
  const result = plan({
    probe: probe({
      unknownInstanceNames: ["menaflow-orphan"],
      rejectedSecretCount: 1,
      lastRejectedAt: new Date("2026-11-25T19:59:00Z"),
    }),
  });
  assert.equal(result.action, "sweep_and_reconfigure");
  assert.equal(result.needsSweep, true);
  assert.equal(result.needsReconfigure, true);
});

test("a rejection followed by a newer accepted event is recovered", () => {
  const result = plan({
    probe: probe({
      rejectedSecretCount: 1,
      lastRejectedAt: new Date("2026-11-25T19:50:00Z"),
      lastAcceptedAt: new Date("2026-11-25T19:58:00Z"),
    }),
  });
  assert.equal(result.action, "none");
  assert.ok(result.reasons.includes("RECOVERED"));
});

// ---------------------------------------------------------------------------
// Silence: a dead Baileys session emits nothing, so no rejection signal ever
// fires. The probe measures the last accepted event per instance outside the
// 15-minute window; the policy repairs only past the threshold, from the
// later of (last accepted, connectedAt).
// ---------------------------------------------------------------------------

function silentProbe(overrides = {}) {
  return probe({
    activeConnections: [
      {
        workspaceId: "ws-1",
        instanceName: "menaflow-active",
        phoneNumber: "967777000000",
        connectedAt: new Date("2026-11-24T10:00:00Z"),
      },
    ],
    lastProcessedAtByInstance: {
      "menaflow-active": new Date("2026-11-25T02:00:00Z"),
    },
    ...overrides,
  });
}

test("a connected instance silent past the threshold schedules reconnect repair", () => {
  const result = plan({ probe: silentProbe() });
  assert.equal(result.action, "sweep_and_reconfigure");
  assert.equal(result.needsReconnect, true);
  assert.equal(result.needsSweep, true);
  assert.equal(result.needsReconfigure, true);
  assert.deepEqual(result.silentInstanceNames, ["menaflow-active"]);
  assert.ok(result.reasons.includes("SILENCE_DETECTED"));
});

test("a freshly connected instance gets grace before silence can fire", () => {
  const result = plan({
    probe: silentProbe({
      activeConnections: [
        {
          workspaceId: "ws-1",
          instanceName: "menaflow-active",
          phoneNumber: "967777000000",
          connectedAt: new Date("2026-11-25T19:00:00Z"),
        },
      ],
      lastProcessedAtByInstance: { "menaflow-active": null },
    }),
  });
  assert.equal(result.action, "none");
  assert.equal(result.needsReconnect, false);
  assert.deepEqual(result.reasons, ["NO_SIGNAL"]);
});

test("a recently accepted event means the instance is merely quiet", () => {
  const result = plan({
    probe: silentProbe({
      lastProcessedAtByInstance: {
        "menaflow-active": new Date("2026-11-25T19:30:00Z"),
      },
    }),
  });
  assert.equal(result.action, "none");
  assert.equal(result.needsReconnect, false);
});

test("silence repair respects its own cooldown per instance", () => {
  const result = plan({
    probe: silentProbe(),
    lastRepairAtByInstance: {
      "menaflow-active": Date.parse("2026-11-25T19:00:00Z"),
    },
  });
  assert.equal(result.action, "none");
  assert.equal(result.needsReconnect, false);
  assert.ok(result.reasons.includes("SILENCE_DETECTED"));
  assert.ok(result.reasons.includes("RECONFIGURE_COOLDOWN"));
});

test("silence with invalid configuration never writes to Evolution", () => {
  const result = plan({ probe: silentProbe(), configurationValid: false });
  assert.equal(result.action, "none");
  assert.equal(result.needsReconnect, false);
  assert.equal(result.needsReconfigure, false);
  assert.ok(result.reasons.includes("SILENCE_DETECTED"));
  assert.ok(result.reasons.includes("CONFIG_INVALID_NO_RECONFIGURE"));
});

test("recovery on one instance does not mask another silent instance", () => {
  const result = plan({
    probe: probe({
      rejectedSecretCount: 1,
      lastRejectedAt: new Date("2026-11-25T19:50:00Z"),
      lastAcceptedAt: new Date("2026-11-25T19:58:00Z"),
      activeConnections: [
        {
          workspaceId: "ws-1",
          instanceName: "menaflow-active",
          phoneNumber: "967777000000",
          connectedAt: new Date("2026-11-24T10:00:00Z"),
        },
        {
          workspaceId: "ws-2",
          instanceName: "menaflow-silent",
          phoneNumber: "967777111111",
          connectedAt: new Date("2026-11-24T10:00:00Z"),
        },
      ],
      lastProcessedAtByInstance: {
        "menaflow-active": new Date("2026-11-25T19:58:00Z"),
        "menaflow-silent": new Date("2026-11-25T02:00:00Z"),
      },
    }),
  });
  assert.equal(result.needsReconnect, true);
  assert.deepEqual(result.silentInstanceNames, ["menaflow-silent"]);
  assert.ok(result.reasons.includes("SILENCE_DETECTED"));
});

test("silence reauth flags a connected row silent beyond the threshold", () => {
  const now = Date.parse("2026-12-22T22:30:00Z");
  const result = computeWhatsAppSilenceReauth({
    nowMs: now,
    lastProcessedAtMs: Date.parse("2026-12-22T16:16:00Z"),
    connectedAtMs: Date.parse("2026-12-22T01:43:00Z"),
    rowConnected: true,
    unlinked: false,
    silenceThresholdMs: DEFAULT_SELF_HEAL_SILENCE_MS,
  });
  assert.equal(result.needsReauth, true);
  assert.equal(result.silentSince?.toISOString(), "2026-12-22T16:16:00.000Z");
});

test("silence reauth stays quiet inside the threshold, when unlinked, and without evidence", () => {
  const now = Date.parse("2026-12-22T18:00:00Z");
  const base = {
    nowMs: now,
    lastProcessedAtMs: Date.parse("2026-12-22T16:16:00Z"),
    connectedAtMs: Date.parse("2026-12-22T01:43:00Z"),
    rowConnected: true,
    unlinked: false,
    silenceThresholdMs: DEFAULT_SELF_HEAL_SILENCE_MS,
  };
  assert.equal(computeWhatsAppSilenceReauth(base).needsReauth, false);
  assert.equal(
    computeWhatsAppSilenceReauth({ ...base, unlinked: true }).needsReauth,
    false,
  );
  assert.equal(
    computeWhatsAppSilenceReauth({ ...base, rowConnected: false }).needsReauth,
    false,
  );
  // No processed event ever: connectedAt is the baseline.
  const neverProcessed = computeWhatsAppSilenceReauth({
    ...base,
    nowMs: Date.parse("2026-12-23T02:00:00Z"),
    lastProcessedAtMs: null,
  });
  assert.equal(neverProcessed.needsReauth, true);
  assert.equal(
    neverProcessed.silentSince?.toISOString(),
    "2026-12-22T01:43:00.000Z",
  );
});
