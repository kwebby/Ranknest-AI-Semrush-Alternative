// Paid AI Responses answers and Prompt Research reports that can't be saved are kept, and saving them
// again is free, for their own site only, and happens once. A real History and Brain (PGlite in a
// temporary folder); Prompt Research's paid lookup is a counted stand-in (../stubs/prompts.ts), and any
// other request fails the test.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, afterEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { demoAnswer, type AiAnswer } from "@/lib/geo/ai-responses";
import { bufferList } from "@/lib/history/buffer";
import { paidResearch } from "../stubs/prompts";

const { pg } = await import("@/lib/db/pg");
const db = (await pg())!;
const { ingestBacklog } = await import("@/lib/brain/ingest");
const { POST: saveRoute } = await import("@/app/api/geo/ai-responses/save/route");
const { POST: researchRoute } = await import("@/app/api/geo/prompt-research/route");
const unsavedRoute = await import("@/app/api/geo/ai-responses/unsaved/route");
const { KEPT_MAX } = await import("@/app/api/geo/ai-responses/kept");

const HERE = "sc-domain:example.com";
const THERE = "sc-domain:other.example";
const keptFolder = () => path.join(process.env.SEOFY_DATA_DIR!, "unsaved-results");

/** Every request fails the test: nothing here may reach a paid service. */
let requests = 0;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  requests += 1;
  throw new Error(`unexpected request: ${String(input)}`);
}) as typeof fetch;

const original = { query: db.query, connect: db.connect };
bufferList();
const buffer = globalThis as unknown as { __seofyBuf: { prepare: (sql: string) => unknown } };
const realBuffer = buffer.__seofyBuf;
/** History can't be written: the database and its temporary store both fail, as on a full disk. */
function historyDown(down: boolean): void {
  if (!down) {
    Object.assign(db, original);
    buffer.__seofyBuf = realBuffer;
    return;
  }
  db.connect = (async () => {
    throw new Error("the disk is full");
  }) as never;
  db.query = (async (sql: string, params?: unknown[]) => {
    if (/INSERT INTO history/i.test(sql)) throw new Error("the disk is full");
    return original.query.call(db, sql, params);
  }) as never;
  buffer.__seofyBuf = {
    prepare: (sql: string) => {
      if (/INSERT/i.test(sql)) throw new Error("the disk is full");
      return (realBuffer.prepare as (s: string) => unknown).call(realBuffer, sql);
    },
  };
}

async function brainDone(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 400));
  for (let i = 0; i < 200 && ingestBacklog() > 0; i++) await new Promise((resolve) => setTimeout(resolve, 25));
}
afterEach(async () => {
  historyDown(false);
  await brainDone();
  await db.query("DELETE FROM history");
  delete (globalThis as { __rnUnsavedResults?: unknown }).__rnUnsavedResults;
  fs.rmSync(keptFolder(), { recursive: true, force: true });
  paidResearch.calls = 0;
});
after(async () => {
  await brainDone();
});

