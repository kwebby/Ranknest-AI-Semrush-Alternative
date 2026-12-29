// The tab strip's rules (../tabs): reading back saved tabs that can't be trusted, opening, closing,
// moving and naming tabs, the limits, and where a link to a tool goes.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const T = await import("../tabs");
type TabState = import("../tabs").TabState;

const open = (...hrefs: string[]): TabState => hrefs.reduce((s, href, i) => T.visitTab(s, href, i + 1), T.NO_TABS);
const keys = (s: TabState) => s.tabs.map((t) => t.key);

describe("saved tabs", () => {
  it("come back the same", () => {
    let s = open("/dashboard", "/geo/ai-visibility/results?target=x.com", "/seo/audit/a1", "/kb");
    s = T.closeTab(T.nameTab(s, "/seo/audit/a1", "example.com, Nov 24"), "/kb");
    assert.deepEqual(T.parseTabs(T.serialiseTabs(s)), JSON.parse(JSON.stringify(s)));
  });

  it("are empty, never an error, when they can't be read", () => {
    for (const raw of [null, "", "{", "null", "7", "\"x\"", "[]", "{\"tabs\":7}", "{\"tabs\":{\"0\":1},\"closed\":\"x\"}", `{"tabs":[]}${" ".repeat(200_000)}`]) {
      assert.deepEqual(T.parseTabs(raw), T.NO_TABS, String(raw).slice(0, 30));
    }
  });

  it("keep only this app's own pages, each once, and work out everything but the address, name and time", () => {
    const raw = JSON.stringify({
      tabs: [
        null, 5, [], {}, { href: "https://evil.example" }, { href: "//evil.example" }, { href: "javascript:alert(1)" }, { href: "/api/backup" }, { href: "/nope" },
        { href: "/seo/domain?target=paid.example", key: "/dashboard", title: "Fake name", at: "soon" },
        { href: "/seo/domain" },
        { href: "/seo/audit/a1", title: "x‮y\n z", at: 4, extra: { __proto__: { bad: true } } },
      ],
      closed: [{ href: "/seo/audit/a1" }, { href: "/kb" }],
    });
    assert.deepEqual(T.parseTabs(raw), {
      tabs: [
        { key: "/seo/domain", href: "/seo/domain", at: 0 },
        { key: "/seo/audit/a1", href: "/seo/audit/a1", title: "xy z", at: 4 },
      ],
      closed: [{ key: "/kb", href: "/kb", at: 0 }],
    });
  });

  it("stop at 20 open and 10 closed", () => {
    const many = (n: number, p: string) => Array.from({ length: n }, (_, i) => ({ href: `/seo/audit/${p}${i}` }));
    const s = T.parseTabs(JSON.stringify({ tabs: many(60, "o"), closed: many(60, "c") }));
    assert.equal(s.tabs.length, T.MAX_TABS);
    assert.equal(s.closed.length, T.MAX_CLOSED);
  });
});

describe("opening", () => {
  it("adds a tab at the end, or moves its own tab to the new address", () => {
    let s = open("/dashboard", "/geo/ai-visibility", "/kb");
    assert.deepEqual(keys(s), ["/dashboard", "/geo/ai-visibility", "/kb"]);
    s = T.visitTab(s, "/geo/ai-visibility/mentions?tab=cited", 9);
    assert.deepEqual(keys(s), ["/dashboard", "/geo/ai-visibility", "/kb"]);
    assert.equal(s.tabs[1].href, "/geo/ai-visibility/mentions?tab=cited");
  });

  it("ignores an address that isn't one of the app's pages", () => {
    const s = open("/dashboard");
    assert.equal(T.visitTab(s, "/login", 2), s);
    assert.equal(T.visitTab(s, "//evil.example", 2), s);
  });

  it("past 20, closes the tab unused for longest, never the one just opened, and it can be reopened", () => {
    let s = open(...Array.from({ length: T.MAX_TABS }, (_, i) => `/seo/audit/a${i}`));
    s = T.visitTab(s, "/seo/audit/a0", 100); // a0 was just used, so a1 is now the oldest
    s = T.visitTab(s, "/kb", 101);
    assert.equal(s.tabs.length, T.MAX_TABS);
    assert.ok(keys(s).includes("/kb") && keys(s).includes("/seo/audit/a0") && !keys(s).includes("/seo/audit/a1"));
    assert.deepEqual(s.closed.map((t) => t.key), ["/seo/audit/a1"]);
  });

  it("reopening a closed tab brings its name back and takes it off the closed list", () => {
    let s = T.nameTab(open("/dashboard", "/flow/3"), "/flow/3", "Trail shoes guide");
    s = T.closeTab(s, "/flow/3");
    assert.equal(T.tabLabel(s.closed[0]), "Trail shoes guide");
    s = T.visitTab(s, s.closed[0].href, 9);
    assert.equal(s.closed.length, 0);
    assert.equal(s.tabs[1].title, "Trail shoes guide");
  });
});

