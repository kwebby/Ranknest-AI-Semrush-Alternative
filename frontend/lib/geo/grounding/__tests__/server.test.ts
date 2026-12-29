// The Grounding read side against a REAL PGlite in a scratch folder: the newest check per keyword ×
// platform across the set's runs (a second "next batch" run must not hide the first), the
// on-demand answers, and one row's detail. Facts come from DataForSEO's documented ChatGPT
// scraper sample (made up, in DataForSEO's shape) through the real parser.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { madeUp, openDb } from "./setup";

await openDb();
const store = await import("../../visibility/store");
const parse = await import("../../visibility/parse");
const { stateOf } = await import("../../visibility/report");
const { saveFanoutAnswer } = await import("../../fanout/store");
const { groundingData, groundingDetail, bestPagesOf } = await import("../server");
import type { VisKeyword } from "../../visibility/types";

const kw = (keyword: string, impressions: number): VisKeyword => ({ key: keyword, keyword, sources: ["gsc"], branded: false, lang: null, impressions, clicks: 1, position: 4, checkedImpressions: null, volume: null, rank: null, url: null, aioCited: null });

async function run(setId: string, checks: { platform: "chatgpt" | "gemini"; key: string; facts: ReturnType<typeof parse.parseChatGpt> }[]) {
  const id = await store.createRun({
    setId,
    scope: "openalmanac.example",
    target: "openalmanac.example",
    brand: "openalmanac",
    queue: "standard",
    platforms: ["chatgpt", "gemini"],
    locationName: "United States",
    languageCode: "en",
    kind: "all",
    keywordCount: checks.length,
    estimate: 0,
    models: {},
    checks: checks.map((c) => ({ platform: c.platform, key: c.key, status: "pending" as const })),
  });
  for (const c of checks) await store.saveResult(id, c.platform, c.key, c.facts, stateOf(c.facts));
  await store.setRunStatus(id, "done", { finished: true });
  return id;
}

describe("grounding rows from the stored checks and answers", () => {
  it("reads every batch's newest check, the pool state, and an on-demand answer", async () => {
    const set = await store.ensureSet({ scope: "openalmanac.example", target: "openalmanac.example", own: true, brand: "openalmanac" });
    await store.saveKeywords(set.id, [kw("pour over coffee", 500), kw("relativity", 80), kw("nobel prize", 20)]);
    const who = parse.whoOf("openalmanac.example", "openalmanac");
    const sample = madeUp("vis:chatgpt-scraper-task-get-advanced");
    const read = parse.parseChatGpt(sample, who);
    const { g: _old, ...before } = read;
    // The same answer, but ChatGPT read other pages than yours.
    const otherPool = structuredClone(sample) as { tasks: { result: Record<string, unknown>[] }[] };
    otherPool.tasks[0].result[0].search_results = [{ type: "chatgpt_search_result", url: "https://www.ferndesk.example/x", domain: "www.ferndesk.example" }];
    // Batch 1: "pour over coffee" (checked before the pool was kept), "relativity" on Gemini.
    await run(set.id, [
      { platform: "chatgpt", key: "pour over coffee", facts: before as typeof read },
      { platform: "gemini", key: "relativity", facts: parse.parseGemini(madeUp("vis:gemini-scraper-task-get-advanced"), who) },
    ]);
    // Batch 2 (the next keywords, and a re-check of "pour over coffee" with the pool kept).
    await new Promise((r) => setTimeout(r, 15));
    await run(set.id, [
      { platform: "chatgpt", key: "pour over coffee", facts: read },
      { platform: "chatgpt", key: "nobel prize", facts: parse.parseChatGpt(otherPool, who) },
    ]);
    await saveFanoutAnswer({
      id: "ans-1",
      scope: "openalmanac.example",
      keyword: "Relativity",
      engine: "claude",
      model: "claude-haiku",
      text: "Relativity is two theories by Einstein. More text.",
      fanOut: ["what is relativity"],
      citations: [{ url: "https://en.wikipedia.org/wiki/Relativity", domain: "en.wikipedia.org", title: "Relativity", start: 0, end: 39 }],
      pool: [],
      brand: { cited: false, mentioned: false, position: null },
      predicted: false,
      cost: 0.02,
      createdAt: new Date(Date.now() + 60_000).toISOString(),
    });

    const data = await groundingData({ scope: "openalmanac.example", target: "openalmanac.example", set });
    const byId = new Map(data.rows.map((r) => [r.id, r]));
    // The re-check (batch 2) wins over batch 1, and batch 1's other keyword is still there.
    assert.equal(byId.get("chatgpt:pour over coffee")?.state, "retrieved");
    assert.equal(byId.get("chatgpt:pour over coffee")?.impressions, 500);
    assert.equal(byId.get("gemini:relativity")?.state, "unknown");
    assert.equal(byId.get("chatgpt:nobel prize")?.state, "not_retrieved");
    const claude = byId.get("claude:relativity");
    assert.equal(claude?.source, "answer");
    assert.equal(claude?.state, "unknown");
    assert.equal(claude?.why, "no_pool");
    assert.equal(bestPagesOf(data.checks, data.keywords).get("pour over coffee"), "https://www.openalmanac.example/biography/water-temperature-for-light-roasts");
  });

  it("the detail: pool vs cited with you highlighted, the answer's cited sentence, no Knowledge Base", async () => {
    const set = await store.getSet("openalmanac.example", "openalmanac.example");
    const d = await groundingDetail({ scope: "openalmanac.example", target: "openalmanac.example", property: "sc-domain:openalmanac.example", set, id: "chatgpt:pour over coffee" });
    assert.ok(d);
    assert.equal(d!.poolKnown, true);
    assert.deepEqual(d!.pool.filter((p) => p.you).map((p) => [p.domain, p.position]), [["openalmanac.example", null]]);
    assert.equal(d!.pool[0].position, 1);
    assert.deepEqual(d!.fanOut, ["pour over coffee history"]);
    assert.equal(d!.passages, null);
    assert.equal(d!.topCompetitor?.d, "en.wikipedia.org");

    const c = await groundingDetail({ scope: "openalmanac.example", target: "openalmanac.example", property: null, set, id: "claude:relativity" });
    assert.equal(c!.answers.length, 1);
    const seg = c!.answers[0].segments.find((s) => s.cited.length);
    assert.equal(seg?.text, "Relativity is two theories by Einstein.");
    assert.equal(c!.poolKnown, false);

    assert.equal(await groundingDetail({ scope: "openalmanac.example", target: "openalmanac.example", property: null, set, id: "nope:x" }), null);
  });
});
