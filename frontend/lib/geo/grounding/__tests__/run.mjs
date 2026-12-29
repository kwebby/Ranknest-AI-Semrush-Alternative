// Runs Query Fan-Out → Grounding's tests with Node's own test runner (node:test) and jiti for
// TypeScript — no test dependency. From frontend/:
//
//   node lib/geo/grounding/__tests__/run.mjs            every *.test.ts here
//   node lib/geo/grounding/__tests__/run.mjs state      only files whose name contains "state"
//
// Nothing here reaches DataForSEO, an AI model or the crawler sidecar: answers are made-up
// samples in DataForSEO's shape (./fixtures and lib/geo/visibility/__tests__/fixtures), the sidecar and the model are stubbed in the tests that need
// them, and the database is a REAL PGlite in a scratch data folder under the system temp dir.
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
