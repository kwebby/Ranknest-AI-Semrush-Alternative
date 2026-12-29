// AI chat's real Brand Performance tools, with the page's real route and the real job code (./live): they
// share one run, one payment and one saved report. Stop in the chat never ends a run. Only the paid
// analysis, History and the price card's answer are made up, and no AI is asked anything.
import assert from "node:assert/strict";
import { after, beforeEach, it } from "node:test";
import { getHistoryEntry, listHistory, pruneToolHistory, saveHistory } from "@/components/airesponses/__tests__/stubs/history";
import { getBrandPerfJob } from "@/lib/geo/brandperf-jobs";
import type { ToolContext, ToolResult } from "@/lib/ai/tools/types";
import { ask, history, live, paidStarts, soon } from "./live";

const { geoxTools } = await import("@/lib/ai/tools/geox");
const { waitForJob } = await import("@/lib/ai/tools/jobs");
const { withAmbientSignal } = await import("@/lib/ai/agent/signal");
const { setToolServiceOverrides } = await import("@/lib/ai/tools/services");

const SITE = "sc-domain:example.com";
const PAGE = { property: SITE, domain: "example.com", brand: "example", competitors: ["Peak Gear"], locationName: "United States", languageCode: "en" };
/** A start from the page, after its price question was answered yes. */
const fromPage = async (over: Record<string, unknown> = {}) => (await ask("POST", "/api/geo/brand-performance/job", { ...PAGE, approved: true, ...over })).json;

/** A chat about a property, where the user approves every card. */
function chatAbout(host = "example.com") {
  const cards: string[] = [];
  const stop = new AbortController();
  const ctx = {
    siteUrl: `sc-domain:${host}`, property: host, scope: host, demo: false, conversationId: "c1", runId: "r1", signal: stop.signal,
    report: { status: () => {}, artifact: () => {}, confirm: async (card: { title: string }) => (cards.push(card.title), true) },
  } as unknown as ToolContext;
  // As the chat runs its tools: everything they start has the chat's Stop, unless it's detached.
  const start = (args: Record<string, unknown> = { competitors: ["Peak Gear"] }) =>
    withAmbientSignal(stop.signal, () => geoxTools.find((t) => t.meta.name === "brand_performance_start")!.run(args, ctx)) as Promise<ToolResult>;
  const wait = (id: string) => withAmbientSignal(stop.signal, () => waitForJob("brandperf", id, ctx));
  return { cards, stop, start, wait };
}
const idOf = (result: ToolResult) => (result.raw as { jobId: string }).jobId;
const wordsOf = (result: ToolResult) => `${result.summary.headline} ${result.summary.note ?? ""}`;

live("Brand Performance in AI chat and on the page", () => {
  beforeEach(() =>
    setToolServiceOverrides({
      hasDataForSeoCredentials: async () => true,
      aiConfigured: async () => true,
      listLocations: async () => ({ countries: [{ name: "United States", code: "2840" }], languages: [{ name: "English", code: "en" }] }),
      listRunHistory: listHistory, getRunHistory: getHistoryEntry, saveRunHistory: saveHistory, pruneRunHistory: pruneToolHistory,
      pollMs: 5,
    } as never),
  );
  after(() => setToolServiceOverrides(null));

  it("is one run when the page started it: chat gets that run's report, and never says it spent money", async () => {
    const { jobId } = await fromPage();
    const chat = chatAbout();
    const started = await chat.start();
    assert.equal(idOf(started), jobId);
    assert.equal(paidStarts.length, 1);
    assert.deepEqual(chat.cards, [], "joining is free, so there's no price to approve");
    assert.match(wordsOf(started), /is already running — joined it, not started again.*Nothing more was spent/);
    const waiting = chat.wait(jobId);
    await soon();
    paidStarts[0].finish({ insight: "The page's report", sov: 41 });
    const finished = await waiting;
    assert.match(wordsOf(finished), /share of voice 41%/);
    assert.ok(wordsOf(finished).includes("The page's report"));
    assert.doesNotMatch(wordsOf(finished), /spent|charged|paid/i);
    assert.equal(history.rows.length, 1);
    assert.equal((finished.raw as { reportId: string }).reportId, history.rows[0].id);
    assert.doesNotMatch(history.rows[0].subtitle ?? "", /AI chat/, "it's still the page's report");
    assert.equal(history.rows[0].meta?.via, undefined);
  });

  it("is one run when chat started it: the page gets that run's report, which stays labelled AI chat", async () => {
    const chat = chatAbout();
    const jobId = idOf(await chat.start());
    assert.equal(chat.cards.length, 2, "this one does cost money: DataForSEO, and the AI model");
    const joined = await fromPage();
    assert.deepEqual([joined.jobId, joined.joined, paidStarts.length], [jobId, true, 1]);
    paidStarts[0].finish({ insight: "Chat's report" });
    await soon();
    const { json } = await ask("GET", "/api/geo/brand-performance/status", { id: jobId, property: SITE });
    assert.equal(json.report.insight, "Chat's report");
    assert.deepEqual([history.rows.length, history.rows[0].meta?.via, history.rows[0].scope], [1, "ai-chat", "example.com"]);
    assert.match(history.rows[0].subtitle ?? "", / · AI chat$/);
  });

  for (const [who, first] of [["the page", true], ["chat", false]] as const)
    it(`goes on when chat is stopped, whoever started it (${who})`, async () => {
      const chat = chatAbout();
      if (first) await fromPage();
      const jobId = idOf(await chat.start());
      if (!first) assert.equal((await fromPage()).jobId, jobId);
      const waiting = chat.wait(jobId);
      await soon();
      chat.stop.abort();
      await waiting;
      assert.equal(paidStarts[0].stop, undefined, "its calls never had chat's Stop");
      assert.equal(getBrandPerfJob(jobId)?.status, "running");
      paidStarts[0].finish({ insight: "Finished anyway" });
      await soon();
      const { json } = await ask("GET", "/api/geo/brand-performance/status", { id: jobId, property: SITE });
      assert.deepEqual([json.report.insight, paidStarts.length, history.rows.length], ["Finished anyway", 1, 1]);
    });

  it("is another run for another property, or for other choices", async () => {
    const { jobId } = await fromPage();
    const ids = [idOf(await chatAbout("other.example").start()), idOf(await chatAbout().start({ competitors: ["Camp Notes"] })), idOf(await chatAbout().start({})), idOf(await chatAbout().start({ brand: "Example", competitors: ["Peak Gear"] }))];
    assert.equal(new Set([jobId, ...ids]).size, 5);
    assert.equal(paidStarts.length, 5);
    // A chat can't wait for, or read, another property's run.
    paidStarts[0].finish({ insight: "Only for example.com" });
    await soon();
    const other = await chatAbout("third.example").wait(jobId);
    assert.doesNotMatch(`${wordsOf(other)} ${JSON.stringify(other.raw)}`, /Only for example\.com|share of voice|saved-/);
  });
});
