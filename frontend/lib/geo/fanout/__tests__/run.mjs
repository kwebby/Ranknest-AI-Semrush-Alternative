// Runs Query Fan-Out's tests (the stored fan-out, the runner's hand-off and the backfill, "get fan-out
// for a keyword" with every engine stubbed, Knowledge Base coverage, the Opportunities AI step, the
// write hand-off and the LLM prompt exports) with Node's own test runner and jiti. From frontend/:
//
//   node lib/geo/fanout/__tests__/run.mjs            every *.test.ts here
//   node lib/geo/fanout/__tests__/run.mjs store      only files whose name contains "store"
//
// Nothing here reaches DataForSEO, an AI model or Google: DataForSEO answers are made-up
// samples in its shape (./fixtures and lib/geo/visibility's), the AI model is a stub, the network is
// off, and the database is a REAL PGlite in a scratch data folder under the system temp dir.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../../gsc/__tests__/swap.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");
// SWAPS runs the same tests on other code, in memory (lib/gsc/__tests__/swap.mjs).
const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true, fsCache: false, ...swapped(frontend) });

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
