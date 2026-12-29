#!/usr/bin/env node
// Installs the app's packages and builds it: npm run setup. Run it once, and again after every update.
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FRONTEND, systemEnv } from "./launcher/settings.mjs";

if (Number(process.versions.node.split(".")[0]) < 22) {
  console.error(`RanknestAI needs Node.js 22 or newer. This is ${process.version}. Get it from https://nodejs.org`);
  process.exit(1);
}
/** npm says where it is when it runs this. Started directly, it's looked up by name. */
const npm = process.env.npm_execpath?.endsWith(".js") ? [process.execPath, process.env.npm_execpath] : ["npm"];
const steps = [
  ["Installing packages…", [...npm, "ci", "--no-audit", "--no-fund"], FRONTEND],
  ["Building. This takes a few minutes…", [process.execPath, path.join(path.dirname(fileURLToPath(import.meta.url)), "build.mjs")], FRONTEND],
];
for (const [says, [file, ...args], cwd] of steps) {
  console.log(`\n${says}`);
  const { status, error } = spawnSync(file, args, { cwd, stdio: "inherit", env: { ...systemEnv(), ...(process.env.NODE_OPTIONS ? { NODE_OPTIONS: process.env.NODE_OPTIONS } : {}) }, shell: process.platform === "win32" && file === "npm" });
  if (status !== 0) {
    console.error(`\nThat didn't work${error ? ` (${error.message})` : ""}. The lines above say why.`);
    process.exit(status ?? 1);
  }
}
// Nearly 2 GB that only makes a second build faster, and most people build once for each update.
rmSync(path.join(FRONTEND, ".next", "cache"), { recursive: true, force: true });
