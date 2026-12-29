// The answer's paid-call cap (RunLimits.maxPaidCalls) with indexation_diagnose and flow_edit.
// Both were "ai" in the catalog, so every call counted as paid even on their free paths
// (a page already indexed, a saved diagnosis, no AI model; an edit with the model's own markdown). They
// are free in the catalog now and ask on their own cards; the loop counts an approved card of a free
// tool as a paid call (loop.ts countsOnApproval). These run the REAL tools through the REAL run loop
// (a toolbox of the registry's two plus setup.ts's paid_echo), with their services stubbed.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { probe, request, setScript, testToolbox, waitFor } from "./setup";
import type { RunEvent, StartRunBody } from "../protocol";
import type { Toolbox } from "../toolbox";
import type { IndexationPage, IndexationReport } from "@/lib/gsc/types";

const runs = await import("../runs");
const { setRunLimitsForTests } = await import("../loop");
const { setToolboxForTests } = await import("../toolbox");
const registry = await import("@/lib/ai/tools/registry");
const { setToolServiceOverrides } = await import("@/lib/ai/tools/services");
const { createFlowWithNodes, getFlow } = await import("@/lib/flow/store");
const runsRoute = await import("../../../../app/api/ai/runs/route");
const { PROPERTY_LIST_CACHE_KEY } = await import("@/lib/gsc/store");

const SITE = "sc-domain:paidcap.example";
const REAL = ["indexation_diagnose", "flow_edit"];

const box: Toolbox = {
  specs: (names) => [...registry.buildToolSpecs(REAL.filter((n) => !names?.length || names.includes(n))), ...testToolbox.specs(names?.filter((n) => !REAL.includes(n)))],
  meta: (name) => (REAL.includes(name) ? registry.getToolMeta(name) : testToolbox.meta(name)),
  run: (name, args, ctx) => (REAL.includes(name) ? registry.runTool(name, args, ctx) : testToolbox.run(name, args, ctx)),
  brainToolNames: [],
};

async function start(content: string) {
  const body: Partial<StartRunBody> = { surface: "chat", useMemory: false, property: SITE, message: { content } };
  const res = await runsRoute.POST(request("POST", "/api/ai/runs", { json: body }));
  const json = (await res.json()) as { runId: string };
  assert.equal(res.status, 200, JSON.stringify(json));
  return runs.getLiveRun(json.runId)!;
}

const ofType = <T extends RunEvent["type"]>(events: readonly RunEvent[], type: T) =>
  events.filter((e): e is Extract<RunEvent, { type: T }> => e.type === type);
const results = (events: readonly RunEvent[], tool: string) =>
  ofType(events, "step").filter((e) => e.step.tool === tool && e.step.status !== "running").map((e) => `${e.step.status}: ${e.step.detail ?? ""}`);
const echoes = (runId: string) => probe.calls.filter((c) => c.name === "paid_echo" && c.ctx.runId === runId).map((c) => String(c.args.text));

async function withCap<T>(maxPaidCalls: number, fn: () => Promise<T>): Promise<T> {
  setRunLimitsForTests({ maxPaidCalls });
  try {
    return await fn();
  } finally {
    setRunLimitsForTests(null);
  }
}

/* ───────────────────────────── indexation_diagnose ───────────────────────────── */

const NOW = new Date().toISOString();
const page = (path: string): IndexationPage => ({
  url: `https://paidcap.example${path}`,
  inSitemap: true,
  impressions: 0,
  clicks: 0,
  status: "crawled-not-indexed",
  coverageState: "Crawled - currently not indexed",
  inspectedAt: "2026-10-01T09:00:00.000Z",
});
const PAGES = [page("/a"), page("/b"), page("/c")];
const report = (pages: IndexationPage[]): IndexationReport => ({
  siteUrl: SITE,
  displayName: "paidcap.example",
  generatedAt: NOW,
  sitemaps: [],
  totals: { universe: pages.length, submitted: pages.length, indexed: 0, notIndexed: pages.length, excluded: 0, errors: 0, unknown: 0, inspected: pages.length, coveragePct: 0 },
  quota: { usedToday: 0, limit: 2000 },
  pages,
});

