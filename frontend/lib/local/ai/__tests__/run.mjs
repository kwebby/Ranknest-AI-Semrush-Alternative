// Runs the Local AI visibility tests with Node's own test runner (node:test) and jiti for TypeScript, so no
// test dependency is needed. From frontend/:
//
//   npm test -- lib/local/ai/__tests__          every *.test.ts here
//   node lib/local/ai/__tests__/run.mjs runner  only files whose name contains "runner"
//
// `@/…` resolves to frontend/, as in tsconfig. Nothing here reaches the network: DataForSEO (queue, Live calls) and the
// store are made-up ones passed in, no DataForSEO login is set, and the data folder is a temporary one.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");

const data = mkdtempSync(path.join(tmpdir(), "ranknest-local-ai-"));
process.on("exit", () => rmSync(data, { recursive: true, force: true }));
process.env.SEOFY_DATA_DIR = data;
process.env.SEOFY_CONFIG_PATH = path.join(data, "no-config.env.local");
for (const key of ["DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD"]) delete process.env[key];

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
