// Draws the Reviews page's parts to HTML with made-up reviews: untrusted words stay text, no picture is ever
// loaded, and the numbers show. Node's own test runner and jiti (TypeScript and JSX), no test dependency.
// From frontend/:
//
//   npm test -- components/local/reviews/__tests__
//
// `@/…` resolves to frontend/, as in tsconfig. Nothing here opens a database, a server or the network.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "../../../..");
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
