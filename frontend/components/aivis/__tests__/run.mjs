// Runs AI Visibility's tests with Node's own test runner (node:test) and jiti for TypeScript, so no
// test dependency is needed. From frontend/:
//
//   node components/aivis/__tests__/run.mjs           every *.test.ts here
//   node components/aivis/__tests__/run.mjs spend     only files whose name contains "spend"
//   node components/aivis/__tests__/mutants.mjs       checks that the spending tests fail without each protection
//
// The spending tests run the real pages, with their effects, clicks and requests (./pageRunner). Only
// these parts are stand-ins (./stubs): Next's router and links, the selected property, and the country
// list. Every request goes to a made-up server, so nothing here opens a database or the network.
//
// SWAPS runs them with parts of the app swapped in memory (lib/gsc/__tests__/swap.mjs).
// AIVIS_ROOT is for mutants.mjs: another copy of frontend/ to test. `fsCache: false`: jiti's disk cache
// doesn't know about the JSX option (see components/dashboard/__tests__/run.mjs).
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../../lib/gsc/__tests__/swap.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = process.env.AIVIS_ROOT || path.resolve(here, "../../..");
const tests = path.join(root, "components/aivis/__tests__");
const stub = (name) => path.join(tests, "stubs", name);
const jiti = createJiti(path.join(tests, "run.mjs"), {
  alias: {
    "next/navigation": stub("navigation.ts"),
    "next/link": stub("link.ts"),
    "@/components/providers/PropertyProvider": stub("property.ts"),
    "@/lib/hooks/useLocations": stub("locations.ts"),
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
