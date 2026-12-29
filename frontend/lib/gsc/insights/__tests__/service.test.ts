// The insights engine end to end (lib/gsc/insights/service + the two routes) against a REAL PGlite
// in the runner's scratch folder and a stubbed Google:
//   - not_connected / no_property / the same-site guard on GET /api/insights;
//   - stale-while-revalidate: computing → ready, ONE recompute however many opens join, ready from
//     storage without a Google call, stale while a newer day is computed, error with the previous
//     cards and a cool-down after a failure; the status route never starts work;
//   - the stages' output: sparklines from one regex call per dimension (and the equals fallback),
//     first-seen history (baseline, series refinement), the not-indexed card with Google's coverage
//     state, the inspection budget (10 per open, top-up later, 50 a day, the shared 2,000);
//   - App properties (no sitemap, no inspection), demo data, the audit fallback with no sitemap, the
//     Brain event, AI lines from a fake plan, and the Brain-scope check for chat tools.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { brainScopeOf } from "@/lib/brain/scope";
import { expectedDataThrough, windowsEndingOn, addDays } from "../compute";
import type { InsightsResponse } from "../types";
import {
  APP,
  BASE,
  SITE,
  currentRows,
  daysAgo,
  fakePlan,
  googleStub,
  noPlan,
  previousRows,
  sitemapXml,
  usePlan,
  ANONYMIZED_CUR,
  type GoogleFixture,
} from "./fixtures";

process.env.GOOGLE_CLIENT_ID = "test-client";
process.env.GOOGLE_CLIENT_SECRET = "test-secret";

const { pg } = await import("@/lib/db/pg");
const live = (await pg())!;
assert.ok(live, "PGlite should start in the scratch folder");
const store = await import("@/lib/gsc/store");
const engine = await import("../service");
const { inspectStep } = await import("../notindexed");
const { getIndexation } = await import("@/lib/gsc/indexation-service");
const { whenIngestIdle } = await import("@/lib/brain/ingest");
const { saveHistory } = await import("@/lib/history/store");
const { auditMetaOf } = await import("@/lib/history/meta");
const { demoAuditReport } = await import("@/lib/audit/demo");
const { normalizeReport } = await import("@/lib/audit/report");
const route = await import("@/app/api/insights/route");
const statusRoute = await import("@/app/api/insights/status/route");

const SHOP = "https://shop.example.org/";
const DEMO = "sc-domain:demo.example";
const OTHER = "sc-domain:other.example";
const BARE = "sc-domain:nositemap.example";
const FLOOD = "https://flood.example.org/";
const HUGE = "https://huge.example.org/";
const RACE = "https://race.example.org/";
const BROKEN = "sc-domain:broken.example";
const PARTIAL = "sc-domain:partial.example";

/** A sitemap index of 60 children × 200 URLs, oldest first and no <lastmod> per child (WordPress core); the new posts are in the last. */
function hugeSitemaps(): Record<string, string> {
  const child = (i: number) => `https://huge.example.org/sitemap-${i}.xml`;
  const out: Record<string, string> = {
    "https://huge.example.org/sitemap.xml": `<?xml version="1.0"?><sitemapindex>${Array.from({ length: 60 }, (_, i) => `<sitemap><loc>${child(i + 1)}</loc></sitemap>`).join("")}</sitemapindex>`,
  };
  for (let i = 1; i <= 60; i++) {
    out[child(i)] = sitemapXml(Array.from({ length: 200 }, (_, k) => ({ loc: `https://huge.example.org/post/${i}/${k}`, lastmod: i === 60 ? daysAgo(1) : "2023-01-01" })));
  }
  return out;
}

const fx: GoogleFixture = {
  sites: [SITE, SHOP, APP, DEMO, OTHER, BARE, FLOOD, HUGE, RACE, BROKEN, PARTIAL].map((siteUrl) => ({ siteUrl, permissionLevel: "siteOwner" })),
  current: currentRows(),
  previous: previousRows(),
  anonymizedCurrent: ANONYMIZED_CUR,
  sitemaps: {
    [SITE]: [`${BASE}/sitemap.xml`],
    [SHOP]: ["https://shop.example.org/sitemap.xml"],
    [OTHER]: [],
    [FLOOD]: ["https://flood.example.org/sitemap.xml"],
    [HUGE]: ["https://huge.example.org/sitemap.xml"],
    [RACE]: ["https://race.example.org/sitemap.xml"],
  },
  sitemapXml: {
    [`${BASE}/sitemap.xml`]: sitemapXml([
      { loc: `${BASE}/blog/new-a`, lastmod: daysAgo(2) },
      { loc: `${BASE}/blog/new-b`, lastmod: `${daysAgo(5)}T08:00:00+00:00` },
      { loc: `${BASE}/blog/seo-tools`, lastmod: daysAgo(1) },
      { loc: `${BASE}/old`, lastmod: "2025-01-01" },
      { loc: `${BASE}/no-lastmod` },
    ]),
    "https://shop.example.org/sitemap.xml": sitemapXml(
      Array.from({ length: 15 }, (_, i) => ({ loc: `https://shop.example.org/p/${String(i).padStart(2, "0")}`, lastmod: daysAgo(1) })),
    ),
    // Every URL "modified" this minute: spatie/laravel-sitemap's now(), Next's new Date().
    "https://flood.example.org/sitemap.xml": sitemapXml(
      Array.from({ length: 400 }, (_, i) => ({ loc: `https://flood.example.org/p/${String(i).padStart(4, "0")}`, lastmod: new Date().toISOString() })),
    ),
    // 60 pages published over the last 12 days: honest dates, all new.
    "https://race.example.org/sitemap.xml": sitemapXml(
      Array.from({ length: 60 }, (_, i) => ({ loc: `https://race.example.org/p/${String(i).padStart(2, "0")}`, lastmod: daysAgo(i % 12) })),
    ),
    ...hugeSitemaps(),
  },
  coverage: {
    [`${BASE}/blog/new-a`]: "Discovered - currently not indexed",
    [`${BASE}/blog/new-b`]: "Submitted and indexed",
  },
};
const google = googleStub(fx);

