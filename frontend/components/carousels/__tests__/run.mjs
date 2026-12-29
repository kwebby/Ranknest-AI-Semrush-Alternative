// Runs the carousel editor's tests with Node's own test runner (node:test) and jiti for TypeScript,
// so no test dependency is needed (the repo has no vitest). From frontend/:
//
//   node components/carousels/__tests__/run.mjs          every *.test.ts here
//   node components/carousels/__tests__/run.mjs live     only files whose name contains "live"
//
// `@/…` resolves to frontend/, as in tsconfig. `jsx` and `fsCache` are explained in
// components/dashboard/__tests__/run.mjs. No browser, no database, no network: the tests answer every
// request themselves.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../../lib/gsc/__tests__/swap.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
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
