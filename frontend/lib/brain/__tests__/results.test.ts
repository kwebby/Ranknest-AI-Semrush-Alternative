// Brain items and the saved results they come from (../results, ../result-removed), through the functions
// the app itself uses to save, trim and delete results, on a REAL PGlite in a scratch data folder.
//
//   - An item stays while any result it was made from is saved, and says what the newest of them says.
//   - It goes with the last one, and nothing that came only from a deleted result is left anywhere.
//   - Automatic and paused results, and ones from before a Forget, never bring an item back.
//   - Deleting a result and changing its item happen together or not at all.
//   - Databases from before items listed their results keep working.
//
// Every saved result has a made-up word of its own, so a test can look for it everywhere. Deleting people's
// data is checked as carefully as keeping it. Run with the code from before the fix (SWAPS), the tests marked
// "BUG" fail. No network: the one embeddings key is made up, set for one describe(), and its service is a stub.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";

// Every test file here shares one process, so one database: the first file's.
const own = process.env.SEOFY_DATA_DIR ? null : mkdtempSync(path.join(tmpdir(), "ranknest-brain-results-"));
if (own) {
  process.env.SEOFY_DATA_DIR = own;
  process.env.SEOFY_CONFIG_PATH = path.join(own, "no-config.env.local");
}

const { pg } = await import("../../db/pg");
const history = await import("../../history/store");
const buffer = await import("../../history/buffer");
const ingest = await import("../ingest");
const { forgetNode, setBrainPref } = await import("../store");
const { nodeIdFor, runKey } = await import("../normalize");
const { brainKbNamespace } = await import("../scope");
const { getBrainNode } = await import("../graph");
const nodeRoute = await import("../../../app/api/brain/node/[id]/route");
const { chatEvent } = await import("../x-activity");
import type { HistoryTool, SaveHistoryInput } from "../../history/types";
import type { XChat } from "../../x/profiles";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await (await pg())!.query<T>(sql, params)).rows;

/** Everything a save, trim or delete starts afterwards has finished: timers, recording and indexing. */
async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await sleep(15);
    await ingest.whenIngestIdle();
    while (ingest.ingestBacklog() > 0 || ingest.embedBacklog() > 0) await sleep(5);
  }
}

after(async () => {
  if (!own) return;
  await settle();
  // Never close PGlite while a query may be running: it never comes back.
  await (await pg())?.exclusive((raw) => raw.close());
  rmSync(own, { recursive: true, force: true });
});

/* ───────────────────────────── helpers ───────────────────────────── */

const TOOLS: HistoryTool[] = ["keyword", "serp", "backlinks", "domain", "audit", "aivis", "brandperf", "promptresearch", "airesponses", "llms", "chat"];

let unique = 0;
/** A Brain no other test uses, so each test starts empty. */
let SITE = "";
beforeEach(() => {
  unique += 1;
  SITE = `keep${unique}.test`;
});

interface Saved {
  id: string;
  /** Only this result has this word: in its text and its extra details, and in a topic of its own. */
  word: string;
  at: number;
}

let words = 0;
const newWord = () => `zq${String.fromCharCode(97 + (words++ % 26))}${words}word`;

/** Keyword research on "trail shoes", with one topic every result shares and one only this one has. */
const research = (word: string) => ({
  seed: "trail shoes",
  source: word,
  rows: [`trail shoes shared ${SITE}`, `trail shoes ${word}`].map((keyword) => ({ keyword, searchVolume: 10, difficulty: 5 })),
  totals: { count: 2, totalVolume: 20, avgDifficulty: 5 },
});

/** Saves a result as the app does. It isn't recorded yet when this returns: see `save`. */
async function saveOnly(more: Partial<SaveHistoryInput> & { word?: string } = {}): Promise<Saved> {
  const { word = newWord(), ...input } = more;
  // Every result gets a time of its own.
  await sleep(4);
  const id = await history.saveHistory({ tool: "keyword", query: "trail shoes", subtitle: word, dedupe: false, scope: SITE, data: research(word), ...input });
  const [row] = await q<{ created_at: Date }>("SELECT created_at FROM history WHERE id = $1", [id]);
  return { id, word, at: row ? row.created_at.getTime() : 0 };
}

/** Saves a result and waits until the Brain has recorded it. */
async function save(more: Partial<SaveHistoryInput> & { word?: string } = {}): Promise<Saved> {
  const saved = await saveOnly(more);
  await settle();
  return saved;
}

async function remove(...results: Saved[]): Promise<void> {
  for (const r of results) await history.deleteHistoryEntry(r.id);
  await settle();
}

const itemId = (tool: HistoryTool = "keyword", query = "trail shoes", scope = SITE) => nodeIdFor(tool, tool === "chat" ? query : runKey(query), scope);

interface Item {
  label: string;
  summary: string | null;
  ref: string | null;
  href: string | null;
  hits: number;
  has_vector: boolean;
  meta: Record<string, unknown>;
  created_at: Date;
  last_seen_at: Date;
}
const item = async (id = itemId()): Promise<Item | null> =>
  (await q<Item>("SELECT label, summary, ref, href, hits, embedding IS NOT NULL AS has_vector, meta, created_at, last_seen_at FROM brain_nodes WHERE id = $1", [id]))[0] ?? null;
const topics = async (id = itemId()) =>
  (await q<{ target: string }>("SELECT target FROM brain_edges WHERE source = $1 AND kind IN ('mentions','about') ORDER BY target", [id])).map((r) => r.target);
/** What AI chat could find for an item. */
const searchText = async (id = itemId()) =>
  (await q<{ content: string }>("SELECT content FROM kb_chunks WHERE url = $1", [`brain://${id}`])).map((r) => r.content).join("\n");
const isSaved = async (r: Saved) => (await q("SELECT 1 FROM history WHERE id = $1", [r.id])).length > 0;

/** False only for the code from before the fix: its items had no list, and that alone mustn't fail a test. */
const LISTS_RESULTS = "inBrainQueue" in ingest;

const COPIES = ["brain_nodes_pre_scope", "brain_edges_pre_scope"];
/** Everywhere the Brain keeps this text: items, links, AI chat's search text, and the copy from before the split. */
async function traces(text: string): Promise<string[]> {
  const found: string[] = [];
  const copies = (await q<{ t: string }>("SELECT table_name AS t FROM information_schema.tables WHERE table_name = ANY($1::text[])", [COPIES])).map((r) => r.t);
  for (const table of ["brain_nodes", "brain_edges", ...copies]) {
    for (const r of await q<{ x: string }>(`SELECT left(t::text, 160) AS x FROM ${table} t WHERE position($1 in t::text) > 0`, [text])) found.push(`${table}: ${r.x}`);
  }
  for (const table of ["kb_pages", "kb_chunks"]) {
    for (const r of await q<{ url: string }>(`SELECT url FROM ${table} t WHERE (property = 'brain' OR property LIKE 'brain:%') AND position($1 in t::text) > 0`, [text])) found.push(`${table}: ${r.url}`);
  }
  return found;
}
async function assertNoTrace(...gone: Saved[]): Promise<void> {
  for (const r of gone) {
    assert.deepEqual(await traces(r.word), [], `${r.word} is still somewhere`);
    assert.deepEqual(await traces(r.id), [], `the deleted result's id is still somewhere`);
  }
}

/** The item says exactly what these results say, newest last, and nothing about the ones that went. */
async function assertMatches(left: Saved[], gone: Saved[] = [], id = itemId()): Promise<void> {
  const it = await item(id);
  if (!left.length) {
    assert.equal(it, null, "the item goes with its last result");
    assert.equal(await searchText(id), "", "and so does what AI chat could find");
    await assertNoTrace(...gone);
    return;
  }
  assert.ok(it, "the item stays while a result it was made from is saved");
  const newest = left[left.length - 1];
  assert.equal(it.ref, newest.id, "it opens the newest result that's left");
  assert.equal(it.meta.historyId, newest.id);
  assert.equal(it.meta.subtitle, newest.word, "its details are the newest one's");
  assert.equal(it.created_at.getTime(), left[0].at, "first seen: the oldest result that's left");
  assert.equal(it.last_seen_at.getTime(), newest.at, "last seen: the newest result that's left");
  if (LISTS_RESULTS) assert.deepEqual([...((it.meta.fromResults as string[] | undefined) ?? [])].sort(), left.map((r) => r.id).sort(), "its list is the results that are left");
  await assertNoTrace(...gone);
}

