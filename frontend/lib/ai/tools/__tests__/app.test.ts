// app_status and app_guide (lib/ai/tools/app.ts) against a REAL PGlite (./harness). The secrets test
// puts made-up keys in the scratch .env.local and a made-up Google token in the store, runs the REAL
// key, AI-source and Google readers, and checks no value ever reaches the result. The rest stub the
// app services: every problem branch names a page that exists in lib/nav.ts, `area` narrows the
// checks (and skips the others' probes), and both answers fit the model's 6,000-character cap whole.
// Nothing calls the crawler sidecar (:8800), Google or an AI model. The made-up keys are real to
// everything in this process, so while they're set this file answers every request itself (`answered`).
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { ctxFor, db, setToolServiceOverrides } from "./harness";
import type { ToolResult } from "../types";
import type { ToolServices } from "../services";

const { runTool } = await import("../registry");
const { TOOL_META } = await import("../catalog");
const { APP_PLACES, FIX, NEVER_DOES, placeOf } = await import("../app");
const { NAV, SETTINGS_NAV } = await import("../../../nav");
const { summaryForModel, TOOL_RESULT_LIMIT } = await import("../../agent/loop");
const gscStore = await import("../../../gsc/store");
const { DEFAULT_BACKUP_CONFIG } = await import("../../../backup/types");
const { embeddingsConfigured } = await import("../../embeddings");
const { embedBacklog, recordBrainEvent, whenIngestIdle } = await import("../../../brain/ingest");

/* ───────────────────────────── the made-up keys stay here ───────────────────────────── */

/** SAFETY: the only real `fetch` once the made-up keys have been set, and it only reaches this Mac. */
const originalFetch = globalThis.fetch;
const localOnly: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw new Error(`tests don't use the internet: ${url.host}`);
  return originalFetch(input, init);
};

/** What the Brain asked to make searchable with the made-up key, and the key it sent. */
const indexed: { key: string; text: string }[] = [];
/** Anything else that was asked for. */
const strays: string[] = [];

/** Answers every request while the made-up keys are set. */
async function answered(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  // Saving anything makes it searchable in the background, with whatever key is set by then. This is
  // a refused key's answer, so the Brain uses keywords instead.
  if (url === "https://openrouter.ai/api/v1/embeddings") {
    indexed.push({ key: new Headers(init?.headers).get("authorization") ?? "", text: String(init?.body) });
    return Response.json({ error: { message: "made up" } }, { status: 401 });
  }
  strays.push(url);
  throw new Error(`the test asked for ${url}`);
}

/** Nothing is waiting to be saved to the Brain, or made searchable. */
async function brainIdle(): Promise<void> {
  for (let quiet = 0; quiet < 3; quiet += embedBacklog() ? 0 : 1) {
    await whenIngestIdle();
    await new Promise((go) => setImmediate(go));
  }
}

const NAV_HREFS = new Set([...NAV.flatMap((g) => g.children.map((c) => c.href)), ...SETTINGS_NAV.map((c) => c.href)]);

/** Every app path a result names: its link and each "(/path)" in its note. */
function pathsIn(result: ToolResult): string[] {
  const out = [...(result.summary.note ?? "").matchAll(/\((\/[a-z0-9/-]*)\)/gi)].map((m) => m[1]);
  if (result.summary.link) out.push(result.summary.link.href);
  return out;
}

/** The whole summary reaches the model as written: nothing dropped or cut. */
function fitsWhole(result: ToolResult, label: string): void {
  const json = JSON.stringify(result.summary);
  assert.ok(json.length <= TOOL_RESULT_LIMIT, `${label}: ${json.length} chars`);
  assert.equal(summaryForModel(result.summary), json, `${label}: sent whole`);
}

type Over = Partial<ToolServices>;

