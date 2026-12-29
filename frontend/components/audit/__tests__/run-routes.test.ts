// The routes behind the Site Audits pages, against a REAL PGlite in a scratch data folder:
//   - GET/DELETE /api/audit/runs/<id> follow the same visibility rule as /api/audit/history?id=
//     (the selected property's Brain, or the audited domain's own Brain; never a third);
//   - a finished audit job carries the history id it was saved under, and GET /api/audit/status
//     hands it to the page (null while running, null for a demo);
//   - the two light reads Site Audits makes on open: GET /api/audit/job?running=1 (is a crawl to
//     reattach to running?) and GET /api/audit/runs/<id>?only=config (what Re-run fills in) —
//     neither sends the report.
// No AI key or DataForSEO login is configured. The two real crawls target `.invalid` names on purpose:
// those never resolve, so the crawls read nothing. The tests answer those lookups themselves, as DNS
// would, so they need no network. Any other name is refused too, and the last test fails, because it
// would mean something here was about to read a real site.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { NextRequest } from "next/server";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-audit-pages-"));
process.env.SEOFY_DATA_DIR = path.join(scratch, "live");
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
for (const key of ["AI_PROVIDER", "AI_MODEL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "DATAFORSEO_USERNAME", "DATAFORSEO_PASSWORD", "CRAWL_SERVICE_URL"]) {
  delete process.env[key];
}

const { pg } = await import("@/lib/db/pg");
const { bufferCount } = await import("@/lib/history/buffer");
const { auditMetaOf } = await import("@/lib/history/meta");
const runs = await import("@/lib/audit/runs");
const jobs = await import("@/lib/audit/jobs");
const runRoute = await import("@/app/api/audit/runs/[id]/route");
const jobRoute = await import("@/app/api/audit/job/route");
const historyRoute = await import("@/app/api/audit/history/route");
const statusRoute = await import("@/app/api/audit/status/route");
const { demoAuditReport } = await import("@/lib/audit/demo");
const { setPublicUrlTestHooks } = await import("@/lib/http/publicUrl");
type AuditReport = import("@/lib/audit/types").AuditReport;

const live = (await pg())!;
assert.ok(live, "PGlite should start in the scratch folder");
bufferCount();

/** The two sites the crawls here are for, and every name that was looked up. */
const RUNNING_SITE = "ranknest-lookup-running.invalid";
const SAVED_SITE = "ranknest-audit-pages.invalid";
const lookups: string[] = [];
setPublicUrlTestHooks({
  resolve: async (host) => {
    lookups.push(host);
    throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND", syscall: "getaddrinfo", hostname: host });
  },
});

after(async () => {
  // Saves and deletes hand work to the Brain on a timer; let it finish before the database goes.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  setPublicUrlTestHooks(null);
  await live.end().catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true });
});

/* ───────────────────────────── fixtures ───────────────────────────── */

function report(domain: string, siteHealth: number): AuditReport {
  return { ...demoAuditReport(domain), demo: false, siteHealth, generatedAt: new Date().toISOString() };
}

let idSeq = 0;
const newId = () => `00000000-0000-4000-9000-${String(++idSeq).padStart(12, "0")}`;

async function seedRun(domain: string, scope: string, siteHealth = 80, config: unknown = null): Promise<string> {
  const id = newId();
  const rep = report(domain, siteHealth);
  await live.query(
    `INSERT INTO history (id, tool, query, engine, title, subtitle, data, created_at, scope, meta)
     VALUES ($1, 'audit', $2, NULL, $2, $3, $4::jsonb, now(), $5, $6::jsonb)`,
    [id, domain, `Health ${siteHealth}`, JSON.stringify({ report: rep, config }), scope, JSON.stringify(auditMetaOf(rep))],
  );
  return id;
}

const ORIGIN = "http://127.0.0.1:7171";
const KW = "sc-domain:kelmio.example";
const OTHER = "https://other.com/";
function request(method: string, url: string, init: { headers?: Record<string, string>; bare?: boolean } = {}): NextRequest {
  return new NextRequest(`${ORIGIN}${url}`, {
    method,
    headers: {
      host: "127.0.0.1:7171",
      ...(method !== "GET" && !init.bare ? { "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin" } : {}),
      ...init.headers,
    },
  });
}
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const q = (siteUrl: string) => `?siteUrl=${encodeURIComponent(siteUrl)}`;

const ids = {
  kwOwn: await seedRun("kelmio.example", "kelmio.example", 78),
  kwUnderOther: await seedRun("kelmio.example", "other.com", 10),
  adhocUnderKw: await seedRun("example.org", "kelmio.example", 60),
  general: await seedRun("general.example", "", 50),
  deepCrawl: await seedRun("kelmio.example", "kelmio.example", 72, { crawl: { maxPages: 1000, renderJs: false }, modules: { cwv: false } }),
  lookup: await seedRun("lookup.example", "kelmio.example", 64),
};
await live.query(
  `INSERT INTO history (id, tool, query, title, data, scope) VALUES ('kw-row', 'keyword', 'seo', 'seo', '{"rows":[]}', 'kelmio.example')`,
);

