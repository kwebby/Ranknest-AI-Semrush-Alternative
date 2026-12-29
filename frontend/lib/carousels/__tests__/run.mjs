// Runs the carousel tests (the LinkedIn PDF export: its print document, the export itself and its
// route) with Node's own test runner (node:test) and jiti for TypeScript, so no test dependency is
// needed (the repo has no vitest). From frontend/:
//
//   node lib/carousels/__tests__/run.mjs          every *.test.ts here
//   node lib/carousels/__tests__/run.mjs pdf      only files whose name contains "pdf"
//
// `@/…` resolves to frontend/, as in tsconfig. Every file shares ONE scratch data folder, set here
// before anything loads (lib/reports/docs.ts sweeps its folder on load, and pg() opens its REAL
// PGlite once per process), and an empty config file, so nothing reads the user's data folder,
// their keys or a running app. The print service is a local HTTP server; no image model
// and no network is reached.
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../gsc/__tests__/swap.mjs";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-carousels-tests-"));
process.env.SEOFY_DATA_DIR = path.join(scratch, "data");
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "empty.env.local");
writeFileSync(process.env.SEOFY_CONFIG_PATH, "");
for (const key of ["AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "SEOFY_PRINT_URL", "SEOFY_PRINT_TOKEN"]) {
  delete process.env[key];
}
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
// SWAPS runs the tests on changed code, so nothing may come from a cache (lib/gsc/__tests__/swap.mjs).
const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true, fsCache: false, ...swapped(frontend) });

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