const orders = <T>(list: T[]): T[][] => (list.length < 2 ? [list] : list.flatMap((x, i) => orders([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [x, ...rest])));

/* ───────────────────────────── one result ───────────────────────────── */

describe("deleting one saved result", () => {
  it("BUG: deleting the newest keeps the item, as the older result left it", async () => {
    const older = await save();
    const newer = await save();
    assert.match((await item())!.summary!, new RegExp(newer.word));
    // A detail the older result doesn't have, as earlier versions saved.
    await q("UPDATE brain_nodes SET meta = meta || $2::jsonb WHERE id = $1", [itemId(), JSON.stringify({ anEarlierDetail: newer.word })]);
    await remove(newer);

    await assertMatches([older], [newer]);
    const it = (await item())!;
    assert.match(it.summary!, new RegExp(older.word), "its text is the older result's");
    assert.equal(it.hits, 1, "the deleted visit doesn't count");
    const term = (t: string) => nodeIdFor("term", t, SITE);
    assert.deepEqual(await topics(), [term("trail shoes"), term(`trail shoes ${older.word}`), term(`trail shoes shared ${SITE}`)].sort(), "its topics are the older result's again");
    assert.match(await searchText(), new RegExp(older.word), "AI chat finds the older result's text");
  });

  it("BUG: the link goes to the result that's left, not the deleted one's page", async () => {
    const older = await save({ tool: "audit", query: "example.test", data: { report: { target: "example.test" } } });
    const newer = await save({ tool: "audit", query: "example.test", data: { report: { target: "example.test" } } });
    await remove(newer);
    assert.equal((await item(itemId("audit", "example.test")))?.href, `/seo/audit/${older.id}`);
  });

  it("deleting an older one changes the first date and the visits, but not the text, topics, vector or search text", async () => {
    const older = await save();
    const newer = await save();
    await q("UPDATE brain_nodes SET embedding = (SELECT ('[' || string_agg('0.1', ',') || ']')::vector FROM generate_series(1, 1536)) WHERE id = $1", [itemId()]);
    const before = { text: (await item())!.summary, topics: await topics(), search: await searchText() };
    await remove(older);
    await assertMatches([newer], [older]);
    const it = (await item())!;
    assert.deepEqual({ text: it.summary, topics: await topics(), search: await searchText() }, before);
    assert.equal(it.has_vector, true, "a vector that's still right was paid for, so it's kept");
    assert.equal(it.hits, 1);
  });

  it("deleting the last one removes the item, its search text and its own topics, and tells open pages", async () => {
    const only = await save();
    const id = itemId();
    const ownTopic = nodeIdFor("term", `trail shoes ${only.word}`, SITE);
    assert.ok((await item(ownTopic)) && (await searchText()));
    await remove(only);
    await assertMatches([], [only]);
    assert.equal(await item(ownTopic), null);
    const told = (await q<{ key: string }>("SELECT key FROM brain_tombstones WHERE kind = 'node' AND key = ANY($1::text[])", [[id, ownTopic]])).map((r) => r.key);
    assert.deepEqual(told.sort(), [id, ownTopic].sort());
  });

  it("BUG: in every order, with spellings that are the same item, it always matches what's left", async () => {
    const spellings = ["trail shoes", "Trail  Shoes", " TRAIL SHOES "];
    for (const [n, order] of orders([0, 1, 2]).entries()) {
      SITE = `order${n}-${unique}.test`;
      const all: Saved[] = [];
      for (const query of spellings) all.push(await save({ query }));
      await assertMatches(all);
      const gone: Saved[] = [];
      for (const i of order) {
        gone.push(all[i]);
        await remove(all[i]);
        await assertMatches(all.filter((r) => !gone.includes(r)), gone);
      }
    }
  });

  for (const tool of TOOLS) {
    it(`BUG: ${tool}: the item stays for the older result, then goes with it`, async () => {
      const input = { tool, query: tool === "chat" ? `conversation-${unique}` : "example.test", data: null };
      const id = itemId(tool, input.query);
      const older = await save(input);
      const newer = await save(input);
      await assertMatches([older, newer], [], id);
      await remove(newer);
      await assertMatches([older], [newer], id);
      await remove(older);
      await assertMatches([], [older, newer], id);
    });
  }

  it("a topic other items use stays, but no longer shows the deleted result's date", async () => {
    const shared = nodeIdFor("term", "trail shoes", SITE);
    const other = await save({ query: "hiking boots" });
    const mine = await save();
    assert.equal((await item(shared))!.last_seen_at.getTime(), mine.at);
    await remove(mine);
    const left = await item(shared);
    assert.ok(left, "the other search still mentions it");
    assert.deepEqual([left.created_at.getTime(), left.last_seen_at.getTime()], [other.at, other.at]);
  });

  it("a site that's only there for its pages shows their dates", async () => {
    const serp = (word: string, url: string) => ({ tool: "serp" as const, data: { report: { keyword: word, rows: [{ rank: 1, url, domain: "" }] } } });
    const a = await save({ ...serp("a", "https://pages.test/a"), query: "a search" });
    const b = await save({ ...serp("b", "https://pages.test/b"), query: "b search" });
    const site = nodeIdFor("site", "pages.test", SITE);
    // As if the searches had linked only to the pages.
    await q("DELETE FROM brain_edges WHERE target = $1 AND kind <> 'within'", [site]);
    await remove(b);
    const left = await item(site);
    assert.ok(left && (await item(nodeIdFor("page", "https://pages.test/a", SITE))));
    assert.equal(await item(nodeIdFor("page", "https://pages.test/b", SITE)), null);
    assert.deepEqual([left.created_at.getTime(), left.last_seen_at.getTime()], [a.at, a.at]);
  });

  it("an id that isn't a saved result changes nothing", async () => {
    const r = await save();
    await history.deleteHistoryEntry("00000000-0000-4000-8000-000000000000");
    await history.deleteHistoryEntry("");
    await settle();
    await assertMatches([r]);
  });

  it("deleting one that has already been replaced, from a page that still lists it, forgets its text", async () => {
    const mine = await save({ dedupe: true });
    const auto = await save({ dedupe: true, trigger: "auto" });
    assert.ok(!(await isSaved(mine)) && (await item()));
    await remove(mine);
    await assertMatches([], [mine, auto]);
    assert.ok(await isSaved(auto), "the result that replaced it is still saved");
  });

  it("the item's list of results is never sent to the page", async () => {
    await save();
    const node = await getBrainNode(itemId());
    assert.ok(node && !("fromResults" in node.meta));
  });
});

/* ───────────────────────────── results that don't count ───────────────────────────── */

describe("results the Brain never recorded", () => {
  afterEach(async () => {
    await setBrainPref("paused", false);
    ingest.forgetPausedCache();
  });
  const pause = async (on: boolean) => {
    await setBrainPref("paused", on);
    ingest.forgetPausedCache();
  };

  it("an automatic run never brings an item back once the user's own are deleted", async () => {
    const mine = await save();
    const auto = await save({ trigger: "auto" });
    await assertMatches([mine]);
    await remove(mine);
    await assertMatches([], [mine, auto]);
    assert.ok(await isSaved(auto), "the automatic result itself is still saved");
  });

  it("deleting an automatic run leaves the item alone", async () => {
    const mine = await save();
    const auto = await save({ trigger: "auto" });
    await remove(auto);
    await assertMatches([mine], [auto]);
  });

  it("when the item's own results were trimmed, deleting an automatic run keeps it, until the last one goes", async () => {
    const mine = await save();
    const [first, second] = [await save({ trigger: "auto" }), await save({ trigger: "auto" })];
    await history.pruneToolHistory("keyword", "trail shoes", 2, SITE);
    await settle();
    assert.ok(!(await isSaved(mine)) && (await isSaved(first)) && (await isSaved(second)));
    await remove(first);
    assert.equal((await item())?.ref, mine.id, "it was never about that one");
    await remove(second);
    await assertMatches([], [mine, first, second]);
  });

  it("a result saved while remembering was paused never brings one back", async () => {
    const mine = await save();
    await pause(true);
    const paused = await save();
    await pause(false);
    await assertMatches([mine], [paused]);
    await remove(mine);
    await assertMatches([], [mine, paused]);
  });

  it("BUG: deleting one works while remembering is paused, and still keeps what's left", async () => {
    const older = await save();
    const newer = await save();
    await pause(true);
    await remove(newer);
    await assertMatches([older], [newer]);
    await remove(older);
    await assertMatches([], [older, newer]);
  });

  it("a result from before the user chose Forget never comes back", async () => {
    const before = await save();
    await forgetNode(itemId());
    const later = await save();
    await assertMatches([later], [before]);
    await remove(later);
    await assertMatches([], [before, later]);
    assert.ok(await isSaved(before));
  });

  it("BUG: reading history again never brings back what the user chose to forget", async () => {
    const before = await save();
    await forgetNode(itemId());
    const later = await save();
    await ingest.ingestHistoryRow(
      { id: before.id, tool: "keyword", query: "trail shoes", scope: SITE, subtitle: before.word, createdAt: new Date(before.at).toISOString(), data: research(before.word) },
      { refreshOnly: true },
    );
    await settle();
    await assertMatches([later], [before]);
  });

  it("BUG: a chat deleted while its reply is being saved is forgotten", async () => {
    const query = `conversation-${unique}`;
    const id = itemId("chat", query);
    const chat = (word: string) => ({ conversation: { id: query, title: word, messages: [{ role: "user", content: `What about ${word}?` }] } });
    const word = newWord();
    const saved = await save({ tool: "chat", query, word, title: word, dedupe: true, data: chat(word) });
    assert.match((await item(id))!.summary!, new RegExp(word));
    // Saves halfway through a reply replace the saved chat, and the Brain waits for the last one.
    const halfway = await save({ tool: "chat", query, dedupe: true, trigger: "auto", data: chat(newWord()) });
    assert.ok(!(await isSaved(saved)) && (await item(id)), "the item is still the earlier save's");
    await remove(halfway);
    await assertMatches([], [saved, halfway], id);
  });

  it("BUG: one that replaced a recorded result takes the item with it, as the last one saved", async () => {
    const boots = await save({ query: "hiking boots" });
    const mine = await save({ dedupe: true });
    await pause(true);
    const paused = await save({ dedupe: true });
    await pause(false);
    assert.ok(!(await isSaved(mine)) && (await item()), "the item stays, as it did before");
    await remove(paused);
    await assertMatches([], [mine, paused]);
    await assertMatches([boots], [], itemId("keyword", "hiking boots"));
  });
});

/* ───────────────────────────── timing ───────────────────────────── */

describe("deleting while something else is going on", () => {
  it("BUG: a result deleted before the Brain recorded it is never recorded", async () => {
    for (let i = 0; i < 5; i++) {
      const r = await saveOnly();
      await history.deleteHistoryEntry(r.id);
      await settle();
      await assertMatches([], [r]);
    }
  });

  it("BUG: a result deleted halfway through being recorded leaves nothing", async () => {
    const db = (await pg())!;
    const real = db.query;
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    let reached!: () => void;
    const halfway = new Promise<void>((done) => (reached = done));
    // Recording has checked that the result is still saved. Nothing is written yet.
    db.query = (async (text: string, params?: unknown[]) => {
      if (/FROM brain_ingested WHERE source_key = \$1/.test(text) && String(params?.[0]).startsWith("history:")) {
        reached();
        await held;
      }
      return real(text, params);
    }) as typeof db.query;
    try {
      const r = await saveOnly();
      await halfway;
      const deleted = history.deleteHistoryEntry(r.id);
      await sleep(150);
      release();
      await deleted;
      await settle();
      await assertMatches([], [r]);
    } finally {
      release();
      db.query = real;
    }
  });

  it("the same for the newest of several: the item stays as the older one left it", async () => {
    const older = await save();
    const newer = await saveOnly();
    await remove(newer);
    await assertMatches([older], [newer]);
  });

  it("BUG: several deleted at once, while more are saved, leave exactly what's still saved", async () => {
    const all: Saved[] = [];
    for (let i = 0; i < 5; i++) all.push(await save());
    const gone = [all[4], all[1], all[3]];
    const [late] = await Promise.all([saveOnly(), ...gone.map((r) => history.deleteHistoryEntry(r.id))]);
    await settle();
    await assertMatches([all[0], all[2], late], gone);
  });

  it("BUG: a full queue can't skip a delete, and waiting for the queue really waits", async () => {
    const r = await save();
    for (let i = 0; i < 450; i++) {
      void ingest.recordBrainEvent({ sourceKey: `full:${unique}:${i}`, kind: "note", scope: SITE, runKey: `full-${i}`, label: `Note ${i}`, entities: [], track: false });
    }
    assert.ok(ingest.ingestBacklog() >= 400, "the queue is full");
    const deleted = history.deleteHistoryEntry(r.id);
    await ingest.whenIngestIdle();
    assert.ok((await q("SELECT 1 FROM brain_nodes WHERE id = $1", [nodeIdFor("note", "full-399", SITE)])).length, "everything already queued has run");
    await deleted;
    await settle();
    await assertMatches([], [r]);
  });

  describe("with an embeddings key", () => {
    let waiting: (() => void)[] = [];
    let hold = false;
    let asked = 0;
    let previous: typeof fetch;
    before(async () => {
      await settle();
      previous = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url !== "https://api.openai.com/v1/embeddings") throw new Error(`not allowed in this test: ${url}`);
        asked += 1;
        if (hold) await new Promise<void>((done) => waiting.push(done));
        const texts = (JSON.parse(String(init?.body)) as { input: string[] }).input;
        return Response.json({ data: texts.map((_, index) => ({ index, embedding: new Array<number>(1536).fill(0.1) })) });
      }) as typeof fetch;
    });
    beforeEach(() => {
      process.env.OPENAI_API_KEY = "made-up-for-this-test";
      hold = false;
      asked = 0;
    });
    afterEach(async () => {
      hold = false;
      for (const done of waiting.splice(0)) done();
      await settle();
      delete process.env.OPENAI_API_KEY;
    });
    after(() => {
      globalThis.fetch = previous;
    });

    it("BUG: text being indexed for a deleted result is never saved for AI chat to find", async () => {
      const older = await save();
      hold = true;
      const newer = await saveOnly();
      for (let i = 0; i < 200 && !waiting.length; i++) await sleep(10);
      assert.equal(waiting.length, 1, "the newer result's text is waiting on the embeddings service");
      await history.deleteHistoryEntry(newer.id);
      hold = false;
      for (const done of waiting.splice(0)) done();
      await settle();
      await assertMatches([older], [newer]);
      assert.match(await searchText(), new RegExp(older.word));
    });

    /** Remembers everything that's added to AI chat's search text, even if it's removed again. */
    async function watched(work: () => Promise<void>): Promise<string> {
      await q("CREATE TABLE test_added (content text)");
      await q("CREATE OR REPLACE FUNCTION test_note() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO test_added VALUES (NEW.content); RETURN NEW; END $$");
      await q("CREATE TRIGGER test_note AFTER INSERT ON kb_chunks FOR EACH ROW EXECUTE FUNCTION test_note()");
      try {
        await work();
        return (await q<{ content: string }>("SELECT content FROM test_added")).map((r) => r.content).join("\n");
      } finally {
        await q("DROP TRIGGER test_note ON kb_chunks");
        await q("DROP TABLE test_added");
      }
    }
    async function waitingToIndex(): Promise<Saved> {
      hold = true;
      const r = await saveOnly();
      for (let i = 0; i < 200 && !waiting.length; i++) await sleep(10);
      assert.equal(waiting.length, 1, "its text is waiting on the embeddings service");
      return r;
    }
    const answer = async () => {
      hold = false;
      for (const done of waiting.splice(0)) done();
      await settle();
    };

    it("a deleted result's text isn't saved even for a moment, whether its item is rebuilt or goes", async () => {
      const older = await save();
      const newer = await waitingToIndex();
      const rebuilt = await watched(async () => {
        await history.deleteHistoryEntry(newer.id);
        await answer();
      });
      assert.ok(rebuilt.includes(older.word) && !rebuilt.includes(newer.word));
      await assertMatches([older], [newer]);

      SITE = `last-${SITE}`;
      const last = await waitingToIndex();
      const gone = await watched(async () => {
        await history.deleteHistoryEntry(last.id);
        await answer();
      });
      assert.ok(!gone.includes(last.word));
      await assertMatches([], [last]);
    });

    it("a delete can't come between checking what an item says and saving its search text", async () => {
      const older = await save();
      const db = (await pg())!;
      const real = db.query;
      // Deleting the newest rebuilds the item, and deleting the last one removes it.
      for (const left of [[older], []]) {
        if (!left.length) SITE = `last-${SITE}`;
        let release!: () => void;
        const held = new Promise<void>((done) => (release = done));
        let reached!: () => void;
        const checked = new Promise<void>((done) => (reached = done));
        // Indexing has checked that the item still says this. It hasn't saved its search text yet.
        db.query = (async (text: string, params?: unknown[]) => {
          if (/SET meta = meta \|\| \$2::jsonb/.test(text) && params?.[0] === itemId() && String(params[1]).includes("indexedHash")) {
            reached();
            await held;
          }
          return real(text, params);
        }) as typeof db.query;
        try {
          const newer = await saveOnly();
          await checked;
          const deleted = history.deleteHistoryEntry(newer.id);
          await Promise.race([deleted, sleep(500)]);
          db.query = real;
          const later = await watched(async () => {
            release();
            await deleted;
            await q("DELETE FROM test_added");
            assert.equal((await searchText()).includes(newer.word), false, "none of it is left once it's deleted");
            await settle();
          });
          assert.equal(later.includes(newer.word), false, "and none is saved later");
          await assertMatches(left, [newer]);
        } finally {
          release();
          db.query = real;
          await settle();
        }
      }
    });

    it("search text can't be saved again while its item is being forgotten (Forget, on the Brain page)", async () => {
      const r = await waitingToIndex();
      const db = (await pg())!;
      const { query, connect } = db;
      const gate = () => {
        let open!: () => void;
        const opened = new Promise<void>((done) => (open = done));
        return { open, opened };
      };
      const [forgetting, forget, saving, save] = [gate(), gate(), gate(), gate()];
      // Forget has waited for everything already going on, and is about to start.
      db.connect = (async () => {
        forgetting.open();
        await forget.opened;
        return connect();
      }) as typeof db.connect;
      // Forget used to do this without a transaction.
      db.query = (async (text: string, params?: unknown[]) => {
        if (/DISTINCT e\.source AS id FROM brain_edges/.test(text)) {
          forgetting.open();
          await forget.opened;
        }
        // Indexing has checked that the item still says this, and is about to save its search text.
        if (/SET meta = meta \|\| \$2::jsonb/.test(text) && params?.[0] === itemId() && String(params[1]).includes("indexedHash")) {
          saving.open();
          await save.opened;
        }
        return query(text, params);
      }) as typeof db.query;
      try {
        const forgotten = nodeRoute.DELETE(new Request("http://localhost/", { method: "DELETE" }), { params: Promise.resolve({ id: itemId() }) });
        // Never waits forever: with other code that would cancel every test after this one.
        await Promise.race([forgetting.opened, sleep(1000)]);
        hold = false;
        for (const done of waiting.splice(0)) done();
        await Promise.race([saving.opened, sleep(500)]);
        forget.open();
        assert.equal((await forgotten).status, 200);
        save.open();
        await settle();
        assert.equal(await item(), null);
        assert.deepEqual(await traces(r.word), []);
      } finally {
        forget.open();
        save.open();
        Object.assign(db, { query, connect });
        await settle();
      }
    });

    it("a rebuilt item loses the deleted text's vector straight away, not when it's indexed again", async () => {
      const older = await save();
      const newer = await save();
      assert.ok((await item())!.has_vector);
      // Something else is being indexed, so the rebuilt item has to wait.
      hold = true;
      await saveOnly({ query: "hiking boots" });
      for (let i = 0; i < 200 && !waiting.length; i++) await sleep(10);
      await history.deleteHistoryEntry(newer.id);
      const it = (await item())!;
      assert.deepEqual([it.ref, it.has_vector, await searchText()], [older.id, false, ""]);
      await answer();
      await assertMatches([older], [newer]);
    });

    it("rebuilding an item spends nothing, and drops what came from the deleted text", async () => {
      const older = await save();
      // Similar enough to be linked.
      await save({ query: "hiking boots" });
      const newer = await save();
      const similar = () => q("SELECT 1 FROM brain_edges WHERE kind = 'similar' AND (source = $1 OR target = $1)", [itemId()]);
      assert.ok((await item())!.has_vector && (await similar()).length);
      const before = asked;
      await remove(newer);
      assert.equal(asked, before, "no embeddings call");
      await assertMatches([older], [newer]);
      assert.equal((await item())!.has_vector, false, "the vector was the deleted text's");
      assert.equal((await similar()).length, 0, "and so were its links to similar runs");
      assert.match(await searchText(), new RegExp(older.word), "keyword search still finds it");
    });
  });
});

