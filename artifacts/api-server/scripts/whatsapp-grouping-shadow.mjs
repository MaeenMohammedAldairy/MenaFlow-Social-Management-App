// DATABASE_URL=... node --experimental-strip-types whatsapp-grouping-shadow.mjs <workspaceId>
// A bounded, offline vision comparison, NOT permission to replay writes. Never
// exports OCR, source text, participant identifiers or raw message ids.
import pg from "pg";
import { pathToFileURL } from "node:url";
import {
  assertAllowedDatabaseUrl,
  parseDatabaseUrl,
} from "../../../lib/db/src/connection-url.ts";
import {
  parseStoredWhatsAppImageFingerprint,
  WHATSAPP_IMAGE_FINGERPRINT_PROMPT_VERSION,
} from "../src/lib/whatsapp-image-fingerprint.ts";
import {
  groupVisionMatchDecisions,
  matchWhatsAppImagesToTexts,
  shadowVisionRank,
} from "../src/lib/whatsapp-vision-matching.ts";
import { conflictingOfferPrices } from "../src/lib/whatsapp-association-suggestions.ts";

export async function replay(client, workspaceId) {
  if (!workspaceId?.trim()) throw new Error("One workspace is required");
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    await client.query("SET LOCAL statement_timeout='15s'");
    const { rows: cases } = await client.query(
      `
      select md5(c.id) as key, c.status, c.evidence->>'note' as previous, c.source_message_id as ad,
        c.candidate_message_id as photo, c.instance_name, c.group_id, p.media_group_id as album,
        policy.automatic, p.media_group_source as origin, coalesce(p.message_timestamp,p.created_at) as sent
      from mena_whatsapp_link_candidates c
      join mena_whatsapp_messages p on p.workspace_id=c.workspace_id and p.instance_name=c.instance_name
        and p.group_id=c.group_id and p.id=c.candidate_message_id
      left join lateral (
        select bool_and(coalesce(s.link_automation,'auto')='auto') as automatic
        from mena_whatsapp_groups g join mena_whatsapp_group_selections s
          on s.workspace_id=g.workspace_id and s.instance_name=g.instance_name
          and s.group_id in (g.id,g.parent_group_id) and s.selected
        where g.workspace_id=c.workspace_id and g.instance_name=c.instance_name and g.id=c.group_id
      ) policy on true
      where c.workspace_id=$1 and c.evidence->>'note' in ('mixed_album','weak_album_identity','model_conflict','category_conflict',
        'incomplete_album','price_conflict','nearer_offer','brand_only')
      order by c.updated_at desc,c.id limit 1000`,
      [workspaceId],
    );
    const report = [];
    for (const c of cases) {
      const base = { key: c.key, previous: c.previous, status: c.status };
      if (c.status !== "pending" || !c.automatic) {
        report.push({ ...base, result: "protected" });
        continue;
      }
      const { rows } = await client.query(
        `
        select r.id,r.sender_id as "senderId",r.media_group_id as "mediaGroupId",r.media_group_source as "mediaGroupSource",
          coalesce(nullif(trim(r.text_body),''),r.caption,'') as text,r.media_available as media,
          extract(epoch from coalesce(r.message_timestamp,r.created_at))*1000 as ms,
          r.media_group_expected_count as expected,
          (select count(*)::int from mena_whatsapp_message_media t where t.workspace_id=r.workspace_id and t.message_id=r.id) as tracked,
          exists(select from mena_posts post where post.workspace_id=r.workspace_id and post.source_type='whatsapp'
            and post.source_group_jid=r.group_jid and post.source_message_id in (r.id,r.media_group_id)) or
          r.source='archive' or r.message_status<>'received' or r.reply_to_remote_id is not null or exists(
            select from mena_whatsapp_content_associations e where e.workspace_id=r.workspace_id
            and r.id in(e.left_message_id,e.right_message_id)) or exists(
            select from mena_whatsapp_bundle_member_overrides o where o.workspace_id=r.workspace_id and o.message_id=r.id)
          or exists(select from mena_product_extraction_sources s join mena_product_extraction_suggestions p
            on p.workspace_id=s.workspace_id and p.id=s.suggestion_id where s.workspace_id=r.workspace_id
            and s.message_id=r.id and p.product_id is not null) as protected,
          m.id as attachment,f.fingerprint
        from mena_whatsapp_messages r
        left join mena_whatsapp_message_media m on m.workspace_id=r.workspace_id and m.message_id=r.id and m.media_type='image'
        left join lateral (select fingerprint from mena_whatsapp_image_fingerprints i
          where i.workspace_id=r.workspace_id and i.prompt_version=$8 and m.download_status='stored'
            and ((i.media_id=m.id and m.sha256 is null) or (length(m.sha256)=64 and i.image_sha256=lower(m.sha256)))
          order by (i.media_id=m.id) desc,i.updated_at desc,i.id limit 1) f on true
        where r.workspace_id=$1 and r.instance_name=$2 and r.group_id=$3 and
          (r.id in ($4,$5) or (r.media_group_id=$6 and r.media_group_source in ('protocol_association','provider_album_container'))
            or (not r.media_available and coalesce(r.message_timestamp,r.created_at) between $7::timestamptz-interval '30 minutes' and $7::timestamptz+interval '30 minutes'))
        order by r.id limit 501`,
        [
          workspaceId,
          c.instance_name,
          c.group_id,
          c.ad,
          c.photo,
          ["protocol_association", "provider_album_container"].includes(
            c.origin,
          )
            ? c.album
            : null,
          c.sent,
          WHATSAPP_IMAGE_FINGERPRINT_PROMPT_VERSION,
        ],
      );
      const ad = rows.find((r) => r.id === c.ad);
      const members = rows.filter(
        (r) =>
          r.id === c.photo ||
          (c.album && r.mediaGroupId === c.album && r.id !== c.ad),
      );
      if (
        rows.length > 500 ||
        !ad?.senderId ||
        !ad.text ||
        ad.media ||
        ad.protected ||
        !members.length ||
        members.some((r) => r.protected || r.senderId !== ad.senderId)
      ) {
        report.push({ ...base, result: "protected" });
        continue;
      }
      const images = members
        .filter((r) => r.attachment || r.media)
        .map((r) => ({
          ...r,
          timestampMs: Number(r.ms),
          fingerprint: parseStoredWhatsAppImageFingerprint(r.fingerprint),
        }));
      if (
        !images.length ||
        Math.max(...members.map((r) => r.expected ?? 0)) >
          members.reduce((n, r) => n + r.tracked, 0) ||
        images.some((i) => !i.fingerprint) ||
        new Set(images.map((i) => i.id)).size !== images.length
      ) {
        report.push({ ...base, result: "incomplete_album" });
        continue;
      }
      const texts = rows
        .filter(
          (r) =>
            r.senderId === ad.senderId &&
            r.text &&
            !r.media &&
            !members.includes(r),
        )
        .map((r) => ({ ...r, timestampMs: Number(r.ms) }));
      const groups = groupVisionMatchDecisions(
        matchWhatsAppImagesToTexts(texts, images),
        members,
        images,
      );
      const group = groups.find((g) => g.memberIds.includes(c.photo));
      const target = texts.find((t) => t.id === ad.id);
      if (
        !group ||
        groups.length !== 1 ||
        group.decision.textId !== ad.id ||
        !target
      ) {
        report.push({ ...base, result: "no_unique_target" });
        continue;
      }
      const times = [target.timestampMs, ...images.map((i) => i.timestampMs)];
      const conflict = conflictingOfferPrices(
        [
          ...texts.filter(
            (t) =>
              t.timestampMs >= Math.min(...times) &&
              t.timestampMs <= Math.max(...times),
          ),
          ...members,
        ].map((r) => r.text),
      );
      const image = images.find((i) => i.id === group.imageId);
      const { points, tier } = shadowVisionRank(group, image, target);
      report.push({
        ...base,
        points,
        shadowTier: conflict ? "review" : tier,
        images: images.length,
        result: conflict
          ? "price_conflict"
          : (group.decision.note ?? group.decision.decision),
      });
    }
    return report;
  } finally {
    await client.query("ROLLBACK");
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  assertAllowedDatabaseUrl(parseDatabaseUrl(process.env.DATABASE_URL ?? ""));
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    console.log(JSON.stringify(await replay(client, process.argv[2]), null, 2));
  } finally {
    await client.end();
  }
}
