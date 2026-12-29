// What the Trends page may spend by itself. In "All" every source is on screen at once, so a source
// shown as a column must only read its saved run: News (DataForSEO), X's posts and topics
// (an X data provider) and YouTube (a daily quota) all cost something. On its own tab, a free source
// still runs its first search, and News and X, which cost money, wait for a press. X is only there with live X data (lib/x/data-provider).
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import * as React from "react";
import { mount, peek } from "@/components/dashboard/__tests__/hookRunner";
import { newsSearchCost } from "@/lib/dataforseo/prices";
import { useCachedRun } from "@/lib/trends/useCachedRun";
import { forgetXData } from "@/lib/x/useXData";

(globalThis as { React?: typeof React }).React = React;

const { NewsPanel } = await import("../NewsPanel");
const { WhyPopular } = await import("../WhyPopular");
const { XPanel } = await import("../XPanel");
const { LoadMoreButton } = await import("../parts");
const { YouTubePanel } = await import("../YouTubePanel");
const { RssPanel } = await import("../RssPanel");
const { TrendsView } = await import("@/components/dashboard/TrendsView");

const realFetch = globalThis.fetch;
const realWindow = (globalThis as { window?: unknown }).window;
afterEach(() => {
  globalThis.fetch = realFetch;
  (globalThis as { window?: unknown }).window = realWindow;
});

const X_ON = { on: true, label: "Test X data", site: "https://x-data.example", searchDays: null, prices: { profile: 0.00018, post: 0, author: 0, trends: 0.00045, request: 0.003 }, pages: { minPosts: 1, minSearch: 1, max: 20 }, needsUser: false };
const X_OFF = { on: false, why: "Live X data is optional, and off in this copy. It needs an X API token of your own, which goes in Settings → API keys.", guide: "lib/x/providers/README.md" };

/** Answers every request as a first visit would: nothing saved, one feed and one trending topic. */
function record(x: object = X_OFF): string[] {
  forgetXData();
  const asked: string[] = [];
  globalThis.fetch = (async (input: unknown, init?: { method?: string }) => {
    // Free, and it only reads settings.
    if (String(input) === "/api/x/provider") return Response.json(x);
    asked.push(`${init?.method ?? "GET"} ${String(input)}`);
    const url = String(input);
    if (url.startsWith("/api/trends/cache")) return Response.json({ run: null });
    if (url.startsWith("/api/trends/rss/feeds")) return Response.json({ feeds: [{ id: "a", url: "https://example.com/feed", title: "A", createdAt: "" }] });
    if (url.startsWith("/api/trends/x/trends")) return Response.json({ trends: [{ name: "#Snow", query: "#Snow" }] });
    return Response.json({ items: [{ id: "1", source: "trends", title: "snow" }] });
  }) as typeof fetch;
  (globalThis as { window?: unknown }).window = { localStorage: { getItem: () => null, setItem() {} } };
  return asked;
}

const props = { country: "United States", onCountryChange() {}, countryOptions: [], onAnalyze() {} };
/** Reading this Mac's saved results and feed list is free, and contacts nobody. */
const FREE = /^GET \/api\/trends\/(cache\?tab=[\w-]+|rss\/feeds)$/;

const PANELS: [name: string, panel: (p: never) => unknown, first: RegExp][] = [
  ["News", NewsPanel as never, /^$/],
  ["X", XPanel as never, /^$/],
  ["YouTube", YouTubePanel as never, /^GET \/api\/trends\/youtube\?/],
  ["RSS", RssPanel as never, /^GET \/api\/trends\/rss\/posts/],
];

describe("a source shown as a column", () => {
  for (const [name, panel] of PANELS) {
    it(`${name} only reads what's saved, even on the very first visit`, async () => {
      const asked = record();
      const h = mount(panel as (p: object) => unknown, { ...props, lane: true });
      await h.settle();
      h.rerender({ ...props, lane: true, country: "Canada" });
      await h.settle();
      assert.ok(asked.length > 0, "it did read what's saved");
      assert.deepEqual(asked.filter((a) => !FREE.test(a)), [], "nothing paid, sent or saved");
      h.unmount();
    });
  }
});

