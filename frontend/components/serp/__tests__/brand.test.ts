// The AI analysis (SERP Analyzer) and the AI keywords (Keyword Research) are written in the selected
// property's Brand Voice. These open the real pages and switch property as a user would:
//  - each run sends the property selected when it starts, waiting for the list if it's still loading
//  - switching property never starts or repeats anything, with a fresh, remembered or reopened result
//  - one property's analysis never shows for another, and each one's own still comes back free
import assert from "node:assert/strict";
import { createElement } from "react";
import { afterEach, describe, it } from "node:test";
import { KeywordResearchView, SerpAnalyzerView, open, type Page, type Request } from "./page";

const { useProperty } = await import("@/components/providers/PropertyProvider");

const A = "sc-domain:me.example";
const B = "https://second.example/";
const pages: Page[] = [];
afterEach(() => {
  for (const p of pages.splice(0)) p.close();
});

let select: (site: string) => void = () => {};
const withProperty = (View: () => unknown) =>
  function WithProperty() {
    ({ select } = useProperty());
    return createElement(View as () => null);
  };
async function start(View: () => unknown, search = "", opts: Parameters<typeof open>[2] = {}) {
  const p = await open(withProperty(View), search, opts);
  pages.push(p);
  return p;
}
async function pick(p: Page, site: string) {
  select(site);
  await p.settle();
}
const box = (p: Page) => p.find("input").find((i) => /running shoes/.test(String(i.props.placeholder)))!;
const bodies = (p: Page, path: string) => p.requests.filter((r) => r.method === "POST" && r.path === path).map((r) => r.body);
const analysed = (p: Page) => bodies(p, "/api/serp/analyze").map((b) => b.property);

let n = 0;
const fresh = (what: string) => `${what} brand ${(n += 1)}`;
/** Each analysis says whose it is, in words: the page adds an icon to a site's name. */
const SAYS = (site: unknown) => `Written for ${site === A ? "the first client" : site === B ? "the second client" : "nobody"}.`;
const ANALYSIS = { engine: "google", keyword: "x", intent: "Buy", facts: ["One"], relatedKeywords: ["two"], topicIdeas: ["Three"], social: [], model: "sample" };
const named = (r: Request) => (r.path === "/api/serp/analyze" ? { ...ANALYSIS, summary: SAYS(r.body.property) } : undefined);

