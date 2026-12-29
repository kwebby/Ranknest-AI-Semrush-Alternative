// Whose report the Internal Links page shows, and what it says when something fails.
//
// "other site" and "misleading" fail on the page's code before this fix: one site's crawl showed under
// another site's name, the demo showed for a site that was refused or whose saved crawls couldn't be
// read, AI Auto-Link used the sidebar's site with the report's pages, and failures looked like
// empty lists, raw codes or a crawl that never ends.
import assert from "node:assert/strict";
import { createElement } from "react";
import { afterEach, beforeEach, describe, it } from "node:test";
import { El, fire, mountTree, type Tree } from "@/components/serp/__tests__/tree";
import { account } from "@/lib/hooks/__tests__/property";

const A = { siteUrl: "sc-domain:a.example", displayName: "Site A", type: "Domain" };
const B = { siteUrl: "sc-domain:b.example", displayName: "Site B", type: "Domain" };
const RUN_A = "11111111-1111-4111-8111-111111111111";
const RUN_B = "22222222-2222-4222-8222-222222222222";
const RUN_NEW = "33333333-3333-4333-8333-333333333333";

/* The browser, before the page is imported. */
let address = "";
const body = { nodeType: 1, appendChild() {}, style: {} };
Object.assign(globalThis, {
  HTMLElement: El,
  Element: El,
  document: { nodeType: 9, activeElement: null, body, documentElement: body, cookie: "", addEventListener() {}, removeEventListener() {}, querySelector: () => null, createElement: () => ({ click() {}, remove() {}, getContext: () => null }) },
  requestAnimationFrame: (run: () => void) => setImmediate(run),
  cancelAnimationFrame: (at: NodeJS.Immediate) => clearImmediate(at),
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  window: Object.assign(new EventTarget(), {
    localStorage: { getItem: () => null, setItem() {} },
    location: {
      get href() {
        return `http://localhost:7171/seo/internal-links${address}`;
      },
      origin: "http://localhost:7171",
      pathname: "/seo/internal-links",
      get search() {
        return address;
      },
    },
    history: { pushState() {}, replaceState: (_a: unknown, _b: unknown, to: string) => void (address = new URL(to, "http://localhost:7171").search) },
    crypto: globalThis.crypto,
    // A wide window: the details panel shows beside the report.
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setInterval,
    clearInterval,
    addEventListener() {},
    removeEventListener() {},
  }),
});

