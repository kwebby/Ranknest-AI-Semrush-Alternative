// Prompt Research's tests (see components/airesponses/__tests__/runner.mjs). From frontend/:
//
//   node components/prompts/__tests__/run.mjs           every *.test.ts here
//   node components/prompts/__tests__/run.mjs spend     only files whose name contains "spend"
import { run } from "../../airesponses/__tests__/runner.mjs";
await run("prompts");