/* ───────────────────────────── limits and replaced results ───────────────────────────── */

describe("results removed to make room for newer ones", () => {
  it("a limit never removes an item or its first date, and later deletes match what's left", async () => {
    const all: Saved[] = [];
    for (let i = 0; i < 4; i++) all.push(await save());
    await history.pruneToolHistory("keyword", "trail shoes", 2, SITE);
    await settle();
    const it = (await item())!;
    assert.equal((await q("SELECT 1 FROM history WHERE scope = $1", [SITE])).length, 2);
    assert.equal(it.ref, all[3].id);
    assert.equal(it.created_at.getTime(), all[0].at, "how far back it remembers doesn't depend on the limit");
    assert.equal(it.hits, 4);

    await remove(all[3]);
    await assertMatches([all[2]], [all[3]]);
    await remove(all[2]);
    await assertMatches([], all);
  });

  it("an item whose results were all trimmed stays, as it always has", async () => {
    const first = await save({ location: "India" });
    const id = nodeIdFor("keyword", runKey("trail shoes", null, "India"), SITE);
    // The same search in another country is another item, but the limit counts them together.
    const second = await save({ location: "Canada" });
    await history.pruneToolHistory("keyword", "trail shoes", 1, SITE);
    await settle();
    assert.ok(!(await isSaved(first)) && (await isSaved(second)));
    assert.equal((await item(id))?.ref, first.id, "still there, with its text");
    // Deleting another country's result has nothing to do with it.
    await remove(second);
    assert.ok(await item(id));
  });

  it("BUG: when the limit removes the newest one, the item is rebuilt from what's left", async () => {
    const found = { bundle: { domain: "example.test", combined: { mentions: 5 } } };
    const empty = { bundle: { domain: "example.test", combined: { mentions: 0 } } };
    const input = { tool: "aivis" as const, query: "example.test::brand" };
    const id = itemId("aivis", input.query);
    const good = await save({ ...input, data: found });
    const nothing = await save({ ...input, data: empty });
    assert.equal((await item(id))!.ref, nothing.id);
    // A report that found nothing never outlasts one that did.
    await history.pruneToolHistory("aivis", input.query, 1, SITE);
    await settle();
    await assertMatches([good], [nothing], id);
  });

  it("rebuilding it doesn't change how far back it remembers", async () => {
    const report = (mentions: number) => ({ bundle: { domain: "example.test", combined: { mentions } } });
    const input = { tool: "aivis" as const, query: "example.test::brand" };
    const [first, second] = [await save({ ...input, data: report(5) }), await save({ ...input, data: report(5) })];
    const nothing = await save({ ...input, data: report(0) });
    await history.pruneToolHistory("aivis", input.query, 1, SITE);
    await settle();
    assert.ok(!(await isSaved(first)) && (await isSaved(second)) && !(await isSaved(nothing)));
    const it = (await item(itemId("aivis", input.query)))!;
    assert.equal(it.ref, second.id);
    assert.deepEqual([it.created_at.getTime(), it.last_seen_at.getTime(), it.hits], [first.at, second.at, 3]);
  });

  it("the same when it's trimmed before the Brain has recorded it", async () => {
    const input = { tool: "aivis" as const, query: "example.test::brand" };
    const good = await save({ ...input, data: { bundle: { domain: "example.test", combined: { mentions: 5 } } } });
    const nothing = await saveOnly({ ...input, data: { bundle: { domain: "example.test", combined: { mentions: 0 } } } });
    await history.pruneToolHistory("aivis", input.query, 1, SITE);
    await settle();
    await assertMatches([good], [nothing], itemId("aivis", input.query));
  });

  it("BUG: narrower limits (pruneHistoryRuns) work the same way", async () => {
    const all: Saved[] = [];
    for (let i = 0; i < 3; i++) all.push(await save({ tool: "serp", query: "shoes", engine: "ai_mode", data: null }));
    const id = nodeIdFor("serp", runKey("shoes", "ai_mode"), SITE);
    await history.pruneHistoryRuns("serp", "shoes", 2, { engine: "ai_mode", scope: SITE });
    await settle();
    assert.equal((await item(id))!.ref, all[2].id);
    await remove(all[2]);
    await assertMatches([all[1]], [all[2]], id);
  });

  for (const [name, prune] of [
    ["pruneToolHistory", () => history.pruneToolHistory("serp", "shoes", 1)],
    ["pruneHistoryRuns", () => history.pruneHistoryRuns("serp", "shoes", 1, {})],
  ] as const) {
    // It used to trim every site's runs together, so another site's newer run could push this one's out.
    it(`${name} with no site trims nothing, and no item changes`, async () => {
      const id = itemId("serp", "shoes");
      const mine = await save({ tool: "serp", query: "Shoes", data: null });
      const newer = await save({ tool: "serp", query: "shoes", data: null });
      const theirs = await save({ tool: "serp", query: "shoes", scope: `other-${SITE}`, data: null });
      const warn = console.warn;
      console.warn = () => undefined;
      try {
        await prune();
      } finally {
        console.warn = warn;
      }
      await settle();
      assert.ok((await isSaved(mine)) && (await isSaved(newer)) && (await isSaved(theirs)));
      assert.equal((await item(id))!.ref, newer.id);
      assert.equal((await item(itemId("serp", "shoes", `other-${SITE}`)))!.ref, theirs.id);
    });
  }

  it("BUG: one replaced by a result saved while the database was unavailable does the same", async () => {
    const other = await save({ query: "Trail Shoes" });
    const mine = await save({ dedupe: true });
    const g = globalThis as { __seofyPg?: unknown };
    const database = g.__seofyPg;
    g.__seofyPg = null;
    const word = newWord();
    const later = await history.saveHistory({ tool: "keyword", query: "trail shoes", subtitle: word, dedupe: true, scope: SITE, data: research(word) });
    await settle();
    assert.ok(buffer.bufferGet(later));
    g.__seofyPg = database;
    // The next use of history moves it into the database.
    assert.ok(await history.getHistoryEntry(later));
    await settle();
    assert.equal(buffer.bufferGet(later), null);
    assert.ok(!(await isSaved(mine)));
    assert.equal((await item())!.ref, other.id);
    assert.deepEqual([...(await traces(mine.word)), ...(await traces(word))], []);
  });

  it("a newer run replaces the older one's text, and deleting it leaves nothing of either", async () => {
    const older = await save({ dedupe: true });
    const newer = await save({ dedupe: true });
    assert.ok(!(await isSaved(older)));
    const it = (await item())!;
    assert.equal(it.ref, newer.id);
    if (LISTS_RESULTS) assert.deepEqual(it.meta.fromResults, [newer.id], "its list doesn't grow with every run");
    assert.equal(it.hits, 2, "both visits still count");
    assert.deepEqual(await traces(older.word), [], "the replaced result's text is gone");
    await remove(newer);
    await assertMatches([], [older, newer]);
  });

  it("BUG: one replaced by a result that isn't recorded leaves the item to the others it was made from", async () => {
    const other = await save({ query: "Trail Shoes" });
    const mine = await save({ dedupe: true });
    const auto = await save({ dedupe: true, trigger: "auto" });
    assert.ok(!(await isSaved(mine)) && (await isSaved(other)));
    const it = (await item())!;
    assert.equal(it.ref, other.id);
    assert.deepEqual([...(await traces(mine.word)), ...(await traces(auto.word))], []);
    await remove(other);
    await assertMatches([], [other, mine, auto]);
  });

  it("BUG: a result is never lost for one that can't be saved", async () => {
    const good = await save({ dedupe: true });
    // Postgres can't store this character in JSON, so this save waits in the buffer instead.
    const bad = await history.saveHistory({ tool: "keyword", query: "trail shoes", dedupe: true, scope: SITE, data: { seed: "trail shoes", note: "\u0000" } });
    try {
      assert.ok(buffer.bufferGet(bad), "it's kept in the buffer");
      assert.ok(await isSaved(good), "the result it would replace is still saved");
    } finally {
      buffer.bufferDelete(bad);
    }
    await settle();
  });
});