const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
const { SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime");
const { InternalLinksView } = await import("@/components/internal-links/InternalLinksView");
const { demoMap } = await import("@/lib/internal-links/demo");
const { shortDate } = await import("@/components/internal-links/parts");
const { LinkDetails } = await import("@/components/internal-links/LinkDetails");
const { default: InboundLinker } = await import("@/components/internal-links/InboundLinker");
const { SITE_REFUSED_EVENT } = await import("@/lib/siteData");
const { buildLinkMapModel } = await import("@/lib/internal-links/linkmap");

const A_DAY = "2026-11-02T09:00:00.000Z";
const B_DAY = "2026-11-20T09:00:00.000Z";
const NEW_DAY = "2026-11-28T09:00:00.000Z";
/** A real (not demo) crawl of a site, crawled on `day`. */
const crawlOf = (site: string, day: string) => ({ ...demoMap(), property: site, demo: false, generatedAt: day });
const runOf = (id: string, site: string, day: string) => ({ id, property: site, source: "sitemap", pages: 3, orphans: 1, opportunities: 2, createdAt: day });
const crawled = (day: string) => `Crawled ${shortDate(day)}`;

type Reply = [number, unknown] | (() => [number, unknown] | Promise<[number, unknown]>);
const REFUSED: [number, unknown] = [404, { error: "unknown_property", message: "This Google account doesn't have that site. Nothing was read or changed." }];
const UNREADABLE: [number, unknown] = [503, { error: "saved_unavailable", message: "Your saved crawls couldn't be read. Nothing was changed. Try again, or restart RanknestAI if it keeps happening." }];

describe("Internal Links: whose report it is", () => {
  let answers: Record<string, Reply> = {};
  let asked: { key: string; body: unknown }[] = [];
  const pages: Tree[] = [];

  beforeEach(() => {
    address = "";
    asked = [];
    answers = {
      "GET runs": [200, { runs: [runOf(RUN_A, A.siteUrl, A_DAY), runOf(RUN_B, B.siteUrl, B_DAY)] }],
      "GET runs?property": [200, { runs: [] }],
      [`GET saved?id=${RUN_A}`]: [200, { map: crawlOf(A.siteUrl, A_DAY) }],
      [`GET saved?id=${RUN_B}`]: [200, { map: crawlOf(B.siteUrl, B_DAY) }],
      "GET saved?property": [200, { map: crawlOf(A.siteUrl, A_DAY) }],
    };
    Object.assign(account, { properties: [A, B], selected: A, connected: true, loading: false, refreshed: 0 });
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost:7171");
      const name = url.pathname.replace("/api/internal-links/", "");
      const query = url.searchParams.has("id") && name === "saved" ? `?id=${url.searchParams.get("id")}` : url.searchParams.has("property") ? "?property" : "";
      const key = `${init?.method ?? "GET"} ${name}${query}`;
      asked.push({ key, body: init?.body ? JSON.parse(String(init.body)) : null });
      const reply = answers[key];
      assert.ok(reply, `the test answers ${key}`);
      const [status, json] = typeof reply === "function" ? await reply() : reply;
      return Response.json(json, { status });
    }) as typeof fetch;
  });
  afterEach(() => {
    for (const page of pages.splice(0)) page.unmount();
  });

  async function show(search = ""): Promise<Tree> {
    address = search ? `?${search}` : "";
    const router = { push() {}, replace() {}, prefetch() {}, refresh() {}, back() {}, forward() {} };
    const page = mountTree(
      createElement(AppRouterContext as never, { value: router } as never, createElement(SearchParamsContext as never, { value: new URLSearchParams(search) } as never, createElement(InternalLinksView))),
    );
    pages.push(page);
    await page.settle();
    return page;
  }
  const buttons = (page: Tree, name: RegExp) => page.root.all.filter((el) => el.tag === "button" && name.test(el.name));
  async function press(page: Tree, name: RegExp, at = 0) {
    const el = buttons(page, name)[at];
    assert.ok(el, `there's a button called ${name}\n${page.root.text}`);
    assert.ok(!el.props.disabled, `${name} can be pressed`);
    fire(el, "onClick");
    await page.settle();
  }
  /** The gallery's cards name their buttons in their titles. */
  async function pressTitled(page: Tree, title: string) {
    const el = page.root.all.find((e) => e.tag === "button" && e.props.title === title);
    assert.ok(el, `there's a button titled ${title}\n${page.root.text}`);
    assert.ok(!el.props.disabled, `${title} can be pressed`);
    fire(el, "onClick");
    await page.settle();
  }
  /** The site name the report is under (its title). */
  const titled = (page: Tree, name: string) => assert.ok(underName(page, name), `the report is under ${name}\n${page.root.text.slice(0, 400)}`);
  /** After the Properties button: the site's icon (its first letter here), then its name. */
  const underName = (page: Tree, name: string) => new RegExp(`Properties[A-Z]?${name.replace(/\./g, "\\.")}`).test(page.root.text);
  const wait = async (page: Tree, ms: number) => {
    await new Promise((r) => setTimeout(r, ms));
    await page.settle();
  };
  const sayNoDemo = (page: Tree) => {
    assert.doesNotMatch(page.root.text, /Demo report|Sample data|demo report/, "no demo or sample data");
    assert.doesNotMatch(page.root.text, new RegExp(crawled(A_DAY)), "no crawl at all");
  };

  for (const [why, reply, says] of [
    ["can't be read", UNREADABLE, "Your saved crawls couldn't be read."],
    ["is refused", REFUSED, "This Google account doesn't have that site."],
  ] as const) {
    it(`misleading | a site whose saved crawl ${why} shows why, never the demo`, async () => {
      answers["GET saved?property"] = reply;
      const page = await show("tab=overview");
      assert.ok(page.root.text.includes(says), page.root.text.slice(0, 500));
      sayNoDemo(page);
      assert.doesNotMatch(page.root.text, /unknown_property|saved_unavailable/, "never a raw code");
    });
  }

  it("a site that was never crawled shows the demo, said to be the demo and not that site's", async () => {
    answers["GET saved?property"] = [200, { map: null }];
    const page = await show("tab=overview");
    assert.match(page.root.text, /a\.example hasn.t been crawled yet, so this is the demo report with sample data/);
    assert.match(page.root.text, /Demo report/);
  });

  it("other site | a crawl opened by its address is under its own site's name, never the selected one's", async () => {
    let open!: (value: [number, unknown]) => void;
    answers[`GET saved?id=${RUN_B}`] = () => new Promise((r) => (open = r));
    const page = await show(`tab=overview&run=${RUN_B}`);
    assert.ok(!underName(page, "a.example"), "not under the selected site while it loads");
    assert.doesNotMatch(page.root.text, new RegExp(crawled(A_DAY)), "and not the selected site's crawl");
    open([200, { map: crawlOf(B.siteUrl, B_DAY) }]);
    await page.settle();
    titled(page, "b.example");
    assert.ok(page.root.text.includes(crawled(B_DAY)));
  });

  it("other site | a crawl that can't be opened by its address shows why, never the selected site's crawl or the demo", async () => {
    answers[`GET saved?id=${RUN_B}`] = UNREADABLE;
    const page = await show(`tab=overview&run=${RUN_B}`);
    assert.ok(page.root.text.includes("Your saved crawls couldn't be read."), page.root.text.slice(0, 500));
    sayNoDemo(page);
    assert.ok(!underName(page, "a.example"));
  });

  it("other site | B's crawl finishing never replaces A's report, and its progress isn't shown on A's", async () => {
    let polls = 0;
    answers["POST job"] = [200, { jobId: "job-b" }];
    answers["GET status"] = () => {
      polls += 1;
      return polls < 2
        ? [200, { status: "running", phase: "Crawling pages", done: 1, total: 3, error: null, map: null, runId: null, saved: "unknown" }]
        : [200, { status: "done", phase: "Done", done: 3, total: 3, error: null, map: crawlOf(B.siteUrl, NEW_DAY), runId: RUN_NEW, saved: "yes" }];
    };
    const page = await show();
    await pressTitled(page, "Re-crawl b.example");
    await press(page, /^Properties$/);
    await pressTitled(page, "Open the a.example report");
    titled(page, "a.example");
    await wait(page, 3600);
    assert.ok(polls >= 2, "B's crawl finished");
    titled(page, "a.example");
    assert.ok(page.root.text.includes(crawled(A_DAY)), "A's crawl stays");
    assert.doesNotMatch(page.root.text, new RegExp(crawled(NEW_DAY)), "B's never shows under A's name");
  });

  it("other site | AI Auto-Link uses the report's site, not the sidebar's", async () => {
    account.selected = B;
    const page = await show(`tab=ailinker&run=${RUN_A}`);
    titled(page, "a.example");
    const linker = page.root.all.find((el) => el.props["aria-label"] === "AI Auto-Link");
    assert.ok(linker, "AI Auto-Link is on screen");
    assert.equal(linker.props["data-property"], A.siteUrl, "A's pages with A's Knowledge Base");
    assert.equal(linker.props["data-demo"], "false");
  });

  it("other site | the demo report never links with the sidebar's site", async () => {
    const page = await show();
    await press(page, /^Or explore the demo report$/);
    await press(page, /^AI Auto-Link$/);
    const linker = page.root.all.find((el) => el.props["aria-label"] === "AI Auto-Link");
    assert.ok(linker, "AI Auto-Link is on screen");
    assert.equal(linker.props["data-property"], "none");
    assert.equal(linker.props["data-demo"], "true");
  });

  it("misleading | saved crawls that can't be listed never ask for a first audit", async () => {
    answers["GET runs"] = UNREADABLE;
    const page = await show();
    assert.ok(page.root.text.includes("Your saved crawls couldn't be read."), page.root.text.slice(0, 400));
    assert.doesNotMatch(page.root.text, /Audit your first property/);
    answers["GET runs"] = [200, { runs: [runOf(RUN_A, A.siteUrl, A_DAY)] }];
    await press(page, /^Try again$/);
    assert.match(page.root.text, /Audited properties · 1/);
  });

  it("misleading | a refused crawl is explained in words, never a raw code", async () => {
    answers["POST job"] = REFUSED;
    const page = await show(`tab=overview&run=${RUN_A}`);
    await press(page, /^Refresh$/);
    assert.ok(page.root.text.includes("This Google account doesn't have that site."), page.root.text.slice(0, 600));
    assert.doesNotMatch(page.root.text, /unknown_property/);
    assert.doesNotMatch(page.root.text, /Crawling…/);
  });

  for (const [saved, says] of [
    ["no", /Not saved.*This crawl couldn't be saved/],
    ["unknown", /Maybe not saved.*This crawl may not have been saved/],
  ] as const) {
    it(`misleading | a crawl that ${saved === "no" ? "wasn't" : "may not have been"} saved says so`, async () => {
      answers["POST job"] = [200, { jobId: "job-a" }];
      answers["GET status"] = [200, { status: "done", phase: "Done", done: 3, total: 3, error: null, map: crawlOf(A.siteUrl, NEW_DAY), runId: null, saved }];
      const page = await show(`tab=overview&run=${RUN_A}`);
      await press(page, /^Refresh$/);
      await wait(page, 1700);
      assert.ok(page.root.text.includes(crawled(NEW_DAY)), "the new crawl is on screen");
      assert.match(page.root.text, says);
      // Reloading shows the crawl from before: the address still names it, and the notice says so.
      assert.match(address, new RegExp(`run=${RUN_A}`));
    });
  }

  it("a saved crawl's own id goes in the address, never the site's newest", async () => {
    answers["POST job"] = [200, { jobId: "job-a" }];
    answers["GET status"] = [200, { status: "done", phase: "Done", done: 3, total: 3, error: null, map: crawlOf(A.siteUrl, NEW_DAY), runId: RUN_NEW, saved: "yes" }];
    const page = await show(`tab=overview&run=${RUN_A}`);
    await press(page, /^Refresh$/);
    await wait(page, 1700);
    assert.match(address, new RegExp(`run=${RUN_NEW}`));
    assert.doesNotMatch(page.root.text, /Not saved|Maybe not saved/);
  });

  // The old panel said "couldn't reach the page" for every failure: right for the first, wrong for the second.
  for (const [label, why, reply, says] of [
    ["", "can't be fetched", [502, { error: "fetch_failed" }], /Couldn.t reach the page to extract keywords\./],
    ["misleading | ", "is for a refused site", REFUSED, /This Google account doesn't have that site\./],
  ] as const) {
    it(`${label}a page that ${why} is analyzed with that reason, never always "couldn't reach the page"`, async () => {
      answers["POST analyze"] = reply as [number, unknown];
      const map = crawlOf(A.siteUrl, A_DAY);
      const url = map.pages[0].url;
      const noop = () => undefined;
      // The panel by itself, on the map (so it doesn't draw a second one), with Analyze on.
      const router = { push() {}, replace() {}, prefetch() {}, refresh() {}, back() {}, forward() {} };
      const page = mountTree(
        createElement(AppRouterContext as never, { value: router } as never, createElement(LinkDetails, {
          map,
          model: buildLinkMapModel(map),
          picked: { kind: "page", url },
          onPick: noop,
          onMap: true,
          onShowMap: noop,
          scope: "content",
          onShowAllLinks: noop,
          path: null,
          pathAll: null,
          showPath: false,
          onTogglePath: noop,
          analyzing: true,
          onAnalyze: noop,
          property: A.siteUrl,
          onLinkWithAi: noop,
          onAutoLink: noop,
          runs: [],
          runId: null,
          onOpenRun: noop,
          source: null,
        })),
      );
      pages.push(page);
      await page.settle();
      assert.match(page.root.text, says);
      assert.deepEqual(
        asked.filter((a) => a.key === "POST analyze").map((a) => (a.body as { property: string }).property),
        [A.siteUrl],
        "with the report's site",
      );
    });
  }

  it("misleading | a site's earlier crawls that can't be loaded say so, instead of looking like there are none", async () => {
    answers["GET runs?property"] = UNREADABLE;
    const page = await show(`tab=overview&run=${RUN_A}`);
    assert.match(page.root.text, /Crawls.*Your saved crawls couldn't be read\./);
    answers["GET runs?property"] = [200, { runs: [runOf(RUN_A, A.siteUrl, A_DAY), runOf(RUN_NEW, A.siteUrl, NEW_DAY)] }];
    await press(page, /^Try again$/);
    assert.doesNotMatch(page.root.text, /couldn't be read/);
    assert.match(page.root.text, /Crawls ?2/);
  });

  it("misleading | a crawl the app no longer has (it restarted) stops and says so, instead of crawling for ever", async () => {
    answers["POST job"] = [200, { jobId: "job-gone" }];
    answers["GET status"] = [404, { error: "not_found" }];
    const page = await show(`tab=overview&run=${RUN_A}`);
    await press(page, /^Refresh$/);
    await wait(page, 1700);
    assert.match(page.root.text, /The app no longer has this crawl/);
    assert.doesNotMatch(page.root.text, /Crawling…/);
  });
});

describe("AI Auto-Link's \"Link to a page\" (InboundLinker)", () => {
  const pages: Tree[] = [];
  let asked: string[] = [];
  const target = { url: "https://a.example/orphan", title: "The orphan" };
  afterEach(() => {
    for (const page of pages.splice(0)) page.unmount();
  });
  async function show(reply: () => Promise<Response>, opts: { demo?: boolean } = {}) {
    asked = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      asked.push(new URL(String(input), "http://localhost:7171").pathname);
      return reply();
    }) as typeof fetch;
    const page = mountTree(
      createElement(InboundLinker, { property: A.siteUrl, demo: opts.demo, site: "a.example", pages: [target], orphans: [target], hints: [], initialTarget: target.url }),
    );
    pages.push(page);
    await page.settle();
    return page;
  }

  it("misleading | no answer from the app is said in words, never the browser's raw error", async () => {
    const page = await show(async () => {
      throw new TypeError("Failed to fetch");
    });
    assert.match(page.root.text, /The app didn't answer\. Check that it's still running, then try again\./);
    assert.doesNotMatch(page.root.text, /Failed to fetch/);
  });

  it("misleading | a site the account doesn't have says so, and the picker looks again", async () => {
    const heard: string[] = [];
    const listener = (e: Event) => heard.push((e as CustomEvent<string>).detail);
    // The stand-in window's own addEventListener does nothing (for the page's other listeners).
    EventTarget.prototype.addEventListener.call(window, SITE_REFUSED_EVENT, listener);
    try {
      const page = await show(async () =>
        Response.json({ target: null, sources: [], suggestions: [], ai: { ready: true, label: "x", reasoning: false }, reason: "no_property", detail: "This Google account doesn't have that site." }),
      );
      assert.match(page.root.text, /a\.example isn't connected to this Google account any more, so nothing was linked or spent/);
      assert.deepEqual(heard, [A.siteUrl]);
    } finally {
      EventTarget.prototype.removeEventListener.call(window, SITE_REFUSED_EVENT, listener);
    }
  });

  it("other site | the demo report's pages are never looked for in a Knowledge Base", async () => {
    const page = await show(async () => Response.json({}), { demo: true });
    assert.deepEqual(asked, [], "nothing is asked");
    assert.match(page.root.text, /The demo report's pages are sample data/);
  });
});
