// The "chatrun" tools (lib/ai/tools/chatrun.ts) on a REAL PGlite:
//   plan_steps   the card (checklist, costs from the catalog — the model's word only for a tool it
//                does not list, no spend of its own), when there is no card (one or two steps with
//                at most one paid; no card possible), approve → the run's plan, ask for changes,
//                cancel, the revision limit, and the 12-step cap;
//   chat_export  this chat (or another of this property) to its Library as Markdown — what the
//                user saw, never the hidden parts — and another property's chat as not found;
//   the export and search routes (GET/POST /api/ai/chat/export, GET /api/ai/chat/search: titles AND
//   messages, this Brain or all, literal words, a snippet);
//   job_wait following a Brand Voice build a General chat started (jobs.ts startedHere).
// No network, no AI, no credits.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { assertWithinBudget, ctxFor, reporter, setToolServiceOverrides } from "./harness";
import type { RunChoice, RunPlan } from "../../agent/protocol";
import type { ToolContext } from "../types";
import type { ChatConversation } from "../../chat";
import type { RegisterLibraryInput } from "../../../library/store";

const { runTool } = await import("../registry");
const { TOOL_META } = await import("../catalog");
const { services } = await import("../services");
const { saveConversation, conversationSaved } = await import("../../agent/conversation");
const { getLibraryItem } = await import("../../../library/store");
const { chatToMarkdown, chatExportName, chatExcerpt } = await import("../../agent/export");
const { searchChats, likePattern, snippetAround } = await import("../../agent/chatSearch");
const exportRoute = await import("../../../../app/api/ai/chat/export/route");
const searchRoute = await import("../../../../app/api/ai/chat/search/route");
const { rememberedJob } = await import("../kit");

type Card = Omit<RunChoice, "id" | "tool">;

/** A chat that can show cards: each card recorded and answered with `answer`; plans recorded. */
function chat(answer: (c: Card) => Record<string, string> | null = () => ({ decision: "approve" }), over: Partial<ToolContext> = {}) {
  const r = reporter(true);
  const shown: Card[] = [];
  const plans: Omit<RunPlan, "id" | "approvedAt">[] = [];
  const report = {
    ...r.report,
    async choose(c: Card) {
      shown.push(c);
      return answer(c);
    },
    plan(p: Omit<RunPlan, "id" | "approvedAt">) {
      plans.push(p);
    },
  };
  const ctx = ctxFor({ report, ...over });
  return { ctx, shown, plans, log: r.log };
}

const THREE = [
  { title: "Find keyword ideas", tool: "keyword_research", spends: "free" },
  { title: "Check the top results", tool: "serp_analyzer" },
  { title: "Write the summary" },
];

