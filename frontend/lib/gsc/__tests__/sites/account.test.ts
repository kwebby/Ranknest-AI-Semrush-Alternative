// Switching Google accounts, and working offline. Run on the real store, service, Google client and OAuth callback, with a
// pretend Google, and a scratch data folder for the files. Its database is a Map (fakes/pg.ts), so a
// test can hold one query and act while it waits.
//
// Everything is held with promises the tests let go of themselves. There are no timers. mutants.test.ts
// takes each protection out of the code in turn, and checks that the tests named for it fail.
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { db } from "./fakes/pg";
import { getAccessToken, renewalFailure } from "@/lib/gsc/google";
import { siteToChange, siteToRead } from "@/lib/gsc/requestSite";
import { listProperties } from "@/lib/gsc/service";
import { PROPERTY_LIST_CACHE_KEY, clearTokens, keepSitesOfThisSignIn, readSites, readTokens, saveSignIn, saveSites, signInCount, signInId, writeTokens } from "@/lib/gsc/store";
import type { GoogleTokens } from "@/lib/gsc/types";
import { GET as callback } from "../../../../app/api/gsc/auth/callback/route";
import { GET as start } from "../../../../app/api/gsc/auth/start/route";
import { GET as picker } from "../../../../app/api/gsc/properties/route";

process.env.GOOGLE_CLIENT_ID = "test-client";
process.env.GOOGLE_CLIENT_SECRET = "test-secret";

const A_SITE = "sc-domain:account-a.example";
const B_SITE = "sc-domain:account-b.example";
const DIR = path.join(process.env.SEOFY_DATA_DIR!, "seofy-data");
const SITES_FILE = path.join(DIR, "sites.json");
const holder = globalThis as unknown as Record<string, unknown>;

/* ───────────────────────────── holding things ───────────────────────────── */

/** Something that waits until the test lets it go, and says when it has started waiting. */
function hold() {
  let arrive!: () => void;
  let release!: () => void;
  const arrived = new Promise<void>((r) => (arrive = r));
  const released = new Promise<void>((r) => (release = r));
  return { arrived, release, wait: () => (arrive(), released) };
}
/** Lets everything that can run now run, so whatever is left is really waiting. A file being read is not waiting: each round
 *  reads one too, so a slow disk only makes the rounds longer. */
const settle = async () => {
  for (let i = 0; i < 50; i++) {
    await fs.stat(DIR).catch(() => undefined);
    await new Promise((resolve) => setImmediate(resolve));
  }
};

/* ───────────────────────────── a pretend Google ───────────────────────────── */

type Held = ReturnType<typeof hold>;
const google = {
  sites: new Map<string, string[] | "down">(),
  holdSites: null as Held | null,
  holdRenewal: null as Held | null,
  renewalFails: false,
  /** How Google answers a renewal, when that's not the usual way. */
  renewal: null as (() => Response) | null,
  /** How many renewals it was asked for. */
  renewals: 0,
  email: undefined as string | undefined,
  /** The tokens site lists were asked for with, in order. */
  listed: [] as string[],
};
const realFetch = globalThis.fetch;
const realError = console.error;
console.error = () => {};
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.endsWith("/token")) {
    const body = new URLSearchParams(String(init?.body));
    if (body.get("grant_type") === "refresh_token") {
      const of = body.get("refresh_token")!.replace("refresh-", "");
      const held = google.holdRenewal;
      google.holdRenewal = null;
      google.renewals += 1;
      if (held) await held.wait();
      if (google.renewal) return google.renewal();
      if (google.renewalFails) return new Response("invalid_grant", { status: 400 });
      return Response.json({ access_token: `renewed-${of}`, expires_in: 3600 });
    }
    return Response.json({ access_token: "from-callback", refresh_token: "refresh-from-callback", expires_in: 3600, scope: "https://www.googleapis.com/auth/drive.file" });
  }
  if (url.includes("userinfo")) return google.email ? Response.json({ email: google.email }) : new Response("no", { status: 403 });
  if (url.endsWith("/webmasters/v3/sites")) {
    const token = new Headers(init?.headers).get("authorization")!.replace("Bearer ", "");
    google.listed.push(token);
    const held = google.holdSites;
    google.holdSites = null;
    if (held) await held.wait();
    const sites = google.sites.get(token);
    if (!sites || sites === "down") return new Response("down", { status: 503 });
    return Response.json({ siteEntry: sites.map((siteUrl) => ({ siteUrl, permissionLevel: "siteOwner" })) });
  }
  throw new Error(`unexpected request: ${url}`);
}) as typeof fetch;
after(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});

/* ───────────────────────────── helpers ───────────────────────────── */

