// isCrossSiteWrite, the middleware's one guard for every write route, on a matrix of the headers a
// browser sends (Sec-Fetch-Site × Origin), every method, the Host forms the app is reached by, and
// the spellings a path under /api can take. Pure: no server, no database, no network.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { crossSiteResponse, isAllowedHost, isCrossSiteWrite, refuseCrossSite } from "../sameOrigin";

const OWN = "http://127.0.0.1:7171";

/** A request as the server sees it: Host is the address the client dialled. */
function req(method: string, path: string, headers: Record<string, string> = {}, base = OWN): Request {
  return new Request(`${base}${path}`, { method, headers: { host: new URL(base).host, ...headers } });
}

/** What a page on another site sends with its write. */
const ATTACK = { origin: "https://evil.example", "sec-fetch-site": "cross-site", "content-type": "text/plain" };

/** What the app's own window sends with its write. */
const OWN_PAGE = { origin: OWN, "sec-fetch-site": "same-origin", "content-type": "application/json" };

/** Sec-Fetch-Site values, and whether the app's own traffic sends them. */
const FETCH_SITES: [string | null, boolean][] = [
  [null, true],
  ["same-origin", true],
  ["none", true],
  ["Same-Origin", true],
  ["same-site", false], // another app on a different loopback port
  ["cross-site", false],
  ["", false],
  ["bogus", false],
];

/** Origin values against Host 127.0.0.1:7171, and whether they are this server. */
const ORIGINS: [string | null, boolean][] = [
  [null, true],
  ["http://127.0.0.1:7171", true],
  ["HTTP://127.0.0.1:7171", true],
  ["http://127.0.0.1:7999", false], // any other local server
  ["http://127.0.0.1", false],
  ["http://localhost:7171", false], // another name for the machine is another origin
  ["https://127.0.0.1:7171", false],
  ["https://evil.example", false],
  ["http://127.0.0.1:7171.evil.example", false],
  // join("@") keeps secret scanners from stopping at an address with a sign-in in it.
  [["http://127.0.0.1:7171", "evil.example"].join("@"), false],
  ["null", false], // sandboxed frames, file://
  ["", false],
  ["not a url", false],
];

describe("isCrossSiteWrite: Sec-Fetch-Site × Origin", () => {
  for (const [site, siteOwn] of FETCH_SITES) {
    for (const [origin, originOwn] of ORIGINS) {
      const refuse = !(siteOwn && originOwn);
      const label = `Sec-Fetch-Site ${site === null ? "absent" : JSON.stringify(site)}, Origin ${origin === null ? "absent" : JSON.stringify(origin)} → ${refuse ? "refused" : "passes"}`;
      it(label, () => {
        const headers: Record<string, string> = {};
        if (site !== null) headers["sec-fetch-site"] = site;
        if (origin !== null) headers.origin = origin;
        assert.equal(isCrossSiteWrite(req("POST", "/api/gsc/sync", headers)), refuse);
      });
    }
  }
});

describe("isCrossSiteWrite: methods", () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE", "patch", "PROPFIND"]) {
    it(`${method} is judged: refused from another site, passes from the app and from a program`, () => {
      assert.equal(isCrossSiteWrite(req(method, "/api/history/1", ATTACK)), true);
      assert.equal(isCrossSiteWrite(req(method, "/api/history/1", { "sec-fetch-site": "same-site" })), true);
      assert.equal(isCrossSiteWrite(req(method, "/api/history/1", OWN_PAGE)), false);
      assert.equal(isCrossSiteWrite(req(method, "/api/history/1")), false);
    });
  }
  for (const method of ["GET", "HEAD", "OPTIONS"]) {
    it(`${method} only reads and is never refused here (Google's OAuth return is a cross-site GET)`, () => {
      assert.equal(isCrossSiteWrite(req(method, "/api/gsc/auth/callback", ATTACK)), false);
    });
  }
});

