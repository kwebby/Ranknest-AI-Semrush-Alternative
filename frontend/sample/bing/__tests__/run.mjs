// Tests of the made-up Bing Webmaster Tools (sample/hosts/bing.ts and sample/bing): its answers' shape, and that its
// numbers agree with the made-up Search Console. From frontend/: npm test -- sample/bing
//
// The service is called directly, in this process. A temporary data folder is set before anything loads and removed
// afterwards, and the database is switched off (JSON files only).
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-sample-bing-tests-"));
process.env.SEOFY_DATA_DIR = scratch;
delete process.env.BING_WEBMASTER_API_KEY;
globalThis.__seofyPg = null;
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true, fsCache: false });

const only = process.argv.slice(2);
const files = readdirSync(here).filter((f) => f.endsWith(".test.ts") && (!only.length || only.some((o) => f.includes(o)))).sort();
if (!files.length) {
  console.error(`no test file matches ${only.join(", ")}`);
  process.exit(1);
}
for (const file of files) await jiti.import(path.join(here, file));
