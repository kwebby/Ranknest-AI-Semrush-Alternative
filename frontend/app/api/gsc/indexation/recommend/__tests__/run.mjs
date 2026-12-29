// Tests for POST /api/gsc/indexation/recommend: opening a page never spends, and the paid AI call
// runs only with the user's approval of its price. Node's own test runner and jiti for TypeScript.
// From frontend/:
//
//   npm test -- app/api/gsc/indexation/recommend/__tests__
//
// The route is the real one. The diagnosis (crawl and AI call), the AI model set up, the account's
// sites and the Brain are fakes (./fakes.ts), so nothing reads a real sign-in or key, and nothing
// reaches the network. SWAPS runs it with parts of the app's code swapped (lib/gsc/__tests__/swap.mjs).
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../../../../../../lib/gsc/__tests__/swap.mjs";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-recommend-"));
process.env.SEOFY_DATA_DIR = path.join(scratch, "data");
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "empty.env.local");
writeFileSync(process.env.SEOFY_CONFIG_PATH, "");
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../../../..");
const fakes = path.join(here, "fakes.ts");
const jiti = createJiti(import.meta.url, {
  alias: {
    "@/lib/gsc/indexation-service": fakes,
    "@/lib/gsc/requestSite": fakes,
    "@/lib/brain/activity": fakes,
    "@/lib/ai/provider": fakes,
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