/* ───────────────────────────── the write buffer ───────────────────────────── */

describe("results waiting in the write buffer", () => {
  /** A result the database can't take yet. The Brain can still record it. */
  async function buffered(): Promise<Saved> {
    const word = newWord();
    await sleep(4);
    const id = await history.saveHistory({ tool: "keyword", query: "trail shoes", subtitle: word, dedupe: false, scope: SITE, data: { ...research(word), bad: "\u0000" } });
    const row = buffer.bufferGet(id);
    assert.ok(row, "it's in the buffer, not the database");
    await settle();
    return { id, word, at: Date.parse(row.createdAt) };
  }
  afterEach(async () => {
    buffer.bufferClear();
    await settle();
  });

  it("BUG: they support an item like any other, and deleting them works too", async () => {
    const older = await buffered();
    const newer = await save();
    await assertMatches([older, newer]);
    await remove(newer);
    await assertMatches([older], [newer]);
    await remove(older);
    assert.equal(buffer.bufferGet(older.id), null, "gone from the buffer");
    await assertMatches([], [older, newer]);
  });

  it("clearing a tool clears them, and their items", async () => {
    const r = await buffered();
    assert.ok(await item());
    assert.ok((await history.clearHistory("keyword")) >= 1);
    await settle();
    assert.equal(buffer.bufferGet(r.id), null);
    await assertMatches([], [r]);
  });
});

