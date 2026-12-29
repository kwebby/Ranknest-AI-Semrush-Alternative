// The Overview's details panel and extra views: the panel learns which cards are on screen without
// starting a render loop, the same cards stay selected across refreshes, every kind has one board
// column, the two periods and their dates come from the data, and nothing here asks for anything
// beyond the insights themselves.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { InsightCard, InsightsResponse } from "@/lib/gsc/insights/types";
import { mount, peek } from "./hookRunner";
import { BOARD, KIND_ORDER, cardKey, detailRows, hasBothPeriods, pagePath, periodLabels, pointDay, selectedCard } from "../home";
import { PeriodChart, PeriodSpark } from "../PeriodChart";
import { InsightDetails } from "../InsightDetails";
import { InsightBoard, InsightLines } from "../InsightViews";

(globalThis as { React?: typeof React }).React = React;

const { InsightsTicker } = await import("../InsightsTicker");
const { PropertyProvider } = await import("@/components/providers/PropertyProvider");
const PropertyContext = (peek(PropertyProvider, { children: null }) as { type: unknown }).type;
const SITE = "sc-domain:kelmio.example";

const eightWeeks = Array.from({ length: 56 }, (_, i) => (i < 28 ? 30 : 20));
const declining: InsightCard = {
  kind: "declining",
  subject: "seo tools",
  change: { metric: "clicks", from: 862, to: 748, text: "862 → 748 clicks · pos 6.3 → 6.8" },
  cause: "ranking",
  series: eightWeeks,
  seriesMetric: "clicks",
  more: 12,
  href: "/reports/search-trends",
  page: "https://kelmio.example/blog/seo-tools?a=1",
  line: "It slipped half a place.",
  askPrompt: "Why did seo tools drop?",
  top: [
    { subject: "seo tools", change: { metric: "clicks", from: 862, to: 748, text: "862 → 748 clicks" } },
    { subject: "seo audit", change: { metric: "clicks", from: 90, to: 40, text: "90 → 40 clicks · pos 4 → 9" } },
  ],
};
const research: InsightCard = { kind: "research", subject: "Check evil-host.example first", askPrompt: "Research it" };

const realFetch = globalThis.fetch;
const realDocument = (globalThis as { document?: unknown }).document;
afterEach(() => {
  globalThis.fetch = realFetch;
  (globalThis as { document?: unknown }).document = realDocument;
});

describe("the details panel", () => {
  it("is told about the cards once, so a page that keeps them in its state can't loop", async () => {
    const asked: string[] = [];
    const answer: InsightsResponse = { status: "ready", property: SITE, dataThrough: "2026-11-28", computedAt: null, cards: [declining, research] };
    globalThis.fetch = (async (url: string) => {
      asked.push(String(url));
      return Response.json(answer);
    }) as typeof fetch;
    (globalThis as { document?: unknown }).document = { hidden: false, addEventListener() {}, removeEventListener() {} };
    const property = { properties: [{ siteUrl: SITE }], selected: { siteUrl: SITE }, connected: true, loading: false, select() {}, refresh: async () => {} };
    let renders = 0;
    let told = 0;
    // As AiHome does: the cards go into the parent's state, and its render renders the ticker again.
    const h = mount(
      () => {
        if (++renders > 40) throw new Error(`render loop: ${renders} renders`);
        const [shown, setShown] = React.useState<{ cards: InsightCard[] }>({ cards: [] });
        const onShown = React.useCallback((next: { cards: InsightCard[] }) => {
          told += 1;
          setShown(next);
        }, []);
        InsightsTicker({ onAsk: () => {}, onShown, layout: "board" });
        return shown;
      },
      {},
      new Map([[PropertyContext, property]]),
    );
    await h.settle();
    assert.deepEqual(h.result.cards.map((c) => c.subject), ["seo tools", "Check evil-host.example first"]);
    const settled = told;
    assert.ok(renders <= 10, `rendered ${renders} times`);
    for (let i = 0; i < 10; i++) h.rerender({});
    await h.settle();
    assert.equal(told, settled, "typing in the box tells it nothing new");
    assert.deepEqual(asked.map((u) => u.split("?")[0]), ["/api/insights"], "one read, and nothing else");
    h.unmount();
  });

  it("keeps the selected card across a refresh, and falls back to the first", () => {
    const refreshed = [{ ...research }, { ...declining, line: "A new note." }];
    assert.equal(selectedCard(refreshed, cardKey(declining))?.line, "A new note.");
    assert.equal(selectedCard(refreshed, "declining:gone")?.kind, "research");
    assert.equal(selectedCard(refreshed, null)?.kind, "research");
    assert.equal(selectedCard([], cardKey(declining)), null);
  });

  it("lists each fact under its own name", () => {
    assert.deepEqual(detailRows(declining), [
      { label: "Clicks", value: "862 → 748 (−114)" },
      { label: "Position", value: "6.3 → 6.8" },
      { label: "Why", value: "Ranking dropped" },
    ]);
    const fresh: InsightCard = { kind: "new_keyword", subject: "x", askPrompt: "x", firstSeen: "2026-11-09", change: { metric: "impressions", from: null, to: 1140, text: "1,140 impressions · pos 11.8 · first seen 9 Nov" } };
    assert.deepEqual(detailRows(fresh), [
      { label: "Impressions", value: "1,140" },
      { label: "Position", value: "11.8" },
      { label: "First seen", value: "9 Nov" },
    ]);
    assert.deepEqual(detailRows(research), []);
    assert.equal(pagePath("https://kelmio.example/blog/seo-tools?a=1"), "/blog/seo-tools?a=1");
    assert.equal(pagePath("/already/a/path"), "/already/a/path");
  });

  it("offers the other items of its kind, the full list, and an Ask AI that says it doesn't send", () => {
    const out = renderToStaticMarkup(createElement(InsightDetails, { card: declining, site: "kelmio.example", onAsk: () => {} }));
    assert.equal(out.split("seo audit").length - 1, 1);
    assert.ok(out.includes("90 → 40 clicks") && !out.includes("pos 4 → 9<"));
    assert.match(out, /href="\/reports\/search-trends"[^>]*>See all 13</);
    assert.ok(out.includes("Fills the prompt box. It doesn&#x27;t send."));
    const none = renderToStaticMarkup(createElement(InsightDetails, { card: null, site: null, onAsk: () => {} }));
    assert.ok(none.includes("None to show") && !none.includes("<button"));
  });

  it("never fetches the icon of a site the AI named", () => {
    for (const out of [
      renderToStaticMarkup(createElement(InsightDetails, { card: research, site: null, onAsk: () => {} })),
      renderToStaticMarkup(createElement(InsightBoard, { cards: [research], selected: null, onAsk: () => {} })),
      renderToStaticMarkup(createElement(InsightLines, { cards: [research], selected: null, onAsk: () => {} })),
    ]) {
      const icons = out.match(/data-site-icon="[^"]*"/g) ?? [];
      assert.ok(icons.length > 0, "it has an icon");
      for (const icon of icons) assert.equal(icon, 'data-site-icon="saved"');
    }
  });
});

