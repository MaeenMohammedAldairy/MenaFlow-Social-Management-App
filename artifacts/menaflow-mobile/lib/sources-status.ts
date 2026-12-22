/**
 * What a data source is, in the words the merchant sees.
 *
 * The sources screen answers four questions about each of its three cards — is it
 * connected, what does the pill say, what does the line under the name say, and how
 * many cards need attention. They were written as closures inside a 2,494-line
 * component, which made them untestable: every branch of `sourceStatus` is a
 * claim shown to a merchant ("متصل", "يحتاج إعادة تفويض", "نسخة الخادم غير
 * موجودة"), and the states that produce them come from a server payload the client
 * does not control.
 *
 * The rules are lifted out unchanged so they can be asserted directly. The input is
 * deliberately structural rather than the generated response type: the screen passes
 * what the query gave it, including `undefined` while loading.
 *
 * Pure and free of React Native on purpose, in the style of
 * `lib/onboarding-guard.ts`.
 */

import {
  WHATSAPP_REPAIRING_MESSAGE,
  WHATSAPP_WORKING_MESSAGE,
} from "./whatsapp-functional-status.ts";

/** One source's connection state as the server reports it. */
export type SourceConnectionState = {
  authorizationStatus?: string | null;
  authorizationReason?: string | null;
  connectionState?: string | null;
  accountName?: string | null;
  phoneNumber?: string | null;
  /** WhatsApp: when the connection was last deliberately unlinked. */
  unlinkedAt?: string | null;
  /**
   * WhatsApp: the row reports connected but no inbound event has been
   * processed beyond the server's silence threshold — the session needs a
   * fresh pairing, and the card must say so instead of «متصل».
   */
  needsReauth?: boolean | null;
  /** WhatsApp: last processed inbound event while `needsReauth` holds. */
  silentSince?: string | null;
};

export type SourceConnections = {
  facebook?: SourceConnectionState | null;
  instagram?: SourceConnectionState | null;
  whatsapp?: SourceConnectionState | null;
};

export type SourceKey = "facebook" | "instagram" | "whatsapp";

/** A failed status request is not evidence that the saved session disconnected. */
export function whatsAppSessionState(
  connectionState: string | null | undefined,
  checking: boolean,
  unavailable: boolean,
) {
  if (checking) return "checking";
  if (unavailable) return "unknown";
  if (connectionState === "connecting") return "connecting";
  return connectionState === "connected" ? "connected" : "inactive";
}

export type MetaPlatform = "facebook" | "instagram";

/**
 * Whether the connections payload is still unknown to the screen.
 *
 * While it is, no card may claim a state: "غير مربوط" during a load tells a
 * merchant with a linked page that they have none, which is the same mistake the
 * dashboard checklist used to make.
 */
export type SourceStatusContext = {
  isLoading: boolean;
};

/** A source is usable when its platform says so — the two families differ. */
export function isSourceConnected(
  connections: SourceConnections | null | undefined,
  key: SourceKey,
): boolean {
  if (key === "facebook" || key === "instagram") {
    return connections?.[key]?.authorizationStatus === "ready";
  }
  if (key === "whatsapp") {
    const connection = connections?.whatsapp;
    return (
      connection?.connectionState === "connected" && !connection.needsReauth
    );
  }
  return false;
}

/** How many of the three cards are usable. WhatsApp is the only one this screen counts. */
export function connectedSourceCount(
  connections: SourceConnections | null | undefined,
): number {
  return isSourceConnected(connections, "whatsapp") ? 1 : 0;
}

/**
 * How many cards are saved but not working — the badge on the screen's header.
 *
 * A source that was never linked is not "needing attention"; it is simply not set
 * up, and counting it would put a permanent warning on a merchant who has not
 * started with WhatsApp yet.
 */
export function attentionSourceCount(
  connections: SourceConnections | null | undefined,
): number {
  return Boolean(connections?.whatsapp) &&
    !isSourceConnected(connections, "whatsapp")
    ? 1
    : 0;
}

