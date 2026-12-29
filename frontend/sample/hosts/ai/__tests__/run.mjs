// Tests of the made-up AI (sample/hosts/ai.ts), read with the app's own code. From frontend/: npm test -- sample/hosts/ai
import { runFiles } from "../../../__tests__/run-files.mjs";

await runFiles(import.meta.url, { first: "./setup.ts" });