/* ───────────────────────────── visibility ───────────────────────────── */

describe("GET /api/audit/runs/<id> sees what /api/audit/history?id= sees", () => {
  const status = async (id: string, siteUrl: string | null) =>
    (await runRoute.GET(request("GET", `/api/audit/runs/${id}${siteUrl ? q(siteUrl) : ""}`), params(id))).status;
  const viaHistory = async (id: string, siteUrl: string) =>
    ((await (await historyRoute.GET(request("GET", `/api/audit/history?id=${id}${q(siteUrl).replace("?", "&")}`))).json()) as { found: boolean }).found;

  const cases: [keyof typeof ids, string, boolean, string][] = [
    ["kwOwn", KW, true, "the selected Brain"],
    ["kwOwn", OTHER, true, "kelmio.example's own Brain, seen from another property"],
    ["kwUnderOther", OTHER, true, "filed under the selected Brain"],
    ["kwUnderOther", KW, false, "filed under other.com: not kelmio.example's to show"],
    ["adhocUnderKw", KW, true, "an ad-hoc domain audited while kelmio.example was selected"],
    ["adhocUnderKw", OTHER, false, "neither the selected Brain nor example.org's own"],
    ["general", KW, false, "General is a third Brain from kelmio.example"],
  ];

  for (const [key, siteUrl, visible, why] of cases) {
    it(`${key} from ${siteUrl}: ${visible ? "200" : "404"} (${why})`, async () => {
      assert.equal(await status(ids[key], siteUrl), visible ? 200 : 404);
      assert.equal(await viaHistory(ids[key], siteUrl), visible, "and the history route agrees");
    });
  }

  it("with no property selected the General Brain is the selected one", async () => {
    assert.equal(await status(ids.general, null), 200);
    assert.equal(await status(ids.kwOwn, null), 200, "kelmio.example's own Brain");
    assert.equal(await status(ids.adhocUnderKw, null), 404);
  });

  it("returns the full run, normalized", async () => {
    const res = await runRoute.GET(request("GET", `/api/audit/runs/${ids.kwOwn}${q(OTHER)}`), params(ids.kwOwn));
    const body = (await res.json()) as { found: boolean; domain: string; scope: string; meta: { siteHealth: number }; report: { pages: unknown[]; crawl: unknown } };
    assert.equal(body.found, true);
    assert.equal(body.domain, "kelmio.example");
    assert.equal(body.scope, "kelmio.example");
    assert.equal(body.meta.siteHealth, 78);
    assert.ok(body.report.pages.length > 0 && body.report.crawl);
  });

  it("a row of another tool, an unknown id and a bad id are not runs", async () => {
    assert.equal(await status("kw-row", KW), 404);
    assert.equal(await status(newId(), KW), 404);
    assert.equal((await runRoute.GET(request("GET", "/api/audit/runs/..%2Fx"), params("../x"))).status, 400);
  });
});

describe("the light reads Site Audits makes on open", () => {
  const job = async (url: string) => {
    const res = await jobRoute.GET(request("GET", url));
    return (await res.json()) as Record<string, unknown>;
  };

  it("GET /api/audit/job?running=1 answers { running } alone — no saved report", async () => {
    const full = await job(`/api/audit/job?target=lookup.example${q(KW).replace("?", "&")}`);
    assert.equal(full.found, true, "the full answer still carries the last saved report");
    assert.ok(full.report);
    const light = await job(`/api/audit/job?target=lookup.example&running=1${q(KW).replace("?", "&")}`);
    assert.deepEqual(light, { running: null });
    assert.deepEqual(await job("/api/audit/job?running=1"), { running: null }, "no target");
  });

  it("…and still finds a crawl of that domain running in that Brain", { timeout: 60_000 }, async () => {
    const jobId = jobs.startAuditJob(
      { target: RUNNING_SITE, siteUrl: null, config: { crawl: { maxPages: 1 } } },
      { scope: "kelmio.example" },
    );
    const light = (await job(`/api/audit/job?target=${RUNNING_SITE}&running=1${q(KW).replace("?", "&")}`)) as {
      running: { jobId: string } | null;
    };
    assert.deepEqual(Object.keys(light), ["running"]);
    assert.equal(light.running?.jobId, jobId);
    const elsewhere = await job(`/api/audit/job?target=${RUNNING_SITE}&running=1${q(OTHER).replace("?", "&")}`);
    assert.deepEqual(elsewhere, { running: null }, "another Brain's crawl is not this page's to reattach to");
    // Let it finish, so the database isn't closed under it.
    for (const end = Date.now() + 50_000; jobs.getAuditJob(jobId)?.status === "running" && Date.now() < end; ) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  });

  it("GET /api/audit/runs/<id>?only=config is the run's domain and switches, without the report", async () => {
    const res = await runRoute.GET(request("GET", `/api/audit/runs/${ids.deepCrawl}?only=config&siteUrl=${encodeURIComponent(KW)}`), params(ids.deepCrawl));
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown> & { config: { crawl: { maxPages: number } } };
    assert.deepEqual(Object.keys(body).sort(), ["config", "domain", "found", "id", "savedAt"]);
    assert.equal(body.domain, "kelmio.example");
    assert.equal(body.config.crawl.maxPages, 1000);
    assert.equal(
      (await runRoute.GET(request("GET", `/api/audit/runs/${ids.general}?only=config&siteUrl=${encodeURIComponent(KW)}`), params(ids.general))).status,
      404,
      "the same visibility rule as the full read",
    );
  });
});

