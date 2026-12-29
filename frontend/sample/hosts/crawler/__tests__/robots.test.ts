// Sites that keep crawlers out, through the app's own code: what the made-up crawler answers, and what an audit then says.
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { calls, crawlerOn } from "../../ai/__tests__/setup";
import { CLOSED, NAMES_US } from "../../../site";
import { CRAWLER_URL } from "../index";
import { crawlTrouble } from "@/lib/ai/tools/audit";
import { DEFAULT_AUDIT_CONFIG } from "@/lib/audit/config";
import { auditDatasets } from "@/lib/audit/export";
import { auditLine, leftOutLine, leftOutPages, NOTHING_LINE, whyNothingRead } from "@/lib/audit/outcome";
import { runAudit } from "@/lib/audit/service";
import type { AuditReport } from "@/lib/audit/types";
import { captureSite } from "@/lib/brand/capture";
import { auditMetaOf } from "@/lib/history/meta";
import { fetchPage } from "@/lib/kb/fetch";
import { collectPages } from "@/lib/llms/crawl";

type Json = Record<string, unknown>;
const ask = async (at: string, body: unknown): Promise<Json> =>
  (await (await fetch(`${CRAWLER_URL}${at}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json()) as Json;
const REFUSED = "refused: robots.txt names this crawler";
/** `rendered`: by the crawler, else by the app's built-in one. */
async function audit(domain: string, crawl: Partial<typeof DEFAULT_AUDIT_CONFIG.crawl> = {}): Promise<{ report: AuditReport; phases: string[] }> {
  const phases = new Set<string>();
  const report = await runAudit({ target: domain, siteUrl: null, maxPages: 15, config: { crawl: { ...DEFAULT_AUDIT_CONFIG.crawl, ...crawl } } as never }, (p) => phases.add(p.phase));
  return { report, phases: [...phases] };
}

before(() => crawlerOn());

describe("the made-up crawler", () => {
  it("refuses every page of a site that names our crawler", async () => {
    const url = `https://${NAMES_US}/`;
    for (const [at, body] of [["/crawl", { url, html: true }], ["/extract", { url }], ["/brand/extract", { url }]] as const) {
      const said = await ask(at, body);
      assert.deepEqual([said.ok, said.error], [false, REFUSED], at);
    }
    const many = (await ask("/extract_many", { urls: [url, `https://${CLOSED}/`] })).results as Json[];
    assert.deepEqual(many.map((r) => r.ok), [false, true], "what is closed to everybody still opens for one page someone asked for");
  });
});

for (const [how, renderJs] of [["with the crawler", true], ["with the built-in crawler", false]] as const) {
  describe(`an audit kept out by robots.txt, ${how}`, () => {
    for (const [domain, named, crawl] of [[NAMES_US, true, {}], [NAMES_US, true, { respectRobots: false, userAgent: "Mozilla/5.0 (compatible; Googlebot/2.1)" }], [CLOSED, false, {}]] as const) {
      it(`${domain}${"respectRobots" in crawl ? ", switched off and under another name" : ""}: no score, and why`, async () => {
        const { report, phases } = await audit(domain, { renderJs, ...crawl });
        assert.deepEqual([report.siteHealth, report.geoScore, report.grade, report.pagesCrawled, report.pages.length], [null, null, null, 0, 0]);
        assert.deepEqual([report.crawl.robots?.home, report.crawl.robots?.named], [true, named]);
        assert.ok(report.crawl.robots!.skipped > 0);
        assert.equal(phases.includes("Crawling"), !renderJs, "no second try with the built-in crawler");
        const why = whyNothingRead(report, domain);
        assert.match(why, named ? /keeps this app out by name \(.*\), .* take that rule out/ : /closes the site to crawlers, .* switch "Respect robots\.txt" off/);
        // The same words wherever the audit is shown.
        assert.equal(auditMetaOf(report).why, why);
        assert.equal(auditMetaOf(report).nothingRead, true);
        assert.equal(auditLine(report), NOTHING_LINE);
        assert.ok(crawlTrouble(report, domain)!.includes(why));
        assert.ok(auditDatasets(report)[0].rows.some((r) => String(r[1]).includes(why)));
      });
    }
    it("is read once the user switches it off for a site closed to everybody", async () => {
      const { report } = await audit(CLOSED, { renderJs, respectRobots: false });
      assert.ok(typeof report.siteHealth === "number" && report.pagesCrawled > 1);
      assert.equal(report.crawl.robots, undefined);
    });
    it("a site that only closes some addresses keeps its score and says how many", async () => {
      // Its robots.txt closes /search/, and its sitemap has one such page.
      const { report } = await audit("example.com", { renderJs, maxDepth: 2 });
      assert.ok(typeof report.siteHealth === "number");
      assert.equal(leftOutLine(leftOutPages(report)), "1 address was left out because of robots.txt");
      assert.ok(!report.pages.some((p) => /\/(?:cart|search\/)/.test(new URL(p.url).pathname)));
    });
  });
}

describe("the other readers and a site that names us", () => {
  it("get nothing, ask the crawler once, and say why where nothing can be made of it", async () => {
    const at = calls.length;
    assert.equal(await fetchPage(`https://${NAMES_US}/`), null);
    assert.equal(calls.length - at, 1);
    await assert.rejects(captureSite(`sc-domain:${NAMES_US}`), /keeps this app out by name \(.*\), so its homepage can't be read/);
    const llms = (domain: string) => collectPages({ source: "crawl", domain, siteUrl: null, maxPages: 5 } as never);
    await assert.rejects(llms(NAMES_US), /keeps this app out by name \(.*\), so no page could be read/);
    await assert.rejects(llms(CLOSED), /closes the site to crawlers, so no page could be read/);
  });
});
