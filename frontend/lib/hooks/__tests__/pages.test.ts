// What the Knowledge Base and Properties pages say when something fails. Nothing that failed may look as
// if it's running, done, empty or up to date.
//
// "misleading" fails on those pages' old code: a refused sync looked like it was running, and a failed
// one said "just now".
import assert from "node:assert/strict";
import { createElement } from "react";
import { after, beforeEach, describe, it } from "node:test";
import { El, fire, mountTree, type Tree } from "@/components/serp/__tests__/tree";
import { FAILURES } from "./failures";
import { account } from "./property";

const A = { siteUrl: "sc-domain:a.example", displayName: "Site A", type: "Domain" };
const OLD = "2020-01-01T00:00:00.000Z";

/* The browser, before the pages are imported. */
const stored = new Map<string, string>();
const body = { nodeType: 1, appendChild() {}, style: {} };
Object.assign(globalThis, {
  HTMLElement: El,
  Element: El,
  document: { nodeType: 9, activeElement: null, body, documentElement: body, cookie: "", addEventListener() {}, removeEventListener() {}, querySelector: () => null, createElement: () => ({ click() {}, remove() {} }) },
  requestAnimationFrame: (run: () => void) => setImmediate(run),
  cancelAnimationFrame: (at: NodeJS.Immediate) => clearImmediate(at),
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  window: Object.assign(new EventTarget(), {
    localStorage: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) },
    location: { href: "http://localhost:7171/kb", origin: "http://localhost:7171", pathname: "/kb", search: "" },
    history: { pushState() {}, replaceState() {} },
    crypto: globalThis.crypto,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setInterval,
    clearInterval,
    addEventListener() {},
    removeEventListener() {},
  }),
});

