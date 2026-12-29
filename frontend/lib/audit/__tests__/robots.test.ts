// An audit and robots.txt, with a crawler that answers as the real one does (its `robots`): kept out it has no score, no
// second try and the same words everywhere; with some addresses left out it keeps its score and says how many. Whole audits
// of made-up sites that keep crawlers out, by either crawler, are in sample/hosts/crawler/__tests__/robots.test.ts.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, afterEach, describe, it } from "node:test";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-audit-robots-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");

const { page, startCrawler } = await import("../../http/__tests__/robots/web");
const { setPublicUrlTestHooks } = await import("../../http/publicUrl");
const { forgetRobots } = await import("../../http/robots");
const { auditMetaOf } = await import("../../history/meta");
const { buildAuditBriefPrompt } = await import("../../llm-prompt/audit");
const { buildDigest, digestPrompt } = await import("../../reports/audit/digest");
const { crawlTrouble } = await import("../../ai/tools/audit");
const { parsePage } = await import("../crawl");
const { fullAuditExport } = await import("../export");
const { auditLine, NOTHING_LINE, whyNothingRead } = await import("../outcome");
const { normalizeReport } = await import("../report");
const { runAudit } = await import("../service");
type LeftOut = import("../types").LeftOut;

let stop = () => undefined as void;
afterEach(() => { stop(); setPublicUrlTestHooks(null); forgetRobots(); });
after(() => rmSync(scratch, { recursive: true, force: true }));

/** An audit whose crawler read these pages and left these addresses out. No site answers, so the built-in one would read nothing. */
async function audit(statuses: number[], robots: LeftOut | undefined) {
  setPublicUrlTestHooks({ resolve: async (host) => { throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" }); } });
  const pages = statuses.map((status, i) => parsePage(`https://w.example/${i || ""}`, status, new Headers({ "content-type": "text/html" }), page(`/${i}`), i ? 1 : 0, true, 20, "w.example"));
  const crawler = await startCrawler((at) => (at === "/audit/crawl" ? { job_id: "b".repeat(32) } : { status: "done", done: pages.length, total: pages.length, error: null, pages, site: null, robots }));
  stop = crawler.stop;
  const phases: string[] = [];
  const report = await runAudit({ target: "w.example", siteUrl: null, maxPages: 10 }, (p) => phases.push(p.phase));
  return { report, phases, crawler };
}

describe("a site whose robots.txt keeps the crawler out", () => {
  for (const named of [true, false]) {
    it(named ? "by name" : "with every other crawler", async () => {
      const { report, phases } = await audit([], { skipped: 1, home: true, named });
      assert.deepEqual([report.siteHealth, report.geoScore, report.grade, report.pages, report.hints], [null, null, null, [], []]);
      assert.ok(!phases.includes("Crawling"), "the built-in crawler isn't started");
      const why = named
        ? "The robots.txt of w.example keeps this app out by name (RanknestAI-SelfHosted or RanknestAIBot), so the audit read no page. If the site is yours, take that rule out. RanknestAI sees the change within an hour."
        : 'The robots.txt of w.example closes the site to crawlers, so the audit read no page. If the site is yours, switch "Respect robots.txt" off in the audit\'s settings and run it again.';
      assert.equal(whyNothingRead(report, "w.example"), why);
      assert.equal(whyNothingRead(normalizeReport(JSON.parse(JSON.stringify(report))), "w.example"), why, "opened again later");
      assert.deepEqual([auditMetaOf(report).why, auditMetaOf(report).nothingRead, auditMetaOf(report).siteHealth], [why, true, null]);
      assert.equal(auditLine(report), NOTHING_LINE);
      assert.ok(crawlTrouble(report, "w.example")?.includes(why));
      assert.ok(fullAuditExport(report).rows.flat().map(String).some((cell) => cell.includes(why)));
    });
  }

  it("is a site that doesn't answer when the crawler says nothing of robots.txt, and the built-in crawler has its try", async () => {
    const { report, phases } = await audit([], undefined);
    assert.ok(phases.includes("Crawling"));
    assert.match(whyNothingRead(report, "w.example"), /didn't answer/);
    assert.equal(report.crawl.robots, undefined);
  });
});

describe("a site that keeps some addresses to itself", () => {
  it("has its score, and says everywhere how many were left out", async () => {
    const { report } = await audit([200, 200, 200], { skipped: 12, home: false, named: false });
    assert.equal(typeof report.siteHealth, "number");
    assert.equal(report.pagesCrawled, 3, "what was left out isn't a page that was read, or one that failed");
    const again = normalizeReport(JSON.parse(JSON.stringify(report)));
    assert.deepEqual(again.crawl.robots, { skipped: 12, home: false, named: false });
    const line = /12 addresses were left out because of robots\.txt/;
    assert.ok(fullAuditExport(again).rows.some((r) => r.map(String).join("|").includes("Left out because of robots.txt|12")));
    assert.match(buildAuditBriefPrompt(again).markdown, line);
    const digest = buildDigest(again);
    assert.equal(digest.leftOut, 12);
    assert.match(digestPrompt(digest), line);
  });
  it("says nothing when nothing was", async () => {
    const { report } = await audit([200, 200], { skipped: 0, home: false, named: false });
    assert.equal(report.crawl.robots, undefined);
    assert.doesNotMatch(buildAuditBriefPrompt(report).markdown, /robots\.txt\b.*left out|left out because/);
  });
});
