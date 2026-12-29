// Runs the engine charts' tests (ShareArea, Dumbbell, QuadrantScatter, Waffle and their arithmetic) with
// Node's own test runner (node:test) and jiti for TypeScript, so no test dependency is needed. From frontend/:
//
//   npm test -- components/charts/engines/__tests__        every *.test.ts here
//   node components/charts/engines/__tests__/run.mjs math  only files whose name contains "math"
//
// `@/…` resolves to frontend/, as in tsconfig. `jsx`: the render tests turn the real components into HTML
// with react-dom/server, and the components use the automatic runtime (no React in scope), as Next
// compiles them. `fsCache: false`: jiti's disk cache does not key on the JSX options (see
// components/dashboard/__tests__/run.mjs). Nothing here opens a database, a server or the network.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");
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
