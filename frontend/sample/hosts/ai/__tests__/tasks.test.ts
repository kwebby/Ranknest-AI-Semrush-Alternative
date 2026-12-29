import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { calls, missed, numberMistakes } from "./setup";
import { brandMood, brandName, brandSteps, insightLines } from "../replies-search";
import { SAMPLE_AI } from "../../../world";
import { TASKS, askOf, taskFor } from "../tasks";
import { isChat } from "../agent";
import type { ChatBody } from "../wire";
import { brainScopeOf } from "@/lib/brain/scope";
import { backlinksOverview } from "@/lib/backlinks/service";
import { analyzeBacklinkProfile } from "@/lib/backlinks/analyze";
import { reviseSlides } from "@/lib/carousels/script";
import { runFlowEdit, runGenerate, runOutline } from "@/lib/flow/generate";
import { runCoverage, runOpportunities, opportunityPlan } from "@/lib/geo/fanout/analyze";
import { fanoutAi, quoteFanout, runFanout } from "@/lib/geo/fanout/service";
import { comparePlan, getCompareJob, readInputFrom, startCompare, writeReport } from "@/lib/geo/grounding/analysis";
import { getInsights, waitForInsights } from "@/lib/gsc/insights/service";
import { rememberExchange } from "@/lib/ai/memory";
import { analyzeImageUrls } from "@/lib/ai/vision";
import { runInlinks } from "@/lib/internal-links/autolink";
import { complete } from "@/lib/ai/provider";
import { mergeMessages, parseMerged } from "@/lib/geo/fanout/opportunities";
import { saveCarouselFile } from "@/lib/carousels/files";
import { ingestTemplate } from "@/lib/carousels/ingest";
import { runTool } from "@/lib/ai/tools/registry";
import type { RunChoice } from "@/lib/ai/agent/protocol";
import type { ToolContext, ToolResult } from "@/lib/ai/tools/types";
import { generateSnippet } from "@/lib/audit/snippet-ai";
import { generateIdeas } from "@/lib/x/ideas";
import { saveProfile } from "@/lib/x/profiles";
import { POST as xCompose } from "@/app/api/x/compose/route";
import { POST as xTriage } from "@/app/api/x/triage/route";
import { POST as flowAgent } from "@/app/api/flow/agent/route";
import { POST as flowWrite } from "@/app/api/flow/write/route";
import { POST as compareAnswers } from "@/app/api/geo/ai-responses/analyze/route";
import { NextRequest } from "next/server";
import { picture } from "../images";

const MAIN = "sc-domain:example.com";
let picked = (c: Omit<RunChoice, "id" | "tool">): Record<string, string> | null => Object.fromEntries(c.fields.map((f) => [f.key, f.default]));
const ctx = {
  siteUrl: MAIN, property: "example.com", demo: false, conversationId: "tasks", trustedUrls: new Set<string>(), turn: { outside: () => false, memberText: "" },
  report: { canAsk: true, status: () => undefined, artifact: () => undefined, confirm: async () => true, choose: async (c: Omit<RunChoice, "id" | "tool">) => picked(c), plan: () => undefined },
} as unknown as ToolContext;
/** Runs a tool the way AI Chat does. It fails the test if the tool failed or didn't run. */
async function use(name: string, args: Record<string, unknown> = {}): Promise<ToolResult["summary"]> {
  const { summary } = await runTool(name, args, ctx);
  assert.doesNotMatch(summary.headline, / failed: |^(Not run|Skipped|Not started|Not continued|Stopped|Unknown)/, `${name}: ${summary.headline} ${summary.note?.slice(0, 200) ?? ""}`);
  return summary;
}
const job = (s: ToolResult["summary"], kind: string) => use("job_wait", { job_id: /jobId "([^"]+)"|job_id "([^"]+)"/.exec(s.note ?? "")!.slice(1).find(Boolean), kind });
/** Calls one of the app's routes the way its pages do. */
const send = (path: string, body: unknown) => new NextRequest(`http://localhost:7172${path}`, { method: "POST", headers: { host: "localhost:7172", origin: "http://localhost:7172", "sec-fetch-site": "same-origin", "content-type": "application/json" }, body: JSON.stringify(body) });
const answer = async <T,>(res: Response): Promise<T> => { assert.equal(res.status, 200, await res.clone().text()); return (await res.json()) as T; };

