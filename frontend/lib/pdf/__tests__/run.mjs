// Runs the PDF print bridge tests with Node's own test runner (node:test) and jiti for TypeScript,
// so no test dependency is needed (the repo has no vitest). From frontend/:
//
//   node lib/pdf/__tests__/run.mjs            every *.test.ts here
//   node lib/pdf/__tests__/run.mjs docs       only files whose name contains "docs"
//
// `@/…` resolves to frontend/, as in tsconfig. Nothing here starts a browser or reaches the
// network: the launcher's print service is played by a local HTTP server, and every test writes to a
// scratch data folder of its own. The real service is tested in scripts/__tests__.
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// lib/reports/docs.ts sweeps its folder the moment it is loaded, before any test has set its own
// data folder; without this that would be ~/.ranknestai-dev.
const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-pdf-tests-"));
process.env.SEOFY_DATA_DIR = scratch;
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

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
for (const file of files) await jiti.import(path.join(here, file));
