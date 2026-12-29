// An older dataset can have no property totals: the first read tops it up once (two
// no-dimension Search Console calls for the windows that dataset covers), saves it, and never asks
// again in this run of the app — and a refusal falls back to the query×page rows, logged, not retried.
import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { rangeWindows } from "../ranges";
import type { QueryPageRow, StoredDataset } from "../types";

const row = (query: string, clicks: number, impressions: number, position: number): QueryPageRow => ({
  query,
  page: "https://example.com/",
  clicks,
  impressions,
  ctr: impressions ? clicks / impressions : 0,
  position,
});

const legacy = (siteUrl: string): StoredDataset => ({
  siteUrl,
  rev: 7,
  generatedAt: new Date().toISOString(),
  demo: false,
  dataset: {
    current: [row("a", 500, 10_000, 4), row("b", 295, 5_000, 8)],
    previous: [row("a", 400, 9_000, 5)],
    daily: [],
    windowDays: 28,
  },
});

describe("property totals top-up for older datasets", () => {
  process.env.GOOGLE_CLIENT_ID = "test-client";
  process.env.GOOGLE_CLIENT_SECRET = "test-secret";
  const realFetch = globalThis.fetch;
  const realError = console.error;
  after(() => {
    globalThis.fetch = realFetch;
    console.error = realError;
  });

  it("fetches both windows' totals once, saves them, and the headline uses them", async () => {
    const SITE = "sc-domain:topup-ok.example";
    const store = await import("../store");
    const service = await import("../service");
    await store.writeTokens({ access_token: "test-token", refresh_token: "r", expiry: Date.now() + 3_600_000 });
    await store.saveDataset(legacy(SITE));
    const w = rangeWindows("28d");
    const asked: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/searchAnalytics/query")) {
        const body = JSON.parse(String(init?.body)) as { startDate: string; endDate: string; dimensions?: string[] };
        const cur = body.startDate === w.cur.startDate && body.endDate === w.cur.endDate;
        const prev = body.startDate === w.prev.startDate && body.endDate === w.prev.endDate;
        asked.push(`${cur ? "cur" : prev ? "prev" : "other"}:${(body.dimensions ?? []).join(",") || "none"}`);
        const totals = cur
          ? { clicks: 1364, impressions: 40_000, ctr: 0.0341, position: 9.2 }
          : { clicks: 1100, impressions: 38_000, ctr: 0.0289, position: 9.8 };
        return Response.json({ rows: [totals] });
      }
      return Response.json({ error: { code: 404, message: `not stubbed: ${url}` } }, { status: 404 });
    }) as typeof fetch;

    const first = await service.getMetrics(SITE);
    assert.deepEqual(asked.sort(), ["cur:none", "prev:none"], "the dataset's own windows, no dimensions");
    assert.equal(first.metrics.clicks, 1364);
    assert.equal(first.metrics.position, 9.2);
    assert.ok(first.metrics.delta.clicks > 0);
    const saved = await store.readDataset(SITE);
    assert.equal(saved?.dataset.totals?.current.clicks, 1364, "saved for the next read");
    assert.equal(saved?.rev, 7, "a top-up is not a sync");

    asked.length = 0;
    const second = await service.getMetrics(SITE);
    assert.equal(second.metrics.clicks, 1364);
    assert.deepEqual(asked, [], "no further Google calls");
  });

  it("two readers at once share one top-up: both get the property totals, Google is asked once", async () => {
    const SITE = "sc-domain:topup-shared.example";
    const store = await import("../store");
    const service = await import("../service");
    await store.writeTokens({ access_token: "test-token", refresh_token: "r", expiry: Date.now() + 3_600_000 });
    await store.saveDataset(legacy(SITE));
    let calls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/searchAnalytics/query")) {
        calls++;
        await new Promise((r) => setTimeout(r, 50));
        return Response.json({ rows: [{ clicks: 1364, impressions: 40_000, ctr: 0.0341, position: 9.2 }] });
      }
      return Response.json({}, { status: 404 });
    }) as typeof fetch;
    const [a, b] = await Promise.all([service.getMetrics(SITE), service.getMetrics(SITE)]);
    assert.equal(a.metrics.clicks, 1364);
    assert.equal(b.metrics.clicks, 1364, "the second reader waited on the same top-up");
    assert.equal(calls, 2, "one top-up: two no-dimension calls");
  });

  it("only the headline tops up: a report read leaves the dataset alone", async () => {
    const SITE = "sc-domain:topup-report.example";
    const store = await import("../store");
    const service = await import("../service");
    await store.writeTokens({ access_token: "test-token", refresh_token: "r", expiry: Date.now() + 3_600_000 });
    await store.saveDataset(legacy(SITE));
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return Response.json({ rows: [] });
    }) as typeof fetch;
    await service.ensureDataset(SITE);
    assert.equal(calls, 0, "ensureDataset on a fresh dataset makes no Google call");
  });

  it("a refused totals call keeps the stored rows, is logged, and is not retried in this run", async () => {
    const SITE = "sc-domain:topup-refused.example";
    const store = await import("../store");
    const service = await import("../service");
    await store.writeTokens({ access_token: "test-token", refresh_token: "r", expiry: Date.now() + 3_600_000 });
    await store.saveDataset(legacy(SITE));
    let calls = 0;
    const logged: string[] = [];
    console.error = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/searchAnalytics/query")) {
        calls++;
        return Response.json({ error: { code: 429, message: "rate limited" } }, { status: 429 });
      }
      return Response.json({}, { status: 404 });
    }) as typeof fetch;

    const first = await service.getMetrics(SITE);
    assert.equal(first.metrics.clicks, 795, "falls back to the query×page rows");
    assert.ok(logged.some((l) => l.includes("[gsc] property totals failed")), "the refusal is logged");
    assert.equal((await store.readDataset(SITE))?.dataset.totals, undefined);
    const before = calls;
    await service.getMetrics(SITE);
    assert.equal(calls, before, "not retried in this run of the app");
    console.error = realError;
  });
});
