// Runs Brand Voice's tests (Clear above all: what it says, and what it can delete) with Node's own test runner (node:test) and jiti for
// TypeScript. From frontend/:
//
//   node components/brand/__tests__/run.mjs          every *.test.ts here
//   node components/brand/__tests__/run.mjs clear    only files whose name contains "clear"
//
// The same setup as components/library/__tests__/run.mjs. Nothing here opens a database, a server or
// the network.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../../lib/gsc/__tests__/swap.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
// SWAPS runs the same tests on other code, in memory (lib/gsc/__tests__/swap.mjs). Without it, nothing changes.
const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true, fsCache: false, jsx: { runtime: "automatic" }, ...swapped(frontend) });

const only = process.argv.slice(2);
const files = readdirSync(here)
  .filter((f) => f.endsWith(".test.ts"))
  .filter((f) => !only.length || only.some((o) => f.includes(o)))
  .sort();
if (!files.length) {
  console.error(`no test file matches ${only.join(", ")}`);
  process.exit(1);
}
for (const file of files) await jiti.import(path.join(here, file));
