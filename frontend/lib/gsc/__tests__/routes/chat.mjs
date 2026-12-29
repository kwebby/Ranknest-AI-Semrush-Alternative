// Runs the AI chat site tests (lib/ai/agent/__tests__/site.test.ts) as their own run.mjs does, but with
// SWAPS (../swap.mjs), for proof.test.ts.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { swapped } from "../swap.mjs";

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const tests = path.join(frontend, "lib/ai/agent/__tests__");
const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: true, fsCache: false, ...swapped(frontend) });
await jiti.import(path.join(tests, "setup.ts"));
await jiti.import(path.join(tests, "site.test.ts"));
