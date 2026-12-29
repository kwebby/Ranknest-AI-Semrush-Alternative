// Runs the Local reviews tests (parser, calculations, merging, the wall's filters, the queued pull) with Node's own
// test runner (node:test) and jiti for TypeScript, so no test dependency is needed. From frontend/:
//
//   npm test -- lib/local/reviews/__tests__         every *.test.ts here
//   node lib/local/reviews/__tests__/run.mjs stats  only files whose name contains "stats"
//
// `@/…` resolves to frontend/, as in tsconfig. Nothing here reaches the network: DataForSEO is a simulated queue
// answering from a made-up fixture in its documented shape, and the database is a real PGlite in a scratch folder.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");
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
