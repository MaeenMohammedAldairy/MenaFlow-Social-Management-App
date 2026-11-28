import { sql } from "drizzle-orm";
import type { menaWhatsAppMessages } from "@workspace/db";
import type { WhatsAppMediaGroupSource } from "./whatsapp-album-relations.ts";

type AlbumColumns = Pick<
  typeof menaWhatsAppMessages,
  "mediaGroupId" | "mediaGroupSource" | "mediaGroupExpectedCount" | "mediaGroupIndex"
>;

type IncomingAlbum = {
  mediaGroupId: string | null;
  mediaGroupSource: WhatsAppMediaGroupSource | null;
  mediaGroupExpectedCount: number | null;
  mediaGroupIndex: number | null;
};

/**
 * ON CONFLICT expressions are evaluated atomically against the existing row.
 * A different confirmed identity must not be silently replaced, and a marker
 * without evidence must never inherit the old identity's confirmed source.
 */
export function whatsappAlbumUpsertValues(columns: AlbumColumns, incoming: IncomingAlbum) {
  const { mediaGroupId: id, mediaGroupSource: source, mediaGroupExpectedCount: count, mediaGroupIndex: index } = incoming;
  if (!id) {
    return {
      mediaGroupId: sql`${columns.mediaGroupId}`,
      mediaGroupSource: sql`${columns.mediaGroupSource}`,
      mediaGroupExpectedCount: count === null
        ? sql`${columns.mediaGroupExpectedCount}`
        : sql`greatest(coalesce(${columns.mediaGroupExpectedCount}, 0), ${count})`,
      mediaGroupIndex: index === null ? sql`${columns.mediaGroupIndex}` : sql`${index}`,
    };
  }

  const different = sql`${columns.mediaGroupId} IS NOT NULL AND ${columns.mediaGroupId} <> ${id}`;
  const confirmedConflict = sql`(${different}) AND ${columns.mediaGroupSource} IN ('protocol_association', 'provider_album_container')`;
  return {
    mediaGroupId: sql`CASE WHEN ${confirmedConflict} THEN ${columns.mediaGroupId} ELSE ${id} END`,
    mediaGroupSource: sql`CASE
      WHEN ${confirmedConflict} THEN ${columns.mediaGroupSource}
      WHEN ${columns.mediaGroupId} IS DISTINCT FROM ${id} THEN ${source}
      ELSE coalesce(${source}, ${columns.mediaGroupSource}) END`,
    mediaGroupExpectedCount: sql`CASE
      WHEN ${confirmedConflict} THEN ${columns.mediaGroupExpectedCount}
      WHEN ${different} THEN ${count}
      WHEN ${count}::integer IS NULL THEN ${columns.mediaGroupExpectedCount}
      ELSE greatest(coalesce(${columns.mediaGroupExpectedCount}, 0), ${count}::integer) END`,
    mediaGroupIndex: sql`CASE
      WHEN ${confirmedConflict} THEN ${columns.mediaGroupIndex}
      WHEN ${different} THEN ${index}
      ELSE coalesce(${index}::integer, ${columns.mediaGroupIndex}) END`,
  };
}
