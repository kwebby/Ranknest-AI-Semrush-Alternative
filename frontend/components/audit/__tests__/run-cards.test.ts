// The Site Audits cards' arithmetic (components/audit/runCards.ts): grouping by domain, the signed
// change against the previous run, the crawl-kind chip, the count line and the trend points; and
// what Re-run fills in from a saved run.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_AUDIT_CONFIG } from "@/lib/audit/config";
import {
  appendRuns,
  countsLine,
  crawlKindOf,
  groupRunsByDomain,
  healthTrend,
  rerunHref,
  rerunLabel,
  rerunPlanOf,
  runHref,
  scoreDelta,
  shownDelta,
} from "../runCards";

const run = (id: string, domain: string, siteHealth: number | null = 80) => ({ id, domain, meta: { siteHealth } });

describe("groupRunsByDomain", () => {
  it("keeps the server's order: domains as they first appear, runs newest first inside", () => {
    const groups = groupRunsByDomain([run("a3", "a.com"), run("a2", "a.com"), run("b1", "b.com"), run("c9", "c.com"), run("c8", "c.com")]);
    assert.deepEqual(
      groups.map((g) => [g.domain, g.runs.map((r) => r.id)]),
      [
        ["a.com", ["a3", "a2"]],
        ["b.com", ["b1"]],
        ["c.com", ["c9", "c8"]],
      ],
    );
  });

  it("puts a domain that comes back later (a second page, a run added in front) into its first group", () => {
    const groups = groupRunsByDomain([run("b2", "b.com"), run("a3", "a.com"), run("b1", "b.com")]);
    assert.deepEqual(
      groups.map((g) => [g.domain, g.runs.map((r) => r.id)]),
      [
        ["b.com", ["b2", "b1"]],
        ["a.com", ["a3"]],
      ],
    );
  });

  it("is empty for no runs", () => {
    assert.deepEqual(groupRunsByDomain([]), []);
  });
});

describe("appendRuns", () => {
  it("adds the next page without repeating a run already shown", () => {
    const shown = [run("1", "a.com"), run("2", "a.com")];
    assert.deepEqual(
      appendRuns(shown, [run("2", "a.com"), run("3", "b.com")]).map((r) => r.id),
      ["1", "2", "3"],
    );
  });
});

describe("scoreDelta", () => {
  it("says the change with an arrow direction, a sign and a sentence", () => {
    assert.deepEqual(scoreDelta(4), { direction: "up", text: "+4", label: "Up 4 since the previous run" });
    assert.deepEqual(scoreDelta(-3), { direction: "down", text: "−3", label: "Down 3 since the previous run" });
    assert.deepEqual(scoreDelta(0), { direction: "flat", text: "No change", label: "No change since the previous run" });
  });

  it("rounds like the scores on screen, so a change that rounds away is no change, not +0 or -0", () => {
    assert.equal(scoreDelta(0.4)?.direction, "flat");
    assert.equal(scoreDelta(-0.4)?.text, "No change");
    assert.equal(scoreDelta(2.6)?.text, "+3");
    assert.equal(scoreDelta(-2.6)?.text, "−3");
  });

  it("is null when there is nothing to compare", () => {
    assert.equal(scoreDelta(null), null);
    assert.equal(scoreDelta(undefined), null);
    assert.equal(scoreDelta(Number.NaN), null);
    assert.equal(scoreDelta(Number.POSITIVE_INFINITY), null);
  });
});

describe("shownDelta", () => {
  it("compares the rounded scores the card prints", () => {
    assert.equal(shownDelta(80.4, 79.6), 0, "80 next to 80");
    assert.equal(shownDelta(81.6, 80.4), 2, "82 next to 80");
    assert.equal(shownDelta(70, 74), -4);
  });

  it("is null when either side is unknown", () => {
    assert.equal(shownDelta(null, 70), null);
    assert.equal(shownDelta(70, null), null);
    assert.equal(shownDelta(70, undefined), null);
  });
});

describe("crawlKindOf", () => {
  it("names how the pages were read, and nothing when the run never recorded it", () => {
    assert.equal(crawlKindOf({ jsRendered: true, source: "crawl4ai" }), "JS-rendered");
    assert.equal(crawlKindOf({ jsRendered: false, source: "builtin" }), "HTML only");
    assert.equal(crawlKindOf({ jsRendered: false, source: "unknown" }), null);
    assert.equal(crawlKindOf({ jsRendered: false, source: "demo" }), null);
    assert.equal(crawlKindOf({ jsRendered: false, source: null }), null);
    assert.equal(crawlKindOf({ jsRendered: null, source: "builtin" }), null);
  });
});

