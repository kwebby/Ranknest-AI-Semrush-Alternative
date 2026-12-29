// The middleware's guard for the GETs that spend: /api/cron, the paid trend and preview searches,
// and any /api read told to skip its cache (`force`, `refresh`). The write guard lets every GET by,
// so before this a page on another site could run the cron job with an <img>. isSpendingRead and
// isCrossSiteRequest on their own, then middleware() the way the server drives it, then the cron
// route behind it with CRON_SECRET set so the route stops at its own secret check before any work.
// A program (no browser headers: curl, a scheduler — and the server's own crawlers, which a crawled
// page or sitemap can aim at this server) reaches a read that spends only with a secret: the
// shell's per-launch SEOFY_INTERNAL_TOKEN or CRON_SECRET.
//
// No database and no network: fetch is swapped for a counting stub only in the one test that sets
// CRON_SECRET, and put back after it.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NextRequest } from "next/server";
import { middleware } from "../../../middleware";
import { INTERNAL_TOKEN_HEADER, isCrossSiteRequest, isCrossSiteWrite, isSpendingRead, isUnvouchedProgram } from "../sameOrigin";

const cronRoute = await import("../../../app/api/cron/route");

const ORIGIN = "http://127.0.0.1:7171";

function request(method: string, url: string, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(`${ORIGIN}${url}`, { method, headers: { host: "127.0.0.1:7171", ...headers } });
}

