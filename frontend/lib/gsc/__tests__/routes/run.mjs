// Tests for which site each route uses, with Node's own test runner (node:test) and jiti for
// TypeScript. From frontend/:
//
//   node lib/gsc/__tests__/routes/run.mjs             every *.test.ts here but proof.test.ts
//   node lib/gsc/__tests__/routes/run.mjs routes      only files whose name contains "routes"
//
// The routes, lib/gsc/requestSite, lib/gsc/resolve, lib/kb/property, lib/brand/prompt, the readiness
// check and the account's site list are the real ones. Everything they use to read, change, file or
// spend is a fake that throws for any site but the allowed one (fakes/). Google is a stubbed fetch. A
// scratch data folder and an empty config are set before anything loads, so nothing reads a real
// sign-in, key, database or running app.
//
// SWAPS (set by proof.test.ts) runs them with parts of the app's code swapped: ../swap.mjs.
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../swap.mjs";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-site-routes-"));
process.env.SEOFY_DATA_DIR = path.join(scratch, "data");
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "empty.env.local");
writeFileSync(process.env.SEOFY_CONFIG_PATH, "");
for (const key of ["AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "GSC_REDIRECT_URI", "CRAWL_SERVICE_URL", "WEBHOOK_SECRET"]) delete process.env[key];
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

const FAKED = [
  "gsc/hourly", "gsc/indexation-service", "overview/build", "ga/report", "brain/activity", "brain/ingest",
  "internal-links/store", "internal-links/jobs", "kb/fetch", "kb/retrieve", "kb/store", "kb/jobs",
  "ai/provider", "ai/embeddings", "ai/web-search", "ai/image-models", "brand/store",
  "carousels/jobs", "carousels/store", "llms/jobs", "llms/store",
  "flow/store", "flow/jobs", "flow/generate", "flow/postImage", "flow/postImageNode",
];
/** These import a store as "./store", which an alias can't catch. */
const OWN_STORE = ["brand/prompt", "kb/property"].map((name) => ({
  file: `lib/${name}.ts`,
  find: '} from "./store";',
  replace: `} from "@/lib/${name.split("/")[0]}/store";`,
}));
/** It checks for a database itself. The sign-in needs there to be none, so it can't use the same fake. */
const HAS_DATABASE = { file: "app/api/internal-links/_lib/saved.ts", find: "import { pg } from", replace: "import { opened as pg } from" };
const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");
const jiti = createJiti(import.meta.url, {
  alias: {
    ...Object.fromEntries(FAKED.map((name) => [`@/lib/${name}`, path.join(here, "fakes/services.ts")])),
    "@/lib/gsc/service": path.join(here, "fakes/service.ts"),
    "@/lib/db/pg": path.join(here, "fakes/pg.ts"),
    "@": frontend,
  },
  moduleCache: true,
  fsCache: false,
  ...swapped(frontend, [...OWN_STORE, HAS_DATABASE]),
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
