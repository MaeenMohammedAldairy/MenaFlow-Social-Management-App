import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPasswordSignUpParams,
  resolveSignUpRequirements,
  validateClerkUsername,
} from "./sign-up-requirements.ts";

test("resolveSignUpRequirements reads Clerk environment before signUp.id exists", () => {
  const reqs = resolveSignUpRequirements(
    {
      userSettings: {
        attributes: {
          username: { enabled: true, required: true },
          first_name: { enabled: true, required: false },
          last_name: { enabled: true, required: false },
        },
        usernameSettings: { min_length: 4, max_length: 32 },
        passwordSettings: { min_length: 8, max_length: 72 },
        signUp: { legal_consent_enabled: false },
      },
    },
    { requiredFields: [], optionalFields: [], missingFields: [] },
  );

  assert.equal(reqs.usernameEnabled, true);
  assert.equal(reqs.usernameRequired, true);
  assert.equal(reqs.usernameMinLength, 4);
  assert.equal(reqs.usernameMaxLength, 32);
  assert.equal(reqs.firstNameEnabled, true);
  assert.equal(reqs.clerkLegalConsentEnabled, false);
});

test("buildPasswordSignUpParams sends username on initial submit when required by Clerk environment", () => {
  const requirements = resolveSignUpRequirements(
    {
      userSettings: {
        attributes: {
          username: { enabled: true, required: true },
        },
        signUp: { legal_consent_enabled: true },
      },
    },
    { requiredFields: [], optionalFields: [], missingFields: [] },
  );

  const built = buildPasswordSignUpParams({
    emailAddress: "merchant@example.com",
    password: "StrongPassword123!",
    usernameOrName: "merchant_ye",
    requirements,
  });

  assert.equal(built.validationError, undefined);
  assert.deepEqual(built.params, {
    emailAddress: "merchant@example.com",
    password: "StrongPassword123!",
    username: "merchant_ye",
    legalAccepted: true,
    unsafeMetadata: { displayName: "merchant_ye" },
  });
});

test("buildPasswordSignUpParams rejects Arabic or short usernames when Clerk requires username", () => {
  const requirements = resolveSignUpRequirements(
    {
      userSettings: {
        attributes: {
          username: { enabled: true, required: true },
        },
      },
    },
    null,
  );

  const arabicResult = buildPasswordSignUpParams({
    emailAddress: "merchant@example.com",
    password: "StrongPassword123!",
    usernameOrName: "متجر الخير",
    requirements,
  });
  assert.match(arabicResult.validationError ?? "", /الأحرف الإنجليزية/);

  assert.match(validateClerkUsername("abc") ?? "", /بين 4 و64/);
});

test("buildPasswordSignUpParams omits disabled Clerk params while preserving Arabic displayName when username is optional/disabled", () => {
  const requirements = resolveSignUpRequirements(
    {
      userSettings: {
        attributes: {
          username: { enabled: false, required: false },
          first_name: { enabled: true, required: false },
          last_name: { enabled: true, required: false },
        },
        signUp: { legal_consent_enabled: false },
      },
    },
    null,
  );

  const built = buildPasswordSignUpParams({
    emailAddress: "merchant@example.com",
    password: "StrongPassword123!",
    usernameOrName: "معين الديري",
    requirements,
  });

  assert.equal(built.validationError, undefined);
  assert.deepEqual(built.params, {
    emailAddress: "merchant@example.com",
    password: "StrongPassword123!",
    firstName: "معين",
    lastName: "الديري",
    unsafeMetadata: { displayName: "معين الديري" },
  });
});
