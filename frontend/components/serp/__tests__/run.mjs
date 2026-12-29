// Runs the tests for the SEO research tools (SERP Analyzer, Competitor Analysis, Backlink Analyzer,
// Keyword Research and the History windows) with Node's own test runner (node:test) and jiti for
// TypeScript, so no test dependency is needed. From frontend/:
//
//   node components/serp/__tests__/run.mjs            every *.test.ts here
//   node components/serp/__tests__/run.mjs spend      only files whose name contains "spend"
//
// `@/…` resolves to frontend/, as in tsconfig. `jsx`: components use the automatic runtime, as Next
// compiles them. `fsCache: false`: jiti's disk cache ignores the JSX options (see the dashboard's
// runner). Nothing here opens a database, a server or the network: ./page answers every request.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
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