const tokens = (account: string, email?: string, expiry = Date.now() + 3_600_000): GoogleTokens => ({ access_token: `token-${account}`, refresh_token: `refresh-${account}`, expiry, ...(email ? { email } : {}) });
const signInB = () => saveSignIn(tokens("b", "b@example.com"));
const urls = (r: { properties: { siteUrl: string }[] }) => r.properties.map((p) => p.siteUrl);
const savedSites = async () => (await readSites()).map((s) => s.siteUrl);
const remembered = () => {
  const c = holder[PROPERTY_LIST_CACHE_KEY] as { result: { properties: { siteUrl: string }[] } } | null;
  return c ? urls(c.result) : null;
};
const fileExists = (file: string) => fs.access(file).then(() => true, () => false);
/** An old list in both places, with the file's own content so a read of it shows. */
const oldFile = () => fs.writeFile(SITES_FILE, JSON.stringify([{ siteUrl: "sc-domain:old-file.example", permissionLevel: "siteOwner" }]));

beforeEach(async () => {
  Object.assign(google, { holdSites: null, holdRenewal: null, renewalFails: false, renewal: null, renewals: 0, email: undefined, listed: [] });
  google.sites = new Map<string, string[] | "down">([
    ["token-a", [A_SITE]],
    ["renewed-a", [A_SITE]],
    ["token-b", [B_SITE]],
  ]);
  db.reset();
  await fs.rm(DIR, { recursive: true, force: true });
  await fs.mkdir(DIR, { recursive: true });
  holder[PROPERTY_LIST_CACHE_KEY] = null;
  await writeTokens(tokens("a", "a@example.com"));
  assert.deepEqual(urls(await listProperties()), [A_SITE]);
  holder[PROPERTY_LIST_CACHE_KEY] = null;
  google.listed = [];
});

/* ───────────────────────────── signing in ───────────────────────────── */

describe("the saved site list", () => {
  it("is kept, and so is the count, when a sign-in is renewed", async () => {
    await writeTokens(tokens("a", "a@example.com", 0));
    const count = signInCount();
    google.sites.set("renewed-a", "down");
    assert.deepEqual(urls(await listProperties()), [A_SITE], "still there offline, straight after a renewal");
    const now = (await readTokens())!;
    assert.deepEqual([now.access_token, now.refresh_token, now.email], ["renewed-a", "refresh-a", "a@example.com"]);
    assert.equal(signInCount(), count);
  });

  it("is kept when a renewal has no email, as an old sign-in does", async () => {
    await writeTokens(tokens("a", undefined, 0));
    assert.equal(await getAccessToken(), "renewed-a");
    assert.deepEqual(await savedSites(), [A_SITE]);
    assert.equal((await readTokens())!.email, undefined);
  });

  it("is listed once by a request that also renews the sign-in", async () => {
    await writeTokens(tokens("a", "a@example.com", 0));
    assert.deepEqual(urls(await listProperties()), [A_SITE]);
    assert.deepEqual(google.listed, ["renewed-a"], "its own renewal didn't make it start again");
    assert.deepEqual(remembered(), [A_SITE]);
  });

  it("keeps the renewed sign-in's scope", async () => {
    await writeTokens({ ...tokens("a", "a@example.com", 0), scope: "scope-1" });
    await getAccessToken();
    assert.equal((await readTokens())!.scope, "scope-1");
  });

  it("is kept when the same account signs in again, however its email is written", async () => {
    const count = signInCount();
    await saveSignIn(tokens("a2", " A@Example.com "));
    assert.deepEqual(await savedSites(), [A_SITE]);
    assert.equal(signInCount(), count + 1);
    assert.equal((await readTokens())!.access_token, "token-a2");
  });

  for (const [what, before, next] of [
    ["another account signs in", "a@example.com", "b@example.com"],
    ["the new sign-in has no email", "a@example.com", undefined],
    ["the last sign-in had no email", undefined, "a@example.com"],
    ["neither has an email", undefined, undefined],
  ] as const) {
    it(`is cleared from both places when ${what}`, async () => {
      await writeTokens(tokens("a", before));
      await oldFile();
      assert.deepEqual(await savedSites(), [A_SITE]);
      const count = signInCount();
      await saveSignIn(tokens("b", next));
      assert.equal(db.rows.has("sites.json"), false, "the database's");
      assert.equal(await fileExists(SITES_FILE), false, "and the file");
      assert.deepEqual(await savedSites(), []);
      assert.equal(signInCount(), count + 1);
      google.sites.set("token-b", "down");
      assert.deepEqual(urls(await listProperties()), [], "nothing from the last account, even offline");
    });
  }

  it("is cleared from both places by a disconnect, with the remembered one", async () => {
    await oldFile();
    await listProperties();
    const count = signInCount();
    await clearTokens();
    assert.equal(db.rows.has("sites.json"), false);
    assert.equal(await fileExists(SITES_FILE), false);
    assert.equal(remembered(), null);
    assert.equal(await readTokens(), null);
    assert.equal(signInCount(), count + 1);
    assert.deepEqual(await listProperties(), { properties: [], connected: false });
  });

  it("is cleared before the new sign-in is saved", async () => {
    const held = hold();
    db.before = async (sql, key) => {
      if (sql.startsWith("INSERT") && key === "tokens.json") {
        db.before = null;
        await held.wait();
      }
    };
    const signingIn = signInB();
    await held.arrived;
    assert.equal(db.rows.has("sites.json"), false);
    assert.equal((await readTokens())!.access_token, "token-a", "not saved yet");
    held.release();
    await signingIn;
  });

  for (const [what, fail] of [
    ["the database refuses to delete it", (sql: string, key: string) => sql.startsWith("DELETE") && key === "sites.json"],
    ["the database can't say whether it's gone", (sql: string, key: string) => sql.startsWith("SELECT 1") && key === "sites.json"],
  ] as const) {
    it(`stops another account's sign-in when ${what}`, async () => {
      db.before = async (sql, key) => {
        if (fail(sql, key)) throw new Error("database error");
      };
      await assert.rejects(signInB());
      db.before = null;
      assert.equal((await readTokens())!.access_token, "token-a", "the last sign-in is still the one");
    });
  }

  it("stops another account's sign-in when the database says it deleted it but didn't", async () => {
    db.keep.add("sites.json");
    await assert.rejects(signInB(), /still in the database/);
    assert.equal((await readTokens())!.access_token, "token-a");
  });

  it("doesn't stop a disconnect when it can't be cleared, and the next sign-in has to clear it", async () => {
    db.keep.add("sites.json");
    await clearTokens();
    assert.equal(await readTokens(), null, "disconnected");
    await assert.rejects(saveSignIn(tokens("a", "a@example.com")), /still in the database/);
    db.keep.clear();
    await saveSignIn(tokens("a", "a@example.com"));
    assert.deepEqual(await savedSites(), []);
  });

  it("is cleared from the file when there's no database", async () => {
    db.down = true;
    await writeTokens(tokens("a", "a@example.com"));
    await oldFile();
    await signInB();
    assert.equal(await fileExists(SITES_FILE), false);
    assert.equal((await readTokens())!.access_token, "token-b");
  });
});

