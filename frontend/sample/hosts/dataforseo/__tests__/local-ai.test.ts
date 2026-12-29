// Local questions to the made-up AI assistants (ChatGPT and Gemini scrapers, Google AI Mode, LLM Responses) and
// the local businesses' sites in Labs (ranked keywords, keyword gaps, suggestions). Every other question and site
// must get exactly what it got before.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { missed } from "../../ai/__tests__/setup";
import { dfsLiveTask } from "@/lib/dataforseo/client";
import { scraped, llmResponse } from "../assistants";
import { labs } from "../labs";
import { aiMode } from "../serp";
import { rankedKeywords } from "../sites";
import { localRanked } from "../local-labs";
import { businesses, categoryById, cityById } from "../local-world";
import { LOCAL } from "../../../search";

type R = Record<string, unknown>;
const US = { location: "United States", language: "en" };
const live = (path: string, payload: R) => dfsLiveTask<R>(path, payload);
const austin = cityById("austin")!, dentists = businesses(austin, categoryById("dentist")!), names = dentists.map((b) => b.name);
const bright = dentists.find((b) => b.name === "Bright Smile Dental")!;
/** The world's dentists an answer names, in the order it names them. */
const named = (text: string): string[] => {
  const found: { n: string; at: number }[] = [];
  for (const n of [...names].sort((a, b) => b.length - a.length)) {
    const at = text.indexOf(n);
    if (at >= 0 && !found.some((f) => at < f.at + f.n.length && f.at < at + n.length)) found.push({ n, at });
  }
  return found.sort((a, b) => a.at - b.at).map((x) => x.n);
};
/** A reply without the moment it was made, which can tick over between two calls. */
const plain = (v: unknown) => JSON.parse(JSON.stringify(v, (k, x) => (k === "datetime" ? undefined : x)));

async function ask(engine: string, prompt: string): Promise<{ text: string; result: R }> {
  if (engine === "chatgpt" || engine === "gemini") {
    const t = await live(`/ai_optimization/${engine === "chatgpt" ? "chat_gpt" : "gemini"}/llm_scraper/live/advanced`, { keyword: prompt, location_name: "United States", language_code: "en", ...(engine === "chatgpt" ? { force_web_search: true } : {}) });
    assert.equal(t.statusCode, 20000, t.statusMessage);
    return { text: String(t.result[0].markdown), result: t.result[0] };
  }
  if (engine === "ai_mode") {
    const t = await live("/serp/google/ai_mode/live/advanced", { keyword: prompt, location_coordinate: `${bright.lat},${bright.lng},12z`, language_code: "en" });
    assert.equal(t.statusCode, 20000, t.statusMessage);
    return { text: String(((t.result[0].items as R[])[0]).markdown), result: t.result[0] };
  }
  const t = await live(`/ai_optimization/${engine}/llm_responses/live`, { user_prompt: prompt, model_name: engine === "claude" ? "claude-haiku-4-5" : "sonar", web_search: true, web_search_country_iso_code: "US", web_search_city: "Austin" });
  assert.equal(t.statusCode, 20000, t.statusMessage);
  const message = (t.result[0].items as { type: string; sections: { text: string }[] }[]).find((i) => i.type === "message")!;
  return { text: message.sections.map((s) => s.text).join("\n"), result: t.result[0] };
}