/** Everything fine, unless a test says otherwise. Counts each probe so `area` can be checked. */
function healthy(over: Over = {}) {
  const calls: Record<string, number> = {};
  const count = <T extends (...a: never[]) => unknown>(name: string, fn: T): T =>
    ((...a: never[]) => {
      calls[name] = (calls[name] ?? 0) + 1;
      return fn(...a);
    }) as T;
  const base: Over = {
    appDatabaseOk: async () => true,
    appCrawlerStatus: async () => ({ state: "running" }),
    sidecarAvailable: async () => true,
    appKeysPresent: async () => ({
      GOOGLE_CLIENT_ID: true,
      GOOGLE_CLIENT_SECRET: true,
      DATAFORSEO_USERNAME: true,
      DATAFORSEO_PASSWORD: true,
      OPENROUTER_API_KEY: true,
      OPENAI_API_KEY: true,
      GOOGLE_API_KEY: true,
    }),
    appAiSource: async () => ({ provider: "openrouter", model: "openai/gpt-5" }),
    appGoogleAccess: async () => ({ configured: true, analytics: true }),
    appListProperties: async () => ({
      connected: true,
      properties: [{ siteUrl: "sc-domain:kelmio.example", displayName: "kelmio.example", type: "Domain", crawlable: true, permissionLevel: "siteOwner", demo: false }],
    }),
    appLastSync: async () => "2026-10-11T08:00:00.000Z",
    appBackupConfig: async () => ({
      ...DEFAULT_BACKUP_CONFIG,
      schedule: { enabled: true, frequency: "daily", destinations: ["local"], lastRunAt: "2026-10-11T02:00:00.000Z", lastRunBy: { local: "2026-10-11T02:00:00.000Z" } },
      history: [{ at: "2026-10-11T02:00:00.000Z", trigger: "scheduled", ok: true, destinations: [{ id: "local", ok: true }] }],
    }),
    appStorageSummary: async () => ({
      dataDir: "/home/alex/Documents/RanknestAI-Data",
      totalBytes: 900 * 1024 ** 2,
      disk: { freeBytes: 120 * 1024 ** 3, totalBytes: 500 * 1024 ** 3 },
      areas: [
        { id: "kb", label: "Knowledge base", bytes: 500 * 1024 ** 2, reclaimable: "partly" },
        { id: "history", label: "Saved runs", bytes: 300 * 1024 ** 2, reclaimable: "yes" },
      ],
      scannedAt: "2026-10-12T08:00:00.000Z",
    }),
    appKbStats: async () => ({ pages: 120, chunks: 900, tokens: 400_000, lastSync: "2026-10-10T08:00:00.000Z" }),
    getBrain: async () => ({ property: "sc-domain:kelmio.example", name: "Kelmio", status: "ready", builtAt: "2026-10-01T08:00:00.000Z" }) as never,
    appVersion: async () => "0.6.0",
    appLatestRelease: async () => ({ version: "0.6.0", date: "2026-10-12", title: "Chat that knows the app" }),
    now: () => Date.parse("2026-10-12T09:00:00.000Z"),
    ...over,
  };
  const counted = Object.fromEntries(Object.entries(base).map(([k, v]) => [k, typeof v === "function" ? count(k, v as never) : v])) as Over;
  setToolServiceOverrides(counted);
  return calls;
}

/* ───────────────────────────── catalog ───────────────────────────── */

describe("app tools in the catalog", () => {
  it("are free, read-only Planner · Workspace tools whose descriptions fit the model's rules", () => {
    for (const name of ["app_status", "app_guide"]) {
      const meta = TOOL_META[name];
      assert.ok(meta, `${name} is in the catalog`);
      assert.equal(meta.group, "plan");
      assert.equal(meta.cost ?? "free", "free");
      assert.ok(!meta.creates && !meta.long);
      assert.ok(meta.description.length <= 600 && !meta.description.includes("\n"), `${name} description`);
      assert.ok(NAV_HREFS.has(meta.navHref), `${name} opens a real page`);
    }
  });

  it("every fix page app_status names is a page in lib/nav.ts", () => {
    for (const [key, href] of Object.entries(FIX)) assert.ok(placeOf(href), `FIX.${key} ${href} is in NAV or SETTINGS_NAV`);
    assert.equal(APP_PLACES.length, NAV_HREFS.size, "the guide indexes every page once");
  });
});

/* ───────────────────────────── no secret ever leaves ───────────────────────────── */