describe("plan_steps", () => {
  it("is free, off the @ menu, and says when to call it — never for one tool", () => {
    const meta = TOOL_META.plan_steps;
    assert.equal(meta.cost ?? "free", "free");
    assert.equal(meta.menu, false);
    assert.ok(meta.description.length <= 600 && !meta.description.includes("\n"));
    assert.match(meta.description, /3 or more tool calls or more than one tool that costs credits/);
    assert.match(meta.description, /Never for a request one tool answers/);
    assert.match(meta.description, /each paid step still asks on its own card/);
  });

  it("the card: a checklist with the tools by label and what each costs (the catalog's word wins); no spend of its own", async () => {
    const c = chat();
    const res = await runTool("plan_steps", { steps: THREE, estimate: "about 3 minutes" }, c.ctx);
    assert.equal(c.shown.length, 1);
    const card = c.shown[0];
    assert.equal(card.title, "Plan: 3 steps · 2 that cost credits");
    assert.equal(card.spend, undefined);
    assert.equal(c.log.confirms.length, 0, "nothing asked to spend");
    assert.equal(
      card.preview!.markdown,
      [
        "- [ ] 1. Find keyword ideas · Keyword Research — **costs DataForSEO credits** — asked when it runs",
        "- [ ] 2. Check the top results · SERP Analyzer — **costs DataForSEO credits** — asked when it runs",
        "- [ ] 3. Write the summary — free",
        "",
        "2 steps cost credits. Each asks you on its own card when it runs; approving the plan spends nothing.",
        "Estimate: about 3 minutes.",
      ].join("\n"),
    );
    assert.equal(res.summary.headline, "Plan approved: 3 steps");
    assert.deepEqual(c.plans, [
      {
        steps: [
          { title: "Find keyword ideas", tool: "keyword_research", spends: "dataforseo" },
          { title: "Check the top results", tool: "serp_analyzer", spends: "dataforseo" },
          { title: "Write the summary", spends: "free" },
        ],
        estimate: "about 3 minutes",
      },
    ]);
    assert.ok(res.raw === undefined, "a plan is not recorded in the Brain");
    assertWithinBudget(res);
  });

  it("no card for one step, or two with at most one paid; a card for two paid steps", async () => {
    const one = chat();
    const r1 = await runTool("plan_steps", { steps: [{ title: "Look it up", tool: "keyword_research" }] }, one.ctx);
    assert.equal(r1.summary.headline, "Not run: no plan card for 1 step — just run it.");
    assert.equal(one.shown.length, 0);
    const twoFree = chat();
    const r2 = await runTool("plan_steps", { steps: [{ title: "Read GSC", tool: "gsc_metrics" }, { title: "Read the KB", tool: "search_knowledge_base" }] }, twoFree.ctx);
    assert.match(r2.summary.headline, /^Not run: no plan card for 2 steps — just run them\./);
    assert.equal(twoFree.shown.length + twoFree.plans.length, 0);
    const twoPaid = chat();
    await runTool("plan_steps", { steps: [{ title: "Keywords", tool: "keyword_research" }, { title: "SERP", tool: "serp_analyzer" }] }, twoPaid.ctx);
    assert.equal(twoPaid.shown.length, 1);
    assert.equal(twoPaid.shown[0].title, "Plan: 2 steps · 2 that cost credits");
  });

  it("takes steps as plain titles or a JSON string; refuses more than 12; with no card possible it says to go ahead", async () => {
    const c = chat();
    await runTool("plan_steps", { steps: JSON.stringify(["One", "Two", "Three"]) }, c.ctx);
    assert.match(c.shown[0].preview!.markdown, /^- \[ \] 1\. One — free\n- \[ \] 2\. Two — free\n- \[ \] 3\. Three — free/);
    const many = await runTool("plan_steps", { steps: Array.from({ length: 13 }, (_, i) => ({ title: `Step ${i}` })) }, chat().ctx);
    assert.equal(many.summary.headline, "Not run: a plan holds at most 12 steps, and this one has 13.");
    const legacy = await runTool("plan_steps", { steps: THREE }, ctxFor({ report: reporter(false, { canAsk: false }).report }));
    assert.equal(legacy.summary.headline, "No plan card in this chat: go ahead step by step");
  });

  it("ask for changes: the user's notes go back to the model; after three, the card offers Approve or Cancel only", async () => {
    const c = chat(() => ({ decision: "revise", notes: "Drop the SERP step" }), { runId: "run-plan-revise" });
    const r = await runTool("plan_steps", { steps: THREE }, c.ctx);
    assert.equal(r.summary.headline, "Changes asked for the plan");
    assert.match(r.summary.note ?? "", /Their notes on it: “Drop the SERP step” Call plan_steps again with the plan changed/);
    assert.equal(c.plans.length, 0);
    await runTool("plan_steps", { steps: THREE }, c.ctx);
    const third = await runTool("plan_steps", { steps: THREE }, c.ctx);
    assert.match(third.summary.note ?? "", /This is the last change the card offers/);
    await runTool("plan_steps", { steps: THREE }, c.ctx);
    const decisions = c.shown.map((card) => card.fields.find((f) => f.key === "decision")!.options.map((o) => o.id));
    assert.deepEqual(decisions, [["approve", "revise"], ["approve", "revise"], ["approve", "revise"], ["approve"]]);
    assert.equal(c.shown[0].fields.find((f) => f.key === "decision")!.options[1].detail, "I'll plan it again with your notes");
  });

  it("cancel: not continued, and the model is told to run none of it", async () => {
    const c = chat(() => null);
    const r = await runTool("plan_steps", { steps: THREE }, c.ctx);
    assert.equal(r.summary.headline, "Not continued: the user cancelled the plan.");
    assert.match(r.summary.note ?? "", /Run none of its steps and call no other tool for this request/);
    assert.equal(c.plans.length, 0);
  });
});

