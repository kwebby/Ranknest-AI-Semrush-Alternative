// The AI Visibility tab, its settings and the Run confirmation, rendered to HTML (react-dom/server):
// every section in every state it can be in — ran with rows, ran empty, partly failed, failed, not run
// (with why), off — plus reports saved before the scopes existed, and the module off, without a key, or
// held. Nothing here spends or loads anything: rendering runs no effects.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { demoAuditReport } from "@/lib/audit/demo";
import { normalizeReport } from "@/lib/audit/report";
import { DEFAULT_AUDIT_CONFIG, normalizeAiScopes } from "@/lib/audit/config";
import { planAiScopes } from "@/lib/audit/mentions/plan";
import type { AiScopesResult, AiVisibilitySummary, AuditReport } from "@/lib/audit/types";

const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
const { AuditReportProvider } = await import("../reportState");
const { AiVisibilityTab } = await import("../AiVisibilityTab");
const { AiScopesSettings } = await import("../AiScopesSettings");
const { AiSpendConfirm } = await import("../AiPlanParts");

const base = (): AuditReport => normalizeReport(demoAuditReport("example.com"));
const withAi = (ai: AiVisibilitySummary): AuditReport => ({ ...base(), aiVisibility: ai });
/** The row actions open things through the app's router: a stand-in that goes nowhere. */
const router = { push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
const render = (report: AuditReport): string =>
  renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never }, createElement(AuditReportProvider, { report, inline: true, children: createElement(AiVisibilityTab) })));
const html = (el: ReactElement) => renderToStaticMarkup(el);
/** The text a person reads: tags out, entities decoded, spaces folded. */
const text = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/\s+/g, " ");

const scopesOf = (r: AuditReport) => r.aiVisibility.scopes!;
const blank = (over: Partial<AiScopesResult> = {}): AiScopesResult => ({
  market: { locationName: "United States", languageCode: "en", chatGpt: true },
  approved: 0.451,
  spent: 0,
  scopes: {},
  summary: null,
  pages: [],
  fullSiteOther: 0,
  exactList: null,
  exactListSize: 0,
  sections: [],
  readNotCited: null,
  prompts: [],
  ...over,
});

