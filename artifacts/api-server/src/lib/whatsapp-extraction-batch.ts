export const WHATSAPP_EXTRACTION_BATCH_LIMIT = 200;

/** Resolve each selected album/bundle once, before scheduling any jobs. */
export async function resolveWhatsAppExtractionBatch(
  messageIds: readonly string[],
  resolve: (messageId: string) => Promise<{ memberIds: string[]; conflict: boolean } | null>,
  memberLimit: number,
): Promise<string[][]> {
  const covered = new Set<string>();
  const groups: string[][] = [];
  for (const id of messageIds) {
    if (covered.has(id)) continue;
    const group = await resolve(id);
    if (!group) throw new Error("WHATSAPP_ASSOCIATED_MESSAGE_UNAVAILABLE");
    const members = [...new Set(group.memberIds)];
    if (group.conflict || !members.includes(id) || members.some((member) => covered.has(member))) {
      throw new Error("WHATSAPP_CONTENT_ASSOCIATION_ALBUM_CONFLICT");
    }
    if (members.length > memberLimit) throw new Error("WHATSAPP_PRODUCT_GROUP_TOO_LARGE");
    for (const member of members) covered.add(member);
    groups.push(members);
  }
  return groups;
}
