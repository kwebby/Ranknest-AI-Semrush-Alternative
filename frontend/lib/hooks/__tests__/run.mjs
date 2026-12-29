// Tests for how pages show one site's data, and what they say when it can't be loaded or changed. They
// use Node's own test runner (node:test) and jiti for TypeScript. From frontend/:
//
//   npm test -- lib/hooks/__tests__         every *.test.ts here
//   node lib/hooks/__tests__/run.mjs query  only files whose name contains "query"
//
// The hooks, the Knowledge Base page and the Properties page are the real ones, rendered without a
// browser (components/serp/__tests__/tree). The account's sites (property.ts) and every request are
// made up, so nothing is synced, cleared or disconnected.
//
// SWAPS runs them with parts of the app's code swapped (lib/gsc/__tests__/swap.mjs).
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../gsc/__tests__/swap.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
const jiti = createJiti(import.meta.url, {
  alias: { "@/components/providers/PropertyProvider": path.join(here, "property.ts"), "@": frontend },
  moduleCache: true,
  fsCache: false,
  jsx: { runtime: "automatic" },
  ...swapped(frontend),
});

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
