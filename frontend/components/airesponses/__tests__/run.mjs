// AI Responses' tests (see runner.mjs). From frontend/:
//
//   node components/airesponses/__tests__/run.mjs           every *.test.ts here
//   node components/airesponses/__tests__/run.mjs spend     only files whose name contains "spend"
//   node components/airesponses/__tests__/mutants.mjs       checks that this tool's, Prompt Research's and
//                                                           Brand Performance's tests fail without each protection
import { run } from "./runner.mjs";
await run("airesponses");