/* ───────────────────────────── whole tools, and separate Brains ───────────────────────────── */

describe("clearing a tool's history", () => {
  it("removes that tool's results and items in every Brain, and no others", async () => {
    const A = SITE;
    const B = `other-${SITE}`;
    const mine = [await save({ scope: A }), await save({ scope: A }), await save({ scope: B }), await save({ scope: "" })];
    const auto = await save({ scope: A, trigger: "auto" });
    const serp = await save({ tool: "serp", query: "shoes", scope: A, data: null });
    const total = Number((await q<{ n: number }>("SELECT count(*)::int AS n FROM history WHERE tool = 'keyword'"))[0].n);
    assert.ok(total >= 5);
    assert.equal(await history.clearHistory("keyword"), total, "the number removed");
    await settle();
    assert.equal((await q("SELECT 1 FROM history WHERE tool = 'keyword'")).length, 0);
    assert.equal((await q("SELECT 1 FROM brain_nodes WHERE kind = 'keyword'")).length, 0);
    await assertNoTrace(...mine, auto);
    await assertMatches([serp], [], itemId("serp", "shoes", A));
  });

  it("also removes an item whose results were all trimmed", async () => {
    const r = await save({ location: "India" });
    await save({ location: "Canada" });
    await history.pruneToolHistory("keyword", "trail shoes", 1, SITE);
    await settle();
    await history.clearHistory("keyword");
    await settle();
    await assertNoTrace(r);
  });

  it("a result saved but not yet recorded isn't recorded afterwards", async () => {
    const r = await saveOnly();
    await history.clearHistory("keyword");
    await settle();
    await assertMatches([], [r]);
  });

  it("BUG: clearing AI chat's history leaves X Master's chats, which are saved somewhere else", async () => {
    const scope = `x:@keeper${unique}`;
    const word = newWord();
    const x = { id: `x-chat-${unique}`, property: scope, title: "Post ideas", updatedAt: new Date().toISOString(), messages: [{ role: "user", content: `Ideas about ${word}` }] } as unknown as XChat;
    await ingest.recordBrainEvent(chatEvent(x)!);
    const xItem = nodeIdFor("chat", x.id, scope);
    const query = `conversation-${unique}`;
    const chat = await save({ tool: "chat", query, data: { conversation: { id: query, messages: [{ role: "user", content: "Hello" }] } } });
    assert.ok((await item(xItem)) && (await item(itemId("chat", query))));
    await history.clearHistory("chat");
    await settle();
    await assertMatches([], [chat], itemId("chat", query));
    assert.ok(await item(xItem), "the X chat is still saved, so its item stays");
    await forgetNode(xItem);
  });

  it("forgets a chat's own tool calls, but not ones another chat made too", async () => {
    const [a, b] = [`conversation-a-${unique}`, `x-b-${unique}`];
    const conversation = (id: string) => ({ conversation: { id, messages: [{ role: "user", content: "Hello" }] } });
    const chat = await save({ tool: "chat", query: a, data: conversation(a) });
    // The other is an X Master chat, so clearing AI chat leaves it.
    const scope = SITE;
    await ingest.recordBrainEvent({ sourceKey: `t:${b}`, kind: "chat", scope, runKey: b, label: "Other chat", entities: [], track: false });
    const call = (key: string, from: string) =>
      ingest.recordBrainEvent({ sourceKey: `t:${key}:${from}`, kind: "tool", scope, runKey: key, label: `Call ${key}`, entities: [{ kind: "term", label: `topic ${key}`, edge: "about" }], derivedFrom: { kind: "chat", key: from }, track: false });
    await call("only-a", a);
    await call("both", a);
    await call("both", b);
    await settle();
    await remove(chat);
    assert.equal(await item(nodeIdFor("tool", "only-a", scope)), null);
    assert.equal(await item(nodeIdFor("term", "topic only-a", scope)), null, "and its own topic");
    assert.ok((await item(nodeIdFor("tool", "both", scope))) && (await item(nodeIdFor("term", "topic both", scope))));
  });

  it("clearing everything removes every tool's results and items", async () => {
    const saved: Saved[] = [];
    for (const tool of TOOLS) saved.push(await save({ tool, query: `all-${unique}`, data: null }));
    const total = Number((await q<{ n: number }>("SELECT count(*)::int AS n FROM history"))[0].n);
    assert.equal(await history.clearHistory(), total);
    await settle();
    assert.equal((await q("SELECT 1 FROM history")).length, 0);
    assert.equal((await q("SELECT 1 FROM brain_nodes WHERE meta ? 'historyId'")).length, 0);
    await assertNoTrace(...saved);
  });
});

