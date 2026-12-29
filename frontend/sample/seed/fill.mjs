#!/usr/bin/env node
// Fills an empty demo with a made-up shop's work: audits, searches, canvases, chats and so on.
//
//   node sample/seed/fill.mjs --url http://localhost:7172 [--log <file>]
//
// The app has to be running in demo mode. It's safe to run again: only what's missing is added.
// Ends with 0 when everything is there, and 1 when something couldn't be added.
import fs from "node:fs";
import { connect } from "./api.mjs";
import * as steps from "./steps.mjs";

const option = (name) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? undefined : process.argv[i + 1]; };
const base = (option("url") ?? "").replace(/\/+$/, ""), log = option("log");
const started = Date.now(), problems = [];
const say = (line) => {
  console.log(line);
  if (log) try { fs.appendFileSync(log, `${line}\n`); } catch { /* the log is only a copy of what's printed */ }
};
const stop = (why) => { say(why); process.exit(1); };

if (!/^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(base)) stop("Say where the demo is running: --url http://localhost:7172");

const app = connect(base);
/** Only demo mode has the route that dates things, so nothing is ever added to a real copy of the app. */
async function isDemo() {
  const res = await fetch(`${base}/api/sample-history`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"items":[]}' }).catch(() => null);
  if (!res) stop(`Nothing answers at ${base}. Start the demo first.`);
  if ((await res.json().catch(() => null))?.error !== "bad_request") stop(`The app at ${base} isn't in demo mode, so nothing was added.`);
}

/** Does one step. A step that fails is reported, and the rest carry on. */
async function add(label, run) {
  try {
    await run();
    say(`  ${label}`);
  } catch (err) {
    problems.push(label);
    say(`  Couldn't add: ${label}. ${err.message}`);
  }
}

await isDemo();
say("Filling the demo with made-up work. This takes 2 to 3 minutes, and the app can be used meanwhile.");
await Promise.all(steps.sites(app, add));
const parts = [steps.overview, steps.audits, steps.searches, steps.brand, steps.visibility, steps.flows, steps.knowledge, steps.pictures, steps.chats, steps.local, steps.x];
await Promise.all(parts.map((part) => part(app, add).catch((err) => { problems.push(part.name); say(`  Stopped early: ${part.name}. ${err.message}`); })));

const minutes = Math.floor((Date.now() - started) / 60_000), seconds = Math.round((Date.now() - started) / 1000) % 60;
say(problems.length ? `${problems.length} of the demo's items couldn't be added. Run it again to try only those.` : `The demo is ready, after ${minutes ? `${minutes} min ` : ""}${seconds} s.`);
process.exit(problems.length ? 1 : 0);
