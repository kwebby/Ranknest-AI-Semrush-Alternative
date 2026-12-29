// Every Brand Voice route does its work for the site the request names, or for none.
//
// They used to pick the account's FIRST site when it didn't have the one named, so clearing a
// disconnected site's Brand Voice deleted the first site's. Here each route is asked for each kind of
// site. The stores throw if any other site is touched (fakes/ledger.ts).
//
// Names: "refuses | …" must FAIL with the old fallback, and "keeps | …" must pass with it too
// (old-fallback.test.ts checks both).
import assert from "node:assert/strict";
import { after, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { PROPERTY_LIST_CACHE_KEY, writeTokens } from "@/lib/gsc/store";
import { ledger } from "./fakes/ledger";
import * as brand from "../route";
import * as build from "../build/route";
import * as download from "../download/route";
import * as formats from "../formats/route";
import * as lint from "../lint/route";
import * as update from "../update/route";

process.env.GOOGLE_CLIENT_ID = "test-client";
process.env.GOOGLE_CLIENT_SECRET = "test-secret";

/** The account's first site: the one the old fallback picked. */
const FIRST = "sc-domain:first.example";
const MINE = "https://shop.example.com/Blog/";
const OTHER_ACCOUNT = "sc-domain:other-account.example";

/* ───────────────────────────── a pretend Google ───────────────────────────── */

type Site = { siteUrl: string; permissionLevel: string };
const owned = (...sites: string[]): Site[] => sites.map((siteUrl) => ({ siteUrl, permissionLevel: "siteOwner" }));
/** What each sign-in's site list is, by its token. "fails": Google can't be reached. */
const google = new Map<string, Site[] | "fails">();

const realFetch = globalThis.fetch;
const realError = console.error;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.endsWith("/webmasters/v3/sites")) throw new Error(`unexpected request: ${url}`);
  const token = new Headers(init?.headers).get("authorization")?.replace("Bearer ", "") ?? "";
  const sites = google.get(token);
  if (!sites || sites === "fails") return new Response("down", { status: 503 });
  return Response.json({ siteEntry: sites });
}) as typeof fetch;
console.error = () => {};
after(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});

const holder = globalThis as unknown as Record<string, unknown>;
/** As after the minute the site list is remembered for. */
const aMinuteLater = () => {
  holder[PROPERTY_LIST_CACHE_KEY] = null;
};
const signIn = async (account: string, sites: Site[] | "fails") => {
  google.set(account, sites);
  await writeTokens({ access_token: account, refresh_token: "r", expiry: Date.now() + 3_600_000 });
};

beforeEach(async () => {
  google.clear();
  aMinuteLater();
  await signIn("account-a", owned(FIRST, MINE));
  ledger.allowed = null;
  ledger.touched = [];
});

/* ───────────────────────────── the routes ───────────────────────────── */