const used = new Map<string, number>();
const strays: string[] = [];
/** Notes which row of the table answered each request since the last look. */
let at = 0;
function look(): string[] {
  const now: string[] = [];
  for (const c of calls.slice(at)) {
    if (!/chat\/completions$/.test(c.url)) continue;
    const ask = askOf(c.body as ChatBody);
    assert.equal(c.status, 200, ask.system.slice(0, 120));
    if (isChat(ask)) continue;
    const id = taskFor(ask.system)?.id;
    if (id) { used.set(id, (used.get(id) ?? 0) + 1); now.push(id); } else strays.push(ask.system.slice(0, 160));
  }
  at = calls.length;
  return now;
}

describe("AI tasks, through the app's own code", () => {
  it("AI Flow: write, edit, repurpose, fact-check and link a document about the right subject", async () => {
    await use("kb_sync", { max_pages: 60 }).then((s) => job(s, "kb"));
    const wrote = await use("write_content", { request: "Write a blog post about how to choose a winter sleeping bag", topic: "winter sleeping bag" });
    assert.match(wrote.headline, /sleeping bag/i);
    assert.doesNotMatch(wrote.headline, /clean/i, "it's about choosing one, not washing it");
    const seq = Number(/^\/flow\/(\d+)/.exec(wrote.link?.href ?? "")?.[1]);
    assert.ok(seq > 0, JSON.stringify(wrote.link));
    assert.match((await use("flow_edit", { seq, instruction: "shorten the intro" })).headline, /Saved the edit/);
    assert.match((await use("flow_repurpose", { seq, formats: ["x_post", "x_thread", "linkedin_post", "instagram_carousel", "pinterest", "bluesky", "youtube_shorts"] })).headline, /7 social posts/);
    assert.match((await use("flow_factcheck", { seq })).headline, /\d+ claims/);
    await use("flow_add_links", { seq });
    // Asking for changes sends the outline and draft back with the user's notes.
    let cards = 0;
    const usual = picked;
    picked = (c) => { cards += 1; return { ...usual(c), ...(c.fields.some((f) => f.key === "decision") && cards === 1 ? { decision: "revise", notes: "Add a section on price" } : {}) }; };
    assert.match((await use("write_content", { request: "Write a blog post about how to choose hiking poles", topic: "hiking poles" })).headline, /hiking poles/i);
    picked = usual;
    // A request without a topic, so the AI works it out, and an outline card's sections.
    const made = await runGenerate({ request: "Write something for new hikers about packing for a day hike", property: MAIN });
    assert.match(JSON.stringify(made), /day hike/i);
    const sections = (await runOutline({ topic: "winter tents", property: MAIN })).sections;
    assert.ok(sections.length >= 4 && sections.every((s) => s.heading && s.guidance), JSON.stringify(sections));
    const edited = await runFlowEdit({ markdown: "# Tents\n\nRead [our guide](https://example.com/guides/winter-tents).\n\n## Size\n\nCheck the size.", instruction: "Add a section on price", property: MAIN });
    assert.match(JSON.stringify(edited), /winter-tents[\s\S]*[Pp]rice/);
    look();
  });
  it("AI Flow: the side panel and every editor button", async () => {
    for (const [prompt, tool] of [["write a blog post about tents", "write_content"], ["research winter hiking", "research"], ["what can you do?", "answer"]]) {
      const r = await answer<Record<string, unknown>>(await flowAgent(send("/api/flow/agent", { prompt, property: MAIN })));
      assert.ok(JSON.stringify(r).includes(tool) || tool === "answer", `${prompt}: ${JSON.stringify(r).slice(0, 200)}`);
    }
    const text = "Choosing a tent is hard. There are a lot of different options available, and it is very important to think about the weather that you will be camping in before you make a decision.";
    for (const mode of ["continue", "rewrite", "expand", "shorten", "custom"]) {
      const res = await flowWrite(send("/api/flow/write", { mode, text, context: text, instruction: "Write a checklist for choosing a tent", useWeb: false, property: MAIN })), body = await res.text();
      assert.equal(res.status, 200, body.slice(0, 200));
      assert.ok(body.length > 30, `${mode}: ${body}`);
    }
    look();
  });
  it("audits: the analysis, a custom check and the client's report", async () => {
    const started = await use("audit_start", { domain: "example.com", max_pages: 20, max_depth: 2 });
    assert.match((await job(started, "audit")).headline, /Site Health \d+/);
    assert.match((await use("audit_analyze")).note ?? "", /Priorities/);
    assert.match((await use("audit_report_pdf")).headline, /report was written/i);
    const snippet = await generateSnippet({ prompt: "count the h2 headings on each page", existingNames: [], override: null });
    assert.equal(snippet.status, 200, JSON.stringify(snippet.body));
    assert.equal((snippet.body as { repaired: boolean }).repaired, false);
    assert.match((await use("indexation_diagnose", { url: "/gear/merino-base-layers" })).headline, /fixes/);
    look();
  });
  it("Search Console: insight cards with lines that pass the app's own fact checks", async () => {
    await use("gsc_metrics");
    await getInsights(MAIN, undefined, { start: true });
    await waitForInsights(MAIN, 90_000);
    const r = await getInsights(MAIN), text = JSON.stringify(r);
    assert.ok(r.cards.length >= 3, text.slice(0, 300));
    assert.ok(look().includes("insights"));
    // Each number in a card is followed by a comma, and none of those commas belong to the number.
    const { lines } = insightLines('[declining] Declining keyword: "hiking boots" — clicks 1,605 → 1,547, impressions 9,100 → 8,800 (-3%), position 4.1 → 4.6, page: /x\n[increasing] Rising keyword: "tents" — clicks 605 → 547, impressions 1 → 2\n[new_keyword] New keyword: "maps" — 1,200 impressions, 14 clicks\n[not_indexed] New pages: 12 not indexed, newest first');
    assert.deepEqual([lines.declining, lines.increasing, lines.new_keyword, lines.not_indexed].map((l) => l.split(/[.,] /)[0].replace(/\.$/, "")), ["It went from 1,605 to 1,547 clicks", "It went from 605 to 547 clicks", "It already has 1,200 impressions", "12 new pages aren't indexed yet"]);
    for (const bad of ["It went from 605 to 547, clicks.", "Links: 1,200,.", '{"a":"Price $123.00,"}', "$123.00,", "1,200,", "It has 12,, pages."]) assert.equal(numberMistakes(bad).length > 0, true, bad);
    for (const good of ["Clicks 547, impressions 1,200.", "In 2026, clicks fell.", "From 605 to 547 clicks, so check it.", "$123.00, with free returns", "10, 20 or 30 pages", "About 5, words of 8 to 12 letters", "1,605 → 1,547"]) assert.deepEqual(numberMistakes(good), [], good);
    // The app replaces any line with a number or name that isn't in its data, and says so.
    assert.doesNotMatch(text, /broke the rules|could not be read|was not available/);
  });
  it("research: keywords, prompts, results pages, backlinks and trends", async () => {
    assert.match((await use("keyword_research", { seed: "camping stoves", source: "ai" })).headline, /\d+ keywords/);
    assert.match((await use("prompt_research", { topic: "trail running shoes" })).headline, /\d+ prompts/);
    assert.match((await use("serp_analyze_ai", { keyword: "best trail running shoes" })).headline, /topic ideas/);
    const links = await analyzeBacklinkProfile(await backlinksOverview({ target: "example.com" }));
    assert.ok(JSON.stringify(links).length > 300, JSON.stringify(links));
    assert.match((await use("trend_to_plan", { topic: "winter camping" })).headline, /Content plan/);
    look();
  });
  it("internal links: suggestions that really are in the text", async () => {
    const r = await use("internal_links_autolink", { url: "https://example.com/blog/day-hike-packing" });
    assert.match(r.headline, /link|page/i);
    const text = "Good winter tents keep the snow off and stand up to strong wind all night long.";
    const found = await runInlinks({ url: "https://example.com/guides/winter-tents", title: "Winter tents: how to choose one", summary: "How to choose winter tents." }, [{ url: "https://example.com/blog/winter-camping", title: "Winter camping", text, linked: [] }], complete);
    assert.ok(found?.readable && found.links.length === 1 && found.proposed === 1, JSON.stringify(found));
    assert.ok(text.includes(found.links[0].anchor), found.links[0].anchor);
    look();
  });
  it("AI search: fan-out, content to write, cited pages, assistants and Brand Performance", async () => {
    // The app saves and reads Query Fan-Out by Brain, never by property name, and only uses coverage from that Brain's
    // own Knowledge Base.
    const BRAIN = brainScopeOf(MAIN);
    const market = { locationName: "United States", languageCode: "en" }, engines = ["chatgpt", "gemini", "google_predicted"] as Parameters<typeof quoteFanout>[0];
    for (const keyword of ["best trail running shoes", "email marketing for cafes", "winter tents"]) {
      const quote = await quoteFanout(engines, { keyword, market });
      const r = await runFanout({ scope: BRAIN, target: "example.com", keyword, engines, market, approvedHigh: quote.high, approvedAi: true });
      assert.ok(r.runId, JSON.stringify(r).slice(0, 300));
    }
    await runCoverage(BRAIN, MAIN);
    const { plan } = await opportunityPlan(BRAIN), { ai, complete: ask } = await fanoutAi();
    assert.ok(plan.calls >= 1, JSON.stringify(plan).slice(0, 200));
    const found = await runOpportunities({ scope: BRAIN, site: "example.com", approvedCalls: plan.calls, ai, complete: ask });
    assert.ok(found.opportunities.length >= 1, JSON.stringify(found).slice(0, 300));
    // With many searches, the app asks in batches and then merges the ideas.
    const ideas = [...found.opportunities, ...found.opportunities.map((o) => ({ ...o, id: `${o.id}-again` }))];
    let n = 0;
    const merged = parseMerged(await complete(mergeMessages("example.com", ideas), { maxTokens: 2000, temperature: 0 }), ideas, () => `m${(n += 1)}`);
    assert.ok(merged.length >= 1 && merged.length <= ideas.length, `${merged.length} from ${ideas.length}`);

    const pages = await comparePlan({ scope: BRAIN, target: "example.com", property: MAIN, set: null, keyword: "best trail running shoes" });
    const input = readInputFrom(pages, { urls: pages.cited.slice(0, 3).map((c) => c.url), ours: "https://example.com/guides/trail-running-shoes" }, BRAIN);
    assert.ok(!("error" in input), JSON.stringify(input));
    const reading = startCompare(input);
    let view = getCompareJob(BRAIN, reading.id);
    for (let i = 0; i < 100 && view?.status === "reading"; i += 1) { await new Promise((r) => setTimeout(r, 200)); view = getCompareJob(BRAIN, reading.id); }
    const id = (view as unknown as { comparisonId?: string; result?: { id: string } } | null)?.comparisonId ?? (view as unknown as { result?: { id: string } } | null)?.result?.id ?? reading.id;
    const compared = await writeReport({ scope: BRAIN, id, site: "example.com" });
    assert.ok(compared.report && compared.report.why.length && compared.report.fixes.length, JSON.stringify(compared.report));

    const both = await answer<{ analysis: unknown }>(await compareAnswers(send("/api/geo/ai-responses/analyze", { prompt: "What is example.com?", responses: [{ provider: "chatgpt", answer: "Example Outdoors is a good site for hiking guides. Trail Review is another." }, { provider: "gemini", answer: "Trail Review has detailed tests. Example Outdoors has care guides." }, { provider: "claude", answer: "Run Lab and Trail Review are both useful." }] })));
    assert.ok(both.analysis && JSON.stringify(both.analysis).length > 200, JSON.stringify(both));
    const brand = await job(await use("brand_performance_start"), "brandperf");
    assert.ok(brand.headline.length > 10);
    // Every sentence uses the brand's full name, however the app gave it (lib/geo/brandperf.ts).
    const steps = (name: string, domain: string) => brandSteps(`Brand: ${name} (${domain}). Market: United States.\nAI Share of Voice: 10%.`).insight.split(" is best known")[0];
    const mood = (name: string) => /describe (.+?) as/.exec(brandMood(`Brand: "${name}".\n\n=== GOOGLE AI OVERVIEWS ===\nQ: a\n=== CHATGPT ===\nQ: b`).summary)?.[1];
    for (const [name, domain, full] of [["Example Outdoors", "example.com", "Example Outdoors"], ["example", "example.com", "Example Outdoors"], ["Trail Review", "trailreview.example", "Trail Review"], ["trailreview", "trailreview.example", "Trail Review"], ["Acme Boots (UK)", "acme.example", "Acme Boots (UK)"], ["acme", "acme.example", "Acme"]]) assert.deepEqual([steps(name, domain), mood(name), brandName(name)], [full, full, full]);
    look();
  });
  it("makes and changes a carousel, and builds a Brand Voice and llms.txt", async () => {
    assert.match((await use("create_carousel", { topic: "how to waterproof a tent", slides: 4 })).headline, /4 of 4 painted/);
    const slides = [{ role: "cover", headline: "Your tent leaks", body: "How to fix it", visual: "a tent" }, { role: "content", headline: "Find the leak", body: "Use a hose", visual: "a hose" }, { role: "cta", headline: "Save this", body: "", visual: "a path" }] as Parameters<typeof reviseSlides>[0]["slides"];
    const revised = await reviseSlides({ slides, notes: "Make the cover shorter", topic: "tents", brand: { source: "none", colors: [] } as unknown as Parameters<typeof reviseSlides>[0]["brand"] });
    assert.equal(revised?.length, 3);
    const pages = await Promise.all(["cover", "a tent", "a stove"].map(async (prompt, i) => saveCarouselFile(await picture({ prompt, width: 1080, height: 1350 }), { type: "image/png", subdir: "sample", index: i })));
    const template = await ingestTemplate({ id: "sample1", name: "Sample", slidePaths: pages.map((p) => p.url) });
    assert.match(JSON.stringify(template), /#[0-9a-f]{6}/i);
    assert.match((await use("brand_voice_build")).headline, /Brand Voice built/);
    assert.match((await use("llms_txt_generate", { domain: "example.com", max_pages: 20 })).headline, /is ready/);
    look();
  });
  it("X Master: ideas, posts, threads, videos and whether a question needs tools. Nothing is posted", async () => {
    const property = "x:@exampleoutdoors";
    await saveProfile(property, { name: "Example Outdoors", handle: "exampleoutdoors", niche: "hiking and camping", audience: "new hikers" });
    const ideas = await generateIdeas({ property, count: 6, liveTrackers: false });
    assert.ok(JSON.stringify(ideas).length > 300, JSON.stringify(ideas).slice(0, 300));
    for (const mode of ["post", "thread", "video"]) {
      const body = { property, mode, source: "document", text: "Clean your tent before you seal the seams. Sealer doesn't stick to dirt. Let it dry for a full day before you pack it away.", parts: 4 };
      // Writing asks the price first (409 "approve"); the test says yes to that one request.
      let res = await xCompose(send("/api/x/compose", body));
      if (res.status === 409) { const a = (await res.clone().json()) as { error?: string; approval?: string }; assert.equal(a.error, "approve"); res = await xCompose(send("/api/x/compose", { ...body, approval: a.approval })); }
      const r = await answer<{ text?: string; parts?: string[]; script?: string; title: string }>(res);
      assert.notEqual(r.title, "Draft", "it was read as JSON, not shown as plain text");
      if (mode === "thread") assert.ok(r.parts!.length >= 3 && r.parts!.every((p) => p.length <= 280));
      if (mode === "post") assert.ok((r.text ?? "").length > 20 && r.text!.length <= 280, JSON.stringify(r));
    }
    assert.ok(["tools", "simple"].includes((await answer<{ mode: string }>(await xTriage(send("/api/x/triage", { text: "Is a short hook better than a long one?" })))).mode));
    look();
  });
  it("describes pictures from their size and colours, and finds facts worth remembering", async () => {
    const png = `data:image/png;base64,${(await picture({ prompt: "a tent at dusk", width: 400, height: 300 })).toString("base64")}`;
    const said = await analyzeImageUrls("You describe pictures for a social media team.", "Describe this picture.", [png]);
    assert.match(said, /400/);
    await rememberExchange({ userText: "We publish new guides every Tuesday, and our readers are beginners.", assistantText: "Noted.", property: MAIN, conversationId: "c" });
    look();
  });
  it("uses the demo model everywhere, with no request left to the general reply", () => {
    look();
    assert.deepEqual(strays, []);
    const models = new Set(calls.filter((c) => /openrouter\.ai.*chat\/completions$/.test(c.url)).map((c) => (c.body as ChatBody).model));
    assert.deepEqual([...models], [SAMPLE_AI.model]);
  });
  it("had an answer for every request the app made", () => assert.deepEqual(missed(), []));
});

after(() => {
  const unused = TASKS.map((t) => t.id).filter((id) => !used.has(id));
  console.log(`  tasks tested: ${used.size} of ${TASKS.length}. Not tested here: ${unused.join(", ") || "none"}`);
});
