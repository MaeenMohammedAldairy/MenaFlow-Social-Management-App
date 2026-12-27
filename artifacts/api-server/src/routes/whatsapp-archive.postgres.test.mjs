import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { build } from "esbuild";
import express from "express";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { getTableConfig } from "drizzle-orm/pg-core";
import {
  pgConnectionOptions,
  pgTestOptions,
} from "../lib/test-support/pg-test-harness.mjs";

// Exercise provider history and the actual GET against the same isolated store.
test(
  "archive respects dates, selection, cancellation and opt-out; cursor and filters query PostgreSQL",
  pgTestOptions({ timeout: 30000 }),
  async (t) => {
    const name = `archive_${randomUUID().replaceAll("-", "")}`;
    const pool = new pg.Pool(
      pgConnectionOptions({ options: `-c search_path=${name}` }),
    );
    const dir = await mkdtemp(`${import.meta.dirname}/.archive-test-`);
    t.after(async () => {
      delete globalThis.archiveTest;
      await pool.query(`DROP SCHEMA IF EXISTS ${name} CASCADE`);
      await pool.end();
      await rm(dir, { recursive: true, force: true });
    });
    await pool.query(`CREATE SCHEMA ${name}`);
    const schema = await import("@workspace/db/schema");
    for (const key of [
      "menaWhatsAppConnections",
      "menaWhatsAppGroups",
      "menaWhatsAppGroupSelections",
      "menaWhatsAppSyncStates",
      "menaWhatsAppMessages",
      "menaWhatsAppMessageMedia",
      "menaWhatsAppContentAssociations",
      "menaWhatsAppBundleMemberOverrides",
      "whatsappProductExtractionJobs",
      "productExtractionSources",
      "productExtractionSuggestions",
      "posts",
    ]) {
      const config = getTableConfig(schema[key]);
      await pool.query(
        `CREATE TABLE "${config.name}" (${config.columns.map((c) => `"${c.name}" ${c.getSQLType()}${c.name === "created_at" ? " DEFAULT now()" : ""}`).join(",")})`,
      );
    }
    await pool.query(`CREATE UNIQUE INDEX archive_run ON mena_whatsapp_sync_states(workspace_id,instance_name,group_id);
    CREATE UNIQUE INDEX archive_msg ON mena_whatsapp_messages(workspace_id,instance_name,group_id,remote_message_id);
    INSERT INTO mena_whatsapp_connections(owner_id,workspace_id,instance_name,status,sync_messages_enabled,sync_images_enabled) VALUES ('o','w','i','connected',true,true);
    INSERT INTO mena_whatsapp_groups(id,workspace_id,instance_name,name,kind) VALUES ('g','w','i','Group','group');
    INSERT INTO mena_whatsapp_group_selections(group_id,workspace_id,instance_name,group_jid,group_name,selected,product_auto_extract,link_automation) VALUES ('g','w','i','g@g.us','Group',true,true,'manual');`);
    const now = Date.now();
    const records = [0, 1, 2, 3].map((n) => ({
      key: {
        remoteJid: "g@g.us",
        id: "r" + n,
        participant: "123@s.whatsapp.net",
      },
      messageTimestamp: now - 1000 - n * 3600000,
      message: { conversation: "سعر الساعة 500 ريال" },
    }));
    const errors = [];
    globalThis.archiveTest = { db: drizzle(pool), pool, records, errors };
    const overrides = {
      "@workspace/db": `export * from '@workspace/db/schema';export const {db,pool}=globalThis.archiveTest;`,
      "whatsapp-evolution": `export class EvolutionApiError extends Error{}; export const evolutionRequest=async()=>({messages:{records:globalThis.archiveTest.records}});`,
      "owner-access": `export const requestOwnerId=()=>"o";export const requireOwnerId=requestOwnerId;export const canWriteProducts=(role)=>role==="owner"||role==="admin";export const isLocalAuthDisabled=()=>false;`,
      "workspace-context": `export const requireWorkspace=(q,r,n)=>n();export const requestWorkspaceId=()=>"w";export const requestWorkspaceContext=()=>({userId:"o",workspaceId:"w",workspaceName:"W",role:"owner"});`,
      logger: `export const logger={info(){},warn(){},debug(){},error(e){globalThis.archiveTest.errors.push(e.error?.stack??e)}}`,
      "whatsapp-sender-registry": `export const recordWhatsAppSenderObservation=async()=>{},getWhatsAppSenderAliasMap=async()=>new Map(),getWhatsAppSenderPolicies=getWhatsAppSenderAliasMap,senderPolicyBlocksAutoLink=()=>false,resolveWhatsAppSenderByNumericLid=async()=>null,resolveWhatsAppSenderByNumericLidIdentity=async()=>null,whatsAppRegistryDisplayName=(name)=>name;`,
    };
    const bundle = await build({
      stdin: {
        contents: `export {syncGroupHistory} from '../lib/whatsapp-sync.ts';export {default as route} from './whatsapp-messages.ts';`,
        resolveDir: import.meta.dirname,
      },
      bundle: true,
      packages: "external",
      format: "esm",
      platform: "node",
      write: false,
      logLevel: "silent",
      plugins: [
        {
          name: "archive",
          setup(b) {
            b.onResolve({ filter: /.*/ }, (args) => {
              const key =
                args.path === "@workspace/db"
                  ? args.path
                  : args.path.split("/").at(-1).replace(/\.ts$/, "");
              if (overrides[key]) return { path: key, namespace: "mock" };
            });
            b.onLoad({ filter: /.*/, namespace: "mock" }, (args) => ({
              contents: overrides[args.path],
              resolveDir: import.meta.dirname,
            }));
          },
        },
      ],
    });
    await writeFile(`${dir}/bundle.mjs`, bundle.outputFiles[0].contents);
    const oldStorage = process.env.WHATSAPP_MEDIA_STORAGE_DIR;
    process.env.WHATSAPP_MEDIA_STORAGE_DIR = dir;
    t.after(() => {
      if (oldStorage === undefined)
        delete process.env.WHATSAPP_MEDIA_STORAGE_DIR;
      else process.env.WHATSAPP_MEDIA_STORAGE_DIR = oldStorage;
    });
    const { syncGroupHistory, route } = await import(`${dir}/bundle.mjs`);
    const run = () =>
      syncGroupHistory("w", "i", "g@g.us", "Group", "g", true, false, 500, {
        archive: {
          since: new Date(now - 3 * 3600000),
          until: new Date(now),
          media: false,
          automation: false,
        },
      });
    const result = await run();
    assert.equal(result.imported, 3, JSON.stringify([result, errors]));
    assert.equal((await run()).imported, 0);
    assert.equal(
      (
        await pool.query(
          `select * from mena_whatsapp_messages where source='archive'`,
        )
      ).rowCount,
      3,
    );
    assert.equal(
      (await pool.query(`select * from mena_whatsapp_product_extraction_jobs`))
        .rowCount,
      0,
    );
    await pool.query(
      `update mena_whatsapp_sync_states set last_error='CANCEL_REQUESTED',status='running'`,
    );
    assert.equal((await run()).status, "cancelled");
    const app = express();
    app.use(route);
    const server = app.listen(0, "127.0.0.1");
    t.after(() => server.close());
    await new Promise((resolve) => {
      server.once("listening", resolve);
    });
    const get = async (query) => {
      const response = await fetch(
        `http://127.0.0.1:${server.address().port}/social/whatsapp/groups/g%40g.us/messages?limit=1&${query}`,
      );
      assert.equal(response.status, 200, JSON.stringify(errors));
      return response.json();
    };
    const head = await get("cursor=start");
    assert.equal(head.totalCount, 3);
    assert.equal(
      (await get("cursor=" + head.nextCursor)).messages[0].remoteMessageId,
      "r1",
    );
    const combined = "filter=offers&additionalFilters=text,unanalyzed&cursor=";
    const matches = await get(combined + "start");
    assert.equal(matches.totalCount, 3);
    assert.equal(
      (await get(combined + matches.nextCursor)).messages[0].remoteMessageId,
      "r1",
    );
    assert.equal(
      (await get("filter=offers&additionalFilters=image,unanalyzed"))
        .totalCount,
      0,
    );
    assert.equal(
      (await get("filter=offers&additionalFilters=text,failed")).totalCount,
      0,
    );
    for (const filter of [
      "offers",
      "text_only",
      "text",
      "image",
      "video",
      "album",
      "processing",
      "unanalyzed",
      "unlinked",
      "paused",
      "failed",
      "waiting",
      "extracted",
    ]) {
      assert.equal(
        (await get("cursor=start&filter=" + filter)).totalCount,
        ["offers", "text_only", "text", "unanalyzed"].includes(filter) ? 3 : 0,
        filter,
      );
    }
    assert.equal(
      (await get(`cursor=start&from=${new Date(now - 10000).toISOString()}`))
        .totalCount,
      1,
    );
    await pool.query(
      `update mena_whatsapp_messages set media_available=true, message_type=case when remote_message_id='r1' then 'imageMessage' else 'videoMessage' end, media_group_id='album-1', media_group_source='protocol_association' where remote_message_id in ('r1','r0')`,
    );
    for (const [filter, count] of Object.entries({
      image: 1,
      video: 1,
      album: 2,
      text: 1,
    })) {
      assert.equal(
        (await get(`cursor=start&filter=${filter}`)).totalCount,
        count,
        filter,
      );
    }
    await pool.query(
      `update mena_whatsapp_messages set sender_id='seller' where remote_message_id='r1'`,
    );
    await pool.query(`insert into mena_whatsapp_product_extraction_jobs (id, workspace_id, message_id, status, updated_at)
      select 'failed-' || id, workspace_id, id, 'failed', now()
      from mena_whatsapp_messages where remote_message_id in ('r1', 'r0')`);
    const failedImages = `filter=image&additionalFilters=failed&senderId=seller&cursor=start`;
    const filtered = await get(failedImages);
    assert.equal(filtered.totalCount, 1);
    assert.equal(filtered.messages[0].remoteMessageId, "r1");
    assert.equal(
      (await get(`${failedImages}&from=${new Date(now - 10000).toISOString()}`))
        .totalCount,
      0,
    );
    await writeFile(`${dir}/sample.mp4`, "0123456789");
    await pool.query(
      `insert into mena_whatsapp_message_media
      (id, workspace_id, instance_name, group_id, message_id, media_type, mime_type, storage_path, download_status)
      select 'clip', workspace_id, instance_name, group_id, id, 'video', 'video/mp4', $1, 'stored'
      from mena_whatsapp_messages where remote_message_id='r0'`,
      [`${dir}/sample.mp4`],
    );
    const videoUrl = `http://127.0.0.1:${server.address().port}/social/whatsapp/media/clip`;
    for (const [range, status, expected, content] of [
      ["bytes=0-1", 206, "bytes 0-1/10", "01"],
      ["bytes=7-", 206, "bytes 7-9/10", "789"],
      ["bytes=11-", 416, "bytes */10", ""],
    ]) {
      const response = await fetch(videoUrl, { headers: { range } });
      assert.equal(response.status, status, JSON.stringify(errors));
      assert.equal(response.headers.get("content-range"), expected);
      assert.equal(await response.text(), content);
    }
    await pool.query(
      `UPDATE mena_whatsapp_group_selections SET selected=false`,
    );
    records.unshift({
      ...records[0],
      key: { ...records[0].key, id: "deselected" },
    });
    assert.equal((await run()).imported, 0);
    assert.equal(
      (await pool.query(`SELECT * FROM mena_whatsapp_messages`)).rowCount,
      3,
    );
  },
);
