// Runs the Brain page's tests (what its timeline and list show, what hiding a kind takes off the map,
// and its details panel while an item changes) with Node's own test runner (node:test) and jiti for TypeScript, so no test dependency is
// needed. From frontend/:
//
//   node components/brain/__tests__/run.mjs            every *.test.ts here
//   node components/brain/__tests__/run.mjs rows     only files whose name contains "rows"
//
// `@/…` resolves to frontend/, as in tsconfig, and JSX is compiled as Next compiles it. No browser,
// network or database: the panel's server is made up.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../../lib/gsc/__tests__/swap.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
// SWAPS (lib/gsc/__tests__/swap.mjs) runs the tests with other code, to show that they notice.
const jiti = createJiti(import.meta.url, {
  alias: { "@": frontend }, moduleCache: true, fsCache: false, jsx: { runtime: "automatic" }, ...swapped(frontend),
});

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
