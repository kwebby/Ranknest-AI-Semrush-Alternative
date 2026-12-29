// The saved audit settings, server-side (lib/audit/settings + /api/audit/settings) and the page's side
// of them (lib/audit/settings-sync): a REAL PGlite in a scratch data folder for the store and the
// route, and a fake localStorage and server for the rules that move a page's copy to the server
// (the migration from localStorage), keep the page working while the database is down, and let a
// newer server copy replace what the page shows. Nothing reaches the network.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { NextRequest } from "next/server";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-audit-settings-"));
process.env.SEOFY_DATA_DIR = path.join(scratch, "live");
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");

const { pg } = await import("../../db/pg");
const store = await import("../settings");
const sync = await import("../settings-sync");
const route = await import("../../../app/api/audit/settings/route");
const { DEFAULT_AUDIT_CONFIG, normalizeAuditConfig } = await import("../config");
const { pickClientPrefs } = await import("../../backup/types");
type AuditConfig = import("../config").AuditConfig;

// Open the database now, in this folder (or the one an earlier file in this runner opened).
const live = (await pg())!;
assert.ok(live, "PGlite should start in the scratch folder");
after(async () => {
  await live.end().catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true });
});

const ORIGIN = "http://127.0.0.1:7171";
const get = (domain: string) => new NextRequest(`${ORIGIN}/api/audit/settings?domain=${encodeURIComponent(domain)}`, { headers: { host: "127.0.0.1:7171" } });
function put(body: unknown, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(`${ORIGIN}/api/audit/settings`, {
    method: "PUT",
    headers: { host: "127.0.0.1:7171", "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
const json = async (res: Response) => ({ status: res.status, body: (await res.json()) as Record<string, unknown> });

const custom = (over: Partial<AuditConfig["crawl"]> = {}): AuditConfig => ({
  ...DEFAULT_AUDIT_CONFIG,
  crawl: { ...DEFAULT_AUDIT_CONFIG.crawl, maxPages: 420, excludePatterns: ["/tag/"], ...over },
  categories: { ...DEFAULT_AUDIT_CONFIG.categories, markup: false },
});

describe("lib/audit/settings: one row per domain", () => {
  it("nothing saved reads as null; a save is normalised, keyed like the page's key, and updated in place", async () => {
    assert.equal(await store.getAuditSettings("fresh.example"), null);
    const saved = await store.saveAuditSettings("https://www.Fresh.example/blog", { ...custom(), crawl: { ...custom().crawl, maxPages: 999_999, junk: 1 } });
    assert.equal(saved.domain, "fresh.example");
    assert.equal(saved.config.crawl.maxPages, 5000, "clamped by normalizeAuditConfig");
    assert.equal("junk" in saved.config.crawl, false);
    const read = await store.getAuditSettings("fresh.example");
    assert.deepEqual(read?.config, saved.config);
    await store.saveAuditSettings("fresh.example", custom({ maxPages: 30 }));
    assert.equal((await store.getAuditSettings("fresh.example"))?.config.crawl.maxPages, 30);
    const { rows } = await live.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_settings WHERE domain = 'fresh.example'");
    assert.equal(rows[0].n, 1);
  });

  it("refuses what is no domain, and a config past the size cap", async () => {
    await assert.rejects(store.saveAuditSettings("  ", custom()), (e: Error) => (e as InstanceType<typeof store.AuditSettingsError>).code === "bad_domain");
    await assert.rejects(store.getAuditSettings("a b.com"), (e: Error) => (e as InstanceType<typeof store.AuditSettingsError>).code === "bad_domain");
    const huge = custom({ excludePatterns: Array.from({ length: 900 }, (_, i) => `/very-long-pattern-${"x".repeat(200)}-${i}/`) });
    await assert.rejects(store.saveAuditSettings("huge.example", huge), (e: Error) => (e as InstanceType<typeof store.AuditSettingsError>).code === "too_large");
  });
});

describe("/api/audit/settings", () => {
  it("GET says found or not; PUT saves and answers the stored config", async () => {
    assert.deepEqual((await json(await route.GET(get("route.example")))).body, { found: false, domain: "route.example" });
    const saved = await json(await route.PUT(put({ domain: "route.example", config: custom() })));
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.config, normalizeAuditConfig(custom()));
    const read = await json(await route.GET(get("www.route.example")));
    assert.equal(read.body.found, true);
    assert.deepEqual(read.body.config, normalizeAuditConfig(custom()));
    assert.equal((await route.GET(get(""))).status, 400);
  });

  it("PUT is refused from another site or without a JSON body, and says 503 — never 'nothing saved' — when the database is down", async () => {
    assert.equal((await route.PUT(put({ domain: "route.example", config: custom() }, { origin: "https://evil.example", "sec-fetch-site": "cross-site" }))).status, 403);
    assert.equal((await route.PUT(put({ domain: "route.example", config: custom() }, { "content-type": "text/plain" }))).status, 403);
    assert.equal((await route.PUT(put("{not json"))).status, 400);
    assert.equal((await route.PUT(put({ domain: "route.example" }))).status, 400);
    // The database gone (PGlite failed to start): the shared handle is null.
    const g = globalThis as typeof globalThis & { __seofyPg?: unknown };
    const handle = g.__seofyPg;
    g.__seofyPg = null;
    try {
      const down = await json(await route.GET(get("route.example")));
      assert.equal(down.status, 503);
      assert.equal(down.body.error, "db_unavailable");
      assert.equal((await route.PUT(put({ domain: "route.example", config: custom() }))).status, 503);
    } finally {
      g.__seofyPg = handle;
    }
  });
});

/* ───────────────────────────── the page's copy ───────────────────────────── */

function fakeStorage(seed: Record<string, string> = {}) {
  const items = new Map(Object.entries(seed));
  return {
    items,
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
  };
}

function fakeServer(initial: Record<string, AuditConfig> = {}, opts: { down?: boolean } = {}) {
  const rows = new Map(Object.entries(initial));
  const writes: string[] = [];
  const server: import("../settings-sync").SettingsServer & { rows: typeof rows; writes: string[]; down: boolean } = {
    rows,
    writes,
    down: !!opts.down,
    async read(domain) {
      if (server.down) return { status: "unavailable" };
      const c = rows.get(domain);
      return c ? { status: "found", config: c } : { status: "none" };
    },
    async write(domain, config) {
      if (server.down) return null;
      writes.push(domain);
      const stored = normalizeAuditConfig(config);
      rows.set(domain, stored);
      return stored;
    },
  };
  return server;
}

const KEY = (d: string) => sync.AUDIT_CONFIG_PREFIX + d;
const SYNCED = (d: string) => sync.AUDIT_SYNCED_PREFIX + d;

describe("settings-sync: the page's localStorage copy and the server's", () => {
  it("the migration: settings only this page had go to the server on the first open", async () => {
    const local = JSON.stringify(custom());
    const storage = fakeStorage({ [KEY("a.com")]: local });
    const server = fakeServer();
    assert.deepEqual(await sync.reconcileAuditSettings("a.com", storage, server), { status: "pushed" });
    assert.deepEqual(server.rows.get("a.com"), normalizeAuditConfig(custom()));
    assert.equal(storage.getItem(SYNCED("a.com")), local, "marked as on the server");
    // The next open: both sides agree (the server's normalised copy replaces the page's text once).
    const second = await sync.reconcileAuditSettings("a.com", storage, server);
    assert.ok(second.status === "adopted" || second.status === "same");
    assert.deepEqual(await sync.reconcileAuditSettings("a.com", storage, server), { status: "same" });
    assert.deepEqual(server.writes, ["a.com"], "pushed once");
  });

  it("with the database down the page keeps its copy, and pushes it once the server answers", async () => {
    const storage = fakeStorage({ [KEY("b.com")]: JSON.stringify(custom()) });
    const server = fakeServer({}, { down: true });
    assert.deepEqual(await sync.reconcileAuditSettings("b.com", storage, server), { status: "unavailable" });
    assert.equal(storage.getItem(SYNCED("b.com")), null);
    // An edit while it is down: saved on the page, not on the server.
    assert.equal(await sync.saveAuditSettingsEverywhere("b.com", custom({ maxPages: 55 }), storage, server), false);
    assert.equal(JSON.parse(storage.getItem(KEY("b.com"))!).crawl.maxPages, 55);
    server.down = false;
    assert.deepEqual(await sync.reconcileAuditSettings("b.com", storage, server), { status: "pushed" });
    assert.equal(server.rows.get("b.com")?.crawl.maxPages, 55);
  });

  it("a newer server copy replaces the page's, and a page edit made away from the server wins over an older one", async () => {
    const storage = fakeStorage();
    const server = fakeServer({ "c.com": normalizeAuditConfig(custom({ maxPages: 10 })) });
    // Nothing on the page yet: the server's copy is adopted and mirrored.
    const first = await sync.reconcileAuditSettings("c.com", storage, server);
    assert.equal(first.status, "adopted");
    assert.equal(JSON.parse(storage.getItem(KEY("c.com"))!).crawl.maxPages, 10);
    // Another window saved a change: this page's copy was in sync, so the server's wins.
    server.rows.set("c.com", normalizeAuditConfig(custom({ maxPages: 20 })));
    const newer = await sync.reconcileAuditSettings("c.com", storage, server);
    assert.equal(newer.status, "adopted");
    assert.equal(newer.status === "adopted" && newer.config.crawl.maxPages, 20);
    // A settings import (or an edit that never reached the server) changed the page's copy: it is pushed.
    storage.setItem(KEY("c.com"), JSON.stringify(custom({ maxPages: 30 })));
    assert.deepEqual(await sync.reconcileAuditSettings("c.com", storage, server), { status: "pushed" });
    assert.equal(server.rows.get("c.com")?.crawl.maxPages, 30);
  });

  it("an edit landing while a push is in flight stays unsynced, so its own save (or the next open) sends it", async () => {
    const storage = fakeStorage({ [KEY("d.com")]: JSON.stringify(custom({ maxPages: 1 })) });
    const server = fakeServer();
    const write = server.write;
    server.write = async (domain, config) => {
      storage.setItem(KEY("d.com"), JSON.stringify(custom({ maxPages: 2 }))); // the user edits meanwhile
      return write(domain, config);
    };
    await sync.reconcileAuditSettings("d.com", storage, server);
    assert.equal(storage.getItem(SYNCED("d.com")), null);
    server.write = write;
    assert.deepEqual(await sync.reconcileAuditSettings("d.com", storage, server), { status: "pushed" });
    assert.equal(server.rows.get("d.com")?.crawl.maxPages, 2);
  });

  it("works with no localStorage at all, and says nothing for a target the server takes for no domain", async () => {
    const server = fakeServer({ "e.com": normalizeAuditConfig(custom({ maxPages: 7 })) });
    const res = await sync.reconcileAuditSettings("e.com", null, server);
    assert.equal(res.status === "adopted" && res.config.crawl.maxPages, 7);
    const throwing = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
    assert.equal((await sync.reconcileAuditSettings("e.com", throwing, server)).status, "adopted");
    assert.equal(await sync.saveAuditSettingsEverywhere("e.com", custom({ maxPages: 8 }), throwing, server), true);
    const invalid: import("../settings-sync").SettingsServer = { read: async () => ({ status: "invalid" }), write: async () => null };
    assert.deepEqual(await sync.reconcileAuditSettings("half typed", fakeStorage(), invalid), { status: "invalid" });
    assert.deepEqual(await sync.reconcileAuditSettings("nothing.com", fakeStorage(), fakeServer()), { status: "same" });
  });

  it("a settings export carries the settings but never the 'synced' marker (it is about this machine)", () => {
    const picked = pickClientPrefs({ [KEY("a.com")]: "{}", [SYNCED("a.com")]: "{}" }, ["audit_defaults"]);
    assert.deepEqual(Object.keys(picked), [KEY("a.com")]);
  });
});