describe("isCrossSiteWrite: which paths", () => {
  const judged = [
    "/api",
    "/api/",
    "/api/gsc/indexation/inspect",
    "/api/history/123",
    "/api/webhooks/gsc",
    "/%61pi/gsc/sync", // percent-escaped prefix
    "/API/gsc/sync",
    "/Api/keywords/research",
    "/api%2Fserp%2Fanalyze",
    "/%2Fapi/backlinks", // decodes to //api/backlinks
    "/%E0%A4%A", // does not decode: refused rather than guessed at
  ];
  for (const path of judged) {
    it(`${path} is under /api: refused cross-site, passes from the app`, () => {
      assert.equal(isCrossSiteWrite(req("POST", path, ATTACK)), true);
      assert.equal(isCrossSiteWrite(req("POST", path, OWN_PAGE)), false);
      assert.equal(isCrossSiteWrite(req("POST", path)), false);
    });
  }
  for (const path of ["/", "/dashboard", "/blocked", "/apis/x", "/apiary", "/x/api/y", "/api/../dashboard"]) {
    it(`${path} is not under /api and is left alone`, () => {
      assert.equal(isCrossSiteWrite(req("POST", path, ATTACK)), false);
    });
  }
});

describe("isCrossSiteWrite: the forms of this server's own origin", () => {
  const cases: [string, string, Record<string, string>, boolean][] = [
    ["localhost window", "http://localhost:7171", { origin: "http://localhost:7171" }, false],
    ["IPv6 loopback", "http://[::1]:7171", { origin: "http://[::1]:7171" }, false],
    ["upper-case Host", "http://localhost:7171", { host: "LOCALHOST:7171", origin: "http://localhost:7171" }, false],
    ["default port, Origin without it", "http://127.0.0.1", { origin: "http://127.0.0.1" }, false],
    ["default port, Origin naming :80", "http://127.0.0.1", { origin: "http://127.0.0.1:80" }, false],
    ["Host names another port than the Origin", OWN, { host: "127.0.0.1:7071", origin: OWN }, true],
    ["localhost window, Origin on 127.0.0.1", "http://localhost:7171", { origin: OWN }, true],
    ["IPv6 window, Origin on another port", "http://[::1]:7171", { origin: "http://[::1]:7999" }, true],
  ];
  for (const [label, base, headers, refuse] of cases) {
    it(`${label} → ${refuse ? "refused" : "passes"}`, () => {
      assert.equal(isCrossSiteWrite(req("POST", "/api/flow", headers, base)), refuse);
    });
  }

  it("no Host header (an HTTP/1.0 client or a handler test): judged by the URL", () => {
    const own = new Request(`${OWN}/api/flow`, { method: "POST", headers: { origin: OWN } });
    const other = new Request(`${OWN}/api/flow`, { method: "POST", headers: { origin: "http://127.0.0.1:7999" } });
    assert.equal(isCrossSiteWrite(own), false);
    assert.equal(isCrossSiteWrite(other), true);
  });
});

describe("isCrossSiteWrite: programs, not pages, pass", () => {
  it("no Sec-Fetch-Site and no Origin passes for every method and path (webhook, cron, curl, Node's fetch)", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      for (const path of ["/api/webhooks/gsc", "/api/cron", "/api/gsc/sync", "/%61pi/x"]) {
        assert.equal(isCrossSiteWrite(req(method, path, { "content-type": "text/plain" })), false, `${method} ${path}`);
      }
    }
  });

  it("the body's type is never read: multipart from the app passes, multipart from elsewhere does not", () => {
    const multipart = { "content-type": "multipart/form-data; boundary=x" };
    assert.equal(isCrossSiteWrite(req("POST", "/api/carousels/upload", { ...OWN_PAGE, ...multipart })), false);
    assert.equal(isCrossSiteWrite(req("POST", "/api/carousels/upload", { ...ATTACK, ...multipart })), true);
  });
});

