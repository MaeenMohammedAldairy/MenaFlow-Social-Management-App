import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const artifactDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const repoRoot = path.resolve(artifactDir, "../..");

for (const envFile of [
  path.join(repoRoot, ".env"),
  path.join(artifactDir, ".env"),
]) {
  try {
    process.loadEnvFile(envFile);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

process.env.NODE_ENV = "development";
process.env.MENA_SKIP_OWNER_CONSOLE_BUILD ??= "1";
if (!process.env.PORT?.trim()) {
  process.env.PORT = "5000";
}

const initialBuild = spawnSync(
  process.execPath,
  [path.join(artifactDir, "build.mjs")],
  { cwd: artifactDir, env: process.env, stdio: "inherit" },
);
if (initialBuild.error) throw initialBuild.error;
if (initialBuild.status !== 0) process.exit(initialBuild.status ?? 1);

const builder = spawn(
  process.execPath,
  [path.join(artifactDir, "build.mjs"), "--watch"],
  { cwd: artifactDir, env: process.env, stdio: "inherit" },
);
const server = spawn(
  process.execPath,
  [
    "--enable-source-maps",
    "--watch",
    path.join(artifactDir, "dist", "index.mjs"),
  ],
  { cwd: artifactDir, env: process.env, stdio: "inherit" },
);

let stopping = false;
function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of [server, builder]) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
    }
  }
  const timer = setTimeout(() => {
    for (const child of [server, builder]) child.kill("SIGKILL");
    process.exit(code);
  }, 5_000);
  timer.unref();
}

for (const child of [builder, server]) {
  child.on("exit", (code) => {
    if (!stopping) shutdown(code ?? 1);
  });
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
