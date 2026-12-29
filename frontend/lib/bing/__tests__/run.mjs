// Runs the Bing Webmaster Tools tests (dates, site matching, windows, the API client, the CSV importer,
// the metrics, the daily cache, submitting) with Node's own test runner (node:test) and jiti for
// TypeScript. From frontend/:
//
//   npm test -- lib/bing/__tests__          every *.test.ts here
//   node lib/bing/__tests__/run.mjs client  only files whose name contains "client"
//
// A scratch data folder and an empty config file are set before anything loads (lib/gsc/store fixes its
// folder on load), and the database is switched off, so the store uses its JSON files there. Bing is the
// made-up one in sample/hosts/bing.ts, answered in this process (./sampleFetch.ts): nothing reaches the
// network, and only made-up keys (starting SAMPLE-not-a-real-key) are ever set, inside a describe().
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-bing-tests-"));
process.env.SEOFY_DATA_DIR = path.join(scratch, "data");
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "empty.env.local");
writeFileSync(process.env.SEOFY_CONFIG_PATH, "");
for (const key of ["BING_WEBMASTER_API_KEY", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GSC_REDIRECT_URI", "AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY"]) delete process.env[key];
// No database: the store's JSON files in the scratch folder (lib/db/pg returns this when set).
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
