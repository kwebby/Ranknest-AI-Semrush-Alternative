// Opens one of the four tools as the app would, answers its requests with the app's own demo data, and
// notes every request. A test presses what a user would press, then checks what was asked for.
//
// The browser stand-ins must exist before any page is imported, so every test imports this file first,
// and the pages load inside it.
import assert from "node:assert/strict";
import { createElement } from "react";
import { El, fire, mountTree, type Tree } from "./tree";

/* ------------------------------------------------------------ the browser */

const keyListeners = new Set<(e: unknown) => void>();
const on = (type: string, run: (e: unknown) => void) => void (type === "keydown" && keyListeners.add(run));
const off = (type: string, run: (e: unknown) => void) => void (type === "keydown" && keyListeners.delete(run));
const opened: string[] = [];

Object.assign(globalThis, {
  document: {
    activeElement: null,
    body: { appendChild() {} },
    cookie: "",
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    createElement: () => ({ click() {}, remove() {} }),
  },
  HTMLElement: El,
  Element: El,
  ResizeObserver: class {
    constructor(private run: () => void) {}
    observe() {
      this.run();
    }
    disconnect() {}
    unobserve() {}
  },
  requestAnimationFrame: (run: () => void) => setImmediate(run),
  cancelAnimationFrame() {},
});
const store = new Map<string, string>();
Object.assign(globalThis, {
  window: Object.assign(new EventTarget(), {
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
    location: { href: "http://localhost:7171/", origin: "http://localhost:7171", search: "", port: "7171" },
    history: { replaceState() {} },
    crypto: globalThis.crypto,
    // A wide window, so the details panel is open.
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    open: (url: string) => void opened.push(url),
    addEventListener: on,
    removeEventListener: off,
  }),
});

/** A key pressed anywhere, for dialogs that listen on the window. */
export function windowKey(key: string): void {
  for (const run of [...keyListeners]) run({ key, preventDefault() {}, stopPropagation() {}, target: null });
}

/* -------------------------------------------------------------- the pages */

