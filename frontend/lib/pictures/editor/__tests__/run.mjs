// Runs the shared editor-picture tests with Node's own test runner (node:test) and jiti for TypeScript.
// From frontend/:
//
//   node lib/pictures/editor/__tests__/run.mjs            every *.test.ts here
//   node lib/pictures/editor/__tests__/run.mjs addresses  only files whose name contains "addresses"
//
// `@/…` resolves to frontend/, as in tsconfig. No browser, database or network.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");
const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true, jsx: true });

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
