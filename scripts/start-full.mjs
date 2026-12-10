#!/usr/bin/env node
/**
 * Start the whole app as one web process (Render, Fly, Railway, a VPS, Docker):
 *
 *   PORT=<public port> npm run start:full
 *
 * The Express API is mounted inside the Next.js app (src/pages/api/[...path]),
 * so a single `next start` serves both the UI and /api/*. Build first with
 * `npm run build`.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webDir = path.join(repoRoot, "apps/web");
const port = process.env.PORT ?? "3000";

const requireFromWeb = createRequire(path.join(webDir, "package.json"));
const nextBin = requireFromWeb.resolve("next/dist/bin/next");

const child = spawn(process.execPath, [nextBin, "start", "-p", port], {
  cwd: webDir,
  env: process.env,
  stdio: ["ignore", "inherit", "inherit"],
});

function shutdown(code) {
  if (!child.killed) child.kill("SIGTERM");
  process.exitCode = code;
  setTimeout(() => process.exit(code), 5000).unref();
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => shutdown(0));
}

child.on("exit", (code) => shutdown(code ?? 0));

console.log(`[start-full] web + api on :${port}`);
