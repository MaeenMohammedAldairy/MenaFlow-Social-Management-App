import { JSDOM } from "jsdom";

const KEYS = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "CustomEvent",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "sessionStorage",
  "localStorage",
];

/**
 * Installs a jsdom window on globalThis for the duration of `fn`, restoring the
 * previous globals afterwards so parallel node:test files stay isolated.
 */
export async function withDom(
  fn,
  { url = "https://console.menaflow.test/owner" } = {},
) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url,
    pretendToBeVisual: true,
  });
  const previous = new Map();
  for (const key of KEYS) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value =
      key in dom.window && typeof dom.window[key] !== "undefined"
        ? dom.window[key]
        : undefined;
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  }
  const prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    return await fn(dom.window);
  } finally {
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct;
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    dom.window.close();
  }
}
