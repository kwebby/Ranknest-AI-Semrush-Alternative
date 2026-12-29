// Tests of demo mode itself. From frontend/: npm test -- sample/__tests__
import { runFiles } from "./run-files.mjs";

await runFiles(import.meta.url, { first: "./start.ts", without: ["folder", "guard", "normal-mode"] });
