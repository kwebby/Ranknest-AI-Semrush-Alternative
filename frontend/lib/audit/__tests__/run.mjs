// Runs the audit's custom JavaScript tests with Node's own test runner (node:test) and jiti for
// TypeScript, so no test dependency is needed. From frontend/:
//
//   node lib/audit/__tests__/run.mjs           every *.test.ts here
//   node lib/audit/__tests__/run.mjs lint      only files whose name contains "lint"
//
// `@/…` resolves to frontend/, as in tsconfig. Nothing here reaches the network or a real AI
// source: the route tests swap in a fake plan (setPlanTestOverrides) and a scratch data folder.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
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
// Once, before any test: the first files' tests are running while the later files load, and robots.test.ts sets this one.
delete process.env.CRAWL_SERVICE_URL;
for (const file of files) await jiti.import(path.join(here, file));
