// Runs the dashboard insights tests (the maths, the sparkline batching, the cards and AI lines,
// the engine and its routes) with Node's own test runner (node:test) and jiti for TypeScript, so
// no test dependency is needed. From frontend/:
//
//   node lib/gsc/insights/__tests__/run.mjs            every *.test.ts here
//   node lib/gsc/insights/__tests__/run.mjs series     only files whose name contains "series"
//
// `@/…` resolves to frontend/, as in tsconfig. Every file shares ONE scratch data folder (set here,
// before anything loads: lib/gsc/store fixes its folder on load, and pg() opens its database once
// per process) and an empty config file, so nothing reads the user's data folder, their keys or
// a running app. Google is a stubbed fetch (./fixtures googleStub) and the AI a fake Claude plan
// (setPlanTestOverrides): nothing reaches the network or spends anything.
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-insights-tests-"));
process.env.SEOFY_DATA_DIR = path.join(scratch, "data");
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "empty.env.local");
writeFileSync(process.env.SEOFY_CONFIG_PATH, "");
for (const key of [
  "AI_PROVIDER",
  "AI_MODEL",
  "OPENAI_API_KEY",
  "OPENROUTER_API_KEY",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GSC_REDIRECT_URI",
  "CRAWL_SERVICE_URL",
  "DATAFORSEO_USERNAME",
  "DATAFORSEO_PASSWORD",
]) {
  delete process.env[key];
}
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");
const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true });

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
