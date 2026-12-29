// Runs X Master's tests with Node's own test runner and jiti, like components/dashboard/__tests__/run.mjs
// (which says why for each option). From frontend/:
//
//   node components/xmaster/__tests__/run.mjs           every *.test.ts here and in routes/
//   node components/xmaster/__tests__/run.mjs spend     only files whose name contains "spend"
//
// There are two sets, and each runs in a process of its own, because each has its own stand-in for fetch:
//   here      the pages, with a pretend server. Every request is answered by the test itself.
//   routes/   the pages, with the real X Master routes and a real PGlite in a scratch folder
//             (see routes/harness.ts).
// Nothing in either reaches the network. If any test fails, or doesn't run, so does the whole run
// (../../../lib/x/__tests__/checked.mjs).
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../../lib/gsc/__tests__/swap.mjs";
import { checked, printTotals } from "../../../lib/x/__tests__/checked.mjs";

const self = fileURLToPath(import.meta.url);
const here = path.dirname(self);
const frontend = path.resolve(here, "../../..");
const SETS = { pages: here, routes: path.join(here, "routes") };
const filesIn = (set, only) =>
  readdirSync(SETS[set])
    .filter((f) => f.endsWith(".test.ts"))
    .filter((f) => !only.length || only.some((o) => f.includes(o)))
    .sort()
    .map((f) => path.join(SETS[set], f));

if (!process.env.X_TESTS_INSIDE) {
  // "routes chats" runs only the second set's chats, as "pages chats" does the first's.
  const [first, ...rest] = process.argv.slice(2);
  const named = first in SETS;
  const only = named ? rest : process.argv.slice(2);
  const sets = (named ? [first] : Object.keys(SETS)).filter((set) => filesIn(set, only).length);
  if (!sets.length) console.error(`no test file matches ${only.join(", ")}`);
  const codes = sets.map((set) => checked(self, [set, ...only]));
  printTotals();
  // Not process.exit(), which drops whatever hasn't been written to a pipe yet, such as the totals.
  process.exitCode = sets.length && codes.every((code) => code === 0) ? 0 : 1;
} else {
  // SWAPS (lib/gsc/__tests__/swap.mjs) runs the tests on changed code, such as the code before a fix.
  const jiti = createJiti(import.meta.url, {
    alias: { "@": frontend }, moduleCache: true, fsCache: false, jsx: { runtime: "automatic" }, ...(process.env.SWAPS ? swapped(frontend) : {}),
  });
  const [set, ...only] = process.argv.slice(2);
  // First, so its database starts before there's a pretend window.
  if (set === "routes") await jiti.import(path.join(SETS.routes, "harness.ts"));
  for (const file of filesIn(set, only)) await jiti.import(file);
}
