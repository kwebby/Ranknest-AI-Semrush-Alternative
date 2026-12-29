// robots.txt: its rules, the built-in crawler and every reader of pages (lib/http/robots.ts). From frontend/:
//
//   node lib/http/__tests__/robots/run.mjs          every *.test.ts here
//   node lib/http/__tests__/robots/run.mjs crawl    only files whose name contains "crawl"
//
// The websites are small servers on this computer, reached under made-up names, and the database is in a new scratch folder.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const jiti = createJiti(import.meta.url, { alias: { "@": path.resolve(here, "../../../..") }, moduleCache: true });

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-robots-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

const only = process.argv.slice(2);
const files = readdirSync(here).filter((f) => f.endsWith(".test.ts") && (!only.length || only.some((o) => f.includes(o)))).sort();
if (!files.length) {
  console.error(`no test file matches ${only.join(", ")}`);
  process.exit(1);
}
for (const file of files) await jiti.import(path.join(here, file));
