// Optional isolated SQL integration suite: install @electric-sql/pglite locally.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
test("association migrations: oldest first, exclusive claims, retries and terminal failures", async (t) => {
  const pkg = "@electric-sql/pglite";
  try {
    import.meta.resolve(pkg);
  } catch {
    return t.skip("PGlite not installed");
  }
  const { PGlite } = await import(pkg);
  const db = new PGlite();
  await db.exec(
    `create role anon; create role authenticated; create role service_role; create table mena_whatsapp_messages(id text primary key, workspace_id text,instance_name text,group_id text,message_status text,source text,message_timestamp timestamptz,created_at timestamptz);insert into mena_whatsapp_messages select i::text,'w','i','g','received',case when i=0 then 'archive' else 'import' end,to_timestamp(i),now() from generate_series(0,715)i`,
  );
  for (const s of [
    "230708_whatsapp_association_queue",
    "230723_whatsapp_association_claim",
  ])
    await db.exec(
      readFileSync(
        new URL(
          "../../../../supabase/migrations/20261215" + s + ".sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
  const start = performance.now();
  for (let k = 0; k < 13; k++) {
    let r = (
      await db.query(
        `select * from claim_whatsapp_associations('w','i','g',gen_random_uuid())`,
      )
    ).rows;
    assert.deepEqual(
      r.map((x) => +x.id),
      Array.from(
        { length: Math.max(0, Math.min(60, 715 - k * 60)) },
        (_, i) => k * 60 + i + 1,
      ),
    );
  }
  t.diagnostic(`13 claims: ${Math.round(performance.now() - start)} ms`);
  const q = "mena_whatsapp_association_queue";
  await db.exec(
    `update ${q} set attempts=5,lease_until=now()-interval '1 second' where message_id='1';select * from claim_whatsapp_associations('w','i','g',gen_random_uuid());select defer_whatsapp_associations(claim_token,true) from ${q} where message_id='61';update ${q} set attempts=5 where message_id='121';select defer_whatsapp_associations(claim_token,false) from ${q} where message_id='121'`,
  );
  assert.deepEqual(
    (
      await db.query(
        `select status,available_at>now() as due from ${q} where message_id in ('1','61','121','122') order by message_id::int`,
      )
    ).rows,
    [
      { status: "failed", due: null },
      { status: "waiting", due: true },
      { status: "failed", due: null },
      { status: "failed", due: true },
    ],
  );
  await db.exec(
    `insert into mena_whatsapp_messages values('late','w','i','g','received','import',to_timestamp(0),now()),('foreign','w','other','g','received','import',to_timestamp(0),now())`,
  );
  assert.deepEqual(
    (
      await db.query(
        `select * from claim_whatsapp_associations('w','i','g',gen_random_uuid())`,
      )
    ).rows,
    [{ id: "late" }],
  );
  await db.close();
});
