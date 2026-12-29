// Runs the Local schedule's tests (lib/local/schedule: scheduled tracking under a monthly cap) with Node's own
// test runner (node:test) and jiti for TypeScript, so no test dependency is needed. From frontend/:
//
//   node lib/local/schedule/__tests__/run.mjs          every *.test.ts here
//   node lib/local/schedule/__tests__/run.mjs runner   only files whose name contains "runner"
//
// `@/…` resolves to frontend/, as in tsconfig. Nothing here reaches the network: a scratch data folder with a
// REAL PGlite, no keys (made-up DataForSEO ones only inside the describe() that needs them), and a fetch that
// throws for anything a test didn't answer itself.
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
for (const file of files) await jiti.import(path.join(here, file));