describe("closing", () => {
  it("goes to the tab on the right, or else on the left", () => {
    const s = open("/dashboard", "/kb", "/brain");
    assert.equal(T.neighbourOf(s.tabs, "/kb")?.key, "/brain");
    assert.equal(T.neighbourOf(s.tabs, "/brain")?.key, "/kb");
    assert.equal(T.neighbourOf(open("/kb").tabs, "/kb"), null);
    assert.equal(T.neighbourOf(s.tabs, "/nope"), null);
  });

  it("remembers the last ten closed, newest first, each once", () => {
    let s = open(...Array.from({ length: 15 }, (_, i) => `/seo/audit/a${i}`));
    for (let i = 0; i < 15; i += 1) s = T.closeTab(s, `/seo/audit/a${i}`);
    assert.equal(s.tabs.length, 0);
    assert.equal(s.closed.length, T.MAX_CLOSED);
    assert.equal(s.closed[0].key, "/seo/audit/a14");
    assert.equal(T.closeTab(s, "/nope"), s);
  });
});

describe("moving and naming", () => {
  it("moves a tab to a place in the list, and no further than the ends", () => {
    const s = open("/dashboard", "/kb", "/brain");
    assert.deepEqual(keys(T.moveTab(s, "/dashboard", 1)), ["/kb", "/dashboard", "/brain"]);
    assert.deepEqual(keys(T.moveTab(s, "/brain", -5)), ["/brain", "/dashboard", "/kb"]);
    assert.deepEqual(keys(T.moveTab(s, "/dashboard", 99)), ["/kb", "/brain", "/dashboard"]);
    assert.equal(T.moveTab(s, "/kb", 1), s);
    assert.equal(T.moveTab(s, "/nope", 0), s);
  });

  it("names only pages inside a tool, with one short line of plain text", () => {
    const s = open("/dashboard", "/flow/3");
    assert.equal(T.nameTab(s, "/dashboard", "Mine"), s);
    const named = T.nameTab(s, "/flow/3", "  A\n​guide  ");
    assert.equal(T.tabLabel(named.tabs[1]), "A guide");
    assert.equal(T.nameTab(named, "/flow/3", "A guide"), named, "the same name changes nothing, so it can't cause a render loop");
    assert.equal(T.nameTab(named, "/flow/3", "   "), named);
    assert.equal(T.cleanTitle("x".repeat(500))?.length, T.MAX_TITLE);
    assert.equal(T.tabLabel(s.tabs[1]), "AI Flow");
    // Moving on inside the same page keeps its name.
    assert.equal(T.visitTab(named, "/flow/3?x=1", 9).tabs[1].title, "A guide");
  });
});

describe("a link to a tool", () => {
  const s = open("/geo/ai-visibility/results?target=x.com", "/library/docs?q=tents", "/seo/audit/a1", "/dashboard");

  it("goes back to the page left in its tab", () => {
    assert.equal(T.resumeHref(s.tabs, "/geo/ai-visibility", "/dashboard"), "/geo/ai-visibility/results?target=x.com");
    assert.equal(T.resumeHref(s.tabs, "/kb", "/dashboard"), "/kb");
  });

  it("goes to the tool's first page from inside its tab", () => {
    assert.equal(T.resumeHref(s.tabs, "/geo/ai-visibility", "/geo/ai-visibility"), "/geo/ai-visibility");
  });

  it("opens the Library section it names, and a tool's list, never one of its documents", () => {
    assert.equal(T.resumeHref(s.tabs, "/library/docs", "/dashboard"), "/library/docs?q=tents");
    assert.equal(T.resumeHref(s.tabs, "/library/pdfs", "/dashboard"), "/library/pdfs");
    assert.equal(T.resumeHref(s.tabs, "/library", "/dashboard"), "/library");
    assert.equal(T.resumeHref(s.tabs, "/seo/audit", "/dashboard"), "/seo/audit");
  });
});
