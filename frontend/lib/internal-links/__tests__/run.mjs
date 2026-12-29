// Runs the Internal Links tests (the AI auto-linker: its guard, the routes behind AI Auto-Link and
// "Link to a page", the article import) with Node's own test runner (node:test) and jiti for
// TypeScript, so no test dependency is needed. From frontend/:
//
//   node lib/internal-links/__tests__/run.mjs            every *.test.ts here
//   node lib/internal-links/__tests__/run.mjs routes     only files whose name contains "routes"
//
// `@/…` resolves to frontend/, as in tsconfig. Nothing here reaches the network or a running app:
// the AI model and the embeddings are a stubbed fetch, the sidecar and the "public" site are local
// HTTP servers, and the database is a REAL PGlite in a scratch data folder under the temp dir.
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
for (const file of files) await jiti.import(path.join(here, file));
