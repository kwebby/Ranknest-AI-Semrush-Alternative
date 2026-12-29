// Runs the Planner's server tests with Node's own test runner (node:test) and jiti for TypeScript.
// From frontend/:
//
//   npm test -- lib/planner/__tests__             every *.test.ts here
//   node lib/planner/__tests__/run.mjs documents  only files whose name contains "documents"
//
// `@/…` resolves to frontend/, as in tsconfig. The database is a real PGlite in a scratch folder, and
// nothing here has a key or contacts anything. The board's own rules: components/planner/__tests__.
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
