// The made-up DataForSEO's LLM Mentions database: the current endpoints the Site Audit's AI Visibility
// scopes call (target_metrics, multi_target_metrics, top_mentioned_pages/_domains and their Lite paths,
// search_mentions with url targets), the checks DataForSEO makes on a target, what each costs, and the
// audit's own runner against all of it. The legacy names keep answering.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { calls, missed } from "../../ai/__tests__/setup";
import { dfsLiveTask } from "@/lib/dataforseo/client";
import { llmMentionsCallCeiling } from "@/lib/dataforseo/prices";
import { sendLive } from "@/lib/audit/mentions/live";
import { MENTIONS_PATH, planAiScopes } from "@/lib/audit/mentions/plan";
import { parseMultiTargetMetrics, parseSearchMentions, parseTargetMetrics, parseTopPages } from "@/lib/audit/mentions/parse";
import { fullSiteCall, pagePromptsCall, summaryCall, urlBatchCalls } from "@/lib/audit/mentions/requests";
import { runAiScopes } from "@/lib/audit/mentions/run";
import { normalizeAiScopes } from "@/lib/audit/config";
import { aiVisibility, readPromptList } from "@/lib/audit/vitals";

const US = { locationName: "United States", languageCode: "en", chatGpt: true };
const DE = { locationName: "Germany", languageCode: "de", chatGpt: false };
type R = Record<string, unknown>;
const live = (path: string, payload: R) => dfsLiveTask<R>(path, payload);

/** The site's own cited pages, found through the full-site call. */
async function ownCited(): Promise<string[]> {
  const c = fullSiteCall("example.com", US, 100, false);
  const t = await live(c.path, c.payload);
  return parseTopPages(t.result[0], "example.com").pages.map((p) => p.url);
}

