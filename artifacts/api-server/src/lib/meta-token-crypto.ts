import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
} from "node:crypto";

/**
 * Encrypted-at-rest values (Meta tokens, WhatsApp payloads).
 *
 * Two payload formats are readable; only one is written.
 *
 * - `v2:<iv>:<tag>:<ciphertext>` — written by this module. The AES key is derived
 *   from the configured secret with scrypt, so a human-chosen secret is stretched
 *   against offline guessing. The prefix lets future formats be told apart.
 * - `<iv>:<tag>:<ciphertext>` — the legacy format, written before v2. Its key is
 *   the raw SHA-256 of the secret. It stays readable so existing rows keep
 *   working; rotation (`decryptSensitiveValueForRotation`) rewrites them as v2.
 *
 * Rolling the application back to a version that predates v2 makes v2 rows
 * unreadable. Roll back only to a build that includes this file.
 *
 * `metaTokenEncryptionKey()` is NOT the AES key for v2 and must not change: the
 * media URL signer (`public-media-url.ts`) uses it as an HMAC key, and changing it
 * would invalidate every signed URL already handed out.
 */

const V2_PREFIX = "v2";
// Fixed salt: its job is to tie the derivation to this application, not to hide
// anything. Secrecy comes from the secret; the salt only stops precomputed tables
// from being shared across applications.
const V2_SALT = Buffer.from("menaflow:sensitive-value:v2", "utf8");
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 } as const;

// scrypt is deliberately slow; a bulk read decrypts thousands of rows with the
// same key, so the derived key is computed once per secret value.
const v2KeyCache = new Map<string, Buffer>();

/**
 * Derived keys kept per secret.
 *
 * A rotation needs the previous secret as well as the current one, so the cache
 * is sized for a couple of rotations rather than exactly one. Without a cap the
 * map would grow by one entry on every rotation for the life of the process —
 * small, but unbounded, and a cache that only grows is a slow leak. Insertion
 * order makes evicting the oldest O(1).
 */
const V2_KEY_CACHE_MAX_ENTRIES = 4;

function requireEncryptionSecret(): string {
  const secret = process.env.ENCRYPTION_KEY;
  if (!secret) throw new Error("MISSING_ENCRYPTION_KEY");
  return secret;
}

function v2Key(secret: string): Buffer {
  const cached = v2KeyCache.get(secret);
  if (cached) {
    // Refresh insertion order, so the secret in use is never the one evicted
    // when a rotation adds a new one.
    v2KeyCache.delete(secret);
    v2KeyCache.set(secret, cached);
    return cached;
  }
  const key = scryptSync(secret, V2_SALT, 32, SCRYPT_PARAMS);
  if (v2KeyCache.size >= V2_KEY_CACHE_MAX_ENTRIES) {
    const oldest = v2KeyCache.keys().next().value;
    if (oldest !== undefined) v2KeyCache.delete(oldest);
  }
  v2KeyCache.set(secret, key);
  return key;
}

function legacyKey(secret: string): Buffer {
  return createHash("sha256").update(secret, "utf8").digest();
}

export function metaTokenEncryptionKey(): Buffer {
  return legacyKey(requireEncryptionSecret());
}

export function metaTokenVerificationKeys(): Buffer[] {
  const currentSecret = requireEncryptionSecret();
  const keys = [legacyKey(currentSecret)];
  const previousSecret = process.env.ENCRYPTION_KEY_PREVIOUS;
  if (previousSecret && previousSecret !== currentSecret) {
    keys.push(legacyKey(previousSecret));
  }
  return keys;
}

export function encryptSensitiveValue(value: string): string {
  const key = v2Key(requireEncryptionSecret());
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(value, "utf8"),
    cipher.final(),
  ]);
  return [
    V2_PREFIX,
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url"),
  ].join(":");
}

export function encryptMetaToken(token: string): string {
  return encryptSensitiveValue(token);
}

export type DecryptedSensitiveValue = {
  value: string;
  rotatedCiphertext?: string;
};

export function decryptSensitiveValue(payload: string): string {
  return decryptSensitiveValueForRotation(payload).value;
}

export function decryptSensitiveValueForRotation(
  payload: string,
): DecryptedSensitiveValue {
  const currentKey = requireEncryptionSecret();

  try {
    const decrypted = decryptWithSecretDetailed(payload, currentKey);
    return decrypted.legacy
      ? {
          value: decrypted.value,
          rotatedCiphertext: encryptSensitiveValue(decrypted.value),
        }
      : { value: decrypted.value };
  } catch {
    const previousKey = process.env.ENCRYPTION_KEY_PREVIOUS;
    if (!previousKey || previousKey === currentKey) {
      throw new Error("INVALID_ENCRYPTED_TOKEN");
    }

    try {
      const value = decryptWithSecret(payload, previousKey);
      return {
        value,
        rotatedCiphertext: encryptSensitiveValue(value),
      };
    } catch {
      throw new Error("INVALID_ENCRYPTED_TOKEN");
    }
  }
}

export interface DecryptedMetaToken {
  accessToken: string;
  rotatedCiphertext?: string;
}

export function decryptMetaToken(payload: string): string {
  return decryptSensitiveValue(payload);
}

export function decryptMetaTokenForRotation(payload: string): DecryptedMetaToken {
  const decrypted = decryptSensitiveValueForRotation(payload);
  return {
    accessToken: decrypted.value,
    ...(decrypted.rotatedCiphertext
      ? { rotatedCiphertext: decrypted.rotatedCiphertext }
      : {}),
  };
}

function decryptWithSecret(payload: string, secret: string): string {
  return decryptWithSecretDetailed(payload, secret).value;
}

function decryptWithSecretDetailed(
  payload: string,
  secret: string,
): { value: string; legacy: boolean } {
  const parts = payload.split(":");
  let key: Buffer;
  let legacy = false;
  let ivValue: string | undefined;
  let tagValue: string | undefined;
  let encryptedValue: string | undefined;

  if (parts.length === 4 && parts[0] === V2_PREFIX) {
    [, ivValue, tagValue, encryptedValue] = parts;
    key = v2Key(secret);
  } else if (parts.length === 3) {
    [ivValue, tagValue, encryptedValue] = parts;
    key = legacyKey(secret);
    legacy = true;
  } else {
    throw new Error("INVALID_ENCRYPTED_TOKEN");
  }

  if (!ivValue || !tagValue || encryptedValue === undefined) {
    throw new Error("INVALID_ENCRYPTED_TOKEN");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(ivValue, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(tagValue, "base64url"));
  const value = Buffer.concat([
    decipher.update(Buffer.from(encryptedValue, "base64url")),
    decipher.final(),
  ]).toString("utf8");
  return { value, legacy };
}