describe("a source on its own tab", () => {
  for (const [name, panel, first] of PANELS) {
    // These two cost money, so they wait for a press.
    if (name === "X" || name === "News") {
      it(`${name} asks for nothing until Search is pressed`, async () => {
        const asked = record();
        const h = mount(panel as (p: object) => unknown, props);
        await h.settle();
        assert.ok(asked.length > 0, "it did read what's saved");
        assert.deepEqual(asked.filter((a) => !FREE.test(a)), []);
        h.unmount();
      });
      continue;
    }
    it(`${name} still runs its first search`, async () => {
      const asked = record();
      const h = mount(panel as (p: object) => unknown, props);
      await h.settle();
      assert.ok(asked.some((a) => first.test(a)), asked.join("\n"));
      h.unmount();
    });
  }
});

describe("the saved run", () => {
  it("is read, never written, by just looking at it", async () => {
    const asked = record();
    const h = mount(() => useCachedRun("news"), {});
    await h.settle();
    assert.deepEqual(asked, ["GET /api/trends/cache?tab=news"]);
    h.unmount();
  });
});

describe("the Trends page", () => {
  /** Finds what a view or search control was given, in the elements the page returned. */
  type Element = { type?: unknown; props?: Record<string, unknown> };
  const find = (node: unknown, test: (el: Element) => boolean): Element | null => {
    if (Array.isArray(node)) {
      for (const child of node) {
        const hit = find(child, test);
        if (hit) return hit;
      }
      return null;
    }
    if (!node || typeof node !== "object") return null;
    const el = node as Element;
    if (el.props && test(el)) return el;
    return Object.values(el.props ?? {}).reduce<Element | null>((hit, value) => hit ?? (value && typeof value === "object" ? find(value, test) : null), null);
  };

  /** Every element of a page that has this type. */
  const all = (node: unknown, type: unknown): number => {
    let n = 0;
    find(node, (el) => {
      if (el.type === type) n += 1;
      return false;
    });
    return n;
  };

  it("has X only with live X data: no tab, no column, and nothing asked for, without it", async () => {
    for (const [x, live] of [[X_OFF, false], [X_ON, true]] as const) {
      const asked = record(x);
      (globalThis as { window?: unknown }).window = {
        localStorage: { getItem: () => null, setItem() {} },
        matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      };
      const h = mount(() => TrendsView(), {});
      await h.settle();
      const frame = find(h.result, (el) => typeof el.props?.subtitle === "string" && !!el.props?.tabs)!;
      const tabs: string[] = [];
      find(frame.props!.tabs, (el) => {
        if (el.props?.role === "tab") tabs.push(String((el as { key?: unknown }).key));
        return false;
      });
      assert.deepEqual(tabs, ["all", "trends", "news", ...(live ? ["x"] : []), "youtube", "rss"]);
      assert.equal(/ X,/.test(String(frame.props!.subtitle)), live);
      const views = find(h.result, (el) => typeof el.props?.onView === "function")!;
      (views.props!.onView as (v: string) => void)("all");
      await h.settle();
      assert.equal(all(h.result, XPanel), live ? 1 : 0, "its column in All");
      assert.equal(all(h.result, NewsPanel), 1, "the other columns are there");
      assert.deepEqual(asked.filter((a) => a.includes("/api/trends/x")), []);
      h.unmount();
    }
  });

  it("loads only today's free list for its extra views, and never explores a keyword unless Search is pressed", async () => {
    const asked = record();
    (globalThis as { window?: unknown }).window = {
      localStorage: { getItem: () => null, setItem() {} },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    };
    const explored = () => asked.filter((a) => /[?&]q=/.test(a));
    const h = mount(() => TrendsView(), {});
    await h.settle();
    const control = (test: (el: Element) => boolean) => {
      const el = find(h.result, test);
      assert.ok(el, "the control is on the page");
      return el.props as Record<string, (value: unknown) => void>;
    };
    const setView = (v: string) => control((el) => typeof el.props?.onView === "function").onView(v);
    const isField = (el: Element) => el.type === "input" && el.props?.["aria-label"] === "Search Google Trends";

    for (const view of ["all", "stream", "momentum"]) {
      setView(view);
      await h.settle();
    }
    assert.deepEqual(explored(), []);
    assert.equal(asked.length, 2, `opening them loaded nothing more: ${asked.join(", ")}`);

    // Type a keyword in All without searching, then change the country there.
    setView("all");
    await h.settle();
    control(isField).onChange({ target: { value: "tents" } });
    await h.settle();
    assert.deepEqual(explored(), [], "typing explores nothing");
    control(isField).onKeyDown({ key: "Enter" });
    await h.settle();
    assert.equal(explored().length, 1, "Search explores it, once");

    control((el) => Array.isArray(el.props?.options) && el.props?.placeholder === "Country").onChange("Canada");
    await h.settle();
    assert.equal(explored().length, 1, "another column's country doesn't buy it again");

    for (const view of ["stream", "momentum", "all"]) {
      setView(view);
      await h.settle();
    }
    assert.equal(explored().length, 1, "nor does looking at it another way");
    h.unmount();
  });

  it("doesn't buy the same keyword again on the way back from an extra view", async () => {
    const asked = record();
    (globalThis as { window?: unknown }).window = {
      localStorage: { getItem: () => null, setItem() {} },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    };
    const explored = () => asked.filter((a) => /[?&]q=/.test(a)).length;
    const h = mount(() => TrendsView(), {});
    await h.settle();
    const props = (test: (el: Element) => boolean) => find(h.result, test)?.props as Record<string, (value: unknown) => void>;
    const isField = (el: Element) => el.type === "input" && el.props?.["aria-label"] === "Search Google Trends";
    props(isField).onChange({ target: { value: "tents" } });
    await h.settle();
    props(isField).onKeyDown({ key: "Enter" });
    await h.settle();
    assert.equal(explored(), 1);
    const view = (v: string) => props((el) => typeof el.props?.onView === "function").onView(v);
    view("all");
    await h.settle();
    view("source");
    await h.settle();
    assert.equal(explored(), 1);

    // Nor on the way back from News, nor for another country or range: that takes Search.
    const tab = async (key: string) => {
      const frame = find(h.result, (el) => typeof el.props?.subtitle === "string" && !!el.props?.tabs)!;
      (find(frame.props!.tabs, (el) => el.props?.role === "tab" && String((el as { key?: unknown }).key) === key)!.props!.onClick as () => void)();
      await h.settle();
    };
    await tab("news");
    await tab("trends");
    props((el) => Array.isArray(el.props?.options) && el.props?.placeholder === "Country").onChange("Canada");
    await h.settle();
    props((el) => Array.isArray(el.props?.options) && el.props?.placeholder === "Past 30 days").onChange("today");
    await h.settle();
    assert.equal(explored(), 1);
    props(isField).onKeyDown({ key: "Enter" });
    await h.settle();
    assert.equal(explored(), 2, "and Search does buy it for the new country");
    h.unmount();
  });
});

