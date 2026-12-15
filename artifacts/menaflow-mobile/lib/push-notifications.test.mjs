import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const requireFromApiServer = createRequire(
  new URL("../../api-server/package.json", import.meta.url),
);
const { build } = requireFromApiServer("esbuild");

async function loadMobilePush({
  isDevice = true,
  projectId = "eas-project-123",
  platformOs = "ios",
  existingPermission = { granted: false, ios: { status: 3 } },
  requestedPermission = { granted: true },
  expoToken = "ExponentPushToken[mobile-token-123456]",
  initialStorage = new Map(),
  onRegister = async () => {},
  onUnregister = async () => {},
} = {}) {
  const storage = new Map(initialStorage);
  const calls = {
    register: [],
    unregister: [],
    requestPermissions: 0,
    channels: [],
  };

  globalThis.__mobilePushTest = {
    isDevice,
    projectId,
    platformOs,
    existingPermission,
    requestedPermission,
    expoToken,
    storage,
    calls,
    onRegister,
    onUnregister,
  };

  const stubs = {
    "expo-constants": `
      const __mp = globalThis.__mobilePushTest;
      export default {
        deviceId: "device-1",
        expoConfig: __mp.projectId ? { extra: { eas: { projectId: __mp.projectId } } } : {},
      };
    `,
    "expo-device": `
      const __mp = globalThis.__mobilePushTest;
      export const isDevice = __mp.isDevice;
    `,
    "expo-notifications": `
      const __mp = globalThis.__mobilePushTest;
      export const IosAuthorizationStatus = { PROVISIONAL: 3, AUTHORIZED: 2, DENIED: 1 };
      export const AndroidImportance = { HIGH: 4 };
      export const AndroidNotificationVisibility = { PRIVATE: 0 };
      export const setNotificationChannelAsync = async (id, cfg) => { __mp.calls.channels.push({ id, cfg }); };
      export const getPermissionsAsync = async () => __mp.existingPermission;
      export const requestPermissionsAsync = async () => {
        __mp.calls.requestPermissions += 1;
        return __mp.requestedPermission;
      };
      export const getExpoPushTokenAsync = async () => ({ data: __mp.expoToken });
      export const setNotificationHandler = () => {};
      export const addNotificationReceivedListener = () => ({ remove() {} });
      export const addNotificationResponseReceivedListener = () => ({ remove() {} });
      export const getLastNotificationResponseAsync = async () => null;
    `,
    "@react-native-async-storage/async-storage": `
      const __mp = globalThis.__mobilePushTest;
      export default {
        getItem: async (k) => __mp.storage.get(k) ?? null,
        setItem: async (k, v) => { __mp.storage.set(k, v); },
        removeItem: async (k) => { __mp.storage.delete(k); },
      };
    `,
    "react-native": `
      const __mp = globalThis.__mobilePushTest;
      export const Platform = { OS: __mp.platformOs };
    `,
    "expo-router": `export const router = { push: () => {} };`,
    "@workspace/api-client-react": `
      const __mp = globalThis.__mobilePushTest;
      export const registerPushToken = async (payload) => {
        __mp.calls.register.push(payload);
        return __mp.onRegister(payload);
      };
      export const unregisterPushToken = async (payload) => {
        __mp.calls.unregister.push(payload);
        return __mp.onUnregister(payload);
      };
    `,
  };

  try {
    const result = await build({
      entryPoints: [
        new URL("./push-notifications.ts", import.meta.url).pathname,
      ],
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      plugins: [
        {
          name: "mobile-push-fixture",
          setup(builder) {
            builder.onResolve({ filter: /.*/ }, (args) => {
              const hit = stubs[args.path] ? args.path : null;
              return hit ? { path: hit, namespace: "mp-stub" } : undefined;
            });
            builder.onLoad({ filter: /.*/, namespace: "mp-stub" }, (args) => ({
              contents: stubs[args.path],
              loader: "js",
            }));
          },
        },
      ],
    });
    const mod = await import(
      `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}#${Math.random()}`
    );
    return { mod, storage, calls };
  } finally {
    delete globalThis.__mobilePushTest;
  }
}

test("registerDeviceForPush accepts iOS PROVISIONAL permission, stores syncedAt, and refreshes registration on launch", async () => {
  const { mod, storage, calls } = await loadMobilePush({
    existingPermission: { granted: false, ios: { status: 3 } },
  });

  const outcome = await mod.registerDeviceForPush();
  assert.equal(outcome.status, "registered");
  assert.equal(calls.requestPermissions, 0);
  assert.equal(calls.register.length, 1);

  const parsed = mod.parseStoredPushTokenState(
    storage.get("menaflow.push-token"),
  );
  assert.equal(parsed?.token, "ExponentPushToken[mobile-token-123456]");
  assert.ok(typeof parsed?.syncedAt === "number" && parsed.syncedAt > 0);

  // Subsequent launch re-registers to refresh last_seen_at / recover disabled tokens
  const second = await mod.registerDeviceForPush();
  assert.equal(second.status, "registered");
  assert.equal(calls.register.length, 2);
});

test("unregisterDeviceForPush parses both legacy bare tokens and JSON state", async () => {
  const token = "ExponentPushToken[mobile-token-123456]";
  const legacy = await loadMobilePush({
    existingPermission: { granted: true },
    initialStorage: new Map([["menaflow.push-token", token]]),
  });

  await legacy.mod.unregisterDeviceForPush();
  assert.deepEqual(legacy.calls.unregister, [{ token }]);
  assert.equal(legacy.storage.has("menaflow.push-token"), false);

  const structured = await loadMobilePush({
    existingPermission: { granted: true },
    initialStorage: new Map([
      ["menaflow.push-token", JSON.stringify({ token, syncedAt: 12345 })],
    ]),
  });
  await structured.mod.unregisterDeviceForPush();
  assert.deepEqual(structured.calls.unregister, [{ token }]);
  assert.equal(structured.storage.has("menaflow.push-token"), false);
});
