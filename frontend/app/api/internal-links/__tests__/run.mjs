// Tests for saved internal-link crawls (the routes that read them, and the job that saves them), with
// Node's own test runner (node:test) and jiti for TypeScript. From frontend/:
//
//   node app/api/internal-links/__tests__/run.mjs              every *.test.ts here but proof.test.ts
//   node app/api/internal-links/__tests__/run.mjs saved        only files whose name contains "saved"
//
// The routes, their site check, the job, the crawl store, AI chat's tools and the scheduled crawl are the
// real ones, on a real PGlite kept in memory. The crawling itself, the Brain's record of it, the
// account's sites and how the database opens are fakes (fakes/). A scratch data folder and an empty
// config are set first. So nothing reads a real sign-in, key or the app's own database, and nothing
// reaches the network.
//
// SWAPS (set by proof.test.ts) runs them with parts of the app's code swapped
// (lib/gsc/__tests__/swap.mjs).
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../../../lib/gsc/__tests__/swap.mjs";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-saved-crawls-"));
process.env.SEOFY_DATA_DIR = path.join(scratch, "data");
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "empty.env.local");
writeFileSync(process.env.SEOFY_CONFIG_PATH, "");
for (const key of ["AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD", "CRAWL_SERVICE_URL"]) delete process.env[key];
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

/** The job imports its crawl as "./service", which an alias can't catch. */
const CRAWL = '"@/app/api/internal-links/__tests__/fakes/crawl"';
const JOB = [
  { file: "lib/internal-links/jobs.ts", find: 'from "./service"', replace: `from ${CRAWL}` },
  { file: "lib/internal-links/jobs.ts", find: 'from "@/lib/brain/activity"', replace: `from ${CRAWL}` },
];
const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");
const jiti = createJiti(import.meta.url, {
  alias: {
    "@/lib/db/pg": path.join(here, "fakes/pg.ts"),
    "@/lib/gsc/service": path.join(here, "fakes/service.ts"),
    "@": frontend,
  },
  moduleCache: true,
  fsCache: false,
  jsx: true,
  ...swapped(frontend, JOB),
});

const only = process.argv.slice(2);
const files = readdirSync(here)
  .filter((f) => f.endsWith(".test.ts"))
  // proof.test.ts runs all the others many times over, so it runs only when it is named: npm test -- --proofs
  .filter((f) => (only.length ? only.some((o) => f.includes(o)) : f !== "proof.test.ts"))
  .sort();
if (!files.length) {
  console.error(`no test file matches ${only.join(", ")}`);
  process.exit(1);
}
for (const file of files) await jiti.import(path.join(here, file));