describe("each site's Brain is separate", () => {
  it("BUG: deleting one site's results never touches another's, or uses them", async () => {
    const [A, B, GENERAL] = [SITE, `${SITE.replace("keep", "other")}`, ""];
    const query = `separate ${unique}`;
    const at = (scope: string) => itemId("keyword", query, scope);
    const a1 = await save({ scope: A, query });
    const b1 = await save({ scope: B, query });
    const g1 = await save({ scope: GENERAL, query });
    const a2 = await save({ scope: A, query });
    await remove(a2);
    await assertMatches([a1], [a2], at(A));
    await assertMatches([b1], [], at(B));
    await assertMatches([g1], [], at(GENERAL));
    await remove(a1);
    await assertMatches([], [a1, a2], at(A));
    await assertMatches([b1], [], at(B));
    assert.equal((await q("SELECT 1 FROM brain_nodes WHERE scope = $1", [A])).length, 0, "nothing of B's or General's was put in A");
    assert.equal((await q("SELECT 1 FROM kb_pages WHERE property = $1", [brainKbNamespace(A)])).length, 0);
    await remove(b1, g1);
  });
});

/** Clean-up (Settings) of saved results, as its job runs it: one site's, or only older ones. Returns how many went. */
async function cleanUp(opts: { before?: Date } = {}): Promise<number> {
  const { DB_SELECTORS } = await import("../../cleanup/db-targets");
  const found = await DB_SELECTORS.history!({
    db: await pg(),
    property: { all: false, current: { siteUrl: `https://${SITE}/`, scope: SITE, label: SITE } },
    before: opts.before ?? null,
    tools: null,
    protectBackupRefs: new Set<string>(),
    jobId: null,
    now: Date.now(),
  });
  const removed = await found.apply({ check: () => undefined, progress: () => undefined });
  await settle();
  return removed.count;
}

describe("clean-up", () => {
  it("clears one site's results and items, whatever their order, and nothing of another's", async () => {
    const other = `other-${SITE}`;
    const theirs = [await save({ scope: other }), await save({ scope: other })];
    const mine = [await save(), await save(), await save({ query: "Trail  Shoes" }), await save({ trigger: "auto" })];
    const boots = await save({ query: "hiking boots" });
    assert.equal(await cleanUp(), 5);
    assert.deepEqual(await q("SELECT id FROM history WHERE scope = $1", [SITE]), []);
    assert.deepEqual(await q("SELECT id FROM brain_nodes WHERE scope = $1", [SITE]), []);
    await assertMatches([], [...mine, boots]);
    await assertMatches(theirs, [], itemId("keyword", "trail shoes", other));
  });

  it("BUG: clearing only older results keeps the item, as the newer ones left it", async () => {
    const [a, b, c, d] = [await save(), await save(), await save(), await save()];
    assert.equal(await cleanUp({ before: new Date(c.at) }), 2);
    await assertMatches([c, d], [a, b]);
    assert.equal(await cleanUp({ before: new Date(d.at) }), 1);
    await assertMatches([d], [a, b, c]);
    assert.equal(await cleanUp({ before: new Date(d.at + 1) }), 1);
    await assertMatches([], [a, b, c, d]);
  });
});

/* ───────────────────────────── all or nothing ───────────────────────────── */

