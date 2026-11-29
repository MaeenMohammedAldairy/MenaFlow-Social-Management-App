/** Link regardless of AI quota; only the subsequent bulk queue pass is gated.
 * The link transaction may independently resume existing jobs or schedule a
 * changed group in auto mode. Provider/metering quotas still apply to workers. */
export async function runWhatsAppAutoQueueWorkspace(
  workspaceId: string,
  services: {
    link: (workspaceId: string) => Promise<unknown>;
    isQuotaPaused: (workspaceId: string) => Promise<boolean>;
    queue: (workspaceId: string) => Promise<number>;
  },
): Promise<{ queued: number; quotaPaused: boolean }> {
  await services.link(workspaceId);
  if (await services.isQuotaPaused(workspaceId)) return { queued: 0, quotaPaused: true };
  return { queued: await services.queue(workspaceId), quotaPaused: false };
}
