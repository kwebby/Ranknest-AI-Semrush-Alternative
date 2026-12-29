// Every route that takes a Search Console site uses the one it's asked for, or none.
//
// They used to use the account's FIRST site when it didn't have the one named, or none was. So they
// read, changed, filed and spent for a site nobody asked for. Brand Voice has its own tests like these
// (app/api/brand/__tests__).
//
// Names: "refuses | …" must FAIL with the old code, and "keeps | …" must pass with it too
// (proof.test.ts checks both).
import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { PROPERTY_LIST_CACHE_KEY, clearTokens, saveSignIn, writeTokens } from "@/lib/gsc/store";
import { brandPromptBlock, withBrandPrompt } from "@/lib/brand/prompt";
import { IMAGE_SPECS } from "@/lib/flow/socialImages";
import { kbPropertyFor } from "@/lib/kb/property";
import { ledger } from "./fakes/ledger";
import { FIRST, INDEXED, doc } from "./fakes/services";
import * as analytics from "../../../../app/api/gsc/analytics/route";
import * as hourly from "../../../../app/api/gsc/hourly/route";
import * as indexation from "../../../../app/api/gsc/indexation/route";
import * as inspect from "../../../../app/api/gsc/indexation/inspect/route";
import * as recommend from "../../../../app/api/gsc/indexation/recommend/route";
import * as metrics from "../../../../app/api/gsc/metrics/route";
import * as reports from "../../../../app/api/gsc/reports/route";
import * as sync from "../../../../app/api/gsc/sync/route";
import * as overview from "../../../../app/api/overview/route";
import * as ga from "../../../../app/api/ga/report/route";
import * as webhook from "../../../../app/api/webhooks/gsc/route";
import * as analyze from "../../../../app/api/internal-links/analyze/route";
import * as autolink from "../../../../app/api/internal-links/autolink/route";
import * as inlinks from "../../../../app/api/internal-links/inlinks/route";
import * as linksJob from "../../../../app/api/internal-links/job/route";
import * as linksRuns from "../../../../app/api/internal-links/runs/route";
import * as linksSaved from "../../../../app/api/internal-links/saved/route";
import * as carousels from "../../../../app/api/carousels/job/route";
import * as llms from "../../../../app/api/llms/generate/route";
import * as flow from "../../../../app/api/flow/route";
import * as flowImage from "../../../../app/api/flow/image/route";
import * as flowJob from "../../../../app/api/flow/job/route";
import * as flowLinks from "../../../../app/api/flow/links/route";
import * as flowWrite from "../../../../app/api/flow/write/route";
import * as kb from "../../../../app/api/kb/route";
import * as kbSearch from "../../../../app/api/kb/search/route";
import * as kbSync from "../../../../app/api/kb/sync/route";

process.env.GOOGLE_CLIENT_ID = "test-client";
process.env.GOOGLE_CLIENT_SECRET = "test-secret";

const MINE = "https://shop.example.com/Blog/";
const STRANGER = "sc-domain:stranger.example";
const MINE_SCOPE = "shop.example.com/blog";
/** A real image size for LinkedIn. */
const SPEC = IMAGE_SPECS.find((s) => s.platform === "linkedin")!.id;

/* ───────────────────────────── a pretend Google ───────────────────────────── */

const google = new Map<string, string[]>();
const realFetch = globalThis.fetch;
const realError = console.error;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.endsWith("/webmasters/v3/sites")) throw new Error(`unexpected request: ${url}`);
  const sites = google.get(new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "");
  return sites ? Response.json({ siteEntry: sites.map((siteUrl) => ({ siteUrl, permissionLevel: "siteOwner" })) }) : new Response("down", { status: 503 });
}) as typeof fetch;
console.error = () => {};
after(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});

const aMinuteLater = () => {
  (globalThis as unknown as Record<string, unknown>)[PROPERTY_LIST_CACHE_KEY] = null;
};
/** A sign-in that has ended and can't be renewed: the pretend Google answers nothing else. */
const cantCheck = () => writeTokens({ access_token: "old", refresh_token: "r", expiry: 0 });

beforeEach(async () => {
  await clearTokens();
  google.clear();
  google.set("account-a", [FIRST, MINE]);
  google.set("account-b", ["sc-domain:other-account.example"]);
  await saveSignIn({ access_token: "account-a", refresh_token: "r", expiry: Date.now() + 3_600_000, email: "a@example.com" });
  Object.assign(ledger, { allowed: null, touched: [], prompts: [] });
  Object.assign(doc, { property: null, saved: [] });
});

