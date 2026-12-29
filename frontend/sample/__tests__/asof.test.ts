import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { runAudit } from "@/lib/audit/service";
import { fetchPublic } from "@/lib/http/publicUrl";
import { DAYS_AGO_HEADER, atDaysAgo, daysAgo, readDaysAgo } from "../asof";
import { changedBy, existed, pagesOf, sitemapsOf } from "../site";
import { WINDOW_END_BACK, day, iso } from "../world";

const robots = async () => (await fetchPublic("https://example.com/robots.txt", { maxBytes: 9999, timeoutMs: 5000 }))!.buf.toString();

test("the header is a whole number of days from 1 to 183, and anything else means today", () => {
  for (const [value, want] of [["14", 14], ["90", 90], ["91", 91], ["183", 183], ["184", 0], ["999", 0], ["0150", 0], ["0", 0], ["-3", 0], ["1.5", 0], ["abc", 0], ["", 0], [undefined, 0], [["5"], 0], [" 7", 0], ["100", 100]] as const) assert.equal(readDaysAgo(value), want, String(value));
});

test("only the request that asked gets an earlier day, and so does the work it starts", async () => {
  const later: string[] = [];
  const server = http.createServer(async (req, res) => {
    const before = daysAgo();
    // Work that carries on after the reply, like an audit does.
    setTimeout(async () => { await new Promise((r) => setTimeout(r, 20)); later.push(`${before}:${daysAgo()}:${(await robots()).includes("PerplexityBot")}`); }, 30);
    const viaFetch = await (await fetch("https://example.com/robots.txt")).text();
    res.end(JSON.stringify([before, viaFetch.includes("PerplexityBot"), (await robots()).includes("PerplexityBot"), iso(day(0))]));
  }).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const ask = async (days?: string) => (await fetch(url, days ? { headers: { [DAYS_AGO_HEADER]: days } } : {})).json();
  const [old, now, bad, older] = await Promise.all([ask("30"), ask(), ask("500"), ask("60")]);
  const today = iso(day(0, new Date()));
  assert.deepEqual([old, now, bad, older], [[30, true, true, iso(day(30, new Date()))], [0, false, false, today], [0, false, false, today], [60, true, true, iso(day(60, new Date()))]]);
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(later.sort(), ["0:0:false", "0:0:false", "30:30:true", "60:60:true"]);
  assert.equal(daysAgo(), 0);
  server.close();
});

test("a page isn't there before it was published, and no date on it is later than the day asked about", async () => {
  for (const ago of [0, 5, 15, 30, 90]) {
    for (const p of pagesOf("example.com")) {
      if (p.published !== undefined) assert.ok(changedBy(p, 0) <= p.published, `${p.path} was changed after it was published`);
      if (existed(p, ago)) assert.ok(changedBy(p, ago) >= ago && changedBy(p, ago) <= (p.published ?? Infinity), `${p.path} ${ago}`);
    }
  }
  const tents = "https://example.com/guides/winter-tents", get = () => fetchPublic(tents, { maxBytes: 99999, timeoutMs: 5000 });
  assert.deepEqual([(await get())!.status, (await atDaysAgo(20, get))!.status, (await atDaysAgo(21, get))!.status], [200, 200, 404]);
  const html = (await atDaysAgo(20, get))!.buf.toString();
  for (const [date] of html.matchAll(/\b20\d\d-\d\d-\d\d\b/g)) assert.ok(date <= iso(day(20, new Date())), `${date} is later than the day asked about`);
  assert.ok(!sitemapsOf("example.com", 21).some((m) => m.pages.some((p) => p.path === "/guides/winter-tents")));
});

test("audits of earlier days find more wrong, and only what was there", async () => {
  const run = (ago: number) => atDaysAgo(ago, () => runAudit({ target: "example.com", siteUrl: "sc-domain:example.com", maxPages: 60 }));
  const reports = [];
  for (const ago of [51, 30, 9, 0]) reports.push(await run(ago));
  const scores = reports.map((r) => [r.siteHealth!, r.geoScore!]), findings = reports.map((r) => r.hints.reduce((n, h) => n + (h.count ?? 0), 0));
  console.log("  audits 51, 30, 9 and 0 days ago: health/GEO", JSON.stringify(scores), "findings", JSON.stringify(findings));
  assert.ok(scores[0][1] < scores[3][1], "the GEO score has gone up");
  assert.ok(scores[0][0] <= scores[3][0] && findings[0] > findings[3], "fewer problems now");
  assert.ok(new Set(scores.map(String)).size >= 3, "each one is different");
  // Search Console in an earlier audit covers the 28 days that had ended by then.
  const seen = reports.map((r) => JSON.stringify(r.gscCoverage ?? null));
  assert.notEqual(seen[0], seen[3]);
  assert.ok(WINDOW_END_BACK === 3);
});
