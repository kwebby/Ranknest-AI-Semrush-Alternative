// The chat run on screen: "Continue where it stopped" only on an interrupted latest
// reply; the approved plan as a checklist that ticks (and folds once the reply is done); the run
// view carrying the plan; the start body's `resume`; the rail's search box asking the server
// (titles and messages) and the chat's export menu. Drawn to HTML with react-dom/server; fetch is
// a stub. `node components/aichat/__tests__/run.mjs chatrun`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as { React?: typeof React }).React = React;

const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
const { MessageList, PlanChecklist } = await import("../Messages");
const { ChatSidebar } = await import("../ChatSidebar");
const { ChatExportMenu } = await import("../ChatExportMenu");
const s = await import("../runState");
const provider = await import("../ChatRunProvider");
const list = await import("../chatList");
const { DEFAULT_SYSTEM_PROMPT } = await import("@/lib/ai/chat");
const { RESUME_MESSAGE } = await import("@/lib/ai/agent/protocol");
type ChatMessage = import("../types").ChatMessage;
type RunView = import("../runState").RunView;
type RunPlan = import("@/lib/ai/agent/protocol").RunPlan;
type RunEvent = import("@/lib/ai/agent/protocol").RunEvent;

const router = { push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
const inApp = (el: React.ReactElement) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never }, el));

const q: ChatMessage = { id: "q", role: "user", content: "Research and report", createdAt: "" };
const a = (over: Partial<ChatMessage> = {}): ChatMessage => ({ id: "a", role: "assistant", content: "", runId: "run_a", createdAt: "", ...over });

function draw(messages: ChatMessage[], view: (m: ChatMessage) => RunView, onContinue?: (m: ChatMessage) => void): string {
  return inApp(
    createElement(MessageList, {
      messages,
      avatar: "mascot",
      viewOf: view,
      activeRunId: null,
      onStop: () => {},
      onConfirm: () => {},
      onChoose: () => {},
      onRetry: () => {},
      ...(onContinue ? { onContinue } : {}),
    }),
  );
}

const ended = (status: RunView["status"]): RunView => ({ ...s.EMPTY_VIEW, status, liveLine: "" });

describe("Continue where it stopped", () => {
  const go = () => {};
  it("shows on the latest reply the app closing cut off — and nowhere else", () => {
    const html = draw([q, a()], () => ended("interrupted"), go);
    assert.match(html, /The app was closed while I was working on this, so it stopped before finishing\./);
    assert.match(html, /<\/svg> Continue where it stopped<\/button>/);
    assert.doesNotMatch(html, /Run again/);
  });

  it("is not offered on a reply that failed, was stopped or finished, nor on an older one, nor where a surface has no continue", () => {
    assert.doesNotMatch(draw([q, a()], () => ({ ...ended("error"), error: { code: "x", message: "The plan limit was reached." } }), go), /Continue where it stopped/);
    assert.match(draw([q, a()], () => ({ ...ended("error"), error: { code: "x", message: "The plan limit was reached." } }), go), /<\/svg> Try again<\/button>/);
    const stopped = draw([q, a()], () => ended("cancelled"), go);
    assert.doesNotMatch(stopped, /Continue where it stopped/);
    assert.match(stopped, /<\/svg> Run again<\/button>/);
    assert.doesNotMatch(draw([q, a({ content: "Done." })], () => ({ ...ended("done"), answer: "Done." }), go), /Continue where it stopped|Run again/);
    // An interrupted reply that is not the latest: no button at all (only the latest reply gets one).
    const older = draw([q, a({ id: "a1", runId: "run_1" }), { ...q, id: "q2" }, a({ id: "a2", runId: "run_2", content: "Later." })], (m) => (m.id === "a1" ? ended("interrupted") : { ...ended("done"), answer: "Later." }), go);
    assert.doesNotMatch(older, /Continue where it stopped/);
    // A surface with no continue (or a reply the server never had) still offers Run again.
    assert.match(draw([q, a()], () => ended("interrupted")), /<\/svg> Run again<\/button>/);
    assert.match(draw([q, a({ runId: undefined })], () => ended("interrupted"), go), /<\/svg> Run again<\/button>/);
  });

  it("sends the resume with the conversation, never without one", () => {
    const opts = { surface: "chat" as const, provider: "openrouter", model: "m", property: null, propertyLabel: null, references: [], systemPrompt: DEFAULT_SYSTEM_PROMPT, useMemory: true, webSearch: false, useKb: false, reasoning: false };
    const body = provider.startBody(RESUME_MESSAGE, { ...opts, resumeRunId: "run_abc" }, "conv-1");
    assert.deepEqual(body.resume, { runId: "run_abc" });
    assert.equal(body.message.content, "Continue where it stopped.");
    assert.equal(provider.startBody(RESUME_MESSAGE, { ...opts, resumeRunId: "run_abc" }, null).resume, undefined);
    assert.equal(provider.startBody("hi", opts, "conv-1").resume, undefined);
  });
});

