// Runs the Internal Links page's tests (AI Auto-Link's splice into the editor and what it tells the
// user) with Node's own test runner (node:test) and jiti for TypeScript, so no test dependency is
// needed. From frontend/:
//
//   node components/internal-links/__tests__/run.mjs            every *.test.ts here
//   node components/internal-links/__tests__/run.mjs splice     only files whose name contains "splice"
//
// `@/…` resolves to frontend/, as in tsconfig. Pure functions only: no browser, network or database.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true });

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
