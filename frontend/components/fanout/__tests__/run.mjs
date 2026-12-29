// Runs Query Fan-Out's tests with Node's own test runner (node:test) and jiti for TypeScript, so no
// test dependency is needed. From frontend/:
//
//   npm test -- components/fanout/__tests__         every *.test.ts here
//   node components/fanout/__tests__/run.mjs spend  only files whose name contains "spend"
//   node components/fanout/__tests__/mutants.mjs    checks that the tests fail without each protection
//
// The spending and safety tests run the real pages, with their effects, clicks and requests, in AI
// Visibility's page runner (components/aivis/__tests__/pageRunner.ts). Only these parts are stand-ins:
// Next's router and links, the country list, and the selected property (./stubs). Every request goes to
// a made-up server (./server), so nothing here opens a database or the network.
//
// SWAPS runs the same tests on other code, in memory (lib/gsc/__tests__/swap.mjs). `fsCache: false`:
// jiti's disk cache doesn't know about the JSX option (see components/dashboard/__tests__/run.mjs).
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../../lib/gsc/__tests__/swap.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const tests = path.join(root, "components/fanout/__tests__");
const runner = (name) => path.join(root, "components/aivis/__tests__", name);
const jiti = createJiti(path.join(tests, "run.mjs"), {
  alias: {
    "next/navigation": runner("stubs/navigation.ts"),
    "next/link": runner("stubs/link.ts"),
    "@/lib/hooks/useLocations": runner("stubs/locations.ts"),
    "@/components/providers/PropertyProvider": path.join(tests, "stubs/property.ts"),
    "@": root,
  },
  moduleCache: true,
  fsCache: false,
  jsx: { runtime: "automatic" },
  ...swapped(root),
});

const only = process.argv.slice(2);
const files = readdirSync(tests)
  .filter((f) => f.endsWith(".test.ts"))
  .filter((f) => !only.length || only.some((o) => f.includes(o)))
  .sort();
if (!files.length) {
  console.error(`no test file matches ${only.join(", ")}`);
  process.exit(1);
}
for (const file of files) await jiti.import(path.join(tests, file));
