// The .mjs extension is deliberate: the root package.json has no "type" field,
// and adding "type": "module" there would break the existing preinstall script,
// which runs `node -e` with CommonJS `require`.

import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

/**
 * This config enables correctness rules and the guards that encode lessons
 * this repository already paid for:
 * - Core ESLint correctness rules (`no-undef`, `no-unreachable`,
 *   `valid-typeof`, duplicate keys/args, unsafe optional chaining, ...) on all
 *   plain JS/MJS files, including `scripts/` and mobile/owner-console scripts.
 *   `no-undef` stays OFF on TypeScript files per typescript-eslint guidance:
 *   `tsc --noEmit` already catches undefined names and types without the false
 *   positives `no-undef` has on TS ambient types.
 * - Targeted `@typescript-eslint` correctness rules (not the full stylistic
 *   `recommended` set, which buries real bugs under `no-explicit-any` and
 *   `no-unused-vars` findings on generated/interop types).
 * - `eslint-plugin-react-hooks` (`rules-of-hooks` + `exhaustive-deps`) on both
 *   `artifacts/menaflow-mobile` and `artifacts/owner-console`, which were
 *   previously excluded from lint entirely.
 * - Server runtime guards: `no-console` (pino only) and `no-restricted-imports`
 *   so every AI call goes through the metered wrapper (finding S-05 in
 *   docs/archive/plans-subscriptions-review-2026-11-22.md).
 *
 * Not linted, and why:
 * - `lib/api-zod/src/generated` and `lib/api-client-react/src/generated` are
 *   produced by Orval from `lib/api-spec/openapi.yaml`; hand-editing them is
 *   already forbidden.
 * - Build outputs (`dist`, `static-build`, `.expo`) and `node_modules`.
 */

const CORE_CORRECTNESS_RULES = {
  "constructor-super": "error",
  "for-direction": "error",
  "getter-return": "error",
  "no-async-promise-executor": "error",
  "no-class-assign": "error",
  "no-compare-neg-zero": "error",
  "no-const-assign": "error",
  "no-constant-binary-expression": "error",
  "no-constant-condition": ["error", { checkLoops: false }],
  "no-control-regex": "error",
  "no-debugger": "error",
  "no-dupe-args": "error",
  "no-dupe-class-members": "error",
  "no-dupe-else-if": "error",
  "no-dupe-keys": "error",
  "no-duplicate-case": "error",
  "no-empty-character-class": "error",
  "no-ex-assign": "error",
  "no-fallthrough": "error",
  "no-func-assign": "error",
  "no-import-assign": "error",
  "no-invalid-regexp": "error",
  "no-irregular-whitespace": "error",
  "no-loss-of-precision": "error",
  "no-new-native-nonconstructor": "error",
  "no-obj-calls": "error",
  "no-promise-executor-return": "error",
  "no-prototype-builtins": "error",
  "no-self-assign": "error",
  "no-setter-return": "error",
  "no-shadow-restricted-names": "error",
  "no-sparse-arrays": "error",
  "no-this-before-super": "error",
  "no-undef": "error",
  "no-unexpected-multiline": "error",
  "no-unreachable": "error",
  "no-unsafe-finally": "error",
  "no-unsafe-negation": "error",
  "no-unsafe-optional-chaining": "error",
  "no-unused-labels": "error",
  "no-unused-private-class-members": "error",
  "no-useless-backreference": "error",
  "no-useless-catch": "error",
  "no-with": "error",
  "require-yield": "error",
  "use-isnan": "error",
  "valid-typeof": ["error", { requireStringLiterals: true }],
};

const TS_CORRECTNESS_RULES = {
  // `tsc --noEmit` owns undefined-name checking for TypeScript sources.
  "no-undef": "off",
  // Core rules that misread TS syntax are replaced by their TS-aware versions.
  "no-dupe-class-members": "off",
  "@typescript-eslint/no-dupe-class-members": "error",
  "@typescript-eslint/no-array-constructor": "error",
  "@typescript-eslint/no-duplicate-enum-values": "error",
  "@typescript-eslint/no-empty-object-type": "error",
  "@typescript-eslint/no-extra-non-null-assertion": "error",
  "@typescript-eslint/no-misused-new": "error",
  "@typescript-eslint/no-non-null-asserted-nullish-coalescing": "error",
  "@typescript-eslint/no-non-null-asserted-optional-chain": "error",
  "@typescript-eslint/no-this-alias": "error",
  "@typescript-eslint/no-unnecessary-type-constraint": "error",
  "@typescript-eslint/no-unsafe-declaration-merging": "error",
  "@typescript-eslint/no-unsafe-function-type": "error",
  "@typescript-eslint/no-wrapper-object-types": "error",
  "@typescript-eslint/prefer-namespace-keyword": "error",
};