/** Why a Meta connection needs re-authorising, in the merchant's words. */
export function metaReauthorizationReason(
  connections: SourceConnections | null | undefined,
  platform: MetaPlatform,
): string {
  const reason = connections?.[platform]?.authorizationReason;
  if (reason === "token_invalid") return "رمز Meta غير صالح أو مرفوض.";
  if (reason === "token_expired") return "انتهت صلاحية رمز Meta.";
  return "صلاحيات Meta تحتاج إلى تحقق.";
}

/** The short status pill for a source card. */
export function sourceStatus(
  connections: SourceConnections | null | undefined,
  key: SourceKey,
  context: SourceStatusContext,
): string {
  if (context.isLoading) return "جارٍ التحقق…";
  if (key === "facebook" || key === "instagram") {
    const connection = connections?.[key];
    if (!connection) return "غير مربوط";
    return connection.authorizationStatus === "needs_reauthorization"
      ? "يحتاج إعادة تفويض"
      : "متصل";
  }
  if (key === "whatsapp") {
    const connection = connections?.whatsapp;
    if (!connection) return "غير مربوط";
    if (isSourceConnected(connections, "whatsapp")) return "متصل";
    if (connection.connectionState === "connecting") return "جارٍ التحقق…";
    // Silent beyond the server threshold: the provider still says connected,
    // but no message has been processed for hours and the automatic repair
    // could not revive the session — only a fresh pairing can.
    if (connection.needsReauth) return "يحتاج إعادة ربط";
    // A disconnected connection stays disconnected until the merchant
    // re-links it: no background repair can re-pair a phone that was
    // deliberately unlinked (stamped server-side as `unlinkedAt`, absent on
    // legacy rows — the label is the same either way). Promising "جارٍ
    // الإصلاح" there was the misleading claim this branch fixes; the repair
    // promise now covers only the transient provider faults (failed /
    // missing / unavailable) that the background self-heal actually works on.
    if (connection.connectionState === "disconnected") return "غير مربوط";
    return "جارٍ الإصلاح";
  }
  return "غير مربوط";
}

/** `@handle` for a non-empty Instagram username, without a doubled or lone `@`. */
export function formatInstagramHandle(
  accountName: string | null | undefined,
): string | null {
  const username = accountName?.trim().replace(/^@+/, "") ?? "";
  return username ? `@${username}` : null;
}

/**
 * The secondary line under a source name: the account identity when things are
 * fine, or the reason attention is needed when they are not. `null` means the card
 * falls back to its platform description rather than printing a dangling
 * `"صفحة: "` or `"@"`.
 */
export function sourceDetail(
  connections: SourceConnections | null | undefined,
  key: SourceKey,
  context: SourceStatusContext,
): string | null {
  if (context.isLoading) return null;
  if (key === "facebook" || key === "instagram") {
    const connection = connections?.[key];
    if (!connection) return null;
    if (connection.authorizationStatus === "needs_reauthorization") {
      return metaReauthorizationReason(connections, key);
    }
    if (key === "instagram") {
      return formatInstagramHandle(connection.accountName);
    }
    const pageName = connection.accountName?.trim();
    return pageName ? `صفحة: ${pageName}` : null;
  }
  if (key === "whatsapp") {
    const connection = connections?.whatsapp;
    if (!connection) return null;
    if (connection.needsReauth) {
      return "الاتصال لا يستقبل رسائل جديدة. أعد ربط واتساب لاستئناف الاستقبال.";
    }
    if (isSourceConnected(connections, "whatsapp")) {
      const identity =
        connection.phoneNumber?.trim() || connection.accountName?.trim() || "";
      // Arabic first sets a strong RTL anchor; FSI…PDI keeps the LTR phone
      // number intact after it while `CairoText` retains right alignment.
      return identity
        ? `${WHATSAPP_WORKING_MESSAGE} · \u2068${identity}\u2069`
        : WHATSAPP_WORKING_MESSAGE;
    }
    if (connection.connectionState === "connecting") {
      return "يتم التحقق من الاتصال تلقائيًا.";
    }
    if (connection.connectionState === "disconnected") {
      // Unlinked on purpose (or provider-confirmed close): say nothing on
      // the detail line rather than promising an automatic repair that
      // cannot happen without the merchant re-linking the phone.
      return null;
    }
    return WHATSAPP_REPAIRING_MESSAGE;
  }
  return null;
}

