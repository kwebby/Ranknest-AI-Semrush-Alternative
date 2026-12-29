// The engine-aware service and every new route, end to end, against the made-up Google (Search Console)
// and the made-up Bing, answered in this process (sample/hosts). Checks: engine=google is exactly what
// the app answered before (/api/gsc/metrics' metrics; /api/gsc/reports byte for byte); Bing and Both add
// up by lib/search/merge's rules; every Bing state is an answer, not a 500; writes are cross-site guarded.
// Only a made-up sign-in and made-up keys, set inside this describe().
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { clearTokens, readBing, saveBing as saveBingStore, writeTokens } from "@/lib/gsc/store";
import { readSnapshot, snapshotKey } from "@/lib/bing/store";
import { getMetrics } from "@/lib/gsc/service";
import { setBingPaceForTests } from "@/lib/bing/client";
import { bingBackgroundWork, forgetBingSites } from "@/lib/bing/service";
import { resetSampleBingQuota } from "@/sample/bing/data";
import { services as bingHosts } from "@/sample/hosts/bing";
import { GOOGLE_SCOPES, services as googleHosts } from "@/sample/hosts/google";
import { MEMBER, SAMPLE_KEY } from "@/sample/world";
import { SAMPLE_BING_KEY, sampleFetch } from "@/lib/bing/__tests__/sampleFetch";
import { queryKey } from "../keys";
import { getSearchMetrics } from "../service";
import type { EngineReport, EngineReportsOverview, SearchMetricsResponse } from "../types";
import type { BingMetricsResponse, BingStatus } from "@/lib/bing/types";
import * as gscMetrics from "../../../app/api/gsc/metrics/route";
import * as gscReports from "../../../app/api/gsc/reports/route";
import * as searchMetrics from "../../../app/api/search/metrics/route";
import * as bingStatusRoute from "../../../app/api/bing/status/route";
import * as bingTest from "../../../app/api/bing/test/route";
import * as bingMetrics from "../../../app/api/bing/metrics/route";
import * as bingSubmit from "../../../app/api/bing/submit/route";
import * as bingAi from "../../../app/api/bing/ai-performance/route";

const MAIN = "sc-domain:example.com";
const BLOG = "https://blog.example.com/";
const ORIGIN = "http://localhost:7171";
const realFetch = globalThis.fetch;
const realError = console.error;
const realLog = console.log;

