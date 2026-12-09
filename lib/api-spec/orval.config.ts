import { defineConfig, InputTransformerFn } from "orval";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const apiClientReactSrc = path.resolve(root, "lib", "api-client-react", "src");
const apiZodSrc = path.resolve(root, "lib", "api-zod", "src");

// Our exports make assumptions about the title of the API being "Api" (i.e. generated output is `api.ts`).
const titleTransformer: InputTransformerFn = (config) => {
  config.info ??= {};
  config.info.title = "Api";

  return config;
};

export default defineConfig({
  "api-client-react": {
    input: {
      target: "./openapi.yaml",
      override: {
        transformer: titleTransformer,
      },
    },
    output: {
      workspace: apiClientReactSrc,
      target: "generated",
      client: "react-query",
      mode: "split",
      baseUrl: "/api",
      clean: true,
      // Hand-written barrel files (src/index.ts) use explicit .ts imports for
      // native Node ESM tests; never let Orval append extensionless exports.
      indexFiles: false,
      prettier: true,
      override: {
        query: {
          version: 5,
        },
        fetch: {
          includeHttpResponseReturnType: false,
        },
        mutator: {
          path: path.resolve(apiClientReactSrc, "custom-fetch.ts"),
          name: "customFetch",
        },
      },
    },
  },
  zod: {
    input: {
      target: "./openapi.yaml",
      override: {
        transformer: titleTransformer,
      },
    },
    output: {
      workspace: apiZodSrc,
      client: "zod",
      target: "generated",
      // No separate `schemas` output on purpose. The TypeScript mirror it
      // produced was never imported by anything, and it contradicted the
      // validators beside it: for an operation with both a path and a query
      // parameter, orval emitted `GetWhatsAppMediaUrlParams` twice — once as the
      // path validator in api.ts, once as a query-only *type* under
      // generated/types — so `export *` from both was a TS2308 error and the
      // two names meant different objects. Every consumer of this package wants
      // a validator; the client-side types live in @workspace/api-client-react.
      mode: "split",
      clean: true,
      // Hand-written barrel files (src/index.ts) use explicit .ts imports for
      // native Node ESM tests; never let Orval append extensionless exports.
      indexFiles: false,
      prettier: true,
      override: {
        zod: {
          // Orval resolves `auto` from lib/api-spec/package.json, which has no
          // zod dependency, so orval >= 8.23 falls back to Zod 4 syntax while
          // the catalog installs zod 3. Pin to match the catalog.
          version: 3,
          coerce: {
            // No `string` in the query list either: for a `format: date-time`
            // query parameter orval appends `.datetime()` to the coerced
            // string, and `zod.coerce.string()` returns a type that has no
            // `.datetime()` — the generated file stopped typechecking. Query
            // values arrive as strings anyway, so `zod.string()` is the same
            // validator without the coercion.
            query: ['boolean', 'number'],
            param: ['boolean', 'number', 'string'],
            // No `date` in a body or a response: the contract declares these
            // fields as strings, the wire carries strings, and the generated
            // client types them as strings — but `zod.coerce.date()` turned the
            // parsed value into a `Date` object. Every handler that validated a
            // body and then handed a field to code expecting a string got a
            // `Date` instead: `parseScheduledAt` returned null for every
            // scheduled post, so POST and PATCH /posts answered 422 to a valid
            // future instant.
            body: ['bigint'],
            response: ['bigint'],
          },
        },
        useBigInt: true,
      },
    },
  },
});
