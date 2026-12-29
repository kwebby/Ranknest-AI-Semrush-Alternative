// Brand Performance's tests (see components/airesponses/__tests__/runner.mjs). From frontend/:
//
//   node components/brandperf/__tests__/run.mjs           every *.test.ts here
//   node components/brandperf/__tests__/run.mjs spend     only files whose name contains "spend"
import { run } from "../../airesponses/__tests__/runner.mjs";
await run("brandperf", {
  "@/lib/history/store": "history.ts",
  "@/lib/gsc/service": "sites.ts",
  "next/headers": "headers.ts",
  // Only lib/geo/brandperf-*.ts import these by these names. "@/lib/geo/brandperf" is the real analysis.
  "./brandperf": "analysis.ts",
  "./brandperf-saved": "saved.ts",
  "@/lib/geo/brandperf-saved": "saved.ts",
});
