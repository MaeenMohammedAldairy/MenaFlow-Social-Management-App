import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { build } from "esbuild";

async function loadHelpers() {
  const stubs = {
    "drizzle-orm": `const op = () => ({}); export const and = op, eq = op, inArray = op;`,
    "@workspace/db": `export const db = {}, menaProductSupplierOffers = {}, menaProductSuppliers = {}, menaWhatsAppMessageMedia = {}, products = {};`,
    "../lib/public-media-url.ts": `
      export class PublicMediaUrlError extends Error {}
      export const signedWhatsAppMediaUrl = (id, _a, variant, origin) => {
        if (id === "bad") throw new PublicMediaUrlError("bad");
        return (origin ?? "") + "/wa/" + id + "/" + variant;
      };
      export const signedProductMediaUrl = (id) => "/prod/" + id;
      export const signedMediaCacheMaxAgeSeconds = (variant) => variant === "thumbnail" ? 21600 : 300;
    `,
    "../lib/product-utils.ts": `export const productMediaInfo = () => ({});`,
    "../lib/product-price-format.ts": `export const formatProductPrice = () => "";`,
    "../lib/product-margin.ts": `export const productMarginLabel = () => null, productMarginPercent = () => null;`,
    "../lib/product-post-text.ts": `export const productPostText = () => "";`,
    "../lib/product-draft-policy.ts": `
      export const missingProductFieldMessages = () => [], missingProductFields = () => [],
        productAdvisoryFields = () => [], productPublicationBlockers = () => [];
    `,
  };
  const result = await build({
    entryPoints: [
      new URL("./product-route-helpers.ts", import.meta.url).pathname,
    ],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    plugins: [
      {
        name: "prh-stub",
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
  return import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString("base64")}#${randomUUID()}`
  );
}

test("product-route-helpers filters mediaUrls, builds origin, and maps PublicMediaUrlError to null", async () => {
  const { mediaUrls, mediaRequestOrigin, productMediaUrl } =
    await loadHelpers();
  assert.deepEqual(mediaUrls(["a", 1, null, "b"]), ["a", "b"]);
  assert.deepEqual(mediaUrls("nope"), []);
  assert.equal(
    mediaRequestOrigin({ protocol: "https", get: () => "api.menaflow.app" }),
    "https://api.menaflow.app",
  );
  assert.equal(
    mediaRequestOrigin({ protocol: "https", get: () => undefined }),
    undefined,
  );
  assert.equal(
    productMediaUrl("m1", "image", "https://api.menaflow.app"),
    "https://api.menaflow.app/wa/m1/thumbnail",
  );
  assert.equal(productMediaUrl("m1", "video"), "/wa/m1/original");
  assert.equal(productMediaUrl("bad", "image"), null);
});