function stubIndexation(ai: boolean) {
  const diagnosed: string[] = [];
  setToolServiceOverrides({
    aiConfigured: async () => ai,
    indexationPages: async () => report(PAGES),
    recommendUrl: async (_site: string, url: string) => {
      diagnosed.push(url);
      const next: IndexationPage = {
        ...PAGES.find((p) => p.url === url)!,
        crawl: { statusCode: 200, title: "A page", wordCount: 240, hasNoindex: false, canonical: url },
        ai: { whyNotIndexed: "Thin.", recommendations: ["Expand it."], priority: "high", generatedAt: NOW, model: ai ? "openrouter:test" : "heuristic" },
      };
      return { report: report(PAGES), page: next };
    },
    recordRecommendation: () => undefined,
  } as never);
  return diagnosed;
}

const diagnose = (path: string) => ({ name: "indexation_diagnose", args: { url: `https://paidcap.example${path}` } });

describe("indexation_diagnose and the paid-call cap", () => {
  // The run takes its property from the user's Search Console list (resolveProperty): one connected
  // property, from the list's cache, as planresume.test.ts does.
  const holder = globalThis as unknown as Record<string, unknown>;
  before(() => {
    setToolboxForTests(box);
    holder[PROPERTY_LIST_CACHE_KEY] = { at: Date.now() + 3_600_000, result: { properties: [{ siteUrl: SITE, displayName: "paidcap.example" }], connected: true } };
  });
  after(() => {
    setToolboxForTests(testToolbox);
    setToolServiceOverrides(null);
    holder[PROPERTY_LIST_CACHE_KEY] = null;
  });

  it("its free path (no AI model: the built-in checks) is not a paid call: three diagnoses, then the one paid call still runs", async () => {
    await withCap(1, async () => {
      const diagnosed = stubIndexation(false);
      setScript({ rounds: [{ tools: [diagnose("/a")] }, { tools: [diagnose("/b"), diagnose("/c")] }, { tools: [{ name: "paid_echo", args: { text: "1" } }] }, { text: "Done." }] });
      const run = await start("why are /a, /b and /c not indexed? then the paid lookup");
      await run.finished;
      assert.equal(ofType(run.events, "confirm").length, 0, "nothing to ask: nothing is spent");
      assert.equal(diagnosed.length, 3, "all three were diagnosed");
      assert.ok(results(run.events, "indexation_diagnose").every((r) => r.startsWith("done")), results(run.events, "indexation_diagnose").join("\n"));
      assert.deepEqual(echoes(run.id), ["1"], "the answer's one paid call was still free to run");
    });
  });

  it("its AI diagnosis asks, and the approved card counts: past the cap the next one is not even asked", async () => {
    await withCap(1, async () => {
      const diagnosed = stubIndexation(true);
      setScript({ rounds: [{ tools: [diagnose("/a")] }, { tools: [diagnose("/b")] }, { tools: [{ name: "paid_echo", args: { text: "2" } }] }, { text: "Done." }] });
      const run = await start("diagnose /a and /b with AI");
      const card = await waitFor(() => ofType(run.events, "confirm")[0], "the AI card");
      assert.equal(card.confirm.tool, "indexation_diagnose");
      assert.equal(card.confirm.spend, "ai");
      assert.equal(await runs.answerConfirm(run.id, card.confirm.id, true), "ok");
      await run.finished;
      assert.equal(ofType(run.events, "confirm").length, 1, "the second AI diagnosis was over the cap, so it was never put to the user");
      assert.deepEqual(diagnosed, ["https://paidcap.example/a"]);
      assert.deepEqual(echoes(run.id), [], "and the paid tool after it met the cap too");
    });
  });
});

/* ───────────────────────────── flow_edit ───────────────────────────── */

const TITLE = "Paid cap guide";
const DOC = `# ${TITLE}\n\nA guide to the paid-call cap. It counts what spends.\n\n## Why\n\nSo a model cannot fan out.\n`;
const EDITED = `# ${TITLE}\n\nA short guide to the cap.\n`;

async function makeDoc() {
  const flow = await createFlowWithNodes(SITE, TITLE, [
    { id: "n_article", type: "content", position: { x: 0, y: 0 }, data: { kind: "content", title: TITLE, markdown: DOC, status: "ready", formatName: "Blog post", contentType: "blog" } },
  ]);
  assert.ok(flow);
  return flow!;
}

function stubEdits() {
  const edits: string[] = [];
  setToolServiceOverrides({
    aiConfigured: async () => true,
    runFlowEdit: async (input: { instruction?: string }) => {
      edits.push(String(input.instruction));
      return { title: TITLE, markdown: EDITED };
    },
  } as never);
  return edits;
}

const savedText = async (flowId: string) => String(((await getFlow(flowId))?.nodes as { data: { markdown?: string } }[])[0].data.markdown);

