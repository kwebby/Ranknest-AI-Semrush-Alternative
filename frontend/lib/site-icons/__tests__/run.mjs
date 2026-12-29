// Runs the site icon tests with Node's own test runner and jiti, like lib/http/__tests__/run.mjs. From frontend/:
//
//   node lib/site-icons/__tests__/run.mjs
//
// Every "website" is a local server on 127.0.0.1, and icons go in a fresh folder under the system temp
// dir, so nothing here uses the internet, a running app or the user's data.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true });

// The Next server sets globalThis.AsyncLocalStorage before it loads any route, and next/headers
// (reached by the history delete) refuses to work without it. Set it before "next/server" loads.
await import("next/dist/server/node-environment-baseline.js");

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
