/** Link regardless of AI quota; only the subsequent bulk queue pass is gated.
 * The link transaction may independently resume existing jobs or schedule a
 * changed group in auto mode. Provider/metering quotas still apply to workers.
 *
 * The pause is read once per pass and handed to both decisions, so the link pass
 * — which uses it to skip metered vision calls — and the bulk gate cannot
 * disagree about it, and the workspace pays one quota query instead of two.
 * Linking still runs first: a quota query that fails must not cost the merchant
 * his links, and a link written during a pause is still worth writing. */
export async function runWhatsAppAutoQueueWorkspace(
  workspaceId: string,
  services: {
    /** `quotaPaused` answers this pass's quota question, at most once. */
    link: (
      workspaceId: string,
      quotaPaused: () => Promise<boolean>,
    ) => Promise<unknown>;
    isQuotaPaused: (workspaceId: string) => Promise<boolean>;
    queue: (workspaceId: string) => Promise<number>;
  },
): Promise<{ queued: number; quotaPaused: boolean }> {
  let paused: boolean | null = null;
  const quotaPaused = async (): Promise<boolean> => {
    if (paused === null) paused = await services.isQuotaPaused(workspaceId);
    return paused;
  };
  await services.link(workspaceId, quotaPaused);
  if (await quotaPaused()) return { queued: 0, quotaPaused: true };
  return { queued: await services.queue(workspaceId), quotaPaused: false };
}