/* ───────────────────────────── the routes ───────────────────────────── */

const BASE = "http://localhost:7171";
const query = (site: unknown, more: Record<string, string> = {}) => {
  const q = new URLSearchParams(more);
  if (site !== undefined) q.set("property", String(site));
  return String(q) ? `?${q}` : "";
};
const get = (site: unknown, more?: Record<string, string>, method = "GET") => new NextRequest(`${BASE}/api/x${query(site, more)}`, { method });
const send = (body: unknown, method = "POST") =>
  new NextRequest(`${BASE}/api/x`, { method, headers: { "content-type": "application/json", origin: BASE, host: "localhost:7171" }, body: JSON.stringify(body) });

type Refusal = "no_property" | "unknown_property" | "sites_unavailable";
const STATUS: Record<Refusal, number> = { no_property: 400, unknown_property: 404, sites_unavailable: 503 };
type Json = Record<string, unknown>;

interface Route {
  name: string;
  /** "change" has to name a site, "read" uses the first when none is named, and "optional" uses none. */
  kind: "change" | "read" | "optional";
  /** The site goes in JSON, so it can also be something that isn't text. */
  json?: boolean;
  call: (site: unknown) => Promise<Response> | Response;
  /** What it does for the site it's asked for. */
  does: string[];
  /** What it does when none is named, if that's different. */
  doesUnnamed?: string[];
  /** Its own error format. The default is { error, message } with the refusal's status. */
  saysNo?: (res: Response, why: Refusal) => Promise<void>;
  /** It refused a named site before, too. */
  already?: boolean;
}

async function usual(res: Response, why: Refusal, more: Json = {}) {
  assert.equal(res.status, STATUS[why]);
  const json = (await res.json()) as Json;
  assert.equal(json.error, why);
  assert.match(String(json.message), /\w+ \w+/, "with words for the user");
  for (const [key, value] of Object.entries(more)) assert.deepEqual(json[key], value, key);
}
/** The Internal Links tools always answer 200, with a reason their page explains. */
const asReason = async (res: Response, why: Refusal) => {
  assert.equal(res.status, 200);
  const json = (await res.json()) as Json;
  assert.equal(json.reason, why === "sites_unavailable" ? "kb_error" : "no_property");
  if (why !== "no_property") assert.match(String(json.detail), /\w+ \w+/);
  assert.ok(!json.ready && !(json.links as unknown[] | undefined)?.length && !(json.suggestions as unknown[] | undefined)?.length);
};

