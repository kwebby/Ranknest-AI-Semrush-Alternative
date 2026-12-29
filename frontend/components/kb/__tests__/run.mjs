// Runs the Knowledge Base page's tests with Node's own test runner (node:test) and jiti for
// TypeScript. From frontend/:
//
//   node components/kb/__tests__/run.mjs          every *.test.ts here
//   node components/kb/__tests__/run.mjs sections only files whose name contains "sections"
//
// The same setup as components/library/__tests__/run.mjs. Nothing here opens a database, a server or
// the network.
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
