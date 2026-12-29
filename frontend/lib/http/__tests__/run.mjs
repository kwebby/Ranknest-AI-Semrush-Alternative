// Runs the request guard's tests (lib/http/sameOrigin.ts, middleware.ts, a sample of the write routes
// behind them, and appPath.ts) with Node's own test runner (node:test) and jiti for TypeScript, so no
// test dependency is needed. From frontend/:
//
//   node lib/http/__tests__/run.mjs              every *.test.ts here
//   node lib/http/__tests__/run.mjs middleware   only files whose name contains "middleware"
//
// `@/…` resolves to frontend/, as in tsconfig. The route tests open a REAL PGlite in a fresh scratch
// data folder under the system temp dir (set TMPDIR to move it) and swap fetch for a stub that
// refuses every call: they never touch the user's data folder, a running app, or the network.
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
