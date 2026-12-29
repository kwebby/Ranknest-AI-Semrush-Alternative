// Runs AI Visibility → Mentions' tests (saved reports that never vanish, "Get every mention" against
// made-up samples in DataForSEO's shape, the merged table, the fan-out hand-off, the old /discover links) with
// Node's own test runner and jiti. From frontend/:
//
//   node lib/geo/mentions/__tests__/run.mjs            every *.test.ts here
//   node lib/geo/mentions/__tests__/run.mjs reports    only files whose name contains "reports"
//
// Nothing here reaches DataForSEO or Google: fetch is stubbed with the made-up
// samples in ./fixtures, and the database is a REAL PGlite in a scratch data folder under the system temp dir.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../../gsc/__tests__/swap.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");
// SWAPS runs the same tests on other code, in memory (lib/gsc/__tests__/swap.mjs). Without it, nothing changes.
const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true, ...swapped(frontend) });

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