describe("flow_edit and the paid-call cap", () => {
  // A run only starts for a connected property, as above.
  const holder = globalThis as unknown as Record<string, unknown>;
  before(() => {
    setToolboxForTests(box);
    holder[PROPERTY_LIST_CACHE_KEY] = { at: Date.now() + 3_600_000, result: { properties: [{ siteUrl: SITE, displayName: "paidcap.example" }], connected: true } };
  });
  after(() => {
    setToolboxForTests(testToolbox);
    setToolServiceOverrides(null);
    holder[PROPERTY_LIST_CACHE_KEY] = null;
  });

  it("an edit with the model's own markdown is not a paid call: approved and saved, then the one paid call still runs", async () => {
    await withCap(1, async () => {
      const flow = await makeDoc();
      const edits = stubEdits();
      setScript({ rounds: [{ tools: [{ name: "flow_edit", args: { seq: flow.seq, markdown: EDITED } }] }, { tools: [{ name: "paid_echo", args: { text: "3" } }] }, { text: "Done." }] });
      const run = await start("make my guide shorter, here is the text");
      const card = await waitFor(() => ofType(run.events, "choice")[0], "the approval card");
      assert.equal(card.choice.spend, undefined, "approving your own text spends nothing");
      assert.equal(await runs.answerChoice(run.id, card.choice.id, { values: { decision: "approve" } }), "ok");
      await run.finished;
      assert.equal(ofType(run.events, "confirm").length, 0);
      assert.equal(edits.length, 0, "no AI model call");
      assert.equal(await savedText(flow.id), EDITED);
      assert.deepEqual(echoes(run.id), ["3"], "the answer's one paid call was still free to run");
    });
  });

  it("with an instruction the AI edit asks and counts; a paid edit at the cap is still put to the user, without the paid revise", async () => {
    await withCap(1, async () => {
      const flow = await makeDoc();
      const edits = stubEdits();
      setScript({ rounds: [{ tools: [{ name: "flow_edit", args: { seq: flow.seq, instruction: "Shorten it" } }] }, { tools: [{ name: "paid_echo", args: { text: "4" } }] }, { text: "Done." }] });
      const run = await start("shorten my guide");
      const confirm = await waitFor(() => ofType(run.events, "confirm")[0], "the AI card");
      assert.equal(confirm.confirm.tool, "flow_edit");
      assert.equal(confirm.confirm.spend, "ai");
      assert.equal(await runs.answerConfirm(run.id, confirm.confirm.id, true), "ok");
      // That approval was the answer's one paid call: the revisable approval card (itself a spend's
      // approval) is over the cap, so the edit comes on a plain card — approve or edit, no revise.
      const card = await waitFor(() => ofType(run.events, "choice")[0], "the approval card");
      assert.equal(card.choice.spend, undefined, "no paid option on it");
      assert.deepEqual(card.choice.fields.find((f) => f.key === "decision")?.options.map((o) => o.id), ["approve"]);
      assert.equal(card.choice.preview?.markdown, EDITED);
      assert.equal(await runs.answerChoice(run.id, card.choice.id, { values: { decision: "approve" } }), "ok");
      await run.finished;
      assert.deepEqual(edits, ["Shorten it"], "one AI call");
      assert.equal(await savedText(flow.id), EDITED, "the paid edit was saved");
      assert.equal(ofType(run.events, "choice").length, 1);
      assert.deepEqual(echoes(run.id), [], "the paid tool after it met the cap");
    });
  });

  it("under the cap the approval card still offers the paid revise, named as a spend", async () => {
    await withCap(12, async () => {
      const flow = await makeDoc();
      stubEdits();
      setScript({ rounds: [{ tools: [{ name: "flow_edit", args: { seq: flow.seq, instruction: "Shorten it" } }] }, { text: "Done." }] });
      const run = await start("shorten my guide again");
      const confirm = await waitFor(() => ofType(run.events, "confirm")[0], "the AI card");
      assert.equal(await runs.answerConfirm(run.id, confirm.confirm.id, true), "ok");
      const card = await waitFor(() => ofType(run.events, "choice")[0], "the approval card");
      assert.equal(card.choice.spend, "ai");
      assert.deepEqual(card.choice.fields.find((f) => f.key === "decision")?.options.map((o) => o.id), ["approve", "revise"]);
      assert.equal(await runs.answerChoice(run.id, card.choice.id, { values: { decision: "approve" } }), "ok");
      await run.finished;
      assert.equal(await savedText(flow.id), EDITED);
    });
  });
});