const at = (path: string, site: unknown) => `http://localhost:7171${path}${site === undefined ? "" : `?property=${encodeURIComponent(String(site))}`}`;
const ask = (path: string, site: unknown, method = "GET") => new NextRequest(at(path, site), { method });
const send = (path: string, body: Record<string, unknown>) =>
  new NextRequest(`http://localhost:7171${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

interface Route {
  name: string;
  /** The site goes in JSON, so it can also be something that isn't text. */
  json: boolean;
  /** It deletes, saves, builds or spends, so a site has to be named. */
  changes: boolean;
  call: (site: unknown) => Promise<Response>;
  /** What it touches for the site it's asked for. */
  touches: string[];
}

const ROUTES: Route[] = [
  { name: "GET /api/brand", json: false, changes: false, call: (p) => brand.GET(ask("/api/brand", p)), touches: ["getBrain"] },
  { name: "DELETE /api/brand", json: false, changes: true, call: (p) => brand.DELETE(ask("/api/brand", p, "DELETE")), touches: ["deleteBrain", "forgetBrandVoice"] },
  { name: "POST /api/brand/update", json: true, changes: true, call: (property) => update.POST(send("/api/brand/update", { property, applyVoice: false })), touches: ["updateBrain", "recordBrandVoice"] },
  { name: "POST /api/brand/build", json: true, changes: true, call: (property) => build.POST(send("/api/brand/build", { property })), touches: ["startBrandBuild"] },
  { name: "GET /api/brand/formats", json: false, changes: false, call: (p) => formats.GET(ask("/api/brand/formats", p)), touches: ["getFormats"] },
  { name: "POST /api/brand/formats", json: true, changes: true, call: (property) => formats.POST(send("/api/brand/formats", { property, formats: [] })), touches: ["saveFormats"] },
  { name: "GET /api/brand/download", json: false, changes: false, call: (p) => download.GET(ask("/api/brand/download", p)), touches: ["getBrain", "buildBrandZip"] },
  { name: "POST /api/brand/lint", json: true, changes: false, call: (property) => lint.POST(send("/api/brand/lint", { property, text: "We said only-in-this-brand." })), touches: ["getBrain"] },
];
const LINT = "POST /api/brand/lint";

async function refused(route: Route, site: unknown, status: number, error: string) {
  const res = await route.call(site);
  assert.equal(res.status, status);
  assert.equal(((await res.json()) as { error?: string }).error, error);
  assert.deepEqual(ledger.touched, [], "nothing was touched");
}

async function worked(route: Route, asked: unknown, site: string) {
  ledger.allowed = site;
  const res = await route.call(asked);
  assert.equal(res.status, 200);
  assert.deepEqual(ledger.touched, route.touches.map((what) => `${what} ${site}`));
}

for (const route of ROUTES) {
  describe(route.name, () => {
    const name = (what: string) => `${what.split(" ")[0]} | ${route.name} | ${what.slice(what.indexOf(" ") + 1)}`;

    it(name("keeps working for a known site, and touches only that one"), () => worked(route, MINE, MINE));

    it(name("refuses a site the account has never had"), () => refused(route, "sc-domain:stranger.example", 404, "unknown_property"));

    for (const [what, site] of [
      ["different capitals in the host", "https://Shop.Example.com/Blog/"],
      ["different capitals in the path", "https://shop.example.com/blog/"],
      ["different capitals in the kind of property", "HTTPS://shop.example.com/Blog/"],
      ["a missing slash", "https://shop.example.com/Blog"],
      ["a space around it", ` ${MINE} `],
      ["only its host", "shop.example.com"],
      ["two sites in one", `${MINE},${FIRST}`],
    ] as const) {
      it(name(`refuses a site written with ${what}`), () => refused(route, site, 404, "unknown_property"));
    }

    if (route.json) {
      for (const bad of [7, true, {}, [MINE], { siteUrl: MINE }]) {
        it(name(`refuses ${JSON.stringify(bad)}, which can't be a site`), () => refused(route, bad, 404, "unknown_property"));
      }
    }

    it(name("refuses a site the account lost access to"), async () => {
      ledger.allowed = MINE;
      await route.call(MINE);
      ledger.allowed = null;
      ledger.touched = [];
      google.set("account-a", owned(FIRST));
      aMinuteLater();
      await refused(route, MINE, 404, "unknown_property");
    });

    it(name("refuses a site the account can no longer verify"), async () => {
      google.set("account-a", [...owned(FIRST), { siteUrl: MINE, permissionLevel: "siteUnverifiedUser" }]);
      aMinuteLater();
      await refused(route, MINE, 404, "unknown_property");
    });

    it(name("refuses the last account's site straight after signing in with another"), async () => {
      ledger.allowed = MINE;
      await route.call(MINE);
      ledger.allowed = null;
      ledger.touched = [];
      // No waiting: saving the new sign-in drops the remembered list (lib/gsc/store).
      await signIn("account-b", owned(OTHER_ACCOUNT));
      await refused(route, MINE, 404, "unknown_property");
    });

    it(name("keeps refusing every named site when the account has none"), async () => {
      google.set("account-a", []);
      aMinuteLater();
      await refused(route, MINE, 404, "unknown_property");
    });

    it(name("keeps doing nothing when the account's sites can't be checked"), async () => {
      // A sign-in that has ended and can't be renewed: the pretend Google answers nothing else.
      await writeTokens({ access_token: "old", refresh_token: "r", expiry: 0 });
      await refused(route, MINE, 503, "sites_unavailable");
    });

    it(name("keeps working offline for a saved site, and touches only that one"), async () => {
      ledger.allowed = MINE;
      await route.call(MINE);
      ledger.touched = [];
      google.set("account-a", "fails");
      aMinuteLater();
      await worked(route, MINE, MINE);
    });

    for (const [what, site] of [["no site", undefined], ["an empty site", ""], ["a blank site", "  "]] as const) {
      if (route.changes) {
        it(name(`refuses ${what}`), () => refused(route, site, 400, "no_property"));
      } else if (route.name === LINT) {
        it(name(`keeps checking against the built-in words with ${what}`), async () => {
          const res = await route.call(site);
          assert.equal(res.status, 200);
          assert.equal(((await res.json()) as { total: number }).total, 0, "a brand's own word isn't flagged");
          assert.deepEqual(ledger.touched, []);
        });
      } else {
        it(name(`keeps reading the first site with ${what}`), () => worked(route, site, FIRST));
      }
    }

    if (!route.changes && route.name !== LINT) {
      it(name("keeps asking for a site when the account has none and none is named"), async () => {
        google.set("account-a", []);
        aMinuteLater();
        await refused(route, undefined, 400, "no_property");
      });
    }
  });
}

describe("resolveProperty, for reads", () => {
  it("refuses | resolveProperty | a named site the account doesn't have", async () => {
    const { resolveProperty } = await import("@/lib/gsc/resolve");
    for (const asked of ["sc-domain:stranger.example", MINE.toUpperCase(), ` ${MINE} `, 7, {}, [MINE]]) assert.equal(await resolveProperty(asked), null);
  });

  it("keeps | resolveProperty | the named site, and the first one only when none is named", async () => {
    const { resolveProperty } = await import("@/lib/gsc/resolve");
    assert.equal(await resolveProperty(MINE), MINE);
    for (const asked of ["", "  ", null, undefined]) assert.equal(await resolveProperty(asked), FIRST);
    google.set("account-a", []);
    aMinuteLater();
    assert.equal(await resolveProperty(undefined), null);
  });
});