/* ───────────────────────────── the callback ───────────────────────────── */

describe("the OAuth callback", () => {
  const open = (drive: boolean) =>
    callback(new NextRequest("http://localhost:7171/api/gsc/auth/callback?code=c&state=s", { headers: { cookie: `gsc_oauth_state=s${drive ? "; gsc_oauth_intent=drive" : ""}` } }));

  it("clears the last account's list when another signs in", async () => {
    google.email = "b@example.com";
    await open(false);
    assert.equal((await readTokens())!.access_token, "from-callback");
    assert.deepEqual(await savedSites(), []);
  });

  for (const email of ["b@example.com", undefined]) {
    it(`changes nothing when Drive is refused for ${email ?? "an unknown account"}`, async () => {
      await oldFile();
      await listProperties();
      google.email = email;
      const before = { rows: JSON.stringify([...db.rows]), file: await fs.readFile(SITES_FILE, "utf8"), remembered: holder[PROPERTY_LIST_CACHE_KEY], count: signInCount() };
      await open(true);
      assert.equal(JSON.stringify([...db.rows]), before.rows, "the sign-in and the saved list");
      assert.equal(await fs.readFile(SITES_FILE, "utf8"), before.file);
      assert.equal(holder[PROPERTY_LIST_CACHE_KEY], before.remembered);
      assert.equal(signInCount(), before.count);
    });
  }

  it("keeps the list when Drive is approved for the same account", async () => {
    google.email = "A@example.com";
    await open(true);
    assert.equal((await readTokens())!.access_token, "from-callback");
    assert.deepEqual(await savedSites(), [A_SITE]);
  });
});

/* ───────────────────────────── changes while something else runs ───────────────────────────── */

/**
 * A read of the sign-in finds what's there now, but only gets it when the test lets go: the next read,
 * or the one after `skip` more. A site list request reads it twice. The second read is the token it uses.
 */
function holdRead(skip = 0) {
  const held = hold();
  db.before = async (sql, key) => {
    if (sql.startsWith("SELECT value") && key === "tokens.json" && skip-- === 0) {
      db.before = null;
      const found = db.rows.has(key) ? [{ value: structuredClone(db.rows.get(key)) }] : [];
      await held.wait();
      db.answer = found;
    }
  };
  return held;
}

