/**
 * Short-lived, in-memory handoff for opening the single product screen with a
 * pre-filled editor (an extraction suggestion or a scanned Meta post).
 *
 * The payload carries source texts, preview lists and `importedMetaPost`; putting
 * that JSON in the URL produced long, leaky deep links. Instead the caller stages
 * the seed here and navigates with `?seed=<token>`. A web reload simply opens a
 * blank `/product/new`, and local autosave takes over as soon as editing starts.
 */
import type { ProductEditorSeed } from "./product-editor.ts";

const MAX_PENDING_SEEDS = 12;
const SEED_TTL_MS = 15 * 60 * 1000;

type Entry = { seed: ProductEditorSeed; at: number };

const pending = new Map<string, Entry>();
let sequence = 0;

function prune(now: number) {
  for (const [token, entry] of pending) {
    if (now - entry.at > SEED_TTL_MS || now - entry.at < -5 * 60 * 1000) {
      pending.delete(token);
    }
  }
  while (pending.size > MAX_PENDING_SEEDS) {
    const oldest = pending.keys().next().value;
    if (oldest === undefined) break;
    pending.delete(oldest);
  }
}

export function stageProductEditorSeed(
  seed: ProductEditorSeed,
  now = Date.now(),
): string {
  sequence += 1;
  const token = `seed-${now.toString(36)}-${sequence.toString(36)}`;
  pending.set(token, { seed, at: now });
  prune(now);
  return token;
}

/** Non-consuming read: React StrictMode may run mount effects twice. */
export function readProductEditorSeed(
  token: string | null | undefined,
  now = Date.now(),
): ProductEditorSeed | null {
  if (!token) return null;
  prune(now);
  return pending.get(token)?.seed ?? null;
}

export function clearProductEditorSeed(token: string | null | undefined): void {
  if (!token) return;
  pending.delete(token);
}
