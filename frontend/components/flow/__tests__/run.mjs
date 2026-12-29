// Runs AI Flow's canvas tests with Node's own test runner (node:test) and jiti for TypeScript, so
// no test dependency is needed. From frontend/:
//
//   node components/flow/__tests__/run.mjs          every *.test.ts here
//   node components/flow/__tests__/run.mjs live     only files whose name contains "live"
//
// `@/…` resolves to frontend/, as in tsconfig. These are pure rules — the canvas following AI
// chat's changes (live.ts) and the save merge it shares with the server (lib/flow/merge.ts) — no
// browser, no database, no network.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true, jsx: true });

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