const { default: Link } = await import("next/link");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
const { SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime");
const { KnowledgeBaseView } = await import("@/components/kb/KnowledgeBaseView");
const { PropertiesView } = await import("@/components/properties/PropertiesView");
const { IndexationView } = await import("@/components/reports/IndexationView");

type Answers = Record<string, (url: URL) => Response>;
describe("when something fails", () => {
  let answers: Answers = {};
  let asked: string[] = [];
  const pages: Tree[] = [];
  const NORMAL: Answers = {
    "GET /api/kb/properties": () => Response.json({ configured: true, semantic: false, properties: [{ property: A.siteUrl, pages: 3, chunks: 9, tokens: 90, lastSync: OLD }] }),
    "GET /api/kb": () => Response.json({ property: A.siteUrl, configured: true, semantic: false, pages: 3, chunks: 9, tokens: 90, lastSync: OLD }),
    "GET /api/kb/pages": () => Response.json({ pages: [{ url: "https://a.example/guide", title: "The guide", chunkCount: 3, wordCount: 90, tokenCount: 90, fetchedAt: OLD }] }),
    "GET /api/kb/sync": () => Response.json({ id: "job-1", status: "running", phase: "Reading pages", done: 1, total: 3 }),
    "GET /api/gsc/auth/status": () => Response.json({ connected: true, liveConfigured: true, email: "me@example.com" }),
    "GET /api/gsc/reports": () => Response.json({ generatedAt: OLD }),
    "GET /api/brand/properties": () => Response.json({ properties: [] }),
  };
  beforeEach(() => {
    for (const page of pages.splice(0)) page.unmount();
    asked = [];
    answers = { ...NORMAL };
    Object.assign(account, { properties: [A], selected: A, connected: true, loading: false, refreshed: 0 });
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost:7171");
      const name = `${init?.method ?? "GET"} ${url.pathname}`;
      asked.push(name);
      assert.ok(answers[name], `the test answers ${name}`);
      return answers[name](url);
    }) as typeof fetch;
  });
  after(() => {
    for (const page of pages) page.unmount();
  });

  async function show(view: () => unknown, search = ""): Promise<Tree> {
    const router = { push() {}, replace() {}, prefetch() {}, refresh() {}, back() {}, forward() {} };
    const page = mountTree(
      createElement(AppRouterContext as never, { value: router } as never, createElement(SearchParamsContext as never, { value: new URLSearchParams(search) } as never, createElement(view as never))),
      new Map([[Link, "a"]]),
    );
    pages.push(page);
    await page.settle();
    return page;
  }
  const button = (page: Tree, name: RegExp) => page.root.all.filter((el) => el.tag === "button" && name.test(el.name));
  async function press(page: Tree, name: RegExp, at = 0) {
    const el = button(page, name)[at];
    assert.ok(el, `there's a button called ${name}`);
    assert.ok(!el.props.disabled, `${name} can be pressed`);
    fire(el, "onClick");
    await page.settle();
  }

  for (const [name, failure] of Object.entries(FAILURES)) {
    const says = (page: Tree, otherwise: string) => assert.ok(page.root.text.includes(failure.says ?? otherwise), `${failure.says ?? otherwise}\n${page.root.text}`);

    it(`misleading | Knowledge Base: a sync that didn't start isn't running: ${name}`, async () => {
      answers["POST /api/kb/sync"] = failure.answer;
      const page = await show(KnowledgeBaseView, `kb=${A.siteUrl}`);
      await press(page, /^Refresh$/);
      says(page, "That sync didn't start. Try again.");
      assert.doesNotMatch(page.root.text, /Indexing…|Starting/);
      assert.ok(!button(page, /^Refresh$/)[0].props.disabled, "it can be tried again");
      await new Promise((r) => setTimeout(r, 1700));
      assert.ok(!asked.includes("GET /api/kb/sync"), "nothing is checked for progress");
    });

    it(`misleading | Properties: a sync that failed never says "just now": ${name}`, async () => {
      answers["POST /api/gsc/sync"] = failure.answer;
      const page = await show(PropertiesView);
      const before = page.root.text;
      assert.doesNotMatch(before, /just now/);
      await press(page, /^Sync reports now for/);
      assert.doesNotMatch(page.root.text, /just now/);
      says(page, "Couldn't sync a.example. Try again.");
      assert.match(page.root.text, /Not synced/);
      assert.match(page.root.text, /a\.example/, "it says which site");
      assert.equal(account.refreshed, name.startsWith("404") ? 1 : 0);
    });

    it(`Knowledge Base: a search that failed isn't "no matches", and keeps what was typed: ${name}`, async () => {
      answers["POST /api/kb/search"] = failure.answer;
      const page = await show(KnowledgeBaseView, `kb=${A.siteUrl}`);
      const field = () => page.root.all.find((el) => el.tag === "input" && /Ask something/.test(String(el.props.placeholder)))!;
      fire(field(), "onChange", { target: { value: "how to pack" } });
      await page.settle();
      await press(page, /^Search$/);
      says(page, "The search didn't work");
      assert.doesNotMatch(page.root.text, /No matches/);
      assert.equal(field().props.value, "how to pack");
    });

    it(`Knowledge Base: one that wasn't cleared keeps its pages: ${name}`, async () => {
      answers["DELETE /api/kb"] = failure.answer;
      const page = await show(KnowledgeBaseView, `kb=${A.siteUrl}`);
      await press(page, /^Clear$/);
      const dialog = page.root.all.find((el) => el.props.role === "alertdialog" || el.props.role === "dialog");
      assert.ok(dialog, "it asks first");
      const confirm = dialog.all.filter((el) => el.tag === "button" && /delete|clear/i.test(el.name)).pop();
      assert.ok(confirm);
      fire(confirm, "onClick");
      await page.settle();
      says(page, "The knowledge base wasn't cleared. Try again.");
      assert.match(page.root.text, /The guide/);
    });

    it(`Knowledge Base: one that couldn't be loaded doesn't look empty: ${name}`, async () => {
      answers["GET /api/kb"] = answers["GET /api/kb/pages"] = failure.answer;
      const page = await show(KnowledgeBaseView, `kb=${A.siteUrl}`);
      says(page, "This knowledge base couldn't be loaded.");
      assert.doesNotMatch(page.root.text, /No pages indexed yet/);
    });

    it(`Knowledge Base: when only its pages fail, the rest still shows: ${name}`, async () => {
      answers["GET /api/kb/pages"] = failure.answer;
      const page = await show(KnowledgeBaseView, `kb=${A.siteUrl}`);
      says(page, "Its pages couldn't be loaded.");
      assert.match(page.root.text, /Chunks ?9/);
    });

    it(`Knowledge Base: a list that couldn't be loaded doesn't say there are none: ${name}`, async () => {
      answers["GET /api/kb/properties"] = failure.answer;
      const page = await show(KnowledgeBaseView);
      says(page, "Your knowledge bases couldn't be loaded.");
      assert.doesNotMatch(page.root.text, /No knowledge bases yet/);
    });

    it(`Properties: a last sync that couldn't be read isn't "Never": ${name}`, async () => {
      answers["GET /api/gsc/reports"] = failure.answer;
      const page = await show(PropertiesView);
      assert.match(page.root.text, /Couldn't check/);
      assert.doesNotMatch(page.root.text, /Never/);
    });

    it(`Properties: a connection that couldn't be checked isn't "not connected": ${name}`, async () => {
      answers["GET /api/gsc/auth/status"] = failure.answer;
      const page = await show(PropertiesView);
      says(page, "The connection to Google couldn't be checked.");
      assert.doesNotMatch(page.root.text, /Connect Google Search Console|Not connected to Google yet/);
      await press(page, /^Try again$/);
    });
  }

  for (const late of ["report", "refusal"] as const) {
    it(`other site | Indexation: one site's late ${late} never shows under another, or replaces its report`, async () => {
      const B = { siteUrl: "sc-domain:b.example", displayName: "Site B" };
      const reportOf = (siteUrl: string, name: string) => ({
        siteUrl,
        displayName: siteUrl,
        generatedAt: OLD,
        sitemaps: [],
        totals: {},
        quota: { usedToday: 0, limit: 2000 },
        pages: [{ url: `https://${name}.example/only-${name}`, inSitemap: true, impressions: 5, clicks: 1, status: "indexed" }],
      });
      const waiting = new Map<string, (res: Response) => void>();
      account.properties = [A, B as typeof A];
      const usual = globalThis.fetch;
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), "http://localhost:7171");
        if (url.pathname !== "/api/gsc/indexation") return usual(input, init);
        return new Promise<Response>((resolve) => waiting.set(url.searchParams.get("property")!, resolve));
      }) as typeof fetch;
      const page = await show(IndexationView);
      account.selected = B;
      page.rerender(
        createElement(AppRouterContext as never, { value: { push() {}, replace() {}, prefetch() {}, refresh() {}, back() {}, forward() {} } } as never, createElement(SearchParamsContext as never, { value: new URLSearchParams() } as never, createElement(IndexationView))),
      );
      await page.settle();
      waiting.get(B.siteUrl)!(Response.json(reportOf(B.siteUrl, "b")));
      await page.settle();
      assert.match(page.root.text, /only-b/);
      waiting.get(A.siteUrl)!(late === "report" ? Response.json(reportOf(A.siteUrl, "a")) : FAILURES["404 unknown_property"].answer());
      await page.settle();
      assert.match(page.root.text, /only-b/, "this site's report stays");
      assert.doesNotMatch(page.root.text, /only-a|own words about this site/);
    });
  }

  it("Knowledge Base: a sync that started shows its progress", async () => {
    answers["POST /api/kb/sync"] = () => Response.json({ jobId: "job-1" });
    const page = await show(KnowledgeBaseView, `kb=${A.siteUrl}`);
    await press(page, /^Refresh$/);
    assert.match(page.root.text, /Indexing…/);
    await new Promise((r) => setTimeout(r, 1700));
    assert.match(page.root.text, /Reading pages/);
  });
  it("Knowledge Base: a sync the app no longer has stops, and says so", async () => {
    answers["POST /api/kb/sync"] = () => Response.json({ jobId: "job-1" });
    answers["GET /api/kb/sync"] = () => Response.json({ error: "not_found" }, { status: 404 });
    const page = await show(KnowledgeBaseView, `kb=${A.siteUrl}`);
    await press(page, /^Refresh$/);
    await new Promise((r) => setTimeout(r, 1700));
    assert.match(page.root.text, /The app no longer has this sync/);
    assert.doesNotMatch(page.root.text, /Indexing…/);
  });
  it("Properties: a sync that worked shows its own time", async () => {
    answers["POST /api/gsc/sync"] = () => Response.json({ ok: true, generatedAt: new Date().toISOString() });
    const page = await show(PropertiesView);
    await press(page, /^Sync reports now for/);
    assert.match(page.root.text, /just now/);
  });
});