/* ───────────────────────────── chat_export ───────────────────────────── */

const AT = "2026-10-12T09:30:00.000Z";
const CONVO: ChatConversation = {
  id: "conv-export-1",
  title: "Best SEO tools for dentists",
  property: "kelmio.example",
  createdAt: AT,
  updatedAt: AT,
  messages: [
    {
      id: "u1",
      role: "user",
      content: "Find keywords for dentists\n# not a heading of the file",
      createdAt: AT,
      attachments: [{ id: "a".repeat(64), name: "keywords.csv", mime: "text/csv", bytes: 12_400 }],
      pageContext: { href: "/reports/strikers", title: "The Strikers", rows: 50 },
      references: [{ type: "tool", name: "keyword_research", label: "Keyword Research" }],
    },
    {
      id: "a1",
      role: "assistant",
      content: "Here are the **top keywords**.",
      narration: "SECRET-NARRATION I'll check keyword research first.",
      runId: "run_x",
      runStatus: "done",
      memories: [{ id: "m", kind: "context", content: "SECRET-MEMORY" }],
      steps: [
        { id: "s1", kind: "tool", label: "Keyword Research · dentist seo", detail: "120 keywords", status: "done", tool: "keyword_research", startedAt: AT },
        { id: "s2", kind: "tool", label: "SERP Analyzer · dentist seo", status: "skipped", tool: "serp_analyzer", startedAt: AT },
      ],
      toolRuns: [{ id: "s1", name: "keyword_research", label: "Keyword Research", group: "seo", icon: "Search", args: { keyword: "SECRET-ARGS" }, status: "done", summary: { headline: "120 keywords", note: "SECRET-NOTE" } }],
      confirms: [{ confirm: { id: "cf", title: "Keyword research for dentist seo", detail: "1 call", spend: "dataforseo", tool: "keyword_research" }, approved: true }],
      choices: [{ choice: { id: "ch", tool: "write_content", title: "Outline for “Dentist SEO”", fields: [], preview: { markdown: "SECRET-OUTLINE" } }, values: { decision: "approve", edited: "SECRET-EDIT" } }],
      artifacts: [{ id: "art", kind: "csv", title: "Dentist keywords", href: "/library/item/7" }],
      plan: { id: "pl_x", approvedAt: "2026-10-12T09:29:00.000Z", steps: [{ title: "Keyword research", tool: "keyword_research", spends: "dataforseo" }, { title: "SERP check", tool: "serp_analyzer", spends: "dataforseo" }] },
      createdAt: AT,
    },
    { id: "u2", role: "user", content: "and the PDF?", createdAt: AT },
    { id: "a2", role: "assistant", content: "", runId: "run_y", runStatus: "interrupted", steps: [], createdAt: AT },
  ],
};

async function seedChat(conversation: ChatConversation, scope: string) {
  await saveConversation(conversation, scope, { final: true });
  await conversationSaved(conversation.id);
}

