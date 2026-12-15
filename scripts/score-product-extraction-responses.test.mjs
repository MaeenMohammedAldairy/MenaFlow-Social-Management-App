import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { buildNoisyModelPayload } from "../artifacts/api-server/src/lib/product-extraction-corpus-eval.ts";

test("held-out scoring consumes independent responses and prints aggregates only", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "extraction-score-"));
  try {
    const item = JSON.parse(
      (
        await readFile(
          "artifacts/api-server/src/lib/product-extraction.synthetic.jsonl",
          "utf8",
        )
      ).split("\n")[0],
    );
    item.independentlyLabeled = true;
    const corpus = path.join(dir, "corpus.jsonl"),
      responses = path.join(dir, "responses.jsonl");
    await writeFile(corpus, `${JSON.stringify(item)}\n`);
    await writeFile(
      responses,
      `${JSON.stringify({ caseId: item.caseId, content: buildNoisyModelPayload(item) })}\n`,
    );
    const run = () =>
      spawnSync(
        process.execPath,
        [
          "--experimental-strip-types",
          "scripts/score-product-extraction-responses.mjs",
          `--corpus=${corpus}`,
          `--responses=${responses}`,
        ],
        { encoding: "utf8" },
      );
    const good = run();
    assert.equal(good.status, 0, good.stderr);
    const metrics = JSON.parse(good.stdout);
    assert.equal(metrics.cases, 1);
    assert.equal(metrics.rejected, 0);
    assert.equal(metrics.productSourcePrecision, 1);
    assert.equal(metrics.productSourceRecall, 1);
    assert.ok(!good.stdout.includes(item.messages[0].text));
    await writeFile(
      responses,
      JSON.stringify({ caseId: item.caseId, content: "not json" }),
    );
    const rejected = run();
    assert.equal(rejected.status, 0, rejected.stderr);
    assert.equal(JSON.parse(rejected.stdout).rejected, 1);
    assert.ok(JSON.parse(rejected.stdout).exactMatchRate < 0.5);
    await writeFile(
      responses,
      JSON.stringify({ caseId: "wrong", content: "{}" }),
    );
    assert.notEqual(run().status, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
