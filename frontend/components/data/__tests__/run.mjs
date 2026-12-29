// Runs the engine parts' tests (EngineToggle, useEngine, EngineMark, EngineSplit) and the Bing parts of
// Settings and Properties, rendered with react-dom/server, with Node's own test runner (node:test) and
// jiti for TypeScript. From frontend/:
//
//   npm test -- components/data/__tests__          every *.test.ts here
//   node components/data/__tests__/run.mjs engine  only files whose name contains "engine"
//
// `jsx`: the components use the automatic runtime, as Next compiles them; `fsCache: false` because
// jiti's disk cache does not key on the JSX options. The routes are a stubbed fetch: nothing here opens
// a database, a server or the network.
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