describe("the current LLM Mentions endpoints", () => {
  it("target_metrics merges every answer citing the site, both platforms when none is named, and bills one row", async () => {
    const c = summaryCall("example.com", US, false);
    const t = await live(c.path, c.payload);
    assert.equal(t.statusCode, 20000);
    assert.equal(t.cost, llmMentionsCallCeiling(1));
    const r = t.result[0];
    assert.deepEqual([r.items_count, Array.isArray(r.items)], [0, true]);
    const m = parseTargetMetrics(r);
    assert.ok(m.mentions > 0 && m.volume > 0);
    assert.deepEqual(m.platforms.map((p) => p.platform).sort(), ["chat_gpt", "google"]);
    assert.equal(m.platforms.reduce((n, p) => n + p.mentions, 0), m.mentions);
    // Google only, when it's named; and only Google in another market.
    const g = parseTargetMetrics((await live(c.path, { ...c.payload, platform: "google" })).result[0]);
    assert.deepEqual(g.platforms.map((p) => p.platform), ["google"]);
    const de = summaryCall("example.com", DE, false);
    assert.equal(de.payload.platform, "google");
    assert.equal((await live(de.path, de.payload)).statusCode, 20000);
  });

  it("ChatGPT outside the United States / English is refused, as DataForSEO does", async () => {
    const t = await live(MENTIONS_PATH.targetMetrics, { target: [{ domain: "example.com" }], platform: "chat_gpt", location_name: "Germany", language_code: "de" });
    assert.equal(t.statusCode, 40501);
  });

  it("top_mentioned_pages lists every site's pages in the matching answers, billed per row", async () => {
    const c = fullSiteCall("example.com", US, 100, false);
    const t = await live(c.path, c.payload);
    const r = t.result[0];
    const items = r.items as R[];
    assert.ok(items.length > 3 && typeof items[0].page === "string");
    assert.equal(t.cost, Math.round((0.1 + 0.001 * items.length) * 1e6) / 1e6);
    const parsed = parseTopPages(r, "example.com");
    assert.ok(parsed.pages.length >= 1, "the site's own pages");
    assert.ok(parsed.other >= 1, "and other sites' rows, billed too");
    assert.ok(parsed.pages.every((p) => new URL(p.url).hostname === "example.com"));
    // Sorted by total mentions, and the limit holds.
    const counts = items.map((i) => (i.total as R).mentions as number);
    assert.deepEqual(counts, [...counts].sort((a, b) => b - a));
    const small = await live(c.path, { ...c.payload, limit: 2 });
    assert.equal((small.result[0].items as R[]).length, 2);
    // What ChatGPT read: only ChatGPT's answers have that.
    const read = fullSiteCall("example.com", US, 100, true);
    const rt = await live(read.path, read.payload);
    assert.ok(rt.statusCode === 20000 || rt.statusCode === 40102);
  });

  it("top_mentioned_domains names the domains, and the Lite paths answer flat rows at the same price", async () => {
    const c = fullSiteCall("example.com", US, 100, false);
    const d = await live(`${MENTIONS_PATH.topPages.replace("top_mentioned_pages", "top_mentioned_domains")}`, c.payload);
    const doms = (d.result[0].items as R[]).map((i) => i.domain);
    assert.ok(doms.includes("example.com"));
    const lite = await live(MENTIONS_PATH.topPages.replace("top_mentioned_pages", "top_mentioned_pages_lite"), c.payload);
    const row = (lite.result[0].items as R[])[0];
    assert.equal(lite.result[0].aggregated_metrics, null);
    assert.ok(typeof row.page === "string" && typeof (row.metrics as R).mentions === "number" && typeof row.platform === "string");
    const tl = await live(MENTIONS_PATH.targetMetrics.replace("target_metrics", "target_metrics_lite"), summaryCall("example.com", US, false).payload);
    assert.equal(tl.cost, llmMentionsCallCeiling(1));
    assert.ok(parseTargetMetrics(tl.result[0]).mentions > 0);
  });

  it("multi_target_metrics answers one set per key, and checks the sets", async () => {
    const pages = await ownCited();
    const urls = [...pages.slice(0, 3), "https://example.com/never-cited-page"];
    const [c] = urlBatchCalls("exactPages", urls, US, false);
    assert.equal(c.path, MENTIONS_PATH.multiTargetMetrics);
    const t = await live(c.path, c.payload);
    assert.equal(t.statusCode, 20000);
    assert.equal(t.cost, Math.round((0.1 + 0.001 * urls.length) * 1e6) / 1e6);
    const got = parseMultiTargetMetrics(t.result[0]);
    assert.equal(got.size, urls.length);
    assert.ok(got.get("s1")!.mentions > 0, "a cited page");
    assert.equal(got.get(`s${urls.length}`)!.mentions, 0, "a page nobody cites");
    // 1 set, or 11: refused.
    assert.equal((await live(c.path, { ...c.payload, targets: (c.payload.targets as unknown[]).slice(0, 1) })).statusCode, 40501);
    assert.equal((await live(c.path, { ...c.payload, targets: Array.from({ length: 11 }, (_, i) => ({ key: `k${i}`, target: [{ domain: "example.com" }] })) })).statusCode, 40501);
  });

  it("url targets: a folder with its subpaths counts at least its pages; a page alone counts itself", async () => {
    const pages = await ownCited();
    const folder = new URL(pages[0]).pathname.split("/").filter(Boolean)[0];
    const [sec] = urlBatchCalls("sections", [`https://example.com/${folder}/`], US, false);
    assert.equal(sec.path, MENTIONS_PATH.targetMetrics);
    const inFolder = parseTargetMetrics((await live(sec.path, sec.payload)).result[0]).mentions;
    const [one] = urlBatchCalls("exactPages", [pages[0]], US, false);
    const alone = parseTargetMetrics((await live(one.path, one.payload)).result[0]).mentions;
    assert.ok(alone > 0 && inFolder >= alone, `${inFolder} ≥ ${alone}`);
    // Without subpaths, the folder's address is only its own page.
    const exactFolder = parseTargetMetrics((await live(sec.path, { ...sec.payload, target: [{ url: `https://example.com/${folder}/`, include_subpaths: false }] })).result[0]).mentions;
    assert.ok(exactFolder <= inFolder);
  });

  it("checks url targets as the docs describe them", async () => {
    const bad = async (entity: R) => (await live(MENTIONS_PATH.targetMetrics, { target: [entity], location_name: "United States", language_code: "en" })).statusCode;
    assert.equal(await bad({ url: "example.com/blog/" }), 40501, "not absolute");
    assert.equal(await bad({ url: "https://example.com/blog/?a=1", include_subpaths: true }), 40501, "a query with subpaths");
    assert.equal(await bad({ url: "https://example.com/", search_scope: ["answer"] }), 40501, "no answer scope for urls");
    assert.equal(await bad({ domain: "https://example.com" }), 40501, "a domain with its scheme");
    assert.equal(await bad({ url: "https://example.com/a", search_filter: "exclude" }), 40501, "nothing included");
    assert.equal(await bad({ url: "https://example.com/?a=1" }), 20000, "a query is fine for one page");
  });

  it("search_mentions finds the prompts behind one page, with the page's place in the sources", async () => {
    const [page] = await ownCited();
    const c = pagePromptsCall(page, US, 20);
    const t = await live(c.path, c.payload);
    assert.equal(t.statusCode, 20000);
    const got = parseSearchMentions(t.result[0], page);
    assert.ok(got.prompts.length > 0);
    assert.ok(got.prompts.every((p) => p.rank !== null && p.rank >= 1), "every answer cites the page");
    assert.ok(got.prompts.some((p) => p.answer.length > 20));
    assert.equal(t.cost, Math.round((0.1 + 0.001 * got.prompts.length) * 1e6) / 1e6);
  });

  it("keeps the legacy names answering, and the audit's prompt list reads the current one", async () => {
    for (const name of ["search", "aggregated_metrics", "top_pages", "top_domains"]) {
      const t = await live(`/ai_optimization/llm_mentions/${name}/live`, { target: [{ domain: "example.com" }], platform: "google", location_name: "United States", language_code: "en" });
      assert.equal(t.statusCode, 20000, name);
    }
    const list = await aiVisibility("example.com");
    assert.ok(list.mentions.length > 0 && list.mentions.some((m) => m.position !== null && m.url.includes("example.com")));
    assert.ok(list.mentions.some((m) => m.platform === "ChatGPT") && list.mentions.some((m) => m.platform === "AI Overview"), "both platforms in the United States");
    assert.ok((list.cost ?? 0) > 0.1);
    assert.ok(calls.some((c) => c.url.endsWith("/llm_mentions/search_mentions/live")));
  });
});