const CHANGES = [
  { what: "a disconnect", change: clearTokens, account: null, sites: [] as string[] },
  { what: "an account switch", change: signInB, account: "token-b", sites: [B_SITE] },
];
/** After everything has finished: nothing of account A is left anywhere. */
async function onlyNow(account: string | null, sites: string[]) {
  await settle();
  assert.equal((await readTokens())?.access_token ?? null, account, "the sign-in");
  assert.ok(!(await savedSites()).includes(A_SITE), "the saved list");
  assert.ok(!(remembered() ?? []).includes(A_SITE), "the remembered list");
  assert.deepEqual(urls(await listProperties()), sites);
  assert.deepEqual(await savedSites(), sites);
}

for (const { what, change, account, sites } of CHANGES) {
  const connected = account !== null;
  /** What a site list request has to answer: the sites of the sign-in there is now. */
  const answer = async (listing: ReturnType<typeof listProperties>) => {
    const got = await listing;
    assert.deepEqual([urls(got), got.connected], [sites, connected]);
  };
  describe(what, () => {
    it(`${what} during a renewal isn't undone, and the old token isn't used`, async () => {
      await writeTokens(tokens("a", "a@example.com", 0));
      const held = (google.holdRenewal = hold());
      const renewing = getAccessToken();
      await held.arrived;
      await change();
      held.release();
      assert.equal(await renewing, null);
      await onlyNow(account, sites);
    });

    it(`${what} while a renewal reads the sign-in isn't undone, and the old token isn't used`, async () => {
      await writeTokens(tokens("a", "a@example.com", 0));
      const held = holdRead();
      const renewing = getAccessToken();
      await held.arrived;
      await change();
      held.release();
      assert.equal(await renewing, null);
      await onlyNow(account, sites);
    });

    it(`${what} while a site list request reads the sign-in never returns, saves or remembers the old list`, async () => {
      const held = holdRead(1);
      const listing = listProperties();
      await held.arrived;
      await change();
      held.release();
      await answer(listing);
      await onlyNow(account, sites);
    });

    it(`${what} while a renewal is being saved isn't undone`, async () => {
      await writeTokens(tokens("a", "a@example.com", 0));
      const held = hold();
      db.before = async (sql, key) => {
        if (sql.startsWith("INSERT") && key === "tokens.json") {
          db.before = null;
          await held.wait();
        }
      };
      const renewing = getAccessToken();
      await held.arrived;
      const changing = change();
      await settle();
      held.release();
      await Promise.all([renewing, changing]);
      await onlyNow(account, sites);
    });

    it(`${what} during a site list request's renewal starts the request again`, async () => {
      await writeTokens(tokens("a", "a@example.com", 0));
      const held = (google.holdRenewal = hold());
      const listing = listProperties();
      await held.arrived;
      await change();
      held.release();
      await answer(listing);
      await onlyNow(account, sites);
    });

    it(`${what} during a renewal that then fails doesn't fail the site list request`, async () => {
      await writeTokens(tokens("a", "a@example.com", 0));
      const held = (google.holdRenewal = hold());
      const listing = listProperties();
      await held.arrived;
      await change();
      google.renewalFails = true;
      held.release();
      await answer(listing);
      await onlyNow(account, sites);
    });

    it(`${what} during a site list request never returns, saves or remembers the old list`, async () => {
      const held = (google.holdSites = hold());
      const listing = listProperties();
      await held.arrived;
      await change();
      held.release();
      await answer(listing);
      await onlyNow(account, sites);
    });

    it(`${what} during a site list request that fails never returns or remembers the old list`, async () => {
      google.sites.set("token-a", "down");
      const held = (google.holdSites = hold());
      const listing = listProperties();
      await held.arrived;
      await change();
      held.release();
      await answer(listing);
      await onlyNow(account, sites);
    });

    it(`${what} while the list is being saved leaves none of it behind`, async () => {
      const held = hold();
      db.before = async (sql, key) => {
        if (sql.startsWith("INSERT") && key === "sites.json") {
          db.before = null;
          await held.wait();
        }
      };
      const listing = listProperties();
      await held.arrived;
      const changing = change();
      await settle();
      held.release();
      await Promise.all([listing, changing]);
      await onlyNow(account, sites);
    });

    it(`${what} while the list is being saved to the file leaves none of it behind`, async () => {
      db.down = true;
      await writeTokens(tokens("a", "a@example.com"));
      const held = hold();
      db.beforeDown = async () => {
        // The only thing left to ask for the database, once Google has answered, is saving the list.
        if (!google.listed.length) return;
        db.beforeDown = null;
        await held.wait();
      };
      const listing = listProperties();
      await held.arrived;
      const changing = change();
      await settle();
      held.release();
      await Promise.all([listing, changing]);
      await onlyNow(account, sites);
    });
  });
}

