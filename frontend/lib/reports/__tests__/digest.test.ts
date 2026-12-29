// The report digest (lib/reports/audit/digest): the one set of facts a client report is written
// from and checked against.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildDigest, claimsIn, digestClaims, digestNumbers, digestPrompt, isKnownNumber, numbersIn } from "../audit/digest";
import { AUDITED_AT, previousReport, sampleReport } from "./fixtures";

describe("buildDigest", () => {
  const report = sampleReport();

  it("ranks every rule: errors first, then by reach; samples come from the complete page record", () => {
    const d = buildDigest(report, { domain: "acme-outdoor.example" });
    assert.equal(d.hints.length, report.hints.length);
    const sev = d.hints.map((h) => h.severity);
    assert.deepEqual(sev, [...sev].sort((a, b) => ["error", "warning", "notice"].indexOf(a) - ["error", "warning", "notice"].indexOf(b)));
    assert.equal(d.hints[0].id, "geo-block-perplexity", "a site-wide error (100% coverage) leads");
    for (const h of d.hints) {
      assert.ok(h.samples.length <= 5);
      if (h.siteLevel) assert.equal(h.samples.length, 0, "a site-wide rule has no sample pages");
    }
    // desc-duplicate fails on 22 pages; its display sample is long, but the digest keeps five.
    const desc = d.hints.find((h) => h.id === "desc-duplicate")!;
    assert.equal(desc.samples.length, 5);
    assert.equal(desc.categoryLabel, "On-page");
    assert.equal(d.previous, null);
    assert.equal(d.delta, null);
    assert.equal(d.hints.every((h) => h.trend === null && h.previousCount === null), true);
  });

  it("a rule's samples are filled from pages[].issueIds when its own sample is short", () => {
    const r = sampleReport();
    r.hints = r.hints.map((h) => (h.id === "title-short" ? { ...h, sample: [] } : h));
    const d = buildDigest(r);
    const h = d.hints.find((x) => x.id === "title-short")!;
    const expected = r.pages.filter((p) => p.issueIds?.includes("title-short")).map((p) => p.url).slice(0, 5);
    assert.deepEqual(h.samples, expected);
  });

  it("the user's focus lifts its rules within a severity, never above a worse one", () => {
    const plain = buildDigest(report);
    const focused = buildDigest(report, { focus: ["performance"] });
    const firstWarning = (d: typeof plain) => d.hints.find((h) => h.severity === "warning")!;
    assert.notEqual(firstWarning(plain).category, "performance");
    assert.equal(firstWarning(focused).category, "performance");
    // Errors still come first.
    assert.equal(focused.hints[0].severity, "error");
    assert.deepEqual(focused.focus, ["performance"]);
    // "geo" lifts every GEO rule.
    const geo = buildDigest(report, { focus: ["geo"] });
    assert.equal(geo.hints.find((h) => h.severity === "notice")!.group, "geo");
  });

  it("compares with the previous run: deltas, trends per rule, what was fixed", () => {
    const previous = previousReport(report);
    const d = buildDigest(report, { previous: { savedAt: previous.generatedAt, report: previous } });
    assert.equal(d.previous?.savedAt, "2026-09-01T09:00:00.000Z");
    assert.equal(d.delta?.siteHealth, 9);
    assert.equal(d.delta?.geoScore, 4);
    assert.equal(d.delta?.errors, -7);
    assert.equal(d.delta?.warnings, -3);
    assert.equal(d.delta?.notices, 0);
    const by = new Map(d.hints.map((h) => [h.id, h]));
    assert.equal(by.get("geo-content-in-js")!.trend, "new");
    assert.equal(by.get("geo-content-in-js")!.previousCount, 0);
    assert.equal(by.get("title-duplicate")!.trend, "better");
    assert.equal(by.get("desc-duplicate")!.trend, "worse");
    assert.equal(by.get("slow-load")!.trend, "same");
    assert.deepEqual(
      d.resolved.map((r) => [r.id, r.previousCount]),
      [["mixed-content", 4]],
    );
  });

  it("a previous run known only by its summary still gives the score deltas", () => {
    const d = buildDigest(report, {
      previous: { savedAt: "2026-09-01T00:00:00Z", meta: { siteHealth: 50, geoScore: null, pagesCrawled: 40, errors: 12, warnings: null, notices: null } },
    });
    assert.equal(d.delta?.siteHealth, report.siteHealth! - 50);
    assert.equal(d.delta?.geoScore, null);
    assert.equal(d.delta?.errors, report.counts.errors - 12);
    assert.deepEqual(d.resolved, []);
    assert.ok(d.hints.every((h) => h.trend === null));
  });

  it("methodology: a duration of 0 is unknown, the crawl settings come from the config", () => {
    const r = sampleReport("acme-outdoor.example", { crawl: { jsRendered: false, durationMs: 0, source: "builtin" } });
    const d = buildDigest(r, { config: { crawl: { maxPages: 500, maxDepth: 6, respectRobots: true, includeSubdomains: false } } as never });
    assert.equal(d.methodology.durationMs, null);
    assert.equal(d.methodology.jsRendered, false);
    assert.equal(d.methodology.maxPages, 500);
    assert.equal(d.methodology.maxDepth, 6);
    assert.equal(d.methodology.respectRobots, true);
    assert.equal(d.methodology.generatedAt, AUDITED_AT);
    const bare = buildDigest(r);
    assert.equal(bare.methodology.maxPages, null);
    assert.equal(bare.methodology.respectRobots, null);
  });

  it("crawled text loses control characters and stays bounded", () => {
    const r = sampleReport();
    r.hints = r.hints.map((h, i) => (i === 1 ? { ...h, label: `Dup\u0000licate\u2028titles ${"x".repeat(400)}`, sample: [`https://acme-outdoor.example/a\nb\u0007c`] } : h));
    const d = buildDigest(r);
    const h = d.hints.find((x) => x.id === r.hints[1].id)!;
    assert.ok(!/[\u0000-\u001f\u2028]/.test(h.label));
    assert.ok(h.label.length <= 160);
    assert.equal(h.samples[0], "https://acme-outdoor.example/abc");
  });

  it("Core Web Vitals: medians over the measured pages, or not measured at all", () => {
    const d = buildDigest(report);
    assert.equal(d.cwv.measured, true);
    assert.ok(d.cwv.median && typeof d.cwv.median.lcp === "number");
    const none = buildDigest(sampleReport("acme-outdoor.example", { cwv: [] }));
    assert.equal(none.cwv.measured, false);
    assert.equal(none.cwv.median, null);
    assert.match(digestPrompt(none), /Core Web Vitals: not measured in this audit/);
  });
});

