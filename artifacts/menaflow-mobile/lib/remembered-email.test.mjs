import assert from "node:assert/strict";
import test, { mock } from "node:test";

// In-memory stand-in for AsyncStorage so the real module logic runs.
const store = new Map();
let failNextRead = false;
mock.module("@react-native-async-storage/async-storage", {
  defaultExport: {
    getItem: async (key) => {
      if (failNextRead) {
        failNextRead = false;
        throw new Error("storage unavailable");
      }
      return store.has(key) ? store.get(key) : null;
    },
    setItem: async (key, value) => void store.set(key, value),
    removeItem: async (key) => void store.delete(key),
  },
});

const { readRememberMePreference, readRememberedEmail, syncRememberedEmail } =
  await import("./remembered-email.ts");

const reset = () => store.clear();

test("remember-me defaults to ticked when nothing was stored", async () => {
  reset();
  assert.equal(await readRememberMePreference(), true);
});

test("an unticked box is restored as unticked on the next visit", async () => {
  reset();
  await syncRememberedEmail("merchant@example.com", false);
  assert.equal(await readRememberMePreference(), false);
  assert.equal(await readRememberedEmail(), null);
});

test("a ticked box stores both the preference and the trimmed e-mail", async () => {
  reset();
  await syncRememberedEmail("  merchant@example.com  ", true);
  assert.equal(await readRememberMePreference(), true);
  assert.equal(await readRememberedEmail(), "merchant@example.com");
});

test("unticking clears a previously remembered e-mail", async () => {
  reset();
  await syncRememberedEmail("merchant@example.com", true);
  await syncRememberedEmail("merchant@example.com", false);
  assert.equal(await readRememberedEmail(), null);
});

test("a blank e-mail is never stored even when ticked", async () => {
  reset();
  await syncRememberedEmail("   ", true);
  assert.equal(await readRememberedEmail(), null);
});

test("a storage read failure falls back to the default instead of throwing", async () => {
  reset();
  failNextRead = true;
  assert.equal(await readRememberMePreference(), true);
});
