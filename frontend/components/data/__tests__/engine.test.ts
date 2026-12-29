// The engine parts (components/data/EngineToggle, EngineMark) and the Bing parts of Settings and
// Properties, rendered with react-dom/server; effects run with the dashboard's hook runner. Every engine
// is named with its logo and its word, never colour alone.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import * as React from "react";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { mount, peek } from "@/components/dashboard/__tests__/hookRunner";
import type { BingStatus } from "@/lib/bing/types";
import { ENGINE_OPTIONS, EngineToggle, pickEngine, useEngine } from "../EngineToggle";
import { BothMark, EngineMark, EngineSplit } from "../EngineMark";

(globalThis as { React?: typeof React }).React = React;

const { PropertyProvider } = await import("@/components/providers/PropertyProvider");
const PropertyContext = (peek(PropertyProvider, { children: null }) as { type: unknown }).type;
const { BingTestKey, BingKeyHelp, testResult } = await import("@/components/settings/BingTestKey");
const { BingCard, bingCardText } = await import("@/components/properties/BingCard");

const g = globalThis as unknown as { fetch: typeof fetch; window?: unknown };
const saved = { fetch: g.fetch, window: g.window };
afterEach(() => {
  g.fetch = saved.fetch;
  g.window = saved.window;
});

const html = (el: ReactElement) => renderToStaticMarkup(el);
const words = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

describe("EngineToggle", () => {
  it("three choices, each with its logo and its word; the one picked is checked", () => {
    const out = html(createElement(EngineToggle, { value: "bing", onChange: () => {} }));
    assert.match(out, /role="radiogroup" aria-label="Search engine"/);
    assert.equal(out.match(/role="radio"/g)?.length, 3);
    assert.match(out, /aria-checked="true" aria-label="Bing"/);
    assert.match(out, /aria-checked="false" aria-label="Google"/);
    assert.match(out, /aria-checked="false" aria-label="Both"/);
    assert.match(out, /src="\/brand-icons\/google\.svg"/);
    assert.match(out, /src="\/brand-icons\/bing\.svg"/);
    assert.deepEqual(words(out).split(" "), ["Google", "Bing", "Both"]);
    assert.match(out, /alt="Google"[\s\S]*>Google<[\s\S]*alt="Bing"[\s\S]*>Bing<[\s\S]*>Both</, "each logo, then its word");
    assert.deepEqual(ENGINE_OPTIONS.map((o) => o.title), ["Google Search Console", "Bing Webmaster Tools", "Google and Bing added together"]);
  });

  it("a choice that can't be picked yet is disabled, saying why", () => {
    const out = html(createElement(EngineToggle, { value: "google", onChange: () => {}, disabled: { bing: "Add a Bing key in Settings first", both: "Add a Bing key in Settings first" } }));
    assert.equal(out.match(/disabled=""/g)?.length, 2);
    assert.match(out, /title="Add a Bing key in Settings first"/);
  });
});

describe("useEngine", () => {
  function browser(href: string, stored: string | null) {
    const store = new Map<string, string>(stored ? [["rn.engine", stored]] : []);
    const listeners = new Map<string, Set<(e: Event) => void>>();
    const urls: string[] = [];
    const win = {
      location: { href },
      history: { state: null, replaceState: (_: unknown, __: string, url: string) => {
        urls.push(url);
        win.location.href = new URL(url, href).href;
      } },
      localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
      addEventListener: (t: string, f: (e: Event) => void) => void (listeners.get(t) ?? listeners.set(t, new Set()).get(t)!).add(f),
      removeEventListener: (t: string, f: (e: Event) => void) => void listeners.get(t)?.delete(f),
      dispatchEvent: (e: Event) => {
        for (const f of listeners.get(e.type) ?? []) f(e);
        return true;
      },
    };
    g.window = win;
    return { store, urls, win };
  }

  it("the address wins, then the one remembered, then Google", () => {
    assert.equal(pickEngine("bing", "both"), "bing");
    assert.equal(pickEngine(" BOTH ", null), "both");
    assert.equal(pickEngine(null, "bing"), "bing");
    assert.equal(pickEngine("yahoo", "nonsense"), "google");
    assert.equal(pickEngine(undefined, undefined, "both"), "both");
  });

  it("opens on the remembered engine; picking one writes the address and the memory", async () => {
    const b = browser("http://localhost:7171/dashboard/performance?view=table", "bing");
    const h = mount(() => useEngine(), {}, new Map<unknown, unknown>([[SearchParamsContext, new URLSearchParams("view=table")]]));
    await h.settle();
    assert.equal(h.result[0], "bing");
    h.result[1]("both");
    await h.settle();
    assert.equal(h.result[0], "both");
    assert.equal(b.store.get("rn.engine"), "both");
    assert.equal(b.urls.pop(), "/dashboard/performance?view=table&engine=both");
    h.result[1]("google");
    await h.settle();
    assert.equal(b.store.get("rn.engine"), "google");
    assert.equal(b.urls.pop(), "/dashboard/performance?view=table", "Google, the usual one, leaves the address clean");
    h.unmount();
  });

  it("?engine= in the address beats the memory", async () => {
    browser("http://localhost:7171/reports/strikers?engine=both", "bing");
    const h = mount(() => useEngine(), {}, new Map<unknown, unknown>([[SearchParamsContext, new URLSearchParams("engine=both")]]));
    await h.settle();
    assert.equal(h.result[0], "both");
    h.unmount();
  });
});

