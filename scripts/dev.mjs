import { spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/**
 * Runs the local stack together:
 *   - @workspace/api-server     (build.mjs -> dist/index.mjs on PORT, default 5000)
 *   - @workspace/menaflow-mobile (Expo dev server + web proxy via scripts/dev.js)
 *
 * Pass `--api` or `--mobile` to run only one side. SIGINT/SIGTERM is forwarded
 * to both children so neither is orphaned when you stop `pnpm dev`.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const onlyApi = args.has("--api");
const onlyMobile = args.has("--mobile");
const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";

const targets = [
  !onlyMobile && {
    name: "api",
    filter: "@workspace/api-server",
    color: "\x1b[36m",
  },
  !onlyApi && {
    name: "mobile",
    filter: "@workspace/menaflow-mobile",
    color: "\x1b[35m",
  },
].filter(Boolean);

for (const envFile of [path.join(root, ".env")]) {
  try {
    process.loadEnvFile(envFile);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

const children = targets.map((target) => {
  const child = spawn(pnpm, ["--filter", target.filter, "run", "dev"], {
    cwd: root,
    env: process.env,
    stdio: ["inherit", "pipe", "pipe"],
  });
  const prefix = `${target.color}[${target.name}]\x1b[0m `;
  for (const stream of [child.stdout, child.stderr]) {
    let buffer = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) process.stdout.write(prefix + line + "\n");
    });
    stream.on("end", () => {
      if (buffer) process.stdout.write(prefix + buffer + "\n");
    });
  }
  return { ...target, child };
});

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const { child } of children) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
    }
  }
  const force = setTimeout(() => {
    for (const { child } of children) child.kill("SIGKILL");
    process.exit(code);
  }, 10_000);
  force.unref();
  Promise.all(
    children.map(
      ({ child }) =>
        new Promise((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) resolve();
          else child.once("exit", resolve);
        }),
    ),
  ).then(() => process.exit(code));
}

for (const { name, child } of children) {
  child.on("error", (error) => {
    process.stderr.write(`[${name}] failed to start: ${error.message}\n`);
    shutdown(1);
  });
  child.on("exit", (code, signal) => {
    if (!shuttingDown) {
      process.stderr.write(
        `[${name}] exited (${signal ?? code}); stopping the rest of the dev stack.\n`,
      );
      shutdown(code ?? 1);
    }
  });
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