describe("the approved plan", () => {
  const at = "2026-10-12T10:00:00.000Z";
  const later = "2026-10-12T10:00:05.000Z";
  const plan: RunPlan = {
    id: "pl_1",
    approvedAt: at,
    estimate: "about 2 minutes",
    steps: [
      { title: "Find keyword ideas", tool: "keyword_research", spends: "dataforseo" },
      { title: "Check the top results", tool: "serp_analyzer", spends: "dataforseo" },
      { title: "Write the summary", spends: "free" },
    ],
  };
  const events: RunEvent[] = [
    { type: "run", status: "running", conversationId: "c", seq: 1, at },
    { type: "step", step: { id: "p", kind: "tool", label: "Plan the steps", status: "done", tool: "plan_steps", startedAt: at }, seq: 2, at },
    { type: "plan", plan, seq: 3, at },
    { type: "step", step: { id: "k", kind: "tool", label: "Keyword Research", status: "running", tool: "keyword_research", startedAt: later }, seq: 4, at: later },
    { type: "step", step: { id: "k", kind: "tool", label: "Keyword Research", status: "done", tool: "keyword_research", startedAt: later }, seq: 5, at: later },
    { type: "step", step: { id: "r", kind: "tool", label: "SERP Analyzer", status: "running", tool: "serp_analyzer", startedAt: later }, seq: 6, at: later },
  ];

  it("the run view carries the plan from its event, and from the saved turn", () => {
    const live = s.reduceRun(events);
    assert.deepEqual(live.plan, plan);
    assert.deepEqual(s.viewFromMessage({ content: "", runStatus: "done", plan }).plan, plan);
    assert.equal(s.viewFromMessage({ content: "", runStatus: "done" }).plan, null);
    assert.deepEqual(s.mergeViews({ ...s.EMPTY_VIEW }, s.viewFromMessage({ content: "", plan })).plan, plan);
  });

  it("ticks as the matching steps finish, says costs and states to a screen reader; open while working", () => {
    const view = s.reduceRun(events);
    const html = inApp(createElement(PlanChecklist, { plan, view }));
    assert.match(html, /Plan · 1 of 3 done/);
    assert.match(html, /about 2 minutes/);
    assert.deepEqual([...html.matchAll(/data-plan-step="(\w+)"/g)].map((m) => m[1]), ["done", "running", "todo"]);
    assert.match(html, /1\. Find keyword ideas<\/span><span class="[^"]*"> — DataForSEO credits, asked when it runs<\/span><span class="sr-only"> \(done\)<\/span>/);
    assert.match(html, /<span class="sr-only"> \(in progress\)<\/span>/);
    assert.match(html, /<span class="sr-only"> \(not done yet\)<\/span>/);
    assert.match(html, /aria-expanded="true"/);
    assert.match(html, /animate-spin motion-reduce:animate-none/);
  });

  it("a finished reply folds it to one line (all ticked); the transcript draws it above the steps", () => {
    const doneEvents: RunEvent[] = [
      ...events,
      { type: "step", step: { id: "r", kind: "tool", label: "SERP Analyzer", status: "done", tool: "serp_analyzer", startedAt: later }, seq: 7, at: later },
      { type: "content", round: 3, delta: "Summary.", seq: 8, at: later },
      { type: "run", status: "done", conversationId: "c", seq: 9, at: later },
    ];
    const view = s.reduceRun(doneEvents);
    const html = inApp(createElement(PlanChecklist, { plan, view }));
    assert.match(html, /Plan · 3 of 3 done/);
    assert.match(html, /aria-expanded="false"/);
    assert.doesNotMatch(html, /data-plan-step/);
    const page = draw([q, a()], () => view);
    assert.ok(page.indexOf("data-plan") < page.indexOf("What I looked at"), "the plan sits above the transcript");
  });
});