describe("the extra views", () => {
  it("give every kind of insight exactly one board column", () => {
    assert.deepEqual(BOARD.flatMap((l) => l.kinds).sort(), [...KIND_ORDER].sort());
  });

  it("show the numbers in a table under the charts", () => {
    const out = renderToStaticMarkup(createElement(InsightLines, { cards: [declining, research], selected: null, onAsk: () => {}, through: "2026-11-28" }));
    assert.equal(out.split("<tbody>")[1].split("<tr").length - 1, 2, "a row for every card, with or without a chart");
    assert.ok(out.includes("1 to 28 Nov") && out.includes("4 to 31 Oct"));
  });

  it("name the two periods and each day from the last day of data", () => {
    assert.deepEqual(periodLabels("2026-11-28"), { previous: "4 to 31 Oct", current: "1 to 28 Nov" });
    assert.deepEqual(periodLabels("2026-12-03"), { previous: "9 Oct to 5 Nov", current: "6 Nov to 3 Dec" });
    assert.equal(periodLabels("not a day"), null);
    assert.equal(periodLabels(null), null);
    assert.equal(pointDay("2026-11-28", 55, 56), "28 Nov");
    assert.equal(pointDay("2026-11-28", 0, 56), "4 Oct");
    assert.equal(pointDay(null, 0, 56), null);
  });

  it("draw zero on the chart's 0 line, and position 1 at the top", () => {
    const line = (points: number[], invert: boolean) =>
      /<path d="(M [\d.]+ [\d.]+ L[^"]+)"/.exec(renderToStaticMarkup(createElement(PeriodChart, { points, invert, label: "x", unit: "clicks", through: "2026-11-28" })))?.[1] ?? "";
    assert.equal(line([0, 10], false), "M 0.00 34.00 L 100.00 0.00");
    assert.equal(line([1, 9], true), "M 0.00 0.00 L 100.00 34.00");
  });

  it("draw the earlier period dashed only when both periods are there, joined to the current one", () => {
    assert.equal(hasBothPeriods(eightWeeks), true);
    const both = renderToStaticMarkup(createElement(PeriodSpark, { points: eightWeeks, label: "x" }));
    const lines = [...both.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(lines.length, 2);
    assert.ok(both.includes("stroke-dasharray"));
    assert.equal(lines[0].split("L").pop()?.trim(), lines[1].split("L")[0].replace("M", "").trim(), "no gap between them");
    const one = renderToStaticMarkup(createElement(PeriodSpark, { points: [1, 2, 3], label: "x" }));
    assert.equal([...one.matchAll(/<path /g)].length, 1);
    assert.ok(!one.includes("stroke-dasharray"));
    assert.equal(renderToStaticMarkup(createElement(PeriodSpark, { points: [1], label: "x" })), "");
  });
});
