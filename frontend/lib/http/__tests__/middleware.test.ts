// middleware.ts's cross-site write guard, and a sample of the write and spend routes that never
// called refuseCrossSite (URL Inspection, Search Console sync, keyword research, SERP and backlink
// analysis, history delete, the carousel upload, the inbound webhook), driven the way the server
// drives them: the middleware first, the route handler only when the middleware lets it through.
//
// A REAL PGlite in a scratch data folder; fetch is a stub that refuses every call and counts them,
// so a request that got through to Google, DataForSEO or an AI provider would fail the test rather
// than spend anything. Nothing touches the user's data folder or a running app.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, afterEach, describe, it } from "node:test";
import { NextRequest } from "next/server";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-http-"));
process.env.SEOFY_DATA_DIR = scratch;
for (const key of ["RANKNEST_ALLOWED_HOSTS", "WEBHOOK_SECRET", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"]) {
  delete process.env[key];
}

/** Every outbound call any code under test makes; answered by `answer`, refused by default. */
const network: string[] = [];
let answer: ((url: string) => Response | null) | null = null;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  network.push(url);
  const res = answer?.(url);
  if (res) return res;
  throw new Error(`network is off in these tests (${url})`);
}) as typeof fetch;

const { middleware, config } = await import("../../../middleware");
const { unstable_doesMiddlewareMatch } = await import("next/experimental/testing/server");
const { pg } = await import("@/lib/db/pg");
const { saveHistory, getHistoryEntry } = await import("@/lib/history/store");
const { carouselFilesDir } = await import("@/lib/carousels/files");
const inspectRoute = await import("../../../app/api/gsc/indexation/inspect/route");
const syncRoute = await import("../../../app/api/gsc/sync/route");
const keywordsRoute = await import("../../../app/api/keywords/research/route");
const serpRoute = await import("../../../app/api/serp/analyze/route");
const backlinksRoute = await import("../../../app/api/backlinks/analyze/route");
const historyItemRoute = await import("../../../app/api/history/[id]/route");
const carouselUploadRoute = await import("../../../app/api/carousels/upload/route");
const webhookRoute = await import("../../../app/api/webhooks/gsc/route");

after(async () => {
  globalThis.fetch = realFetch;
  const db = (await pg().catch(() => null)) as { end(): Promise<void> } | null;
  await db?.end().catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true });
});

afterEach(() => {
  answer = null;
});

const ORIGIN = "http://127.0.0.1:7171";

type Body = { json?: unknown; raw?: string; form?: FormData };

function request(method: string, url: string, headers: Record<string, string>, body: Body = {}): NextRequest {
  const init: { method: string; headers: Record<string, string>; body?: BodyInit } = { method, headers: { host: "127.0.0.1:7171", ...headers } };
  if (body.form) init.body = body.form;
  else if (body.raw !== undefined) init.body = body.raw;
  else if (body.json !== undefined) init.body = JSON.stringify(body.json);
  return new NextRequest(`${ORIGIN}${url}`, init);
}

/** The browser headers each kind of caller sends. */
const CALLERS = {
  /** A page on any web site, with the no-preflight body type a no-cors fetch or a form can send. */
  otherSite: { origin: "https://evil.example", "sec-fetch-site": "cross-site", "content-type": "text/plain" },
  /** Another app on this machine: same-site, because loopback ignores the port. */
  otherLocalApp: { origin: "http://127.0.0.1:7999", "sec-fetch-site": "same-site", "content-type": "text/plain" },
  /** A browser too old for Sec-Fetch-Site, on another site. */
  oldBrowser: { origin: "https://evil.example", "content-type": "text/plain" },
  /** A sandboxed frame or a file:// page. */
  opaque: { origin: "null", "sec-fetch-site": "cross-site", "content-type": "text/plain" },
  /** The app's own window. */
  app: { origin: ORIGIN, "sec-fetch-site": "same-origin", "content-type": "application/json" },
  /** A program: the webhook sender, a scheduler, curl, Node's fetch. No browser headers at all. */
  program: { "content-type": "application/json" },
} satisfies Record<string, Record<string, string>>;

const REFUSED_CALLERS = ["otherSite", "otherLocalApp", "oldBrowser", "opaque"] as const;

