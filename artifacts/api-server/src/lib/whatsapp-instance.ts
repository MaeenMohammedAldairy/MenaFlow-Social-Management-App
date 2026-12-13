import { createHash } from "node:crypto";

/**
 * The Evolution instance name for a WhatsApp phone number.
 *
 * Multiple workspaces that link the same number share **one** Evolution
 * instance — and therefore one linked device in WhatsApp — so the name must be
 * deterministic from the phone digits, not from the workspace.  Two workspaces
 * connecting `+967777187184` both resolve to the same instance and the same
 * Baileys session.
 *
 * `phoneDigits` is the normalized international form (no `+`, Arabic/Persian
 * digits already folded) — exactly what `normalizeWhatsAppPhoneDigits` returns.
 */
export function whatsappInstanceNameForPhone(phoneDigits: string): string {
  const phoneHash = createHash("sha256")
    .update(phoneDigits)
    .digest("hex")
    .slice(0, 12);
  return `menaflow-${phoneHash}`;
}

/**
 * Legacy name derived from the workspace id.  Kept for backward-compatibility
 * lookups of connections created before the shared-instance migration — their
 * instance name was `menaflow-{sha256(workspaceId)[0:12]}`.
 */
export function whatsappInstanceNameForWorkspace(workspaceId: string): string {
  const workspaceHash = createHash("sha256")
    .update(workspaceId)
    .digest("hex")
    .slice(0, 12);
  return `menaflow-${workspaceHash}`;
}