/** The browser headers each kind of caller sends with a GET. */
const CALLERS = {
  /** An <img> or a no-cors fetch on any web site. */
  otherSite: { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
  /** The same from a link or an <img>, which send no Origin on a GET. */
  otherSiteNoOrigin: { "sec-fetch-site": "cross-site" },
  /** Another app on this machine: same-site, because loopback ignores the port. */
  otherLocalApp: { "sec-fetch-site": "same-site" },
  /** A browser too old for Sec-Fetch-Site, fetching from another site. */
  oldBrowser: { origin: "https://evil.example" },
  /** A sandboxed frame or a file:// page. */
  opaque: { origin: "null", "sec-fetch-site": "cross-site" },
  /** The app's own window: a same-origin GET carries no Origin. */
  app: { "sec-fetch-site": "same-origin" },
  /** The app's own window, from a browser that sends Origin anyway. */
  appWithOrigin: { origin: ORIGIN, "sec-fetch-site": "same-origin" },
  /** An address the user typed, a bookmark, or the copied cron URL pasted into a tab. */
  typed: { "sec-fetch-site": "none" },
  /** A scheduler, curl, Node's fetch: no browser headers at all. */
  program: {},
} satisfies Record<string, Record<string, string>>;

const REFUSED = ["otherSite", "otherSiteNoOrigin", "otherLocalApp", "oldBrowser", "opaque"] as const;
/** Not another page, as isCrossSiteRequest judges it. */
const ALLOWED = ["app", "appWithOrigin", "typed", "program"] as const;
/** Who reaches a read that spends with nothing more: the app's own pages and an address the user typed. */
const BROWSERS = ["app", "appWithOrigin", "typed"] as const;

/** Run `fn` with these env values (undefined = unset), and put the old ones back after. */
async function withEnv(values: Record<string, string | undefined>, fn: () => Promise<void> | void): Promise<void> {
  const before = Object.fromEntries(Object.keys(values).map((k) => [k, process.env[k]]));
  const set = (vals: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(vals)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  set(values);
  try {
    await fn();
  } finally {
    set(before);
  }
}

async function assertSecretRequired(res: Response, what: string): Promise<void> {
  assert.equal(res.status, 403, what);
  assert.equal(res.headers.get("cache-control"), "no-store", what);
  assert.deepEqual(await res.json(), { error: "secret_required" }, what);
}

const passed = (res: Response) => res.headers.get("x-middleware-next") === "1";

async function assertRefused(res: Response, what: string): Promise<void> {
  assert.equal(res.status, 403, what);
  assert.equal(res.headers.get("cache-control"), "no-store", what);
  assert.deepEqual(await res.json(), { error: "cross_site" }, what);
}

describe("isCrossSiteRequest: the write guard's header test, for any method", () => {
  for (const method of ["GET", "HEAD", "OPTIONS", "POST"]) {
    it(`${method}: refused from another page, passes from the app, a typed address and a program`, () => {
      for (const caller of REFUSED) assert.equal(isCrossSiteRequest(request(method, "/api/cron", CALLERS[caller])), true, caller);
      for (const caller of ALLOWED) assert.equal(isCrossSiteRequest(request(method, "/api/cron", CALLERS[caller])), false, caller);
    });
  }

  it("Origin is judged against the address the request was sent to, port included", () => {
    assert.equal(isCrossSiteRequest(request("GET", "/api/cron", { origin: "http://127.0.0.1:7999" })), true);
    assert.equal(isCrossSiteRequest(request("GET", "/api/cron", { origin: "http://localhost:7171" })), true);
    const localhostWindow = new NextRequest("http://localhost:7171/api/cron", { headers: { host: "localhost:7171", origin: "http://localhost:7171" } });
    assert.equal(isCrossSiteRequest(localhostWindow), false);
  });

  it("isCrossSiteWrite still lets every read by, so Google's OAuth return is untouched", () => {
    assert.equal(isCrossSiteWrite(request("GET", "/api/cron", CALLERS.otherSite)), false);
    assert.equal(isCrossSiteWrite(request("POST", "/api/cron", CALLERS.otherSite)), true);
  });
});

describe("isSpendingRead: which reads spend", () => {
  const spending = [
    "/api/cron",
    "/api/cron?kb=only",
    "/api/cron/", // Next 308s this to /api/cron; judged the same either way
    "/API/cron",
    "/%61pi/cron", // percent-escaped prefix
    "/api%2Fcron",
    "//api//cron",
    "/api/trends?q=seo+tools", // DataForSEO Google Trends explore
    "/api/trends",
    "/api/trends/x?q=seo", // the X data provider
    "/api/trends/x/trends?country=US",
    "/api/trends/youtube?q=seo", // YouTube Data API quota
    "/api/trends/youtube/categories?country=US",
    "/api/x/preview?handle=someone", // the X data provider
    "/api/x/provider-status?again=1",
    "/api/thumbs/discover?q=seo", // DataForSEO YouTube search
    "/api/gsc/metrics?property=sc-domain%3Akelmio.example&force=1", // the dashboard's Refresh: a full resync
    "/api/gsc/metrics?force=0", // any value: the guard does not second-guess the route
    "/api/gsc/metrics?%66orce=1", // an escaped name is still `force` to the route
    "/api/gsc/indexation?property=x&force=1", // URL Inspection's daily quota
    "/api/gsc/reports?property=x&type=queries&force=1",
    "/api/gsc/analytics?property=x&range=28d&force=1",
    "/api/overview?property=x&force=1",
    "/api/ga/report?property=x&force=1",
    "/api/settings/models?provider=openai&refresh=1",
    "/api/backup/drive?refresh=1",
    "/%E0%A4%A", // does not decode: counted rather than guessed at
  ];
  for (const url of spending) {
    it(`${url} spends`, () => {
      assert.equal(isSpendingRead(request("GET", url)), true);
    });
  }

  const free = [
    "/api/gsc/metrics?property=x", // the cached headline block
    "/api/gsc/auth/callback?code=abc&state=xyz", // Google's OAuth return, a cross-site GET by nature
    "/api/gsc/auth/status",
    "/api/diagnostics",
    "/api/carousels/img?name=a.png",
    "/api/cronjobs", // a sibling name is not the cron route
    "/api/trendsetter",
    "/api/x/previews",
    "/api/gsc/metrics?forced=1",
    "/api/gsc/metrics?Force=1", // the route reads `force` exactly, so this resyncs nothing
    "/dashboard?refresh=1", // a page, not /api
    "/",
  ];
  for (const url of free) {
    it(`${url} does not`, () => {
      assert.equal(isSpendingRead(request("GET", url)), false);
    });
  }
});

describe("middleware: cross-site reads that spend", () => {
  const targets: [string, string][] = [
    ["GET", "/api/cron"],
    ["HEAD", "/api/cron"], // Next answers HEAD with the GET handler
    ["GET", "/api/cron?kb=only"],
    ["GET", "/api/gsc/metrics?property=x&force=1"],
    ["GET", "/api/gsc/indexation?property=x&force=1"],
    ["GET", "/api/trends?q=seo"],
    ["GET", "/api/trends/x?q=seo"],
    ["GET", "/api/x/preview?handle=someone"],
    ["GET", "/api/thumbs/discover?q=seo"],
  ];
  for (const [method, url] of targets) {
    it(`${method} ${url}: refused from another page with 403 cross_site; the app and a typed address pass; a program needs a secret`, async () => {
      for (const caller of REFUSED) await assertRefused(await middleware(request(method, url, CALLERS[caller])), caller);
      for (const caller of BROWSERS) assert.ok(passed(await middleware(request(method, url, CALLERS[caller]))), caller);
      await withEnv({ SEOFY_INTERNAL_TOKEN: "launch-token-0123456789", CRON_SECRET: undefined }, async () => {
        await assertSecretRequired(await middleware(request(method, url, CALLERS.program)), "a program with no secret");
        assert.ok(passed(await middleware(request(method, url, { [INTERNAL_TOKEN_HEADER]: "launch-token-0123456789" }))), "the launcher's token");
      });
    });
  }

  it("reads that do not spend are left alone, the OAuth return above all", async () => {
    for (const url of ["/api/gsc/auth/callback?code=abc&state=xyz", "/api/gsc/metrics?property=x", "/api/diagnostics", "/api/gsc/auth/status"]) {
      assert.ok(passed(await middleware(request("GET", url, { origin: "https://accounts.google.com", "sec-fetch-site": "cross-site" }))), url);
    }
  });

  it("the Host check still comes first: a rebound page gets bad_host, not cross_site", async () => {
    const res = await middleware(request("GET", "/api/cron", { ...CALLERS.otherSite, host: "attacker.example:7171" }));
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: "bad_host" });
  });
});

