// What the audit pages show for a crawl that read no page (no score, and what went wrong) and for one that read only
// some (its score, and how many it could not read): the report, its details, the cards, the list of crawls.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createElement, type FunctionComponent, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { demoAuditReport } from "@/lib/audit/demo";
import { normalizeReport } from "@/lib/audit/report";
import type { AuditReport as Report } from "@/lib/audit/types";
import type { AuditRunSummary } from "@/lib/audit/runs";
import { auditMetaOf } from "@/lib/history/meta";
import { peek } from "@/components/dashboard/__tests__/hookRunner";

const { PropertyProvider } = await import("@/components/providers/PropertyProvider");
const { AuditReport } = await import("../AuditReport");
const { AuditCard } = await import("../AuditCard");
const { AuditRunsTable } = await import("../AuditRunsTable");

// PropertyProvider does not export its context; the element it returns names it.
const PropertyContext = (peek(PropertyProvider, { children: null }) as unknown as { type: FunctionComponent<{ value: unknown; children?: unknown }> }).type;
const router = { push() {}, replace() {}, prefetch() {}, back() {}, forward() {}, refresh() {} };
const show = (el: ReactElement) =>
  renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never }, createElement(PropertyContext, { value: { property: null, properties: [] } }, el))).replace(/<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
/** As an older version saved it: scored 97 whatever the pages answered. */
function report(domain: string, statuses: number[]): Report {
  const d = demoAuditReport(domain);
  return normalizeReport({ ...d, demo: false, siteHealth: 97, geoScore: 91, grade: "Excellent", pagesCrawled: statuses.length, pages: statuses.map((statusCode, i) => ({ ...d.pages[i], statusCode })) });
}
const run = (r: Report): AuditRunSummary => ({ id: "r1", domain: r.target, scope: "", savedAt: "2026-10-04T10:00:00.000Z", title: r.target, meta: auditMetaOf(r), previous: null, delta: null }) as unknown as AuditRunSummary;
const card = (r: Report) => show(createElement(AuditCard as FunctionComponent<Record<string, unknown>>, { run: run(r), picked: false, onPick() {}, onClientReport() {}, onDelete() {} }));

const nothing = report("gone.example", [0]);
const partly = report("partly.example", [200, 200, 500, 0]);

describe("a crawl that read no page", () => {
  it("shows what went wrong in place of the report, and never a score", () => {
    const text = show(createElement(AuditReport, { report: nothing }));
    assert.match(text, /No page could be read/);
    assert.match(text, /gone\.example didn't answer\. Check that the address is right/);
    assert.match(text, /This audit has no score/);
    assert.doesNotMatch(text, /97|91|Excellent|\bnull\b|NaN/);
  });

  it("says so on its card and in the list of crawls", () => {
    for (const text of [card(nothing), show(createElement(AuditRunsTable, { runs: [run(nothing)], picked: null, onPick() {} }))]) {
      assert.match(text, /No page could be read|No score/);
      assert.doesNotMatch(text, /97|91|Excellent|\bnull\b|NaN/);
    }
    assert.match(card(nothing), /gone\.example didn't answer/);
  });
});

describe("a crawl that read only some pages", () => {
  it("keeps its score and says how many could not be read", () => {
    const text = show(createElement(AuditReport, { report: partly }));
    assert.match(text, /97/);
    assert.match(text, /2 of 4 pages could not be read/);
    assert.match(card(partly), /97/);
    assert.match(card(partly), /2 not read/);
  });
});

describe("a crawl and robots.txt", () => {
  const with_ = (r: Report, robots: Report["crawl"]["robots"]) => normalizeReport({ ...r, crawl: { ...r.crawl, robots } });
  it("says how many addresses were left out, and nothing when none was", () => {
    assert.match(show(createElement(AuditReport, { report: with_(partly, { skipped: 12, home: false, named: false }) })), /12 addresses were left out because of robots\.txt/);
    assert.match(show(createElement(AuditReport, { report: with_(partly, { skipped: 1, home: false, named: false }) })), /1 address was left out because of robots\.txt/);
    assert.doesNotMatch(show(createElement(AuditReport, { report: partly })), /left out because of robots/);
  });
  it("says why a site that keeps the audit out has no score, on the page and on its card", () => {
    const kept = (named: boolean) => with_(report("kept.example", []), { skipped: 1, home: true, named });
    for (const text of [show(createElement(AuditReport, { report: kept(true) })), card(kept(true))]) assert.match(text, /The robots\.txt of kept\.example keeps this app out by name/);
    for (const text of [show(createElement(AuditReport, { report: kept(false) })), card(kept(false))]) assert.match(text, /closes the site to crawlers/);
    assert.doesNotMatch(show(createElement(AuditReport, { report: kept(false) })), /97|91|Excellent|\bnull\b|NaN|0 addresses/);
  });
});