describe("digest numbers", () => {
  it("numbersIn reads figures, not rule ids or URL slugs", () => {
    assert.deepEqual(numbersIn("44 pages, 59.5% and 1,234 links; -7 errors"), [44, 59.5, 1234, 7]);
    assert.deepEqual(numbersIn("4xx and 5xx pages"), []);
    assert.deepEqual(numbersIn("h1-missing"), []);
  });

  it("isKnownNumber allows the rounding a writer does, not a different figure", () => {
    const allowed = [59.5, 44, 1234, 2.7];
    assert.ok(isKnownNumber(60, allowed), "59.5 written as 60");
    assert.ok(isKnownNumber(1230, allowed), "1,234 written as 1,230");
    assert.ok(isKnownNumber(2.7, allowed));
    assert.ok(!isKnownNumber(45.6, allowed));
    assert.ok(!isKnownNumber(3, allowed), "small numbers must match closely");
  });

  it("digestNumbers holds every figure a writer may quote, and nothing invented", () => {
    const report = sampleReport();
    const previous = previousReport(report);
    const d = buildDigest(report, { previous: { savedAt: previous.generatedAt, report: previous } });
    const n = digestNumbers(d);
    for (const v of [d.siteHealth, d.geoScore, d.pagesCrawled, d.counts.errors, d.counts.warnings, 9, 7, 2026, 59.5]) {
      assert.ok(isKnownNumber(v, n), `${v} should be quotable`);
    }
    // Shares of the crawl ("50% of pages are healthy") are derived, so allowed.
    assert.ok(isKnownNumber(Math.round((d.buckets.healthy / d.pagesCrawled) * 1000) / 10, n));
    // A traffic figure the audit never measured is not.
    assert.ok(!isKnownNumber(37.3, n));
    assert.ok(!isKnownNumber(12345, n));
  });

  it("digits in sample URLs, ids and crawler names are not figures a writer may quote", () => {
    const r = sampleReport();
    // A rule whose sample pages carry numbers no part of the audit measured.
    r.hints = r.hints.map((h, i) =>
      i === 0 ? h : h.id === "desc-duplicate" ? { ...h, sample: ["https://acme-outdoor.example/blog/8317-tips-for-4729-hikers", "https://acme-outdoor.example/p/6043"] } : h,
    );
    const d = buildDigest(r, { domain: "acme-outdoor.example" });
    assert.ok(d.hints.find((h) => h.id === "desc-duplicate")!.samples.some((u) => u.includes("8317")), "the sample is in the digest");
    const n = digestNumbers(d);
    for (const v of [8317, 4729, 6043]) assert.ok(!isKnownNumber(v, n), `${v} comes from a URL only`);
  });

  it("claimsIn: multiples, time frames, money and outcomes are claims; measurements are not", () => {
    assert.deepEqual(claimsIn("Expect 2x more leads and a 3x return."), ["2x", "3x"]);
    assert.deepEqual(claimsIn("AI search will send 10x more visitors once llms.txt is live."), ["10x"]);
    assert.deepEqual(claimsIn("A 2× lift, 3 times more clicks."), ["2x", "3x"]);
    assert.deepEqual(claimsIn("Fixing these issues could triple organic traffic within 3 months."), ["3 month", "words:triple organic traffic"]);
    assert.deepEqual(claimsIn("Most of it can be fixed in 90 days."), ["90 day"]);
    assert.deepEqual(claimsIn("Revenue could rise by $25,000 a year, or €3 a click."), ["money:25000", "money:3"]);
    assert.deepEqual(claimsIn("Rankings will improve by 47 positions and bring 300 new visitors and 12 leads."), ["47 position", "300 visitor", "12 lead"]);
    for (const fine of ["Fix 4xx errors on 12 pages.", "LCP of 2.5 s and TBT of 200 ms.", "The title appears 3 times on the page.", "Site health is up 9 points."]) {
      assert.deepEqual(claimsIn(fine), [], fine);
    }
  });

  it("claimsIn: the same promises in words are claims; ordinary wording is not", () => {
    for (const promise of [
      "This could double your organic traffic.",
      "Expect to triple your leads.",
      "You'll get twice as many visitors.",
      "A tenfold lift in visibility.",
      "Results within three months.",
      "You will see gains in a few weeks.",
      "Rankings improve overnight.",
      "We guarantee top rankings.",
      "Doubling the clicks is realistic.",
    ]) {
      assert.ok(claimsIn(promise).length > 0, promise);
    }
    for (const fine of [
      "Double-check the canonical tag on 4 pages.",
      "The title appears twice on the home page.",
      "Use double quotes in the JSON-LD.",
      "Fix these in the next sprint.",
      "Three quick wins come first.",
    ]) {
      assert.deepEqual(claimsIn(fine), [], fine);
    }
  });

  it("digestClaims: only what the digest's own rule texts say", () => {
    const r = sampleReport();
    r.hints = r.hints.map((h, i) => (i === 1 ? { ...h, how: `${h.how} Google re-reads robots.txt within 24 hours.` } : h));
    const d = buildDigest(r);
    assert.deepEqual(digestClaims(d), ["24 hour"]);
    assert.deepEqual(digestClaims(buildDigest(sampleReport())), [], "the demo's rule texts make no promises");
  });

  it("the prompt lists hint ids in brackets and marks a sample run", () => {
    const d = buildDigest(sampleReport("acme-outdoor.example", { demo: true }));
    const text = digestPrompt(d);
    assert.match(text, /^Site: acme-outdoor\.example \(sample data\)/);
    assert.match(text, /- \[geo-block-perplexity\] ERROR · AI crawl access · Blocks PerplexityBot · site-wide/);
    assert.match(text, /\(\d+ lower-priority issues not listed\)/);
    assert.ok(!text.includes("Acme — Project"), "page titles are left out");
  });
});