const passed = (res: Response) => res.headers.get("x-middleware-next") === "1";

/** What the server does: the middleware, then the route only when the middleware lets it through. */
async function serve(req: NextRequest, handler: (r: NextRequest) => Promise<Response>): Promise<{ reached: boolean; res: Response }> {
  const gate = await middleware(req);
  if (!passed(gate)) return { reached: false, res: gate };
  return { reached: true, res: await handler(req) };
}

async function assertRefused(res: Response): Promise<void> {
  assert.equal(res.status, 403);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { error: "cross_site" });
}

describe("the matcher sends every write route through the guard", () => {
  const matches = (url: string) => unstable_doesMiddlewareMatch({ config, url });
  it("the formerly open routes are matched", () => {
    for (const p of [
      "/api/gsc/indexation/inspect",
      "/api/gsc/sync",
      "/api/keywords/research",
      "/api/serp/analyze",
      "/api/backlinks/analyze",
      "/api/history/abc",
      "/api/carousels/upload",
      "/api/webhooks/gsc",
      "/api/x/publish",
    ]) {
      assert.equal(matches(p), true, p);
    }
  });
  it("/api/backup/upload stays outside on purpose (the 10 MB body copy); it checks for itself", () => {
    assert.equal(matches("/api/backup/upload"), false);
  });
});

describe("middleware: the write guard", () => {
  it("refuses a cross-site write with 403 cross_site and lets the app's own and a program's through", async () => {
    for (const caller of REFUSED_CALLERS) {
      await assertRefused(await middleware(request("POST", "/api/gsc/sync", CALLERS[caller], { raw: "{}" })));
    }
    assert.ok(passed(await middleware(request("POST", "/api/gsc/sync", CALLERS.app, { raw: "{}" }))));
    assert.ok(passed(await middleware(request("POST", "/api/gsc/sync", CALLERS.program, { raw: "{}" }))));
  });

  it("leaves reads alone: a cross-site GET (Google's OAuth return) is not the guard's to refuse", async () => {
    assert.ok(passed(await middleware(request("GET", "/api/gsc/auth/callback?code=x", { origin: "https://accounts.google.com", "sec-fetch-site": "cross-site" }))));
  });

  it("the Host check still comes first: a rebound page gets bad_host, not cross_site", async () => {
    const res = await middleware(request("POST", "/api/gsc/sync", { ...CALLERS.otherSite, host: "attacker.example:7171" }, { raw: "{}" }));
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: "bad_host" });
  });

  it("asks nobody anything: no request leaves for a refused write or for the app's own", async () => {
    const before = network.length;
    for (const caller of REFUSED_CALLERS) {
      await assertRefused(await middleware(request("POST", "/api/keywords/research", CALLERS[caller], { raw: "{}" })));
    }
    assert.ok(passed(await middleware(request("POST", "/api/keywords/research", CALLERS.app, { raw: "{}" }))));
    assert.equal(network.length, before);
  });
});

/**
 * The sample of formerly open routes. `pass` is what the route answers once the middleware lets
 * the app's own request through; the bodies are chosen so the route stops at its own validation
 * or at "no property" in the empty scratch folder, never at a paid call.
 */
const ROUTES: {
  name: string;
  method: string;
  url: string;
  body: Body;
  call: (r: NextRequest) => Promise<Response>;
  pass: { status: number; error: string };
}[] = [
  { name: "URL Inspection (quota)", method: "POST", url: "/api/gsc/indexation/inspect", body: { json: {} }, call: (r) => inspectRoute.POST(r), pass: { status: 400, error: "no_property" } },
  { name: "Search Console sync", method: "POST", url: "/api/gsc/sync", body: { json: {} }, call: (r) => syncRoute.POST(r), pass: { status: 400, error: "no_property" } },
  { name: "keyword research (credits)", method: "POST", url: "/api/keywords/research", body: { json: {} }, call: (r) => keywordsRoute.POST(r), pass: { status: 400, error: "empty_seed" } },
  { name: "SERP analysis (AI)", method: "POST", url: "/api/serp/analyze", body: { json: {} }, call: (r) => serpRoute.POST(r), pass: { status: 400, error: "invalid_report" } },
  { name: "backlink analysis (AI)", method: "POST", url: "/api/backlinks/analyze", body: { json: {} }, call: (r) => backlinksRoute.POST(r), pass: { status: 400, error: "invalid_overview" } },
];