const req = (path: string, headers: Record<string, string> = { "content-type": "application/json" }) =>
  new NextRequest(`http://127.0.0.1:7144${path}`, { headers: { host: "127.0.0.1:7144", ...headers } });
const get = async (property: string, extra = ""): Promise<InsightsResponse> => {
  const res = await route.GET(req(`/api/insights?property=${encodeURIComponent(property)}${extra}`));
  assert.equal(res.status, 200);
  return (await res.json()) as InsightsResponse;
};
const poll = async (property: string): Promise<InsightsResponse> =>
  (await (await statusRoute.GET(req(`/api/insights/status?property=${encodeURIComponent(property)}`, {}))).json()) as InsightsResponse;
const saCalls = (pred: (b: Record<string, any>) => boolean = () => true, site?: string) =>
  google.calls.searchAnalytics.filter((c) => (!site || c.site === site) && pred(c.body)).length;
const dims = (b: Record<string, any>) => (b.dimensions ?? []).join(",");

async function seedDataset(siteUrl: string, o: { generatedAt?: string; demo?: boolean } = {}) {
  await store.saveDataset({
    siteUrl,
    rev: 1,
    generatedAt: o.generatedAt ?? new Date().toISOString(),
    demo: !!o.demo,
    dataset: { current: fx.current, previous: fx.previous, daily: [], windowDays: 28 },
  });
}

async function rows(property: string) {
  return (
    await live.query<{ day: string; status: string; narrative: any }>(
      "SELECT to_char(data_through, 'YYYY-MM-DD') AS day, status, narrative FROM gsc_insights WHERE property = $1 ORDER BY data_through",
      [property],
    )
  ).rows;
}

before(() => google.install());
after(async () => {
  google.restore();
  noPlan();
  // Brain writes and embeddings run on queues; let them finish before the database goes.
  await whenIngestIdle().catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 500));
  await live.end().catch(() => undefined);
});