describe("DELETE /api/audit/runs/<id> follows the same rule", () => {
  const del = (id: string, siteUrl: string, init: { headers?: Record<string, string>; bare?: boolean } = {}) =>
    runRoute.DELETE(request("DELETE", `/api/audit/runs/${id}${q(siteUrl)}`, init), params(id));

  it("refuses a request a page on another site could send, before looking anything up", async () => {
    assert.equal((await del(ids.kwOwn, OTHER, { bare: true })).status, 403);
    assert.equal((await del(ids.kwOwn, OTHER, { headers: { "sec-fetch-site": "cross-site" } })).status, 403);
    assert.ok(await runs.getAuditRun(ids.kwOwn, null));
  });

  it("leaves a run the selected property can't see alone", async () => {
    assert.equal((await del(ids.adhocUnderKw, OTHER)).status, 404);
    assert.equal((await del(ids.kwUnderOther, KW)).status, 404);
    assert.equal((await del("kw-row", KW)).status, 404, "another tool's row");
    assert.ok(await runs.getAuditRun(ids.adhocUnderKw, null));
    assert.ok(await runs.getAuditRun(ids.kwUnderOther, null));
    const { rows } = await live.query<{ n: number }>("SELECT count(*)::int AS n FROM history WHERE id = 'kw-row'");
    assert.equal(rows[0].n, 1);
  });

  it("deletes a run that opens from here — including one in the domain's own Brain", async () => {
    assert.deepEqual(await (await del(ids.kwOwn, OTHER)).json(), { ok: true });
    assert.equal(await runs.getAuditRun(ids.kwOwn, null), null);
    assert.equal((await del(ids.kwOwn, OTHER)).status, 404, "a second delete finds nothing");
    assert.deepEqual(await (await del(ids.adhocUnderKw, KW)).json(), { ok: true });
    assert.equal(await runs.getAuditRun(ids.adhocUnderKw, null), null);
  });
});

/* ───────────────────────────── savedId ───────────────────────────── */

describe("a finished audit job knows the run it was saved as", () => {
  const status = async (id: string) =>
    (await (await statusRoute.GET(request("GET", `/api/audit/status?id=${encodeURIComponent(id)}`))).json()) as {
      status?: string;
      savedId?: string | null;
      error?: string;
    };
  const until = async (id: string, ms: number) => {
    const end = Date.now() + ms;
    for (;;) {
      const s = await status(id);
      if (s.status !== "running" || Date.now() > end) return s;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };

  it("savedId is the history row of the finished run, filed under the job's Brain", { timeout: 120_000 }, async () => {
    const jobId = jobs.startAuditJob(
      { target: SAVED_SITE, siteUrl: null, config: { crawl: { maxPages: 5 } } },
      { scope: "kelmio.example" },
    );
    const running = await status(jobId);
    assert.equal(running.status, "running");
    assert.equal(running.savedId, null, "nothing saved while it runs");
    const done = await until(jobId, 110_000);
    assert.equal(done.status, "done", JSON.stringify(done).slice(0, 200));
    assert.ok(done.savedId, "a saved run's id");
    const run = await runs.getAuditRun(done.savedId!, "kelmio.example");
    assert.ok(run, "the id opens the run in the job's Brain");
    assert.equal(run!.domain, SAVED_SITE);
    assert.equal(jobs.getAuditJob(jobId)?.savedId, done.savedId);
  });

  it("a demo report (nothing crawlable) is never saved, so its savedId is null", async () => {
    const jobId = jobs.startAuditJob({ target: "", siteUrl: null }, { scope: "" });
    const done = await until(jobId, 10_000);
    assert.equal(done.status, "done");
    assert.equal(done.savedId, null);
  });

  it("an unknown job is still 404 not_found", async () => {
    const res = await statusRoute.GET(request("GET", "/api/audit/status?id=nope"));
    assert.equal(res.status, 404);
  });
});

/* ───────────────────────────── no real sites ───────────────────────────── */

// Last, once every crawl above has finished. Not an `after` hook, whose errors don't fail a run.
it("only the two made-up sites were looked up, and the tests answered", () => {
  assert.deepEqual([...new Set(lookups)].sort(), [SAVED_SITE, RUNNING_SITE].sort());
});
