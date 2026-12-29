// Runs the tests of lib/ai/memory.ts (chat memory without an embeddings key) with Node's own test
// runner (node:test) and jiti for TypeScript, so no test dependency is needed. From frontend/:
//
//   node lib/ai/__tests__/run.mjs            every *.test.ts here
//   node lib/ai/__tests__/run.mjs keyword    only files whose name contains "keyword"
//
// `@/…` resolves to frontend/, as in tsconfig. Nothing here reaches the network or a running app:
// the embeddings API and the AI plan are stubs, local sites are HTTP servers on 127.0.0.1, and the
// data folder is a scratch one under the system temp dir.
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
