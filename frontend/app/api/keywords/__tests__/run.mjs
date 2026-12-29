// Tests for POST /api/keywords/research: every paid lookup is asked for first, with its price, for one
// lookup and one site; a saved one answers free. Node's own test runner and jiti for TypeScript. From frontend/:
//
//   npm test -- app/api/keywords/__tests__
//
// The route and the price are the real ones. The lookup itself, DataForSEO's login, the AI model, the
// saved runs and the account's sites are fakes (./fakes.ts), so nothing reads a real sign-in or key and
// nothing reaches the network. SWAPS runs it with parts of the app's code swapped (lib/gsc/__tests__/swap.mjs).
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../../../lib/gsc/__tests__/swap.mjs";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-keyword-research-"));
process.env.SEOFY_DATA_DIR = path.join(scratch, "data");
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "empty.env.local");
writeFileSync(process.env.SEOFY_CONFIG_PATH, "");
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");
const fakes = path.join(here, "fakes.ts");
const jiti = createJiti(import.meta.url, {
  alias: {
    "@/lib/keywords/research": fakes,
    "@/lib/history/store": fakes,
    "@/lib/dataforseo/client": fakes,
    "@/lib/ai/provider": fakes,
    "@/lib/gsc/requestSite": fakes,
    "@": frontend,
  },
  moduleCache: true,
  fsCache: false,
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