describe("after a reload", () => {
  type Element = { type?: unknown; props?: Record<string, unknown> };
  const all = (node: unknown): Element[] => {
    if (Array.isArray(node)) return node.flatMap(all);
    const props = node && typeof node === "object" ? (node as Element).props : null;
    return props ? [node as Element, ...Object.values(props).flatMap((v) => (v && typeof v === "object" ? all(v) : []))] : [];
  };
  const text = (node: unknown): string => (Array.isArray(node) ? node.map(text).join("") : typeof node === "string" || typeof node === "number" ? String(node) : text((node as Element | null)?.props?.children ?? ""));
  const press = (node: unknown, label: string): void => {
    const button = all(node).find((el) => el.type === "button" && text(el).includes(label));
    assert.ok(button, `"${label}" is there`);
    (button.props!.onClick as () => void)();
  };
  const words = (node: unknown): string => all(node).map((el) => text(el)).join(" ");

  /** A copy that saves, as the server does. */
  function saving(cache: Map<string, Record<string, unknown>>): string[] {
    forgetXData();
    const asked: string[] = [];
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input), method = init?.method ?? "GET", body = init?.body ? JSON.parse(String(init.body)) : {};
      if (url === "/api/x/provider") return Response.json(X_ON);
      asked.push(`${method} ${url}`);
      if (url === "/api/trends/cache") return cache.set(body.tab, { params: {}, meta: {}, ...body, createdAt: new Date().toISOString() }), Response.json({ ok: true });
      if (url.startsWith("/api/trends/cache")) return Response.json({ run: cache.get(new URL(url, "http://x").searchParams.get("tab")!) ?? null });
      if (url.startsWith("/api/trends/x/trends")) return Response.json({ trends: [{ name: "#Snow", query: "#Snow" }] });
      if (/[?&]q=/.test(url)) return Response.json({ items: [{ id: "k", source: "trends", title: "camping tents" }], graph: [{ date: "1", value: 3 }, { date: "2", value: 5 }] });
      return Response.json({ items: [{ id: "t", source: "trends", title: "snow" }] });
    }) as typeof fetch;
    (globalThis as { window?: unknown }).window = { localStorage: { getItem: () => null, setItem() {} }, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
    return asked;
  }

  it("X's trending topics are still there, with when they were read, and only a press buys a new list", async () => {
    const cache = new Map<string, Record<string, unknown>>();
    const asked = saving(cache);
    const first = mount(XPanel as (p: object) => unknown, props);
    await first.settle();
    press(first.result, "Show trending topics");
    await first.settle();
    first.unmount();

    const again = mount(XPanel as (p: object) => unknown, props);
    await again.settle();
    assert.match(words(again.result), /#Snow/);
    assert.match(words(again.result), /read now/);
    assert.equal(asked.filter((a) => a.includes("/x/trends")).length, 1, "nothing was bought again");
    press(again.result, "Read a new list");
    await again.settle();
    assert.equal(asked.filter((a) => a.includes("/x/trends")).length, 2);
    again.rerender({ ...props, country: "Canada" });
    await again.settle();
    assert.doesNotMatch(words(again.result), /#Snow/, "one country's topics aren't another's");
    again.unmount();
  });

  it("the keyword explored on Trends is still there. A day later the page opens on today's list, with the keyword one press away", async () => {
    const cache = new Map<string, Record<string, unknown>>();
    const asked = saving(cache);
    const bought = () => asked.filter((a) => /^GET \/api\/trends\?.*[?&]q=/.test(a)).length;
    const field = (h: { result: unknown }) => all(h.result).find((el) => el.type === "input" && el.props?.["aria-label"] === "Search Google Trends")!.props as Record<string, (value: unknown) => void> & { value: string };
    const list = (h: { result: unknown }) => (all(h.result).find((el) => Array.isArray(el.props?.items) && "context" in el.props!)?.props?.items as { title: string }[] | undefined)?.map((i) => i.title);
    const first = mount(() => TrendsView(), {});
    await first.settle();
    field(first).onChange({ target: { value: "tents" } });
    await first.settle();
    field(first).onKeyDown({ key: "Enter" });
    await first.settle();
    assert.deepEqual(list(first), ["camping tents"]);
    first.unmount();

    const reloaded = mount(() => TrendsView(), {});
    await reloaded.settle();
    assert.deepEqual(list(reloaded), ["camping tents"], "what was paid for is on the page");
    assert.equal(field(reloaded).value, "tents");
    press(reloaded.result, "Open today's list");
    await reloaded.settle();
    assert.deepEqual(list(reloaded), ["snow"]);
    reloaded.unmount();

    cache.get("trends")!.createdAt = new Date(Date.now() - 25 * 60 * 60_000).toISOString();
    const later = mount(() => TrendsView(), {});
    await later.settle();
    assert.deepEqual(list(later), ["snow"]);
    press(later.result, "Open tents");
    await later.settle();
    assert.deepEqual(list(later), ["camping tents"]);
    assert.equal(bought(), 1, "it was paid for once");
    later.unmount();
  });
});