const ROUTES: Route[] = [
  // Search Console and Analytics
  { name: "GET /api/gsc/metrics", kind: "read", call: (p) => metrics.GET(get(p)), does: ["getMetrics"] },
  { name: "GET /api/gsc/metrics?force=1", kind: "change", call: (p) => metrics.GET(get(p, { force: "1" })), does: ["syncProperty", "getMetrics"] },
  { name: "GET /api/gsc/analytics", kind: "read", call: (p) => analytics.GET(get(p)), does: ["getAnalytics"] },
  { name: "GET /api/gsc/analytics?force=1", kind: "change", call: (p) => analytics.GET(get(p, { force: "1" })), does: ["getAnalytics (refreshed)"] },
  { name: "GET /api/gsc/reports", kind: "read", call: (p) => reports.GET(get(p)), does: ["getReportsOverview"] },
  { name: "GET /api/gsc/reports?type", kind: "read", call: (p) => reports.GET(get(p, { type: "strikers" })), does: ["getReport", "recordGscReport"], doesUnnamed: ["getReport"] },
  { name: "GET /api/gsc/reports?type&force=1", kind: "change", call: (p) => reports.GET(get(p, { type: "strikers", force: "1" })), does: ["getReport (refreshed)", "recordGscReport"] },
  { name: "GET /api/gsc/indexation", kind: "read", call: (p) => indexation.GET(get(p)), does: ["getIndexation", "recordIndexation"], doesUnnamed: ["getIndexation"] },
  { name: "GET /api/gsc/indexation?force=1", kind: "change", call: (p) => indexation.GET(get(p, { force: "1" })), does: ["getIndexation (refreshed)", "recordIndexation"] },
  { name: "POST /api/gsc/indexation/inspect", kind: "change", json: true, call: (property) => inspect.POST(send({ property })), does: ["inspectUrls", "recordInspection"] },
  {
    name: "POST /api/gsc/indexation/recommend",
    kind: "change",
    json: true,
    // As the page does: the price first (free), then the diagnosis with its approval.
    call: async (property) => {
      const asked = await recommend.POST(send({ property, url: "https://a.example/x", quote: true }));
      const { quote } = (await asked.clone().json()) as { quote?: { card?: string } };
      return quote ? recommend.POST(send({ property, url: "https://a.example/x", card: quote.card })) : asked;
    },
    does: ["recommendUrl", "recordRecommendation"],
  },
  { name: "POST /api/gsc/sync", kind: "change", json: true, call: (property) => sync.POST(send({ property })), does: ["syncProperty"] },
  { name: "POST /api/gsc/sync?property", kind: "change", call: (p) => sync.POST(get(p, {}, "POST")), does: ["syncProperty"] },
  {
    name: "GET /api/gsc/hourly",
    kind: "read",
    call: (p) => hourly.GET(get(p)),
    does: ["getHourlyTraffic"],
    saysNo: async (res, why) => {
      if (why !== "sites_unavailable") return usual(res, why);
      // One of the states its panel shows.
      const json = (await res.json()) as Json;
      assert.deepEqual([res.status, json.status, json.points], [200, "failed", []]);
      assert.match(String(json.message), /couldn't check which sites/);
    },
  },
  { name: "POST /api/webhooks/gsc", kind: "change", json: true, call: (property) => webhook.POST(send({ property })), does: ["syncProperty"] },
  { name: "GET /api/overview", kind: "read", call: (p) => overview.GET(get(p)), does: ["buildOverview"] },
  { name: "GET /api/overview?force=1", kind: "change", call: (p) => overview.GET(get(p, { force: "1" })), does: ["buildOverview (refreshed)"] },
  ...[false, true].map((force): Route => ({
    name: `GET /api/ga/report?view${force ? "&force=1" : ""}`,
    kind: force ? "change" : "read",
    call: (p) => ga.GET(get(p, { view: "ai", ...(force ? { force: "1" } : {}) })),
    does: [force ? "buildGaReport (refreshed)" : "buildGaReport", "recordGaReport"],
    doesUnnamed: ["buildGaReport"],
    saysNo: (res, why) => usual(res, why, { ok: false, reason: why === "sites_unavailable" ? "error" : "no_property" }),
  })),
  // Internal Links
  { name: "POST /api/internal-links/job", kind: "change", json: true, call: (property) => linksJob.POST(send({ property })), does: ["startAnalysis"] },
  { name: "POST /api/internal-links/autolink", kind: "change", json: true, call: (property) => autolink.POST(send({ property, text: "Our guide to waterproof hiking boots for wet winter trails and long walks." })), does: ["searchKnowledgeBase", "getKbStats"], saysNo: asReason },
  { name: "GET /api/internal-links/autolink", kind: "change", call: (p) => autolink.GET(get(p)), does: ["getKbStats"], saysNo: asReason },
  // Not as JSON: anything that isn't text has always counted as none here.
  { name: "POST /api/internal-links/inlinks", kind: "change", call: (property) => inlinks.POST(send({ property, target: "https://shop.example.com/Blog/boots" })), does: ["getKbStats", "getKbStats", "searchKnowledgeBase"], saysNo: asReason },
  // Carousels and llms.txt
  { name: "POST /api/carousels/job", kind: "optional", json: true, call: (property) => carousels.POST(send({ property, source: { topic: "boots" }, approved: { kind: "topic", research: false } })), does: ["startCarouselJob", "its brand: none"] },
  { name: "POST /api/llms/generate (Search Console)", kind: "change", json: true, call: (siteUrl) => llms.POST(send({ source: "gsc", siteUrl })), does: ["startLlmsJob", `for shop.example.com in ${MINE_SCOPE}`] },
  { name: "POST /api/llms/generate (crawl)", kind: "optional", json: true, call: (siteUrl) => llms.POST(send({ source: "crawl", domain: "shop.example.com", siteUrl })), does: ["startLlmsJob", `for shop.example.com in ${MINE_SCOPE}`], doesUnnamed: ["startLlmsJob", "for shop.example.com in General"] },
  // AI Flow
  { name: "POST /api/flow", kind: "optional", json: true, call: (property) => flow.POST(send({ property })), does: ["createFlow", "recordFlow"] },
  ...["generate", "outline", "repurpose"].map((kind): Route => ({
    name: `POST /api/flow/job (${kind})`,
    kind: "optional",
    json: true,
    call: (property) => flowJob.POST(send({ kind, property, topic: "boots", source: "boots", request: "boots" })),
    does: [`start${kind[0].toUpperCase()}${kind.slice(1)}Job`],
  })),
  { name: "GET /api/flow/image", kind: "optional", call: (p) => flowImage.GET(get(p)), does: ["imageBrands"] },
  { name: "POST /api/flow/image", kind: "optional", json: true, call: (property) => flowImage.POST(send({ property, platform: "linkedin", modelId: "m", specId: SPEC, brand: "none", approved: { model: "m" } })), does: ["createPostImage"] },
  {
    name: "POST /api/flow/links",
    kind: "change",
    json: true,
    call: (property) => flowLinks.POST(send({ property, query: "boots" })),
    does: ["searchKnowledgeBase"],
    saysNo: async (res, why) => {
      if (why !== "no_property") return usual(res, why, { links: [] });
      assert.deepEqual([res.status, await res.json()], [200, { links: [], error: "no_property" }]);
    },
  },
  {
    name: "POST /api/flow/write",
    kind: "optional",
    json: true,
    call: async (property) => {
      const res = await flowWrite.POST(send({ property, mode: "rewrite", text: "Some words." }));
      return res.ok ? new Response(await res.text()) : res;
    },
    does: ["getBrandContext", "streamChat"],
    doesUnnamed: ["streamChat"],
    saysNo: async (res, why) => {
      // The editor shows this text as it is.
      const text = await res.text();
      assert.deepEqual([res.status, res.headers.get("content-type")], [STATUS[why], "text/plain; charset=utf-8"]);
      assert.match(text, /^[A-Z][^{}]+\.$/);
    },
  },
  // Knowledge Base
  { name: "GET /api/kb", kind: "read", call: (p) => kb.GET(get(p)), does: ["getKbStats"], already: true, saysNo: (res, why) => usual(res, why, { configured: false, property: null, pages: 0 }) },
  { name: "POST /api/kb/sync", kind: "change", json: true, call: (property) => kbSync.POST(send({ property })), does: ["startKbSync"] },
  { name: "DELETE /api/kb", kind: "change", call: (p) => kb.DELETE(get(p, {}, "DELETE")), does: ["clearKnowledgeBase", "forgetKbSync"], already: true },
  {
    name: "POST /api/kb/search",
    kind: "change",
    json: true,
    call: (property) => kbSearch.POST(send({ property, query: "boots" })),
    does: [`recordSearch in ${MINE_SCOPE}`, "searchKnowledgeBase"],
    already: true,
    saysNo: async (res, why) => {
      if (why !== "no_property") return usual(res, why, { property: null, hits: [] });
      assert.deepEqual([res.status, await res.json()], [200, { property: null, hits: [] }]);
    },
  },
];
async function refused(route: Route, site: unknown, why: Refusal) {
  const res = await route.call(site);
  assert.deepEqual(ledger.touched, [], "nothing was read, changed, filed or spent");
  await (route.saysNo ?? usual)(res, why);
}

async function worked(route: Route, asked: unknown, site: string | null, does = route.does) {
  ledger.allowed = site;
  const res = await route.call(asked);
  assert.equal(res.status, 200);
  assert.deepEqual(ledger.touched, does.map((d) => (/^(recordSearch |for |streamChat$|its brand)/.test(d) ? d : `${d}: ${site ?? "none"}`)));
  assert.ok(ledger.prompts.every((p) => !p.includes("Brand of") || p.includes(`Brand of ${site}`)), "only that site's brand went to an AI");
}

for (const route of ROUTES) {
  describe(route.name, () => {
    const name = (what: string) => `${what.split(" ")[0]} | ${route.name} | ${what.slice(what.indexOf(" ") + 1)}`;
    const refuses = route.already ? "keeps refusing" : "refuses";

    it(name("keeps working for a known site, and uses only that one"), () => worked(route, MINE, MINE));

    for (const [what, site] of [
      ["a site the account has never had", STRANGER],
      ["a site in different capitals", "https://Shop.Example.com/blog/"],
      ["a site with no slash", MINE.slice(0, -1)],
    ] as const) {
      it(name(`${refuses} ${what}`), () => refused(route, site, "unknown_property"));
    }

    if (route.json && !route.already) {
      for (const bad of [7, true, {}, [MINE]]) it(name(`refuses ${JSON.stringify(bad)}, which can't be a site`), () => refused(route, bad, "unknown_property"));
    }

    it(name(`${refuses} a site the account lost access to`), async () => {
      ledger.allowed = MINE;
      await route.call(MINE);
      Object.assign(ledger, { allowed: null, touched: [] });
      google.set("account-a", [FIRST]);
      aMinuteLater();
      await refused(route, MINE, "unknown_property");
    });

    it(name(`${refuses} the last account's site straight after signing in with another`), async () => {
      ledger.allowed = MINE;
      await route.call(MINE);
      Object.assign(ledger, { allowed: null, touched: [] });
      await saveSignIn({ access_token: "account-b", refresh_token: "r", expiry: Date.now() + 3_600_000, email: "b@example.com" });
      await refused(route, MINE, "unknown_property");
    });

    it(name("keeps refusing every named site when the account has none"), async () => {
      google.set("account-a", []);
      aMinuteLater();
      await refused(route, MINE, "unknown_property");
    });

    it(name("keeps doing nothing for a named site when the account's sites can't be checked"), async () => {
      await cantCheck();
      await refused(route, MINE, "sites_unavailable");
    });

    for (const [what, site] of [["no site", undefined], ["a blank site", "  "]] as const) {
      if (route.kind === "read") {
        it(name(`keeps reading the first site with ${what}`), () => worked(route, site, FIRST, route.doesUnnamed));
      } else if (route.kind === "optional") {
        it(name(`refuses to pick a site with ${what}, and works with none`), () => worked(route, site, null, route.doesUnnamed));
      } else if (route.name === "DELETE /api/kb") {
        it(name(`keeps refusing ${what}`), () => refused(route, site, "no_property"));
      } else {
        it(name(`refuses ${what}`), () => refused(route, site, "no_property"));
      }
    }
  });
}

/* ───────────────────────────── no "every site" ───────────────────────────── */

/** With no site named these list everything, so a refused site must never turn into that. */
const LISTS: { name: string; call: (site?: string) => Promise<Response>; does: string; empty: Json }[] = [
  { name: "GET /api/flow", call: (p) => flow.GET(get(p)), does: "listFlows", empty: { flows: [] } },
  { name: "GET /api/internal-links/runs", call: (p) => linksRuns.GET(get(p)), does: "listRuns", empty: { runs: [] } },
];
for (const list of LISTS) {
  describe(list.name, () => {
    it(`keeps | ${list.name} | listing only a known site's`, async () => {
      ledger.allowed = MINE;
      assert.equal((await list.call(MINE)).status, 200);
      assert.deepEqual(ledger.touched, [`${list.does}: ${MINE}`]);
    });
    it(`refuses | ${list.name} | an unknown site, and never lists every site's`, async () => {
      const res = await list.call(STRANGER);
      assert.deepEqual(ledger.touched, []);
      await usual(res, "unknown_property", list.empty);
    });
    it(`keeps | ${list.name} | doing nothing for a named site when the sites can't be checked`, async () => {
      await cantCheck();
      const res = await list.call(MINE);
      assert.deepEqual(ledger.touched, []);
      await usual(res, "sites_unavailable", list.empty);
    });
    it(`keeps | ${list.name} | listing everything when none is named`, async () => {
      ledger.allowed = "every site";
      assert.equal((await list.call()).status, 200);
      assert.deepEqual(ledger.touched, [`${list.does}: every site`]);
    });
  });
}

describe("GET /api/internal-links/saved", () => {
  it("keeps | saved links | only a known site's", async () => {
    ledger.allowed = MINE;
    assert.deepEqual(await (await linksSaved.GET(get(MINE))).json(), { map: { property: MINE } });
  });
  it("refuses | saved links | an unknown site", async () => {
    const res = await linksSaved.GET(get(STRANGER));
    assert.deepEqual(ledger.touched, []);
    await usual(res, "unknown_property", { map: null });
  });
  it("keeps | saved links | nothing when none is named", async () => {
    assert.deepEqual(await (await linksSaved.GET(get(undefined))).json(), { map: null });
    assert.deepEqual(ledger.touched, []);
  });
});

describe("POST /api/internal-links/analyze", () => {
  // The site is only used for its own brand words, which aren't proposed as keywords.
  const keywords = async (property?: unknown) => {
    const res = await analyze.POST(send({ url: "https://elsewhere.example/page", property }));
    return { res, text: JSON.stringify(((await res.clone().json()) as Json).keywords ?? []) };
  };
  it("refuses | analyze | an unknown site, before it reads the page", async () => {
    const { res } = await keywords(STRANGER);
    assert.deepEqual(ledger.touched, []);
    await usual(res, "unknown_property");
  });
  it("keeps | analyze | working for a known site, and with none", async () => {
    for (const site of [MINE, undefined]) assert.equal((await keywords(site)).res.status, 200);
  });
});

/* ───────────────────────────── one site, not two ───────────────────────────── */

describe("a second site in the same request", () => {
  const mismatch = async (res: Response) => {
    assert.deepEqual(ledger.touched, []);
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as Json).error, "site_mismatch");
  };

  for (const [what, property, brand] of [
    ["another known site's", MINE, FIRST],
    ["an unknown site's", MINE, STRANGER],
    ["a site's when the carousel has none", undefined, MINE],
  ] as const) {
    it(`checks | carousels | refuses ${what} brand`, async () => {
      await mismatch(await carousels.POST(send({ property, source: { topic: "boots" }, brand: { source: "brand-brain", property: brand, colors: [] }, approved: { kind: "topic", research: false } })));
    });
    it(`checks | post image | refuses ${what} brand`, async () => {
      await mismatch(await flowImage.POST(send({ property, platform: "linkedin", modelId: "m", specId: SPEC, brand: `brand:${brand}`, approved: { model: "m" } })));
    });
  }
  it("keeps | carousels and post images | using the same site's brand", async () => {
    ledger.allowed = MINE;
    assert.equal((await carousels.POST(send({ property: MINE, source: { topic: "boots" }, brand: { source: "brand-brain", property: MINE, colors: [] }, approved: { kind: "topic", research: false } }))).status, 200);
    assert.equal((await flowImage.POST(send({ property: MINE, platform: "linkedin", modelId: "m", specId: SPEC, brand: `brand:${MINE}`, approved: { model: "m" } }))).status, 200);
    assert.deepEqual(ledger.touched, [`startCarouselJob: ${MINE}`, `its brand: ${MINE}`, `createPostImage: ${MINE}`, `its brand: ${MINE}`]);
  });

  for (const source of ["gsc", "crawl", "sitemap"]) {
    it(`checks | llms.txt from ${source} | refuses a domain that isn't the site's`, async () => {
      await mismatch(await llms.POST(send({ source, siteUrl: MINE, domain: "other.example", sitemapUrl: "https://other.example/sitemap.xml" })));
    });
  }
  it("keeps | llms.txt | working when the domain is the site's, however it's written", async () => {
    ledger.allowed = MINE;
    for (const domain of ["shop.example.com", "https://www.Shop.Example.com/x", ""]) assert.equal((await llms.POST(send({ source: "gsc", siteUrl: MINE, domain }))).status, 200, domain);
  });
});

