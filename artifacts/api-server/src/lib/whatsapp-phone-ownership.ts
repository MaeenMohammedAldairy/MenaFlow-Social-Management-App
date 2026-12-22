/**
 * whatsapp-phone-ownership.ts
 *
 * Shared-instance model: a WhatsApp number maps to exactly one Evolution
 * instance, and that instance may be claimed by multiple workspaces
 * simultaneously.  This module answers the question "does another workspace
 * already hold an active connection for this number?" so the connect route can
 * decide whether to reuse the existing instance or create a new one.
 *
 * The normalization follows the mobile app's existing E.164 policy in
 * `artifacts/menaflow-mobile/lib/whatsapp-phone.ts`: Arabic-Indic and Persian
 * digits, a leading `00`, and local formatting are folded to international
 * digits before any comparison. This module stays pure — no database, no
 * network, no environment — so every branch is testable.
 */
import { normalizeArabicDigits } from "./arabic-digits.ts";

export const ACTIVE_WHATSAPP_CONNECTION_STATUSES = [
  "connecting",
  "connected",
] as const;

export type WhatsAppConnectionStatus = (typeof ACTIVE_WHATSAPP_CONNECTION_STATUSES)[number];

export function isActiveWhatsAppConnectionStatus(
  status: string | null | undefined,
): status is WhatsAppConnectionStatus {
  return (
    typeof status === "string" &&
    (ACTIVE_WHATSAPP_CONNECTION_STATUSES as readonly string[]).includes(status)
  );
}

/**
 * Returns the international digits only (no `+`), or null when the value is
 * not a number this deployment can safely compare. A leading `+` is optional
 * for backward compatibility with older API clients; no country is invented
 * here because the mobile client already applies the device country policy.
 */
export function normalizeWhatsAppPhoneDigits(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const folded = normalizeArabicDigits(input).trim().replace(/^00/, "+");
  const withoutFormatting = folded.replace(/[\s().-]/g, "");
  const match = /^\+?([1-9]\d{7,14})$/.exec(withoutFormatting);
  return match?.[1] ?? null;
}

export type WhatsAppPhoneOwnershipRow = {
  workspaceId: string;
  status: string | null;
  instanceName?: string | null;
};

export type WhatsAppPhoneOwnershipDecision =
  | { status: "available" }
  | { status: "same_workspace" }
  | {
      status: "shared_elsewhere";
      instanceName: string;
    };

/**
 * `rows` must be the complete set of connections holding this phone number.
 * `disconnected` and `failed` rows are history: they never count as active.
 *
 * In the shared-instance model a number "owned elsewhere" is not a conflict —
 * it is an opportunity to reuse the existing Evolution instance.  The caller
 * receives `shared_elsewhere` with the instance name to reuse, instead of a
 * blocking error.
 */
export function decideWhatsAppPhoneOwnership(input: {
  digits: string;
  currentWorkspaceId: string;
  rows: readonly WhatsAppPhoneOwnershipRow[];
}): WhatsAppPhoneOwnershipDecision {
  let sameWorkspace = false;
  for (const row of input.rows) {
    if (!isActiveWhatsAppConnectionStatus(row.status)) continue;
    if (row.workspaceId !== input.currentWorkspaceId) {
      // Another workspace already holds an active connection for this number.
      // Reuse its instance rather than creating a new one (caller must verify
      // the requesting user is authorized to share it).
      return {
        status: "shared_elsewhere",
        instanceName: row.instanceName ?? "",
      };
    }
    sameWorkspace = true;
  }
  return sameWorkspace ? { status: "same_workspace" } : { status: "available" };
}

/**
 * Authorization gate for joining an active WhatsApp instance owned by another
 * workspace. A phone number alone is not proof of ownership; without this
 * check, any signed-in user could claim another tenant's live WhatsApp session
 * and receive its inbound messages via webhook fan-out.
 *
 * A caller may share an existing active instance only when they already hold
 * the `owner` role on at least one other workspace currently claiming that
 * number.
 */
export function canJoinSharedWhatsAppInstance(input: {
  currentWorkspaceId: string;
  existingRows: readonly WhatsAppPhoneOwnershipRow[];
  callerOwnedWorkspaceIds: ReadonlySet<string>;
}): boolean {
  const otherActiveWorkspaceIds = input.existingRows
    .filter(
      (row) =>
        isActiveWhatsAppConnectionStatus(row.status) &&
        row.workspaceId !== input.currentWorkspaceId,
    )
    .map((row) => row.workspaceId);
  if (otherActiveWorkspaceIds.length === 0) return false;
  return otherActiveWorkspaceIds.some((workspaceId) =>
    input.callerOwnedWorkspaceIds.has(workspaceId),
  );
}

/** Advisory-lock key serializing everything that decides who holds a number. */
export function whatsappPhoneLockKey(digits: string): string {
  return `menaflow:whatsapp-phone:${digits}`;
}
