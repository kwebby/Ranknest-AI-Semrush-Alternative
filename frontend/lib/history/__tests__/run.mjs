// Runs the saved-results tests (lib/history: each site's own limits, and rows saved before runs had a site)
// with Node's own test runner (node:test) and jiti for TypeScript, so no test dependency is needed. From frontend/:
//
//   npm test -- lib/history/__tests__         every *.test.ts here
//   node lib/history/__tests__/run.mjs sites  only files whose name contains "sites"
//
// `@/…` resolves to frontend/, as in tsconfig. A REAL PGlite in a scratch data folder; no network.
// SWAPS (lib/gsc/__tests__/swap.mjs) runs the tests with other code, to show that they notice.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../gsc/__tests__/swap.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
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
