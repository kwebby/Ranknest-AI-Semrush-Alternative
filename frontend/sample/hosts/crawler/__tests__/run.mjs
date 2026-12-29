// Tests of the made-up crawler (sample/hosts/crawler), read with the app's own code. From frontend/: npm test -- sample/hosts/crawler
import { runFiles } from "../../../__tests__/run-files.mjs";

await runFiles(import.meta.url, { first: "../../ai/__tests__/setup.ts" });