/**
 * Base direction for `sourceDetail`. A handle is wholly LTR: inside an RTL text
 * run its leading `@` is neutral and jumps to the right edge (`t3ch.stor3@`).
 * Giving that line `writingDirection: "ltr"` with `textAlign: "right"` keeps
 * `@t3ch.stor3` in reading order on the same right edge. Mixed Arabic lines use
 * isolates above and stay RTL.
 */
export function sourceDetailWritingDirection(
  detail: string | null | undefined,
): "ltr" | "rtl" {
  return detail?.startsWith("@") ? "ltr" : "rtl";
}

export type SourceConnectionsSummary = {
  connectedCount: number;
  connectedNames: string[];
  /** Saved accounts that are neither ready nor still pairing. */
  attentionCount: number;
  hasConnected: boolean;
};

const SOURCE_ORDER: readonly SourceKey[] = [
  "facebook",
  "instagram",
  "whatsapp",
];

const SOURCE_NAMES: Record<SourceKey, string> = {
  facebook: "فيسبوك",
  instagram: "إنستغرام",
  whatsapp: "واتساب",
};

export function summarizeSourceConnections(
  connections: SourceConnections | null | undefined,
): SourceConnectionsSummary {
  const connectedNames: string[] = [];
  let attentionCount = 0;
  for (const key of SOURCE_ORDER) {
    const connection = connections?.[key];
    if (isSourceConnected(connections, key)) {
      connectedNames.push(SOURCE_NAMES[key]);
    } else if (
      connection &&
      !(key === "whatsapp" && connection.connectionState === "connecting")
    ) {
      attentionCount += 1;
    }
  }
  return {
    connectedCount: connectedNames.length,
    connectedNames,
    attentionCount,
    hasConnected: connectedNames.length > 0,
  };
}

/** Natural Arabic enumeration: «أ»، «أ وب»، «أ، ب، وج». */
export function joinArabicNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} و${names[1]}`;
  return `${names.slice(0, -1).join("، ")} و${names[names.length - 1]}`;
}

export type SocialSetupStatusCopy = {
  tone: "loading" | "error" | "ready" | "attention" | "empty";
  text: string;
};

/** Contextual footer line: says what is ready, what needs attention, or how to proceed. */
export function socialSetupStatusCopy(
  summary: SourceConnectionsSummary,
  state: { isLoading: boolean; isError: boolean },
): SocialSetupStatusCopy {
  if (state.isLoading) {
    return { tone: "loading", text: "جارٍ التحقق من الحسابات…" };
  }
  if (state.isError) {
    return {
      tone: "error",
      text: "تعذّر التحقق من الحسابات. حدّث الحالة ثم أعد المحاولة.",
    };
  }
  if (summary.hasConnected) {
    const ready = `تم ربط ${joinArabicNames(summary.connectedNames)} — جاهز للمتابعة`;
    return {
      tone: "ready",
      text:
        summary.attentionCount === 1
          ? `${ready}، وحساب آخر يحتاج إلى انتباهك.`
          : summary.attentionCount > 1
            ? `${ready}، وبقية الحسابات تحتاج إلى انتباهك.`
            : `${ready}.`,
    };
  }
  if (summary.attentionCount > 0) {
    return {
      tone: "attention",
      text: "الحساب المحفوظ يحتاج إلى إعادة تفويض أو إصلاح، أو يمكنك ربط حساب آخر للمتابعة.",
    };
  }
  return {
    tone: "empty",
    text: "اربط حسابًا واحدًا لتفعيل «متابعة»، أو اختر «إكمال لاحقًا» للعودة إلى لوحة التحكم.",
  };
}