describe("the audit's AI Visibility scopes against the made-up DataForSEO", () => {
  it("runs every scope within the approval, and the real costs add up to what was spent", async () => {
    const before = calls.length;
    const cfg = normalizeAiScopes({ summary: true, fullSite: true, fullSiteLimit: 100, sections: true, sectionCount: 3, exactPages: true, exactLimit: 10, pagePrompts: true, pagePromptPages: 2, pagePromptLimit: 10, promptList: true, readNotCited: true });
    const plan = planAiScopes(cfg);
    const cited = await ownCited();
    const crawl = [...new Set([...cited, "https://example.com/", "https://example.com/about"])].map((url) => ({ url, statusCode: 200, indexable: true }));
    const out = await runAiScopes({ domain: "example.com", config: cfg, approved: plan.total, pages: crawl, gsc: null, send: sendLive, readPromptList });
    const r = out.result;
    for (const id of ["summary", "fullSite", "sections", "exactPages", "pagePrompts", "promptList"] as const) assert.equal(r.scopes[id]?.state, "ran", `${id}: ${r.scopes[id]?.error ?? r.scopes[id]?.note ?? ""}`);
    assert.ok(r.spent > 0 && r.spent <= plan.total, `${r.spent} ≤ ${plan.total}`);
    const charged = Object.values(r.scopes).reduce((n, s) => n + (s?.cost ?? 0), 0);
    assert.equal(Math.round(charged * 1e6) / 1e6, r.spent);
    assert.ok(r.summary && r.summary.mentions > 0 && r.summary.read !== null);
    assert.ok(r.pages.length > 0 && r.pages[0].mentions > 0);
    assert.ok(r.sections.length > 0);
    assert.ok(r.prompts.length > 0 && r.prompts[0].prompts.length > 0);
    assert.ok(Array.isArray(r.readNotCited));
    assert.ok(out.promptList && out.promptList.mentions.length > 0);
    // Each call went to a current endpoint.
    const paths = calls.slice(before).map((c) => new URL(c.url).pathname);
    assert.ok(paths.every((p) => /\/llm_mentions\/(search_mentions|target_metrics|multi_target_metrics|top_mentioned_pages)\/live$/.test(p)), paths.join(" "));
    assert.deepEqual(missed(), []);
  });
});
