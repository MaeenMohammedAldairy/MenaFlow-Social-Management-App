import assert from "node:assert/strict";
import test from "node:test";
import {
  assertProductionConfiguration,
  canManageMetaConnections,
  canWriteProducts,
  isLocalAuthDisabled,
  isPlaceholderSecret,
  requestOwnerId,
} from "./owner-access.ts";

function withEnvironment(values, operation) {
  const previous = new Map(
    Object.keys(values).map((key) => [key, process.env[key]]),
  );
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  try {
    operation();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("only workspace owners can manage Meta connections", () => {
  assert.equal(canManageMetaConnections("owner"), true);
  assert.equal(canManageMetaConnections("member"), false);
  assert.equal(canManageMetaConnections("admin"), false);
});

test("product writes admit the owner and the (so far unassigned) admin role only", () => {
  // The one deliberate difference from every other owner gate. Changing this
  // line is a product decision, which is why it is asserted here and not left
  // to a middleware three modules away.
  assert.equal(canWriteProducts("owner"), true);
  assert.equal(canWriteProducts("admin"), true);
  assert.equal(canWriteProducts("member"), false);
  assert.equal(canWriteProducts(""), false);
  assert.equal(canWriteProducts("unknown"), false);
});

test("local auth bypass requires an explicit development-only flag", () => {
  withEnvironment(
    { NODE_ENV: "production", MENA_AUTH_DISABLED: "true" },
    () => assert.equal(isLocalAuthDisabled(), false),
  );
  withEnvironment(
    { NODE_ENV: "development", MENA_AUTH_DISABLED: undefined },
    () => assert.equal(isLocalAuthDisabled(), false),
  );
  withEnvironment(
    { NODE_ENV: "development", MENA_AUTH_DISABLED: "true" },
    () => assert.equal(isLocalAuthDisabled(), true),
  );
});

test("local auth does not fall back to a shared default identity", () => {
  withEnvironment(
    {
      NODE_ENV: "development",
      MENA_AUTH_DISABLED: "true",
      MENA_OWNER_EMAIL: undefined,
    },
    () => assert.equal(requestOwnerId({}), null),
  );
});

test("local auth uses only its explicitly configured development identity", () => {
  withEnvironment(
    {
      NODE_ENV: "development",
      MENA_AUTH_DISABLED: "true",
      MENA_OWNER_EMAIL: "Owner@Example.com",
    },
    () => assert.equal(requestOwnerId({}), "dev:owner@example.com"),
  );
});

test("production auth configuration rejects the local bypass", () => {
  withEnvironment(
    {
      NODE_ENV: "production",
      MENA_AUTH_DISABLED: "true",
      CLERK_SECRET_KEY: "secret",
      CLERK_PUBLISHABLE_KEY: "publishable",
      ENCRYPTION_KEY: "a-production-encryption-key-with-at-least-32-chars",
      SUPABASE_URL: "https://project.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
      SUPABASE_STORAGE_BUCKET: "whatsapp-media",
    },
    () =>
      assert.throws(
        () => assertProductionConfiguration(),
        /MENA_AUTH_DISABLED must not be enabled in production/,
      ),
  );
});

test("production auth configuration requires both Clerk keys", () => {
  withEnvironment(
    {
      NODE_ENV: "production",
      MENA_AUTH_DISABLED: undefined,
      CLERK_SECRET_KEY: undefined,
      CLERK_PUBLISHABLE_KEY: "publishable",
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: undefined,
      ENCRYPTION_KEY: "a-production-encryption-key-with-at-least-32-chars",
      SUPABASE_URL: "https://project.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
      SUPABASE_STORAGE_BUCKET: "whatsapp-media",
    },
    () =>
      assert.throws(
        () => assertProductionConfiguration(),
        /CLERK_SECRET_KEY and CLERK_PUBLISHABLE_KEY must be configured/,
      ),
  );
});

test("production auth configuration accepts configured Clerk keys", () => {
  withEnvironment(
    {
      NODE_ENV: "production",
      MENA_AUTH_DISABLED: undefined,
      CLERK_SECRET_KEY: "secret",
      CLERK_PUBLISHABLE_KEY: undefined,
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "publishable",
      ENCRYPTION_KEY: "a-production-encryption-key-with-at-least-32-chars",
      SUPABASE_URL: "https://project.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
      SUPABASE_STORAGE_BUCKET: "whatsapp-media",
    },
    () => assert.doesNotThrow(() => assertProductionConfiguration()),
  );
});

test("production auth configuration rejects Clerk development keys", () => {
  withEnvironment(
    {
      NODE_ENV: "production",
      MENA_AUTH_DISABLED: undefined,
      MENA_ALLOW_CLERK_TEST_KEYS_IN_PRODUCTION: undefined,
      CLERK_SECRET_KEY: "sk_test_development",
      CLERK_PUBLISHABLE_KEY: "pk_test_development",
      ENCRYPTION_KEY: "a-production-encryption-key-with-at-least-32-chars",
      SUPABASE_URL: "https://project.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
      SUPABASE_STORAGE_BUCKET: "whatsapp-media",
    },
    () =>
      assert.throws(
        () => assertProductionConfiguration(),
        /Clerk test keys require MENA_ALLOW_CLERK_TEST_KEYS_IN_PRODUCTION=true/,
      ),
  );
});

test("production configuration requires a sufficiently long encryption key", () => {
  withEnvironment(
    {
      NODE_ENV: "production",
      MENA_AUTH_DISABLED: undefined,
      CLERK_SECRET_KEY: "secret",
      CLERK_PUBLISHABLE_KEY: "publishable",
      ENCRYPTION_KEY: "too-short",
    },
    () =>
      assert.throws(
        () => assertProductionConfiguration(),
        /ENCRYPTION_KEY must be configured with at least 32 characters/,
      ),
  );
});

test("production configuration requires a sufficiently long previous key when supplied", () => {
  withEnvironment(
    {
      NODE_ENV: "production",
      MENA_AUTH_DISABLED: undefined,
      CLERK_SECRET_KEY: "secret",
      CLERK_PUBLISHABLE_KEY: "publishable",
      ENCRYPTION_KEY: "a-production-encryption-key-with-at-least-32-chars",
      SUPABASE_URL: "https://project.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
      SUPABASE_STORAGE_BUCKET: "whatsapp-media",
      ENCRYPTION_KEY_PREVIOUS: "short",
    },
    () =>
      assert.throws(
        () => assertProductionConfiguration(),
        /ENCRYPTION_KEY_PREVIOUS must contain at least 32 characters/,
      ),
  );
});

test("production CORS origins must be exact HTTPS origins", () => {
  const common = {
    NODE_ENV: "production",
    MENA_AUTH_DISABLED: undefined,
    CLERK_SECRET_KEY: "secret",
    CLERK_PUBLISHABLE_KEY: "publishable",
    ENCRYPTION_KEY: "a-production-encryption-key-with-at-least-32-chars",
    SUPABASE_URL: "https://project.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
  };
  withEnvironment(
    { ...common, MENA_CORS_ORIGINS: "https://app.example.com" },
    () => assert.doesNotThrow(() => assertProductionConfiguration()),
  );
  withEnvironment(
    { ...common, MENA_CORS_ORIGINS: "http://app.example.com" },
    () =>
      assert.throws(
        () => assertProductionConfiguration(),
        /MENA_CORS_ORIGINS must contain comma-separated HTTPS origins/,
      ),
  );
  withEnvironment(
    { ...common, MENA_CORS_ORIGINS: "https://app.example.com/path" },
    () =>
      assert.throws(
        () => assertProductionConfiguration(),
        /MENA_CORS_ORIGINS must contain comma-separated HTTPS origins/,
      ),
  );
});

test("production Evolution configuration refuses to reuse the admin key as the webhook secret", () => {
  const common = {
    NODE_ENV: "production",
    MENA_AUTH_DISABLED: undefined,
    CLERK_SECRET_KEY: "secret",
    CLERK_PUBLISHABLE_KEY: "publishable",
    ENCRYPTION_KEY: "a-production-encryption-key-with-at-least-32-chars",
    SUPABASE_URL: "https://project.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
    // Clear anything the surrounding environment may already set, so these
    // assertions do not depend on the machine running them.
    WHATSAPP_EVOLUTION_API_KEY: undefined,
    WHATSAPP_EVOLUTION_WEBHOOK_SECRET: undefined,
  };

  // Evolution not enabled: no new requirement.
  withEnvironment(common, () =>
    assert.doesNotThrow(() => assertProductionConfiguration()),
  );

  // Enabled with a dedicated secret: accepted.
  withEnvironment(
    {
      ...common,
      WHATSAPP_EVOLUTION_API_KEY: "evolution-admin-key",
      WHATSAPP_EVOLUTION_WEBHOOK_SECRET: "dedicated-webhook-secret",
    },
    () => assert.doesNotThrow(() => assertProductionConfiguration()),
  );

  // Enabled without a dedicated secret: the admin-key fallback is refused.
  withEnvironment(
    { ...common, WHATSAPP_EVOLUTION_API_KEY: "evolution-admin-key" },
    () =>
      assert.throws(
        () => assertProductionConfiguration(),
        /WHATSAPP_EVOLUTION_WEBHOOK_SECRET must be configured in production/,
      ),
  );

  // Set to the admin key itself: refused, because that is the same exposure.
  withEnvironment(
    {
      ...common,
      WHATSAPP_EVOLUTION_API_KEY: "evolution-admin-key",
      WHATSAPP_EVOLUTION_WEBHOOK_SECRET: "evolution-admin-key",
    },
    () =>
      assert.throws(
        () => assertProductionConfiguration(),
        /WHATSAPP_EVOLUTION_WEBHOOK_SECRET must differ from WHATSAPP_EVOLUTION_API_KEY/,
      ),
  );

  // Blank values count as missing.
  withEnvironment(
    {
      ...common,
      WHATSAPP_EVOLUTION_API_KEY: "evolution-admin-key",
      WHATSAPP_EVOLUTION_WEBHOOK_SECRET: "   ",
    },
    () =>
      assert.throws(
        () => assertProductionConfiguration(),
        /WHATSAPP_EVOLUTION_WEBHOOK_SECRET must be configured in production/,
      ),
  );
});

test("production refuses to start without object storage, so uploads cannot fail per-request", () => {
  const base = {
    NODE_ENV: "production",
    MENA_AUTH_DISABLED: undefined,
    CLERK_SECRET_KEY: "secret",
    CLERK_PUBLISHABLE_KEY: "publishable",
    ENCRYPTION_KEY: "a-production-encryption-key-with-at-least-32-chars",
    SUPABASE_URL: undefined,
    SUPABASE_SERVICE_ROLE_KEY: undefined,
    SUPABASE_STORAGE_BUCKET: undefined,
    WHATSAPP_EVOLUTION_API_KEY: undefined,
  };
  withEnvironment(base, () =>
    assert.throws(
      () => assertProductionConfiguration(),
      /HTTPS object storage in production \(media storage: missing\)/,
    ),
  );
  // Half a configuration is a typo, not a feature flag.
  withEnvironment({ ...base, SUPABASE_URL: "https://project.supabase.co" }, () =>
    assert.throws(
      () => assertProductionConfiguration(),
      /media storage: incomplete/,
    ),
  );
  // Plain HTTP would let media be fetched by Meta over an unencrypted hop.
  withEnvironment(
    {
      ...base,
      SUPABASE_URL: "http://project.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
    },
    () =>
      assert.throws(
        () => assertProductionConfiguration(),
        /media storage: insecure/,
      ),
  );
});

test("placeholder secrets copied from .env.example are recognised", () => {
  for (const value of [
    "your-secure-32-char-random-key-here-123456",
    "replace-with-a-random-evolution-api-key",
    "replace-with-a-random-secret",
    "change-me-please-change-me-please-1234",
    "example-key-do-not-use-in-production-000",
  ]) {
    assert.equal(isPlaceholderSecret(value), true, value);
  }
  for (const value of [
    "a-production-encryption-key-with-at-least-32-chars",
    "9f8c2b7e4d1a6f03c5e8b2d7a4f1c9e6",
    "generated-key-7Hq2mZpL0vXwR4tY9cKd",
  ]) {
    assert.equal(isPlaceholderSecret(value), false, value);
  }
});

test("production refuses an ENCRYPTION_KEY copied from the template, without echoing it", () => {
  const placeholder = "your-secure-32-char-random-key-here-123456";
  withEnvironment(
    {
      NODE_ENV: "production",
      MENA_AUTH_DISABLED: undefined,
      CLERK_SECRET_KEY: "secret",
      CLERK_PUBLISHABLE_KEY: "publishable",
      ENCRYPTION_KEY: placeholder,
      SUPABASE_URL: "https://project.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
      SUPABASE_STORAGE_BUCKET: "whatsapp-media",
      WHATSAPP_EVOLUTION_API_KEY: undefined,
      WHATSAPP_EVOLUTION_WEBHOOK_SECRET: undefined,
    },
    () => {
      assert.throws(
        () => assertProductionConfiguration(),
        (error) =>
          /placeholder value from \.env\.example/.test(error.message) &&
          !error.message.includes(placeholder),
      );
    },
  );
});

test("production rejects weak or placeholder MENA_OWNER_CONSOLE_TOKEN and accepts valid 24+ char tokens", () => {
  const baseEnv = {
    NODE_ENV: "production",
    MENA_AUTH_DISABLED: undefined,
    MENA_ALLOW_LOCAL_DB: undefined,
    CLERK_SECRET_KEY: "secret",
    CLERK_PUBLISHABLE_KEY: "publishable",
    ENCRYPTION_KEY: "a-production-encryption-key-with-at-least-32-chars",
    SUPABASE_URL: "https://project.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
    SUPABASE_STORAGE_BUCKET: "whatsapp-media",
    WHATSAPP_EVOLUTION_API_KEY: undefined,
    WHATSAPP_EVOLUTION_WEBHOOK_SECRET: undefined,
  };
  withEnvironment(
    { ...baseEnv, MENA_OWNER_CONSOLE_TOKEN: "short-token" },
    () =>
      assert.throws(
        () => assertProductionConfiguration(),
        /MENA_OWNER_CONSOLE_TOKEN/,
      ),
  );
  withEnvironment(
    {
      ...baseEnv,
      MENA_OWNER_CONSOLE_TOKEN: "your-owner-console-token-with-enough-length",
    },
    () =>
      assert.throws(
        () => assertProductionConfiguration(),
        /MENA_OWNER_CONSOLE_TOKEN/,
      ),
  );
  withEnvironment(
    {
      ...baseEnv,
      MENA_OWNER_CONSOLE_TOKEN:
        "alpha-owner-token-24plus-chars,beta-owner-token-24plus-chars",
    },
    () => assert.doesNotThrow(() => assertProductionConfiguration()),
  );
});

test("production validates MENA_PUBLIC_MEDIA_BASE_URL when configured", () => {
  const baseEnv = {
    NODE_ENV: "production",
    MENA_AUTH_DISABLED: undefined,
    MENA_ALLOW_LOCAL_DB: undefined,
    CLERK_SECRET_KEY: "secret",
    CLERK_PUBLISHABLE_KEY: "publishable",
    ENCRYPTION_KEY: "a-production-encryption-key-with-at-least-32-chars",
    SUPABASE_URL: "https://project.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
    SUPABASE_STORAGE_BUCKET: "whatsapp-media",
    WHATSAPP_EVOLUTION_API_KEY: undefined,
    WHATSAPP_EVOLUTION_WEBHOOK_SECRET: undefined,
  };
  withEnvironment(
    { ...baseEnv, MENA_PUBLIC_MEDIA_BASE_URL: "http://media.example.com" },
    () =>
      assert.throws(
        () => assertProductionConfiguration(),
        /MENA_PUBLIC_MEDIA_BASE_URL must be a valid HTTPS URL/,
      ),
  );
  withEnvironment(
    {
      ...baseEnv,
      MENA_PUBLIC_MEDIA_BASE_URL: "https://user:pass@media.example.com",
    },
    () =>
      assert.throws(
        () => assertProductionConfiguration(),
        /MENA_PUBLIC_MEDIA_BASE_URL must be a valid HTTPS URL/,
      ),
  );
  withEnvironment(
    { ...baseEnv, MENA_PUBLIC_MEDIA_BASE_URL: "https://media.example.com" },
    () => assert.doesNotThrow(() => assertProductionConfiguration()),
  );
});
