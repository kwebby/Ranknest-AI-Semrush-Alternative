// Which Knowledge Base Opportunities searches. Search Console lists one website as several properties
// (sc-domain:, https://, https://www., http://), and they share one Brain, so the fan-out queries show under
// each. A Knowledge Base is kept under the exact property it was built for. These check that the same
// website's Knowledge Base is used from any form of its property, and that another website's, a Brain's
// or an X profile's never is. The first part is pure; the second runs the real routes on a real PGlite.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { connectSites } from "./setup";

const kb = await import("../kb");
const analyze = await import("../analyze");
const store = await import("../store");
const { upsertPage } = await import("../../../kb/store");
const { isNotSiteKb } = await import("../../../kb/property");
const route = await import("../../../../app/api/geo/query-fan-out/route");
const opps = await import("../../../../app/api/geo/query-fan-out/opportunities/route");
const kwCoverage = await import("../../../../app/api/geo/query-fan-out/keyword/coverage/route");
const grounding = await import("../../../../app/api/geo/query-fan-out/grounding/route");

const base = (property: string, pages: number, lastSync: string | null = "2026-11-01T00:00:00Z") => ({ property, pages, lastSync });

describe("the same website's Knowledge Base (pure)", () => {
  it("finds it under the domain property, a URL-prefix one, with or without www., http or https", () => {
    const forms = ["sc-domain:kelmio.example", "https://kelmio.example/", "https://www.kelmio.example/", "http://kelmio.example/", "https://kelmio.example", "sc-domain:KELMIO.example"];
    for (const selected of forms)
      for (const built of forms) {
        if (selected === built) continue;
        assert.equal(kb.sameSiteKb(selected, [base(built, 412)])?.property, built, `${selected} uses the Knowledge Base built under ${built}`);
      }
    assert.equal(kb.siteHostOf("https://www.kelmio.example/"), "kelmio.example");
    assert.equal(kb.siteHostOf("sc-domain:kelmio.example"), "kelmio.example");
  });

  it("prefers the exact property, then the most recently synced, then the most pages", () => {
    const exact = base("sc-domain:kelmio.example", 10, "2026-01-01T00:00:00Z");
    const recent = base("https://kelmio.example/", 50, "2026-11-30T00:00:00Z");
    const older = base("https://www.kelmio.example/", 900, "2026-10-01T00:00:00Z");
    assert.equal(kb.sameSiteKb("sc-domain:kelmio.example", [recent, older, exact])?.property, "sc-domain:kelmio.example", "the exact one, however old");
    assert.equal(kb.sameSiteKb("sc-domain:kelmio.example", [older, recent])?.property, "https://kelmio.example/", "the most recently synced, not the biggest");
    assert.equal(kb.sameSiteKb("sc-domain:kelmio.example", [base("https://kelmio.example/", 50, "2026-11-30T00:00:00Z"), base("http://kelmio.example/", 70, "2026-11-30T00:00:00Z")])?.property, "http://kelmio.example/", "the same time: the most pages");
    assert.equal(kb.sameSiteKb("sc-domain:kelmio.example", [base("https://kelmio.example/", 50, null), base("http://kelmio.example/", 70, "2026-11-30T00:00:00Z")])?.property, "http://kelmio.example/", "one never synced comes last");
  });

  it("never a sub-folder property's for the site, or the site's for a sub-folder: each is its own Brain", () => {
    const folder = base("https://kelmio.example/blog/", 80, "2026-12-01T00:00:00Z");
    assert.equal(kb.sameSiteKb("sc-domain:kelmio.example", [folder]), null, "only part of the site");
    assert.equal(kb.sameSiteKb("https://kelmio.example/blog/", [base("sc-domain:kelmio.example", 500)]), null, "its coverage would be saved for a Brain that never shows it");
    assert.equal(kb.sameSiteKb("https://www.kelmio.example/blog", [folder])?.property, "https://kelmio.example/blog/", "the same sub-folder, in another form");
  });

  it("never another website's, even a subdomain or a look-alike", () => {
    const others = ["https://shop.kelmio.example/", "sc-domain:blog.kelmio.example", "https://kelmio.co/", "https://kelmio.example.evil.example/", "sc-domain:notkelmio.example", "https://kelmio.org/", "android-app://com.kelmio/", "kelmio"];
    assert.equal(kb.sameSiteKb("sc-domain:kelmio.example", others.map((p) => base(p, 500))), null);
    for (const p of others) assert.equal(kb.kbCloseness("sc-domain:kelmio.example", p), null, p);
    assert.equal(kb.sameSiteKb("https://shop.kelmio.example/", [base("sc-domain:kelmio.example", 500)]), null, "the domain's isn't the subdomain's");
  });

  it("never a Brain's or an X profile's", () => {
    const namespaces = ["brain", "brain:kelmio.example", "brain:kelmio.example/blog", "x:@kelmio", "x:@kelmio.example"];
    assert.equal(kb.sameSiteKb("sc-domain:kelmio.example", namespaces.map((p) => base(p, 999, "2026-12-03T00:00:00Z"))), null);
    for (const p of namespaces) {
      assert.equal(kb.notSiteKb(p), isNotSiteKb(p), `the same rule as lib/kb/property for ${p}`);
      assert.equal(kb.sameSiteKb(p, [base("https://kelmio.example/", 10)]), null, `${p} asks for no website's`);
    }
    assert.equal(kb.siteHostOf("brain:kelmio.example"), null);
  });

  it("only one with pages, and nothing for no property", () => {
    assert.equal(kb.sameSiteKb("sc-domain:kelmio.example", [base("https://kelmio.example/", 0)]), null);
    assert.equal(kb.sameSiteKb("", [base("https://kelmio.example/", 5)]), null);
    assert.equal(kb.sameSiteKb(null, [base("https://kelmio.example/", 5)]), null);
  });
});