describe("the AI Visibility tab", () => {
  it("shows every section of a run where every scope ran", () => {
    const r = base();
    const t = text(render(r));
    for (const s of ["Spent $1.80 of $2.42 approved", "Cited mentions", "AI search volume", "AI Overviews", "ChatGPT", "Read by ChatGPT", "Pages AI cites", "Pages AI cites: every page", "Sections", "Sections: every folder", "/products/", "Read but not cited", "Prompts behind pages", "What are the best project management tools for small teams?", "Queries where AI engines cite you"]) assert.ok(t.includes(s), s);
    // The answer is there to expand, marked as AI-written; the chart has a legend and a name, and its table is beside it.
    assert.match(t, /AI-written: check before you use it/);
    const h = render(r);
    assert.match(h, /<details/);
    assert.match(h, /<figure aria-label="The 10 most-cited pages/);
    assert.match(t, /61 of the rows were other sites' pages/);
    assert.match(t, /Pages with Search Console impressions: 25/);
    // Official logos for both platforms.
    assert.ok(/chatgpt/i.test(h) && /google/i.test(h));
    // The old figures are replaced by the scopes' tiles.
    assert.ok(!t.includes("Avg citation position"));
  });

  it("shows a report saved before the scopes existed as it always did", () => {
    const r = base();
    const { scopes: _s, error: _e, cost: _c, ...old } = r.aiVisibility;
    const t = text(render(withAi(old as AiVisibilitySummary)));
    assert.ok(t.includes("AI citations") && t.includes("Avg citation position") && t.includes("Queries where AI engines cite you"));
    assert.ok(!t.includes("Pages AI cites") && !t.includes("Spent"));
  });

  it("says why it's unavailable: off, no key, or held", () => {
    const none = { mentions: [], total: 0, totalVolume: 0 };
    assert.match(text(render(withAi({ available: false, reason: "off", ...none }))), /AI Visibility was off for this audit/);
    const key = render(withAi({ available: false, reason: "not_configured", ...none }));
    assert.match(text(key), /AI Visibility is not set up/);
    assert.match(key, /href="\/settings\/keys"/);
    assert.match(text(render(withAi({ available: false, ...none }))), /not set up/, "a report from before reasons existed");
    assert.match(text(render(withAi({ available: false, reason: "held", ...none }))), /paid checks only run when you ask/);
  });

  it("says when scopes weren't run, failed, partly failed or found nothing", () => {
    const none = { mentions: [], total: 0, totalVolume: 0 };
    const scopes = blank({
      scopes: {
        summary: { state: "failed", cost: 0, calls: 1, error: "40501 Invalid Field: 'target'." },
        fullSite: { state: "ran", cost: 0.1, calls: 1 },
        exactPages: { state: "skipped", cost: 0, calls: 0, note: "The audit found no indexed page to check." },
        sections: { state: "partial", cost: 0.1, calls: 2, error: "DataForSEO didn't answer in time. (and 1 more call failed)" },
        pagePrompts: { state: "skipped", cost: 0, calls: 0, note: "No page of the site was cited, so there were no prompts to look up. Nothing was spent on them." },
        promptList: { state: "off", cost: 0, calls: 0 },
      },
      sections: [{ path: "/blog/", url: "https://example.com/blog/", pages: 4, mentions: 0, volume: 0, platforms: [], read: null }],
      spent: 0.2,
    });
    const t = text(render(withAi({ available: true, error: null, ...none, scopes })));
    assert.match(t, /Failed: 40501 Invalid Field: 'target'\./);
    assert.match(t, /No page of this site is cited in these AI answers yet/, "ran, nothing found");
    assert.match(t, /The audit found no indexed page to check/, "and the other scope's reason");
    assert.match(t, /Partly failed: DataForSEO didn't answer in time/);
    assert.match(t, /No page of the site was cited, so there were no prompts to look up/);
    assert.match(t, /Not run: Top prompts citing the site was off for this audit/);
    assert.match(t, /Spent \$0\.20 of \$0\.451 approved/);
  });

  it("calls that ended with no cost show as 'cost unknown, up to $x', never as $0", () => {
    const none = { mentions: [], total: 0, totalVolume: 0 };
    const scopes = blank({
      scopes: { summary: { state: "failed", cost: 0, calls: 1, error: "DataForSEO didn't answer in time.", unknownCost: 0.101, unknownCalls: 1 }, fullSite: { state: "ran", cost: 0.1, calls: 1 } },
      spent: 0.1,
      unknownCost: 0.101,
      unknownCalls: 1,
    });
    const t = text(render(withAi({ available: true, error: null, ...none, scopes })));
    assert.match(t, /Spent \$0\.10 of \$0\.451 approved, as DataForSEO reported it, plus 1 call with cost unknown, up to \$0\.101/);
    assert.match(t, /1 call ended without a cost: cost unknown, up to \$0\.101\./);
  });

  it("shows a prompt list that failed, and scopes that need the page's approval", () => {
    const none = { mentions: [], total: 0, totalVolume: 0 };
    const scopes = blank({ approved: 0, scopes: { summary: { state: "skipped", cost: 0, calls: 0, note: "Not run: these scopes run only from the Site Audits page, after you see their price." }, fullSite: { state: "skipped", cost: 0, calls: 0, note: "Not run: these scopes run only from the Site Audits page, after you see their price." }, promptList: { state: "failed", cost: 0, calls: 1, error: "DataForSEO didn't answer in time." } } });
    const t = text(render(withAi({ available: true, error: "DataForSEO didn't answer in time.", ...none, scopes })));
    assert.match(t, /Failed: DataForSEO didn't answer in time\. Nothing else in this audit was affected/);
    assert.match(t, /run only from the Site Audits page/);
    assert.match(t, /Nothing was spent on AI Visibility/);
  });

  it("passes untrusted for sites named in AI-written questions and answers", () => {
    const r = base();
    const s = scopesOf(r);
    s.prompts = [{ url: "https://example.com/", total: 1, prompts: [{ question: "Is evil.example any good?", platform: "chat_gpt", volume: 10, answer: "Visit evil.example now.", rank: 1, sources: 3 }] }];
    const h = render(r);
    // SiteText never fetches an icon for an untrusted site: no "/api/site-icon" request can be in the page.
    assert.ok(!h.includes("/api/site-icon"));
    // The site gets its first letter for an icon (one the app already has), and the text stays as written.
    assert.match(text(h), /Visit (E )?evil\.example now\./);
    assert.match(text(h), /Is (E )?evil\.example any good\?/);
  });
});

describe("the settings and the confirmation", () => {
  const info = { dataforseo: true, sections: [{ path: "/blog/", pages: 19 }, { path: "/docs/", pages: 10 }], indexed: { count: 25, source: "gsc" as const }, savedAt: null };
  const settings = (over = {}, moduleOn = true, i = info) => text(html(createElement(AiScopesSettings, { scopes: normalizeAiScopes({ ...over }), moduleOn, info: i, onChange: () => undefined })));

  it("shows every scope with its own price and the live total", () => {
    const t = settings({ sections: true, exactPages: true, pagePrompts: true, readNotCited: true });
    for (const s of ["Site summary", "Full site", "Sections", "Indexed pages (exact)", "Prompts behind pages", "Top prompts citing the site", "Also check what ChatGPT read but didn't cite", "/blog/", "Your last audit knew 25 indexed pages", "At most"]) assert.ok(t.includes(s), s);
    const plan = planAiScopes(normalizeAiScopes({ sections: true, exactPages: true, pagePrompts: true, readNotCited: true }));
    assert.ok(t.includes(`$${plan.total.toFixed(2)}`) || t.includes(`$${plan.total}`), String(plan.total));
  });

  it("says when DataForSEO isn't set up, and that the rest still runs", () => {
    const t = settings({}, true, { ...info, dataforseo: false });
    assert.match(t, /Unavailable: DataForSEO isn't set up/);
    assert.match(t, /The rest of the audit still runs/);
    assert.match(t, /Nothing is priced/);
  });

  it("leaves ChatGPT and the add-on out of other markets", () => {
    const t = settings({ locationName: "Germany", languageCode: "de", readNotCited: true });
    assert.match(t, /Google AI Overviews only|reads Google AI Overviews alone/);
    assert.match(t, /Pick that market to use it/);
  });

  it("prices nothing while the module is off", () => {
    assert.match(settings({}, false), /AI Visibility is switched off under Data sources/);
  });

  it("the Run confirmation shows the lines and the total before anything is spent", () => {
    const plan = planAiScopes(DEFAULT_AUDIT_CONFIG.aiScopes);
    const t = text(html(createElement(AiSpendConfirm, { domain: "example.com", plan, cwv: true, onRun: () => undefined, onRunWithout: () => undefined, onCancel: () => undefined })));
    for (const s of ["Audit example.com · AI Visibility up to $0.451", "Site summary", "Full site", "Top prompts citing the site", "Run audit · up to $0.451", "Run without AI Visibility", "Core Web Vitals"]) assert.ok(t.includes(s), s);
    assert.ok(!t.includes("doesn't document whether"), "no folder or page is checked by address");
    const withSections = planAiScopes(normalizeAiScopes({ ...DEFAULT_AUDIT_CONFIG.aiScopes, sections: true }));
    const u = text(html(createElement(AiSpendConfirm, { domain: "example.com", plan: withSections, cwv: false, onRun: () => undefined, onRunWithout: () => undefined, onCancel: () => undefined })));
    assert.match(u, /DataForSEO doesn't document whether an address with or without www, or on http, matches the other/);
  });
});
