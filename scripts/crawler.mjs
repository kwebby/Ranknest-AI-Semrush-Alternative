#!/usr/bin/env node
// Installs or removes the optional crawler while the app is stopped: npm run crawler, npm run crawler -- remove
// While it's running, Settings → System status and Settings → Storage & cleanup do the same.
import fs from "node:fs";
import path from "node:path";
import { stillRunning } from "./launcher/control.mjs";
import { createCrawler } from "./launcher/crawler.mjs";
import { loadSettings, newToken, privateFolder, SettingError } from "./launcher/settings.mjs";

const wanted = process.argv[2] ?? "install";
if (!["install", "remove"].includes(wanted)) {
  console.error("Use: npm run crawler, or npm run crawler -- remove");
  process.exit(1);
}
try {
  const { home, dataDir } = loadSettings();
  let note = null;
  try { note = JSON.parse(fs.readFileSync(path.join(home, "running.json"), "utf8")); } catch { /* it isn't running */ }
  if (await stillRunning(note)) {
    console.error(`RanknestAI is running. ${wanted === "install" ? "Install the crawler from Settings → System status" : "Remove it from Settings → Storage & cleanup"}, or stop RanknestAI first.`);
    process.exit(1);
  }
  privateFolder(home);
  privateFolder(dataDir);
  const crawler = createCrawler({ dataDir, port: 0, token: newToken(), log: console.log });
  if (wanted === "remove") {
    const { freedBytes } = await crawler.remove();
    console.log(`Removed. ${Math.round(freedBytes / 1024 / 1024)} MB freed.`);
  } else {
    process.on("SIGINT", () => void crawler.stop().then(() => process.exit(1)));
    crawler.install({ start: false });
    await crawler.done();
    process.exitCode = crawler.installed() ? 0 : 1;
  }
} catch (err) {
  if (!(err instanceof SettingError)) throw err;
  console.error(err.message);
  process.exit(1);
}
