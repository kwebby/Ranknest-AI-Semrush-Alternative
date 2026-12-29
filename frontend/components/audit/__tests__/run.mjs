// Runs the Site Audits page tests with Node's own test runner (node:test) and jiti for TypeScript,
// so no test dependency is needed. From frontend/:
//
//   node components/audit/__tests__/run.mjs           every *.test.ts here
//   node components/audit/__tests__/run.mjs cards     only files whose name contains "cards"
//
// `@/…` resolves to frontend/, as in tsconfig. The route tests open a REAL PGlite in a fresh
// scratch data folder under the system temp dir; they never touch the user's data folder, a
// running app or the network beyond `.invalid` names, which never resolve.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
// `jsx` and `fsCache` (for the render tests) are explained in components/dashboard/__tests__/run.mjs.
const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true, fsCache: false, jsx: { runtime: "automatic" } });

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
