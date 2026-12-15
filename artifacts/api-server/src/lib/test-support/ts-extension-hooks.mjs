/**
 * Test-only resolver hook for legacy extensionless relative TypeScript imports
 * (`import ... from "./order-validation"`) under `node --experimental-strip-types`.
 * Production builds bundle with tsup/tsup-compatible resolution; Node's native
 * type stripping requires explicit extensions unless this hook is registered.
 */
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const GUARD = Symbol.for("menaflow.test.tsExtensionHooks");

if (!globalThis[GUARD]) {
  globalThis[GUARD] = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        (specifier.startsWith("./") || specifier.startsWith("../")) &&
        !/\.[a-z0-9]+$/i.test(specifier) &&
        context.parentURL?.startsWith("file:")
      ) {
        const candidate = new URL(`${specifier}.ts`, context.parentURL);
        if (existsSync(fileURLToPath(candidate))) {
          return {
            url: pathToFileURL(fileURLToPath(candidate)).href,
            shortCircuit: true,
          };
        }
        const indexCandidate = new URL(
          `${specifier}/index.ts`,
          context.parentURL,
        );
        if (existsSync(fileURLToPath(indexCandidate))) {
          return {
            url: pathToFileURL(fileURLToPath(indexCandidate)).href,
            shortCircuit: true,
          };
        }
      }
      return nextResolve(specifier, context);
    },
  });
}