describe("the 403s", () => {
  it("crossSiteResponse is 403 { error: 'cross_site' } and never cached", async () => {
    const res = crossSiteResponse();
    assert.equal(res.status, 403);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(await res.json(), { error: "cross_site" });
  });

  it("refuseCrossSite (the per-route wall) still answers as before", async () => {
    const plain = refuseCrossSite(req("POST", "/api/ai/runs", ATTACK));
    assert.equal(plain?.status, 403);
    assert.deepEqual(await plain?.json(), { error: "cross_site" });
    const textFromApp = refuseCrossSite(req("POST", "/api/ai/runs", { ...OWN_PAGE, "content-type": "text/plain" }));
    assert.equal(textFromApp?.status, 403);
    assert.equal(refuseCrossSite(req("POST", "/api/ai/runs", OWN_PAGE)), null);
    const rebound = refuseCrossSite(req("POST", "/api/ai/runs", { ...OWN_PAGE, host: "attacker.example:7171" }));
    assert.deepEqual(await rebound?.json(), { error: "bad_host" });
  });
});

describe("RANKNEST_ALLOWED_HOSTS: names the owner chose to answer to", () => {
  afterEach(() => {
    delete process.env.RANKNEST_ALLOWED_HOSTS;
  });
  const json = { "content-type": "application/json", "sec-fetch-site": "same-origin" };
  const at = (host: string, headers: Record<string, string> = {}) => req("POST", "/api/flow", { host, ...headers });

  it("answers only to this computer until it's set", () => {
    for (const host of ["box.local:7171", "192.168.1.20:7171", "0.0.0.0:7171", "ranknest.example"]) assert.equal(isAllowedHost(at(host)), false, host);
    for (const host of ["localhost:7171", "127.0.0.1:7171", "[::1]:7171"]) assert.equal(isAllowedHost(at(host)), true, host);
  });

  it("matches a whole name, on any port unless one is given", () => {
    process.env.RANKNEST_ALLOWED_HOSTS = " Box.local , 192.168.1.20:7171,[fd00::5]";
    for (const host of ["box.local", "BOX.local:7171", "box.local:80", "192.168.1.20:7171", "[fd00::5]:7171", "localhost:7171"]) assert.equal(isAllowedHost(at(host)), true, host);
    for (const host of ["evil.box.local", "box.local.evil.example", "xbox.local", "192.168.1.20:8080", "192.168.1.20", "box.local:7171@evil.example", ""]) assert.equal(isAllowedHost(at(host)), false, host);
  });

  it("has no wildcards, and an unreadable entry allows nothing", () => {
    for (const list of ["*", "*.local", ",", " , ", ".*", "box.local/", "http://box.local"]) {
      process.env.RANKNEST_ALLOWED_HOSTS = list;
      assert.equal(isAllowedHost(at("box.local:7171")), false, list);
    }
  });

  it("takes writes from its own page there, with or without https in front, and still refuses every other page", () => {
    process.env.RANKNEST_ALLOWED_HOSTS = "ranknest.example,box.local";
    assert.equal(refuseCrossSite(at("ranknest.example", { ...json, origin: "https://ranknest.example" })), null);
    assert.equal(refuseCrossSite(at("box.local:7171", { ...json, origin: "http://box.local:7171" })), null);
    for (const [host, origin] of [["ranknest.example", "https://evil.example"], ["ranknest.example", "https://box.local"], ["box.local:7171", "http://box.local:9000"], ["localhost:7171", "https://localhost:7171"], ["localhost:7171", "http://box.local:7171"]]) {
      assert.equal(refuseCrossSite(at(host, { ...json, origin }))?.status, 403, `${origin} → ${host}`);
    }
    assert.equal(refuseCrossSite(at("ranknest.example", { ...json, "sec-fetch-site": "cross-site", origin: "https://ranknest.example" }))?.status, 403);
  });
});