describe("a site list request", () => {
  it("doesn't remember 'not connected' when the user signs in while it checks", async () => {
    await clearTokens();
    const held = holdRead();
    const listing = listProperties();
    await held.arrived;
    await signInB();
    held.release();
    const got = await listing;
    assert.deepEqual([urls(got), got.connected], [[B_SITE], true]);
    assert.deepEqual(remembered(), [B_SITE]);
  });

  it("that begins while another account's sign-in is being saved never keeps the old list", async () => {
    const held = hold();
    db.before = async (sql, key) => {
      if (sql.startsWith("INSERT") && key === "tokens.json") {
        db.before = null;
        await held.wait();
      }
    };
    const signingIn = signInB();
    await held.arrived;
    const listing = listProperties();
    await settle();
    assert.deepEqual(google.listed, ["token-a"], "it began with the last sign-in");
    held.release();
    await signingIn;
    assert.deepEqual(urls(await listing), [B_SITE]);
    assert.deepEqual([remembered(), await savedSites()], [[B_SITE], [B_SITE]]);
  });

  it("starts again only once, then answers with no sites and remembers nothing", async () => {
    const first = (google.holdSites = hold());
    const listing = listProperties();
    await first.arrived;
    await signInB();
    const second = (google.holdSites = hold());
    first.release();
    await second.arrived;
    await saveSignIn(tokens("c", "c@example.com"));
    second.release();
    assert.deepEqual(await listing, { properties: [], connected: false, unchecked: true }, "which says nothing about the account's sites");
    assert.deepEqual(google.listed, ["token-a", "token-b"], "two tries, then it stops");
    assert.equal(remembered(), null);
    assert.deepEqual(await savedSites(), []);
  });

  it("still fails as before when renewing the current sign-in fails", async () => {
    await writeTokens(tokens("a", "a@example.com", 0));
    google.renewalFails = true;
    await assert.rejects(listProperties(), /Token refresh failed/);
  });
});

describe("the turns", () => {
  it("carry on after one of them fails", async () => {
    db.keep.add("sites.json");
    await assert.rejects(signInB());
    db.keep.clear();
    await signInB();
    assert.equal((await readTokens())!.access_token, "token-b");
  });
});

/* ───────────────────────────── offline ───────────────────────────── */

const dropped = (cause: string) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(cause), { code: cause }) });
const broken = (status: number) =>
  new Response(
    new ReadableStream({
      start: (controller) => controller.error(dropped("UND_ERR_SOCKET")),
    }),
    { status },
  );
const throws = (err: unknown) => (): Response => {
  throw err;
};

/** Google can't be asked. */
const UNREACHABLE: [string, () => Response][] = [
  ["no network", throws(dropped("ENETUNREACH"))],
  ["no DNS", throws(dropped("ENOTFOUND"))],
  ["a timeout", throws(new DOMException("The operation timed out.", "TimeoutError"))],
  ["a 500", () => new Response("oops", { status: 500 })],
  ["a 503", () => new Response("down", { status: 503 })],
  ["a 502 that's cut off", () => broken(502)],
  ["an answer that's cut off", () => broken(200)],
  ["an answer that isn't JSON", () => new Response("<html>", { status: 200 })],
];
/** Google says the sign-in has ended, or refuses in some other way. */
const REFUSED: [string, () => Response][] = [
  ["invalid_grant", () => Response.json({ error: "invalid_grant" }, { status: 400 })],
  ["a 401", () => new Response("no", { status: 401 })],
  ["a 403", () => new Response("no", { status: 403 })],
  ["a 429", () => new Response("slow down", { status: 429 })],
  ["a 400 that's cut off", () => broken(400)],
];
const STRANGER = "sc-domain:stranger.example";
const why = async (check: Promise<{ property?: string; refusal?: { error: string; status: number } }>) => {
  const { property, refusal } = await check;
  return property ?? `${refusal!.status} ${refusal!.error}`;
};
const everything = async () => JSON.stringify([[...db.rows], await fs.readdir(DIR), holder[PROPERTY_LIST_CACHE_KEY], signInCount()]);

