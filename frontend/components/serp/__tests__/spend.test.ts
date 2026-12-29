// What the four research tools may spend. Each run buys data from DataForSEO, so it may only start from
// the form, a keyword's own SERP button (once), a section, filter or "Load more" that loads its own rows,
// and each comparison's own button. Nothing else on the page may start one: opening an address, views, row
// picks, the details panel, sorting, searching, exporting, or coming back to something already loaded.
// These tests press the real pages (./page).
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BacklinkAnalyzerView, DomainResearchView, KeywordResearchView, SerpAnalyzerView, open, panel, pressed, toolbar, type Page } from "./page";
import { El, fire } from "./tree";

let n = 0;
/** Reports and rows are remembered for the whole session, so each test looks at its own site. */
const fresh = (name = "site") => `${name}${(n += 1)}.example`;

const pages: Page[] = [];
const start: typeof open = async (...args) => {
  const p = await open(...args);
  pages.push(p);
  return p;
};
afterEach(() => {
  for (const p of pages.splice(0)) p.close();
});

const box = (p: Page, placeholder: RegExp): El => {
  const el = p.find("input").find((i) => placeholder.test(String(i.props.placeholder)));
  assert.ok(el, `no box like ${placeholder}`);
  return el;
};

/** Opens a report by typing a site and pressing Enter, and leaves no request unread. */
async function report(View: () => unknown, opts?: Parameters<typeof open>[2], site = fresh()) {
  const p = await start(View, "", opts);
  await p.type(box(p, /^e\.g\. example\.com$/), site);
  await p.key(box(p, /^e\.g\. example\.com$/), "Enter");
  p.paid();
  return p;
}

/** Presses everything that only looks at what's already loaded, and checks that none of it spends. */
async function lookAround(p: Page, what: string): Promise<void> {
  let pressed = 0;
  // Rows and chart marks that can be picked. Filters and sections are also pressed in, but they're in named groups.
  const choosers = /^(Report sections|Which |Engine|Platform|Match|Intent|Link gap level|Referring domains or networks|Pages or subdomains)/;
  const pickable = () => p.find("button").filter((b) => b.props["aria-pressed"] !== undefined && !choosers.test(String(b.parent?.props["aria-label"])) && !b.closest("[data-group]"));
  for (let i = 0; i < Math.min(40, pickable().length); i += 1) {
    const el = pickable()[i];
    if (el && !/^Show every topic|topic in the table$/.test(el.name)) {
      await p.press(el);
      pressed += 1;
    }
  }
  for (const th of p.find("th").filter((t) => t.props.onClick)) {
    fire(th, "onClick");
    await p.settle();
    pressed += 1;
  }
  for (const input of p.find("input").filter((i) => /^Filter|^Contains|^Does not/.test(String(i.props.placeholder)))) {
    await p.type(input, "a");
    await p.type(input, "");
    pressed += 1;
  }
  toolbar.runExport();
  await p.settle();
  assert.ok(pressed > 0, `${what}: there was something to press`);
  assert.deepEqual(p.paid(), [], `${what}: picking, sorting, searching and exporting are free`);
}

