// Runs AI chat's surface tests (the run view, the run client, the provider's rules, the message
// view, capability prompts, the chat lists, Markdown links and images, the Dock's routes, the
// dashboard hand-off's mark, the spend switches, scrolling to a waiting card)
// with Node's own test runner (node:test) and jiti for TypeScript and JSX, so no test dependency
// is needed. From frontend/:
//
//   node components/aichat/__tests__/run.mjs           every *.test.ts here
//   node components/aichat/__tests__/run.mjs Client    only files whose name contains "Client"
//
// `@/…` resolves to frontend/, as in tsconfig. Nothing here opens a database, a server or the
// network: fetch is a stub handed to the functions under test.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../..");
// `jsx`: the message view and the provider are .tsx; the render test draws them to a string.
const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true, jsx: true });

const only = process.argv.slice(2);
const files = readdirSync(here)
  .filter((f) => f.endsWith(".test.ts") || f.endsWith(".test.tsx"))
  .filter((f) => !only.length || only.some((o) => f.includes(o)))
  .sort();
if (!files.length) {
  console.error(`no test file matches ${only.join(", ")}`);
  process.exit(1);
}
for (const file of files) await jiti.import(path.join(here, file));