describe("when the sign-in needs renewing", () => {
  beforeEach(() => writeTokens({ ...tokens("a", "a@example.com", 0), scope: "scope-1" }));

  for (const [what, answer] of UNREACHABLE) {
    it(`offline: with ${what}, it uses the saved list, saves nothing, and asks again each time`, async () => {
      google.renewal = answer;
      const before = await everything();
      for (let i = 1; i <= 2; i++) {
        const got = await listProperties();
        assert.deepEqual([urls(got), got.connected, got.unchecked], [[A_SITE], true, undefined]);
        assert.equal(google.renewals, i, "nothing is remembered, so the next request tries Google again");
      }
      assert.equal(await why(siteToChange(A_SITE)), A_SITE);
      assert.equal(await why(siteToRead(undefined)), A_SITE);
      assert.equal(await why(siteToChange(STRANGER)), "404 unknown_property");
      assert.equal(await everything(), before);
      assert.deepEqual(google.listed, [], "and no site list is asked for without a token");
    });

    it(`no list: with ${what} and no saved list, it's 503, never unknown`, async () => {
      google.renewal = answer;
      await saveSites([], signInId((await readTokens())!));
      await assert.rejects(listProperties());
      db.rows.delete("sites.json");
      const before = await everything();
      await assert.rejects(listProperties());
      for (const check of [() => siteToChange(A_SITE), () => siteToRead(A_SITE), () => siteToRead(undefined)]) assert.equal(await why(check()), "503 sites_unavailable");
      assert.equal(await everything(), before);
    });
  }

  for (const [what, answer] of REFUSED) {
    it(`ended: with ${what}, it's 503 even with a saved list, and nothing is saved`, async () => {
      google.renewal = answer;
      const before = await everything();
      await assert.rejects(listProperties());
      for (const check of [() => siteToChange(A_SITE), () => siteToRead(A_SITE), () => siteToRead(undefined)]) assert.equal(await why(check()), "503 sites_unavailable");
      assert.equal(await everything(), before);
    });
  }

  it("marks the error without changing it, for everything else that catches it", async () => {
    const network = dropped("ENOTFOUND");
    const timeout = new DOMException("The operation timed out.", "TimeoutError");
    for (const err of [network, timeout]) {
      google.renewal = throws(err);
      const caught = await getAccessToken().catch((e: unknown) => e);
      assert.equal(caught, err, "the very same error");
      assert.equal(renewalFailure(caught), "unreachable");
    }
    assert.deepEqual([network.name, network.message, network.constructor, Object.keys(network)], ["TypeError", "fetch failed", TypeError, ["cause"]]);
    for (const [status, mark] of [[400, "refused"], [503, "unreachable"]] as const) {
      google.renewal = () => new Response("why", { status });
      const caught = (await getAccessToken().catch((e: unknown) => e)) as Error;
      assert.deepEqual([caught.constructor, caught.name, caught.message, Object.keys(caught), JSON.stringify(caught)], [Error, "Error", `Token refresh failed: ${status} why`, [], "{}"]);
      assert.equal(renewalFailure(caught), mark);
    }
    for (const other of [new Error("x"), null, undefined, "text", 7]) assert.equal(renewalFailure(other), null);
  });

  it("works again as soon as Google does", async () => {
    google.renewal = UNREACHABLE[0][1];
    await listProperties();
    google.renewal = null;
    google.sites.set("renewed-a", [A_SITE, "sc-domain:new.example"]);
    assert.deepEqual(urls(await listProperties()), [A_SITE, "sc-domain:new.example"]);
    assert.equal((await readTokens())!.scope, "scope-1");
  });

  for (const { what, change, account, sites } of CHANGES) {
    it(`${what} during a renewal that can't reach Google never uses the old list`, async () => {
      const held = (google.holdRenewal = hold());
      google.renewal = UNREACHABLE[0][1];
      const listing = listProperties();
      await held.arrived;
      await change();
      held.release();
      const got = await listing;
      assert.deepEqual([urls(got), got.connected], [sites, account !== null]);
      google.renewal = null;
      await onlyNow(account, sites);
    });

    it(`${what} waits while the saved list is read after a renewal that can't reach Google`, async () => {
      google.renewal = UNREACHABLE[0][1];
      const held = hold();
      db.before = async (sql, key) => {
        if (sql.startsWith("SELECT value") && key === "sites.json") {
          db.before = null;
          await held.wait();
        }
      };
      const listing = listProperties();
      await held.arrived;
      const count = signInCount();
      const changing = change();
      await settle();
      assert.equal(signInCount(), count, "the sign-in can't change while its list is read");
      held.release();
      await Promise.all([listing, changing]);
      google.renewal = null;
      await onlyNow(account, sites);
    });

    it(`${what} after a renewal that can't reach Google, before the saved list is read, never uses the old list`, async () => {
      google.renewal = UNREACHABLE[0][1];
      // Another turn is running when the renewal fails, and the change is queued behind it, before the read.
      const held = hold();
      db.before = async (sql, key) => {
        if (sql.startsWith("DELETE") && key === "sites.json") {
          db.before = null;
          await held.wait();
        }
      };
      const changing = change();
      await held.arrived;
      const listing = listProperties();
      await settle();
      held.release();
      await changing;
      google.renewal = null;
      assert.deepEqual(urls(await listing), sites);
      await onlyNow(account, sites);
    });
  }
});

