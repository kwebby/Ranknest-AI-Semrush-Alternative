// Tests for which site AI Visibility, Mentions and Query Fan-Out work on and pay for, with Node's own
// test runner (node:test) and jiti for TypeScript. From frontend/:
//
//   npm test -- lib/geo/visibility/__tests__/sites        every *.test.ts here but proof.test.ts
//   node lib/geo/visibility/__tests__/sites/run.mjs paid  only files whose name contains "paid"
//
// They're apart from ../run.mjs because they change the account's sites, and set a made-up DataForSEO
// login. The routes, services, runner, site check and REAL PGlite (../setup) are the app's. The
// account's sites, the cookie (cookies.ts) and the network are made up, and every paid call is counted.
//
// SWAPS (set by proof.test.ts) runs them with parts of the app's code swapped
// (lib/gsc/__tests__/swap.mjs).
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../../../gsc/__tests__/swap.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../../..");
const jiti = createJiti(import.meta.url, {
  alias: { "next/headers": path.join(here, "cookies.ts"), "@": frontend },
  moduleCache: true,
  fsCache: false,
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
