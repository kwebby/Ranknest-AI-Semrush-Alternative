// Runs the ChatGPT plan's tests with Node's own test runner (node:test) and jiti for TypeScript, so no
// test dependency is needed. From frontend/:
//
//   node lib/ai/plans/chatgpt/__tests__/run.mjs            every *.test.ts here
//   node lib/ai/plans/chatgpt/__tests__/run.mjs translate  only files whose name contains "translate"
//
// `@/…` resolves to frontend/, as in tsconfig. Nothing here reaches the network: every OpenAI URL is
// rewritten to the local mock (mockOpenAi.ts), loopback servers bind port 0, and secrets go to a
// temp folder.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../../..");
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
