// Tests for which Brand Voice reaches the AI in the prompts that aren't about one saved page (SERP
// analysis, keyword ideas, prompt research and llms.txt), with Node's own test runner (node:test) and
// jiti for TypeScript. From frontend/:
//
//   node lib/brand/__tests__/run.mjs              every *.test.ts here but proof.test.ts
//   node lib/brand/__tests__/run.mjs prompts      only files whose name contains "prompts"
//
// The prompts, routes, AI chat tools, brands, History and their REAL PGlite (in a scratch folder under
// the system temp dir) are the app's. OpenAI and DataForSEO are a stubbed fetch, and llms.txt's crawl is
// a fake (fakes/crawl.ts). Nothing reaches the network or the user's data.
//
// SWAPS (set by proof.test.ts) runs them with parts of the app's code swapped
// (lib/gsc/__tests__/swap.mjs).
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../gsc/__tests__/swap.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
const jiti = createJiti(import.meta.url, {
  alias: { "@": frontend },
  moduleCache: true,
  fsCache: false,
  jsx: true,
  ...swapped(frontend, [{ file: "lib/llms/generate.ts", find: 'from "./crawl";', replace: 'from "@/lib/brand/__tests__/fakes/crawl";' }]),
});

const only = process.argv.slice(2);
const files = readdirSync(here)
  .filter((f) => f.endsWith(".test.ts"))
  // proof.test.ts runs all the others many times over, so it runs only when it is named: npm test -- --proofs
  .filter((f) => (only.length ? only.some((o) => f.includes(o)) : f !== "proof.test.ts"))
  .sort();
if (!files.length) {
  console.error(`no test file matches ${only.join(", ")}`);
  process.exit(1);
}
for (const file of files) await jiti.import(path.join(here, file));
