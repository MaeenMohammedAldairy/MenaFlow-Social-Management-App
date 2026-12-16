import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { build } from "esbuild";

async function collectMountedRouters(entryFile, expectedImports) {
  const mounted = [];
  globalThis.__rwTest = { mounted };
  const stubs = {
    express: `
      const __t = globalThis.__rwTest;
      export const Router = () => ({ use: (r) => __t.mounted.push(r) });
    `,
    ...Object.fromEntries(
      expectedImports.map((name) => [
        name,
        `export default ${JSON.stringify(name)};`,
      ]),
    ),
  };
  const result = await build({
    entryPoints: [new URL(entryFile, import.meta.url).pathname],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "rw-stub",
        setup(b) {
          b.onResolve({ filter: /.*/ }, (args) =>
            stubs[args.path] ? { path: args.path, namespace: "stub" } : null,
          );
          b.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
            contents: stubs[args.path],
            loader: "js",
          }));
        },
      },
    ],
  });
  await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString("base64")}#${randomUUID()}`
  );
  delete globalThis.__rwTest;
  return mounted;
}

test("posts.ts and products.ts mount their sub-routers in deterministic order", async () => {
  const postsOrder = [
    "./posts-read",
    "./posts-workflow",
    "./posts-write",
    "./posts-publishing",
    "./posts-whatsapp",
  ];
  assert.deepEqual(
    await collectMountedRouters("./posts.ts", postsOrder),
    postsOrder,
  );

  const productsOrder = [
    "./product-media",
    "./product-catalog",
    "./product-extractions",
    "./product-management",
  ];
  assert.deepEqual(
    await collectMountedRouters("./products.ts", productsOrder),
    productsOrder,
  );
});
