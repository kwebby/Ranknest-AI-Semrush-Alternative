// Runs the notification layer tests (the toast stack, system notifications, permission, polling) with Node's own
// test runner (node:test) and jiti for TypeScript, so no test dependency is needed. From frontend/:
//
//   node components/notifications/__tests__/run.mjs          every *.test.ts here
//   node components/notifications/__tests__/run.mjs logic    only files whose name contains "logic"
//
// `@/…` resolves to frontend/, as in tsconfig. `jsx`: the components use the automatic runtime (no
// React in scope), as Next compiles them; `fsCache: false` because jiti's disk cache does not key on
// the JSX options (see components/dashboard/__tests__/run.mjs). Nothing here opens a database, a
// server or the network.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true, fsCache: false, jsx: { runtime: "automatic" } });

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
