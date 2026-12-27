/**
 * whatsapp-inbound-outcome.ts
 *
 * One WhatsApp webhook outcome → both places it has to be recorded.
 *
 * A log line disappears with the deployment; the merchant's question — "did
 * Evolution ever call us?" — needs the answer to still exist hours later, so the
 * outcome goes to the diagnostics line (`logInboundWebhookOutcome`) *and* the
 * durable delivery log (`recordInboundWebhookAttempt`). The two answer different
 * questions — what we did with this event, versus whether the provider's event
 * reached us at all — and an outcome that is logged but not recorded leaves the
 * delivery statistics blind to a whole class of events. Keeping the pair in one
 * function is what stops them drifting apart; it moved out of `whatsapp-sync.ts`
 * because that file is at its file-length ceiling.
 *
 * The persisted contexts carry event names, instance names and hashed
 * conversation keys only, never message text. Recording is fire-and-forget:
 * `recordInboundWebhookAttempt` swallows its own failures, so a broken delivery
 * log can never turn a received message into a failed webhook.
 */

import { logger } from "./logger.ts";
import {
  logInboundWebhookOutcome,
  type InboundWebhookOutcome,
} from "./inbound-webhook-diagnostics.ts";
import { recordInboundWebhookAttempt } from "./inbound-delivery-log.ts";

export function recordWhatsAppInboundOutcome(
  outcome: InboundWebhookOutcome,
  context: Record<string, unknown> = {},
): void {
  logInboundWebhookOutcome(logger, outcome, context);
  void recordInboundWebhookAttempt({
    platform: "whatsapp",
    event: outcome.event,
    deliveryConfirmed: outcome.deliveryConfirmed,
    workspaceId:
      typeof context.workspaceId === "string" ? context.workspaceId : null,
    instanceName:
      typeof context.instanceName === "string" ? context.instanceName : null,
    context,
  });
}
