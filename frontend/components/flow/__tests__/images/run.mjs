// Tests for AI Flow's post images: which site and document each one is made for and paid for. They use
// Node's own test runner (node:test) and jiti for TypeScript. From frontend/:
//
//   npm test -- components/flow/__tests__/images        every *.test.ts here but proof.test.ts
//   node components/flow/__tests__/images/run.mjs site  only files whose name contains "site"
//
// The card and the queue are the real ones, rendered without a browser (components/serp/__tests__/tree).
// They're apart from ../run.mjs because they stand in for the browser's globals. The app's routes are a
// made-up fetch, so nothing is made or paid for, and every request that would be paid for is counted.
//
// SWAPS (set by proof.test.ts) runs them with parts of the app's code swapped
// (lib/gsc/__tests__/swap.mjs).
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../../../lib/gsc/__tests__/swap.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");
const jiti = createJiti(import.meta.url, {
  alias: { "@": frontend },
  moduleCache: true,
  fsCache: false,
  jsx: { runtime: "automatic" },
  ...swapped(frontend),
});

const only = process.argv.slice(2);
const files = readdirSync(here)
  .filter((f) => f.endsWith(".test.ts"))
  // proof.test.ts runs all the others many times over, so it runs only when it is named: npm test -- --proofs
  .filter((f) => (only.length ? only.some((o) => f.includes(o)) : f !== "proof.test.ts"))
  .sort();
if (!files.length) {
  console.error(`no test file matches ${only.join(", ")}`);
  process.exit(1);
}
for (const file of files) await jiti.import(path.join(here, file));
