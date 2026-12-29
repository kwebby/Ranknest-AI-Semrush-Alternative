// Runs the Local Overview and timeline tests (the timeline's stepping and state-as-of-date logic, and the panel drawn to HTML with react-dom/server)
// with Node's own test runner (node:test) and jiti for TypeScript and JSX, so no test dependency
// is needed. From frontend/:
//
//   node components/local/overview/__tests__/run.mjs          every *.test.ts here
//   node components/local/overview/__tests__/run.mjs timeline    only files whose name contains "timeline"
//
// `@/…` resolves to frontend/, as in tsconfig. Nothing here opens a database, a server or the network.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");
// `jsx`: the components are .tsx; the tests draw them to a string.
const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true, jsx: true });

const only = process.argv.slice(2);
const files = readdirSync(here)
  .filter((f) => f.endsWith(".test.ts") || f.endsWith(".test.tsx"))
  .filter((f) => !only.length || only.some((o) => f.includes(o)))
  .sort();
if (!files.length) {
  console.error(`no test file matches ${only.join(", ")}`);
  process.exit(1);
}
for (const file of files) await jiti.import(path.join(here, file));
