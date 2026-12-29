// Runs the AI chat runtime's tests (lib/ai/agent: runs, the loop, the text protocol, the routes)
// with Node's own test runner (node:test) and jiti for TypeScript, so no test dependency is needed. From frontend/:
//
//   node lib/ai/agent/__tests__/run.mjs           every *.test.ts here
//   node lib/ai/agent/__tests__/run.mjs legacy    only files whose name contains "legacy"
//
// `@/…` resolves to frontend/, as in tsconfig. The tests open a REAL PGlite in a fresh scratch data
// folder under the system temp dir (set TMPDIR to move it) and answer every model call from the
// scripted fake plans (lib/ai/agent/fakePlan.ts): they never touch the user's data folder, a
// running app, the network, or anyone's AI credits.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");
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
await jiti.import(path.join(here, "setup.ts"));
for (const file of files) await jiti.import(path.join(here, file));