describe("SERP Analyzer's analysis", () => {
  it("is for the property selected when it starts, and each one's own comes back free", async () => {
    const p = await start(SerpAnalyzerView, `keyword=${fresh("tents")}`, { replace: named });
    assert.deepEqual(p.paid(), ["POST /api/serp", "POST /api/serp/analyze"]);
    assert.ok(p.tree.root.text.includes(SAYS(A)));

    await pick(p, B);
    await p.refresh();
    assert.deepEqual(p.paid(), [], "switching starts nothing");
    await p.click("Analyze");
    assert.deepEqual(p.paid(), ["POST /api/serp/analyze"], "the results have no brand in them, so they're still free");
    assert.ok(p.tree.root.text.includes(SAYS(B)) && !p.tree.root.text.includes(SAYS(A)));

    for (const site of [A, B, A]) {
      await pick(p, site);
      await p.click("Analyze");
      assert.deepEqual(p.paid(), [], `${site}'s own is remembered`);
      assert.ok(p.tree.root.text.includes(SAYS(site)));
    }
    assert.deepEqual(analysed(p), [A, B]);
  });

  it("waits for the list of properties, and never starts twice while it waits", async () => {
    const p = await start(SerpAnalyzerView, `keyword=${fresh("poles")}`, { replace: named, slow: (r) => r.path === "/api/gsc/properties" });
    assert.deepEqual(p.paid(), ["POST /api/serp"], "it doesn't guess a property");
    const busy = p.find("button").filter((b) => /^Analy[sz]/.test(b.name));
    assert.ok(busy.length && busy.every((b) => b.props.disabled), "and can't be started again");
    await p.key(box(p), "Enter");
    assert.deepEqual(p.paid(), []);
    p.release();
    await p.settle();
    assert.deepEqual(p.paid(), ["POST /api/serp/analyze"]);
    assert.deepEqual(analysed(p), [A]);
  });

  it("with no brand can be shown for any property, free", async () => {
    let properties: unknown[] = [];
    const p = await start(SerpAnalyzerView, `keyword=${fresh("stove")}`, { replace: (r) => (r.path === "/api/gsc/properties" ? { connected: true, properties } : named(r)) });
    assert.deepEqual(analysed(p), [null]);
    p.paid();
    properties = [{ siteUrl: A }];
    const again = await start(SerpAnalyzerView, `keyword=${String(bodies(p, "/api/serp")[0].keyword)}`, { replace: named });
    assert.deepEqual(again.paid(), []);
    assert.ok(again.tree.root.text.includes(SAYS(null)));
  });

  for (const [what, meta, free] of [
    ["its own", { brandSite: A }, [A]],
    ["no", { brandSite: null }, [A, B]],
    ["an unrecorded", null, []],
  ] as const) {
    it(`reopened with ${what} brand starts nothing, and is only reused where it can be`, async () => {
      for (const site of [A, B]) {
        const report = { engine: "ai_mode", keyword: fresh("lamp"), locationName: "United States", languageCode: "en", generatedAt: "", totalResults: null, features: [], rows: [], demo: false, aiSummary: "The saved answer." };
        const p = await start(SerpAnalyzerView, `keyword=${report.keyword}&engine=ai_mode`, {
          replace: (r) =>
            r.path === "/api/serp/ai-mode"
              ? { configured: true, language: { ok: true, code: "en", name: "English" }, price: 0.004, priceChecked: "", saved: { id: "old-run", at: "2026-12-01T08:00:00Z" } }
              : r.path === "/api/history/old-run"
                ? { meta, data: { report, analysis: { ...ANALYSIS, summary: "The saved analysis." } } }
                : named(r),
        });
        await p.click(/^Open the answer saved/);
        assert.ok(p.tree.root.text.includes("The saved analysis."), "shown as it was saved");
        for (const other of [B, A, site]) await pick(p, other);
        await p.refresh();
        assert.deepEqual(p.paid(), [], "switching property starts nothing");
        assert.ok(p.tree.root.text.includes("The saved analysis."));
        await p.click("Analyze");
        assert.deepEqual(p.paid(), (free as readonly string[]).includes(site) ? [] : ["POST /api/serp/analyze"], `Analyze, for ${site}`);
      }
    });
  }

  it("says why when the property is refused, and only then uses the server's words", async () => {
    const message = "This Google account doesn't have that site. Nothing was read or changed.";
    for (const [error, says] of [["unknown_property", message], ["sites_unavailable", message], ["analyze_failed", "Analysis failed — please retry."]] as const) {
      const p = await start(SerpAnalyzerView, `keyword=${fresh("boots")}`, { replace: (r) => (r.path === "/api/serp/analyze" ? { error, message } : undefined) });
      assert.ok(p.tree.root.text.includes(says), error);
      assert.equal(p.tree.root.text.includes(message), says === message);
    }
  });
});

describe("Keyword Research", () => {
  it("sends the property selected when it starts, and switching starts nothing", async () => {
    const p = await start(KeywordResearchView);
    await p.type(box(p), "tents");
    for (const site of [A, B]) {
      await pick(p, site);
      await p.refresh();
      assert.deepEqual(p.paid(), []);
      await p.click("Research");
      assert.deepEqual(p.paid(), [], "it asks the price first");
      await p.click("Run lookup");
      assert.deepEqual(p.paid(), ["POST /api/keywords/research"]);
    }
    await pick(p, A);
    assert.deepEqual(p.paid(), []);
    const lookup = (property: string) => ({ seed: "tents", source: "ai", locationName: "United States", languageCode: "en", property });
    assert.deepEqual(bodies(p, "/api/keywords/research"), [A, B].flatMap((property) => [{ ...lookup(property), quote: true }, { ...lookup(property), card: "card-1" }]));
  });

  it("says why when the property is refused", async () => {
    const message = "This Google account doesn't have that site. Nothing was read or changed.";
    const p = await start(KeywordResearchView, "", { replace: (r) => (r.method === "POST" ? { error: "unknown_property", message } : undefined) });
    await p.type(box(p), "tents");
    await p.click("Research");
    assert.ok(p.tree.root.text.includes(message));
    assert.equal(box(p).props.value, "tents");
  });
});
