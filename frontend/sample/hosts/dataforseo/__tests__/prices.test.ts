// What the made-up DataForSEO charges, row by row, against the prices the app shows before it asks.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "../../ai/__tests__/setup";
import { dfsLiveTask } from "@/lib/dataforseo/client";
import { llmMentionsCallCeiling, llmMentionsCountPrice, rankHistoryPrice } from "@/lib/dataforseo/prices";
import { AIVIS_REPORT_CALLS, aiVisComparePrice, aiVisReportPrice } from "@/lib/geo/aivis-price";

type R = Record<string, unknown>;
const US = { location_name: "United States", language_code: "en" };
const near = (a: number | null, b: number, why: string) => assert.ok(a !== null && Math.abs(a - b) < 1e-9, `${why}: ${a}, not ${b}`);
const rowsOf = (t: { result: R[] }): number => ((t.result[0]?.items ?? []) as unknown[]).length;

describe("one price list, for the estimate and for what is charged", () => {
  it("a site's history in Google costs $0.12 and $0.0012 a month", async () => {
    const t = await dfsLiveTask<R>("/dataforseo_labs/google/historical_rank_overview/live", { target: "example.com", ...US });
    assert.equal(rowsOf(t), 24);
    near(t.cost, 0.12 + 24 * 0.0012, "24 months");
    near(rankHistoryPrice(24), 0.1488, "the estimate");
  });

  it("AI mention totals and top lists are one row each, whatever they return", async () => {
    const target = [{ keyword: "example" }], names = ["example", "tentco"];
    for (const [path, payload] of [
      ["aggregated_metrics", { target }],
      ["top_domains", { target, items_list_limit: 10 }],
      ["top_pages", { target, items_list_limit: 10 }],
      ["cross_aggregated_metrics", { targets: names.map((n) => ({ aggregation_key: n, target: [{ keyword: n }] })) }],
    ] as [string, R][]) {
      const t = await dfsLiveTask<R>(`/ai_optimization/llm_mentions/${path}/live`, { ...payload, platform: "google", ...US });
      assert.equal(t.statusCode, 20000, path);
      near(t.cost, 0.101, path);
    }
    assert.deepEqual([llmMentionsCountPrice(), aiVisComparePrice()], [0.101, 0.101]);
  });

  it("a backlinks summary is one row, a history one row a date", async () => {
    const one = await dfsLiveTask<R>("/backlinks/summary/live", { target: "example.com" });
    near(one.cost, 0.02003, "summary");
    for (const path of ["timeseries_summary", "timeseries_new_lost_summary"]) {
      const t = await dfsLiveTask<R>(`/backlinks/${path}/live`, { target: "example.com", group_range: "month" });
      assert.ok(rowsOf(t) > 1, path);
      near(t.cost, 0.02 + 0.00003 * rowsOf(t), path);
    }
  });

  it("the AI mentions report adds up its sixteen calls and the search volume", () => {
    const { low, high } = aiVisReportPrice();
    assert.equal(AIVIS_REPORT_CALLS, 16);
    near(low, 6 * 0.1 + 10 * 0.101 + 0.0202, "nobody names you");
    near(high, 2 * (llmMentionsCallCeiling(100) + 2 * llmMentionsCallCeiling(50)) + 10 * 0.101 + 0.0202, "every search full");
  });
});
