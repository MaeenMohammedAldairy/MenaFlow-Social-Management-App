import { spawn, spawnSync } from "node:child_process";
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

if (!process.env.PORT?.trim()) {
  process.env.PORT = "5000";
}

const children = targets.map((target) => {
  const child = spawn(pnpm, ["--filter", target.filter, "run", "dev"], {
    cwd: root,
    env: process.env,
    detached: process.platform !== "win32",
    shell: process.platform === "win32",
    stdio: ["inherit", "pipe", "pipe"],
  });
  const prefix = `${target.color}[${target.name}]\x1b[0m `;
  for (const [stream, out] of [
    [child.stdout, process.stdout],
    [child.stderr, process.stderr],
  ]) {
    let buffer = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) out.write(prefix + line + "\n");
    });
    stream.on("end", () => {
      if (buffer) out.write(prefix + buffer + "\n");
    });
  }
  return { ...target, child };
});

// pnpm may exit before its server. Signal its isolated process group, not
// the terminal's group, and keep the deadline even if the leader exits.
function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    if (error.code !== "ESRCH") process.stderr.write(`${error.message}\n`);
    return false;
  }
}

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  process.exitCode = code;
  const groups = new Set();
  for (const { child } of children) {
    if (!child.pid) continue; // spawn failed: no exit event will follow.
    if (process.platform === "win32") {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const result = spawnSync(
        "taskkill.exe",
        ["/PID", String(child.pid), "/T", "/F"],
        { windowsHide: true, timeout: 5000 },
      );
      if (result.status !== 0) child.kill();
    } else if (signalGroup(child.pid, "SIGTERM")) {
      groups.add(child.pid);
    }
  }
  if (!groups.size) return;
  const deadline = Date.now() + 10_000;
  const check = setInterval(() => {
    for (const pid of groups) {
      if (!signalGroup(pid, 0)) groups.delete(pid);
    }
    if (groups.size && Date.now() < deadline) return;
    clearInterval(check);
    for (const pid of groups) signalGroup(pid, "SIGKILL");
  }, 100);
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
