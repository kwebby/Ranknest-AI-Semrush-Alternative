// Runs Thumb AI's server tests with Node's own test runner (node:test) and jiti for TypeScript, so no
// test dependency is needed. From frontend/:
//
//   npm test -- lib/thumbs/__tests__        every *.test.ts here
//   node lib/thumbs/__tests__/run.mjs chat  only files whose name contains "chat"
//
// `@/…` resolves to frontend/, as in tsconfig. Each file uses AI chat's test harness: a scratch data
// folder with a REAL PGlite, and no keys. Only the image provider and the selected site (cookies.ts) are
// made up. SWAPS runs the tests on changed code, so nothing may come from a cache
// (lib/gsc/__tests__/swap.mjs).
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../gsc/__tests__/swap.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
const jiti = createJiti(import.meta.url, {
  alias: { "next/headers": path.join(here, "cookies.ts"), "@": frontend },
  moduleCache: true,
  fsCache: false,
  jsx: true,
  ...swapped(frontend),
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