describe("when the site list request fails", () => {
  beforeEach(() => google.sites.set("token-a", "down"));

  it("offline: it uses the saved list, and an unknown site is still unknown", async () => {
    assert.equal(await why(siteToChange(A_SITE)), A_SITE);
    assert.equal(await why(siteToChange(STRANGER)), "404 unknown_property");
    await siteToRead(undefined);
    assert.deepEqual(google.listed, ["token-a"], "and remembers that for a minute, as it did");
  });

  it("no list: with no saved list, a named site is 503, never unknown, and the picker still works", async () => {
    db.rows.delete("sites.json");
    for (const check of [() => siteToChange(A_SITE), () => siteToRead(A_SITE), () => siteToRead(undefined)]) assert.equal(await why(check()), "503 sites_unavailable");
    const res = await picker();
    // It's told the list couldn't be checked, so it never says the account lost a site (lib/siteData pickSite).
    assert.deepEqual([res.status, await res.json()], [200, { properties: [], connected: true, unchecked: true }]);
    assert.deepEqual(google.listed, ["token-a"], "still asked once a minute at most, as before");
  });

  it("keeps an account that really has no sites at unknown", async () => {
    google.sites.set("token-a", []);
    assert.equal(await why(siteToChange(A_SITE)), "404 unknown_property");
    assert.equal(await why(siteToRead(undefined)), "400 no_property");
  });
});

/* ───────────────────────────── The sign-in tag, and restoring a backup ───────────────────────────── */