describe("more of an X search", () => {
  type Element = { type?: unknown; props?: Record<string, unknown> };
  const all = (node: unknown): Element[] => {
    if (Array.isArray(node)) return node.flatMap(all);
    const props = node && typeof node === "object" ? (node as Element).props : null;
    return props ? [node as Element, ...Object.values(props).flatMap((v) => (v && typeof v === "object" ? all(v) : []))] : [];
  };
  const text = (node: unknown): string => (Array.isArray(node) ? node.map(text).join("") : typeof node === "string" || typeof node === "number" ? String(node) : text((node as Element | null)?.props?.children ?? ""));

  it("is of the search on screen, after another one failed and with other filters picked", async () => {
    const asked = record(X_ON);
    const answer = globalThis.fetch;
    globalThis.fetch = (async (input: unknown, init?: object) => {
      const res = await answer(input as string, init);
      const q = new URL(String(input), "http://localhost").searchParams;
      if (!String(input).startsWith("/api/trends/x?")) return res;
      if (q.get("q") === "tents") return Response.json({ error: "Try again in 5 minutes." }, { status: 429 });
      return Response.json({ items: [{ id: q.get("cursor") ?? "1", source: "x", title: "a post" }], nextCursor: "two", hasNext: true, read: 10, usd: 0.07 });
    }) as typeof fetch;
    const h = mount(XPanel as (p: object) => unknown, props);
    await h.settle();
    const search = async (word: string) => {
      (all(h.result).find((el) => el.type === "input")!.props!.onChange as (e: object) => void)({ target: { value: word } });
      await h.settle();
      (all(h.result).find((el) => el.type === "input")!.props!.onKeyDown as (e: object) => void)({ key: "Enter" });
      await h.settle();
    };
    await search("boots");
    await search("tents");
    const status = () => text(all(h.result).find((el) => el.props?.role === "status"));
    assert.match(status(), /boots$/, "the posts on screen are named by their own search");
    (all(h.result).find((el) => el.props?.label === "Kind of results")!.props!.onChange as (v: string) => void)("Latest");
    await h.settle();
    (all(h.result).find((el) => el.type === LoadMoreButton)!.props!.onClick as () => void)();
    await h.settle();
    assert.equal(asked.filter((a) => a.startsWith("GET /api/trends/x?")).at(-1), "GET /api/trends/x?q=boots&type=Top&cursor=two");
    assert.match(status(), /read 20 posts for \$0\.14/);
    h.unmount();
  });
});

describe("what a news search costs", () => {
  it("is DataForSEO's list price for every ten results asked for", () => {
    assert.deepEqual([10, 30, 31, 60, 200].map(newsSearchCost), [0.002, 0.006, 0.008, 0.012, 0.04]);
  });

  it("is on the button that looks up why something is popular, unless its stories came with it", () => {
    const label = (item: object) => JSON.stringify(peek(WhyPopular as (p: object) => unknown, { item: { id: "1", source: "trends", title: "snow", ...item }, country: "United States" }));
    assert.match(label({}), /\$0\.002/);
    assert.doesNotMatch(label({ related: [{ title: "Snow", url: "https://example.com" }] }), /\$0\.002/);
  });
});
