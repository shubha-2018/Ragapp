#!/usr/bin/env node
/**
 * Single-service start used by hosts that expect one web process (Render,
 * Fly, Railway, Docker, a VPS):
 *
 *   PORT=<public port> node scripts/start-full.mjs
 *
 * The API listens on 127.0.0.1:$API_PORT (default 4000) and Next.js serves the
 * public PORT, proxying /api/* to the API via the rewrite in next.config.mjs.
 * Build first with `npm run build`.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const webDir = path.join(repoRoot, "apps/web");
const webPort = process.env.PORT ?? "3000";
const apiPort = process.env.API_PORT ?? "4000";

const requireFromWeb = createRequire(path.join(webDir, "package.json"));
const nextBin = requireFromWeb.resolve("next/dist/bin/next");

const children = [];
let shuttingDown = false;

function start(label, args, env) {
  const child = spawn(process.execPath, args, {
    cwd: label === "web" ? webDir : repoRoot,
    env,
    stdio: ["ignore", "inherit", "inherit"],
  });
  child.on("exit", (code, signal) => {
    if (shuttingDown) return;
    console.error(
      `[${label}] exited (code=${code ?? "null"}, signal=${signal ?? "none"})`,
    );
    shutdown(code ?? 1);
  });
  children.push(child);
}

function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) child.kill("SIGTERM");
  }
  process.exitCode = code;
  setTimeout(() => process.exit(code), 5000).unref();
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => shutdown(0));
}

start("api", [path.join(repoRoot, "apps/api/dist/index.js")], {
  ...process.env,
  PORT: apiPort,
});

start("web", [nextBin, "start", "-p", webPort], {
  ...process.env,
  PORT: webPort,
  // Next reads rewrites at build time; this keeps runtime parity for anything
  // that inspects API_URL later in the request lifecycle.
  API_URL: process.env.API_URL ?? `http://127.0.0.1:${apiPort}`,
});

console.log(`[start-full] api on :${apiPort}, web on :${webPort}`);
