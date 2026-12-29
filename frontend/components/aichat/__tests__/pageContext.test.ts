// The page-context store and the dashboard's render loop. /dashboard crashed with
// "Maximum update depth exceeded": AiHome reads the offered context (usePageContext) above the insight
// cards that provide it, the cards' view is a new object every render, and every provider change told
// the surfaces — so AiHome rendered, the cards' deps were new, they told the surfaces again, forever.
// The store now compares what is offered before telling anyone. These run the real InsightsTicker and
// usePageContext in one render through the dashboard's hookRunner (whose useSyncExternalStore
// subscribes and re-renders like React's), with a render cap so a loop fails instead of hanging.
// `node components/aichat/__tests__/run.mjs pageContext`.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import * as React from "react";
import type { InsightsResponse } from "@/lib/gsc/insights/types";
import type { PageContext } from "@/lib/ai/attachments/pageContext";
import { mount, peek } from "@/components/dashboard/__tests__/hookRunner";

(globalThis as { React?: typeof React }).React = React;

const registry = await import("../pageContext");
const { InsightsTicker } = await import("@/components/dashboard/InsightsTicker");
const { PropertyProvider } = await import("@/components/providers/PropertyProvider");

const PropertyContext = (peek(PropertyProvider, { children: null }) as { type: unknown }).type;
const SITE = "sc-domain:kelmio.example";
const property = (over: Record<string, unknown> = {}) => ({
  properties: [{ siteUrl: SITE }],
  selected: { siteUrl: SITE },
  connected: true,
  loading: false,
  select: () => {},
  refresh: async () => {},
  ...over,
});

const READY: InsightsResponse = {
  status: "ready",
  property: SITE,
  dataThrough: "2026-10-09",
  computedAt: "2026-10-11T08:00:00.000Z",
  cards: [
    { kind: "declining", subject: "seo tools", change: { text: "-120 clicks" } as never, line: "Lost two places.", askPrompt: "Why did seo tools drop?" },
    { kind: "increasing", subject: "crawl budget", change: { text: "+80 clicks" } as never, askPrompt: "Why did crawl budget grow?" },
    { kind: "research", subject: "Write about log files", askPrompt: "Research log files" },
  ],
};

const realFetch = globalThis.fetch;
const realDocument = (globalThis as { document?: unknown }).document;
afterEach(() => {
  globalThis.fetch = realFetch;
  (globalThis as { document?: unknown }).document = realDocument;
  registry.resetPageContextsForTests();
});

function stubInsights(answer: () => InsightsResponse): void {
  globalThis.fetch = (async () => Response.json(answer())) as typeof fetch;
  (globalThis as { document?: unknown }).document = { hidden: false, addEventListener() {}, removeEventListener() {} };
}

/** Fails the test (instead of hanging it) once one mount has rendered this often. */
const RENDER_CAP = 40;

