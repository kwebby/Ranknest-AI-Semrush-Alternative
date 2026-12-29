// Which tab every page opens in (../routes), checked against the real files under app/(app), so a
// new page can't be left out; and what a tab's address may be, above all that coming back to a tab
// can never start a paid run.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const R = await import("../routes");
const { NAV, SETTINGS_NAV } = await import("@/lib/nav");

const frontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

/** Every page under app/(app), with a sample value for each [param]. */
function realPages(dir = path.join(frontend, "app/(app)"), url = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return realPages(path.join(dir, e.name), `${url}/${e.name.startsWith("[") ? "sample1" : e.name}`);
    return e.name === "page.tsx" ? [url] : [];
  });
}

describe("every page has a tab", () => {
  it("knows each page under app/(app)", () => {
    const pages = realPages();
    assert.ok(pages.length > 70, `found ${pages.length}`);
    for (const p of pages) assert.ok(R.pageFor(p), `${p} isn't in components/v2/shell/routes.ts`);
  });

  it("knows every tool in lib/nav.ts, and marks only that one in the sidebar", () => {
    for (const child of [...NAV.flatMap((g) => g.children), ...SETTINGS_NAV]) {
      assert.equal(R.activeFor(child.href)?.child.href, child.href);
      assert.ok(R.pageFor(child.href), child.href);
    }
    assert.equal(R.activeFor("/settings/keys")?.group.key, "settings");
    assert.equal(R.activeFor("/seo/audit/abc")?.child.label, "Site Audits");
    assert.equal(R.activeFor("/login"), null);
  });
});

describe("which pages share a tab", () => {
  const key = (href: string) => R.pageFor(href)?.key;

  it("a tool's own pages share its tab", () => {
    assert.equal(key("/geo/ai-visibility/results?target=x.com"), "/geo/ai-visibility");
    assert.equal(key("/ai/thumbnails/history"), "/ai/thumbnails");
    assert.equal(key("/ai/carousels/recent/"), "/ai/carousels");
    assert.equal(key("/ai/llms-txt/new"), "/ai/llms-txt");
    for (const s of ["", "/docs", "/pdfs", "/spreadsheets", "/images", "/carousels"]) assert.equal(key(`/library${s}`), "/library");
    assert.equal(R.pageFor("/library/docs")?.label, "Library");
  });

  it("each thing opened inside a tool has its own tab", () => {
    for (const p of ["/seo/audit/a1", "/flow/12", "/ai/carousels/c1", "/ai/thumbnails/t1", "/ai/llms-txt/l1", "/geo/brand-performance/b1", "/library/item/9"]) {
      assert.equal(key(p), p);
      assert.equal(R.pageFor(p)?.inside, true, p);
    }
    assert.notEqual(key("/seo/audit/a1"), key("/seo/audit/a2"));
    assert.equal(R.pageFor("/seo/audit/a1")?.label, "Site Audits", "its tool's name until the page gives one");
    assert.equal(R.pageFor("/seo/audit/sample")?.label, "Sample audit");
  });

  it("all of an X profile's pages share one tab, named after the profile", () => {
    for (const s of ["", "/chat", "/compose?draft=3", "/trackers"]) assert.equal(key(`/ai/x-master/Kelmio${s}`), "/ai/x-master/kelmio");
    assert.equal(R.pageFor("/ai/x-master/Kelmio/ideas")?.label, "@Kelmio");
    assert.equal(R.pageFor("/ai/x-master/Kelmio/nope"), null);
  });

  it("a fan-out keyword has its own tab, and the compare page keeps one", () => {
    assert.equal(R.pageFor("/geo/query-fan-out/keyword?q=Trail%20shoes")?.label, "Trail shoes");
    assert.equal(key("/geo/query-fan-out/keyword?q=Trail%20shoes&run=1"), key("/geo/query-fan-out/keyword?q=trail+shoes"));
    assert.equal(key("/geo/query-fan-out/keyword"), "/geo/query-fan-out");
    assert.equal(key("/geo/query-fan-out/grounding"), "/geo/query-fan-out");
    assert.equal(key("/geo/query-fan-out/grounding/compare?keyword=a"), key("/geo/query-fan-out/grounding/compare?keyword=b"));
    assert.equal(R.pageFor("/geo/query-fan-out/grounding/compare?keyword=tents")?.label, "Compare: tents");
  });
});

describe("what a tab may point at", () => {
  it("only this app's own pages", () => {
    const bad: unknown[] = [
      "https://evil.example/dashboard", "//evil.example", "/\\evil.example", "/\t/evil.example", "/.//evil.example",
      "javascript:alert(1)", "data:text/html,x", "/api/backup", "/api/settings/env", "/login", "/blocked", "/", "", "dashboard",
      "/dashboard/nope", "/seo/audit/a/b", "/seo/audit/a b", "/flow/<script>", `/dashboard?x=${"a".repeat(3000)}`, null, undefined, 7, {}, [],
    ];
    for (const href of bad) assert.equal(R.cleanHref(href), null, JSON.stringify(href)?.slice(0, 60));
  });

  it("keeps the part after ? and drops the part after #", () => {
    assert.equal(R.cleanHref("/geo/ai-visibility/results?target=x.com&run=2#top"), "/geo/ai-visibility/results?target=x.com&run=2");
    assert.equal(R.cleanHref("/library/docs?q=a%20b"), "/library/docs?q=a%20b");
    assert.equal(R.cleanHref("/seo/audit/"), "/seo/audit");
  });

  it("never remembers parameters that fill in a form", () => {
    assert.equal(R.cleanHref("/seo/serp-analyzer?keyword=tents&engine=google"), "/seo/serp-analyzer");
    assert.equal(R.cleanHref("/seo/domain?target=x.com"), "/seo/domain");
    assert.equal(R.cleanHref("/seo/backlinks/?target=x.com&mode=domain"), "/seo/backlinks");
    assert.equal(R.cleanHref("/ai/chat?q=Run+an+audit&from=dashboard"), "/ai/chat");
  });

  it("catches any new page that fills in a form from its address", () => {
    // The app's pattern for this is a ref called filledFromUrl. Each page that uses it must be listed above.
    const views: Record<string, string> = {
      "components/serp/SerpAnalyzerView.tsx": "/seo/serp-analyzer?keyword=x",
      "components/domain/DomainResearchView.tsx": "/seo/domain?target=x.com",
      "components/backlinks/BacklinkAnalyzerView.tsx": "/seo/backlinks?target=x.com",
    };
    const found: string[] = [];
    const scan = (dir: string) => {
      for (const e of readdirSync(path.join(frontend, dir), { withFileTypes: true })) {
        const file = `${dir}/${e.name}`;
        if (e.isDirectory()) {
          if (e.name !== "__tests__") scan(file);
        } else if (file.endsWith(".tsx") && readFileSync(path.join(frontend, file), "utf8").includes("filledFromUrl")) found.push(file);
      }
    };
    scan("components");
    for (const file of found) {
      const href = views[file];
      assert.ok(href, `${file} fills in a form from its address: add its page to FORGET_PARAMS in routes.ts, and to this test`);
      assert.doesNotMatch(R.cleanHref(href) ?? "", /\?/, file);
    }
  });
});

describe("pages that fill the window", () => {
  it("are Planner and an AI Flow canvas, not AI Flow's list", () => {
    for (const p of ["/dashboard/planner", "/flow/12", "/flow/12/"]) assert.equal(R.coversWindow(p), true, p);
    for (const p of ["/dashboard", "/flow", "/flow/", "/ai/chat", "/brain"]) assert.equal(R.coversWindow(p), false, p);
  });
});