const post = (url: string, body: unknown) => new NextRequest(`http://127.0.0.1${url}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const get = (url: string) => new NextRequest(`http://127.0.0.1${url}`);
const answer = (text: string): AiAnswer => ({ ...demoAnswer("chat_gpt", "best trail shoes", "m"), answer: text, sources: [{ title: "Hill Runner", url: "https://hillrunner.test/shoes" }], cost: 0.03 });
const saveAnswers = async (property: unknown, text = "Hill Runner makes the best trail shoes.") =>
  (await saveRoute(post("/api/geo/ai-responses/save", { property, bundle: { prompt: "best trail shoes", createdAt: new Date().toISOString(), answers: [answer(text)], analysis: null } }))).json();
const research = async (property: unknown, seed = "trail shoes") => {
  const res = await researchRoute(post("/api/geo/prompt-research", { seed, locationName: "United States", languageCode: "en", property }));
  return res.json();
};
const saveAgain = async (tool: string, id: unknown, property: unknown) => {
  const res = await unsavedRoute.POST(post("/api/geo/ai-responses/unsaved", { tool, id, property }));
  return { status: res.status, json: await res.json() };
};
const listed = async (tool: string, property: string) => (await (await unsavedRoute.GET(get(`/api/geo/ai-responses/unsaved?tool=${tool}&property=${encodeURIComponent(property)}`))).json()).unsaved as { id: string; title: string }[];
const rows = async (tool: string) => (await db.query<{ id: string; scope: string | null; meta: { keptId?: string } | null }>("SELECT id, scope, meta FROM history WHERE tool = $1", [tool])).rows;

describe("paid results that can't be saved", () => {
  it("Prompt Research: says it couldn't be saved, keeps the report, and saving it again is free and happens once", async () => {
    historyDown(true);
    const report = await research(HERE);
    assert.deepEqual([paidResearch.calls, report.saveFailed, typeof report.unsaved?.id, report.unsaved?.onDisk, Array.isArray(report.categories)], [1, true, "string", true, true]);
    assert.equal((await rows("promptresearch")).length, 0);
    assert.deepEqual(fs.readdirSync(keptFolder()), [`${report.unsaved.id}.json`]);
    assert.deepEqual((await listed("promptresearch", HERE)).map((r) => [r.id, r.title]), [[report.unsaved.id, "trail shoes"]]);

    // Still down: it's still kept, and nothing is charged.
    assert.equal((await saveAgain("promptresearch", report.unsaved.id, HERE)).status, 500);
    historyDown(false);
    const first = await saveAgain("promptresearch", report.unsaved.id, HERE);
    assert.equal(first.status, 200);
    const again = await saveAgain("promptresearch", report.unsaved.id, HERE);
    assert.deepEqual([again.status, again.json.id], [200, first.json.id], "saving it again finds the same one");
    const saved = await rows("promptresearch");
    assert.deepEqual([saved.length, saved[0].scope, saved[0].meta?.keptId], [1, "example.com", report.unsaved.id]);
    assert.deepEqual([paidResearch.calls, requests, fs.readdirSync(keptFolder()), await listed("promptresearch", HERE)], [1, 0, [], []]);
  });

  it("AI Responses: keeps the paid answers, and saves them once, for free", async () => {
    historyDown(true);
    const failed = await saveAnswers(HERE);
    assert.deepEqual([failed.error, typeof failed.unsaved?.id, failed.unsaved?.onDisk], ["save_failed", "string", true]);
    assert.equal((await rows("airesponses")).length, 0);
    historyDown(false);
    const both = await Promise.all([saveAgain("airesponses", failed.unsaved.id, HERE), saveAgain("airesponses", failed.unsaved.id, HERE)]);
    assert.deepEqual(both.map((b) => b.status), [200, 200]);
    assert.equal(both[0].json.id, both[1].json.id, "two at once share one save");
    const saved = await rows("airesponses");
    assert.deepEqual([saved.length, saved[0].scope, saved[0].meta?.keptId, requests], [1, "example.com", failed.unsaved.id, 0]);
  });

  it("is only listed and saved for its own site, and another site can't save it", async () => {
    historyDown(true);
    const report = await research(HERE);
    historyDown(false);
    assert.deepEqual(await listed("promptresearch", THERE), []);
    assert.deepEqual(await listed("airesponses", HERE), [], "nor for another tool");
    const theirs = await saveAgain("promptresearch", report.unsaved.id, THERE);
    assert.deepEqual([theirs.status, theirs.json.error], [404, "other_property"]);
    assert.deepEqual([(await saveAgain("promptresearch", report.unsaved.id, "sc-domain:not-mine.example")).json.error, (await rows("promptresearch")).length], ["unknown_property", 0]);
    assert.equal((await saveAgain("promptresearch", report.unsaved.id, HERE)).status, 200);
    assert.deepEqual((await saveAgain("promptresearch", report.unsaved.id, THERE)).json.error, "not_kept", "once it's saved, another site still isn't told about it");
  });

  it("is saved once when the first save worked but said it failed, and saves nothing when it can't tell", async () => {
    // The row is written and committed, but the database's answer is lost (History writes on a connection of its own).
    let writing = false;
    db.connect = (async () => {
      const conn = (await original.connect.call(db)) as { query: (sql: string, params?: unknown[]) => Promise<unknown>; release: () => void };
      return {
        query: async (sql: string, params?: unknown[]) => {
          if (/INSERT INTO history/i.test(sql)) writing = true;
          const out = await conn.query(sql, params);
          if (writing && /^\s*COMMIT\b/i.test(sql)) {
            writing = false;
            throw new Error("the database's answer was lost");
          }
          return out;
        },
        release: () => conn.release(),
      };
    }) as never;
    const realPrepare = realBuffer.prepare;
    buffer.__seofyBuf = { prepare: (sql: string) => { if (/INSERT/i.test(sql)) throw new Error("the disk is full"); return (realPrepare as (s: string) => unknown).call(realBuffer, sql); } };
    const failed = await saveAnswers(HERE);
    historyDown(false);
    const before = (await rows("airesponses")).length;
    assert.deepEqual([before, typeof failed.unsaved?.id], [1, "string"], "it's in History, but the route was told it failed");
    // It can't look: nothing is saved.
    db.query = (async (sql: string, params?: unknown[]) => {
      if (/keptId/.test(sql)) throw new Error("the database is down");
      return original.query.call(db, sql, params);
    }) as never;
    const cant = await saveAgain("airesponses", failed.unsaved.id, HERE);
    assert.deepEqual([cant.status, cant.json.error, (await rows("airesponses")).length], [503, "saved_unavailable", before]);
    historyDown(false);
    assert.equal((await saveAgain("airesponses", failed.unsaved.id, HERE)).status, 200);
    assert.equal((await rows("airesponses")).length, before, "found, not saved twice");
  });

  it("there's a limit: when it's full, a new one isn't kept, and the page is told so", async () => {
    historyDown(true);
    for (let i = 0; i < KEPT_MAX; i++) assert.ok((await saveAnswers(HERE, `Answer ${i}`)).unsaved);
    const full = await saveAnswers(HERE, "One more");
    assert.deepEqual([full.error, full.unsaved], ["save_failed", null]);
    assert.equal(fs.readdirSync(keptFolder()).length, KEPT_MAX);
  });
});