describe("when something fails", () => {
  /** Makes the database refuse one kind of change, as a full disk or a damaged table would. */
  async function refusing(what: string, table: string, work: () => Promise<void>): Promise<void> {
    await q("CREATE OR REPLACE FUNCTION test_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused by the test'; END $$");
    await q(`CREATE TRIGGER test_refuse BEFORE ${what} ON ${table} FOR EACH ROW EXECUTE FUNCTION test_refuse()`);
    const error = console.error;
    console.error = () => undefined;
    try {
      await work();
    } finally {
      console.error = error;
      await q(`DROP TRIGGER test_refuse ON ${table}`);
    }
  }
  const everything = async () =>
    JSON.stringify([
      await q("SELECT id, label, summary, meta, hits, created_at, last_seen_at FROM brain_nodes WHERE scope = $1 ORDER BY id", [SITE]),
      await q("SELECT source, target, kind FROM brain_edges WHERE source LIKE $1 ORDER BY 1, 2, 3", [`${SITE}::%`]),
      await q("SELECT url, content FROM kb_chunks WHERE property = $1 ORDER BY 1, 2", [brainKbNamespace(SITE)]),
      await q("SELECT id FROM history WHERE scope = $1 ORDER BY id", [SITE]),
    ]);

  const failures: [string, string, string][] = [
    ["the result can't be deleted", "DELETE", "history"],
    ["AI chat's text can't be deleted (an error the Brain's own code ignores)", "DELETE", "kb_pages"],
    ["open pages can't be told (also ignored)", "INSERT OR UPDATE", "brain_tombstones"],
    ["a link can't be deleted", "DELETE", "brain_edges"],
  ];
  for (const [name, what, table] of failures) {
    it(`BUG: ${name}: nothing at all changes, and deleting it again works`, async () => {
      const older = await save();
      const newer = await save();
      for (const [target, left, gone] of [[newer, [older], [newer]], [older, [], [older, newer]]] as [Saved, Saved[], Saved[]][]) {
        const before = await everything();
        await refusing(what, table, async () => {
          await history.deleteHistoryEntry(target.id);
          await settle();
        });
        assert.equal(await everything(), before, "nothing changed");
        await remove(target);
        await assertMatches(left, gone);
      }
    });
  }

  /** What the Brain page's details panel asks for, and what it's told. */
  async function ask(method: "GET" | "DELETE", id = itemId()): Promise<number> {
    const res = await nodeRoute[method](new Request("http://localhost/", { method }), { params: Promise.resolve({ id }) });
    return res.status;
  }

  for (const [name, what, table] of [...failures.slice(1), ["the item can't be deleted", "DELETE", "brain_nodes"]]) {
    it(`BUG: Forget, when ${name}: nothing changes, it never says "forgotten", and trying again works`, async () => {
      const r = await save();
      const before = await everything();
      await refusing(what, table, async () => {
        assert.equal(await ask("DELETE"), 503);
        await settle();
      });
      assert.equal(await everything(), before, "nothing changed");
      assert.equal(await ask("GET"), 200);
      assert.equal(await ask("DELETE"), 200);
      await settle();
      assert.deepEqual([await item(), await searchText()], [null, ""]);
      assert.ok(await isSaved(r), "Forget is only for the Brain: the saved result stays");
      assert.deepEqual([await ask("DELETE"), await ask("GET")], [404, 404]);
    });
  }

  it("BUG: an item that can't be read is never called gone", async () => {
    await save();
    const db = (await pg())!;
    const real = db.query;
    const error = console.error;
    console.error = () => undefined;
    try {
      for (const part of [/FROM brain_nodes n WHERE n\.id = \$1/, /FROM brain_edges e JOIN brain_nodes n/]) {
        db.query = (async (text: string, params?: unknown[]) => {
          if (part.test(text)) throw new Error("refused by the test");
          return real(text, params);
        }) as typeof db.query;
        assert.equal(await ask("GET"), 503);
      }
    } finally {
      db.query = real;
      console.error = error;
    }
    assert.deepEqual([await ask("GET"), await ask("GET", "keyword:never there"), await ask("GET", "no-colon")], [200, 404, 404]);
  });

  it("a route can ask for the error, so its page never says it's deleted (orThrow)", async () => {
    const all = [await save(), await save()];
    const before = await everything();
    await refusing("DELETE", "history", async () => {
      await assert.rejects(history.deleteHistoryEntry(all[1].id, { orThrow: true }), /refused by the test/);
      await assert.rejects(history.clearHistory("keyword", { orThrow: true }), /refused by the test/);
      // Only when it's asked for: clean-up carries on with the rest.
      await history.deleteHistoryEntry(all[1].id);
      assert.equal(await history.clearHistory("keyword"), 0);
    });
    assert.equal(await everything(), before, "nothing changed");
    await history.deleteHistoryEntry(all[1].id, { orThrow: true });
    await history.deleteHistoryEntry("never there", { orThrow: true });
    await settle();
    await assertMatches([all[0]], [all[1]]);
    await remove(all[0]);
  });

  it("BUG: clean-up only counts what it deleted, and what it couldn't delete is as it was", async () => {
    const [older, newer] = [await save(), await save()];
    // Only deleting the newest changes what AI chat can find.
    await refusing("DELETE", "kb_pages", async () => assert.equal(await cleanUp(), 1));
    assert.deepEqual([await isSaved(older), await isSaved(newer)], [false, true]);
    await assertMatches([newer], [older]);
    const before = await everything();
    await refusing("DELETE", "history", async () => assert.equal(await cleanUp(), 0));
    assert.equal(await everything(), before, "nothing changed");
    assert.equal(await cleanUp(), 1);
    await assertMatches([], [older, newer]);
  });

  it("BUG: the item can't be changed: nothing changes, and deleting it again works", async () => {
    const older = await save();
    const newer = await save();
    const before = await everything();
    await refusing("UPDATE OR DELETE", "brain_nodes", async () => {
      await history.deleteHistoryEntry(newer.id);
      await settle();
    });
    assert.equal(await everything(), before);
    await remove(newer);
    await assertMatches([older], [newer]);
  });

  it("BUG: clearing a tool is all or nothing too, and says it removed nothing", async () => {
    const r = await save();
    const before = await everything();
    await refusing("DELETE", "kb_pages", async () => {
      assert.equal(await history.clearHistory("keyword"), 0);
      await settle();
    });
    assert.equal(await everything(), before);
    assert.ok((await history.clearHistory("keyword")) > 0);
    await settle();
    await assertMatches([], [r]);
  });

  it("the database still works afterwards, and other work carries on", async () => {
    const r = await save();
    await refusing("DELETE", "history", async () => {
      await Promise.all([history.deleteHistoryEntry(r.id), q("SELECT 1"), saveOnly({ query: "meanwhile" })]);
      await settle();
    });
    assert.ok(await item(itemId("keyword", "meanwhile")));
  });
});

describe("transactions (../tx)", () => {
  it("an ignored error in the last step still undoes everything, and says so", async () => {
    const { brainDb, inTransaction } = await import("../tx");
    const key = `tx-${unique}`;
    await assert.rejects(
      inTransaction(async () => {
        const db = (await brainDb())!;
        await db.query("INSERT INTO brain_prefs (key, value) VALUES ($1, '1'::jsonb)", [key]);
        await db.query("SELECT * FROM a_table_that_is_not_there").catch(() => undefined);
      }),
    );
    assert.equal((await q("SELECT 1 FROM brain_prefs WHERE key = $1", [key])).length, 0);
  });

  it("one inside another joins it, and work that outlives it goes back to the database", async () => {
    const { brainDb, inTransaction } = await import("../tx");
    const key = `tx-${unique}`;
    let later!: Promise<boolean>;
    await assert.rejects(
      inTransaction(async () => {
        await inTransaction(async () => void (await (await brainDb())!.query("INSERT INTO brain_prefs (key, value) VALUES ($1, '1'::jsonb)", [key])));
        later = sleep(30).then(async () => (await brainDb()) === (await pg()));
        throw new Error("undo all of it");
      }),
      /undo all of it/,
    );
    assert.equal(await later, true, "by then the transaction's connection is someone else's");
    assert.equal((await q("SELECT 1 FROM brain_prefs WHERE key = $1", [key])).length, 0);
    assert.equal(await brainDb(), await pg(), "outside one, it's the database");
  });
});

/* ───────────────────────────── older databases ───────────────────────────── */