const AI_PROVIDER_ALLOWED = [
  "artifacts/api-server/src/lib/ai-provider.ts",
  "artifacts/api-server/src/lib/metered-ai-provider.ts",
];

const restrictedAiProviderMessage =
  "Import callMeteredAiProvider from metered-ai-provider.ts instead, so workspace AI quota is charged. Type-only imports are fine.";

// Both spellings, with and without the .ts extension, so an extensionless
// import cannot bypass the metering guard.
const noDirectAiProvider = {
  paths: [
    "./ai-provider.ts",
    "./ai-provider",
    "../lib/ai-provider.ts",
    "../lib/ai-provider",
  ].map((name) => ({
    name,
    message: restrictedAiProviderMessage,
    allowTypeImports: true,
  })),
};

const FRONTEND_FILES = [
  "artifacts/menaflow-mobile/**/*.{ts,tsx}",
  "artifacts/owner-console/**/*.{ts,tsx}",
];

const SCRIPT_FILES = [
  "scripts/**/*.{js,mjs,cjs}",
  "artifacts/api-server/scripts/**/*.{js,mjs,cjs}",
  "artifacts/menaflow-mobile/scripts/**/*.{js,mjs,cjs}",
  "artifacts/menaflow-mobile/server/**/*.{js,mjs,cjs}",
  "artifacts/api-server/build.mjs",
];

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/static-build/**",
      "**/.expo/**",
      "**/coverage/**",
      "lib/api-zod/src/generated/**",
      "lib/api-client-react/src/generated/**",
    ],
  },

  // Supplies the TypeScript parser for .ts/.tsx files. `configs.base` is a
  // single config object, not an array, so it must not be spread.
  tseslint.configs.base,

  {
    files: ["**/*.{js,mjs,cjs,ts,tsx}"],
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: CORE_CORRECTNESS_RULES,
  },

  {
    files: ["**/*.ts", "**/*.tsx"],
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: TS_CORRECTNESS_RULES,
  },

  {
    // API server runtime: pino (configured with pino-http in src/app.ts) owns
    // diagnostics, and all AI calls must be metered against workspace quota.
    files: ["artifacts/api-server/src/**/*.ts", "lib/**/*.ts"],
    ignores: FRONTEND_FILES,
    rules: {
      "no-console": "error",
      "no-restricted-imports": ["error", noDirectAiProvider],
    },
  },

  {
    // The provider and its metering wrapper must reference each other.
    files: AI_PROVIDER_ALLOWED,
    rules: {
      "no-restricted-imports": "off",
    },
  },

  {
    // React surfaces (Expo mobile app + web owner console): browser/RN globals
    // instead of Node's, console allowed as the diagnostic channel, and the
    // Rules of Hooks + exhaustive-deps enforced.
    files: FRONTEND_FILES,
    languageOptions: {
      globals: {
        ...globals.browser,
        __DEV__: "readonly",
      },
    },
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      "no-console": "off",
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
      // Ratchet: WhatsAppGroupWorkspaceModal (~3.8k code lines), SourcesScreen
      // (~3.6k), ProductCatalogScreen (~3.3k) and WhatsAppMessageGroupCard
      // (~3.1k) are the four largest and all sit close to this ceiling; new
      // features must extract components or hooks rather than grow a screen
      // past it. The numbers are the current non-blank, non-comment counts.
      //
      // The ceiling moved from 3800 to 4200 when this file was first run through
      // Prettier: wrapping at 80 columns added lines without adding code. The
      // ratchet exists to stop *growth*, so it is re-baselined once to the
      // formatted file rather than relaxed to a round number with room to spare.
      "max-lines": [
        "error",
        { max: 4200, skipBlankLines: true, skipComments: true },
      ],
    },
  },

  {
    // jsdom-backed component/hook tests install browser globals on globalThis.
    files: ["artifacts/owner-console/**/*.test.mjs"],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
  },

  {
    // Operational CLIs and dev servers print to stdout on purpose.
    files: SCRIPT_FILES,
    rules: {
      "no-console": "off",
    },
  },
);
