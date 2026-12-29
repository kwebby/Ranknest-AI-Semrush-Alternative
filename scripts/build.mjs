#!/usr/bin/env node
// Builds the app: npm run build. The result is frontend/.next/standalone, which scripts/start.mjs starts.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { FRONTEND, sourceStamp, STAMP_FILE, STANDALONE, systemEnv } from "./launcher/settings.mjs";

const next = path.join(FRONTEND, "node_modules", "next", "dist", "bin", "next");
if (!fs.existsSync(next)) {
  console.error("The app's packages aren't installed. Run this first:\n\n  npm run setup");
  process.exit(1);
}
const stamp = sourceStamp();
// Next would report usage to its makers otherwise. No key or setting of yours is needed to build, so none is passed on. On a
// computer with 8 GB or less, Node gives itself 2 GB, and checking the types needs a little more.
const { status } = spawnSync(process.execPath, [next, "build", "--webpack"], { cwd: FRONTEND, stdio: "inherit", env: { ...systemEnv(), NEXT_TELEMETRY_DISABLED: "1", NODE_OPTIONS: process.env.NODE_OPTIONS || "--max-old-space-size=4096" } });
if (status !== 0) process.exit(status ?? 1);

// The standalone server doesn't bring these along by itself.
for (const [from, to] of [[path.join(FRONTEND, ".next", "static"), path.join(STANDALONE, ".next", "static")], [path.join(FRONTEND, "public"), path.join(STANDALONE, "public")]]) {
  fs.cpSync(from, to, { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
}
fs.writeFileSync(STAMP_FILE, `${stamp}\n`);
console.log("\nBuilt. Start it with: npm start\n");