describe("the dashboard: insight cards offer the page to the prompt box above them", () => {
  it("settles after a handful of renders, offers the cards, and keeps one context object while nothing changes", async () => {
    registry.resetPageContextsForTests();
    stubInsights(() => READY);
    let renders = 0;
    const seen: (PageContext | null)[] = [];
    // AiHome (usePageContext, the chip) and its child InsightsTicker (the provider) in one render: a
    // parent's render renders the child, so the coupling that looped is the same.
    const h = mount(
      () => {
        if (++renders > RENDER_CAP) throw new Error(`render loop: ${renders} renders`);
        const offered = registry.usePageContext();
        seen.push(offered);
        InsightsTicker({ onAsk: () => {} });
        return offered;
      },
      {},
      new Map([[PropertyContext, property()]]),
    );
    await h.settle();
    const settled = renders;
    assert.ok(settled <= 8, `rendered ${settled} times`);
    const offered = h.result;
    assert.ok(offered, "the cards are offered once they arrive");
    assert.equal(offered!.href, "/dashboard");
    assert.equal(offered!.title, "AI Insights · kelmio.example");
    assert.deepEqual(
      offered!.table?.rows.map((r) => r[1]),
      ["seo tools", "crawl budget", "Write about log files"],
    );
    assert.deepEqual(registry.readPageContext(), offered, "the send reads the same thing the chip shows");

    // Parent re-renders that change nothing (typing in the box, the mascot, focus) neither notify nor
    // hand out a new object.
    for (let i = 0; i < 10; i++) h.rerender({});
    await h.settle();
    assert.equal(renders, settled + 10, "one render per re-render, none of its own");
    assert.equal(h.result, offered, "the same context object while the cards are the same");
    h.unmount();
    assert.equal(registry.readPageContext(), null, "leaving the page takes its context away");
  });

  it("a real change of the cards (the header switched property) reaches the chip, then settles again", async () => {
    registry.resetPageContextsForTests();
    const OTHER = "sc-domain:other.example";
    stubInsights(() => READY);
    const contexts = new Map<unknown, unknown>([[PropertyContext, property()]]);
    let renders = 0;
    const h = mount(
      () => {
        if (++renders > RENDER_CAP) throw new Error(`render loop: ${renders} renders`);
        const offered = registry.usePageContext();
        InsightsTicker({ onAsk: () => {} });
        return offered;
      },
      {},
      contexts,
    );
    await h.settle();
    const first = h.result;
    assert.equal(first?.table?.rows.length, 3);

    // The header picker switches to another property, whose engine has one card.
    stubInsights(() => ({ ...READY, property: OTHER, cards: [READY.cards[0]] }));
    contexts.set(PropertyContext, property({ properties: [{ siteUrl: SITE }, { siteUrl: OTHER }], selected: { siteUrl: OTHER } }));
    const before = renders;
    h.rerender({});
    await h.settle();
    assert.ok(renders - before <= 8, `rendered ${renders - before} times after the switch`);
    assert.equal(h.result?.title, "AI Insights · other.example");
    assert.deepEqual(h.result?.table?.rows.map((r) => r[1]), ["seo tools"]);
    assert.notEqual(h.result, first);
    h.unmount();
  });

  it("no cards (demo data, no property) offers nothing, without looping", async () => {
    registry.resetPageContextsForTests();
    stubInsights(() => ({ ...READY, status: "demo", cards: [] }));
    let renders = 0;
    const h = mount(
      () => {
        if (++renders > RENDER_CAP) throw new Error(`render loop: ${renders} renders`);
        const offered = registry.usePageContext();
        InsightsTicker({ onAsk: () => {} });
        return offered;
      },
      {},
      new Map([[PropertyContext, property()]]),
    );
    await h.settle();
    assert.equal(h.result, null);
    assert.ok(renders <= 6, `rendered ${renders} times`);
    h.unmount();
  });
});

describe("the page-context store tells surfaces only about real changes", () => {
  const PAGE: PageContext = { href: "/reports/strikers", title: "Strikers report · kelmio.example", table: { columns: ["Keyword"], rows: [["seo tools"]] } };

  it("a provider reporting a change every render, or registering the same thing twice, notifies nobody", () => {
    registry.resetPageContextsForTests();
    let calls = 0;
    const stop = registry.subscribePageContext(() => calls++);
    const off1 = registry.registerPageContext(() => ({ ...PAGE }));
    assert.equal(calls, 1, "a page arriving is news");
    for (let i = 0; i < 50; i++) registry.pageContextChanged();
    assert.equal(calls, 1, "the same content again is not");
    const off2 = registry.registerPageContext(() => ({ ...PAGE, table: { columns: ["Keyword"], rows: [["seo tools"]] } }));
    assert.equal(calls, 1, "a second provider offering the same is not");
    off2();
    assert.equal(calls, 1, "nor is it leaving while the first still offers the same");
    let rows: (string | number)[][] = [["seo tools"]];
    const off3 = registry.registerPageContext(() => ({ ...PAGE, table: { columns: ["Keyword"], rows } }));
    rows = [["seo tools"], ["crawl budget"]];
    registry.pageContextChanged();
    assert.equal(calls, 2, "a row added is news");
    off3();
    assert.equal(calls, 3, "and so is it going away (back to the first provider's rows)");
    off1();
    assert.equal(calls, 4, "the page leaving is news");
    stop();
  });

  it("a component that calls pageContextChanged on every render does not loop either", async () => {
    registry.resetPageContextsForTests();
    let renders = 0;
    const h = mount(
      () => {
        if (++renders > RENDER_CAP) throw new Error(`render loop: ${renders} renders`);
        const offered = registry.usePageContext();
        registry.usePageContextProvider(() => ({ ...PAGE, facts: [["Rendered", "yes"]] }), [{}]);
        React.useEffect(() => registry.pageContextChanged());
        return offered;
      },
      {},
    );
    await h.settle();
    assert.ok(renders <= 4, `rendered ${renders} times`);
    assert.equal(h.result?.title, PAGE.title);
    h.unmount();
  });
});