// These write the tokens straight to the store (writeTokens), as a restored backup or any other copy put
// back does, not through the OAuth callback (saveSignIn), which is tested above.
describe("the saved site list belongs to its sign-in", () => {
  /** A sign-in written straight to the store, with what Google says that account has. */
  const signInDirect = async (account: string, sites: string[] | "down") => {
    google.sites.set(`token-${account}`, sites);
    await writeTokens(tokens(account, `${account}@example.com`));
  };
  const listed = async () => urls(await listProperties());
  /** The remembered list has run out. */
  const aMinuteLater = () => void (holder[PROPERTY_LIST_CACHE_KEY] = null);
  const ownerOf = (account: string) => signInId(tokens(account, `${account}@example.com`));

  it("another account's saved sites never stand in for this one's", async () => {
    await signInDirect("b", "down");
    assert.deepEqual(await listed(), []);
    // Google is asked at most once a minute while it fails (see "no list" below), so once Google answers, it's the next minute's request that gets the sites.
    google.sites.set("token-b", [B_SITE]);
    aMinuteLater();
    assert.deepEqual(await listed(), [B_SITE]);
  });

  it("nor after disconnecting first", async () => {
    await clearTokens();
    await signInDirect("b", "down");
    assert.deepEqual(await listed(), []);
  });

  it("keeps | the same sign-in keeps its saved sites while Google is down, also after its token is renewed", async () => {
    google.sites.set("token-a", "down");
    aMinuteLater();
    assert.deepEqual(await listed(), [A_SITE]);
    google.sites.set("renewed", "down");
    await writeTokens({ ...tokens("a", "a@example.com"), access_token: "renewed" });
    assert.deepEqual(await listed(), [A_SITE]);
  });

  it("an answer for the old account that arrives after the switch is thrown away", async () => {
    aMinuteLater();
    const held = hold();
    google.holdSites = held;
    const listing = listProperties();
    await held.arrived;
    await signInDirect("b", [B_SITE]);
    held.release();
    assert.deepEqual(urls(await listing), [B_SITE], "the request that was waiting gets the new account's sites");
    assert.deepEqual(await listed(), [B_SITE], "and so does everyone for the next minute");
    google.sites.set("token-b", "down");
    aMinuteLater();
    assert.deepEqual(await listed(), [B_SITE], "the saved copy is the new account's too");
  });

  it("nor an answer that arrives after disconnecting", async () => {
    aMinuteLater();
    const held = hold();
    google.holdSites = held;
    const listing = listProperties();
    await held.arrived;
    await clearTokens();
    held.release();
    assert.deepEqual(await listing, { properties: [], connected: false });
    assert.deepEqual(await listProperties(), { properties: [], connected: false });
  });

  // The waiting request isn't handed the new sign-in's token, on purpose (lib/gsc/google
  // getAccessToken): it began with the last one, and a Drive backup would carry on into the other account's Drive.
  it("a renewal of the old sign-in that finishes after the switch doesn't sign it back in", async () => {
    await writeTokens(tokens("a", "a@example.com", 0));
    const held = hold();
    google.holdRenewal = held;
    const renewing = getAccessToken();
    await held.arrived;
    await signInDirect("b", [B_SITE]);
    held.release();
    assert.equal(await renewing, null, "the old sign-in's renewal isn't used");
    assert.equal((await readTokens())?.email, "b@example.com");
    assert.deepEqual(await listed(), [B_SITE]);
  });

  it("nor one that finishes after disconnecting", async () => {
    await writeTokens(tokens("a", "a@example.com", 0));
    const held = hold();
    google.holdRenewal = held;
    const renewing = getAccessToken();
    await held.arrived;
    await clearTokens();
    held.release();
    assert.equal(await renewing, null);
    assert.equal(await readTokens(), null, "still disconnected");
  });

  it("keeps | an ordinary renewal is saved, with its account, and keeps its saved sites", async () => {
    await writeTokens(tokens("a", "a@example.com", 0));
    assert.equal(await getAccessToken(), "renewed-a");
    const now = await readTokens();
    assert.deepEqual([now?.email, now?.refresh_token, (now?.expiry ?? 0) > Date.now()], ["a@example.com", "refresh-a", true]);
    google.sites.set("renewed-a", "down");
    aMinuteLater();
    assert.deepEqual(await listed(), [A_SITE]);
  });

  it("keeps | a list saved before this version is used until the sign-in changes", async () => {
    db.rows.delete("sites-sign-in.json");
    google.sites.set("token-a", "down");
    aMinuteLater();
    assert.deepEqual(await listed(), [A_SITE]);
    await signInDirect("b", "down");
    assert.deepEqual(await listed(), [], "never under another account");
  });

  it("a late save for the old sign-in can't be used by the new one", async () => {
    await signInDirect("b", "down");
    await saveSites([{ siteUrl: A_SITE, permissionLevel: "siteOwner" }], ownerOf("a"));
    aMinuteLater();
    assert.deepEqual(await listed(), []);
  });

  // A restore builds its database from the backup, then puts THIS computer's sign-in in it and calls
  // keepSitesOfThisSignIn on it (lib/backup/dbImport). Here the store's own database stands in for it.
  describe("restoring a backup on this computer, with Google down", () => {
    const backupOf = (account: string, sites: string[], tagged: boolean) => {
      db.rows.set("sites.json", sites.map((siteUrl) => ({ siteUrl, permissionLevel: "siteOwner" })));
      if (tagged) db.rows.set("sites-sign-in.json", { signIn: ownerOf(account) });
      else db.rows.delete("sites-sign-in.json");
    };
    for (const [what, tagged] of [
      ["another account's backup", true],
      ["another account's backup from before this version (no sign-in kept with its list)", false],
    ] as const) {
      it(`${what} never lists that account's sites`, async () => {
        backupOf("b", [B_SITE], tagged);
        assert.equal(await keepSitesOfThisSignIn(db), false);
        google.sites.set("token-a", "down");
        aMinuteLater();
        const got = await listed();
        assert.ok(!got.includes(B_SITE), got.join(", "));
        assert.deepEqual(await savedSites(), [], "and its names aren't kept either");
        // Google fills it in again as soon as it answers.
        google.sites.set("token-a", [A_SITE]);
        aMinuteLater();
        assert.deepEqual(await listed(), [A_SITE]);
      });
    }
    it("keeps | this account's own backup keeps its list", async () => {
      backupOf("a", [A_SITE], true);
      assert.equal(await keepSitesOfThisSignIn(db), true);
      google.sites.set("token-a", "down");
      aMinuteLater();
      assert.deepEqual(await listed(), [A_SITE]);
    });
  });
});

describe("where a sign-in starts", () => {
  const from = async (host: string, app: string) => {
    process.env.APP_ORIGIN = app;
    try {
      return (await start(new NextRequest(`http://${host}/api/gsc/auth/start?drive=1`, { headers: { host } }))).headers.get("location") ?? "";
    } finally {
      delete process.env.APP_ORIGIN;
    }
  };

  it("at localhost, because Google sends everyone back there and the cookie has to be there too", async () => {
    for (const host of ["127.0.0.1:7171", "[::1]:7171"]) assert.equal(await from(host, "http://localhost:7171"), "http://localhost:7171/api/gsc/auth/start?drive=1");
    assert.match(await from("localhost:7171", "http://localhost:7171"), /^https:\/\/accounts\.google\.com\//);
  });

  it("at once behind a proxy, which may name this computer as the host", async () => {
    assert.match(await from("127.0.0.1:7171", "https://ranknest.example"), /^https:\/\/accounts\.google\.com\//);
  });
});