/* ───────────────────────────── the Flow autosave ───────────────────────────── */

describe("PUT /api/flow", () => {
  const save = async (body: Json) => (await (await flow.PUT(send({ id: "f1", nodes: [{ id: "n1" }], edges: [], ...body }, "PUT"))).json()) as Json & { notFiled?: { error: string; message: string } };

  it("keeps | autosave | moving or filing a document under a known site", async () => {
    ledger.allowed = MINE;
    assert.equal((await save({ property: MINE })).property, MINE);
    doc.property = null;
    const filed = await save({ defaultProperty: MINE });
    assert.deepEqual([filed.property, filed.notFiled], [MINE, undefined]);
  });

  for (const key of ["property", "defaultProperty"] as const) {
    for (const bad of [STRANGER, 7]) {
      it(`checks | autosave | saves the work but doesn't file it when ${key} is ${JSON.stringify(bad)}`, async () => {
        ledger.allowed = MINE;
        doc.property = key === "property" ? MINE : null;
        const answer = await save({ [key]: bad });
        assert.deepEqual([answer.ok, answer.property, doc.saved], [true, doc.property, [{ id: "n1" }]]);
        assert.equal(answer.notFiled?.error, "unknown_property");
        assert.match(answer.notFiled!.message, /^Your work is saved, but the document wasn't moved\. /);
        assert.deepEqual(ledger.touched.filter((t) => /^(move to|file under)/.test(t)), []);
      });
    }
    it(`checks | autosave | saves the work but doesn't file it when the sites can't be checked (${key})`, async () => {
      await cantCheck();
      const answer = await save({ [key]: MINE });
      assert.deepEqual([answer.ok, answer.property, answer.notFiled?.error, doc.saved], [true, null, "sites_unavailable", [{ id: "n1" }]]);
    });
  }

  it("checks | autosave | doesn't file a document under its default when its move was refused", async () => {
    ledger.allowed = MINE;
    const answer = await save({ property: STRANGER, defaultProperty: MINE });
    assert.deepEqual([answer.property, answer.notFiled?.error], [null, "unknown_property"]);
  });

  it("keeps | autosave | never needing a site for a save that doesn't name one", async () => {
    await cantCheck();
    doc.property = "sc-domain:disconnected.example";
    ledger.allowed = doc.property;
    const answer = await save({});
    assert.deepEqual([answer.ok, answer.property, answer.notFiled], [true, doc.property, undefined]);
  });
});

/* ───────────────────────────── the rest ───────────────────────────── */

describe("research and fact checks, which use no site", () => {
  for (const [kind, does] of [["research", "startResearchJob"], ["factcheck", "startFactCheckJob"]]) {
    it(`keeps | ${kind} | working with no site`, async () => {
      assert.equal((await flowJob.POST(send({ kind, topic: "boots", markdown: "Boots." }))).status, 200);
      assert.deepEqual(ledger.touched, [does]);
    });
    it(`refuses | ${kind} | an unknown site`, async () => {
      const res = await flowJob.POST(send({ kind, topic: "boots", markdown: "Boots.", property: STRANGER }));
      assert.deepEqual(ledger.touched, []);
      await usual(res, "unknown_property");
    });
  }
});

describe("a Knowledge Base for a site that isn't connected any more", () => {
  it("keeps | disconnected index | being read, searched and cleared by its exact name", async () => {
    ledger.allowed = INDEXED;
    assert.equal(((await (await kb.GET(get(INDEXED))).json()) as Json).property, INDEXED);
    assert.equal((await kbSearch.POST(send({ property: INDEXED, query: "boots" }))).status, 200);
    assert.equal((await kb.DELETE(get(INDEXED, {}, "DELETE"))).status, 200);
  });
  it("refuses | disconnected index | a sync, which crawls and can spend", async () => {
    await refused(ROUTES.find((r) => r.name === "POST /api/kb/sync")!, INDEXED, "unknown_property");
  });
  it("keeps | Brains and X profiles | out of the Knowledge Base", async () => {
    for (const ns of ["brain", "brain:first.example", "x:@someone"]) {
      assert.equal(await kbPropertyFor(ns), null);
      assert.equal((await kbSync.POST(send({ property: ns }))).status, 400);
      assert.equal((await kb.DELETE(get(ns, {}, "DELETE"))).status, 400);
    }
    assert.deepEqual(ledger.touched, []);
  });
  it("refuses | kbPropertyFor | to pick an index when none is named", async () => {
    for (const none of [undefined, null, "", "  "]) assert.equal(await kbPropertyFor(none), null);
  });
});

describe("the brand in an AI prompt", () => {
  it("refuses | brand prompt | to pick a brand when no site is named", async () => {
    for (const none of [undefined, null, ""]) {
      assert.equal(await brandPromptBlock(none), "");
      assert.equal(await withBrandPrompt("Write.", none), "Write.");
    }
    assert.deepEqual(ledger.touched, []);
  });
  it("keeps | brand prompt | the named site's", async () => {
    ledger.allowed = MINE;
    assert.match(await withBrandPrompt("Write.", MINE), new RegExp(`Brand of ${MINE}[\\s\\S]*Write\\.$`));
  });
});
