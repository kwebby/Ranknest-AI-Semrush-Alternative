// The Internal Links page itself, rendered without a browser (components/serp/__tests__/tree), with
// every request answered by the test: whose report is on screen, and what it says when something
// fails. From frontend/:
//
//   npm test -- components/internal-links/__tests__/page        every *.test.ts here
//   node components/internal-links/__tests__/page/run.mjs site  only files whose name contains "site"
//
// The account's sites are made up (lib/hooks/__tests__/property.ts), and AI Auto-Link's editor is a
// stand-in that records what the page gives it (./dynamic.ts). Nothing is crawled, linked or spent.
//
// SWAPS runs them with parts of the app's code swapped (lib/gsc/__tests__/swap.mjs).
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../../../lib/gsc/__tests__/swap.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");
const jiti = createJiti(import.meta.url, {
  alias: {
    "@/components/providers/PropertyProvider": path.join(frontend, "lib/hooks/__tests__/property.ts"),
    "next/dynamic": path.join(here, "dynamic.ts"),
    "@": frontend,
  },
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
