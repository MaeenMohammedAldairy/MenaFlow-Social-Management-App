import assert from "node:assert/strict";
import test from "node:test";
import {
  completeWebSsoCallback,
  isOAuthSignUpMissingRequirements,
  resolveNativeSsoOutcome,
  suggestUsernameFromProfile,
} from "./oauth-flow.ts";

test("suggestUsernameFromProfile derives a valid Clerk username from Google profile", () => {
  assert.equal(
    suggestUsernameFromProfile({
      emailAddress: "Ahmad.Al-Dairy+shop@gmail.com",
    }),
    "ahmad_al-dairy_shop",
  );
  assert.equal(
    suggestUsernameFromProfile({ emailAddress: "ali@gmail.com" }),
    "ali_user",
  );
  assert.equal(
    suggestUsernameFromProfile({
      username: "custom_merchant",
      emailAddress: "ignored@gmail.com",
    }),
    "custom_merchant",
  );
});

test("isOAuthSignUpMissingRequirements detects verified external or OAuth-verified email sign-ups", () => {
  assert.equal(
    isOAuthSignUpMissingRequirements({
      id: "sua_123",
      status: "missing_requirements",
      missingFields: ["username"],
      unverifiedFields: [],
      emailAddress: "merchant@gmail.com",
      verifications: {
        externalAccount: { status: "verified" },
        emailAddress: { status: "verified" },
      },
    }),
    true,
  );

  assert.equal(
    isOAuthSignUpMissingRequirements({
      id: "sua_456",
      status: "missing_requirements",
      missingFields: ["username"],
      unverifiedFields: ["email_address"],
      emailAddress: "merchant@gmail.com",
      verifications: {
        externalAccount: { status: null },
        emailAddress: { status: "unverified" },
      },
    }),
    false,
  );
});

test("resolveNativeSsoOutcome handles session activation, cancellation, missing requirements, and 2FA", async () => {
  const events = [];
  const callbacks = {
    navigateToApp: () => events.push("app"),
    navigateToSignUp: () => events.push("sign-up"),
    navigateToSignIn: () => events.push("sign-in"),
  };

  const activated = await resolveNativeSsoOutcome(
    {
      createdSessionId: "sess_1",
      setActive: async ({ session }) => events.push(`active:${session}`),
      authSessionResult: { type: "success" },
    },
    callbacks,
  );
  assert.equal(activated.kind, "activated");
  assert.deepEqual(events, ["active:sess_1", "app"]);

  events.length = 0;
  const cancelled = await resolveNativeSsoOutcome(
    {
      createdSessionId: null,
      authSessionResult: { type: "cancel" },
    },
    callbacks,
  );
  assert.equal(cancelled.kind, "cancelled");
  assert.deepEqual(events, []);

  events.length = 0;
  const missingReq = await resolveNativeSsoOutcome(
    {
      createdSessionId: null,
      authSessionResult: {
        type: "success",
        url: "menaflow-mobile://sso-callback",
      },
      signUp: { status: "missing_requirements", missingFields: ["username"] },
    },
    callbacks,
  );
  assert.equal(missingReq.kind, "needs_sign_up_completion");
  assert.deepEqual(events, ["sign-up"]);

  events.length = 0;
  const secondFactor = await resolveNativeSsoOutcome(
    {
      createdSessionId: null,
      authSessionResult: {
        type: "success",
        url: "menaflow-mobile://sso-callback",
      },
      signIn: { status: "needs_client_trust" },
    },
    callbacks,
  );
  assert.equal(secondFactor.kind, "needs_second_factor");
  assert.deepEqual(events, ["sign-in"]);
});

test("completeWebSsoCallback finalizes completed sign-in and respects Safari ITP decorateUrl", async () => {
  const events = [];
  const outcome = await completeWebSsoCallback({
    clerk: { setActive: async () => {} },
    isSignedIn: false,
    signIn: {
      status: "complete",
      isTransferable: false,
      create: async () => ({ error: null }),
      finalize: async ({ navigate } = {}) => {
        await navigate?.({
          decorateUrl: (u) => `https://clerk.example.com/sync?r=${u}`,
        });
        return { error: null };
      },
    },
    signUp: {
      status: null,
      isTransferable: false,
      create: async () => ({ error: null }),
      finalize: async () => ({ error: null }),
    },
    search: "",
    navigateToApp: () => events.push("app"),
    navigateToSignIn: () => events.push("sign-in"),
    navigateToSignUp: () => events.push("sign-up"),
    navigateExternalUrl: (url) => events.push(`ext:${url}`),
  });

  assert.equal(outcome.kind, "finalized_sign_in");
  assert.deepEqual(events, ["ext:https://clerk.example.com/sync?r=/"]);
});

test("completeWebSsoCallback transfers new Google users to sign-up and routes missing_requirements to /sign-up", async () => {
  const events = [];
  const signUp = {
    id: "sua_new",
    status: null,
    missingFields: [],
    isTransferable: false,
    create: async ({ transfer }) => {
      events.push(`signUp.create:${transfer}`);
      signUp.status = "missing_requirements";
      signUp.missingFields = ["username"];
      return { error: null };
    },
    finalize: async () => ({ error: null }),
  };

  const outcome = await completeWebSsoCallback({
    clerk: { setActive: async () => {} },
    isSignedIn: false,
    signIn: {
      status: "needs_identifier",
      isTransferable: true,
      create: async () => ({ error: null }),
      finalize: async () => ({ error: null }),
    },
    signUp,
    search: "",
    navigateToApp: () => events.push("app"),
    navigateToSignIn: () => events.push("sign-in"),
    navigateToSignUp: () => events.push("sign-up"),
    navigateExternalUrl: (url) => events.push(`ext:${url}`),
  });

  assert.equal(outcome.kind, "redirect_sign_up");
  assert.deepEqual(events, ["signUp.create:true", "sign-up"]);
});

test("completeWebSsoCallback routes needs_client_trust and no-active-flow safely instead of hanging", async () => {
  const events = [];
  const clientTrustOutcome = await completeWebSsoCallback({
    clerk: { setActive: async () => {} },
    isSignedIn: false,
    signIn: {
      status: "needs_client_trust",
      isTransferable: false,
      create: async () => ({ error: null }),
      finalize: async () => ({ error: null }),
    },
    signUp: {
      status: null,
      isTransferable: false,
      create: async () => ({ error: null }),
      finalize: async () => ({ error: null }),
    },
    search: "",
    navigateToApp: () => events.push("app"),
    navigateToSignIn: () => events.push("sign-in"),
    navigateToSignUp: () => events.push("sign-up"),
    navigateExternalUrl: () => {},
  });
  assert.equal(clientTrustOutcome.kind, "redirect_sign_in");

  const emptyOutcome = await completeWebSsoCallback({
    clerk: { setActive: async () => {} },
    isSignedIn: false,
    signIn: {
      status: null,
      isTransferable: false,
      create: async () => ({ error: null }),
      finalize: async () => ({ error: null }),
    },
    signUp: {
      status: null,
      isTransferable: false,
      create: async () => ({ error: null }),
      finalize: async () => ({ error: null }),
    },
    search: "",
    navigateToApp: () => events.push("app"),
    navigateToSignIn: () => events.push("sign-in"),
    navigateToSignUp: () => events.push("sign-up"),
    navigateExternalUrl: () => {},
  });
  assert.equal(emptyOutcome.kind, "no_active_flow");
  assert.deepEqual(events, ["sign-in", "sign-in"]);
});