describe("insights routes and engine", () => {
  it("says not_connected before Google is connected", async () => {
    store.forgetPropertyList();
    const r = await get(SITE);
    assert.equal(r.status, "not_connected");
    assert.deepEqual(r.cards, []);
  });

  it("refuses a cross-site GET before starting anything; the dashboard's JSON fetch passes", async () => {
    await store.writeTokens({ access_token: "test-token", refresh_token: "r", expiry: Date.now() + 3_600_000 });
    store.forgetPropertyList();
    const plain = await route.GET(req(`/api/insights?property=${encodeURIComponent(SITE)}`, {}));
    assert.equal(plain.status, 403);
    assert.deepEqual(await plain.json(), { error: "cross_site" });
    const crossSite = await route.GET(
      req(`/api/insights?property=${encodeURIComponent(SITE)}`, { "content-type": "application/json", "sec-fetch-site": "cross-site" }),
    );
    assert.equal(crossSite.status, 403);
    const rebound = await route.GET(
      new NextRequest(`http://attacker.example:7144/api/insights?property=x`, { headers: { host: "attacker.example:7144", "content-type": "application/json" } }),
    );
    assert.equal(rebound.status, 403);
    assert.equal(saCalls(), 0, "nothing reached Google");
  });

  it("says no_property with no property or one the account does not have", async () => {
    assert.equal((await get("")).status, "no_property");
    assert.equal((await get("sc-domain:not-mine.example")).status, "no_property");
  });

  it("first open: computing at once, ONE recompute however many opens join, then ready", async () => {
    await seedDataset(SITE);
    const first = await get(SITE);
    assert.equal(first.status, "computing");
    assert.deepEqual(first.cards, []);
    assert.ok(first.stage);
    const again = await get(SITE);
    assert.ok(again.status === "computing" || again.status === "stale");
    const polled = await poll(SITE);
    assert.ok(polled.status === "computing" || polled.status === "stale");
    await engine.waitForInsights(SITE);

    const r = await get(SITE);
    assert.equal(r.status, "ready");
    assert.equal(r.dataThrough, expectedDataThrough());
    assert.ok(r.computedAt);
    assert.deepEqual(r.cards.map((c) => c.kind), ["declining", "increasing", "new_keyword", "new_page", "not_indexed", "research"]);

    // One recompute: the two ['page'] calls once, one regex call per dimension, no dataset re-sync
    // (the cached dataset is from today).
    assert.equal(saCalls((b) => dims(b) === "page", SITE), 2);
    assert.equal(saCalls((b) => dims(b) === "query,date", SITE), 1);
    assert.equal(saCalls((b) => dims(b) === "page,date", SITE), 1);
    assert.equal(saCalls((b) => dims(b) === "query,page", SITE), 0);
    const regex = google.calls.searchAnalytics.find((c) => dims(c.body) === "query,date")!.body;
    assert.equal(regex.dimensionFilterGroups[0].filters[0].operator, "includingRegex");
    const w = windowsEndingOn(r.dataThrough!);
    assert.equal(regex.startDate, w.prevStart);
    assert.equal(regex.endDate, w.curEnd);

    const by = (k: string) => r.cards.find((c) => c.kind === k)!;
    assert.equal(by("declining").subject, "best seo tools");
    assert.equal(by("declining").series?.length, 56);
    assert.equal(by("new_keyword").subject, "llms txt generator");
    assert.equal(by("new_keyword").firstSeen, addDays(w.prevStart, 40), "the first day with impressions in the series");
    assert.match(by("new_keyword").change!.text, /first seen/);
    assert.equal(by("new_page").subject, "/blog/llms-txt");
    assert.equal(by("new_page").more, 4, "five new pages, one of them fed only by anonymized queries");

    // Not indexed: new-a and new-b are new with no impressions; seo-tools has impressions; /old is
    // old; /no-lastmod is only known from this first pass. Both new ones were inspected.
    const ni = by("not_indexed");
    // A first look knows new-a only by its <lastmod>, which an edit moves too: "new or updated".
    assert.deepEqual(ni.change, { metric: "pages", from: null, to: 1, text: "1 new or updated page not indexed" });
    assert.equal(ni.subject, "/blog/new-a");
    assert.equal(ni.coverageState, "Discovered - currently not indexed");
    assert.deepEqual(new Set(google.calls.inspected), new Set([`${BASE}/blog/new-a`, `${BASE}/blog/new-b`]));
    assert.equal(await store.getInspectQuotaUsed(SITE), 2, "the shared counter counts the dashboard's inspections");
    const [stored] = await rows(SITE);
    assert.equal(stored.status, "ready");
    assert.deepEqual(stored.narrative.meta.inspect, { day: new Date().toISOString().slice(0, 10), count: 2 });
    assert.equal(stored.narrative.meta.stage, "done");
    assert.equal(stored.narrative.model, null, "no AI configured: plain lines");
    assert.equal(by("declining").line, "Lost ranking: position 3.1 → 7.4.");
  });

  it("records first-seen history: a baseline, then the series' exact days", async () => {
    const { rows: seen } = await live.query<{ kind: string; source: string; n: number }>(
      "SELECT kind, source, count(*)::int AS n FROM gsc_seen WHERE property = $1 GROUP BY kind, source ORDER BY kind, source",
      [SITE],
    );
    const by = Object.fromEntries(seen.map((s) => [`${s.kind}:${s.source}`, s.n]));
    assert.ok(by["query:gsc-baseline"] > 10);
    assert.equal(by["query:series"], 3, "the three featured new keywords got exact days");
    assert.ok(by["page:gsc-baseline"] > 5);
    assert.equal(by["url:sitemap-baseline"], 5);
    const { rows: one } = await live.query<{ first_seen: string }>(
      "SELECT to_char(first_seen, 'YYYY-MM-DD') AS first_seen FROM gsc_seen WHERE property = $1 AND kind = 'query' AND key = 'llms txt generator'",
      [SITE],
    );
    assert.equal(one[0].first_seen, addDays(windowsEndingOn(expectedDataThrough()).prevStart, 40));
  });

  it("files one Brain event for the run, with our numbers and no AI text", async () => {
    await whenIngestIdle();
    const { rows: nodes } = await live.query<{ label: string; summary: string; scope: string | null }>(
      "SELECT label, summary, scope FROM brain_nodes WHERE label LIKE 'AI Insights%'",
    );
    assert.equal(nodes.length, 1);
    assert.equal(nodes[0].label, "AI Insights · example.com");
    assert.match(nodes[0].summary, /Declining keyword: best seo tools \(79 → 6 clicks · pos 3\.1 → 7\.4, ranking moved\) and 6 more\./);
    assert.match(nodes[0].summary, /Not indexed: \/blog\/new-a \(1 new or updated page not indexed\)\./);
    assert.ok(!/next thing to look into/i.test(nodes[0].summary));
  });

  it("a second open the same day answers ready from storage, without a Google call", async () => {
    const before = google.calls.searchAnalytics.length;
    const inspected = google.calls.inspected.length;
    const r = await get(SITE);
    assert.equal(r.status, "ready");
    assert.equal(google.calls.searchAnalytics.length, before);
    assert.equal(google.calls.inspected.length, inspected);
  });

  it("only reads for a chat tool in the property's own Brain", async () => {
    assert.equal((await engine.getInsights(SITE, "other.example")).status, "no_property");
    const own = await engine.getInsights(SITE, brainScopeOf(SITE), { start: false });
    assert.equal(own.status, "ready");
    assert.equal(own.cards.length, 6);
  });

  it("a newer day: stale with the stored cards while it recomputes, then the newer day", async () => {
    const today = expectedDataThrough();
    await live.query("UPDATE gsc_insights SET data_through = data_through - 1 WHERE property = $1", [SITE]);
    await seedDataset(SITE, { generatedAt: new Date(Date.now() - 86_400_000 - 60_000).toISOString() });
    const r = await get(SITE);
    assert.equal(r.status, "stale");
    assert.equal(r.dataThrough, addDays(today, -1));
    assert.equal(r.cards.length, 6, "the previous cards stay on screen");
    await engine.waitForInsights(SITE);
    assert.equal(saCalls((b) => dims(b) === "query,page", SITE), 2, "the dataset was re-synced for the newer day");

    const next = await get(SITE);
    assert.equal(next.status, "ready");
    assert.equal(next.dataThrough, today);
    assert.deepEqual((await rows(SITE)).map((x) => x.day), [addDays(today, -1), today]);
    const ni = next.cards.find((c) => c.kind === "not_indexed")!;
    assert.deepEqual(ni.series, [1, 1], "the not-indexed sparkline is our own daily count, from the second day");
    assert.equal(google.calls.inspected.length, 2, "nothing re-inspected within a week");
  });

  it("a failed recompute: the previous cards with an error, and no retry for a while", async () => {
    await live.query("UPDATE gsc_insights SET data_through = data_through - 2 WHERE property = $1 AND data_through = $2::date", [
      SITE,
      expectedDataThrough(),
    ]);
    await seedDataset(SITE, { generatedAt: new Date(Date.now() - 3 * 86_400_000).toISOString() });
    fx.failSearchAnalytics = 500;
    try {
      assert.equal((await get(SITE)).status, "stale");
      await engine.waitForInsights(SITE);
      const r = await get(SITE);
      assert.equal(r.status, "error");
      assert.match(r.message ?? "", /could not be reached/);
      assert.equal(r.cards.length, 6, "the previous cards stay");
      const calls = google.calls.searchAnalytics.length;
      assert.equal((await get(SITE)).status, "error");
      assert.equal(google.calls.searchAnalytics.length, calls, "no new attempt during the cool-down");
      // The dashboard's "Try again" is the user asking: it tries at once.
      assert.equal((await get(SITE, "&retry=1")).status, "stale");
      await engine.waitForInsights(SITE);
      assert.ok(google.calls.searchAnalytics.length > calls, "Try again reached Google");
      assert.equal((await get(SITE)).status, "error", "still failing, and said so");
    } finally {
      fx.failSearchAnalytics = undefined;
      engine.resetInsightsEngine();
    }
    assert.equal((await get(SITE)).status, "stale", "after the cool-down it tries again");
    await engine.waitForInsights(SITE);
    assert.equal((await get(SITE)).status, "ready");
  });

  it("the status route never starts work", async () => {
    const calls = google.calls.searchAnalytics.length;
    const r = await poll(OTHER);
    assert.equal(r.status, "ready");
    assert.match(r.message ?? "", /No insights yet/);
    assert.deepEqual(r.cards, []);
    assert.equal(google.calls.searchAnalytics.length, calls);
  });

  it("inspects at most 10 new pages per open, tops up on a later open, and shares the counter", async () => {
    await seedDataset(SHOP);
    await get(SHOP);
    await engine.waitForInsights(SHOP);
    const shopInspected = () => google.calls.inspected.filter((u) => u.startsWith("https://shop.example.org/")).length;
    assert.equal(shopInspected(), 10);
    let r = await get(SHOP);
    assert.equal(r.status, "ready");
    let ni = r.cards.find((c) => c.kind === "not_indexed")!;
    assert.equal(ni.change?.text, "10 new or updated pages not indexed");
    assert.equal(ni.coverageState, "URL is unknown to Google");
    assert.match(ni.line ?? "", /5 more waiting for a check/);
    assert.equal(await store.getInspectQuotaUsed(SHOP), 10);

    // Right after a recompute no top-up runs (that open already spent its 10).
    assert.equal((await get(SHOP)).status, "ready");
    assert.equal(shopInspected(), 10);

    // Later: the next open tops up the rest, in place, without re-reading the sitemap.
    await live.query("UPDATE gsc_insights SET computed_at = now() - interval '11 minutes' WHERE property = $1", [SHOP]);
    engine.resetInsightsEngine();
    const fetched = google.calls.fetched.length;
    r = await get(SHOP);
    assert.equal(r.status, "stale");
    assert.equal(r.stage, "indexation");
    await engine.waitForInsights(SHOP);
    assert.equal(shopInspected(), 15);
    assert.equal(google.calls.fetched.length, fetched, "the top-up never walks the sitemaps");
    r = await get(SHOP);
    ni = r.cards.find((c) => c.kind === "not_indexed")!;
    assert.equal(ni.change?.text, "15 new or updated pages not indexed");
    assert.equal(r.cards.at(-1)?.kind, "research");
    const [row] = (await rows(SHOP)).slice(-1);
    assert.equal(row.narrative.meta.inspect.count, 15);
    assert.equal(row.status, "ready");
    assert.equal(await store.getInspectQuotaUsed(SHOP), 15);
  });

  it("opens arriving together start ONE top-up: 10 inspections, not 10 each", async () => {
    await seedDataset(RACE);
    await get(RACE);
    await engine.waitForInsights(RACE);
    const raceInspected = () => google.calls.inspected.filter((u) => u.startsWith(RACE)).length;
    assert.equal(raceInspected(), 10);
    await live.query("UPDATE gsc_insights SET computed_at = now() - interval '11 minutes' WHERE property = $1", [RACE]);
    engine.resetInsightsEngine();
    const statuses = (await Promise.all([get(RACE), get(RACE), get(RACE)])).map((r) => r.status);
    assert.ok(statuses.includes("stale"), `one of them started the top-up (${statuses.join(", ")})`);
    await engine.waitForInsights(RACE);
    assert.equal(raceInspected(), 20, "one job, one budget");
    assert.equal(new Set(google.calls.inspected.filter((u) => u.startsWith(RACE))).size, 20, "no page inspected twice");
    assert.equal(await store.getInspectQuotaUsed(RACE), 20);
    const [row] = (await rows(RACE)).slice(-1);
    assert.equal(row.narrative.meta.inspect.count, 20, "the dashboard's own tally agrees with the shared counter");
    assert.equal(row.narrative.meta.notIndexed.confirmed, 20);
  });

  it("a sitemap that stamps every <lastmod> with now: no 'new pages', no inspections, and a note why", async () => {
    await seedDataset(FLOOD);
    await get(FLOOD);
    await engine.waitForInsights(FLOOD);
    const r = await get(FLOOD);
    assert.equal(r.status, "ready");
    assert.ok(!r.cards.some((c) => c.kind === "not_indexed"), "400 years-old pages are not 400 new ones");
    assert.equal(google.calls.inspected.filter((u) => u.startsWith(FLOOD)).length, 0);
    const [row] = (await rows(FLOOD)).slice(-1);
    assert.deepEqual([row.narrative.meta.notIndexed.universe, row.narrative.meta.notIndexed.confirmed, row.narrative.meta.notIndexed.pending], [400, 0, 0]);
    assert.ok(
      row.narrative.meta.warnings.some((w: string) => /400 of 400 pages carry a <lastmod> from the last 14 days/.test(w)),
      JSON.stringify(row.narrative.meta.warnings),
    );
  });

  it("a sitemap index past the caps: the newest files are read first, the new pages found, and the partial read said", async () => {
    await seedDataset(HUGE);
    await get(HUGE);
    await engine.waitForInsights(HUGE);
    const r = await get(HUGE);
    const ni = r.cards.find((c) => c.kind === "not_indexed")!;
    assert.ok(ni, "the new posts in the last child sitemap are seen");
    assert.match(ni.subject, /^\/post\/60\//);
    // The Indexation report reads a sitemap index newest first too (lib/gsc/google.ts), so the new
    // posts are in it and today's 10 inspections go to them: Google does not know them, so the card
    // counts the 10 it confirmed, and the other 190 wait for later opens.
    assert.match(ni.change?.text ?? "", /^10 new or updated pages not indexed · \d+ of 60 sitemap files read$/);
    const huge = google.calls.inspected.filter((u) => u.startsWith(HUGE));
    assert.equal(huge.length, 10);
    assert.ok(huge.every((u) => u.startsWith(`${HUGE}post/60/`)), JSON.stringify(huge));
    const [row] = (await rows(HUGE)).slice(-1);
    assert.equal(row.narrative.meta.notIndexed.universe, 5000);
    assert.deepEqual([row.narrative.meta.notIndexed.confirmed, row.narrative.meta.notIndexed.pending], [10, 190]);
    assert.equal(row.narrative.meta.notIndexed.partial.files, 60);
    assert.ok(row.narrative.meta.warnings.some((w: string) => /^Only \d+ of 60 sitemap files were read \(the newest first\)/.test(w)));
    assert.ok(row.narrative.meta.notIndexed.entries.length <= 200);
  });

  it("a failed top-up shows no error and does not hold back the next day's recompute", async () => {
    await seedDataset(BROKEN);
    await get(BROKEN);
    await engine.waitForInsights(BROKEN);
    assert.equal((await get(BROKEN)).status, "ready");
    // A not-indexed card a top-up would work on, whose entries it cannot read: the top-up throws.
    const broken = { source: "sitemap", universe: 5, confirmed: 0, pending: 5, inspectable: 5, entries: null, at: new Date().toISOString() };
    await live.query(
      "UPDATE gsc_insights SET computed_at = now() - interval '11 minutes', narrative = jsonb_set(narrative, '{meta,notIndexed}', $2::jsonb) WHERE property = $1",
      [BROKEN, JSON.stringify(broken)],
    );
    engine.resetInsightsEngine();
    const errors: unknown[] = [];
    const log = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      assert.equal((await get(BROKEN)).status, "stale", "the top-up started");
      await engine.waitForInsights(BROKEN);
    } finally {
      console.error = log;
    }
    assert.ok(errors.length, "the failure was logged");
    const after = await get(BROKEN);
    assert.equal(after.status, "ready", "the cards are current: no 'could not be reached'");
    assert.equal(after.message, undefined);
    // The next day: recomputed at once, no cool-down from the top-up.
    await live.query("UPDATE gsc_insights SET data_through = data_through - 1 WHERE property = $1", [BROKEN]);
    assert.equal((await get(BROKEN)).status, "stale");
    await engine.waitForInsights(BROKEN);
    assert.equal((await get(BROKEN)).status, "ready");
  });

  it("a row a restart cut off is stale, not ready, for the status route and the chat tool", async () => {
    const { saveInsights } = await import("../db");
    await saveInsights({
      property: PARTIAL,
      dataThrough: expectedDataThrough(),
      datasetRev: "1:x",
      computedAt: new Date().toISOString(),
      status: "partial",
      cards: [{ kind: "declining", subject: "q", askPrompt: "x" }],
      narrative: { meta: { stage: "series" } },
    });
    const r = await engine.getInsightsStatus(PARTIAL);
    assert.equal(r.status, "stale");
    assert.equal(r.cards.length, 1, "with the stored cards");
    assert.match(r.message ?? "", /cut off before they finished/);
    assert.equal((await poll(PARTIAL)).status, "stale");
  });

  it("stops at 50 a day for the dashboard and at what is left of the shared 2,000", async () => {
    const more = Array.from({ length: 5 }, (_, i) => ({ loc: `https://shop.example.org/q/${i}`, lastmod: daysAgo(1) }));
    fx.sitemapXml!["https://shop.example.org/sitemap.xml"] = sitemapXml(more);
    await getIndexation(SHOP, { force: true });
    const now = Date.now();
    const today = new Date(now).toISOString().slice(0, 10);
    const entries = more.map((m) => ({ url: m.loc, at: now, status: "pending" as const }));
    const before = google.calls.inspected.length;
    const capped = await inspectStep({ siteUrl: SHOP, entries, tally: { day: today, count: 48 }, now, warnings: [] });
    assert.equal(capped.inspected, 2);
    assert.equal(google.calls.inspected.length - before, 2);
    assert.deepEqual(capped.tally, { day: today, count: 50 });

    await store.bumpInspectQuota(SHOP, 1999 - (await store.getInspectQuotaUsed(SHOP)));
    const shared = await inspectStep({ siteUrl: SHOP, entries: capped.entries, tally: { day: today, count: 0 }, now, warnings: [] });
    assert.equal(shared.inspected, 1, "one left of the shared 2,000");
    assert.equal(await store.getInspectQuotaUsed(SHOP), 2000);
    const none = await inspectStep({ siteUrl: SHOP, entries: shared.entries, tally: { day: today, count: 0 }, now, warnings: [] });
    assert.equal(none.inspected, 0);
  });

  it("an App property gets the Search Console cards but no sitemap fetch and no inspection", async () => {
    await seedDataset(APP);
    const lists = google.calls.sitemapsList;
    const inspected = google.calls.inspected.length;
    await get(APP);
    await engine.waitForInsights(APP);
    const r = await get(APP);
    assert.equal(r.status, "ready");
    assert.ok(r.cards.some((c) => c.kind === "declining"));
    assert.ok(!r.cards.some((c) => c.kind === "not_indexed"));
    assert.equal(google.calls.sitemapsList, lists);
    assert.equal(google.calls.inspected.length, inspected);
    assert.ok(!google.calls.other.some((u) => u.includes("com.example.app")));
  });

  it("demo data hides the ticker", async () => {
    await seedDataset(DEMO, { demo: true });
    assert.equal((await get(DEMO)).status, "computing");
    await engine.waitForInsights(DEMO);
    const r = await get(DEMO);
    assert.equal(r.status, "demo");
    assert.deepEqual(r.cards, []);
  });

  it("falls back to per-keyword calls when Google rejects the regex, and keeps the AI's checked lines", async () => {
    fx.rejectRegex = true;
    const plan = fakePlan([
      JSON.stringify({
        lines: {
          declining: "It dropped from position 3.1 to 7.4, taking clicks from 79 to 6.",
          increasing: "This climb will bring 9,999 visits.",
        },
        research: "Compare today's results for the top declining keyword with its page.",
      }),
    ]);
    usePlan(plan);
    try {
      await seedDataset(OTHER);
      await get(OTHER);
      await engine.waitForInsights(OTHER);
      const r = await get(OTHER);
      assert.equal(r.status, "ready");
      const equals = google.calls.searchAnalytics.filter((c) => c.site === OTHER && c.body.dimensionFilterGroups?.[0]?.filters?.[0]?.operator === "equals");
      assert.ok(equals.length >= 8, `per-term calls after the rejection (${equals.length})`);
      const by = (k: string) => r.cards.find((c) => c.kind === k)!;
      assert.equal(by("declining").series?.length, 56);
      assert.equal(by("declining").line, "It dropped from position 3.1 to 7.4, taking clicks from 79 to 6.");
      assert.equal(by("increasing").line, "Climbed: position 12.0 → 4.4.", "an invented figure sends the card back to plain words");
      assert.equal(by("research").subject, "Compare today's results for the top declining keyword with its page.");
      assert.equal(plan.calls.length, 1);
      const [row] = await rows(OTHER);
      assert.equal(row.narrative.model, "claude:default");
    } finally {
      fx.rejectRegex = false;
      noPlan();
    }
  });

  it("with no sitemap, uses the latest audit's pages: a baseline first, then pages new since", async () => {
    const domain = "nositemap.example";
    const saveAudit = async (extra: string[]) => {
      const report = normalizeReport(demoAuditReport(domain));
      report.demo = false;
      report.pages = [
        ...report.pages.slice(0, 5).map((p) => ({ ...p, indexable: true, statusCode: 200 })),
        ...extra.map((url) => ({ ...report.pages[0], url, indexable: true, statusCode: 200 })),
      ];
      await saveHistory({ tool: "audit", query: domain, title: domain, data: { report }, dedupe: false, scope: domain, meta: auditMetaOf(report) });
    };
    await saveAudit([]);
    await seedDataset(BARE);
    await get(BARE);
    await engine.waitForInsights(BARE);
    let r = await get(BARE);
    assert.equal(r.status, "ready");
    assert.ok(!r.cards.some((c) => c.kind === "not_indexed"), "a first look cannot tell new pages from old");
    let [row] = (await rows(BARE)).slice(-1);
    assert.equal(row.narrative.meta.notIndexed.source, "audit");
    assert.equal(row.narrative.meta.notIndexed.universe, 5);

    // A later audit finds a page we had not seen: new, no impressions, and outside the Indexation
    // report, so it waits unchecked (inspectUrls cannot reach it).
    await saveAudit([`https://${domain}/brand-new`]);
    await live.query("UPDATE gsc_insights SET data_through = data_through - 1 WHERE property = $1", [BARE]);
    const inspected = google.calls.inspected.length;
    await get(BARE);
    await engine.waitForInsights(BARE);
    r = await get(BARE);
    const ni = r.cards.find((c) => c.kind === "not_indexed")!;
    assert.ok(ni, "the new page shows");
    assert.equal(ni.subject, "/brand-new");
    assert.equal(ni.change?.text, "1 new page not checked yet");
    assert.equal(ni.coverageState, undefined);
    assert.equal(google.calls.inspected.length, inspected);
    [row] = (await rows(BARE)).slice(-1);
    assert.equal(row.narrative.meta.notIndexed.inspectable, 0, "no top-ups for pages inspectUrls cannot reach");
  });

  it("a page list read more fully than last time does not make its old pages new", async () => {
    const BLOG = "https://blog.example.net/";
    const root = "https://blog.example.net/sitemap_index.xml";
    const posts = "https://blog.example.net/post-sitemap.xml";
    const pages = "https://blog.example.net/page-sitemap.xml";
    fx.sites.push({ siteUrl: BLOG, permissionLevel: "siteOwner" });
    store.forgetPropertyList();
    fx.sitemaps![BLOG] = [root];
    fx.sitemapXml![root] = `<?xml version="1.0"?><sitemapindex><sitemap><loc>${posts}</loc></sitemap><sitemap><loc>${pages}</loc></sitemap></sitemapindex>`;
    fx.sitemapXml![pages] = sitemapXml(["", "about", "pricing"].map((p) => ({ loc: `https://blog.example.net/${p}`, lastmod: "2025-03-01" })));
    // The first pass: the posts sitemap does not answer (a timeout, a 5xx), so only 3 pages are seen.
    await seedDataset(BLOG);
    await get(BLOG);
    await engine.waitForInsights(BLOG);
    let [row] = (await rows(BLOG)).slice(-1);
    assert.equal(row.narrative.meta.notIndexed.universe, 3);

    // The next day it answers: 30 old posts nobody searches for, and 2 published this week.
    fx.sitemapXml![posts] = sitemapXml([
      ...Array.from({ length: 30 }, (_, i) => ({ loc: `https://blog.example.net/archive/${i}`, lastmod: "2024-06-01" })),
      { loc: "https://blog.example.net/fresh/a", lastmod: daysAgo(1) },
      { loc: "https://blog.example.net/fresh/b", lastmod: daysAgo(3) },
    ]);
    await live.query("UPDATE gsc_insights SET data_through = data_through - 1 WHERE property = $1", [BLOG]);
    const inspected = google.calls.inspected.length;
    await get(BLOG);
    await engine.waitForInsights(BLOG);
    const r = await get(BLOG);
    const ni = r.cards.find((c) => c.kind === "not_indexed")!;
    assert.equal(ni.change?.text, "2 new or updated pages not indexed", "the archive posts are not new");
    assert.equal(ni.subject, "/fresh/a");
    assert.deepEqual(google.calls.inspected.slice(inspected).sort(), ["https://blog.example.net/fresh/a", "https://blog.example.net/fresh/b"]);
    [row] = (await rows(BLOG)).slice(-1);
    assert.equal(row.narrative.meta.notIndexed.universe, 35);
    assert.ok(row.narrative.meta.warnings.some((w: string) => w.startsWith("32 pages appeared")), "the burst is noted");
    const { rows: seen } = await live.query<{ source: string; n: number }>(
      "SELECT source, count(*)::int AS n FROM gsc_seen WHERE property = $1 AND kind = 'url' GROUP BY source",
      [BLOG],
    );
    assert.deepEqual(Object.fromEntries(seen.map((s) => [s.source, s.n])), { "sitemap-baseline": 35 });
  });

  it("records sightings in small statements that let the server answer, and rewrites a key only when it changes", async () => {
    const { upsertSeen, readSeen, pruneSeen } = await import("../db");
    const P = "sc-domain:seen.example";
    const one = async () =>
      (
        await live.query<{ first_seen: string; last_seen: string; source: string }>(
          "SELECT to_char(first_seen, 'YYYY-MM-DD') AS first_seen, to_char(last_seen, 'YYYY-MM-DD') AS last_seen, source FROM gsc_seen WHERE property = $1 AND key = 'k'",
          [P],
        )
      ).rows[0];
    await upsertSeen(P, "query", [{ key: "k", firstSeen: "2026-01-10", lastSeen: "2026-01-10", source: "gsc" }]);
    await upsertSeen(P, "query", [{ key: "k", firstSeen: "2026-01-20", lastSeen: "2026-01-25", source: "gsc" }]);
    assert.deepEqual(await one(), { first_seen: "2026-01-10", last_seen: "2026-01-10", source: "gsc" }, "seen again within 30 days: not rewritten");
    await upsertSeen(P, "query", [{ key: "k", firstSeen: "2026-01-05", lastSeen: "2026-01-26", source: "series" }]);
    assert.deepEqual(await one(), { first_seen: "2026-01-05", last_seen: "2026-01-26", source: "series" }, "an earlier first sighting is kept, with its source");
    await upsertSeen(P, "query", [{ key: "k", firstSeen: "2026-03-01", lastSeen: "2026-03-01", source: "gsc" }]);
    assert.equal((await one()).last_seen, "2026-03-01", "more than 30 days on: last seen moves");
    await pruneSeen(P, "2026-03-20");
    assert.ok(await one(), "kept: its stored last sighting may trail the real one by 30 days");
    await pruneSeen(P, "2026-04-15");
    assert.equal(await one(), undefined, "gone once even the slack has passed");

    const keys = Array.from({ length: 2500 }, (_, i) => `term ${i}`);
    let ticked = false;
    setImmediate(() => (ticked = true));
    await upsertSeen(P, "query", keys.map((key) => ({ key, firstSeen: "2026-02-01", lastSeen: "2026-02-01", source: "gsc" })));
    assert.ok(ticked, "work queued before the write ran before it finished (the statements breathe)");
    assert.equal((await readSeen(P, "query", keys)).size, 2500, "every chunk landed and reads back");
  });

  it("keeps at most 90 rows per property", async () => {
    const [latest] = (await rows(SITE)).slice(-1);
    for (let i = 3; i < 100; i++) {
      await live.query(
        `INSERT INTO gsc_insights (property, data_through, status, cards, narrative) VALUES ($1, $2::date - $3::int, 'ready', '[]'::jsonb, '{"meta":{"stage":"done"}}'::jsonb)
         ON CONFLICT DO NOTHING`,
        [SITE, latest.day, i],
      );
    }
    const { pruneInsights } = await import("../db");
    await pruneInsights(SITE);
    const all = await rows(SITE);
    assert.equal(all.length, 90);
    assert.equal(all.at(-1)?.day, latest.day, "the newest row stays");
  });
});