describe("countsLine", () => {
  it("counts pages, errors and warnings with the right plural", () => {
    assert.equal(countsLine({ pagesCrawled: 120, errors: 3, warnings: 18 }), "120 pages · 3 errors · 18 warnings");
    assert.equal(countsLine({ pagesCrawled: 1, errors: 1, warnings: 1 }), "1 page · 1 error · 1 warning");
    assert.equal(countsLine({ pagesCrawled: 1500, errors: 0, warnings: 0 }), "1,500 pages · 0 errors · 0 warnings");
  });

  it("leaves out what a run did not record instead of printing 0", () => {
    assert.equal(countsLine({ pagesCrawled: 40, errors: null, warnings: null }), "40 pages");
    assert.equal(countsLine({ pagesCrawled: null, errors: null, warnings: null }), "");
  });
});

describe("healthTrend", () => {
  it("is oldest first and skips runs with no score", () => {
    // The list is newest first.
    assert.deepEqual(healthTrend([run("3", "a", 82), run("2", "a", null), run("1", "a", 70)]), [70, 82]);
    assert.deepEqual(healthTrend([]), []);
  });
});

describe("links", () => {
  it("encodes the id", () => {
    assert.equal(rerunHref("00000000-0000-4000-8000-000000000001"), "/seo/audit?rerun=00000000-0000-4000-8000-000000000001");
    assert.equal(rerunHref("a/b?x=1&y"), "/seo/audit?rerun=a%2Fb%3Fx%3D1%26y");
    assert.equal(runHref("00000000-0000-4000-8000-000000000001"), "/seo/audit/00000000-0000-4000-8000-000000000001");
  });

  it("Re-run names a saved run, never a domain to crawl", () => {
    // `?run=<domain>` started a crawl from a plain page load; nothing may build that address again.
    assert.ok(!rerunHref("example.com").includes("?run="));
    assert.match(rerunHref("example.com"), /^\/seo\/audit\?rerun=/);
  });
});

describe("rerunPlanOf", () => {
  const deep = { crawl: { maxPages: 1000, renderJs: false }, modules: { cwv: false }, categories: { international: false } };

  it("fills in the run's domain and the switches it was crawled with", () => {
    const plan = rerunPlanOf("r1", { found: true, domain: "kelmio.example", savedAt: "2026-10-06T10:00:00.000Z", config: deep });
    assert.ok(plan);
    assert.equal(plan.runId, "r1");
    assert.equal(plan.domain, "kelmio.example");
    assert.equal(plan.savedAt, "2026-10-06T10:00:00.000Z");
    assert.equal(plan.config?.crawl.maxPages, 1000);
    assert.equal(plan.config?.crawl.renderJs, false);
    assert.equal(plan.config?.modules.cwv, false);
    assert.equal(plan.config?.categories.international, false);
  });

  it("normalizes like a POST would: today's defaults for switches an older run never had, clamps kept", () => {
    const plan = rerunPlanOf("r1", { found: true, domain: "kelmio.example", config: { crawl: { maxPages: 999_999 } } });
    assert.equal(plan?.config?.crawl.maxPages, 5000);
    assert.equal(plan?.config?.crawl.maxDepth, DEFAULT_AUDIT_CONFIG.crawl.maxDepth);
    assert.deepEqual(plan?.config?.modules, DEFAULT_AUDIT_CONFIG.modules);
    assert.equal(plan?.savedAt, null);
  });

  it("a run that kept no switches has a null config, so the page says it uses the current ones", () => {
    assert.equal(rerunPlanOf("r1", { found: true, domain: "kelmio.example", config: null })?.config, null);
    assert.equal(rerunPlanOf("r1", { found: true, domain: "kelmio.example", config: "junk" })?.config, null);
    assert.equal(rerunPlanOf("r1", { found: true, domain: "kelmio.example", config: [1, 2] })?.config, null);
  });

  it("normalizes the domain the way the domain field does", () => {
    assert.equal(rerunPlanOf("r1", { found: true, domain: "https://www.Kelmio.example/blog" })?.domain, "kelmio.example");
  });

  it("is null for an answer that isn't a run", () => {
    assert.equal(rerunPlanOf("r1", null), null);
    assert.equal(rerunPlanOf("r1", undefined), null);
    assert.equal(rerunPlanOf("r1", { found: false }), null);
    assert.equal(rerunPlanOf("r1", { found: true }), null, "no domain");
    assert.equal(rerunPlanOf("r1", { found: true, domain: "  " }), null);
    assert.equal(rerunPlanOf("r1", { found: true, domain: 42 }), null);
  });
});

describe("rerunLabel", () => {
  it("says whose switches the crawl will use", () => {
    assert.equal(rerunLabel({ domain: "kelmio.example", config: DEFAULT_AUDIT_CONFIG }), "Re-run kelmio.example with its saved settings");
    assert.equal(rerunLabel({ domain: "kelmio.example", config: null }), "Re-run kelmio.example with this site's current settings");
  });
});