const get = (route: string, params: Record<string, string> = {}) => new NextRequest(`${ORIGIN}${route}?${new URLSearchParams(params)}`, { headers: { "sec-fetch-site": "same-origin" } });
const send = (route: string, method: string, body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`${ORIGIN}${route}`, { method, headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", origin: ORIGIN, ...headers }, body: JSON.stringify(body) });
const read = async <T,>(res: Response) => ({ status: res.status, body: (await res.json()) as T });

describe("Google, Bing and Both, against the made-up services", () => {
  before(async () => {
    globalThis.fetch = sampleFetch([...googleHosts, ...bingHosts]);
    console.error = () => {};
    console.log = () => {};
    setBingPaceForTests(0);
    process.env.GOOGLE_CLIENT_ID = `${SAMPLE_KEY}-google-client`;
    process.env.GOOGLE_CLIENT_SECRET = `${SAMPLE_KEY}-google-secret`;
    process.env.BING_WEBMASTER_API_KEY = SAMPLE_BING_KEY;
    await writeTokens({ access_token: `${SAMPLE_KEY}-google-access`, refresh_token: `${SAMPLE_KEY}-google-refresh`, expiry: Date.UTC(2099, 0, 1), scope: GOOGLE_SCOPES, email: MEMBER.email });
  });
  afterEach(async () => {
    await bingBackgroundWork();
    process.env.BING_WEBMASTER_API_KEY = SAMPLE_BING_KEY;
    resetSampleBingQuota();
    setBingPaceForTests(0);
  });
  after(async () => {
    await bingBackgroundWork();
    await clearTokens();
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.BING_WEBMASTER_API_KEY;
    forgetBingSites();
    setBingPaceForTests(1000);
    globalThis.fetch = realFetch;
    console.error = realError;
    console.log = realLog;
  });

  describe("GET /api/search/metrics", () => {
    it("engine=google is exactly /api/gsc/metrics (and the default)", async () => {
      const before = await read<{ metrics: unknown; generatedAt: string; property: unknown }>(await gscMetrics.GET(get("/api/gsc/metrics", { property: MAIN })));
      for (const params of [{ property: MAIN, engine: "google" }, { property: MAIN }] as Record<string, string>[]) {
        const now = await read<SearchMetricsResponse>(await searchMetrics.GET(get("/api/search/metrics", params)));
        assert.equal(now.status, 200);
        assert.deepEqual(now.body.metrics, before.body.metrics);
        assert.equal(now.body.generatedAt, before.body.generatedAt);
        assert.deepEqual(now.body.property, before.body.property);
        assert.equal(now.body.engine, "google");
        assert.equal(now.body.bing, null);
        assert.equal(now.body.parts.bing, null);
        assert.deepEqual(now.body.parts.google?.delta, (before.body.metrics as { delta: unknown }).delta);
      }
      assert.deepEqual((await getSearchMetrics(MAIN, "google")).metrics, (await getMetrics(MAIN)).metrics);
    });

    it("engine=bing: Bing's own numbers for its 28 days, no device split, its notes", async () => {
      const s = await getSearchMetrics(MAIN, "bing");
      await bingBackgroundWork();
      const b = await read<BingMetricsResponse>(await bingMetrics.GET(get("/api/bing/metrics", { property: MAIN })));
      assert.equal(s.metrics.clicks, b.body.totals.clicks);
      assert.equal(s.metrics.impressions, b.body.totals.impressions);
      assert.deepEqual(s.metrics.devices, []);
      assert.equal(s.parts.google, null);
      assert.equal(s.parts.bing?.label, b.body.window.label);
      assert.equal(s.bing?.state, "ok");
      assert.ok(s.notes.some((n) => n.id === "weekly"));
      assert.ok(s.queries.every((q) => q.parts.google === null && q.parts.bing));
    });

    it("engine=both: Google + Bing for Google's 28 days; CTR from the sums; position weighted; parts kept", async () => {
      const g = await getSearchMetrics(MAIN, "google");
      const s = await getSearchMetrics(MAIN, "both");
      const gp = s.parts.google!, bp = s.parts.bing!;
      assert.deepEqual(gp.totals, g.parts.google!.totals);
      assert.deepEqual(bp.window, gp.window, "Bing is cut to Google's windows");
      assert.equal(s.metrics.clicks, gp.totals.clicks + bp.totals.clicks);
      assert.equal(s.metrics.impressions, gp.totals.impressions + bp.totals.impressions);
      assert.ok(Math.abs(s.metrics.ctr - s.metrics.clicks / s.metrics.impressions) < 1e-12);
      const pos = (gp.totals.position! * gp.totals.impressions + bp.totals.position! * bp.totals.impressions) / (gp.totals.impressions + bp.totals.impressions);
      assert.ok(Math.abs(s.metrics.position - pos) < 1e-9);
      // Bing is 6–8% of Google's clicks.
      const share = bp.totals.clicks / gp.totals.clicks;
      assert.ok(share > 0.06 && share < 0.08, `${share}`);
      for (const day of s.daily) assert.equal(day.clicks, (day.google?.clicks ?? 0) + (day.bing?.clicks ?? 0));
      assert.equal(s.daily.length, 28);
      assert.ok(s.queries.filter((q) => q.parts.google && q.parts.bing).length > 20, "most queries are in both");
      assert.ok(s.queries.every((q) => q.clicks === (q.parts.google?.clicks ?? 0) + (q.parts.bing?.clicks ?? 0)));
      assert.ok(s.pages.some((p) => p.parts.google && p.parts.bing));
      assert.deepEqual(s.notes.slice(0, 2).map((n) => n.id), ["both_totals", "both_pages"]);
      assert.deepEqual(s.metrics.devices, []);
    });

    it("engine=both without Bing: Google's numbers, and Bing's state says why", async () => {
      delete process.env.BING_WEBMASTER_API_KEY;
      const g = await getSearchMetrics(MAIN, "google");
      const s = await read<SearchMetricsResponse>(await searchMetrics.GET(get("/api/search/metrics", { property: MAIN, engine: "both" })));
      assert.equal(s.status, 200);
      assert.equal(s.body.metrics.clicks, g.metrics.clicks);
      assert.equal(s.body.bing?.state, "not_connected");
      assert.match(s.body.bing?.message ?? "", /Settings → API keys/);
      assert.equal(s.body.parts.bing, null);
      assert.equal(s.body.notes[0].id, "bing_missing");
    });

    it("engine=both with Bing unreachable and a day-old Bing snapshot: Bing's numbers from that day, said so, not Google alone", async () => {
      const fresh = await read<SearchMetricsResponse>(await searchMetrics.GET(get("/api/search/metrics", { property: MAIN, engine: "both" })));
      assert.ok(fresh.body.parts.bing);
      await bingBackgroundWork();
      const site = fresh.body.bing!.site!;
      const saved = (await readSnapshot(MAIN, site))!;
      await saveBingStore(MAIN, snapshotKey(site), { ...saved, generatedAt: new Date(Date.now() - 30 * 3_600_000).toISOString() });
      forgetBingSites();
      const sample = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (new URL(input instanceof Request ? input.url : String(input)).hostname === "ssl.bing.com") throw new TypeError("fetch failed");
        return sample(input, init);
      }) as typeof fetch;
      try {
        const s = await read<SearchMetricsResponse>(await searchMetrics.GET(get("/api/search/metrics", { property: MAIN, engine: "both" })));
        assert.equal(s.status, 200);
        assert.ok(s.body.parts.bing, "Bing's part is there");
        assert.equal(s.body.bing?.state, "ok");
        const stale = s.body.notes.find((n) => n.id === "stale");
        assert.match(stale?.text ?? "", /^Showing Bing data from .+; Bing couldn't be reached/);
        const r = await read<EngineReport>(await gscReports.GET(get("/api/gsc/reports", { property: MAIN, type: "strikers", engine: "both" })));
        assert.ok(r.body.notes.some((n) => n.id === "stale"), "the report says so too");
      } finally {
        globalThis.fetch = sample;
      }
    });

    it("engine=bing without Bing is the state (409), and a property with no Bing site is 200 no_site", async () => {
      delete process.env.BING_WEBMASTER_API_KEY;
      const a = await read<{ state: string; error: string }>(await searchMetrics.GET(get("/api/search/metrics", { property: MAIN, engine: "bing" })));
      assert.deepEqual([a.status, a.body.state, a.body.error], [409, "not_connected", "not_connected"]);
      process.env.BING_WEBMASTER_API_KEY = SAMPLE_BING_KEY;
      const b = await read<{ state: string }>(await searchMetrics.GET(get("/api/search/metrics", { property: BLOG, engine: "bing" })));
      assert.deepEqual([b.status, b.body.state], [200, "no_site"]);
    });

    it("a wrong engine is 400; an unknown property 404; force must name the property", async () => {
      assert.equal((await searchMetrics.GET(get("/api/search/metrics", { property: MAIN, engine: "yahoo" }))).status, 400);
      assert.equal((await searchMetrics.GET(get("/api/search/metrics", { property: "sc-domain:stranger.example", engine: "bing" }))).status, 404);
      assert.equal((await searchMetrics.GET(get("/api/search/metrics", { engine: "both", force: "1" }))).status, 400);
    });
  });

  describe("GET /api/gsc/reports with engine", () => {
    it("no engine and engine=google answer the same bytes as before", async () => {
      for (const type of ["strikers", "search-trends", "cannibalization"]) {
        const plain = await (await gscReports.GET(get("/api/gsc/reports", { property: MAIN, type }))).text();
        const google = await (await gscReports.GET(get("/api/gsc/reports", { property: MAIN, type, engine: "google" }))).text();
        assert.equal(google, plain, type);
        assert.equal(JSON.parse(plain).engine, undefined, "no new fields for Google");
      }
      const index = await (await gscReports.GET(get("/api/gsc/reports", { property: MAIN }))).text();
      assert.equal(await (await gscReports.GET(get("/api/gsc/reports", { property: MAIN, engine: "GOOGLE" }))).text(), index);
    });

    it("engine=bing: the same report on Bing's data, every row's split Bing's", async () => {
      const a = await read<EngineReport>(await gscReports.GET(get("/api/gsc/reports", { property: MAIN, type: "strikers", engine: "bing" })));
      assert.equal(a.status, 200);
      assert.equal(a.body.engine, "bing");
      assert.equal(a.body.data.type, "strikers");
      assert.ok(a.body.summary.length > 10);
      assert.equal(a.body.bing.state, "ok");
      const items = a.body.data.type === "strikers" ? a.body.data.items : [];
      assert.ok(items.length > 0);
      for (const item of items) {
        const s = a.body.split.queries[queryKey(item.keyword)];
        assert.ok(s && s.current.google === null && s.current.bing, item.keyword);
      }
    });

    it("engine=both: rows merged, each row's Google and Bing parts add up to it", async () => {
      const a = await read<EngineReport>(await gscReports.GET(get("/api/gsc/reports", { property: MAIN, type: "rank-higher", engine: "both" })));
      assert.equal(a.status, 200);
      assert.equal(a.body.engine, "both");
      const items = a.body.data.type === "rank-higher" ? a.body.data.items : [];
      let both = 0;
      for (const item of items.slice(0, 200)) {
        const s = a.body.split.queries[queryKey(item.keyword)];
        assert.ok(s, item.keyword);
        assert.equal(item.impressions, (s.current.google?.impressions ?? 0) + (s.current.bing?.impressions ?? 0), item.keyword);
        if (s.current.google && s.current.bing) both += 1;
      }
      assert.ok(both > 10);
      const c = await read<EngineReport>(await gscReports.GET(get("/api/gsc/reports", { property: MAIN, type: "cannibalization", engine: "both" })));
      const groups = c.body.data.type === "cannibalization" ? c.body.data.groups : [];
      assert.ok(groups.length > 0);
      assert.ok(Object.keys(c.body.split.pages).some((k) => k.startsWith(`${queryKey(groups[0].keyword)}\t`)));
    });

    it("each engine's report is kept under its own key", async () => {
      await gscReports.GET(get("/api/gsc/reports", { property: MAIN, type: "strikers", engine: "bing" }));
      await gscReports.GET(get("/api/gsc/reports", { property: MAIN, type: "strikers", engine: "both" }));
      const bing = await readBing<{ report: EngineReport }>(MAIN, "report-bing-strikers");
      const both = await readBing<{ report: EngineReport }>(MAIN, "report-both-strikers");
      assert.equal(bing?.report.engine, "bing");
      assert.equal(both?.report.engine, "both");
      assert.notDeepEqual(bing?.report.data, both?.report.data);
    });

    it("the index for Bing or Both: five summaries; a wrong engine is 400; no Bing key is the state", async () => {
      const a = await read<EngineReportsOverview>(await gscReports.GET(get("/api/gsc/reports", { property: MAIN, engine: "both" })));
      assert.equal(a.status, 200);
      assert.equal(a.body.reports.length, 5);
      assert.equal(a.body.engine, "both");
      assert.equal((await gscReports.GET(get("/api/gsc/reports", { property: MAIN, type: "strikers", engine: "duck" }))).status, 400);
      delete process.env.BING_WEBMASTER_API_KEY;
      const b = await read<{ state: string }>(await gscReports.GET(get("/api/gsc/reports", { property: MAIN, type: "strikers", engine: "bing" })));
      assert.deepEqual([b.status, b.body.state], [409, "not_connected"]);
      const c = await read<EngineReport>(await gscReports.GET(get("/api/gsc/reports", { property: MAIN, type: "strikers", engine: "both" })));
      assert.equal(c.status, 200, "Both without Bing is Google's report");
      assert.equal(c.body.bing.state, "not_connected");
      assert.match(c.body.notes.find((n) => n.id === "bing_missing")?.text ?? "", /^Only Google is shown\./);
      // The index says it too, not only each report.
      const d = await read<EngineReportsOverview>(await gscReports.GET(get("/api/gsc/reports", { property: MAIN, engine: "both" })));
      assert.equal(d.status, 200);
      assert.match(d.body.notes?.find((n) => n.id === "bing_missing")?.text ?? "", /^Only Google is shown\. Bing isn't connected/);
    });
  });

  describe("the Bing routes", () => {
    it("status: with no property, the key's sites; with one, the match; another account's site is refused", async () => {
      const a = await read<BingStatus>(await bingStatusRoute.GET(get("/api/bing/status")));
      assert.deepEqual([a.status, a.body.state, a.body.summary], [200, "ok", "2 sites found"]);
      const b = await read<BingStatus>(await bingStatusRoute.GET(get("/api/bing/status", { property: MAIN })));
      assert.equal(b.body.summary, "2 sites found · example.com matches the property you picked");
      const c = await read<BingStatus>(await bingStatusRoute.GET(get("/api/bing/status", { property: BLOG })));
      assert.deepEqual([c.status, c.body.state], [200, "no_site"]);
      assert.equal((await bingStatusRoute.GET(get("/api/bing/status", { property: "sc-domain:stranger.example" }))).status, 404);
      delete process.env.BING_WEBMASTER_API_KEY;
      const d = await read<BingStatus>(await bingStatusRoute.GET(get("/api/bing/status", { property: MAIN })));
      assert.deepEqual([d.status, d.body.state, d.body.configured], [200, "not_connected", false]);
    });

    it("test: asks Bing now, never echoes the key; only from the app's own pages, as JSON", async () => {
      const res = await bingTest.POST(send("/api/bing/test", "POST", { property: MAIN }));
      const text = await res.text();
      assert.equal(res.status, 200);
      assert.equal(JSON.parse(text).summary, "2 sites found · example.com matches the property you picked");
      assert.equal(text.includes(SAMPLE_BING_KEY), false);
      assert.equal((await bingTest.POST(send("/api/bing/test", "POST", {}, { "content-type": "text/plain" }))).status, 403);
      assert.equal((await bingTest.POST(send("/api/bing/test", "POST", {}, { "sec-fetch-site": "cross-site", origin: "https://evil.example" }))).status, 403);
      process.env.BING_WEBMASTER_API_KEY = "wrong-key";
      const bad = await read<BingStatus>(await bingTest.POST(send("/api/bing/test", "POST", {})));
      assert.deepEqual([bad.status, bad.body.state, bad.body.keyValid], [200, "bad_key", false]);
    });

    it("metrics: ok, no_site, not_connected and bad_key are answers, never a 500", async () => {
      const ok = await read<BingMetricsResponse>(await bingMetrics.GET(get("/api/bing/metrics", { property: MAIN })));
      assert.deepEqual([ok.status, ok.body.state], [200, "ok"]);
      assert.ok(ok.body.daily.length >= 180);
      const blog = await read<{ state: string; sites: unknown[] }>(await bingMetrics.GET(get("/api/bing/metrics", { property: BLOG })));
      assert.deepEqual([blog.status, blog.body.state, blog.body.sites.length], [200, "no_site", 2]);
      process.env.BING_WEBMASTER_API_KEY = "wrong-key";
      const bad = await read<{ state: string; message: string }>(await bingMetrics.GET(get("/api/bing/metrics", { property: MAIN })));
      assert.deepEqual([bad.status, bad.body.state], [403, "bad_key"]);
      delete process.env.BING_WEBMASTER_API_KEY;
      const none = await read<{ state: string }>(await bingMetrics.GET(get("/api/bing/metrics", { property: MAIN })));
      assert.deepEqual([none.status, none.body.state], [409, "not_connected"]);
      assert.equal((await bingMetrics.GET(get("/api/bing/metrics", { force: "1" }))).status, 400);
    });

    it("submit: within the quota; over it is 409 and nothing is sent; guarded", async () => {
      const ok = await read<{ sent: string[]; quota: { daily: number } }>(await bingSubmit.POST(send("/api/bing/submit", "POST", { property: MAIN, urls: ["https://example.com/a", "https://example.com/b"] })));
      assert.deepEqual([ok.status, ok.body.sent.length, ok.body.quota.daily], [200, 2, 98]);
      const many = Array.from({ length: 99 }, (_, i) => `https://example.com/p${i}`);
      const over = await read<{ error: string; quota: { daily: number } }>(await bingSubmit.POST(send("/api/bing/submit", "POST", { property: MAIN, urls: many })));
      assert.deepEqual([over.status, over.body.error, over.body.quota.daily], [409, "over_quota", 98]);
      const bad = await read<{ error: string }>(await bingSubmit.POST(send("/api/bing/submit", "POST", { property: MAIN, urls: ["https://elsewhere.example/a"] })));
      assert.deepEqual([bad.status, bad.body.error], [400, "bad_urls"]);
      assert.equal((await bingSubmit.POST(send("/api/bing/submit", "POST", { urls: ["https://example.com/a"] }))).status, 400, "the property must be named");
      assert.equal((await bingSubmit.POST(send("/api/bing/submit", "POST", { property: MAIN, urls: ["https://example.com/a"] }, { "content-type": "text/plain" }))).status, 403);
    });

    it("AI Performance: import CSVs (multipart), read, remove one kind; guarded; bad files said", async () => {
      const dir = path.resolve(process.cwd(), "sample/bing");
      const form = new FormData();
      form.set("property", MAIN);
      for (const kind of ["overview", "pages", "queries"]) form.append("file", new File([readFileSync(path.join(dir, `ai-${kind}.csv`))], `ai-${kind}.csv`, { type: "text/csv" }));
      const upload = (body: FormData, headers: Record<string, string> = {}) =>
        bingAi.POST(new NextRequest(`${ORIGIN}/api/bing/ai-performance`, { method: "POST", body, headers: { "sec-fetch-site": "same-origin", ...headers } }));
      const a = await read<{ files: { ok: boolean; kind?: string }[]; aiPerformance: { summary: { days: number; pages: number; queries: number } } }>(await upload(form));
      assert.equal(a.status, 200);
      assert.deepEqual(a.body.files.map((f) => f.kind), ["overview", "pages", "queries"]);
      assert.deepEqual([a.body.aiPerformance.summary.days, a.body.aiPerformance.summary.pages, a.body.aiPerformance.summary.queries], [90, 15, 30]);
      const g = await read<{ aiPerformance: { pages: unknown } }>(await bingAi.GET(get("/api/bing/ai-performance", { property: MAIN })));
      assert.ok(g.body.aiPerformance.pages);
      // The Bing page shows it too.
      const m = await read<BingMetricsResponse>(await bingMetrics.GET(get("/api/bing/metrics", { property: MAIN })));
      assert.equal(m.body.aiPerformance?.summary.queries, 30);
      const d = await read<{ aiPerformance: { pages: unknown; overview: unknown } }>(await bingAi.DELETE(send("/api/bing/ai-performance", "DELETE", { property: MAIN, kind: "pages" })));
      assert.deepEqual([d.status, d.body.aiPerformance.pages === null, !!d.body.aiPerformance.overview], [200, true, true]);
      assert.equal((await bingAi.DELETE(send("/api/bing/ai-performance", "DELETE", { property: MAIN, kind: "everything" }))).status, 400);
      assert.equal((await bingAi.DELETE(send("/api/bing/ai-performance", "DELETE", { property: MAIN, kind: "queries" }, { "content-type": "text/plain" }))).status, 403);
      const junk = new FormData();
      junk.set("property", MAIN);
      junk.append("file", new File(["Keyword,Clicks\nx,1\n"], "keywords.csv"));
      const j = await read<{ error: string; message: string }>(await upload(junk));
      assert.deepEqual([j.status, j.body.error], [400, "not_imported"]);
      assert.match(j.body.message, /aren't an AI Performance export/);
      assert.equal((await upload(form, { "sec-fetch-site": "cross-site", origin: "https://evil.example" })).status, 403);
      const unnamed = new FormData();
      unnamed.append("file", new File(["Page,Citations\nhttps://example.com/,1\n"], "p.csv"));
      assert.equal((await upload(unnamed)).status, 400, "the property must be named");
      // Too big by its declared size: refused before the body is read (413), and nothing is kept.
      const big = await read<{ error: string; message: string }>(await upload(form, { "content-length": String(60 * 1024 * 1024) }));
      assert.deepEqual([big.status, big.body.error], [413, "too_large"]);
      assert.match(big.body.message, /at most 10 files of up to 5 MB/);
    });
  });
});
