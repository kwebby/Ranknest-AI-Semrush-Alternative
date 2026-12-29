// Runs the Trends page's tests with Node's own test runner and jiti, like components/dashboard/__tests__/run.mjs
// (which says why for each option). From frontend/:
//
//   node components/trends/__tests__/run.mjs           every *.test.ts here
//   node components/trends/__tests__/run.mjs spend     only files whose name contains "spend"
//
// Every request in them is answered by the test itself: nothing here reaches a server or the network.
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
