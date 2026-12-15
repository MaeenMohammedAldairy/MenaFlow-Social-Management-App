import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveWorkspaceContext,
  WorkspaceContextError,
} from "./workspace-resolution.ts";

/**
 * The first-time path: a user with no membership gets a workspace, an owner
 * membership, a trial subscription and an onboarding row — in one transaction,
 * with the row shaped like `mena_workspace_onboarding`.
 *
 * Nothing exercised this before, which is how `createOnboardingProgress` kept
 * receiving `socialAccountsCompleted`, a column dropped in migration
 * `20261125002000`. The fake repository below records what it is handed, so a
 * field the table does not have fails here instead of at runtime.
 */

/** Columns `mena_workspace_onboarding` actually has (see the schema). */
const ONBOARDING_COLUMNS = new Set([
  "id",
  "workspaceId",
  "userId",
  "currentStep",
  "completed",
]);

function fakeRepository() {
  const calls = { created: [], progress: [], membership: [], locked: [] };
  const repository = {
    transaction: async (operation) =>
      operation({
        lockUser: async (userId) => {
          calls.locked.push(userId);
        },
        listMemberships: async () => [],
        createWorkspace: async (input) => {
          calls.created.push(input);
        },
        createOnboardingProgress: async (input) => {
          calls.progress.push(input);
        },
        createOwnerMembership: async (input) => {
          calls.membership.push(input);
        },
      }),
  };
  return { repository, calls };
}

test("a first-time user gets a workspace, an owner membership and a fresh onboarding row", async () => {
  const { repository, calls } = fakeRepository();

  // `listMemberships` always answers empty, so the second call after locking
  // still provisions — assert on the effects instead of the returned context.
  await assert.rejects(
    resolveWorkspaceContext(repository, "user-1", undefined),
    // With zero memberships after creation the resolver cannot pick one; the
    // provisioning itself is what this test is about.
    (error) =>
      error instanceof WorkspaceContextError &&
      error.code === "WORKSPACE_SELECTION_REQUIRED",
  );

  assert.equal(calls.created.length, 1, "one workspace");
  assert.equal(calls.membership.length, 1, "one owner membership");
  assert.equal(
    calls.membership[0].role,
    undefined,
    "role is set by the adapter, not the resolver",
  );
  assert.equal(calls.progress.length, 1, "one onboarding row");
});

test("the onboarding row has exactly the columns the table has", async () => {
  const { repository, calls } = fakeRepository();
  await assert.rejects(
    resolveWorkspaceContext(repository, "user-1", undefined),
  );

  const row = calls.progress[0];
  for (const key of Object.keys(row)) {
    assert.ok(
      ONBOARDING_COLUMNS.has(key),
      `mena_workspace_onboarding has no «${key}» column (dropped in 20261125002000)`,
    );
  }
  // Every required column must be present: a missing one is an insert error at
  // runtime and a silently defaulted step at best.
  for (const column of ONBOARDING_COLUMNS) {
    assert.ok(column in row, `missing column «${column}»`);
  }
});

test("a brand-new workspace starts the funnel at step 0, unfinished", async () => {
  const { repository, calls } = fakeRepository();
  await assert.rejects(
    resolveWorkspaceContext(repository, "user-1", undefined),
  );

  assert.deepEqual(
    {
      currentStep: calls.progress[0].currentStep,
      completed: calls.progress[0].completed,
    },
    { currentStep: 0, completed: false },
    "a new workspace must go through /setup, not skip it",
  );
  assert.equal(
    calls.progress[0].workspaceId,
    calls.created[0].id,
    "the row points at the new workspace",
  );
  assert.equal(calls.progress[0].userId, "user-1");
  assert.match(
    calls.progress[0].id,
    /[0-9a-f-]{8}/,
    "the row gets a generated id",
  );
});

test("existing memberships resolve on the fast path without opening a transaction", async () => {
  let transactions = 0;
  let fastReads = 0;
  const repository = {
    listMemberships: async () => {
      fastReads += 1;
      return [{ workspaceId: "ws-1", workspaceName: "المتجر", role: "owner" }];
    },
    transaction: async () => {
      transactions += 1;
      throw new Error("should not open a transaction");
    },
  };

  const context = await resolveWorkspaceContext(repository, "user-existing");
  assert.equal(fastReads, 1);
  assert.equal(transactions, 0);
  assert.deepEqual(context, {
    userId: "user-existing",
    workspaceId: "ws-1",
    workspaceName: "المتجر",
    role: "owner",
  });
});

test("empty fast-path lookup falls back to the locked provisioning transaction", async () => {
  const { repository, calls } = fakeRepository();
  let fastReads = 0;
  repository.listMemberships = async () => {
    fastReads += 1;
    return [];
  };

  await assert.rejects(
    resolveWorkspaceContext(repository, "user-new", undefined),
    (error) =>
      error instanceof WorkspaceContextError &&
      error.code === "WORKSPACE_SELECTION_REQUIRED",
  );
  assert.equal(fastReads, 1);
  assert.deepEqual(calls.locked, ["user-new"]);
  assert.equal(calls.created.length, 1);
});

test("an empty user id is rejected before any write", async () => {
  const { repository, calls } = fakeRepository();
  await assert.rejects(
    resolveWorkspaceContext(repository, "  ", undefined),
    (error) =>
      error instanceof WorkspaceContextError && error.statusCode === 401,
  );
  assert.equal(calls.progress.length, 0, "nothing was provisioned");
});

test("the workspace is created under the bootstrap name and owned by the user", async () => {
  const { repository, calls } = fakeRepository();
  await assert.rejects(
    resolveWorkspaceContext(repository, "user-1", undefined),
  );

  // The setup screen treats this exact name as "not named yet" via
  // `isBootstrapWorkspaceName`; changing it here without changing there is what
  // let «مساحة العمل» be saved as a business name.
  assert.equal(calls.created[0].name, "مساحة العمل");
  assert.equal(calls.created[0].createdBy, "user-1");
});
