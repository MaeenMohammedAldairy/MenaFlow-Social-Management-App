import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Reproduces the Dockerfile runtime layout in an isolated temp directory and
 * boots `dist/index.mjs` with `NODE_ENV=production`.
 *
 * Why this exists: esbuild externalizes native modules (`sharp`), which are
 * imported at startup through `owner-access.ts` -> `whatsapp-media-storage.ts`.
 * Copying only `dist/` into the runtime stage produced a green build followed by
 * `ERR_MODULE_NOT_FOUND: Cannot find package 'sharp'` on container boot. Unit
 * tests inside the workspace always resolve missing externals from the repo's
 * own `node_modules`, so only an isolated boot catches a missing runtime package.
 */
const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const ONE_BY_ONE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

function pnpmCommand(args, options = {}) {
  const execPath = process.env.npm_execpath;
  if (execPath && /pnpm/i.test(execPath)) {
    // pnpm 12 ships a native ELF/mach-o binary (`pnpm-native`) alongside the JS
    // bundle; passing a binary to `node` throws a SyntaxError on the ELF header.
    if (/\.(?:c|m)?js$/i.test(execPath)) {
      return execFileSync(process.execPath, [execPath, ...args], options);
    }
    return execFileSync(execPath, args, options);
  }
  return execFileSync("pnpm", args, options);
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => {
    server.close(resolve);
  });
  return port;
}

test(
  "the production runtime layout boots outside the workspace and loads native sharp",
  { timeout: 60_000 },
  async (t) => {
    const temp = mkdtempSync(path.join(os.tmpdir(), "menaflow-runtime-"));
    t.after(() => rmSync(temp, { recursive: true, force: true }));

    execFileSync(process.execPath, ["artifacts/api-server/build.mjs"], {
      cwd: repoRoot,
      env: { ...process.env, MENA_SKIP_OWNER_CONSOLE_BUILD: "1" },
      stdio: "pipe",
    });
    const deployed = path.join(temp, "deployed");
    pnpmCommand(
      ["--filter", "@workspace/api-server", "deploy", "--prod", deployed],
      {
        cwd: repoRoot,
        stdio: "pipe",
      },
    );

    const runtimeApi = path.join(temp, "runtime", "artifacts", "api-server");
    cpSync(
      path.join(repoRoot, "artifacts/api-server/dist"),
      path.join(runtimeApi, "dist"),
      {
        recursive: true,
      },
    );
    cpSync(
      path.join(deployed, "node_modules"),
      path.join(runtimeApi, "node_modules"),
      {
        recursive: true,
        verbatimSymlinks: true,
      },
    );
    assert.ok(
      !existsSync(path.join(runtimeApi, "src")),
      "runtime must not carry the source tree",
    );

    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        "import sharp from 'sharp'; const b = Buffer.from(process.argv[1], 'base64'); const out = await sharp(b).jpeg().toBuffer(); if (out.length < 100) process.exit(2);",
        ONE_BY_ONE_PNG.toString("base64"),
      ],
      { cwd: runtimeApi, stdio: "pipe" },
    );

    const port = await freePort();
    let logs = "";
    const child = spawn(
      process.execPath,
      [path.join(runtimeApi, "dist", "index.mjs")],
      {
        cwd: path.join(temp, "runtime"),
        env: {
          PATH: process.env.PATH,
          NODE_ENV: "production",
          PORT: String(port),
          DATABASE_URL:
            "postgresql://user:pass@unreachable.invalid.supabase.co:5432/postgres",
          DB_CONNECTION_TIMEOUT_MS: "200",
          CLERK_SECRET_KEY: "sk_test_runtime_smoke_secret_key",
          CLERK_PUBLISHABLE_KEY:
            "pk_test_cns21lY2FsLmNsZXJrLmFjY291bnRzLmRldiQ",
          MENA_ALLOW_CLERK_TEST_KEYS_IN_PRODUCTION: "true",
          ENCRYPTION_KEY: "runtime-smoke-encryption-key-32-chars!!",
          MENA_CORS_ORIGINS: "https://app.example.com",
          SUPABASE_URL: "https://project-ref.supabase.co",
          SUPABASE_SERVICE_ROLE_KEY: "runtime-smoke-service-role-key",
          SUPABASE_STORAGE_BUCKET: "whatsapp-media",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    child.stdout.on("data", (chunk) => {
      logs += chunk;
    });
    child.stderr.on("data", (chunk) => {
      logs += chunk;
    });
    const exited = new Promise((resolve) => {
      child.once("exit", (code, signal) => resolve({ code, signal }));
    });
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
    });

    const deadline = Date.now() + 15_000;
    let healthy = false;
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) break;
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/healthz`, {
          signal: AbortSignal.timeout(500),
        });
        if (response.ok && (await response.json()).status === "ok") {
          healthy = true;
          break;
        }
      } catch {
        // Listener not up yet.
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 100);
      });
    }
    assert.ok(
      healthy,
      `isolated production bundle did not become healthy.\nLogs:\n${logs}`,
    );

    child.kill("SIGTERM");
    const result = await Promise.race([
      exited,
      new Promise((resolve) => {
        setTimeout(() => resolve({ code: null, signal: "TIMEOUT" }), 5_000);
      }),
    ]);
    assert.deepEqual(
      result,
      { code: 0, signal: null },
      `unclean shutdown.\nLogs:\n${logs}`,
    );
  },
);