describe("items from before they listed their results", () => {
  afterEach(async () => {
    for (const table of COPIES) await q(`DROP TABLE IF EXISTS ${table}`);
  });

  /** What an item looked like before: only the last result's id. */
  const old = () => q("UPDATE brain_nodes SET meta = meta - 'fromResults' WHERE scope = $1 OR ($1 = '' AND scope IS NULL)", [SITE]);

  it("BUG: deleting the newest, or any other, keeps the item while one is left", async () => {
    for (const [n, order] of orders([0, 1, 2]).entries()) {
      SITE = `old${n}-${unique}.test`;
      const all = [await save(), await save(), await save()];
      await old();
      const gone: Saved[] = [];
      for (const i of order) {
        gone.push(all[i]);
        await remove(all[i]);
        await assertMatches(all.filter((r) => !gone.includes(r)), gone);
      }
    }
  });

  it("the list is worked out once, kept, and changes nothing else", async () => {
    const a = await save();
    const b = await save({ query: "TRAIL shoes" });
    await old();
    const columns = "id, label, summary, meta - 'fromResults' AS meta, hits, created_at, last_seen_at, touched_at";
    const look = async () => JSON.stringify(await q(`SELECT ${columns} FROM brain_nodes WHERE scope = $1 ORDER BY id`, [SITE]));
    const before = await look();
    const { resultItem, resultsOf } = await import("../results");
    const list = async () => ingest.inBrainQueue(async () => resultsOf((await resultItem(itemId()))!));
    assert.deepEqual((await list()).sort(), [a.id, b.id].sort());
    assert.equal(await look(), before);
    assert.deepEqual([...((await item())!.meta.fromResults as string[])].sort(), [a.id, b.id].sort());
    // Kept, so what's saved later can't change it.
    await q("UPDATE history SET query = 'something else' WHERE id = $1", [a.id]);
    assert.deepEqual((await list()).sort(), [a.id, b.id].sort());
  });

  it("BUG: a new result joins the ones that were already there", async () => {
    const a = await save();
    const b = await save();
    await old();
    const c = await save();
    await assertMatches([a, b, c]);
    await remove(c);
    await assertMatches([a, b], [c]);
  });

  it("a result from before a Forget, an automatic one, and one the Brain hasn't read yet aren't part of it", async () => {
    const forgotten = await save();
    await forgetNode(itemId());
    const mine = await save();
    const auto = await save({ trigger: "auto" });
    await old();
    const unread = newWord();
    await q("INSERT INTO history (id, tool, query, data, created_at, scope, subtitle) VALUES ($1, 'keyword', 'trail shoes', '{}'::jsonb, $2, $3, $4)", [`unread-${unique}`, new Date(mine.at), SITE, unread]);
    await remove(mine);
    await assertMatches([], [forgotten, mine, auto]);
    assert.deepEqual(await traces(unread), []);
  });

  it("automatic runs and other lookups aren't part of it, even when the visits would allow them", async () => {
    const trimmed = [await save(), await save()];
    const a = await save();
    const auto = await save({ trigger: "auto" });
    const boots = await save({ query: "hiking boots" });
    const b = await save();
    await q("DELETE FROM history WHERE id = ANY($1::text[])", [trimmed.map((r) => r.id)]);
    await old();
    assert.equal((await item())!.hits, 4);
    await remove(b);
    await assertMatches([a], [b]);
    await remove(a);
    await assertMatches([], [a, b, auto, ...trimmed]);
    assert.equal((await item(itemId("keyword", "hiking boots")))?.ref, boots.id);
  });

  it("when some were never recorded and nothing says which, only the certain ones count", async () => {
    const first = await save();
    await setBrainPref("paused", true);
    ingest.forgetPausedCache();
    const paused = await save();
    await setBrainPref("paused", false);
    ingest.forgetPausedCache();
    const last = await save();
    await old();
    await remove(last);
    await assertMatches([first], [last, paused]);
    await remove(first);
    await assertMatches([], [first, last, paused]);
  });

  it("BUG: an item whose dates were changed since still keeps its results", async () => {
    const a = await save();
    const b = await save();
    await old();
    await q("UPDATE brain_nodes SET created_at = '2026-06-01', last_seen_at = '2026-06-02' WHERE id = $1", [itemId()]);
    await remove(b);
    await assertMatches([a], [b]);
  });

  it("BUG: a database from before Brains were split keeps the item, and its copy keeps nothing that was deleted", async () => {
    SITE = "";
    const query = `before the split ${unique}`;
    const id = itemId("keyword", query, "");
    const older = await save({ query });
    const newer = await save({ query });
    await old();
    // As it was: no Brain named anywhere, no split done, and no copy yet.
    for (const table of COPIES) await q(`DROP TABLE IF EXISTS ${table}`);
    await q("UPDATE brain_nodes SET scope = NULL WHERE scope = ''");
    await q("UPDATE history SET scope = NULL WHERE scope = ''");
    await q("DELETE FROM brain_prefs WHERE key = 'scopeVersion'");
    (globalThis as { __brainScopeMigration?: unknown }).__brainScopeMigration = undefined;

    // Deleting it splits the Brain first, which keeps a copy of it as it was.
    await remove(newer);
    await assertMatches([older], [newer], id);
    assert.ok((await q("SELECT 1 FROM brain_nodes_pre_scope")).length > 0, "the split kept a copy");
    assert.equal((await q("SELECT 1 FROM brain_nodes WHERE scope IS NULL")).length, 0);
    await remove(older);
    await assertMatches([], [older, newer], id);
  });

  it("the copy keeps a topic while any site still uses it", async () => {
    const other = `other-${SITE}`;
    const mine = await save();
    const theirs = await save({ scope: other });
    // Only these two Brains have it. Other tests' Brains have "trail shoes" itself.
    const topic = `trail shoes shared ${SITE}`;
    const term = `term:${topic}`;
    await q("CREATE TABLE brain_nodes_pre_scope AS SELECT * FROM brain_nodes WHERE false");
    await q("CREATE TABLE brain_edges_pre_scope AS SELECT * FROM brain_edges WHERE false");
    await q("INSERT INTO brain_nodes_pre_scope SELECT * FROM brain_nodes WHERE id = $1", [nodeIdFor("term", topic, SITE)]);
    await q("UPDATE brain_nodes_pre_scope SET id = $1, scope = NULL", [term]);
    const inCopy = async () => (await q("SELECT 1 FROM brain_nodes_pre_scope WHERE id = $1", [term])).length;
    await remove(mine);
    assert.equal(await inCopy(), 1, "the other site still uses it");
    await remove(theirs);
    assert.equal(await inCopy(), 0);
  });
});

describe("working out an older item's results (likelyResults)", () => {
  const day = (n: number) => new Date(Date.UTC(2026, 5, n)).toISOString();
  const result = (id: string, n: number, recorded = true) => ({ id, createdAt: day(n), recorded });
  const likely = async (node: { hits: number; first: number; last: number; own: string | null; kind?: HistoryTool }, results: ReturnType<typeof result>[]) => {
    const { likelyResults } = await import("../results");
    return likelyResults({ kind: node.kind ?? "keyword", hits: node.hits, createdAt: day(node.first), lastSeenAt: day(node.last), historyId: node.own }, results).sort();
  };

  it("takes every recorded result inside its dates", async () => {
    assert.deepEqual(await likely({ hits: 3, first: 1, last: 5, own: "c" }, [result("a", 1), result("b", 3), result("c", 5)]), ["a", "b", "c"]);
    assert.deepEqual(await likely({ hits: 9, first: 1, last: 5, own: "gone" }, [result("a", 2)]), ["a"], "its own result can be gone");
    assert.deepEqual(await likely({ hits: 1, first: 1, last: 1, own: null }, []), []);
  });

  it("leaves out any outside its dates, or never recorded", async () => {
    assert.deepEqual(await likely({ hits: 9, first: 3, last: 5, own: "c" }, [result("before", 2), result("c", 5), result("after", 6), result("skipped", 4, false)]), ["c"]);
  });

  it("always includes its own result, even when the Brain was closed before it marked it", async () => {
    assert.deepEqual(await likely({ hits: 1, first: 5, last: 5, own: "c" }, [result("c", 5, false)]), ["c"]);
  });

  it("with more results than visits, keeps only the certain ones", async () => {
    const four = [result("a", 1), result("b", 2), result("c", 3), result("d", 5)];
    assert.deepEqual(await likely({ hits: 3, first: 1, last: 5, own: "d" }, four), ["a", "d"]);
    assert.deepEqual(await likely({ hits: 3, first: 1, last: 5, own: "b" }, four), ["a", "b", "d"]);
    assert.deepEqual(await likely({ kind: "chat", hits: 1, first: 1, last: 5, own: "d" }, four), ["a", "b", "c", "d"], "a chat counts once, however often it's saved");
  });

  it("doesn't use dates that can't be right", async () => {
    const two = [result("a", 10), result("b", 20)];
    assert.deepEqual(await likely({ hits: 2, first: 1, last: 2, own: "b" }, two), ["a", "b"]);
    assert.deepEqual(await likely({ hits: 1, first: 1, last: 2, own: "b" }, two), ["b"], "and then only its own is certain");
  });
});
