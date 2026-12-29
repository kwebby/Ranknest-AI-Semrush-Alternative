// Runs the Brand Voice routes' tests with Node's own test runner (node:test) and jiti for
// TypeScript. From frontend/:
//
//   node app/api/brand/__tests__/run.mjs              every *.test.ts here
//   node app/api/brand/__tests__/run.mjs routes       only files whose name contains "routes"
//   OLD_FALLBACK=1 node app/api/brand/__tests__/run.mjs routes
//                                                     the routes with the old first-site fallback:
//                                                     every "refuses" test fails (old-fallback.test.ts checks it)
//
// The routes, ../site, lib/gsc/resolve and the Search Console site list are the real ones. Brand
// Voice's stores, builds, export and Brain are fakes that throw if any site but the allowed one is
// touched (fakes/ledger.ts), and Google is a stubbed fetch. A scratch data folder and an empty config
// are set before anything loads, so nothing reads a real sign-in, key, database or running app.
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-brand-routes-"));
process.env.SEOFY_DATA_DIR = path.join(scratch, "data");
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "empty.env.local");
writeFileSync(process.env.SEOFY_CONFIG_PATH, "");
for (const key of ["AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "GSC_REDIRECT_URI", "CRAWL_SERVICE_URL"]) delete process.env[key];
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");
const fake = (name) => path.join(here, "fakes", name);
const jiti = createJiti(import.meta.url, {
  alias: {
    "@/lib/brand/store": fake("store.ts"),
    "@/lib/brand/jobs": fake("jobs.ts"),
    "@/lib/brand/export": fake("export.ts"),
    "@/lib/brain/activity": fake("activity.ts"),
    "@/lib/db/pg": fake("pg.ts"),
    ...(process.env.OLD_FALLBACK === "1" ? { "@/lib/gsc/resolve": fake("oldFallback.ts") } : {}),
    "@": frontend,
  },
  moduleCache: true,
  fsCache: false,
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