describe("EngineMark and EngineSplit", () => {
  it("a mark is the logo and the name; without the name it's still named for screen readers", () => {
    assert.equal(words(html(createElement(EngineMark, { engine: "google" }))), "Google");
    const quiet = html(createElement(EngineMark, { engine: "bing", showName: false }));
    assert.match(quiet, /title="Bing"/);
    assert.match(quiet, /class="sr-only">Bing</);
    const both = html(createElement(EngineMark, { engine: "both" }));
    assert.match(both, /google\.svg[\s\S]*bing\.svg/);
    assert.match(words(both), /Both$/);
    assert.equal(words(html(createElement(BothMark))), "Both");
  });

  it("a split says each part in words and numbers, and draws a thin two-part bar in the engines' colours", () => {
    const out = html(createElement(EngineSplit, { google: 18420, bing: 1940, label: "Clicks" }));
    assert.match(out, /class="sr-only">Clicks: Google 18,420, Bing 1,940</);
    assert.match(words(out), /Google 18,420 · Bing 1,940/);
    assert.match(out, /role="img" aria-label="Google 90\.5%, Bing 9\.5%"/);
    assert.match(out, /width:90\.5%;background:var\(--s1\)/);
    assert.match(out, /width:9\.5%;background:var\(--s2\)/);
  });

  it("a missing part is a dash (and 'none' for screen readers); no bar without numbers", () => {
    const out = html(createElement(EngineSplit, { google: 120, bing: null }));
    assert.match(words(out), /Google 120 · Bing —/);
    assert.match(out, /Bing none/);
    assert.match(out, /aria-label="Google 100%, Bing 0%"/);
    assert.doesNotMatch(html(createElement(EngineSplit, { google: 0, bing: 0 })), /role="img"/);
    assert.doesNotMatch(html(createElement(EngineSplit, { google: 5, bing: 5, bar: false })), /role="img"/);
    assert.match(words(html(createElement(EngineSplit, { google: 0.0312, bing: 0.0409, format: (n: number) => `${(n * 100).toFixed(1)}%` }))), /Google 3\.1% · Bing 4\.1%/);
  });
});

const STATUS: BingStatus = {
  configured: true,
  keyValid: true,
  state: "ok",
  message: null,
  sites: [
    { url: "https://example.com/", verified: true },
    { url: "https://shop.example.com/", verified: true },
  ],
  property: "sc-domain:example.com",
  match: { site: "https://example.com/", reason: "matched", message: "example.com matches the property you picked" },
  checkedAt: "2026-12-05T10:00:00.000Z",
  summary: "2 sites found · example.com matches the property you picked",
};

