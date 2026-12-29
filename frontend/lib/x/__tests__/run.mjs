// Runs the tests of X Master's data (its indexers without an embeddings key, and its saves and deletes)
// with Node's own test runner (node:test) and jiti for TypeScript, so no test dependency is needed (the
// repo has no vitest).
// From frontend/:
//
//   node lib/x/__tests__/run.mjs            every *.test.ts here
//   node lib/x/__tests__/run.mjs keyword    only files whose name contains "keyword"
//
// `@/…` resolves to frontend/, as in tsconfig. Nothing here reaches the network or a running app:
// the embeddings API and the AI plan are stubs, local sites are HTTP servers on 127.0.0.1, and the
// data folder is a scratch one under the system temp dir. Each file has its own database and stubs, so
// each runs in a process of its own. If one fails, or any test in it doesn't run, so does the whole run.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../gsc/__tests__/swap.mjs";
import { checked, printTotals } from "./checked.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
// SWAPS (see that file) runs the tests on changed code, such as the code before a fix.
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
if (process.env.X_TESTS_INSIDE) await jiti.import(path.join(here, files[0]));
else {
  const failed = files.filter((file) => checked(fileURLToPath(import.meta.url), [file]) !== 0);
  printTotals();
  if (failed.length) console.error(`failed: ${failed.join(", ")}`);
  // Not process.exit(), which drops whatever hasn't been written to a pipe yet, such as the totals.
  process.exitCode = failed.length ? 1 : 0;
}