/** A page of a Knowledge Base. */
const page = (property: string, url: string, text: string) =>
  upsertPage({ property, url, title: url, contentHash: `${property} ${url}`, lastmod: null, etag: null, wordCount: 40, tokenCount: 40, chunks: [{ headingPath: text, chunkIndex: 0, content: text, tokenCount: 20, embedding: null }] });

const req = (url: string, body?: unknown) =>
  new Request(`http://127.0.0.1:7171${url}`, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) as unknown as import("next/server").NextRequest;
const withUrl = (r: import("next/server").NextRequest) => Object.assign(r, { nextUrl: new URL(r.url) });

// The Knowledge Base was built under the URL-prefix property, and the domain
// property is selected. Both are the account's.
const SITE = "kelmio-repro.example";
const DOMAIN = `sc-domain:${SITE}`;
const PREFIX = `https://${SITE}/`;
const LONELY = "lonely-kb.example";
connectSites(DOMAIN, PREFIX, `sc-domain:${LONELY}`);

describe("Opportunities finds the Knowledge Base built under another form of the site", () => {
  it("151 fan-out queries, a Knowledge Base under https://, the domain property selected: it's used and named", async () => {
    await page(PREFIX, `${PREFIX}rank-tracking`, "Rank tracking tools for agencies: track rankings every day.");
    await page(PREFIX, `${PREFIX}pricing`, "Pricing and plans for rank tracking.");
    await page(PREFIX, `${PREFIX}about`, "About the team.");
    await store.recordHits(SITE, Array.from({ length: 151 }, (_, i) => ({ query: i === 0 ? "rank tracking tools for agencies" : `fan out query number ${i}`, engine: "chatgpt" as const, keyword: `kw ${i % 7}`, brand: "absent" as const })), "mentions:repro");
    await route.POST(withUrl(req("/api/geo/query-fan-out", { property: DOMAIN, action: "backfill" })));

    const got = (await (await opps.GET(withUrl(req(`/api/geo/query-fan-out/opportunities?property=${encodeURIComponent(DOMAIN)}`)))).json()) as { queries: number; kb: { property: string | null; pages: number; insteadOf?: string } };
    assert.equal(got.queries, 151);
    assert.equal(got.kb.pages, 3, "before the fix this was 0, and the page said there was no Knowledge Base");
    assert.equal(got.kb.property, PREFIX);
    assert.equal(got.kb.insteadOf, DOMAIN, "the page can say which one it searched");

    // The URL-prefix property itself is the exact one: nothing is said.
    const own = (await (await opps.GET(withUrl(req(`/api/geo/query-fan-out/opportunities?property=${encodeURIComponent(PREFIX)}`)))).json()) as { kb: { property: string; pages: number; insteadOf?: string } };
    assert.deepEqual(own.kb, { property: PREFIX, pages: 3 });
  });

  it("the free search runs in that Knowledge Base, and its saved result names it", async () => {
    const res = await opps.POST(withUrl(req("/api/geo/query-fan-out/opportunities", { property: DOMAIN, action: "coverage" })));
    assert.equal(res.status, 200);
    const { coverage } = (await res.json()) as { coverage: { property: string; kbPages: number; rows: { query: string; level: string; url: string | null }[] } };
    assert.equal(coverage.property, PREFIX);
    assert.equal(coverage.kbPages, 3);
    const hit = coverage.rows.find((r) => r.query === "rank tracking tools for agencies")!;
    assert.equal(hit.level, "covered");
    assert.equal(hit.url, `${PREFIX}rank-tracking`);
    // The page reads it back with the Knowledge Base it was searched in.
    const after = (await (await opps.GET(withUrl(req(`/api/geo/query-fan-out/opportunities?property=${encodeURIComponent(DOMAIN)}`)))).json()) as { coverage: { property: string } };
    assert.equal(after.coverage.property, PREFIX);
  });

  it("a keyword's page and the Grounding page use it too", async () => {
    const cov = (await (await kwCoverage.GET(withUrl(req(`/api/geo/query-fan-out/keyword/coverage?property=${encodeURIComponent(DOMAIN)}&q=kw%200`)))).json()) as { kb: { property: string; pages: number; insteadOf?: string; lastSync?: string | null }; rows: { query: string; level: string }[] };
    assert.deepEqual(cov.kb, { property: PREFIX, pages: 3, insteadOf: DOMAIN, lastSync: cov.kb.lastSync ?? null });
    assert.equal(cov.rows.find((r) => r.query === "rank tracking tools for agencies")?.level, "covered");
    const ground = (await (await grounding.GET(withUrl(req(`/api/geo/query-fan-out/grounding?property=${encodeURIComponent(DOMAIN)}`)))).json()) as { kbPages: number };
    assert.equal(ground.kbPages, 3);
  });

  it("never another website's, a Brain's or an X profile's: the empty state stays", async () => {
    await page(`https://shop.${LONELY}/`, `https://shop.${LONELY}/a`, "A shop page.");
    await page(`brain:${LONELY}`, `brain://${LONELY}/1`, "A Brain summary.");
    await page(`x:@${LONELY.split(".")[0]}`, "https://x.com/lonely/status/1", "An X post.");
    await page("https://another-site.example/", "https://another-site.example/a", "Another website.");
    const used = await analyze.kbOf(`sc-domain:${LONELY}`);
    assert.equal(used.pages, 0);
    assert.equal(used.insteadOf, undefined);
    assert.notEqual(used.property, `https://shop.${LONELY}/`);
    assert.deepEqual(await analyze.kbOf(`brain:${LONELY}`), { property: null, pages: 0 }, "a Brain's name asks for no website's");
    assert.deepEqual(await analyze.kbOf(null), { property: null, pages: 0 });
    await store.recordHits(LONELY, [{ query: "anything at all", engine: "chatgpt", keyword: "k", brand: "absent" }], "s");
    await assert.rejects(analyze.runCoverage(LONELY, `sc-domain:${LONELY}`), (e: Error & { code?: string }) => e.code === "no_kb");
  });
});
