// What each tool shows when it can't run: not set up, failed, and demo data. These can't be seen on the
// sample app, which is set up, so the real pages are drawn with those answers instead.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BacklinkAnalyzerView, DomainResearchView, KeywordResearchView, SerpAnalyzerView, answer, open, type Page } from "./page";

const pages: Page[] = [];
afterEach(() => {
  for (const p of pages.splice(0)) p.close();
});

let n = 0;
/** Each tool, with what starts its run and its own words. */
const TOOLS = [
  { name: "SERP Analyzer", View: SerpAnalyzerView, box: /running shoes/, failed: /Couldn’t load this SERP/ },
  { name: "Competitor Analysis", View: DomainResearchView, box: /^e\.g\. example\.com$/, failed: /Couldn’t load this domain\. Check it and try again\./ },
  { name: "Backlink Analyzer", View: BacklinkAnalyzerView, box: /^e\.g\. example\.com$/, failed: /Couldn’t load this backlink profile\. Check the domain and try again\./ },
  { name: "Keyword Research", View: KeywordResearchView, box: /running shoes/, failed: /Couldn’t run keyword research\. Please try again\./ },
];

async function ran(tool: (typeof TOOLS)[number], replace?: NonNullable<Parameters<typeof open>[2]>["replace"]) {
  const p = await open(tool.View, "", { replace });
  pages.push(p);
  const box = p.find("input").find((i) => tool.box.test(String(i.props.placeholder)))!;
  await p.type(box, `state${(n += 1)}.example`);
  await p.key(box, "Enter");
  // Keyword Research asks the price first: yes.
  if (p.find("button", /^Run lookup$/).length) await p.click("Run lookup");
  return p;
}
const refuse = (error: string) => (r: { method: string }) => (r.method === "POST" ? { error } : undefined);

for (const tool of TOOLS) {
  describe(tool.name, () => {
    it("says when it isn't set up, and links to the keys", async () => {
      const p = await ran(tool, refuse("not_configured"));
      assert.match(p.tree.root.text, /Not set up/);
      assert.match(p.tree.root.text, /Settings → API Keys/);
      assert.equal(p.one("a", /Open API Keys/).props.href, "/settings/keys");
      assert.doesNotMatch(p.tree.root.text, /Failed/);
    });

    it("says when a run fails, and shows no report", async () => {
      const p = await ran(tool, refuse("fetch_failed"));
      assert.match(p.tree.root.text, tool.failed);
      assert.match(p.tree.root.text, /Failed/);
      assert.equal(p.find("a", /Open API Keys/).length, 0);
      assert.equal(p.find("table").length, 0);
    });

    it("says so when it shows demo data, and only then", async () => {
      // A short label of its own, since a demo report's own titles can say "Demo" too.
      const label = (p: Page) => p.tree.root.all.some((el) => el.tag === "span" && /^Demo( data)?$/.test(el.text.trim()));
      for (const demo of [true, false]) {
        const p = await ran(tool, (r) => {
          const made = r.method === "POST" && !r.path.endsWith("/analyze") ? answer(r) : undefined;
          return made ? { ...(made as object), demo } : undefined;
        });
        assert.equal(label(p), demo, `demo: ${demo}`);
      }
    });
  });
}
