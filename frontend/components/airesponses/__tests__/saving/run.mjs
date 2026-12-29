// Runs the tests of what AI Responses saves with Node's own test runner (node:test) and jiti for TypeScript and JSX,
// so no test dependency is needed. From frontend/:
//
//   node components/airesponses/__tests__/saving/run.mjs          every *.test.ts here
//   node components/airesponses/__tests__/saving/run.mjs route    only files whose name contains "route"
//
// They're apart from the page tests beside this folder, which cut waits short and make up every request:
// these need a real History and Brain, and real waits.
//
// `@/…` resolves to frontend/, as in tsconfig. `fsCache: false`: see components/dashboard/__tests__/run.mjs.
// Nothing here reaches the network or DataForSEO: there's no login and fetch is a stub. History and the
// Brain are a REAL PGlite in a temporary data folder, never the user's. The account's sites are a stand-in
// (../stubs/sites.ts), so nothing asks Google, and Prompt Research's paid lookup is a counted stand-in (../stubs/prompts.ts). SWAPS takes out a protection (lib/gsc/__tests__/swap.mjs).
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../../../lib/gsc/__tests__/swap.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");

const data = mkdtempSync(path.join(tmpdir(), "ranknest-airesponses-"));
process.on("exit", () => rmSync(data, { recursive: true, force: true }));
process.env.SEOFY_DATA_DIR = data;
process.env.SEOFY_CONFIG_PATH = path.join(data, "no-config.env.local");
for (const key of ["AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD"]) delete process.env[key];

const jiti = createJiti(import.meta.url, { alias: { "@/lib/gsc/service": path.join(here, "../stubs/sites.ts"), "@/lib/geo/prompts": path.join(here, "../stubs/prompts.ts"), "@": frontend }, moduleCache: true, fsCache: false, jsx: { runtime: "automatic" }, ...swapped(frontend) });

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
