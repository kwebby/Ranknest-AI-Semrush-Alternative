// Runs AI chat's tool tests with Node's own test runner (node:test) and jiti for TypeScript, so no
// test dependency is needed. From frontend/:
//
//   node lib/ai/tools/__tests__/run.mjs            every *.test.ts here
//   node lib/ai/tools/__tests__/run.mjs catalog    only files whose name contains "catalog"
//
// `@/…` resolves to frontend/, as in tsconfig. Nothing here reaches the network, an AI source or
// DataForSEO: the services the tools call are swapped for stubs (setToolServiceOverrides), no key
// is configured, and the database is a REAL PGlite in a scratch data folder under the system temp
// dir — never the user's data folder or a running app.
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