describe("Settings → API keys → Bing: Test key", () => {
  const browserish = () => {
    g.window = { addEventListener() {}, removeEventListener() {}, localStorage: { getItem: () => null, setItem() {} } };
  };

  it("asks /api/bing/test for the picked property and says what Bing found", async () => {
    browserish();
    const asked: { url: string; body: string; type: string | null }[] = [];
    g.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      asked.push({ url: String(input), body: String(init?.body ?? ""), type: new Headers(init?.headers).get("content-type") });
      return Response.json(STATUS);
    }) as typeof fetch;
    const h = mount(BingTestKey, { saved: true, unsaved: false }, new Map([[PropertyContext, { selected: { siteUrl: "sc-domain:example.com" } }]]));
    await h.settle();
    const button = (h.result as ReactElement<{ children: ReactElement<{ onClick: () => void; disabled?: boolean }>[] }>).props.children[0];
    assert.equal(button.props.disabled, false);
    button.props.onClick();
    await h.settle();
    assert.deepEqual(asked.map((a) => [a.url, JSON.parse(a.body), a.type]), [["/api/bing/test", { property: "sc-domain:example.com" }, "application/json"]]);
    // (The site's icon draws its first letter here: no icon is saved in a test.)
    assert.match(words(html(h.result as ReactElement)), /Key works · 2 sites found · (E )?example\.com matches the property you picked/);
    h.unmount();
  });

  it("can't test before the key is saved, or a new one before it's saved", async () => {
    browserish();
    for (const [props, why] of [[{ saved: false, unsaved: false }, "Save a key first."], [{ saved: true, unsaved: true }, "Save the new key first, then test it."]] as const) {
      const h = mount(BingTestKey, props, new Map([[PropertyContext, { selected: null }]]));
      await h.settle();
      const out = html(h.result as ReactElement);
      assert.match(out, /disabled=""/);
      assert.ok(words(out).includes(why), why);
      h.unmount();
    }
  });

  it("each state in a word and a sentence, never the key", () => {
    assert.deepEqual(testResult(STATUS), { tone: "ok", word: "Key works", text: STATUS.summary });
    assert.deepEqual(testResult({ ...STATUS, state: "bad_key", keyValid: false, message: "Bing didn't accept the API key.", summary: "Bing didn't accept this key" }), { tone: "bad", word: "Key refused", text: "Bing didn't accept the API key." });
    assert.equal(testResult({ ...STATUS, state: "no_site", summary: "2 sites found · none matches the property you picked" }).tone, "mid");
  });

  it("the help says how to get a key, step by step", () => {
    const text = words(html(createElement(BingKeyHelp)));
    for (const step of ["bing.com/webmasters", "import them from Google Search Console", "Settings → API Access, and accept the terms", "API Key → Generate"]) assert.ok(text.includes(step), step);
  });
});

describe("Properties → the Bing card", () => {
  it("reads /api/bing/status for the property and says whether Bing is connected", async () => {
    g.window = { addEventListener() {}, removeEventListener() {} };
    const asked: string[] = [];
    g.fetch = (async (input: RequestInfo | URL) => {
      asked.push(String(input));
      return Response.json(STATUS);
    }) as typeof fetch;
    const h = mount(BingCard, { property: "sc-domain:example.com" });
    await h.settle();
    assert.deepEqual(asked, ["/api/bing/status?property=sc-domain%3Aexample.com"]);
    const out = html(h.result as ReactElement);
    assert.match(out, /aria-label="Bing connection"/);
    assert.match(out, /bing\.svg/);
    assert.match(words(out), /^Connected to Bing Webmaster Tools 2 sites found · (E )?example\.com matches the property you picked Bing key settings$/);
    assert.match(out, /data-site-icon/, "example.com has its icon");
    assert.match(out, /href="\/settings\/keys#keys-bing"/);
    h.unmount();
  });

  it("not connected: it leads to the key in Settings; other states in words", () => {
    assert.equal(bingCardText({ ...STATUS, state: "not_connected", configured: false }).title, "Connect Bing Webmaster Tools");
    assert.match(bingCardText({ ...STATUS, state: "no_site", message: "blog.example.com isn't one of the sites in your Bing Webmaster Tools account.", summary: "2 sites found · none matches the property you picked" }).text, /none matches the property you picked\. blog\.example\.com isn't one/);
    assert.equal(bingCardText({ ...STATUS, state: "throttled", message: "Bing is limiting requests from this key. Try again in an hour." }).text, "Bing is limiting requests from this key. Try again in an hour.");
  });
});