describe("formerly open write and spend routes, behind the middleware", () => {
  for (const route of ROUTES) {
    it(`${route.method} ${route.url} — ${route.name}: other sites refused before the route runs; the app and programs reach it`, async () => {
      const before = network.length;
      for (const caller of REFUSED_CALLERS) {
        const { reached, res } = await serve(request(route.method, route.url, CALLERS[caller], route.body), route.call);
        assert.equal(reached, false, `${caller} must not reach the route`);
        await assertRefused(res);
      }
      for (const caller of ["app", "program"] as const) {
        const { reached, res } = await serve(request(route.method, route.url, CALLERS[caller], route.body), route.call);
        assert.equal(reached, true, `${caller} must reach the route`);
        assert.equal(res.status, route.pass.status);
        assert.equal((await res.json()).error, route.pass.error);
      }
      assert.deepEqual(network.slice(before), [], "nothing reached the network");
    });
  }

  it("DELETE /api/history/[id]: another site cannot delete a saved report; the app can", async () => {
    const id = await saveHistory({ tool: "keyword", query: "guard test", title: "guard test", subtitle: "", data: { rows: [] }, scope: "" });
    assert.ok(await getHistoryEntry(id), "saved");
    const params = { params: Promise.resolve({ id }) };
    const call = (r: NextRequest) => historyItemRoute.DELETE(r, params);
    for (const caller of REFUSED_CALLERS) {
      const { reached, res } = await serve(request("DELETE", `/api/history/${id}`, CALLERS[caller]), call);
      assert.equal(reached, false);
      await assertRefused(res);
    }
    assert.ok(await getHistoryEntry(id), "still there after every refused delete");
    const { reached, res } = await serve(request("DELETE", `/api/history/${id}`, CALLERS.app), call);
    assert.equal(reached, true);
    assert.equal(res.status, 200);
    assert.equal(await getHistoryEntry(id), null, "the app's own delete went through");
  });

  it("POST /api/carousels/upload: the app's multipart upload passes (no JSON rule here); another site's writes no file", async () => {
    const files = () => {
      try {
        return readdirSync(carouselFilesDir()).length;
      } catch {
        return 0;
      }
    };
    const form = () => {
      const f = new FormData();
      f.set("file", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "slide.png", { type: "image/png" }));
      return f;
    };
    const call = (r: NextRequest) => carouselUploadRoute.POST(r);
    const multipart = (h: Record<string, string>) => {
      const { "content-type": _drop, ...rest } = h; // FormData sets its own multipart type
      return rest;
    };
    for (const caller of REFUSED_CALLERS) {
      const { reached, res } = await serve(request("POST", "/api/carousels/upload", multipart(CALLERS[caller]), { form: form() }), call);
      assert.equal(reached, false);
      await assertRefused(res);
    }
    assert.equal(files(), 0, "no file from a refused upload");
    const { reached, res } = await serve(request("POST", "/api/carousels/upload", multipart(CALLERS.app), { form: form() }), call);
    assert.equal(reached, true);
    assert.equal(res.status, 200);
    assert.match((await res.json()).url, /^\/api\/carousels\/file\?name=[0-9a-f-]+\.png$/);
    assert.equal(files(), 1);
  });

  it("POST /api/webhooks/gsc: the inbound webhook (a program, no browser headers) still reaches the route; a page cannot", async () => {
    const call = (r: NextRequest) => webhookRoute.POST(r);
    const ok = await serve(request("POST", "/api/webhooks/gsc", CALLERS.program, { json: {} }), call);
    assert.equal(ok.reached, true);
    assert.equal(ok.res.status, 400);
    assert.equal((await ok.res.json()).error, "no_property"); // no property in the scratch folder
    for (const caller of REFUSED_CALLERS) {
      const { reached, res } = await serve(request("POST", "/api/webhooks/gsc", CALLERS[caller], { raw: "{}" }), call);
      assert.equal(reached, false);
      await assertRefused(res);
    }
  });
});