const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
const { SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime");
const { default: Link } = await import("next/link");
const { PropertyProvider } = await import("@/components/providers/PropertyProvider");
export const toolbar = await import("@/components/v2/shell/pageTools");
export const pressed = await import("@/lib/pressed");

export const { SerpAnalyzerView } = await import("../SerpAnalyzerView");
export const { DomainResearchView } = await import("@/components/domain/DomainResearchView");
export const { BacklinkAnalyzerView } = await import("@/components/backlinks/BacklinkAnalyzerView");
export const { KeywordResearchView } = await import("@/components/reports/KeywordResearchView");
export const { HistoryModal } = await import("@/components/history/HistoryModal");

const { demoBacklinkOverview, demoBacklinkCompare, demoBacklinkGap } = await import("@/lib/backlinks/demo");
const domainDemo = await import("@/lib/domain/demo");
const { demoReport } = await import("@/lib/keywords/mappers");
const { demoSerpReport } = await import("@/lib/serp/mappers");

/* ------------------------------------------------------------ the answers */

const AT = "2026-11-30T09:00:00.000Z";

export interface Request {
  method: string;
  path: string;
  query: URLSearchParams;
  body: Record<string, unknown>;
}

const BACKLINK = {
  domainFrom: "a.example", urlFrom: "https://a.example/x", urlTo: "https://me.example/", anchor: "tents", itemType: "anchor", dofollow: true, rank: 100,
  domainFromRank: 400, spamScore: 5, firstSeen: "2026-01-01", lastSeen: "2026-11-01", isNew: false, isLost: false, isBroken: false, urlToStatus: 200,
  country: "US", platformTypes: ["blogs"], textPre: "see", textPost: "here", semanticLocation: "article",
};

/** The rows of each table, and more of them than one page holds, so "Load more" shows. */
function backlinkTable(view: unknown): unknown {
  switch (view) {
    case "backlinks":
      return { view, total: 5000, rows: ["a", "b", "c"].map((n) => ({ ...BACKLINK, domainFrom: `${n}.example` })) };
    case "referring-domains":
      return { view, rows: ["a", "b"].map((n, i) => ({ domain: `${n}.example`, rank: 300 + i, backlinks: 4, dofollow: 2, spamScore: 3, country: "US", firstSeen: "2026-01-01" })) };
    case "networks":
      return { view, rows: [{ network: "192.0.2.0", rank: 1, backlinks: 4, referringDomains: 3, topTld: "com", topPlatform: "blogs", risk: 70 }] };
    case "anchors":
      return { view, rows: ["tents", "boots"].map((anchor) => ({ anchor, backlinks: 9, referringDomains: 4, spamScore: 2, dofollowDomains: 3, overOptimized: true, spammy: false })) };
    default:
      return { view, rows: ["a", "b"].map((n) => ({ url: `https://me.example/${n}`, referringDomains: 4, backlinks: 9, rank: 300, spamScore: 2, title: n, wordsCount: 900 })) };
  }
}

function domainTable(view: unknown): unknown {
  switch (view) {
    case "organic":
      return { view, rows: domainDemo.demoKeywordRows(), total: 5000, offset: 0 };
    case "pages":
      return { view, rows: domainDemo.demoPageRows("me.example") };
    case "subdomains":
      return { view, rows: domainDemo.demoSubdomainRows("me.example") };
    default:
      return { view, rows: domainDemo.demoCompetitorRows() };
  }
}

const SAVED = [
  { id: "run-1", tool: "keyword", query: "tents", engine: "google", title: "tents", subtitle: "3 keywords", createdAt: AT },
  { id: "run-2", tool: "keyword", query: "boots", engine: "ai", title: "boots", subtitle: "9 keywords", createdAt: AT },
];

/** What a first visit gets: no saved reports, and the app's demo data for anything new. */
export function answer({ method, path, query, body }: Request): unknown {
  const target = String(body.target ?? query.get("target") ?? "");
  switch (`${method} ${path}`) {
    case "GET /api/gsc/properties":
      return { connected: true, properties: [{ siteUrl: "sc-domain:me.example" }, { siteUrl: "https://second.example/" }] };
    case "GET /api/locations":
      return { countries: [{ name: "Canada", code: "1" }], languages: [{ name: "French", code: "fr" }] };
    case "GET /api/backlinks":
    case "GET /api/domain":
      return { found: false };
    case "POST /api/backlinks":
      return demoBacklinkOverview(target, "domain", AT);
    case "POST /api/backlinks/table":
      return backlinkTable(body.view);
    case "POST /api/backlinks/analyze":
      return { target, verdict: "Healthy. See rival.example.", strengths: ["One"], risks: ["Two"], opportunities: ["Three"], model: "sample" };
    case "POST /api/backlinks/gap": {
      const competitors = body.competitors as string[];
      return { ...demoBacklinkGap(competitors, body.level as "domain"), compare: body.compare ? demoBacklinkCompare([target, ...competitors]) : undefined };
    }
    case "POST /api/domain":
      return domainDemo.demoDomainOverview(target, "United States", "en", AT);
    case "POST /api/domain/table":
      return domainTable(body.view);
    case "POST /api/domain/page-keywords":
      return { rows: domainDemo.demoKeywordRows().slice(0, 3) };
    case "POST /api/domain/compare":
      return { rows: (body.targets as string[]).map((domain, i) => ({ domain, authority: 40, organicTraffic: 900 - i, organicKeywords: 80, paidTraffic: 0, paidKeywords: 0, backlinks: 3, referringDomains: 2 })) };
    case "POST /api/domain/keyword-gap": {
      const you = String(body.you), competitors = body.competitors as string[];
      return { competitors, rows: domainDemo.demoGapRows(you, competitors, body.quadrant as "missing"), footprint: domainDemo.demoGapFootprint(you, competitors) };
    }
    case "POST /api/keywords/research":
      // The price question first (free), then the lookup with the approval it gave.
      if (body.quote === true) return { quote: { site: body.property ?? null, running: false, lines: ["DataForSEO Labs: keyword suggestions and question ideas, up to $0.168."], card: "card-1" } };
      return demoReport(String(body.seed), body.source as "google", "United States", "en", AT);
    case "GET /api/serp/ai-mode":
      return { configured: true, language: { ok: true, code: "en", name: "English" }, price: 0.004, priceChecked: "2026-10-28", saved: null };
    case "POST /api/serp":
      return { ...demoSerpReport(body.engine as "google", String(body.keyword), "United States", "en", AT), demo: false };
    case "POST /api/serp/analyze":
      return { engine: "google", keyword: "x", intent: "Buy", summary: "See rival.example.", facts: ["One"], relatedKeywords: ["two"], topicIdeas: ["Three"], social: [{ platform: "X", ideas: ["Four"] }], model: "sample" };
    case "GET /api/history":
      return { items: SAVED };
    case "GET /api/history/run-1":
      return { ...SAVED[0], data: demoReport("tents", "google", "United States", "en", AT) };
    default:
      return method === "DELETE" ? { ok: true } : { error: "not_in_this_test" };
  }
}

/** Free: this Mac's own saved data, lists of places, and the check made before AI Mode asks. */
const FREE = /^GET \/api\/(gsc\/properties|locations|history(\/[\w-]+)?|backlinks|domain|serp\/ai-mode)$/;

/* ----------------------------------------------------------------- a page */

export interface Page {
  readonly tree: Tree;
  /** Every request that isn't free, as "POST /api/…", since the last time this was read. */
  paid(): string[];
  /** Every request, in order. */
  readonly requests: Request[];
  /** Pages the router was asked to open. */
  readonly pushed: string[];
  settle(): Promise<void>;
  /** Everything a user can see with this tag (and name, if given). */
  find(tag: string, name?: string | RegExp): El[];
  /** The one visible thing with this name. Fails if there's none. */
  one(tag: string, name: string | RegExp): El;
  press(el: El): Promise<void>;
  click(name: string | RegExp): Promise<void>;
  type(el: El, text: string): Promise<void>;
  key(el: El, key: string): Promise<void>;
  view(value: string): Promise<void>;
  /** Renders it again with a new, equal set of address parameters, as Next can at any time. */
  refresh(): Promise<void>;
  close(): void;
}

/**
 * Opens a page at an address's parameters. `slow` holds back matching requests until the returned
 * `release` is called. `replace` can answer a request in its own way. `linked`: a link or a reload opened
 * the address, and not a button in the app.
 */
export async function open(
  View: () => unknown,
  search = "",
  opts: { slow?: (r: Request) => boolean; replace?: (r: Request) => unknown; linked?: boolean } = {},
): Promise<Page & { release(): void }> {
  const requests: Request[] = [];
  const pushed: string[] = [];
  let read = 0;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));

  globalThis.fetch = (async (input: unknown, init?: { method?: string; body?: string }) => {
    const url = new URL(String(input), "http://localhost:7171");
    assert.equal(url.host, "localhost:7171", `a page asked another website for ${url}`);
    const request: Request = { method: init?.method ?? "GET", path: url.pathname, query: url.searchParams, body: init?.body ? JSON.parse(init.body) : {} };
    requests.push(request);
    if (opts.slow?.(request)) await held;
    return Response.json(opts.replace?.(request) ?? answer(request));
  }) as typeof fetch;

  pressed.takePress("");
  if (search && !opts.linked) pressed.openAndRun(() => {}, `/?${search}`);
  const router = { push: (href: string) => void pushed.push(href), replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const page = () =>
    createElement(
      AppRouterContext.Provider,
      { value: router as never },
      createElement(SearchParamsContext.Provider, { value: new URLSearchParams(search) as never }, createElement(PropertyProvider, null, createElement(View as never))),
    );
  const tree = mountTree(page(), new Map([[Link as unknown, "a"]]));
  await tree.settle();

  const matches = (el: El, name?: string | RegExp) => name === undefined || (typeof name === "string" ? el.name === name : name.test(el.name));
  const find = (tag: string, name?: string | RegExp) => tree.root.all.filter((el) => el.tag === tag && !el.hidden && matches(el, name));
  const one = (tag: string, name: string | RegExp) => {
    const found = find(tag, name);
    assert.ok(found.length, `there's no <${tag}> called ${name}. There is: ${find(tag).map((el) => el.name.slice(0, 40)).join(" | ").slice(0, 900)}`);
    return found[0];
  };
  const press = async (el: El) => {
    assert.ok(!el.props.disabled, `${el.name} can't be pressed`);
    fire(el, "onClick");
    await tree.settle();
  };

  return {
    tree,
    requests,
    pushed,
    release,
    paid() {
      // Asking a price (`quote`) costs nothing.
      const fresh = requests.slice(read).filter((r) => r.body.quote !== true).map((r) => `${r.method} ${r.path}`);
      read = requests.length;
      return fresh.filter((r) => !FREE.test(r));
    },
    settle: () => tree.settle(),
    find,
    one,
    press,
    click: async (name) => press(one("button", name)),
    async type(el, text) {
      fire(el, "onChange", { target: { value: text } });
      await tree.settle();
    },
    async key(el, key) {
      fire(el, "onKeyDown", { key });
      await tree.settle();
    },
    async view(value) {
      toolbar.pickView(value);
      await tree.settle();
    },
    async refresh() {
      tree.rerender(page());
      await tree.settle();
    },
    close: () => tree.unmount(),
  };
}

/** The details panel. */
export const panel = (p: Page): El => {
  const el = p.find("aside")[0];
  assert.ok(el, "the details panel is open");
  return el;
};
