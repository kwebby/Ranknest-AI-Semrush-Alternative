// Runs the tests of the Local section's shared files (lib/local/*.ts: so far the Google map tiles, with the
// made-up Map Tiles API and the client helper) with Node's own test runner (node:test) and jiti for TypeScript,
// so no test dependency is needed. From frontend/:
//
//   node lib/local/__tests__/run.mjs          every *.test.ts here
//   node lib/local/__tests__/run.mjs tiles    only files whose name contains "tiles"
//
// `@/…` resolves to frontend/, as in tsconfig. Nothing here reaches the network: each test uses a
// scratch data folder and made-up keys.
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