describe("app_status never shows a secret", () => {
  // In the shape of real ones, put together here so that secret scanners don't stop at them.
  const SECRETS = {
    OPENROUTER_API_KEY: ["sk", "or", "v1", "SECRET", "openrouter", "7f3a9c"].join("-"),
    DATAFORSEO_USERNAME: "secret-login@agency.example",
    DATAFORSEO_PASSWORD: "SECRET-dfs-password-91x",
    GOOGLE_CLIENT_ID: ["123456-SECRETclientid", "apps", "googleusercontent", "com"].join("."),
    GOOGLE_CLIENT_SECRET: ["GOC", "SPX-SECRET-client-secret"].join(""),
  };
  const TOKEN = ["ya", "29.SECRET-access-token-abc"].join("");
  const REFRESH = ["1", "SECRET-refresh-token-xyz"].join("//");
  const configFile = process.env.SEOFY_CONFIG_PATH!;
  const statusFile = path.join(process.env.SEOFY_DATA_DIR!, "crawler-status.json");

  before(async () => {
    // What ./harness saved is made searchable first, with no key.
    await brainIdle();
    globalThis.fetch = answered as typeof fetch;
    writeFileSync(
      configFile,
      `${Object.entries(SECRETS)
        .map(([k, v]) => `${k}=${v}`)
        .join("\n")}\nAI_PROVIDER=openrouter\nAI_MODEL=openai/gpt-5\n`,
    );
    writeFileSync(statusFile, JSON.stringify({ state: "failed", detail: "pip could not build a wheel" }));
    await gscStore.writeTokens({ access_token: TOKEN, refresh_token: REFRESH, expiry: Date.now() + 3_600_000, scope: "https://www.googleapis.com/auth/webmasters.readonly", email: "owner@agency.example" });
  });
  after(async () => {
    // Work that has the key finishes first. Then the key goes, before anything else can start.
    await brainIdle();
    rmSync(configFile, { force: true });
    globalThis.fetch = localOnly;
    rmSync(statusFile, { force: true });
    await gscStore.clearTokens();
    setToolServiceOverrides(null);
  });

  it("reads the real key map, AI source and Google grant, and reports names and booleans only", async () => {
    // The real readers for keys, AI source, Google access, database, crawler file, backups, KB and
    // Brand Voice; only the network-bound ones are stubbed (the sidecar, Google's property list)
    // and the disk walk, which measures this machine.
    setToolServiceOverrides({
      sidecarAvailable: async () => false,
      appListProperties: async () => ({ connected: true, properties: [] }),
      appStorageSummary: async () => ({ dataDir: "/x", totalBytes: 1024, disk: null, areas: [], scannedAt: "2026-10-12T08:00:00.000Z" }),
    });
    const results: ToolResult[] = [];
    for (const area of ["all", "ai", "data", "google", "crawler", "backups", "storage", "kb", "brand"]) {
      results.push(await runTool("app_status", { area }, ctxFor()));
    }
    results.push(await runTool("app_guide", {}, ctxFor()), await runTool("app_guide", { question: "where do I add my DataForSEO password and API key" }, ctxFor()));
    const everything = JSON.stringify(results);
    for (const secret of [...Object.values(SECRETS), TOKEN, REFRESH, "owner@agency.example", process.env.SEOFY_DATA_DIR!]) {
      assert.ok(!everything.includes(secret), `"${secret}" must never appear in a result`);
    }
    // ...while the booleans behind it are right.
    const all = results[0].summary.note!;
    assert.match(all, /OK · AI source: OpenRouter API key, model openai\/gpt-5\./);
    assert.match(all, /OK · DataForSEO: login set/);
    assert.doesNotMatch(all, /Live X data/, "it's off, and no key turns it on, so there's nothing to say");
    assert.match(all, /NOTE · Images: OpenRouter image models only/);
    assert.match(all, /PROBLEM · Google Analytics: the Google sign-in hasn't granted Analytics access/);
    assert.match(all, /PROBLEM · Advanced crawler: did not start \(pip could not build a wheel\)/);
    assert.match(all, /OK · Database: the embedded database answers\./);
    assert.match(all, /PROBLEM · Backups: no backup has been made and scheduled backups are off/);
    assert.match(all, /set or not set only; their values are never read into chat/);
    for (const r of results) assert.equal(r.raw, undefined, "no raw: the Brain never records a status");
  });

  it("the made-up key never leaves this file, even when something is saved and made searchable in the background", async () => {
    await brainIdle();
    indexed.length = 0;
    const scope = "app-test.example";
    const text = "A trail shoe guide, saved while the made-up key was set. ".repeat(4);
    const nodeId = await recordBrainEvent({ sourceKey: "app-test:1", kind: "note", scope, label: "Made-up key check", summary: text });
    assert.ok(nodeId, "it was saved");
    await brainIdle();
    // The Brain used the key, and this file answered it: that's what used to go to openrouter.ai.
    assert.deepEqual(indexed.map((r) => r.key), [`Bearer ${SECRETS.OPENROUTER_API_KEY}`]);
    assert.match(indexed[0].text, /A trail shoe guide/);
    const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM kb_chunks c JOIN kb_pages p ON p.id = c.page_id WHERE p.url = $1", [`brain://${nodeId}`]);
    assert.ok(rows[0].n > 0, "and it can still be found by its words");
    await db.query("DELETE FROM kb_pages WHERE url = $1", [`brain://${nodeId}`]);
    await db.query("DELETE FROM brain_nodes WHERE scope = $1", [scope]);
    await db.query("DELETE FROM brain_ingested WHERE source_key = $1", ["app-test:1"]);
  });
});

// Not in an `after` hook: an error there is printed, but doesn't make the run fail.
describe("once the made-up keys have gone", () => {
  it("nothing has one, nothing is still using one, and nothing else was asked for, not even in the background", async () => {
    await brainIdle();
    assert.equal(await embeddingsConfigured(), false);
    assert.equal(globalThis.fetch, localOnly, "the real fetch isn't back, so anything late can't leave this computer");
    await assert.rejects(fetch("https://openrouter.ai/api/v1/embeddings"), /tests don't use the internet/);
    assert.deepEqual(strays, []);
  });
});

/* ───────────────────────────── areas ───────────────────────────── */

describe("app_status areas", () => {
  after(() => setToolServiceOverrides(null));

  it("everything fine: no problem, every area reported, version and latest release named", async () => {
    healthy();
    const r = await runTool("app_status", {}, ctxFor());
    assert.equal(r.summary.headline, "App status: nothing needs fixing (RanknestAI 0.6.0)");
    const note = r.summary.note!;
    assert.match(note, /^RanknestAI 0\.6\.0 · latest release v0\.6\.0 "Chat that knows the app" \(12 Oct 2026\), see Dashboard → What's New \(\/whats-new\)\./);
    for (const topic of ["AI source", "Images", "Embeddings", "Database", "DataForSEO", "Search Console", "Google Analytics", "kelmio.example", "Advanced crawler", "Backups", "Storage", "Disk", "Knowledge base", "Brand Voice"]) {
      assert.match(note, new RegExp(`OK · ${topic.replace(".", "\\.")}:`), topic);
    }
    assert.match(note, /Storage: 900 MB in the data folder; biggest: Knowledge base 500 MB, Saved runs 300 MB\./);
    assert.ok(!note.includes("/home/alex"), "the data folder's path stays out");
    assert.match(note, /kelmio\.example: Search Console data last synced 11 Oct 2026 \(yesterday\)\./);
    fitsWhole(r, "healthy");
  });

  it("an area runs its own checks only", async () => {
    const calls = healthy();
    const r = await runTool("app_status", { area: "backups" }, ctxFor());
    assert.match(r.summary.headline, /^App status \(Backups\): nothing needs fixing/);
    const lines = r.summary.note!.split("\n").filter((l) => /^(OK|NOTE|PROBLEM) · /.test(l));
    assert.ok(lines.length >= 1 && lines.every((l) => /^(OK|NOTE|PROBLEM) · Backups: /.test(l)), lines.join("\n"));
    for (const probe of ["appKeysPresent", "appAiSource", "appListProperties", "appStorageSummary", "appKbStats", "getBrain", "sidecarAvailable", "appDatabaseOk"]) {
      assert.equal(calls[probe] ?? 0, 0, `${probe} is not asked for backups`);
    }
    assert.equal(calls.appBackupConfig, 1);

    const kb = await runTool("app_status", { area: "kb" }, ctxFor());
    assert.ok(kb.summary.note!.split("\n").filter((l) => /^(OK|NOTE|PROBLEM) · /.test(l)).every((l) => l.startsWith("OK · Knowledge base: kelmio.example: 120 pages, 900 passages")));
    // An unknown area is the whole report, not an error.
    const odd = await runTool("app_status", { area: "everything please" }, ctxFor());
    assert.match(odd.summary.headline, /^App status: /);
  });

  it("one failing probe reads as 'could not be checked', and the rest still answer", async () => {
    healthy({
      appBackupConfig: async () => {
        throw new Error("EACCES /home/alex/backup-config.json");
      },
    });
    const r = await runTool("app_status", {}, ctxFor());
    assert.match(r.summary.note!, /NOTE · Backups: could not be checked just now\./);
    assert.ok(!r.summary.note!.includes("EACCES"), "the raw error stays out");
    assert.match(r.summary.note!, /OK · Database:/);
  });

  it("no property in the header: property checks say so instead of guessing", async () => {
    healthy();
    const r = await runTool("app_status", {}, ctxFor({ siteUrl: null, property: null, scope: "" }));
    assert.match(r.summary.note!, /NOTE · This chat: no property is selected in the header/);
    assert.match(r.summary.note!, /NOTE · Knowledge base: no property is selected/);
    assert.match(r.summary.note!, /NOTE · Brand Voice: no property is selected/);
  });
});

/* ───────────────────────────── every problem names a real page ───────────────────────────── */

describe("every problem names the page that fixes it", () => {
  after(() => setToolServiceOverrides(null));

  const NO_KEYS = async () => ({
    GOOGLE_CLIENT_ID: false,
    GOOGLE_CLIENT_SECRET: false,
    DATAFORSEO_USERNAME: false,
    DATAFORSEO_PASSWORD: false,
    OPENROUTER_API_KEY: false,
    OPENAI_API_KEY: false,
    GOOGLE_API_KEY: false,
  });

  const scenarios: [string, Over, RegExp[]][] = [
    [
      "nothing set up",
      {
        appDatabaseOk: async () => false,
        appKeysPresent: NO_KEYS,
        appAiSource: async () => ({ provider: "openrouter", model: null }),
        appGoogleAccess: async () => ({ configured: false, analytics: false }),
        sidecarAvailable: async () => false,
        appCrawlerStatus: async () => ({ state: "needs-python" }),
        appBackupConfig: async () => DEFAULT_BACKUP_CONFIG,
        appStorageSummary: async () => ({ dataDir: "/x", totalBytes: 10, disk: { freeBytes: 1024 ** 3, totalBytes: 500 * 1024 ** 3 }, areas: [], scannedAt: "" }),
        appKbStats: async () => ({ pages: 0, chunks: 0, tokens: 0, lastSync: null }),
        getBrain: async () => null,
      },
      [
        /PROBLEM · AI source: OpenRouter is chosen but no OpenRouter key is set.* Fix: Settings → API keys & models \(\/settings\/keys\)\./,
        /PROBLEM · Images: no OpenAI or OpenRouter key.* Fix: Settings → API keys & models \(\/settings\/keys\)\./,
        /NOTE · Embeddings: Keyword search only — add an OpenAI or OpenRouter key for meaning-based search\. Where: Settings → API keys & models \(\/settings\/keys\)\./,
        /PROBLEM · Database: unavailable.* Fix: Settings → System status \(\/settings\/system\)\./,
        /PROBLEM · DataForSEO: no login set.* Fix: Settings → API keys & models \(\/settings\/keys\)\./,
        /PROBLEM · Search Console: no Google OAuth client.* Fix: Settings → API keys & models \(\/settings\/keys\)\./,
        /PROBLEM · Advanced crawler: needs Python 3\.10\+.* Fix: Settings → System status \(\/settings\/system\)\./,
        /PROBLEM · Backups: no backup has been made.* Fix: Settings → Backup & restore \(\/settings\/backup\)\./,
        /PROBLEM · Disk: only 1\.00 GB free.* Fix: Settings → Storage & cleanup \(\/settings\/storage\)\./,
        /NOTE · Knowledge base: kelmio\.example: empty\..* Where: Property → Knowledge Base \(\/kb\)\./,
        /NOTE · Brand Voice: kelmio\.example: not built yet.* Where: Property → Brand Voice \(\/brand-voice\)\./,
      ],
    ],
    [
      "a plan that is signed out, Google disconnected, backups failing, Brand Voice failed",
      {
        appAiSource: async () => ({ provider: "chatgpt", model: "default", plan: { label: "My ChatGPT plan", ready: false, message: "Sign in to your ChatGPT plan again." } }),
        appListProperties: async () => ({ connected: false, properties: [] }),
        appCrawlerStatus: async () => ({ state: "declined" }),
        sidecarAvailable: async () => false,
        appBackupConfig: async () => ({
          ...DEFAULT_BACKUP_CONFIG,
          schedule: { enabled: true, frequency: "weekly", destinations: ["drive"], lastRunAt: null, failures: { drive: { count: 2, lastAt: "2026-10-11T00:00:00.000Z", since: "2026-10-10T00:00:00.000Z", error: "Google Drive is not connected." } } },
          history: [{ at: "2026-10-11T00:00:00.000Z", trigger: "scheduled", ok: false, destinations: [{ id: "drive", ok: false, error: "Google Drive is not connected." }] }],
        }),
        getBrain: async () => ({ status: "error", name: "Kelmio", builtAt: null }) as never,
      },
      [
        /PROBLEM · AI source: My ChatGPT plan is chosen but can't run yet \(Sign in to your ChatGPT plan again\.\).* Fix: Settings → API keys & models \(\/settings\/keys\)\./,
        /PROBLEM · Search Console: Google isn't connected.* Fix: Property → Properties \(\/properties\)\./,
        /PROBLEM · Backups: scheduled backups to Google Drive have failed since 10 Oct 2026: Google Drive is not connected\. Fix: Settings → Backup & restore \(\/settings\/backup\)\./,
        /PROBLEM · Brand Voice: kelmio\.example: the last build failed.* Fix: Property → Brand Voice \(\/brand-voice\)\./,
        /NOTE · Advanced crawler: you chose not to set it up.* Where: Settings → System status \(\/settings\/system\)\./,
      ],
    ],
    [
      "connected without Analytics, the chat's property not in the account, low disk by share",
      {
        appGoogleAccess: async () => ({ configured: true, analytics: false }),
        appListProperties: async () => ({ connected: true, properties: [{ siteUrl: "sc-domain:other.com", displayName: "other.com", type: "Domain", crawlable: true, permissionLevel: "siteOwner", demo: false }] }),
        appStorageSummary: async () => ({ dataDir: "/x", totalBytes: 10, disk: { freeBytes: 3 * 1024 ** 3, totalBytes: 100 * 1024 ** 3 }, areas: [], scannedAt: "" }),
        appKeysPresent: async () => ({ ...(await NO_KEYS()), OPENROUTER_API_KEY: true }),
      },
      [
        /PROBLEM · Google Analytics: .* Fix: Property → Properties \(\/properties\)\./,
        /PROBLEM · kelmio\.example: this chat's property isn't in the connected Google account's list\. Fix: Property → Properties \(\/properties\)\./,
        /PROBLEM · Disk: only 3\.00 GB free of 100 GB.* Fix: Settings → Storage & cleanup \(\/settings\/storage\)\./,
        /NOTE · Images: OpenRouter image models only; carousel AI backgrounds need an OpenAI key\. Where: Settings → API keys & models \(\/settings\/keys\)\./,
      ],
    ],
    [
      "a stale sync, an API source with no model, a crawler that is installed but quiet",
      {
        appLastSync: async () => "2026-10-01T08:00:00.000Z",
        appAiSource: async () => ({ provider: "openai", model: null }),
        sidecarAvailable: async () => false,
        appCrawlerStatus: async () => ({ state: "ready" }),
      },
      [
        /NOTE · kelmio\.example: Search Console data last synced 1 Oct 2026 \(11 days ago\); opening Performance refreshes it\. Where: Dashboard → Performance \(\/dashboard\/performance\)\./,
        /PROBLEM · AI source: OpenAI key is set but no default model is chosen\. Fix: Settings → API keys & models \(\/settings\/keys\)\./,
        /NOTE · Advanced crawler: installed but not answering right now/,
      ],
    ],
  ];

  for (const [name, over, expected] of scenarios) {
    it(name, async () => {
      healthy(over);
      const r = await runTool("app_status", {}, ctxFor());
      const note = r.summary.note!;
      for (const re of expected) assert.match(note, re);
      for (const p of pathsIn(r)) assert.ok(NAV_HREFS.has(p), `${p} is a real page`);
      const problems = note.split("\n").filter((l) => l.startsWith("PROBLEM · "));
      assert.ok(problems.length > 0);
      assert.match(r.summary.headline, new RegExp(`^App status: ${problems.length} problems? — `));
      for (const line of problems) assert.match(line, / Fix: [^()]+ \(\/[a-z0-9/-]*\)\.$/, `"${line}" names its fix`);
      // Problems come first, so a long report never cuts the line the user came for.
      const body = note.split("\n").filter((l) => /^(OK|NOTE|PROBLEM) · /.test(l));
      assert.equal(body.slice(0, problems.length).join("\n"), problems.join("\n"));
      // The card's link opens the first problem's page.
      assert.ok(r.summary.link && NAV_HREFS.has(r.summary.link.href));
      fitsWhole(r, name);
    });
  }
});

/* ───────────────────────────── app_guide ───────────────────────────── */

describe("app_guide", () => {
  after(() => setToolServiceOverrides(null));

  it("with no question: every page and Settings section with its real path, the tools, and the never-do list", async () => {
    healthy();
    const r = await runTool("app_guide", {}, ctxFor());
    const note = r.summary.note!;
    for (const p of APP_PLACES) assert.ok(note.includes(` ${p.href} (`), `${p.href} is listed`);
    assert.match(note, /Settings \(the gear at the bottom of the sidebar\): Profile \/settings/);
    assert.match(note, /What AI chat can do, by area:/);
    assert.match(note, /SEO research: [^\n]*Keyword Research\*/);
    assert.match(note, /Planner & workspace: [^\n]*App status/);
    assert.match(note, /AI chat never: read or write API keys/);
    assert.match(note, /never invent a page or a Settings path/);
    assert.ok(!/\n… \d+ more/.test(note), "nothing was cut");
    assert.match(r.summary.headline, new RegExp(`^App guide: ${APP_PLACES.length} pages, \\d+ chat tools$`));
    assert.equal(r.raw, undefined);
    fitsWhole(r, "guide index");
  });

  const asks: [string, string, RegExp[]][] = [
    ["where do I add my OpenAI key", "/settings/keys", [/AI chat never does this[\s\S]*read or write API keys/]],
    ["how do I turn on weekly backups to Google Drive", "/settings/backup", []],
    ["where is the knowledge base", "/kb", [/Search knowledge base|search_knowledge_base/i]],
    ["my brand colours and fonts", "/brand-voice", []],
    ["where do I see clicks and impressions", "/dashboard/performance", []],
    ["free up disk space", "/settings/storage", []],
    ["can you delete my old chats", "", [/AI chat never does this[\s\S]*delete data/]],
    ["llms.txt", "/ai/llms-txt", []],
  ];
  for (const [question, href, extra] of asks) {
    it(`"${question}"`, async () => {
      healthy();
      const r = await runTool("app_guide", { question }, ctxFor());
      if (href) {
        assert.equal(r.summary.link?.href, href, r.summary.note);
        const p = placeOf(href)!;
        assert.equal(r.summary.headline, `App guide: ${p.section} → ${p.label} (${href})`);
      }
      for (const re of extra) assert.match(r.summary.note!, re);
      for (const p of pathsIn(r)) assert.ok(NAV_HREFS.has(p), `${p} is a real page`);
      fitsWhole(r, question);
    });
  }

  it("nothing matches: says so and hands over the whole index", async () => {
    healthy();
    const r = await runTool("app_guide", { question: "xyzzy plugh" }, ctxFor());
    assert.match(r.summary.headline, /^App guide: no page matches “xyzzy plugh”$/);
    assert.match(r.summary.note!, /Nothing in the app's index matches "xyzzy plugh"\. The whole index instead:/);
    assert.match(r.summary.note!, /\/settings\/keys/);
    fitsWhole(r, "no match");
  });

  it("the never-do list is the gap map's §4, short", () => {
    assert.equal(NEVER_DOES.length, 9);
    for (const n of NEVER_DOES) assert.ok(n.text.length <= 200 && n.words.length > 0);
  });
});