describe("the rail's search box", () => {
  const base = {
    conversations: [{ id: "c1", title: "Dentist SEO plan", createdAt: new Date().toISOString(), scope: "kelmio.example" }],
    activeId: null,
    loading: false,
    propertyName: "kelmio.example",
    allProperties: false,
    runningIds: new Set<string>(),
    placeOf: (x: string) => x,
    onToggleAll: () => {},
    onRetry: () => {},
    onSelect: () => {},
    onNew: () => {},
    onOpenSettings: () => {},
    onCollapse: () => {},
    onRename: async () => null,
    onDelete: async () => true,
  };

  it("says it searches the messages when the server can, titles otherwise", () => {
    const html = renderToStaticMarkup(createElement(ChatSidebar, { ...base, search: async () => [] }));
    assert.match(html, /placeholder="Search chats…" title="Finds a chat by its title or by anything said in it" aria-label="Search conversations"/);
    assert.match(renderToStaticMarkup(createElement(ChatSidebar, base)), /placeholder="Search conversations…"/);
  });

  it("asks the server for the header property's chats, or all of them, with the words as typed", async () => {
    const asked: string[] = [];
    const f = (async (url: string) => {
      asked.push(url);
      return new Response(JSON.stringify({ results: [{ id: "c9", title: "Local SEO", scope: "kelmio.example", createdAt: "", matched: "content", snippet: "…the Business Profile…" }, null] }), { status: 200 });
    }) as unknown as typeof fetch;
    const hits = await list.searchChatRows("  business profile ", { property: "sc-domain:kelmio.example", all: false }, {}, f);
    assert.deepEqual(hits.map((h) => [h.id, h.snippet]), [["c9", "…the Business Profile…"]]);
    await list.searchChatRows("x", { property: null, all: true }, {}, f);
    await list.searchChatRows("x", { property: null, all: false }, {}, f);
    assert.deepEqual(asked, [
      "/api/ai/chat/search?q=business+profile&property=sc-domain%3Akelmio.example",
      "/api/ai/chat/search?q=x&all=1",
      "/api/ai/chat/search?q=x&property=",
    ]);
    const failing = (async () => new Response("{}", { status: 500 })) as unknown as typeof fetch;
    await assert.rejects(list.searchChatRows("x", { property: null, all: true }, {}, failing));
    assert.equal(list.SEARCH_DEBOUNCE_MS, 250);
  });
});

describe("the chat's export menu", () => {
  it("offers Save to Library and a Markdown download of this chat, as a labelled menu", () => {
    const html = inApp(createElement(ChatExportMenu, { conversationId: "conv 1", defaultOpen: true }));
    assert.match(html, /aria-haspopup="menu" aria-expanded="true"[^>]*aria-label="Export this chat"/);
    assert.match(html, /role="menu" aria-label="Export this chat"/);
    assert.match(html, /<button type="button" role="menuitem" tabindex="-1"[^>]*>.*Save to Library/);
    assert.match(html, /<a role="menuitem" tabindex="-1" href="\/api\/ai\/chat\/export\?id=conv%201" download=""[^>]*>.*Download Markdown/);
  });

  it("is off, and says why, while the reply is being written", () => {
    const html = inApp(createElement(ChatExportMenu, { conversationId: "c", disabled: true }));
    assert.match(html, /disabled=""[^>]*title="Export once the reply is done"/);
    assert.doesNotMatch(html, /role="menu"/);
  });

  it("saving: the item's page back, or why not in words", async () => {
    const ok = (async () => new Response(JSON.stringify({ item: { id: "i", seq: 4, title: "X (chat export)", href: "/library/item/4" } }), { status: 200 })) as unknown as typeof fetch;
    assert.deepEqual(await list.exportChatToLibrary("c", ok), { ok: true, href: "/library/item/4", title: "X (chat export)" });
    const gone = (async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 })) as unknown as typeof fetch;
    assert.deepEqual(await list.exportChatToLibrary("c", gone), { ok: false, error: "That chat no longer exists." });
    const down = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    assert.equal((await list.exportChatToLibrary("c", down)).ok, false);
    assert.equal(list.chatDownloadHref("a/b"), "/api/ai/chat/export?id=a%2Fb");
  });
});

describe("Markdown checklists (the plan card's preview)", () => {
  it("draws boxes, ticked or not, with what each is for a screen reader — and a plain list stays a list", async () => {
    const { Markdown } = await import("../../ui/Markdown");
    const html = inApp(createElement(Markdown, { text: "- [ ] 1. Find keywords — **costs DataForSEO credits**\n- [x] 2. Read Search Console — free" }));
    assert.match(html, /<ul class="space-y-1"><li class="flex items-start gap-2"><span aria-hidden="true" class="[^"]*border-brand-text\/40[^"]*"><\/span><span class="min-w-0 flex-1"><span class="sr-only">To do: <\/span>1\. Find keywords — <strong/);
    assert.match(html, /<span class="sr-only">Done: <\/span>2\. Read Search Console — free/);
    assert.match(html, /<path d="M2\.5 6\.5l2\.2 2\.2L9\.5 3\.8"/);
    assert.doesNotMatch(html, /\[ \]|\[x\]/);
    // Mixed with plain items it is a plain list, as written.
    assert.match(inApp(createElement(Markdown, { text: "- [ ] one\n- two" })), /<ul class="list-disc/);
  });
});
