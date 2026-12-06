import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { installDrizzleMock, installFakeDb } from "./test-support/fake-db.mjs";

/**
 * `POST /onboarding/progress` is the funnel's only write, and the merchant
 * double-taps "حفظ ومتابعة" often enough that the double-advance bug was
 * reported from the field. The route body now lives in
 * `applyOnboardingAction`, so the contract can be exercised here: a racing
 * caller must not advance twice, and a missing row must read "not started".
 */

await installDrizzleMock();
// Every table the module touches must be seeded, even the empty ones: the
// fake exports a stand-in per key, so omitting one is an undefined import.
const db = installFakeDb({
  workspaceOnboarding: [],
  menaMetaConnections: [],
  menaWhatsAppConnections: []
});
mock.module("./logger.ts", {
  namedExports: { logger: { info() {}, warn() {}, error() {} } }
});

const {
  applyOnboardingAction,
  MISSING_ONBOARDING_STATUS,
  getWorkspaceOnboardingStatus
} = await import("./onboarding-status.ts");

const WORKSPACE = "workspace-1";
const USER = "user-1";

function seed(row) {
  db.state.tables.workspaceOnboarding = row ? [row] : [];
}

function row(step, completed) {
  return {
    id: "onboarding-1",
    workspaceId: WORKSPACE,
    userId: USER,
    currentStep: step,
    completed,
    updatedAt: new Date("2026-12-01T00:00:00Z")
  };
}

test("a missing progress row reads as not started, never as completed", async () => {
  seed(null);
  assert.deepEqual(MISSING_ONBOARDING_STATUS, {
    started: false,
    currentStep: 0,
    completed: false
  });

  const status = await getWorkspaceOnboardingStatus(WORKSPACE, USER);
  assert.equal(
    status.completed,
    false,
    "a workspace with no row must go through setup"
  );
  assert.equal(status.currentStep, 0);
  assert.equal(status.started, false);

  // The same answer from the write path, and it must not invent a row.
  const progress = await applyOnboardingAction({
    workspaceId: WORKSPACE,
    userId: USER,
    action: "skip"
  });
  assert.deepEqual(progress, { step: 0, completed: false, changed: false });
  assert.equal(db.state.tables.workspaceOnboarding.length, 0);
});

test("advancing writes the next step and reports the change", async () => {
  seed(row(0, false));
  const progress = await applyOnboardingAction({
    workspaceId: WORKSPACE,
    userId: USER,
    action: "advance",
    expectedStep: 0
  });
  assert.deepEqual(progress, { step: 1, completed: false, changed: true });
  assert.equal(db.state.tables.workspaceOnboarding[0].currentStep, 1);
});

test("a double tap with a stale expectedStep changes nothing", async () => {
  seed(row(0, false));

  // The merchant taps twice; both requests carry the step they saw (0).
  const first = await applyOnboardingAction({
    workspaceId: WORKSPACE,
    userId: USER,
    action: "advance",
    expectedStep: 0
  });
  const second = await applyOnboardingAction({
    workspaceId: WORKSPACE,
    userId: USER,
    action: "advance",
    expectedStep: 0
  });

  assert.equal(first.step, 1);
  assert.equal(first.changed, true);
  // The guard, not luck: the second call sees step 1 and must refuse.
  assert.equal(second.step, 1, "the second tap must not advance to step 2");
  assert.equal(second.changed, false);
  assert.equal(db.state.tables.workspaceOnboarding[0].currentStep, 1);
});

test("skip completes the funnel at the last step", async () => {
  seed(row(1, false));
  const progress = await applyOnboardingAction({
    workspaceId: WORKSPACE,
    userId: USER,
    action: "skip"
  });
  assert.deepEqual(progress, { step: 3, completed: true, changed: true });
});

test("an already-completed funnel ignores further actions", async () => {
  seed(row(3, true));
  const progress = await applyOnboardingAction({
    workspaceId: WORKSPACE,
    userId: USER,
    action: "back"
  });
  assert.deepEqual(progress, { step: 3, completed: true, changed: false });
  assert.equal(db.state.tables.workspaceOnboarding[0].currentStep, 3);
});

test("another user's row in the same workspace is not touched", async () => {
  db.state.tables.workspaceOnboarding = [
    { ...row(0, false), id: "other", userId: "someone-else" }
  ];
  const progress = await applyOnboardingAction({
    workspaceId: WORKSPACE,
    userId: USER,
    action: "advance"
  });
  assert.equal(
    progress.step,
    0,
    "the read must be scoped to the requesting user"
  );
  assert.equal(db.state.tables.workspaceOnboarding[0].currentStep, 0);
});
