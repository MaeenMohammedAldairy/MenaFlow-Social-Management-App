import assert from "node:assert/strict";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import test from "node:test";
import {
  decryptMetaToken,
  decryptMetaTokenForRotation,
  decryptSensitiveValue,
  decryptSensitiveValueForRotation,
  encryptMetaToken,
  encryptSensitiveValue,
} from "./meta-token-crypto.ts";

const originalEncryptionKey = process.env.ENCRYPTION_KEY;

test("encrypts tokens as v2 IV/tag/ciphertext and decrypts them back", () => {
  try {
    process.env.ENCRYPTION_KEY = "test-encryption-key";
    const encrypted = encryptMetaToken("meta-access-token");
    assert.match(encrypted, /^v2:[\w-]+:[\w-]+:[\w-]+$/);
    assert.equal(decryptMetaToken(encrypted), "meta-access-token");
  } finally {
    if (originalEncryptionKey === undefined) {
      delete process.env.ENCRYPTION_KEY;
    } else {
      process.env.ENCRYPTION_KEY = originalEncryptionKey;
    }
  }
});

test("encrypts arbitrary private values with the shared authenticated format", () => {
  const configuredKey = process.env.ENCRYPTION_KEY;
  try {
    process.env.ENCRYPTION_KEY = "test-encryption-key";
    const encrypted = encryptSensitiveValue("private WhatsApp text");
    assert.match(encrypted, /^v2:[\w-]+:[\w-]+:[\w-]+$/);
    assert.notEqual(encrypted, "private WhatsApp text");
    assert.equal(decryptSensitiveValue(encrypted), "private WhatsApp text");
    assert.equal(
      decryptSensitiveValueForRotation(encrypted).value,
      "private WhatsApp text",
    );
  } finally {
    if (configuredKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = configuredKey;
  }
});

test("requires an encryption key instead of silently using a default", () => {
  const configuredKey = process.env.ENCRYPTION_KEY;
  try {
    delete process.env.ENCRYPTION_KEY;
    assert.throws(() => encryptMetaToken("meta-access-token"), {
      message: "MISSING_ENCRYPTION_KEY",
    });
  } finally {
    if (configuredKey === undefined) {
      delete process.env.ENCRYPTION_KEY;
    } else {
      process.env.ENCRYPTION_KEY = configuredKey;
    }
  }
});

test("requires a configured encryption key when decrypting", () => {
  const configuredKey = process.env.ENCRYPTION_KEY;
  try {
    delete process.env.ENCRYPTION_KEY;
    assert.throws(
      () => decryptMetaToken("valid-looking-iv:valid-looking-tag:ciphertext"),
      { message: "MISSING_ENCRYPTION_KEY" },
    );
  } finally {
    if (configuredKey === undefined) {
      delete process.env.ENCRYPTION_KEY;
    } else {
      process.env.ENCRYPTION_KEY = configuredKey;
    }
  }
});

test("decrypts with an explicitly configured previous key and returns a rotated ciphertext", () => {
  const configuredKey = process.env.ENCRYPTION_KEY;
  const configuredPreviousKey = process.env.ENCRYPTION_KEY_PREVIOUS;
  try {
    process.env.ENCRYPTION_KEY = "previous-test-encryption-key";
    process.env.ENCRYPTION_KEY_PREVIOUS = "previous-test-encryption-key";
    const oldCiphertext = encryptMetaToken("legacy-test-token");
    process.env.ENCRYPTION_KEY = "replacement-current-test-key";

    const result = decryptMetaTokenForRotation(oldCiphertext);
    assert.equal(result.accessToken, "legacy-test-token");
    assert.ok(result.rotatedCiphertext);
    assert.notEqual(result.rotatedCiphertext, oldCiphertext);
    assert.equal(
      decryptMetaToken(result.rotatedCiphertext),
      "legacy-test-token",
    );
  } finally {
    if (configuredKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = configuredKey;
    if (configuredPreviousKey === undefined)
      delete process.env.ENCRYPTION_KEY_PREVIOUS;
    else process.env.ENCRYPTION_KEY_PREVIOUS = configuredPreviousKey;
  }
});

test("does not fall back to an embedded legacy key", () => {
  const configuredKey = process.env.ENCRYPTION_KEY;
  const configuredPreviousKey = process.env.ENCRYPTION_KEY_PREVIOUS;
  try {
    process.env.ENCRYPTION_KEY = "current-test-encryption-key";
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    assert.throws(
      () =>
        decryptMetaToken("legacy-ciphertext-that-current-key-cannot-decrypt"),
      { message: "INVALID_ENCRYPTED_TOKEN" },
    );
  } finally {
    if (configuredKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = configuredKey;
    if (configuredPreviousKey === undefined)
      delete process.env.ENCRYPTION_KEY_PREVIOUS;
    else process.env.ENCRYPTION_KEY_PREVIOUS = configuredPreviousKey;
  }
});

test("rejects malformed and tampered encrypted tokens", () => {
  const configuredKey = process.env.ENCRYPTION_KEY;
  try {
    process.env.ENCRYPTION_KEY = "test-encryption-key";
    assert.throws(() => decryptMetaToken("not-an-encrypted-token"), {
      message: "INVALID_ENCRYPTED_TOKEN",
    });

    const [, iv, tag, ciphertext] =
      encryptMetaToken("meta-access-token").split(":");
    const tamperedTag = `${tag[0] === "A" ? "B" : "A"}${tag.slice(1)}`;
    const tampered = `${iv}:${tamperedTag}:${ciphertext}`;
    assert.throws(() => decryptMetaToken(tampered));
  } finally {
    if (configuredKey === undefined) {
      delete process.env.ENCRYPTION_KEY;
    } else {
      process.env.ENCRYPTION_KEY = configuredKey;
    }
  }
});

// Payloads written before v2: raw SHA-256 key, three fields, no prefix.
function legacyPayloadFor(value, secret) {
  const iv = randomBytes(12);
  const cipher = createCipheriv(
    "aes-256-gcm",
    createHash("sha256").update(secret, "utf8").digest(),
    iv,
  );
  const encrypted = Buffer.concat([
    cipher.update(value, "utf8"),
    cipher.final(),
  ]);
  return [
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url"),
  ].join(":");
}

test("payloads written before v2 still decrypt and rotate to v2", () => {
  const configuredKey = process.env.ENCRYPTION_KEY;
  const configuredPreviousKey = process.env.ENCRYPTION_KEY_PREVIOUS;
  try {
    process.env.ENCRYPTION_KEY = "current-test-encryption-key-for-legacy";
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    const legacy = legacyPayloadFor(
      "stored-before-v2",
      process.env.ENCRYPTION_KEY,
    );
    assert.equal(decryptMetaToken(legacy), "stored-before-v2");

    process.env.ENCRYPTION_KEY_PREVIOUS = "previous-test-encryption-key-legacy";
    process.env.ENCRYPTION_KEY = "replacement-test-encryption-key-legacy";
    const legacyUnderPrevious = legacyPayloadFor(
      "rotated-from-legacy",
      process.env.ENCRYPTION_KEY_PREVIOUS,
    );
    const rotated = decryptMetaTokenForRotation(legacyUnderPrevious);
    assert.equal(rotated.accessToken, "rotated-from-legacy");
    assert.match(rotated.rotatedCiphertext, /^v2:/);
    assert.equal(
      decryptMetaToken(rotated.rotatedCiphertext),
      "rotated-from-legacy",
    );
  } finally {
    if (configuredKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = configuredKey;
    if (configuredPreviousKey === undefined)
      delete process.env.ENCRYPTION_KEY_PREVIOUS;
    else process.env.ENCRYPTION_KEY_PREVIOUS = configuredPreviousKey;
  }
});

test("the v2 key is derived with scrypt, not the raw SHA-256 used for legacy payloads", () => {
  const configuredKey = process.env.ENCRYPTION_KEY;
  try {
    process.env.ENCRYPTION_KEY = "derivation-check-encryption-key-value";
    const v2 = encryptMetaToken("same-plaintext");
    // A v2 payload must not decrypt under the legacy derivation.
    const [, iv, tag, ciphertext] = v2.split(":");
    const legacyDecipherKey = createHash("sha256")
      .update(process.env.ENCRYPTION_KEY, "utf8")
      .digest();
    assert.throws(() => {
      const decipher = createDecipheriv(
        "aes-256-gcm",
        legacyDecipherKey,
        Buffer.from(iv, "base64url"),
      );
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      Buffer.concat([
        decipher.update(Buffer.from(ciphertext, "base64url")),
        decipher.final(),
      ]);
    });
  } finally {
    if (configuredKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = configuredKey;
  }
});

test("empty strings round-trip and legacy SHA-256 payloads rotate under the current key", async () => {
  const { decryptSensitiveValueForRotation, encryptSensitiveValue } =
    await import("./meta-token-crypto.ts");
  const configuredKey = process.env.ENCRYPTION_KEY;
  try {
    process.env.ENCRYPTION_KEY = "rotation-test-encryption-key-value-32!!";
    const emptyCipher = encryptSensitiveValue("");
    assert.equal(decryptMetaToken(emptyCipher), "");
    assert.equal(decryptSensitiveValueForRotation(emptyCipher).value, "");

    const legacyKey = createHash("sha256")
      .update(process.env.ENCRYPTION_KEY, "utf8")
      .digest();
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", legacyKey, iv);
    const encrypted = Buffer.concat([
      cipher.update("legacy-secret", "utf8"),
      cipher.final(),
    ]);
    const legacyPayload = `${iv.toString("base64url")}:${cipher.getAuthTag().toString("base64url")}:${encrypted.toString("base64url")}`;
    const rotated = decryptSensitiveValueForRotation(legacyPayload);
    assert.equal(rotated.value, "legacy-secret");
    assert.ok(rotated.rotatedCiphertext?.startsWith("v2:"));
    assert.equal(decryptMetaToken(rotated.rotatedCiphertext), "legacy-secret");
  } finally {
    if (configuredKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = configuredKey;
  }
});