describe("local questions to AI assistants", () => {
  it("recommends 3–6 of the town's businesses by name, with sources, on every engine", async () => {
    const orders: string[][] = [];
    for (const engine of ["chatgpt", "gemini", "ai_mode", "perplexity", "claude"]) {
      const { text, result } = await ask(engine, engine === "ai_mode" || engine === "perplexity" || engine === "claude" ? "who is the best dentist near me" : "best dentist in austin");
      const order = named(text);
      assert.ok(order.length >= 3 && order.length <= 6, `${engine}: ${order.join(", ")}`);
      orders.push(order);
      const urls = JSON.stringify(result);
      assert.ok(/townlist\.example|fairtraders\.example|carecompare\.example/.test(urls), `${engine} cites a directory`);
      assert.ok(dentists.some((b) => b.domain && urls.includes(b.domain)), `${engine} cites a business's own site`);
    }
    assert.ok(new Set(orders.map((o) => o.join("|"))).size >= 3, "each engine orders them its own way");
    assert.ok(orders.every((o, i) => i === 0 || o.some((n) => orders[0].includes(n))), "but they mostly agree");
  });

  it("gives ChatGPT's places block and brand entities", async () => {
    const { result } = await ask("chatgpt", "best dentist in austin");
    const block = (result.items as R[]).find((i) => i.type === "chat_gpt_local_businesses") as { items: { title: string; address: string; rating: { value: number }; url: string | null }[] };
    assert.ok(block && block.items.length >= 3 && block.items.every((i) => names.includes(i.title) && i.address.includes("Austin, TX") && i.rating.value >= 3));
    assert.deepEqual((result.item_types as string[]).sort(), ["chat_gpt_local_businesses", "chat_gpt_text"]);
    assert.deepEqual((result.brand_entities as { title: string }[]).map((b) => b.title), block.items.map((i) => i.title));
  });

  it("mentions Bright Smile Dental for some questions and engines, not all", async () => {
    let yes = 0, all = 0;
    for (const prompt of ["best dentist in austin", "top rated dentist in austin", "affordable dentist in austin", "which dentist in austin has the best reviews", "best dentist in hyde park austin"]) {
      for (const engine of ["chatgpt", "gemini"]) { all += 1; if ((await ask(engine, prompt)).text.includes("Bright Smile Dental")) yes += 1; }
    }
    assert.ok(yes >= 2 && yes < all, `${yes} of ${all}`);
  });

  it("reads the town from Gemini's and AI Mode's coordinates, and checks AI Mode's zoom", async () => {
    const g = await live("/ai_optimization/gemini/llm_scraper/live/advanced", { keyword: "plumber near me", location_name: "United States", location_coordinate: "30.2672,-97.7431", language_code: "en" });
    const plumbers = businesses(austin, categoryById("plumber")!).map((b) => b.name);
    assert.ok(plumbers.filter((n) => String(g.result[0].markdown).includes(n)).length >= 3);
    const london = await live("/serp/google/ai_mode/live/advanced", { keyword: "best coffee shop near me", location_coordinate: "51.5136,-0.1365,13z", language_code: "en" });
    const cafes = businesses(cityById("london")!, categoryById("coffee")!).map((b) => b.name), md = String(((london.result[0].items as R[])[0]).markdown);
    assert.ok(cafes.filter((n) => md.includes(n)).length >= 3 && london.result[0].location_code === 2826);
    assert.equal((await live("/serp/google/ai_mode/live/advanced", { keyword: "best dentist near me", location_coordinate: "30.26,-97.74,20z", language_code: "en" })).statusCode, 40501);
  });

  it("answers every other question exactly as before", async () => {
    const market = US;
    for (const prompt of ["best camping stove", "how to waterproof a tent", "best camping stove near me", "how often should I see a dentist"]) {
      const data = { keyword: prompt, location_name: "United States", language_code: "en" };
      assert.deepEqual(plain((await live("/ai_optimization/chat_gpt/llm_scraper/live/advanced", data)).result), plain(scraped("chat_gpt", data, market).result), prompt);
      assert.deepEqual(plain((await live("/ai_optimization/gemini/llm_scraper/live/advanced", data)).result), plain(scraped("gemini", data, market).result), prompt);
      assert.deepEqual(plain((await live("/serp/google/ai_mode/live/advanced", data)).result), plain([aiMode(prompt, market)]), prompt);
      const answer = { user_prompt: prompt, model_name: "sonar", web_search: true, web_search_city: "Austin", web_search_country_iso_code: "US" };
      assert.deepEqual(plain((await live("/ai_optimization/perplexity/llm_responses/live", answer)).result), plain(llmResponse("perplexity", answer).result), prompt);
      const reply = JSON.stringify((await live("/ai_optimization/chat_gpt/llm_scraper/live/advanced", data)).result);
      assert.ok(!names.some((n) => reply.includes(n)), "no local businesses");
    }
  });
});

