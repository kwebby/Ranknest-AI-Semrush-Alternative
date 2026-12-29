// Runs the Library's tests (and the shared CSV writer's) with Node's own test runner (node:test)
// and jiti for TypeScript, so no test dependency is needed. From frontend/:
//
//   node lib/library/__tests__/run.mjs          every *.test.ts here
//   node lib/library/__tests__/run.mjs csv      only files whose name contains "csv"
//
// `@/…` resolves to frontend/, as in tsconfig. The database tests open a REAL PGlite in a fresh
// scratch data folder under the system temp dir (set TMPDIR to move it); they never touch the
// user's data folder or a running app.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
// `jsx`: nav.test.ts reads the Library's tab icons, which live in a .tsx file.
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