describe("GET /api/cron behind the middleware", () => {
  it("another page never reaches the job; the app, a typed address and a scheduler reach the route", async () => {
    const before = process.env.CRON_SECRET;
    // The route's own gate, so a request that gets through stops there (401) before any work.
    process.env.CRON_SECRET = "spending-reads-test";
    try {
      for (const method of ["GET", "POST"] as const) {
        for (const caller of REFUSED) {
          const req = request(method, "/api/cron", CALLERS[caller]);
          const gate = await middleware(req);
          assert.equal(passed(gate), false, `${method} ${caller} must not reach the route`);
          await assertRefused(gate, `${method} ${caller}`);
        }
        for (const caller of BROWSERS) {
          const req = request(method, "/api/cron", CALLERS[caller]);
          assert.ok(passed(await middleware(req)), `${method} ${caller} must reach the route`);
          const res = await cronRoute[method](req);
          assert.equal(res.status, 401, `${method} ${caller}`);
          assert.deepEqual(await res.json(), { error: "unauthorized" });
        }
        // A program with no secret (curl, or one of this server's crawlers aimed back at it) stops
        // at the middleware; with a wrong one too.
        await assertSecretRequired(await middleware(request(method, "/api/cron", CALLERS.program)), `${method} program`);
        await assertSecretRequired(await middleware(request(method, "/api/cron", { authorization: "Bearer wrong" })), `${method} wrong secret`);
      }
    } finally {
      if (before === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = before;
    }
  });
});

describe("a program and the reads that spend: a secret, or nothing", () => {
  const TOKEN = "f".repeat(64);

  it("no browser headers and no secret is unvouched; a browser header of any kind is judged elsewhere", async () => {
    await withEnv({ SEOFY_INTERNAL_TOKEN: TOKEN, CRON_SECRET: undefined }, () => {
      assert.equal(isUnvouchedProgram(request("GET", "/api/cron", CALLERS.program)), true);
      for (const caller of [...REFUSED, ...BROWSERS]) assert.equal(isUnvouchedProgram(request("GET", "/api/cron", CALLERS[caller])), false, caller);
    });
  });

  it("the launcher's per-launch token vouches; a wrong, short or empty one does not, and neither does a token when none is set", async () => {
    await withEnv({ SEOFY_INTERNAL_TOKEN: TOKEN, CRON_SECRET: undefined }, async () => {
      assert.ok(passed(await middleware(request("GET", "/api/cron", { [INTERNAL_TOKEN_HEADER]: TOKEN }))));
      assert.ok(passed(await middleware(request("GET", "/api/trends?q=seo", { [INTERNAL_TOKEN_HEADER]: TOKEN }))));
      for (const wrong of ["f".repeat(63), `${"f".repeat(63)}e`, "", "Bearer " + TOKEN]) {
        await assertSecretRequired(await middleware(request("GET", "/api/cron", { [INTERNAL_TOKEN_HEADER]: wrong })), JSON.stringify(wrong));
      }
      // The token is not CRON_SECRET's Bearer form, nor a ?secret=.
      await assertSecretRequired(await middleware(request("GET", "/api/cron", { authorization: `Bearer ${TOKEN}` })), "token as Bearer");
      await assertSecretRequired(await middleware(request("GET", `/api/cron?secret=${TOKEN}`)), "token as ?secret=");
    });
    await withEnv({ SEOFY_INTERNAL_TOKEN: undefined, CRON_SECRET: undefined }, async () => {
      // Nothing set (next dev, the web build): there is no secret to present, so a program is refused.
      await assertSecretRequired(await middleware(request("GET", "/api/cron", { [INTERNAL_TOKEN_HEADER]: "" })), "empty token, none set");
      await assertSecretRequired(await middleware(request("GET", "/api/cron", { [INTERNAL_TOKEN_HEADER]: "undefined" })), "the word undefined");
    });
  });

  it("CRON_SECRET vouches in the cron route's own forms, Bearer and ?secret=, and the route then runs its own check", async () => {
    await withEnv({ SEOFY_INTERNAL_TOKEN: undefined, CRON_SECRET: "member-scheduler-secret" }, async () => {
      assert.ok(passed(await middleware(request("GET", "/api/cron", { authorization: "Bearer member-scheduler-secret" }))));
      assert.ok(passed(await middleware(request("GET", "/api/cron?secret=member-scheduler-secret"))));
      await assertSecretRequired(await middleware(request("GET", "/api/cron?secret=member-scheduler-secre")), "one character short");
      await assertSecretRequired(await middleware(request("GET", "/api/cron", { authorization: "Bearer member-scheduler-secretX" })), "one character long");
      // The launcher's token gets past the middleware, but the cron route still wants CRON_SECRET.
      process.env.SEOFY_INTERNAL_TOKEN = TOKEN;
      const req = request("GET", "/api/cron", { [INTERNAL_TOKEN_HEADER]: TOKEN });
      assert.ok(passed(await middleware(req)));
      assert.equal((await cronRoute.GET(req)).status, 401);
    });
  });

  it("only reads that spend ask for it: a program's free read, and its writes, pass as before", async () => {
    await withEnv({ SEOFY_INTERNAL_TOKEN: TOKEN, CRON_SECRET: undefined }, async () => {
      for (const url of ["/api/gsc/metrics?property=x", "/api/diagnostics", "/api/gsc/auth/callback?code=a&state=b", "/api/cronjobs"]) {
        assert.ok(passed(await middleware(request("GET", url, CALLERS.program))), url);
      }
      assert.ok(passed(await middleware(request("POST", "/api/webhooks/gsc", { ...CALLERS.program, "content-type": "application/json" }))));
    });
  });

  it("what Node's fetch sends (the server's own crawler, aimed at itself) is a program with no secret", async () => {
    // undici adds sec-fetch-mode, accept, accept-language and user-agent — never Sec-Fetch-Site or Origin.
    const nodeFetch = { "sec-fetch-mode": "cors", accept: "*/*", "accept-language": "*", "user-agent": "node", "accept-encoding": "gzip, deflate" };
    await withEnv({ SEOFY_INTERNAL_TOKEN: TOKEN, CRON_SECRET: undefined }, async () => {
      for (const url of ["/api/cron", "/api/cron?kb=only", "/api/trends/x?q=a", "/api/gsc/indexation?property=x&force=1"]) {
        await assertSecretRequired(await middleware(request("GET", url, nodeFetch)), url);
      }
    });
  });
});
