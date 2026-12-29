// Runs AI Visibility tracking's tests (keywords, parsers, cost, the queued run, the report) with
// Node's own test runner (node:test) and jiti for TypeScript — no test dependency. From frontend/:
//
//   node lib/geo/visibility/__tests__/run.mjs            every *.test.ts here
//   node lib/geo/visibility/__tests__/run.mjs runner     only files whose name contains "runner"
//
// `@/…` resolves to frontend/, as in tsconfig. Nothing here reaches DataForSEO or Google: answers
// are made-up samples in DataForSEO's shape (./fixtures),
// served by a simulated DataForSEO queue, and the database is a REAL PGlite in a scratch data
// folder under the system temp dir. SWAPS runs them with parts of the app swapped in memory
// (lib/gsc/__tests__/swap.mjs), to show that a test fails without its protection.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../../gsc/__tests__/swap.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");
const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true, ...(process.env.SWAPS ? { fsCache: false, ...swapped(frontend) } : {}) });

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
