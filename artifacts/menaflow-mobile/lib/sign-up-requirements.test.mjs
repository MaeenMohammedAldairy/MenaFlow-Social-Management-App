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

test("an enabled-but-optional username is not sent, so the display name stays non-unique", () => {
  // The case that made #133 necessary: `usernameEnabled` with
  // `required: false`. Sending the name here turns it into a unique handle and
  // rejects a second merchant with the same name — for a value nothing reads.
  const requirements = resolveSignUpRequirements(
    {
      userSettings: {
        attributes: {
          username: { enabled: true, required: false },
          first_name: { enabled: false, required: false },
          last_name: { enabled: false, required: false },
        },
        usernameSettings: { min_length: 4, max_length: 64 },
        signUp: { legal_consent_enabled: false },
      },
    },
    null,
  );
  assert.equal(requirements.usernameEnabled, true);
  assert.equal(requirements.usernameRequired, false);

  const asciiName = buildPasswordSignUpParams({
    emailAddress: "merchant@example.com",
    password: "StrongPassword123!",
    usernameOrName: "mohammed",
    requirements,
  });
  assert.equal(asciiName.validationError, undefined);
  assert.equal(
    asciiName.params?.username,
    undefined,
    "valid ASCII names must not become handles",
  );

  const arabicName = buildPasswordSignUpParams({
    emailAddress: "merchant@example.com",
    password: "StrongPassword123!",
    usernameOrName: "محمد الشامي",
    requirements,
  });
  assert.equal(
    arabicName.validationError,
    undefined,
    "Arabic names must not be rejected",
  );
  assert.deepEqual(arabicName.params?.unsafeMetadata, {
    displayName: "محمد الشامي",
  });
});

test("username validation accepts exactly what both validators claim to accept", () => {
  // Two patterns guard the same field: `validateClerkUsername` here and
  // `usernameFormatError` in lib/signup-identity.ts. They disagreed on the
  // dot — this one rejected `merchant.ye` while the other accepted it — so the
  // same username was fine on one screen and invalid on the next, and Clerk
  // (which allows dots by default) got a request it could have accepted.
  for (const value of [
    "merchant.ye",
    "merchant_ye",
    "merchant-ye",
    "merchant1",
  ]) {
    assert.equal(
      validateClerkUsername(value, { minLength: 4, maxLength: 64 }),
      null,
      `${value} must be a valid username`,
    );
  }
  for (const value of ["merchant ye", "merchant@ye", "ميرتشانت"]) {
    assert.notEqual(
      validateClerkUsername(value, { minLength: 4, maxLength: 64 }),
      null,
      `${value} must be rejected`,
    );
  }
});
