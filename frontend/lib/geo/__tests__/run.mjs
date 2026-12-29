// Runs the lib/geo tests with Node's own test runner (node:test) and jiti for
// TypeScript, so no test dependency is needed. From frontend/:
//
//   node lib/geo/__tests__/run.mjs            every *.test.ts here
//   node lib/geo/__tests__/run.mjs brand      only files whose name contains "brand"
//
// `@/…` resolves to frontend/, as in tsconfig. Nothing here reaches DataForSEO or an AI model: fetch is a
// stub, a login is made up only inside the one describe() that needs it, and ./stubs/provider stands in
// for lib/ai/provider, which could otherwise look for the user's AI plan on this computer. The data
// folder is a temporary one. SWAPS takes out a protection (lib/gsc/__tests__/swap.mjs). `fsCache: false`:
// jiti's disk cache finds code by what's in its file, so with SWAPS it could give one run another's code.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../gsc/__tests__/swap.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");

const data = mkdtempSync(path.join(tmpdir(), "ranknest-geo-"));
process.on("exit", () => rmSync(data, { recursive: true, force: true }));
process.env.SEOFY_DATA_DIR = data;
process.env.SEOFY_CONFIG_PATH = path.join(data, "no-config.env.local");
for (const key of ["AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD"]) delete process.env[key];

const jiti = createJiti(import.meta.url, {
  alias: { "@/lib/ai/provider": path.join(here, "stubs/provider.ts"), "@": frontend },
  moduleCache: true,
  fsCache: false,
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
