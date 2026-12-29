// Runs the tests of Local in the Brain and the Knowledge Base (lib/local/brain.ts, lib/local/kb.ts, the hooks in the
// Local routes) with Node's own test runner (node:test) and jiti for TypeScript. From frontend/:
//
//   node lib/local/__tests__/brain-kb/run.mjs         every *.test.ts here
//   node lib/local/__tests__/brain-kb/run.mjs kb      only files whose name contains "kb"
//
// `@/…` resolves to frontend/, as in tsconfig. Nothing here reaches the network: a REAL PGlite in a scratch data
// folder, no keys, and a fetch that refuses everything.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");
const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true, fsCache: false });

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
