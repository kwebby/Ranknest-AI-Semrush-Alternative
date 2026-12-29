// Runs the tests of AI Responses, Prompt Research and Brand Performance with Node's own test runner
// (node:test) and jiti for TypeScript, so no test dependency is needed. Each folder's run.mjs calls this.
//
// The page tests run the real pages, with their effects, clicks and requests (AI Visibility's
// pageRunner). Only these parts are stand-ins (./stubs): Next's router and links, the selected property,
// and the country list. Every request goes to a made-up server (./server), so nothing here opens a
// database or the network.
//
// Some of Brand Performance's tests run the real routes and job code as well (its live.ts). For those,
// the paid analysis, History, the account's sites and the property cookie are stand-ins too: its run.mjs
// passes them as `stubs`, so no other folder gets them. The data folder is always a temporary one, with
// no settings or keys. SWAPS takes out a protection (lib/gsc/__tests__/swap.mjs).
//
// GEO_ROOT is for mutants.mjs: another copy of frontend/ to test. `fsCache: false`: jiti's disk cache
// doesn't know about the JSX option (see components/dashboard/__tests__/run.mjs).
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../../lib/gsc/__tests__/swap.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

const data = mkdtempSync(path.join(tmpdir(), "ranknest-geo-pages-"));
process.on("exit", () => rmSync(data, { recursive: true, force: true }));
process.env.SEOFY_DATA_DIR = data;
process.env.SEOFY_CONFIG_PATH = path.join(data, "no-config.env.local");
for (const key of ["AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD"]) delete process.env[key];

/** `stubs`: more modules to replace, by the name they're imported by, with a file in ./stubs. */
export async function run(folder, stubs = {}, only = process.argv.slice(2)) {
  const root = process.env.GEO_ROOT || path.resolve(here, "../../..");
  const tests = path.join(root, "components", folder, "__tests__");
  const stub = (name) => path.join(root, "components/airesponses/__tests__/stubs", name);
  const jiti = createJiti(path.join(tests, "run.mjs"), {
    alias: {
      "next/navigation": stub("navigation.ts"),
      "next/link": stub("link.ts"),
      "@/components/providers/PropertyProvider": stub("property.ts"),
      "@/lib/hooks/useLocations": stub("locations.ts"),
      ...Object.fromEntries(Object.entries(stubs).map(([name, file]) => [name, stub(file)])),
      "@": root,
    },
    moduleCache: true,
    fsCache: false,
    jsx: { runtime: "automatic" },
    ...swapped(root),
  });
  const files = readdirSync(tests)
    .filter((f) => f.endsWith(".test.ts"))
    .filter((f) => !only.length || only.some((o) => f.includes(o)))
    .sort();
  if (!files.length) {
    console.error(`no test file matches ${only.join(", ")}`);
    process.exit(1);
  }
  for (const file of files) await jiti.import(path.join(tests, file));
}
