// Runs the Google sign-in return's tests with Node's own test runner (node:test) and jiti for TypeScript.
// From frontend/:
//
//   node app/api/gsc/auth/__tests__/run.mjs             every *.test.ts here
//   node app/api/gsc/auth/__tests__/run.mjs callback    only files whose name contains "callback"
//
// Google is a stubbed fetch. A scratch data folder and an empty config are set before anything loads,
// so nothing reads a real sign-in, key, database or running app.
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-sign-in-"));
process.env.SEOFY_DATA_DIR = path.join(scratch, "data");
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "empty.env.local");
writeFileSync(process.env.SEOFY_CONFIG_PATH, "");
delete process.env.GSC_REDIRECT_URI;
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../../..");
const jiti = createJiti(import.meta.url, {
  alias: { "@/lib/db/pg": path.join(here, "fakes/pg.ts"), "@": frontend },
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