describe("chat_export and the Markdown it writes", () => {
  before(async () => {
    setToolServiceOverrides(null);
    await seedChat(CONVO, "kelmio.example");
    await seedChat({ ...CONVO, id: "conv-export-other", title: "Another property's chat" }, "other.com");
  });
  after(() => setToolServiceOverrides(null));

  it("Markdown: the user's words, the answers, step lines, approvals, the plan's ticks and links — nothing hidden", () => {
    const md = chatToMarkdown(CONVO, { place: "kelmio.example", exportedAt: new Date(AT) });
    assert.match(md, /^# Best SEO tools for dentists\n\nAI chat about kelmio\.example · started /);
    assert.match(md, /### You · [^\n]+\n> Find keywords for dentists\n> # not a heading of the file\n\n- Attached: keywords\.csv \(12 KB\)\n- Included the page: The Strikers\n- Asked for the tool: Keyword Research/);
    assert.match(md, /\*\*Plan you approved\*\*:\n- \[x\] 1\. Keyword research — costs credits, asked when it ran\n- \[ \] 2\. SERP check — costs credits, asked when it ran \(skipped\)/);
    assert.match(md, /\*\*What I looked at:\*\*\n- Keyword Research · dentist seo — 120 keywords\n- SERP Analyzer · dentist seo \(skipped\)\n- You approved: Outline for “Dentist SEO”\n- You approved: Keyword research for dentist seo/);
    assert.match(md, /Here are the \*\*top keywords\*\*\.\n\n\*\*Made:\*\*\n- CSV: \[Dentist keywords\]\(\/library\/item\/7\)/);
    assert.match(md, /_This answer stopped before it finished: the app was closed\._/);
    for (const secret of ["SECRET-NARRATION", "SECRET-MEMORY", "SECRET-ARGS", "SECRET-NOTE", "SECRET-OUTLINE", "SECRET-EDIT", "run_x", "pl_x", "/reports/strikers"]) {
      assert.ok(!md.includes(secret), `${secret} stays out`);
    }
    assert.equal(chatExportName("Best SEO tools: for dentists?!"), "best-seo-tools-for-dentists.md");
    // The Library card's preview is plain lines, no Markdown symbols.
    assert.equal(chatExcerpt(CONVO), "You: Find keywords for dentists not a heading of the file\nRanknestAI: Here are the top keywords.\nYou: and the PDF?");
    // With a plan, the plan_steps step itself is not repeated under "What I looked at".
    const planned = { ...CONVO, messages: [CONVO.messages[0], { ...CONVO.messages[1], steps: [{ id: "p", kind: "tool" as const, label: "Plan the steps", detail: "Plan approved: 2 steps", status: "done" as const, tool: "plan_steps", startedAt: AT }, ...CONVO.messages[1].steps!] }] };
    assert.ok(!chatToMarkdown(planned, { place: "kelmio.example" }).includes("Plan the steps"));
    assert.equal(chatExportName("—"), "ai-chat.md");
  });

  it("files THIS chat by default in its Brain's Library, with a card; the model reads only the file's name", async () => {
    let filed: RegisterLibraryInput | null = null;
    const real = services().registerLibraryFile;
    setToolServiceOverrides({ registerLibraryFile: async (input: RegisterLibraryInput) => ((filed = input), real(input)) } as never);
    const r = reporter();
    const res = await runTool("chat_export", {}, ctxFor({ conversationId: CONVO.id, report: r.report }));
    assert.match(res.summary.headline, /^Saved: chat “Best SEO tools for dentists” as best-seo-tools-for-dentists\.md \(Library #\d+\)$/);
    assert.match(res.summary.note ?? "", /A Markdown document of this chat \(2 messages from the user/);
    assert.ok(!(res.summary.note ?? "").includes("top keywords"), "the chat's text does not go back to the model");
    assertWithinBudget(res);
    const input = filed as unknown as RegisterLibraryInput;
    assert.equal(input.kind, "md");
    assert.equal(input.origin, "chat");
    assert.equal(input.sourceKind, "chat");
    assert.equal(input.sourceId, CONVO.id);
    assert.equal(input.scope, "kelmio.example");
    assert.match(String(input.buf), /^# Best SEO tools for dentists/);
    const art = r.log.artifacts[0];
    assert.equal(art.kind, "doc");
    assert.match(art.href, /^\/library\/item\/\d+$/);
    const item = await getLibraryItem(String(art.libraryId), "kelmio.example");
    assert.equal(item?.origin, "chat");
    assert.equal(item?.kind, "md");
    assert.equal(item?.title, "Best SEO tools for dentists (chat export)");
    assert.equal(await getLibraryItem(String(art.libraryId), "other.com"), null, "not in another property's Library");
  });

  it("another chat of this property by id or link; another property's chat or an unknown one is not found", async () => {
    setToolServiceOverrides(null);
    const byLink = await runTool("chat_export", { id: `/ai/chat?c=${CONVO.id}` }, ctxFor({ conversationId: "conv-current" }));
    assert.match(byLink.summary.headline, /^(Saved|Already in the Library): chat “Best SEO tools for dentists”/);
    assert.match(byLink.summary.note ?? "", /of that chat/);
    const other = await runTool("chat_export", { id: "conv-export-other" }, ctxFor({ conversationId: "conv-current" }));
    assert.equal(other.summary.headline, "No saved chat “conv-export-other” for this property.");
    const none = await runTool("chat_export", { id: "conv-nope" }, ctxFor({ conversationId: "conv-current" }));
    assert.equal(none.summary.headline, "No saved chat “conv-nope” for this property.");
    const xchat = await runTool("chat_export", {}, ctxFor({ conversationId: "x-thread-not-saved" }));
    assert.equal(xchat.summary.headline, "This chat is not saved in AI chat, so it can't be exported from here.");
  });
});

/* ───────────────────────────── the routes ───────────────────────────── */

const ORIGIN = "http://127.0.0.1:7171";
const req = (method: string, url: string, json?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`${ORIGIN}${url}`, {
    method,
    headers: {
      host: "127.0.0.1:7171",
      ...(method === "GET" ? {} : { "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin" }),
      ...headers,
    },
    body: method === "GET" ? undefined : JSON.stringify(json ?? {}),
  });

describe("GET/POST /api/ai/chat/export", () => {
  before(async () => {
    setToolServiceOverrides(null);
    await seedChat(CONVO, "kelmio.example");
  });

  it("GET downloads the Markdown; POST files it in the chat's own Brain (not the header's); unknown is 404; cross-site is refused", async () => {
    const got = await exportRoute.GET(req("GET", `/api/ai/chat/export?id=${CONVO.id}`));
    assert.equal(got.status, 200);
    assert.equal(got.headers.get("content-type"), "text/markdown; charset=utf-8");
    assert.equal(got.headers.get("content-disposition"), 'attachment; filename="best-seo-tools-for-dentists.md"');
    assert.equal(got.headers.get("x-content-type-options"), "nosniff");
    assert.match(await got.text(), /^# Best SEO tools for dentists/);
    assert.equal((await exportRoute.GET(req("GET", "/api/ai/chat/export?id=conv-missing"))).status, 404);
    assert.equal((await exportRoute.GET(req("GET", "/api/ai/chat/export?id=../../etc"))).status, 404);

    const posted = await exportRoute.POST(req("POST", "/api/ai/chat/export", { id: CONVO.id }, { cookie: "rn_property=sc-domain%3Aother.com" }));
    assert.equal(posted.status, 200);
    const { item } = (await posted.json()) as { item: { id: string; href: string; title: string } };
    assert.match(item.href, /^\/library\/item\/\d+$/);
    assert.equal((await getLibraryItem(item.id, "kelmio.example"))?.sourceId, CONVO.id);
    assert.equal((await exportRoute.POST(req("POST", "/api/ai/chat/export", { id: "conv-missing" }))).status, 404);
    const cross = await exportRoute.POST(req("POST", "/api/ai/chat/export", { id: CONVO.id }, { origin: "https://evil.example", "sec-fetch-site": "cross-site" }));
    assert.equal(cross.status, 403);
  });
});

describe("chat search: titles AND messages", () => {
  before(async () => {
    setToolServiceOverrides(null);
    const at = new Date().toISOString();
    const c = (id: string, title: string, answer: string): ChatConversation => ({
      id,
      title,
      createdAt: at,
      updatedAt: at,
      messages: [
        { id: `${id}-u`, role: "user", content: "a question" },
        { id: `${id}-a`, role: "assistant", content: answer },
      ],
    });
    await seedChat(c("conv-search-1", "Local SEO plan", "Start with the Google Business Profile, then reviews."), "searchscope.example");
    await seedChat(c("conv-search-2", "Zebra crossings", "Nothing about it. 100% sure."), "searchscope.example");
    await seedChat(c("conv-search-3", "Other place", "The Google Business Profile matters here too."), "elsewhere.com");
  });

  it("finds a chat by a word in its answer, with a snippet; titles too; this Brain or all", async () => {
    const hits = await searchChats("business profile", { scope: "searchscope.example" });
    assert.deepEqual(hits.map((h) => [h.id, h.matched]), [["conv-search-1", "content"]]);
    // A short lead before the words (the rail is narrow), from a word's start.
    assert.equal(hits[0].snippet, "…the Google Business Profile, then reviews.");
    const all = await searchChats("business profile", { scope: null });
    assert.deepEqual(all.map((h) => h.id).sort(), ["conv-search-1", "conv-search-3"]);
    const title = await searchChats("zebra", { scope: "searchscope.example" });
    assert.deepEqual(title.map((h) => [h.id, h.matched, h.snippet ?? null]), [["conv-search-2", "title", null]]);
    // The words are literal: "%" and "_" match themselves, never anything.
    assert.deepEqual((await searchChats("100%", { scope: "searchscope.example" })).map((h) => h.id), ["conv-search-2"]);
    assert.deepEqual(await searchChats("%", { scope: "elsewhere.com" }), []);
    assert.equal(likePattern("a_b%c\\"), "%a\\_b\\%c\\\\%");
    assert.equal(snippetAround(`${"x ".repeat(100)}needle here ${"y ".repeat(100)}`, "needle", 40).replace(/[xy ]/g, "").replace(/…/g, ""), "needlehere");
  });

  it("GET /api/ai/chat/search: property → its Brain, all=1 → every chat, empty q → nothing", async () => {
    const one = (await (await searchRoute.GET(req("GET", "/api/ai/chat/search?q=business%20profile&property=https%3A%2F%2Fsearchscope.example%2F"))).json()) as { results: { id: string }[] };
    assert.deepEqual(one.results.map((r) => r.id), ["conv-search-1"]);
    const every = (await (await searchRoute.GET(req("GET", "/api/ai/chat/search?q=business%20profile&all=1"))).json()) as { results: { id: string }[] };
    assert.equal(every.results.length, 2);
    assert.deepEqual(((await (await searchRoute.GET(req("GET", "/api/ai/chat/search?q="))).json()) as { results: unknown[] }).results, []);
    assert.equal((await searchRoute.GET(req("GET", `/api/ai/chat/search?q=${"x".repeat(201)}`))).status, 400);
  });
});

/* ───────────────────────────── job_wait: a General chat's Brand Voice build ───────────────────────────── */

describe("brand_voice_build from a General chat", () => {
  after(() => setToolServiceOverrides(null));

  it("waits on the build it started (on the first site, another Brain); nobody else can follow it", async () => {
    const jobs = new Map<string, { id: string; property: string; status: string; phase: string; done: number; total: number; startedAt: number; reads: number; result?: unknown }>();
    setToolServiceOverrides({
      aiConfigured: async () => false,
      getBrain: async () => null,
      sleep: async () => undefined,
      pollMs: 1,
      findRunningBrandJob: () => null,
      startBrandBuild: (property: string) => {
        const id = `brand-general-${jobs.size + 1}-${Date.now()}`;
        jobs.set(id, { id, property, status: "running", phase: "Capturing site", done: 0, total: 4, startedAt: Date.now(), reads: 0 });
        return id;
      },
      getBrandJob: (id: string) => {
        const j = jobs.get(id);
        if (!j) return null;
        if (++j.reads > 2) Object.assign(j, { status: "done", phase: "Complete", done: 4, result: { property: j.property, name: "Firstsite", source: "sidecar", colors: 3, fonts: 1, banned: 4, hasScreenshot: true, tookMs: 10 } });
        return j;
      },
    } as never);
    // A General chat works on the first connected site: its Brain ("firstsite.example") is not the chat's ("").
    const general = ctxFor({ siteUrl: "sc-domain:firstsite.example", property: "firstsite.example", scope: "" });
    const res = await runTool("brand_voice_build", {}, general);
    assert.equal(res.summary.headline, "Brand Voice built for Firstsite: 3 colours · 1 font · 4 blocked words");
    const id = [...jobs.keys()][0];
    assert.equal(rememberedJob(id)?.scope, "");
    jobs.get(id)!.reads = 0;
    Object.assign(jobs.get(id)!, { status: "running" });
    assert.match((await runTool("job_wait", { job_id: id, kind: "brand" }, general)).summary.headline, /^Brand Voice built for Firstsite/);
    const other = await runTool("job_wait", { job_id: id, kind: "brand" }, ctxFor({ siteUrl: "sc-domain:nobody.com", property: "nobody.com", scope: "nobody.com" }));
    assert.match(other.summary.headline, /^No Brand Voice build with that id is running for this property/);
  });
});
