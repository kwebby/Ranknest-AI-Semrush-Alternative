// Runs the tests of adding a business from a site (components/local/add) and of the website card on the
// Overview (components/local/overview/WebsiteData.tsx), with Node's own test runner and jiti, so no test
// dependency is needed. From frontend/:
//
//   npm test -- components/local/add/__tests__
//
// `@/…` resolves to frontend/, as in tsconfig. Nothing here reaches the network.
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
