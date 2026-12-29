// Runs the Backlinks tests with Node's own test runner (node:test) and jiti for TypeScript and JSX,
// so no test dependency is needed. From frontend/:
//
//   npm test -- lib/backlinks/__tests__             every *.test.ts here
//   node lib/backlinks/__tests__/run.mjs authority  only files whose name contains "authority"
//
// `@/…` resolves to frontend/, as in tsconfig. `jsx` and `fsCache: false`: the tests draw a real table
// cell with react-dom/server (see components/dashboard/__tests__/run.mjs). Nothing here opens a
// database, a server or the network.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../gsc/__tests__/swap.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");

const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true, fsCache: false, jsx: { runtime: "automatic" }, ...swapped(frontend) });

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
