// Runs the engine tests (Google / Bing / Both: the merge formulas, the engine-aware service and routes,
// /api/gsc/reports' engine parameter) with Node's own test runner (node:test) and jiti for TypeScript.
// From frontend/:
//
//   npm test -- lib/search/__tests__         every *.test.ts here
//   node lib/search/__tests__/run.mjs merge  only files whose name contains "merge"
//
// A scratch data folder and an empty config file are set before anything loads, and the database is
// switched off (the store uses JSON files there). Google and Bing are the made-up ones in sample/hosts,
// answered in this process (lib/bing/__tests__/sampleFetch.ts): nothing reaches the network, and only
// made-up keys and a made-up sign-in are set, inside a describe().
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-search-tests-"));
process.env.SEOFY_DATA_DIR = path.join(scratch, "data");
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "empty.env.local");
writeFileSync(process.env.SEOFY_CONFIG_PATH, "");
for (const key of ["BING_WEBMASTER_API_KEY", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GSC_REDIRECT_URI", "AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "CRAWL_SERVICE_URL", "WEBHOOK_SECRET"]) delete process.env[key];
globalThis.__seofyPg = null;
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true, fsCache: false });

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
