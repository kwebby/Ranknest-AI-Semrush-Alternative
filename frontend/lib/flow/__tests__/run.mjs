// Runs AI Flow's writing and research tests (and the page fetch's) with Node's own test runner
// (node:test) and jiti for TypeScript, so no test dependency is needed.
// From frontend/:
//
//   node lib/flow/__tests__/run.mjs            every *.test.ts here
//   node lib/flow/__tests__/run.mjs fetch      only files whose name contains "fetch"
//
// `@/…` resolves to frontend/, as in tsconfig. Nothing here reaches the network, an AI source or
// DataForSEO: the crawler sidecar and "public" sites are local HTTP servers, DataForSEO answers are
// stubbed at fetch, no AI key is configured, and the data folder is a scratch one under the system
// temp dir — never the user's data folder or a running app.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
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
