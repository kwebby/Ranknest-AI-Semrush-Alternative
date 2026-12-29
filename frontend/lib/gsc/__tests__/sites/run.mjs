// Tests for which site a request is for, and for switching Google accounts, with Node's own test
// runner (node:test) and jiti for TypeScript. From frontend/:
//
//   node lib/gsc/__tests__/sites/run.mjs             every *.test.ts here
//   node lib/gsc/__tests__/sites/run.mjs account     only files whose name contains "account"
//
// Google is a stubbed fetch, and the database is a Map (fakes/pg.ts). A scratch data folder and an
// empty config are set before anything loads, so nothing reads a real sign-in, key, database or
// running app.
//
// MUTANT_DIR (set by mutants.test.ts) holds copies of some of the app's files with one protection taken
// out. They're used instead of the real ones.
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../swap.mjs";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-sites-"));
process.env.SEOFY_DATA_DIR = path.join(scratch, "data");
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "empty.env.local");
writeFileSync(process.env.SEOFY_CONFIG_PATH, "");
for (const key of ["AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "GSC_REDIRECT_URI", "CRAWL_SERVICE_URL", "WEBHOOK_SECRET"]) delete process.env[key];
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");
const mutants = process.env.MUTANT_DIR;
const jiti = createJiti(import.meta.url, {
  alias: {
    "@/lib/db/pg": path.join(here, "fakes/pg.ts"),
    ...Object.fromEntries(
      ["store", "service", "google"].filter((f) => mutants && existsSync(path.join(mutants, `${f}.ts`))).map((f) => [`@/lib/gsc/${f}`, path.join(mutants, `${f}.ts`)]),
    ),
    "@": frontend,
  },
  moduleCache: true,
  fsCache: false,
  // SWAPS runs the same tests on other code, in memory (../swap.mjs).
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
