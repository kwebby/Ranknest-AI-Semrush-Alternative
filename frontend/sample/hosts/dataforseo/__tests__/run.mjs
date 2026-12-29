// Tests of the made-up DataForSEO (sample/hosts/dataforseo.ts), read with the app's own code. From frontend/: npm test -- sample/hosts/dataforseo
import { runFiles } from "../../../__tests__/run-files.mjs";

await runFiles(import.meta.url, { first: "../../ai/__tests__/setup.ts" });