/** The details panel's buttons and links: none may spend, or open a page that does. */
async function usePanel(p: Page, what: string): Promise<void> {
  const before = p.pushed.length;
  for (const a of panel(p).all.filter((el) => el.tag === "a")) {
    assert.doesNotMatch(String(a.props.href), /^\/seo\//, `${what}: the panel links to a page that can start a run`);
  }
  // Copy says how it went for a moment, so an earlier press can still show.
  for (const name of [/^Ask AI about this$/, /^Add to notes$/, /^(Copy|Copied|Couldn't copy)$/]) {
    const button = panel(p).all.find((el) => el.tag === "button" && name.test(el.name));
    assert.ok(button, `${what}: the panel has ${name}`);
    await p.press(button);
  }
  assert.deepEqual(p.paid(), [], `${what}: the panel's actions are free`);
  assert.deepEqual(p.pushed.slice(before).filter((href) => href.startsWith("/seo/")), [], `${what}: and open no tool`);
}

/* ------------------------------------------------------- how runs start */

describe("opening a tool", () => {
  const VIEWS = { SerpAnalyzerView, DomainResearchView, BacklinkAnalyzerView, KeywordResearchView };
  for (const [name, View] of Object.entries(VIEWS)) {
    it(`${name} starts nothing by itself, nor when it's opened again`, async () => {
      for (let i = 0; i < 2; i += 1) {
        const p = await start(View);
        await p.refresh();
        assert.deepEqual(p.paid(), []);
        p.close();
      }
    });
  }

  it("Keyword Research ignores a keyword in its address", async () => {
    const p = await start(KeywordResearchView, "keyword=tents&seed=tents&q=tents");
    await p.refresh();
    assert.deepEqual(p.paid(), []);
  });
});

describe("an address with a search in it", () => {
  for (const [name, View, search, placeholder] of [
    ["SERP Analyzer", SerpAnalyzerView, "engine=bing&location=Canada&language=fr&keyword", /running shoes/],
    ["Competitor Analysis", DomainResearchView, "location=Canada&language=fr&target", /^e\.g\. example\.com$/],
    ["Backlink Analyzer", BacklinkAnalyzerView, "mode=subdomain&target", /^e\.g\. example\.com$/],
  ] as const) {
    // Any website can link to one, and a reload opens it again.
    it(`${name} only fills in the form, however it was opened`, async () => {
      const what = fresh();
      const p = await start(View, `${search}=${what}`, { linked: true });
      for (let i = 0; i < 3; i += 1) await p.refresh();
      assert.equal(box(p, placeholder).props.value, what);
      assert.deepEqual(p.paid(), []);
      const typed = fresh("typed");
      await p.type(box(p, placeholder), typed);
      await p.refresh();
      assert.equal(box(p, placeholder).props.value, typed, "typing over it stays");
      await p.key(box(p, placeholder), "Enter");
      assert.match(p.paid()[0], /^POST \/api\/(serp|domain|backlinks)$/, "and Enter runs it");
    });
  }

  it("SERP Analyzer runs it once after a keyword's own button, however often Next gives it the same address", async () => {
    const p = await start(SerpAnalyzerView, `keyword=${fresh("tents")}&engine=bing&location=Canada&language=fr`);
    assert.deepEqual(p.paid(), ["POST /api/serp", "POST /api/serp/analyze"]);
    const { body } = p.requests.find((r) => r.path === "/api/serp")!;
    assert.deepEqual([body.engine, body.locationName, body.languageCode], ["bing", "Canada", "fr"]);
    await p.type(box(p, /running shoes/), "something else");
    for (let i = 0; i < 3; i += 1) await p.refresh();
    assert.deepEqual(p.paid(), [], "typing over it and drawing it again run nothing");
    assert.equal(box(p, /running shoes/).props.value, "something else", "and the text stays");
  });

  it("SERP Analyzer doesn't try again by itself when that run fails", async () => {
    // Nothing is remembered after a run that failed, so a second try would be a second purchase.
    const p = await start(SerpAnalyzerView, `keyword=${fresh()}`, { replace: (r) => (r.method === "POST" ? { error: "fetch_failed" } : undefined) });
    assert.deepEqual(p.paid(), ["POST /api/serp"]);
    for (let i = 0; i < 3; i += 1) await p.refresh();
    assert.deepEqual(p.paid(), []);
  });

  it("a press is good for its own address, once", () => {
    const { openAndRun, takePress } = pressed;
    const went: string[] = [];
    openAndRun((href) => void went.push(href), "/seo/serp-analyzer?keyword=caf%C3%A9%20tents&engine=bing");
    assert.deepEqual(went, ["/seo/serp-analyzer?keyword=caf%C3%A9%20tents&engine=bing"]);
    assert.equal(takePress(new URLSearchParams("keyword=café tents&engine=bing")), true);
    assert.equal(takePress(new URLSearchParams("keyword=café tents&engine=bing")), false);
    openAndRun(() => {}, "/seo/serp-analyzer?keyword=tents");
    assert.equal(takePress(new URLSearchParams("keyword=boots")), false);
    assert.equal(takePress(new URLSearchParams("keyword=tents")), false, "another address used it up");
  });

  for (const [name, View] of [["Competitor Analysis", DomainResearchView], ["Backlink Analyzer", BacklinkAnalyzerView]] as const) {
    it(`${name} looks for a saved report before it buys one`, async () => {
      const p = await report(View, { replace: (r) => (r.method === "POST" ? { error: "fetch_failed" } : undefined) });
      const asked = p.requests.filter((r) => /^\/api\/(domain|backlinks)$/.test(r.path));
      assert.deepEqual(asked.map((r) => r.method), ["GET", "POST"]);
      for (let i = 0; i < 3; i += 1) await p.refresh();
      assert.deepEqual(p.paid(), [], "and doesn't try again by itself when that fails");
    });
  }
});

describe("the form", () => {
  it("SERP Analyzer runs on Analyze or Enter, and never from typing or choosing", async () => {
    const p = await start(SerpAnalyzerView);
    const word = fresh("boots");
    await p.type(box(p, /running shoes/), word);
    for (const engine of ["Bing", "Yahoo", "Baidu", "Google AI Mode", "YouTube", "Amazon", "Google"]) await p.click(engine);
    assert.deepEqual(p.paid(), []);
    await p.click("Analyze");
    assert.deepEqual(p.paid(), ["POST /api/serp", "POST /api/serp/analyze"]);
    await p.click("Analyze");
    assert.deepEqual(p.paid(), [], "the same search again comes from memory");
    await p.type(box(p, /running shoes/), fresh("poles"));
    await p.key(box(p, /running shoes/), "Enter");
    assert.deepEqual(p.paid(), ["POST /api/serp", "POST /api/serp/analyze"]);
  });

  it("Keyword Research runs on Research or Enter, and never from typing or choosing", async () => {
    const p = await start(KeywordResearchView);
    await p.type(box(p, /running shoes/), "tents");
    for (const platform of ["Google", "Bing", "Amazon", "AI"]) await p.click(platform);
    assert.deepEqual(p.paid(), []);
    await p.click("Research");
    assert.deepEqual(p.paid(), [], "Research asks the price first");
    await p.click("Run lookup");
    assert.deepEqual(p.paid(), ["POST /api/keywords/research"]);
    await p.key(box(p, /running shoes/), "Enter");
    assert.deepEqual(p.paid(), [], "and so does Enter");
    await p.click("Run lookup");
    assert.deepEqual(p.paid(), ["POST /api/keywords/research"]);
  });

  for (const [name, View, path] of [["Competitor Analysis", DomainResearchView, "/api/domain"], ["Backlink Analyzer", BacklinkAnalyzerView, "/api/backlinks"]] as const) {
    it(`${name} opens a saved report free, and only Re-run buys another`, async () => {
      const site = fresh();
      const first = await report(View, undefined, site);
      const overview = { ...first.requests.length && {}, ...(await (await fetch(path, { method: "POST", body: JSON.stringify({ target: site }) })).json()) };
      first.close();

      const other = fresh();
      const p = await start(View, "", { replace: (r) => (r.method === "GET" && r.path === path ? { found: true, overview: { ...overview, target: other }, savedAt: "2026-11-01" } : undefined) });
      await p.type(box(p, /^e\.g\. example\.com$/), other);
      assert.deepEqual(p.paid(), [], "typing");
      await p.click("Analyze");
      assert.ok(p.tree.root.text.includes("Saved report"));
      assert.deepEqual(p.paid(), [], "a saved report");
      await p.click("Re-run");
      assert.deepEqual(p.paid(), [`POST ${path}`], "Re-run");
      await p.click("Analyze");
      assert.deepEqual(p.paid(), [], "the same report again comes from memory");
    });

    it(`${name} remembers a report for the session, even when it isn't saved`, async () => {
      // No saved report is ever found here, so only memory can stop a second purchase.
      const p = await report(View);
      await p.click("Analyze");
      await p.key(box(p, /^e\.g\. example\.com$/), "Enter");
      assert.deepEqual(p.paid(), []);
    });
  }
});

/* ---------------------------------------------------------- Google AI Mode */

describe("Google AI Mode", () => {
  const ask = async (opts?: Parameters<typeof open>[2]) => {
    const p = await start(SerpAnalyzerView, "", opts);
    await p.click("Google AI Mode");
    await p.type(box(p, /running shoes/), fresh("jacket"));
    await p.click("Analyze");
    return p;
  };

  it("shows its price first, spends nothing on Cancel, and runs once when confirmed", async () => {
    const p = await ask();
    assert.match(p.tree.root.text, /\$0\.004 from your DataForSEO balance \(list price, checked 2026-10-28/);
    assert.deepEqual(p.paid(), [], "only the free check has run");
    await p.click("Cancel");
    assert.deepEqual(p.paid(), []);
    await p.click("Analyze");
    await p.click("Ask · $0.004");
    assert.deepEqual(p.paid(), ["POST /api/serp", "POST /api/serp/analyze"]);
  });

  it("asks first when a keyword's own button starts it, too", async () => {
    const p = await start(SerpAnalyzerView, `keyword=${fresh("jacket")}&engine=ai_mode`);
    assert.deepEqual(p.paid(), []);
    assert.ok(p.one("button", "Ask · $0.004"));
    await p.click("Cancel");
    await p.refresh();
    assert.equal(p.find("button", /^Ask ·/).length, 0, "and only once");
    assert.deepEqual(p.paid(), []);
  });

  it("explains a language it can't answer in, and offers nothing to buy", async () => {
    const message = "AI Mode doesn't answer in Swahili.";
    const p = await ask({ replace: (r) => (r.path === "/api/serp/ai-mode" ? { configured: true, language: { ok: false, code: "sw", name: "Swahili", message, supported: [] }, price: 0.004, priceChecked: "", saved: null } : undefined) });
    assert.ok(p.tree.root.text.includes(message));
    assert.equal(p.find("button", /^Ask ·/).length, 0);
    assert.deepEqual(p.paid(), []);
  });

  it("opens the answer saved today for free", async () => {
    const report = { engine: "ai_mode", keyword: "x", locationName: "United States", languageCode: "en", generatedAt: "", totalResults: null, features: [], rows: [], demo: false, aiSummary: "The saved answer." };
    const p = await ask({
      replace: (r) =>
        r.path === "/api/serp/ai-mode"
          ? { configured: true, language: { ok: true, code: "en", name: "English" }, price: 0.004, priceChecked: "", saved: { id: "old-run", at: "2026-12-01T08:00:00Z" } }
          : r.path === "/api/history/old-run"
            ? { data: { report, analysis: null } }
            : undefined,
    });
    await p.click(/^Open the answer saved .* instead — free$/);
    assert.ok(p.tree.root.text.includes("The saved answer."));
    assert.deepEqual(p.paid(), []);
  });

  it("only fills the box from one of Google's suggestions", async () => {
    const p = await ask();
    await p.click("Ask · $0.004");
    p.paid();
    const suggestion = p.find("button").find((b) => /^Put “/.test(String(b.props.title)));
    assert.ok(suggestion, "the answer has suggestions");
    await p.press(suggestion);
    assert.ok(String(suggestion.props.title).includes(String(box(p, /running shoes/).props.value)));
    assert.deepEqual(p.paid(), []);
  });
});

/* ------------------------------------------------------ SERP and keywords */

describe("looking at results", () => {
  it("SERP Analyzer: every view, pick and panel action is free", async () => {
    const p = await start(SerpAnalyzerView, `keyword=${fresh("stove")}`);
    p.paid();
    for (const view of ["results", "page", "analysis", "results"]) {
      await p.view(view);
      assert.deepEqual(p.paid(), [], view);
      if (view !== "analysis") await lookAround(p, view);
    }
    await p.view("page");
    await p.click("Read the AI analysis");
    assert.ok(p.find("section", /^Summary/).length > 0, "it opens the analysis that has already run");
    assert.deepEqual(p.paid(), [], "which is free");
    await p.view("results");
    await usePanel(p, "SERP Analyzer");
  });

  it("SERP Analyzer: an AI analysis runs after its own results, or from its own button, and never from a view", async () => {
    const slow = await start(SerpAnalyzerView, `keyword=${fresh("lamp")}`, { slow: (r) => r.path === "/api/serp/analyze" });
    assert.deepEqual(slow.paid(), ["POST /api/serp", "POST /api/serp/analyze"]);
    for (const view of ["page", "analysis", "page", "results"]) await slow.view(view);
    assert.deepEqual(slow.paid(), [], "nor while one is running");
    slow.release();

    const report = { engine: "ai_mode", keyword: fresh("lamp"), locationName: "United States", languageCode: "en", generatedAt: "", totalResults: null, features: [], rows: [], demo: false, aiSummary: "Saved." };
    const p = await start(SerpAnalyzerView, `keyword=${report.keyword}&engine=ai_mode`, {
      replace: (r) =>
        r.path === "/api/serp/ai-mode"
          ? { configured: true, language: { ok: true, code: "en", name: "English" }, price: 0.004, priceChecked: "", saved: { id: "old-run", at: "2026-12-01T08:00:00Z" } }
          : r.path === "/api/history/old-run"
            ? { data: { report, analysis: null } }
            : undefined,
    });
    await p.click(/^Open the answer saved/);
    for (const view of ["analysis", "results", "analysis"]) await p.view(view);
    await p.refresh();
    assert.deepEqual(p.paid(), [], "a saved answer without one isn't analyzed by looking at it");
    await p.click("Analyze with AI");
    assert.deepEqual(p.paid(), ["POST /api/serp/analyze"]);
  });

  it("Keyword Research: every filter, view, pick and panel action is free", async () => {
    const p = await start(KeywordResearchView);
    await p.click("Google");
    await p.type(box(p, /running shoes/), "tents");
    await p.click("Research");
    await p.click("Run lookup");
    p.paid();
    for (const name of ["Broad", "Phrase match", "Questions", "Related", "All"]) await p.click(name);
    const select = p.find("select").find((s) => s.text.includes("Any volume"))!;
    await p.type(select, "100");
    await p.type(select, "0");
    assert.deepEqual(p.paid(), [], "filters");
    for (const view of ["table", "wins", "topics", "table"]) {
      await p.view(view);
      assert.deepEqual(p.paid(), [], view);
      await lookAround(p, view);
    }
    await p.view("topics");
    await p.press(p.find("button", /Show only this topic in the table$/)[0]);
    await p.click(/^Reset ·/);
    await p.view("wins");
    await p.click("Filter the table to these limits");
    await p.click(/^Reset ·/);
    assert.deepEqual(p.paid(), [], "the views' own buttons");
    await usePanel(p, "Keyword Research");
    const tools = () => p.pushed.filter((href) => href.startsWith("/seo/"));
    assert.deepEqual(tools(), [], "only the SERP column opens the SERP Analyzer");
    await p.view("table");
    await p.press(p.find("button", /^Analyze Bing SERP for “/)[0]);
    assert.match(tools()[0], /^\/seo\/serp-analyzer\?keyword=.+&engine=bing&/);
    assert.equal(pressed.takePress(new URLSearchParams(tools()[0].split("?")[1])), true, "where the press starts the run");
  });
});

/* ----------------------------------------------------- sections and limits */

/** Opens a section by its tab. */
const section = async (p: Page, name: string) => {
  const tab = p.find("button", name).find((b) => b.parent?.props["aria-label"] === "Report sections");
  assert.ok(tab, `there's a ${name} tab`);
  await p.press(tab);
};
const lastBody = (p: Page) => p.requests[p.requests.length - 1].body;

describe("Backlink Analyzer's sections", () => {
  it("each load their own rows once, with the limits they've always had", async () => {
    const p = await report(BacklinkAnalyzerView);
    await lookAround(p, "Overview");
    for (const [name, view, limit] of [["Backlinks", "backlinks", 500], ["Referring Domains", "referring-domains", 200], ["Anchors", "anchors", 100], ["Best Pages", "pages", 100]] as const) {
      await section(p, name);
      assert.deepEqual(p.paid(), ["POST /api/backlinks/table"], name);
      assert.deepEqual([lastBody(p).view, lastBody(p).limit], [view, limit]);
      await lookAround(p, name);
      await usePanel(p, name);
    }
    for (const name of ["Backlinks", "Best Pages", "Referring Domains", "Anchors", "Overview", "Backlinks"]) await section(p, name);
    assert.deepEqual(p.paid(), [], "opening a section again is free");

    await p.click("Toxic");
    assert.deepEqual(p.paid(), ["POST /api/backlinks/table"], "a filter loads its own rows");
    await p.click("All");
    await p.click("Toxic");
    assert.deepEqual(p.paid(), [], "once");
    await p.click(/^Load more/);
    assert.deepEqual(p.paid(), ["POST /api/backlinks/table"]);
    assert.deepEqual([lastBody(p).offset, lastBody(p).limit], [500, 500]);

    await section(p, "Referring Domains");
    const networks = p.one("button", "Networks · PBN risk");
    await p.key(networks, "ArrowRight");
    fire(p.one("button", "Referring domains"), "onKeyDown", { key: "ArrowRight" });
    await p.settle();
    assert.deepEqual(p.paid(), [], "an arrow key doesn't choose Networks");
    await p.press(networks);
    assert.deepEqual(p.paid(), ["POST /api/backlinks/table"]);
    assert.deepEqual([lastBody(p).view, lastBody(p).limit], ["networks", 100]);
  });

  it("never ask AI about the profile by themselves, and its button asks once", async () => {
    const p = await report(BacklinkAnalyzerView, { slow: (r) => r.path === "/api/backlinks/analyze" });
    for (const view of ["growth", "report"]) await p.view(view);
    for (const name of ["Anchors", "Overview"]) await section(p, name);
    await p.refresh();
    assert.deepEqual(p.paid(), ["POST /api/backlinks/table"], "only the Anchors rows");
    await p.click("Analyze with AI");
    for (const view of ["growth", "report"]) await p.view(view);
    for (const name of ["Anchors", "Overview"]) await section(p, name);
    assert.equal(p.find("button", "Analyze with AI").length, 0, "it can't be asked twice");
    p.release();
    await p.settle();
    assert.match(p.tree.root.text, /Healthy\. See .*rival\.example/);
    assert.deepEqual(p.paid(), ["POST /api/backlinks/analyze"]);
  });

  it("wait for rows that are still loading, and don't buy them twice", async () => {
    const p = await report(BacklinkAnalyzerView, { slow: (r) => r.path === "/api/backlinks/table" });
    await section(p, "Anchors");
    await section(p, "Overview");
    await section(p, "Anchors");
    await p.view("growth");
    await p.view("report");
    assert.deepEqual(p.paid(), ["POST /api/backlinks/table"]);
    p.release();
    await p.settle();
    assert.ok(p.tree.root.text.includes("Distribution — by referring domains"), "and they show when they arrive");
    assert.deepEqual(p.paid(), []);
  });

  it("keep a link gap, and one still running, while the Growth view is on screen", async () => {
    const p = await report(BacklinkAnalyzerView, { slow: (r) => r.path === "/api/backlinks/gap" });
    await section(p, "Competitive");
    assert.deepEqual(p.paid(), [], "the form asks for nothing");
    assert.equal(box(p, /yourdomain/).props.value, "me.example", "you are the property in the sidebar");
    await p.click("Find link gaps");
    assert.deepEqual(p.paid(), ["POST /api/backlinks/gap"]);
    await p.view("growth");
    assert.equal(p.find("button", "Find link gaps").length, 0, "the report is out of sight");
    await lookAround(p, "Growth, with a gap running");
    p.release();
    await p.settle();
    await p.view("report");
    assert.ok(p.one("button", "Source URLs"), "the gap is there");
    assert.deepEqual(p.paid(), [], "and wasn't bought again");
    await p.view("growth");
    await p.view("report");
    assert.ok(p.one("button", "Source URLs"), "and still there");
    assert.deepEqual(p.paid(), []);
  });

  it("run a link gap from its button, and its other list when it's chosen, once", async () => {
    const p = await report(BacklinkAnalyzerView);
    await section(p, "Competitive");
    for (const d of ["r1.example", "r2.example", "r3.example", "r4.example", "r5.example"]) {
      const add = p.find("input").find((i) => i.props.placeholder === "competitor.com");
      if (!add) break;
      await p.type(add, d);
      await p.key(add, "Enter");
    }
    assert.equal(p.find("button", /^Remove /).length, 4, "four competitors at most");
    assert.deepEqual(p.paid(), [], "filling the form in");
    await p.click("Find link gaps");
    assert.deepEqual(p.paid(), ["POST /api/backlinks/gap"]);
    assert.deepEqual([lastBody(p).level, lastBody(p).limit, lastBody(p).compare], ["domain", 100, true]);
    await lookAround(p, "the link gap");
    fire(p.one("button", "Root domains"), "onKeyDown", { key: "ArrowRight" });
    await p.settle();
    assert.deepEqual(p.paid(), [], "an arrow key doesn't choose Source URLs");
    await p.click("Source URLs");
    assert.deepEqual(p.paid(), ["POST /api/backlinks/gap"]);
    assert.deepEqual([lastBody(p).level, lastBody(p).compare, lastBody(p).limit], ["page", false, 100]);
    await p.click("Root domains");
    await p.click("Source URLs");
    assert.deepEqual(p.paid(), []);
  });
});

describe("Competitor Analysis' sections", () => {
  it("each load their own rows once, with the limits they've always had", async () => {
    const p = await report(DomainResearchView);
    await lookAround(p, "Overview");
    for (const [name, view, limit] of [["Organic Keywords", "organic", 1000], ["Top Pages", "pages", 100], ["Competitors", "competitors", undefined]] as const) {
      await section(p, name);
      assert.deepEqual(p.paid(), ["POST /api/domain/table"], name);
      assert.deepEqual([lastBody(p).view, lastBody(p).limit], [view, limit]);
      await lookAround(p, name);
      await usePanel(p, name);
    }
    for (const name of ["Organic Keywords", "Competitors", "Top Pages", "Overview", "Compare", "Keyword Gap", "Organic Keywords"]) await section(p, name);
    assert.deepEqual(p.paid(), [], "opening a section again is free");
    await p.click("Improved");
    assert.deepEqual(p.paid(), ["POST /api/domain/table"]);
    await p.click("All");
    await p.click("Improved");
    assert.deepEqual(p.paid(), []);
    await p.click(/^Load more/);
    assert.deepEqual([p.paid(), lastBody(p).offset, lastBody(p).limit], [["POST /api/domain/table"], 1000, 1000]);

    await section(p, "Top Pages");
    fire(p.one("button", "Top pages"), "onKeyDown", { key: "ArrowRight" });
    await p.settle();
    assert.deepEqual(p.paid(), [], "an arrow key doesn't choose Subdomains");
    await p.click("Subdomains");
    assert.deepEqual(p.paid(), ["POST /api/domain/table"]);
    assert.deepEqual([lastBody(p).view, lastBody(p).limit], ["subdomains", undefined]);
  });

  it("wait for rows that are still loading, and don't buy them twice", async () => {
    const p = await report(DomainResearchView, { slow: (r) => r.path === "/api/domain/table" });
    await section(p, "Competitors");
    await section(p, "Overview");
    await section(p, "Competitors");
    for (const view of ["positioning", "overlap", "report"]) await p.view(view);
    assert.deepEqual(p.paid(), ["POST /api/domain/table"]);
    p.release();
    await p.settle();
    assert.ok(p.tree.root.text.includes("Competitive positioning"));
    assert.deepEqual(p.paid(), []);
  });

  it("load a top page's keywords when its row opens, never when it's picked, and once", async () => {
    const p = await report(DomainResearchView);
    await section(p, "Top Pages");
    p.paid();
    const rows = () => p.find("tr").filter((tr) => tr.props.onClick);
    const name = () => rows()[0].all.find((el) => el.tag === "button" && el.props["aria-pressed"] !== undefined)!;
    await p.press(name());
    assert.equal(name().props["aria-pressed"], true, "it's picked");
    assert.ok(panel(p).text.startsWith("Top page"), "and in the panel");
    assert.deepEqual(p.paid(), [], "picking it is free");
    await p.press(rows()[0].all.find((el) => el.tag === "a")!);
    assert.deepEqual(p.paid(), [], "so is its link");
    await p.press(p.find("button", /^Show the keywords for/)[0]);
    assert.deepEqual(p.paid(), ["POST /api/domain/page-keywords"]);
    assert.equal(lastBody(p).limit, 25);
    await p.press(p.find("button", /^Hide the keywords for/)[0]);
    await p.press(p.find("button", /^Show the keywords for/)[0]);
    assert.deepEqual(p.paid(), [], "opening the same row again is free");
  });
});

describe("arrow keys", () => {
  for (const [name, View, tab, chip] of [
    ["Competitor Analysis", DomainResearchView, "Organic Keywords", "All"],
    ["Backlink Analyzer", BacklinkAnalyzerView, "Backlinks", "All"],
  ] as const) {
    it(`${name}: never open a section or choose a filter, which can load paid rows`, async () => {
      const p = await report(View);
      const press = async (el: El) => {
        for (const k of ["ArrowRight", "ArrowLeft", "ArrowDown", "Home", "End"]) await p.key(el, k);
      };
      const tabs = () => p.find("button").filter((b) => b.parent?.props["aria-label"] === "Report sections");
      await press(tabs()[0]);
      assert.equal(tabs()[0].props["aria-pressed"], true, "the section stays");
      assert.deepEqual(p.paid(), []);
      await section(p, tab);
      assert.deepEqual(p.paid().length, 1);
      await press(p.one("button", chip));
      assert.equal(p.one("button", chip).props["aria-pressed"], true, "the filter stays");
      assert.deepEqual(p.paid(), []);
    });
  }
});

describe("Competitor Analysis' extra views", () => {
  it("load nothing when there's nothing to show yet", async () => {
    const p = await report(DomainResearchView);
    for (const view of ["positioning", "overlap", "positioning", "report", "overlap"]) {
      await p.view(view);
      assert.deepEqual(p.paid(), [], view);
    }
    assert.ok(p.tree.root.text.includes("No keyword gap yet"));
    await p.view("positioning");
    assert.ok(p.tree.root.text.includes("Competitors aren’t loaded yet"));
    await usePanel(p, "Positioning");
  });

  it("show what the sections have loaded, and never another site's", async () => {
    const p = await report(DomainResearchView);
    await section(p, "Competitors");
    await section(p, "Overview");
    p.paid();
    await p.view("positioning");
    assert.ok(p.tree.root.text.includes("Competitive positioning"));
    await lookAround(p, "Positioning");

    await p.type(box(p, /^e\.g\. example\.com$/), fresh("another"));
    await p.click("Analyze");
    assert.deepEqual(p.paid(), ["POST /api/domain"]);
    await p.view("positioning");
    assert.ok(p.tree.root.text.includes("Competitors aren’t loaded yet"), "a new report starts empty");
    assert.deepEqual(p.paid(), []);
  });

  it("Compare and Keyword Gap run from their buttons, and the Overlap view only redraws the last gap", async () => {
    const p = await report(DomainResearchView);
    const add = async (d: string) => {
      await p.type(box(p, /competitor\.com/), d);
      await p.key(box(p, /competitor\.com/), "Enter");
    };
    await section(p, "Compare");
    await add("r1.example");
    assert.deepEqual(p.paid(), []);
    await p.press(p.find("button", "Compare").find((b) => String(b.props.className).includes("rn-btn-pri"))!);
    assert.deepEqual(p.paid(), ["POST /api/domain/compare"]);
    await p.view("overlap");
    await p.view("report");
    assert.ok(p.find("td").some((td) => td.text.includes("r1.example")), "the comparison is still there");
    assert.deepEqual(p.paid(), []);

    await section(p, "Keyword Gap");
    await add("r1.example");
    await add("r2.example");
    assert.deepEqual(p.paid(), []);
    await p.click("Find gaps");
    assert.deepEqual(p.paid(), ["POST /api/domain/keyword-gap"]);
    assert.equal(lastBody(p).quadrant, "missing");
    await lookAround(p, "Keyword Gap");
    await p.click("Weak");
    assert.deepEqual([p.paid(), lastBody(p).quadrant], [["POST /api/domain/keyword-gap"], "weak"]);

    for (const name of ["Overview", "Compare"]) await section(p, name);
    await p.view("overlap");
    assert.match(p.tree.root.text, /Weak: You rank, but worse than a competitor\./);
    assert.equal(p.find("button", "Strong").length, 0, "another kind can't be run from here");
    await lookAround(p, "Overlap");

    await p.type(box(p, /^e\.g\. example\.com$/), fresh("another"));
    await p.click("Analyze");
    assert.deepEqual(p.paid(), ["POST /api/domain"]);
    await p.view("overlap");
    assert.ok(p.tree.root.text.includes("No keyword gap yet"), "another site's report doesn't show this one's gap");
    assert.deepEqual(p.paid(), []);
  });
});
