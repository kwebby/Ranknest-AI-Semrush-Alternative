// Each site's saved results are its own: saving for one client never removes another's. Two sites save
// the same query here, through the functions the app itself uses, on a REAL PGlite in a scratch folder.
// Rows saved before runs had a site (scope NULL) are never replaced or trimmed by a save. Run with the
// code from before the fix (SWAPS), the tests marked "BUG" fail. No network.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

const own = process.env.SEOFY_DATA_DIR ? null : mkdtempSync(path.join(tmpdir(), "ranknest-history-sites-"));
if (own) {
  process.env.SEOFY_DATA_DIR = own;
  process.env.SEOFY_CONFIG_PATH = path.join(own, "no-config.env.local");
}

const { pg } = await import("../../db/pg");
const history = await import("../store");
const ingest = await import("../../brain/ingest");
const { ensureScopesMigrated } = await import("../../brain/migrate");
import type { HistoryTool, SaveHistoryInput } from "../types";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await (await pg())!.query<T>(sql, params)).rows;

/** Whatever a save starts afterwards (the Brain's bookkeeping) has finished. */
async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await sleep(15);
    await ingest.whenIngestIdle();
  }
}

before(async () => {
  // The Brain's one-time split gives old rows a site. Done first, so it can't happen during a test.
  await ensureScopesMigrated();
});

after(async () => {
  if (!own) return;
  await settle();
  // Never close PGlite while a query may be running: it never comes back.
  await (await pg())?.exclusive((raw) => raw.close());
  rmSync(own, { recursive: true, force: true });
});

let n = 0;
let A = "";
let B = "";
let QUERY = "";
beforeEach(() => {
  n += 1;
  A = `client-a${n}.test`;
  B = `client-b${n}.test`;
  QUERY = `trail shoes ${n}`;
});

/** A run saved by the app, as a scheduled refresh (so the Brain doesn't record it). Each gets its own time. */
async function save(scope: string, more: Partial<SaveHistoryInput> = {}): Promise<string> {
  await sleep(4);
  return history.saveHistory({ tool: "keyword", query: QUERY, dedupe: false, scope, data: { n }, trigger: "auto", ...more });
}

/** Which of these ids are still saved. */
async function saved(...ids: string[]): Promise<boolean[]> {
  const there = new Set((await q<{ id: string }>("SELECT id FROM history WHERE id = ANY($1::text[])", [ids])).map((r) => r.id));
  return ids.map((id) => there.has(id));
}

/** A row from before runs had a site. */
async function oldRow(tool: HistoryTool = "keyword", query = QUERY, engine: string | null = null): Promise<string> {
  const id = `old-${n}-${Math.random().toString(36).slice(2)}`;
  await q("INSERT INTO history (id, tool, query, engine, data, created_at, scope) VALUES ($1, $2, $3, $4, 'null'::jsonb, now() - interval '1 day', NULL)", [id, tool, query, engine]);
  return id;
}

/** Runs a limit and keeps its warning out of the output. Returns the warnings. */
async function quietly(work: () => Promise<void>): Promise<string[]> {
  const said: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void said.push(args.join(" "));
  try {
    await work();
  } finally {
    console.warn = warn;
  }
  await settle();
  return said;
}

describe("two sites saving the same query", () => {
  it("BUG: a limit that isn't given a site trims nothing, so one client's save never removes another's runs", async () => {
    const b = await save(B);
    const a = [await save(A), await save(A), await save(A)];
    const said = await quietly(async () => {
      await history.pruneToolHistory("keyword", QUERY, 2);
      await history.pruneHistoryRuns("keyword", QUERY, 1, {});
    });
    assert.deepEqual(await saved(b, ...a), [true, true, true, true], "nothing was trimmed");
    assert.equal(said.length, 2, "and it says so in the log");
  });

  it("each site keeps its own number of runs (pruneToolHistory)", async () => {
    const b = [await save(B), await save(B)];
    const a = [await save(A), await save(A), await save(A)];
    await history.pruneToolHistory("keyword", QUERY, 2, A);
    assert.deepEqual(await saved(...a, ...b), [false, true, true, true, true]);
    await history.pruneToolHistory("keyword", QUERY, 1, B);
    assert.deepEqual(await saved(...a, ...b), [false, true, true, false, true]);
  });

  it("BUG: a site given as its Search Console property is the same site", async () => {
    const b = await save(B);
    const a = [await save(`sc-domain:${A}`), await save(`https://www.${A}/`)];
    await history.pruneToolHistory("keyword", QUERY, 1, `sc-domain:${A}`);
    assert.deepEqual(await saved(...a, b), [false, true, true]);
  });

  it("BUG: each site keeps its own runs of one lookup (pruneHistoryRuns)", async () => {
    const ai = { tool: "serp" as const, engine: "ai_mode" };
    const b = [await save(B, ai), await save(B, ai)];
    const a = [await save(A, ai), await save(A, ai)];
    const desktop = await save(A, { ...ai, engine: "google" });
    await history.pruneHistoryRuns("serp", QUERY, 1, { engine: "ai_mode", scope: A });
    assert.deepEqual(await saved(...a, ...b, desktop), [false, true, true, true, true]);
  });

  it("BUG: looking up the newest run of a lookup for one site never finds another site's", async () => {
    const ai = { tool: "serp" as const, engine: "ai_mode" };
    const a = await save(A, ai);
    await save(B, ai);
    assert.equal((await history.findHistoryRun("serp", QUERY, { engine: "ai_mode", scope: A }))?.id, a);
    assert.equal(await history.findHistoryRun("serp", QUERY, { engine: "ai_mode", scope: `none-${A}` }), null);
  });

  it("saving the same lookup again replaces only that site's earlier run", async () => {
    const a1 = await save(A, { dedupe: true });
    const b1 = await save(B, { dedupe: true });
    const a2 = await save(A, { dedupe: true });
    assert.deepEqual(await saved(a1, b1, a2), [false, true, true]);
  });
});

describe("rows saved before runs had a site", () => {
  it("BUG: saving the same lookup in General never replaces one", async () => {
    const old = await oldRow();
    const general = await save("", { dedupe: true });
    assert.deepEqual(await saved(old, general), [true, true]);
    const again = await save("", { dedupe: true });
    assert.deepEqual(await saved(old, general, again), [true, false, true], "General's own earlier run is replaced as before");
  });

  it("BUG: General's limits never trim one", async () => {
    const old = [await oldRow(), await oldRow("serp", QUERY, "ai_mode")];
    const general = [await save(""), await save(""), await save("", { tool: "serp", engine: "ai_mode" })];
    await history.pruneToolHistory("keyword", QUERY, 1, "");
    await history.pruneHistoryRuns("serp", QUERY, 0, { engine: "ai_mode", scope: "" });
    assert.deepEqual(await saved(...old, ...general), [true, true, false, true, false]);
  });

  it("no site's limit counts or trims one", async () => {
    const old = await oldRow();
    const a = [await save(A), await save(A)];
    await history.pruneToolHistory("keyword", QUERY, 1, A);
    assert.deepEqual(await saved(old, ...a), [true, false, true]);
  });
});
