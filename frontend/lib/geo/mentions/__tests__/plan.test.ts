// The card and the server read one plan: its price is exact, ChatGPT is left out of any other market, and
// the add-ons say they are estimates. Pure.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BRANDS_MAY_BE_EMPTY, BRANDS_ROWS, SEARCH_PATH, TWO_SEARCHES_WHY, domainRows, historyMonths, planMentions, resolveMarket } from "../plan";

const NOW = new Date("2026-10-30T12:00:00Z");
const base = { domain: "https://www.harborlane.example/", brand: "HarborLane", rows: 100 as const, now: NOW };

describe("planMentions", () => {
  it("prices one platform: two searches + its rows", () => {
    const p = planMentions({ ...base, platforms: ["google"] });
    assert.equal(p.total, 0.3);
    assert.equal(p.requests, 2);
    assert.deepEqual(p.calls.map((c) => [c.path, c.search]), [[SEARCH_PATH, "domain"], [SEARCH_PATH, "brand"]]);
    assert.equal(p.domain, "harborlane.example", "no scheme, no www, as the docs ask");
  });

  it("asks for the domain and the brand apart, the brand excluding the domain, so no row is paid for twice", () => {
    const [domainCall, brandCall] = planMentions({ ...base, platforms: ["chat_gpt"] }).calls;
    assert.deepEqual(domainCall.payload.target, [{ domain: "harborlane.example", search_scope: ["sources"], include_subdomains: true, search_filter: "include" }], "only real citations are paid for");
    assert.deepEqual(brandCall.payload.target, [
      { keyword: "HarborLane", search_scope: ["answer"], search_filter: "include" },
      // Only a citation excludes: a row where the domain was only read still names the brand, and is wanted.
      { domain: "harborlane.example", search_scope: ["sources"], include_subdomains: true, search_filter: "exclude" },
    ]);
    for (const call of [domainCall, brandCall]) {
      assert.equal(call.payload.platform, "chat_gpt", "always named: omitted, both platforms come back");
      assert.deepEqual(call.payload.order_by, ["ai_search_volume,desc"]);
      assert.equal(call.payload.location_name, "United States");
      assert.equal(call.payload.language_code, "en");
    }
  });

  it("the scopes sent are values the docs list (read 2026-10-30), and the card says why two searches", () => {
    const DOMAIN_SCOPES = ["any", "sources", "search_results"];
    const KEYWORD_SCOPES = ["any", "question", "answer", "brand_entities", "fan_out_queries"];
    for (const platform of ["google", "chat_gpt"] as const) {
      for (const call of planMentions({ ...base, platforms: [platform] }).calls) {
        for (const entity of call.payload.target as { domain?: string; search_scope: string[] }[]) {
          for (const scope of entity.search_scope) assert.ok((entity.domain ? DOMAIN_SCOPES : KEYWORD_SCOPES).includes(scope), scope);
        }
      }
    }
    assert.match(TWO_SEARCHES_WHY, /only returns answers that have both/);
    assert.match(BRANDS_MAY_BE_EMPTY, /may come back empty/);
    const p = planMentions({ ...base, platforms: ["chat_gpt"], brands: true });
    assert.match(p.lines.find((l) => l.label === "Who is named with you")!.detail, /may come back empty/);
  });

  it("per platform at every row count, add-ons on top at the high end, marked estimates", () => {
    assert.equal(planMentions({ ...base, rows: 500, platforms: ["google", "chat_gpt"] }).total, 2 * (0.2 + 0.5));
    assert.equal(planMentions({ ...base, rows: 1000, platforms: ["google", "chat_gpt"] }).total, 2 * (0.2 + 1));
    const months = historyMonths(NOW);
    assert.equal(months, 15, "from August 2025 (the docs) to October 2026");
    const p = planMentions({ ...base, platforms: ["google", "chat_gpt"], brands: true, history: true });
    assert.equal(p.total, Math.round((2 * 0.3 + (0.1 + BRANDS_ROWS * 0.001) + 2 * (0.1 + months * 0.001)) * 1e6) / 1e6);
    assert.deepEqual(p.lines.map((l) => l.estimate), [false, false, true, true]);
    assert.equal(p.requests, 7);
  });

  it("another market: ChatGPT and its brands are left out, and it says so", () => {
    const p = planMentions({ ...base, platforms: ["google", "chat_gpt"], locationName: "Germany", languageCode: "de", brands: true, history: true });
    assert.deepEqual(p.platforms, ["google"]);
    assert.match(p.leftOut, /ChatGPT is left out/);
    assert.equal(p.brandsIncluded, false);
    assert.ok(p.calls.every((c) => c.platform === "google"));
    const none = planMentions({ ...base, platforms: ["chat_gpt"], locationName: "Germany", languageCode: "de" });
    assert.equal(none.calls.length, 0, "nothing to run: nothing to pay");
    assert.equal(none.total, 0);
    assert.match(planMentions({ ...base, platforms: ["chat_gpt"], locationName: "United States", languageCode: "es" }).leftOut, /United States \/ English/);
  });

  it("brands need ChatGPT: Google alone doesn't buy them", () => {
    const p = planMentions({ ...base, platforms: ["google"], brands: true });
    assert.equal(p.brandsIncluded, false);
    assert.equal(p.total, 0.3);
  });

  it("no worldwide on this endpoint: it asks the United States and says so", () => {
    assert.deepEqual(resolveMarket("Worldwide", "All languages"), { locationName: "United States", languageCode: "en", worldwide: true });
    const p = planMentions({ ...base, platforms: ["chat_gpt"], locationName: "Worldwide" });
    assert.equal(p.worldwide, true);
    assert.deepEqual(p.platforms, ["chat_gpt"]);
  });

  it("the add-ons are only on when asked for: the plain card is the searches alone", () => {
    assert.equal(planMentions({ ...base, platforms: ["google", "chat_gpt"] }).total, 0.6);
    assert.equal(planMentions({ ...base, platforms: ["google", "chat_gpt"] }).requests, 4);
  });

  it("control characters are out of the brand before it's priced or sent", () => {
    const p = planMentions({ ...base, brand: "Pro\u0000mpts\u0007 Love\n", platforms: ["google"] });
    assert.equal(p.brand, "Pro mpts Love");
    assert.ok(!JSON.stringify(p.calls).includes("\\u0000"));
    assert.equal(planMentions({ ...base, brand: "\u0000\u0001", platforms: ["google"] }).brand, "harborlane", "nothing left: the domain's name");
  });

  it("the domain search takes most of the rows and always leaves some for the brand", () => {
    assert.deepEqual([100, 500, 1000].map(domainRows), [75, 375, 750]);
  });
});

describe("rows is a number or plain digits", () => {
  it("refuses what Number() would have let through", async () => {
    const { planFromInput } = await import("../service");
    const base = { target: "kelmio.example", platforms: ["google"] as const };
    for (const rows of ["0x64", "1e2", " 100", "", null, undefined, true, 99]) {
      assert.throws(() => planFromInput({ ...base, platforms: ["google"], rows } as never), (e: Error & { code?: string }) => e.code === "bad_rows", String(rows));
    }
    assert.equal(planFromInput({ ...base, platforms: ["google"], rows: 100 } as never).rows, 100);
    assert.equal(planFromInput({ ...base, platforms: ["google"], rows: "500" } as never).rows, 500);
  });
});
