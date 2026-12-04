import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { transformSync } from "esbuild";

/**
 * Minimal synchronous module hook so `node --test` can import `.tsx` React
 * components directly (Node's built-in `--experimental-strip-types` rejects
 * JSX syntax). Uses esbuild's `automatic` JSX transform (react/jsx-runtime) and
 * resolves extensionless relative imports to `.ts` / `.tsx`.
 *
 * Idempotent: safe to import from multiple test files in the same process.
 */
const flag = Symbol.for("menaflow.testSupport.tsxHooksRegistered");

if (!globalThis[flag]) {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith(".") || specifier.startsWith("file:")) {
        const parentPath = context.parentURL
          ? path.dirname(fileURLToPath(context.parentURL))
          : process.cwd();
        const base = specifier.startsWith("file:")
          ? fileURLToPath(specifier)
          : path.resolve(parentPath, specifier);
        if (/\.tsx$/.test(base) && existsSync(base)) {
          return {
            url: pathToFileURL(base).href,
            format: "module",
            shortCircuit: true,
          };
        }
        if (!/\.[cm]?[jt]sx?$/.test(base)) {
          for (const ext of [".ts", ".tsx"]) {
            if (existsSync(base + ext)) {
              return {
                url: pathToFileURL(base + ext).href,
                format: "module",
                shortCircuit: true,
              };
            }
          }
        }
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url.endsWith(".tsx") || url.endsWith(".ts")) {
        const filename = fileURLToPath(url);
        const source = readFileSync(filename, "utf8");
        const { code } = transformSync(source, {
          loader: url.endsWith(".tsx") ? "tsx" : "ts",
          jsx: "automatic",
          format: "esm",
          target: "node22",
          sourcefile: filename,
          sourcemap: "inline",
        });
        return { format: "module", source: code, shortCircuit: true };
      }
      return nextLoad(url, context);
    },
  });
  globalThis[flag] = true;
}
