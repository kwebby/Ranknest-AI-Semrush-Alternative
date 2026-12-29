// Saved reports never vanish. On a REAL PGlite
// and through the route the page calls: re-running a report keeps the earlier one (saveHistory's default
// used to delete it), a report saved under another brand or market still opens, a sample is never filed
// and never shown over a real report, and the Brain's cap is per lookup.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { fakeDfs, ok } from "./setup";

const route = await import("../../../../app/api/geo/ai-visibility/route");
const { defaultReport, saveReport, listReports, reportBundle, reportKey } = await import("../reports");
const { mentionHeadline } = await import("../headline");
const { pruneToolHistory } = await import("../../../history/store");
const { listHistory, saveHistory } = await import("../../../history/store");
const { databasePrompts } = await import("../../visibility/findings");
const { REPORTS_KEPT } = await import("../types");

const req = (url: string, body?: unknown) => {
  const r = new Request(`http://127.0.0.1:7171${url}`, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return Object.assign(r, { nextUrl: new URL(r.url) }) as unknown as import("next/server").NextRequest;
};

const report = (domain: string, brand: string, mentions: number, citations: number, over: Record<string, unknown> = {}) => ({
  domain,
  brand,
  locationName: "United States",
  languageCode: "en",
  generatedAt: new Date().toISOString(),
  demo: false,
  google: { prompts: [{ question: "from google", platform: "Google AI", model: "aio", volume: 5, cited: false, citedUrl: "", position: null, sources: 1 }] },
  chatgpt: { prompts: [] },
  combined: { score: 10, mentions, citations, citedPages: 2, audience: 900, prompts: [{}, {}] },
  ...over,
});
type B = Parameters<typeof saveReport>[0];

let off: (() => void) | null = null;
afterEach(() => {
  off?.();
  off = null;
});

describe("a re-run keeps the report before it", () => {
  it("through the route: two POSTs of one lookup leave two rows, newest opens, with the change", async () => {
    let mentions = 3;
    const dfs = fakeDfs((path) => {
      if (path.includes("search/live")) return ok({ items: [] }, 0.1);
      if (path.includes("aggregated_metrics")) return ok({ total: { location: [{ key: "2840", mentions: mentions++, ai_search_volume: 40 }] } }, 0.1);
      return ok({ total: {}, items: [] }, 0.1);
    });
    off = dfs.off;
    const domain = "rerun.example";
    assert.equal((await route.POST(req("/api/geo/ai-visibility", { domain, brand: "Rerun", locationName: "United States", languageCode: "en" }))).status, 200);
    const firstRows = (await listHistory("aivis", 1000)).filter((r) => r.query.startsWith(`${domain}::`));
    assert.equal(firstRows.length, 1);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal((await route.POST(req("/api/geo/ai-visibility", { domain, brand: "Rerun", locationName: "United States", languageCode: "en" }))).status, 200);
    const rows = (await listHistory("aivis", 1000)).filter((r) => r.query.startsWith(`${domain}::`));
    assert.equal(rows.length, 2, "the first report is still there");
    assert.ok(rows.some((r) => r.id === firstRows[0].id));
    const page = await (await route.GET(req(`/api/geo/ai-visibility?domain=${domain}`))).json();
    assert.equal(page.found, true);
    assert.equal(page.reports.length, 2);
    assert.equal(page.id, page.reports[0].id, "opens the newest");
    assert.ok(page.reports[0].change, "the change since the report before");
    assert.equal(page.reports[1].change, null);
  });

  it("keeps 12 per lookup per Brain, and another lookup or Brain never counts against it", async () => {
    const domain = "cap.example";
    for (let i = 0; i < REPORTS_KEPT + 3; i++) await saveReport(report(domain, "Cap", i, i) as unknown as B, "United States", "en", "cap-brain");
    await saveReport(report(domain, "Cap Other", 99, 9) as unknown as B, "Germany", "de", "cap-brain");
    await saveReport(report(domain, "Cap", 77, 7) as unknown as B, "United States", "en", "another-brain");
    const list = await listReports(domain, "cap-brain");
    const mine = list.filter((r) => r.key === reportKey(domain, "Cap", "United States", "en") && !r.otherBrain);
    assert.equal(mine.length, REPORTS_KEPT);
    assert.equal(Math.max(...mine.map((r) => r.mentions)), REPORTS_KEPT + 2, "the newest stay");
    assert.ok(list.some((r) => r.brand === "Cap Other"), "another brand + market is not pruned by it");
    assert.ok(list.some((r) => r.otherBrain), "another Brain's run stays too");
    assert.equal(defaultReport(list)?.otherBrain, false, "this Brain's opens first");
    assert.ok(list.every((r, i) => i === 0 || list[i - 1].at >= r.at), "the picker is in date order");
  });

  it("a sample is never filed, so it can't push out or replace a real report", async () => {
    const domain = "sample.example";
    await saveReport(report(domain, "Sample", 7, 6) as unknown as B, "United States", "en", "");
    assert.equal(await saveReport(report(domain, "Sample", 0, 0, { demo: true }) as unknown as B, "United States", "en", ""), null);
    // No login in this suite: the route's POST answers with a sample, and files nothing.
    assert.equal((await route.POST(req("/api/geo/ai-visibility", { domain, brand: "Sample" }))).status, 200);
    const rows = (await listHistory("aivis", 1000)).filter((r) => r.query.startsWith(`${domain}::`));
    assert.equal(rows.length, 1);
    const page = await (await route.GET(req(`/api/geo/ai-visibility?domain=${domain}`))).json();
    assert.equal(page.bundle.combined.mentions, 7);
  });

  it("an old sample row already in the data dir is passed over, not opened", async () => {
    const domain = "oldsample.example";
    await saveReport(report(domain, "Real", 5, 4) as unknown as B, "United States", "en", "");
    await new Promise((r) => setTimeout(r, 5));
    await saveHistory({ tool: "aivis", query: reportKey(domain, "Real", "United States", "en"), location: "United States", language: "en", title: domain, subtitle: "x", data: { bundle: report(domain, "Real", 0, 0, { demo: true }) }, dedupe: false, scope: "" });
    const page = await (await route.GET(req(`/api/geo/ai-visibility?domain=${domain}`))).json();
    assert.equal(page.found, true);
    assert.equal(page.reports.length, 1);
    assert.equal(page.bundle.combined.mentions, 5);
  });
});

describe("a report saved under another brand or market still opens", () => {
  it("the domain finds it, whatever the page asks; the exact lookup does not", async () => {
    const domain = "market.example";
    await saveReport(report(domain, "Market Brand", 7, 6, { locationName: "Germany", languageCode: "de" }) as unknown as B, "Germany", "de", "");
    const page = await (await route.GET(req(`/api/geo/ai-visibility?domain=${domain}&brand=other&location=United%20States&language=en`))).json();
    assert.equal(page.found, true);
    assert.equal(page.bundle.brand, "Market Brand");
    assert.equal(page.reports[0].locationName, "Germany");
    assert.equal(page.reports[0].languageCode, "de");
    // Analyze's question: is THIS lookup saved? Then it opens free; if not, it asks to pay.
    const exact = await (await route.GET(req(`/api/geo/ai-visibility?domain=${domain}&brand=other&location=United%20States&language=en&exact=1`))).json();
    assert.equal(exact.found, false);
    assert.equal(exact.reports.length, 1, "the list still shows what exists");
    const same = await (await route.GET(req(`/api/geo/ai-visibility?domain=${domain}&brand=Market%20Brand&location=Germany&language=de&exact=1`))).json();
    assert.equal(same.found, true);
  });

  it("the picker's id opens that report, and an id never opens another site's", async () => {
    const domain = "pick.example";
    await saveReport(report(domain, "Pick", 1, 1) as unknown as B, "United States", "en", "");
    await new Promise((r) => setTimeout(r, 5));
    await saveReport(report(domain, "Pick", 2, 2) as unknown as B, "United States", "en", "");
    const list = await listReports(domain, "");
    assert.equal(list[0].mentions, 2);
    assert.equal(list[0].change?.mentions, 1);
    const older = await (await route.GET(req(`/api/geo/ai-visibility?domain=${domain}&id=${list[1].id}`))).json();
    assert.equal(older.bundle.combined.mentions, 1);
    assert.equal(await reportBundle(list[1].id, "elsewhere.example"), null);
    const stolen = await (await route.GET(req(`/api/geo/ai-visibility?domain=elsewhere.example&id=${list[1].id}`))).json();
    assert.equal(stolen.found, false);
  });

  it("the change is against the domain's previous report, even under another brand or market, and says so", async () => {
    const domain = "like.example";
    await saveReport(report(domain, "Like", 1, 1) as unknown as B, "United States", "en", "");
    await new Promise((r) => setTimeout(r, 5));
    await saveReport(report(domain, "Like", 50, 40, { locationName: "France" }) as unknown as B, "France", "fr", "");
    await new Promise((r) => setTimeout(r, 5));
    await saveReport(report(domain, "Like", 53, 39, { locationName: "France" }) as unknown as B, "France", "fr", "");
    const list = await listReports(domain, "");
    assert.deepEqual([list[0].change?.mentions, list[0].change?.citations, list[0].change?.sameLookup], [3, -1, true]);
    assert.deepEqual([list[1].change?.mentions, list[1].change?.sameLookup, list[1].change?.brand, list[1].change?.locationName], [49, false, "Like", "United States"]);
    assert.equal(list[2].change, null, "the first has nothing before it");
  });

  it("the merged table reads the newest report, or the one picked", async () => {
    const domain = "prompts.example";
    await saveReport(report(domain, "P", 1, 1, { google: { prompts: [{ question: "older question", platform: "Google AI", model: "", volume: 1, cited: false, citedUrl: "", position: null, sources: 0 }] } }) as unknown as B, "United States", "en", "p-brain");
    await new Promise((r) => setTimeout(r, 5));
    await saveReport(report(domain, "P", 2, 2, { google: { prompts: [{ question: "newer question", platform: "Google AI", model: "", volume: 1, cited: false, citedUrl: "", position: null, sources: 0 }] } }) as unknown as B, "Germany", "de", "p-brain");
    assert.deepEqual((await databasePrompts("p-brain", domain))?.map((p) => p.question), ["newer question"]);
    const [, older] = await listReports(domain, "p-brain");
    assert.deepEqual((await databasePrompts("p-brain", domain, older.id))?.map((p) => p.question), ["older question"]);
    assert.equal(await databasePrompts("p-brain", "nothing.example"), null);
  });
});

/** DataForSEO answering every call with what `answer` says. */
function dfs(answer: (path: string) => Response) {
  const real = globalThis.fetch;
  process.env.DATAFORSEO_USERNAME = "t";
  process.env.DATAFORSEO_PASSWORD = "t";
  globalThis.fetch = (async (url: unknown) => answer(String(url))) as typeof fetch;
  off = () => {
    globalThis.fetch = real;
    delete process.env.DATAFORSEO_USERNAME;
    delete process.env.DATAFORSEO_PASSWORD;
  };
}
const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
const nothing = () => json(ok({ total: {}, items: [] }, 0.1));
const post = (domain: string, brand = "Brand") => route.POST(req("/api/geo/ai-visibility", { domain, brand, locationName: "United States", languageCode: "en" }));
const rowsFor = async (domain: string) => (await listHistory("aivis", 2000)).filter((r) => r.query.startsWith(`${domain}::`));

describe("a run with nothing in it never takes over", () => {
  it("an outage: every call fails, a plain error, nothing filed, and the real report still opens", async () => {
    const domain = "outage.example";
    await saveReport(report(domain, "Brand", 7, 6) as unknown as B, "United States", "en", "");
    dfs(() => new Response("upstream down", { status: 500 }));
    const res = await post(domain);
    assert.equal(res.status, 502);
    const body = (await res.json()) as { error: string; message: string };
    assert.equal(body.error, "all_failed");
    assert.match(body.message, /did not answer any/);
    assert.equal((await rowsFor(domain)).length, 1, "nothing filed");
    const page = await (await route.GET(req(`/api/geo/ai-visibility?domain=${domain}`))).json();
    assert.equal(page.bundle.combined.mentions, 7);
    assert.equal((await mentionHeadline("", domain)).report?.mentions, 7);
  });

  it("13 outages in a row leave the older real report where it was", async () => {
    const domain = "outages.example";
    await saveReport(report(domain, "Brand", 7, 6) as unknown as B, "United States", "en", "");
    dfs(() => new Response("upstream down", { status: 500 }));
    for (let i = 0; i < 13; i++) assert.equal((await post(domain)).status, 502);
    const rows = await rowsFor(domain);
    assert.equal(rows.length, 1);
  });

  it("a legitimate nothing (a misspelt brand): said, not filed, not an error, and the saved report stays", async () => {
    const domain = "typo.example";
    await saveReport(report(domain, "Right", 7, 6) as unknown as B, "United States", "en", "");
    dfs(nothing);
    const res = await post(domain, "Rihgt");
    assert.equal(res.status, 200);
    const body = (await res.json()) as { nothingFound: boolean; failed?: unknown; combined: { mentions: number } };
    assert.equal(body.nothingFound, true);
    assert.equal(body.failed, undefined, "nothing failed: it answered, with nothing");
    assert.equal((await rowsFor(domain)).length, 1, "not filed");
    const page = await (await route.GET(req(`/api/geo/ai-visibility?domain=${domain}`))).json();
    assert.equal(page.bundle.brand, "Right");
  });

  it("DataForSEO's own words for nothing (\"No Search Results\", an empty result) aren't an outage", async () => {
    dfs(() => json({ status_code: 20000, tasks: [{ status_code: 40102, status_message: "No Search Results.", result: null }] }));
    const noResults = await post("nores.example");
    assert.equal(noResults.status, 200);
    assert.equal(((await noResults.json()) as { nothingFound: boolean }).nothingFound, true);
    off?.();
    dfs(() => json({ status_code: 20000, tasks: [{ status_code: 20000, result: null }] }));
    const emptyResult = await post("empty.example");
    assert.equal(emptyResult.status, 200);
    assert.equal(((await emptyResult.json()) as { nothingFound: boolean }).nothingFound, true);
  });

  it("a partly failed run with something in it is filed, and says how many lookups failed", async () => {
    const domain = "partial.example";
    let n = 0;
    dfs((url) => {
      n += 1;
      if (url.includes("/chat_gpt/") || n % 3 === 0) return new Response("down", { status: 500 });
      if (url.includes("aggregated_metrics")) return json(ok({ total: { location: [{ key: "2840", mentions: 5, ai_search_volume: 40 }] } }, 0.1));
      return nothing();
    });
    const res = await post(domain);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { failed?: { calls: number; of: number }; nothingFound?: boolean };
    assert.ok(body.failed && body.failed.calls > 0 && body.failed.of === 17, JSON.stringify(body.failed));
    assert.equal(body.nothingFound, undefined);
    const [row] = await rowsFor(domain);
    assert.ok(row);
    const page = await (await route.GET(req(`/api/geo/ai-visibility?domain=${domain}`))).json();
    assert.equal(page.bundle.failed.calls, body.failed!.calls, "it still says so when opened later");
  });

  it("partly failed and empty: not filed either", async () => {
    let n = 0;
    dfs(() => {
      n += 1;
      return n % 2 ? new Response("down", { status: 500 }) : nothing();
    });
    const res = await post("partempty.example");
    assert.equal(res.status, 200);
    const body = (await res.json()) as { nothingFound: boolean; failed: { calls: number } };
    assert.equal(body.nothingFound, true);
    assert.ok(body.failed.calls > 0);
    assert.equal((await rowsFor("partempty.example")).length, 0);
  });

  it("empty reports already filed stay out of the default, the headline and the merge, but stay in the list", async () => {
    const domain = "filed.example";
    const empty = (over: Record<string, unknown> = {}) => ({ ...report(domain, "Brand", 0, 0), google: { prompts: [] }, chatgpt: { prompts: [] }, combined: { score: 0, mentions: 0, citations: 0, citedPages: 0, audience: 0, prompts: [] }, ...over });
    await saveHistory({ tool: "aivis", query: reportKey(domain, "Brand", "United States", "en"), location: "United States", language: "en", title: domain, subtitle: "s", data: { bundle: empty() }, dedupe: false, scope: "" });
    assert.equal(defaultReport(await listReports(domain, "")), null, "only an empty one: no report to open");
    assert.equal((await (await route.GET(req(`/api/geo/ai-visibility?domain=${domain}`))).json()).found, false);
    await new Promise((r) => setTimeout(r, 5));
    await saveReport(report(domain, "Brand", 7, 6) as unknown as B, "United States", "en", "");
    await new Promise((r) => setTimeout(r, 5));
    await saveHistory({ tool: "aivis", query: reportKey(domain, "Brand", "United States", "en"), location: "United States", language: "en", title: domain, subtitle: "s", data: { bundle: empty() }, dedupe: false, scope: "" });
    const list = await listReports(domain, "");
    assert.equal(list[0].empty, true, "newest in the list, marked");
    assert.equal(list[0].change, null);
    assert.equal(defaultReport(list)?.mentions, 7);
    const page = await (await route.GET(req(`/api/geo/ai-visibility?domain=${domain}`))).json();
    assert.equal(page.bundle.combined.mentions, 7);
    assert.equal(page.defaultId, defaultReport(list)?.id);
    assert.equal((await mentionHeadline("", domain)).report?.mentions, 7);
    assert.deepEqual((await databasePrompts("", domain))?.map((p) => p.question), ["from google"]);
    assert.equal(list[1].change, null, "an empty one is not what a real report is compared with");
  });

  it("pruning never pushes a real report out in favour of an empty one", async () => {
    const domain = "prune.example";
    const query = reportKey(domain, "Brand", "United States", "en");
    await saveReport(report(domain, "Brand", 7, 6) as unknown as B, "United States", "en", "p");
    const empty = { ...report(domain, "Brand", 0, 0), google: { prompts: [] }, chatgpt: { prompts: [] }, combined: { score: 0, mentions: 0, citations: 0, citedPages: 0, audience: 0, prompts: [] } };
    for (let i = 0; i < REPORTS_KEPT + 2; i++) await saveHistory({ tool: "aivis", query, location: "United States", language: "en", title: domain, subtitle: "s", data: { bundle: empty }, dedupe: false, scope: "p" });
    await pruneToolHistory("aivis", query, REPORTS_KEPT, "p");
    const list = await listReports(domain, "p");
    assert.equal(list.length, REPORTS_KEPT);
    assert.equal(list.filter((r) => !r.empty).length, 1, "the real one stays, however many empty ones came after");
    assert.equal(defaultReport(list)?.mentions, 7);
  });
});