describe("local businesses' sites in Labs", () => {
  const competitor = dentists.find((b) => b.domain && b.cid !== bright.cid && b.area.name !== bright.area.name)!;
  it("ranks a business's site for local searches", async () => {
    const t = await live("/dataforseo_labs/google/ranked_keywords/live", { target: bright.domain, location_name: "United States", language_code: "en", limit: 1000 });
    const rows = (t.result[0].items as { keyword_data: { keyword: string; keyword_info: { search_volume: number } }; ranked_serp_element: { serp_item: { rank_group: number; domain: string; url: string } } }[]);
    const at = (k: string) => rows.find((r) => r.keyword_data.keyword === k)?.ranked_serp_element.serp_item.rank_group;
    assert.equal(at("bright smile dental"), 1);
    assert.ok(rows.length >= 10 && rows.every((r) => r.ranked_serp_element.serp_item.domain === bright.domain && r.keyword_data.keyword_info.search_volume >= 10 && r.keyword_data.keyword_info.search_volume <= 2_000_000));
    assert.ok(rows.some((r) => /austin/.test(r.keyword_data.keyword)) && rows.some((r) => /near me/.test(r.keyword_data.keyword)));
    const volume = (k: string) => rows.find((r) => r.keyword_data.keyword === k)?.keyword_data.keyword_info.search_volume;
    if (volume("dentist austin") && volume("dentist near me")) assert.ok(volume("dentist near me")! > volume("dentist austin")! * 20);
  });

  it("finds real-looking keyword gaps between two dentists", async () => {
    const gap = await live("/dataforseo_labs/google/domain_intersection/live", { target1: competitor.domain, target2: bright.domain, intersections: false, location_name: "United States", language_code: "en", limit: 100 });
    const shared = await live("/dataforseo_labs/google/domain_intersection/live", { target1: competitor.domain, target2: bright.domain, intersections: true, location_name: "United States", language_code: "en", limit: 100 });
    const words = (t: { result: R[] }) => ((t.result[0]?.items ?? []) as { keyword_data: { keyword: string } }[]).map((i) => i.keyword_data.keyword);
    const mine = new Set(localRanked(bright.domain!, US)!.map((r) => r.keyword));
    assert.ok(words(gap).length >= 5, `gaps: ${words(gap).join(", ")}`);
    assert.ok(words(gap).every((k) => !mine.has(k)) && words(gap).some((k) => / near me$| austin$/.test(k)), words(gap).join(", "));
    assert.ok(words(shared).length >= 1 && words(shared).every((k) => mine.has(k)), words(shared).join(", "));
  });

  it("suggests local searches for a local seed", async () => {
    const t = await live("/dataforseo_labs/google/keyword_suggestions/live", { keyword: "dentist austin", location_name: "United States", language_code: "en", limit: 100 });
    const list = (t.result[0].items as { keyword: string }[]).map((i) => i.keyword);
    assert.ok(list.length >= 15 && list.every((k) => k.includes("dentist austin")) && list.includes("emergency dentist austin"));
  });

  it("leaves every other site and seed as it was", () => {
    // shop.example.com: one of the user's own sites (read from its Search Console, like example.com), with no store.
    for (const [what, data] of [["ranked_keywords", { target: "shop.example.com", limit: 50 }], ["domain_intersection", { target1: "trailreview.example", target2: "example.com", intersections: false }], ["keyword_suggestions", { keyword: "ultralight backpack" }], ["keyword_suggestions", { keyword: "how to bake sourdough bread" }], ["keyword_suggestions", { keyword: "dentist" }], ["competitors_domain", { target: "example.com" }]] as [string, R][]) {
      const got = labs(["google", what], { location_name: "United States", language_code: "en", ...data }, US);
      assert.ok(got && got.code === 20000, what);
      assert.ok(!JSON.stringify(got).includes(" austin"), `${what} has no local searches`);
    }
    assert.equal(rankedKeywords("example.com", US).length, ((labs(["google", "ranked_keywords"], { target: "example.com", limit: 1000 }, US)!.result![0] as R).total_count));
    // example.com has a store in Austin (local-world.ts), and its own Search Console has that store's searches
    // (sample/search.ts LOCAL). Labs shows those as Search Console has them, and the local branch adds none.
    const own = rankedKeywords("example.com", US).map((r) => r.keyword), store = new Set(LOCAL.map(([q]) => q));
    const local = own.filter((k) => / austin\b| near me\b/.test(k));
    assert.ok(local.length >= 5 && local.every((k) => store.has(k)), local.join(", "));
  });
});

describe("nothing else", () => {
  it("answered every request the app made", () => assert.deepEqual(missed(), []));
});
