// AI chat's cards say what a paid call costs, as the pages' own price questions do: keyword_research's
// DataForSEO card has its source's price (lib/keywords/price). indexation_diagnose's card, which names
// the AI call and its size, is checked in insight.test.ts. Same harness as the other tool tests; every
// card here is declined, so nothing runs.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ctxFor, reporter, setToolServiceOverrides } from "./harness";

const { runTool } = await import("../registry");

describe("the price on keyword_research's card", () => {
  const PRICES = [
    ["google", /^Two DataForSEO Labs calls .* DataForSEO Labs: keyword suggestions and question ideas, up to \$0\.168 \(\$0\.012 a call plus \$0\.00012 a keyword returned\)\.$/],
    ["bing", /DataForSEO Labs: related Bing keywords, up to \$0\.132 \(an estimate at the Google Labs list price\)\.$/],
    ["amazon", /DataForSEO Labs: related Amazon keywords, up to \$0\.132 \(an estimate at the Google Labs list price\)\.$/],
    ["ai", /The app has no list price for this call; your DataForSEO account shows what it cost\.$/],
  ] as const;
  for (const [source, price] of PRICES) {
    it(`${source}: the DataForSEO card says what it costs`, async () => {
      setToolServiceOverrides({ hasDataForSeoCredentials: async () => true, aiConfigured: async () => true });
      const { report, log } = reporter(false);
      await runTool("keyword_research", { seed: `price card ${source}`, source }, ctxFor({ report }));
      const card = log.confirms.find((c) => c.spend === "dataforseo");
      assert.ok(card, "a card was shown");
      assert.match(card.detail ?? "", price);
    });
  }
});
