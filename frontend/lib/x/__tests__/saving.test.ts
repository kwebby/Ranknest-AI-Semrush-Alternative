// X Master's saves and deletes can't lose work, on a REAL PGlite in a scratch data folder. An old copy
// never replaces a newer one, sending a first save twice makes one draft, a late save can't bring back
// what was deleted, publishing changes only the status, and a delete that can't finish deletes nothing
// and says why. Nothing real is reached: embeddings are a stub the test finishes by hand.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-x-saving-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");

const { pg } = await import("../../db/pg");
const { addSamples, deleteChat, deleteDraft, getChat, getDraft, getProfile, listChats, listDrafts, saveChat, saveDraft, saveProfile, upsertTracker } = await import("../profiles");
const { listAssets, upsertAsset, setAssetStatus } = await import("../assets");
const { upsertPage } = await import("../../kb/store");
const assets = await import("../../../app/api/x/assets/route");
const chats = await import("../../../app/api/x/chats/route");
const drafts = await import("../../../app/api/x/drafts/route");
const ideas = await import("../../../app/api/x/ideas/route");
const profiles = await import("../../../app/api/x/profiles/route");
const publish = await import("../../../app/api/x/publish/route");
const trackers = await import("../../../app/api/x/trackers/route");

const P = "x:@savingtester";
const OTHER = "x:@someoneelse";
/** Holds the embeddings call, so a test can do something while publishing indexes. */
let duringEmbedding: (() => Promise<void>) | null = null;

before(() => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input instanceof Request ? input.url : input), "https://api.openai.com/v1/embeddings", "nothing else may be reached");
    const run = duringEmbedding;
    duringEmbedding = null;
    await run?.();
    const texts = (JSON.parse(String(init?.body)) as { input: string[] }).input;
    return Response.json({ data: texts.map((_, index) => ({ index, embedding: new Array(1536).fill(0) })) });
  }) as typeof fetch;
});
after(async () => {
  const db = (await pg().catch(() => null)) as { end(): Promise<void> } | null;
  await db?.end().catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true });
});
afterEach(() => {
  delete process.env.OPENAI_API_KEY;
});

const json = (body: unknown, method = "POST") => new Request("http://localhost:7171/api/x", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const at = (query: string, method = "GET") => new Request(`http://localhost:7171/api/x?${query}`, { method });
const read = async (res: Response) => ({ status: res.status, body: (await res.json()) as Record<string, any> });
const query = async (sql: string, args: unknown[] = []) => (await pg())!.query(sql, args);
const count = async (table: string, property: string) => Number((await query(`SELECT count(*) AS n FROM ${table} WHERE property=$1`, [property])).rows[0].n);

/** Makes every delete from a table fail, as a damaged or locked table would. */
async function withBrokenDeletes(table: string, run: () => Promise<void>) {
  await query("CREATE OR REPLACE FUNCTION no_delete() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'the disk is full'; END; $$ LANGUAGE plpgsql");
  await query(`CREATE TRIGGER broken BEFORE DELETE ON ${table} FOR EACH ROW EXECUTE FUNCTION no_delete()`);
  try {
    await run();
  } finally {
    await query(`DROP TRIGGER broken ON ${table}`);
  }
}

describe("saving a draft", () => {
  it("sent twice, the first save makes one draft, and says what's there", async () => {
    const id = randomUUID();
    const first = await read(await drafts.POST(json({ id, create: true, property: P, tweets: [{ text: "One" }] })));
    assert.deepEqual([first.status, first.body.draft.id], [200, id]);
    const again = await read(await drafts.POST(json({ id, create: true, property: P, tweets: [{ text: "Two" }] })));
    assert.deepEqual([again.status, again.body.error, again.body.draft.tweets], [409, "changed", [{ text: "One" }]]);
    assert.deepEqual((await listDrafts(P)).map((d) => d.id), [id]);
    await deleteDraft(id);
  });

  it("changes only the version it was opened at, so an old copy can't undo newer work", async () => {
    const opened = (await saveDraft({ property: P, tweets: [{ text: "Old" }], status: "scheduled", scheduledAt: "2026-12-02T14:30:15.123Z" }))!;
    // Versions are told apart by the millisecond, and a computer can save twice in one.
    await new Promise((r) => setTimeout(r, 2));
    const newer = (await saveDraft({ id: opened.id, property: P, tweets: [{ text: "Newer" }], scheduledAt: "2026-12-05T10:00:00.000Z" }))!;
    const late = await read(await drafts.POST(json({ id: opened.id, property: P, expect: opened.updatedAt, tweets: [{ text: "Old copy" }], scheduledAt: opened.scheduledAt })));
    assert.deepEqual([late.status, late.body.error], [409, "changed"]);
    assert.deepEqual(late.body.draft, JSON.parse(JSON.stringify(newer)), "it comes back as it is now");
    assert.deepEqual(await getDraft(opened.id), newer);
    const now = await read(await drafts.POST(json({ id: opened.id, property: P, expect: newer.updatedAt, tweets: [{ text: "Mine" }], scheduledAt: opened.scheduledAt })));
    assert.deepEqual([now.status, now.body.draft.tweets, now.body.draft.scheduledAt], [200, [{ text: "Mine" }], "2026-12-02T14:30:15.123Z"]);
    await deleteDraft(opened.id);
  });

  it("never brings back a deleted draft, or touches another profile's", async () => {
    const mine = (await saveDraft({ property: P, tweets: [{ text: "Mine" }] }))!;
    await deleteDraft(mine.id);
    assert.deepEqual((({ status, body }) => [status, body.error])(await read(await drafts.POST(json({ id: mine.id, property: P, expect: mine.updatedAt, tweets: [{ text: "Back" }] })))), [404, "gone"]);
    assert.equal(await getDraft(mine.id), null);
    const theirs = (await saveDraft({ property: OTHER, tweets: [{ text: "Theirs" }] }))!;
    for (const how of [{ create: true }, { expect: theirs.updatedAt }]) {
      const res = await read(await drafts.POST(json({ id: theirs.id, property: P, ...how, tweets: [{ text: "Mine" }] })));
      assert.deepEqual([res.status, res.body.error, "draft" in res.body], [404, "gone", false]);
    }
    assert.deepEqual((await getDraft(theirs.id))!.tweets, [{ text: "Theirs" }]);
    await deleteDraft(theirs.id);
  });

  it("keeps every field of every post: all its pictures, a video's own fields, and any it doesn't know", async () => {
    const tweets = [
      { text: "", assetIds: ["/api/thumbs/file?name=a.png", "https://old.example/b.png"], altText: "Boots" },
      { text: "Hook\n\nScript", video: { mode: "showcase" as const, hook: "Hook", script: "Script", showcase: "1. Boots" }, later: { a: 1 } },
    ];
    const saved = (await saveDraft({ property: P, kind: "thread", tweets }))!;
    assert.deepEqual((await getDraft(saved.id))!.tweets, tweets);
    await deleteDraft(saved.id);
  });

  it("is read by its id, whatever its place in the list, and only by its own profile", async () => {
    const d = (await saveDraft({ property: P, tweets: [{ text: "Find me" }] }))!;
    assert.equal((await read(await drafts.GET(at(`property=${encodeURIComponent(P)}&id=${d.id}`)))).body.draft.id, d.id);
    for (const q of [`property=${encodeURIComponent(OTHER)}&id=${d.id}`, `property=${encodeURIComponent(P)}&id=${randomUUID()}`, `property=${encodeURIComponent(P)}&id=nope`]) {
      assert.deepEqual(await read(await drafts.GET(at(q))), { status: 200, body: { draft: null } }, q);
    }
    await deleteDraft(d.id);
  });
});

describe("publishing", () => {
  it("changes only the status: an edit and a new time saved while it indexes are kept", async () => {
    process.env.OPENAI_API_KEY = "test-openai-key";
    const d = (await saveDraft({ property: P, tweets: [{ text: "Before" }], status: "scheduled", scheduledAt: "2026-12-02T14:30:00.000Z" }))!;
    duringEmbedding = async () => {
      await saveDraft({ id: d.id, property: P, tweets: [{ text: "Edited meanwhile" }], status: "scheduled", scheduledAt: "2026-12-03T09:00:00.000Z" });
    };
    const res = await read(await publish.POST(json({ property: P, ids: [d.id] })));
    assert.deepEqual([res.status, res.body.published, res.body.missed], [200, 1, 0]);
    const after = (await getDraft(d.id))!;
    assert.deepEqual([after.status, after.tweets, after.scheduledAt], ["posted", [{ text: "Edited meanwhile" }], "2026-12-03T09:00:00.000Z"]);
    assert.ok(after.postedAt);
    const back = await read(await publish.POST(json({ property: P, ids: [d.id], published: false })));
    assert.deepEqual([back.body.unpublished, back.body.missed], [1, 0]);
    assert.deepEqual([(await getDraft(d.id))!.status, (await getDraft(d.id))!.scheduledAt], ["scheduled", "2026-12-03T09:00:00.000Z"]);
    await deleteDraft(d.id);
  });

  it("says how many it couldn't mark, and never that it marked one that's gone", async () => {
    process.env.OPENAI_API_KEY = "test-openai-key";
    const d = (await saveDraft({ property: P, tweets: [{ text: "Going" }] }))!;
    duringEmbedding = async () => void (await deleteDraft(d.id));
    const res = await read(await publish.POST(json({ property: P, ids: [d.id] })));
    assert.deepEqual([res.body.published, res.body.missed], [0, 1]);
    assert.equal(await getDraft(d.id), null, "it isn't brought back");
    const none = await read(await publish.POST(json({ property: P, ids: [d.id] })));
    assert.deepEqual([none.status, none.body.error], [404, "nothing"]);
    assert.ok(none.body.message);
  });
});

describe("saving a conversation", () => {
  const says = (...words: string[]) => words.map((content, i) => ({ role: i % 2 ? ("assistant" as const) : ("user" as const), content }));

  it("never replaces another, an old copy never replaces a newer one, and a late save can't bring one back", async () => {
    const id = randomUUID();
    const first = await read(await chats.POST(json({ id, create: true, property: P, messages: says("Hi", "Hello") })));
    assert.deepEqual([first.status, first.body.chat.id], [200, id]);
    const other = await read(await chats.POST(json({ id, create: true, property: P, messages: says("Another chat") })));
    assert.deepEqual([other.status, other.body.error, other.body.chat.messages], [409, "changed", says("Hi", "Hello")]);

    const newer = (await saveChat({ id, property: P, messages: says("Hi", "Hello", "More", "Sure") }))!;
    const late = await read(await chats.POST(json({ id, expect: first.body.chat.updatedAt, property: P, messages: says("Hi", "Old") })));
    assert.deepEqual([late.status, late.body.chat.messages], [409, says("Hi", "Hello", "More", "Sure")]);
    assert.deepEqual((await getChat(id))!.messages, newer.messages);

    await deleteChat(id);
    const gone = await read(await chats.POST(json({ id, expect: newer.updatedAt, property: P, messages: says("Hi", "Back") })));
    assert.deepEqual([gone.status, gone.body.error], [404, "gone"]);
    assert.deepEqual(await listChats(P), []);
  });
});

describe("a delete that can't finish", () => {
  const X = "x:@wholeornothing";
  const TABLES = ["x_samples", "x_trackers", "x_drafts", "x_chats", "kb_pages", "kb_chunks", "x_profiles"];
  const fill = async () => {
    await saveProfile(X, { name: "Whole", handle: "wholeornothing" } as never);
    await addSamples(X, [{ text: "A sample" }] as never);
    await upsertTracker({ property: X, kind: "topic", target: "boots", label: null, enabled: false, intervalMinutes: 1440 });
    await saveDraft({ property: X, tweets: [{ text: "A draft" }] });
    await saveChat({ property: X, messages: [{ role: "user", content: "Hi" }] });
    await upsertPage({
      property: X, url: "x:asset/1", title: "A page", contentHash: "h", lastmod: Date.now(), etag: null, wordCount: 2, tokenCount: 2,
      chunks: [{ headingPath: "A", content: "A page", tokenCount: 2, chunkIndex: 0, embedding: null }], sourceKind: "text",
    } as never);
  };
  const counts = () => Promise.all(TABLES.map((t) => count(t, X)));

  it("deletes none of a profile, and says why. Once it can, it deletes all of it", async () => {
    await fill();
    const full = await counts();
    assert.ok(full.every((n) => n === 1), full.join());
    for (const table of ["x_chats", "kb_pages", "x_profiles"]) {
      await withBrokenDeletes(table, async () => {
        const res = await read(await profiles.DELETE(at(`property=${encodeURIComponent(X)}`, "DELETE")));
        assert.deepEqual([res.status, res.body.ok, res.body.error], [500, undefined, "failed"], table);
        assert.match(res.body.message, /the disk is full/);
      });
      assert.deepEqual(await counts(), full, `${table}: nothing was deleted`);
    }
    // A table a failed migration never made mustn't keep the profile here for ever.
    await query("ALTER TABLE x_samples RENAME TO x_samples_away");
    const res = await read(await profiles.DELETE(at(`property=${encodeURIComponent(X)}`, "DELETE"))).finally(() => query("ALTER TABLE x_samples_away RENAME TO x_samples"));
    assert.deepEqual(res, { status: 200, body: { ok: true } });
    assert.equal(await getProfile(X), null);
    assert.deepEqual((await counts()).slice(1), full.slice(1).map(() => 0));
  });

  it("keeps a source listed while it's still in the brain", async () => {
    const asset = (await upsertAsset({ property: X, kind: "text", label: "Notes", sha256: "s1" }))!;
    await setAssetStatus(asset.id, "ready", { kbUrl: "x:asset/notes" });
    await upsertPage({
      property: X, url: "x:asset/notes", title: "Notes", contentHash: "h", lastmod: Date.now(), etag: null, wordCount: 1, tokenCount: 1,
      chunks: [{ headingPath: "A", content: "Notes", tokenCount: 1, chunkIndex: 0, embedding: null }], sourceKind: "text",
    } as never);
    await withBrokenDeletes("kb_pages", async () => {
      const res = await read(await assets.DELETE(at(`id=${asset.id}`, "DELETE")));
      assert.deepEqual([res.status, res.body.error], [500, "failed"]);
    });
    assert.deepEqual([(await listAssets(X)).length, await count("kb_pages", X), await count("kb_chunks", X)], [1, 1, 1]);
    assert.deepEqual(await read(await assets.DELETE(at(`id=${asset.id}`, "DELETE"))), { status: 200, body: { ok: true } });
    assert.deepEqual([(await listAssets(X)).length, await count("kb_pages", X), await count("kb_chunks", X)], [0, 0, 0]);
  });

  it("says so, for every delete and change, when the rows can't be deleted or the database isn't there", async () => {
    const draft = (await saveDraft({ property: X, tweets: [{ text: "Keep" }] }))!;
    const chat = (await saveChat({ property: X, messages: [{ role: "user", content: "Keep" }] }))!;
    const tracker = (await upsertTracker({ property: X, kind: "topic", target: "keep", label: null, enabled: false, intervalMinutes: 1440 }))!;
    const asset = (await upsertAsset({ property: X, kind: "text", label: "Keep", sha256: "s2" }))!;
    const tries: [what: string, table: string | null, run: () => Promise<Response>][] = [
      ["draft", "x_drafts", () => drafts.DELETE(at(`id=${draft.id}`, "DELETE"))],
      ["chat", "x_chats", () => chats.DELETE(at(`id=${chat.id}`, "DELETE"))],
      ["tracker", "x_trackers", () => trackers.DELETE(at(`id=${tracker.id}`, "DELETE"))],
      ["source", "x_assets", () => assets.DELETE(at(`id=${asset.id}`, "DELETE"))],
      ["profile", null, () => profiles.DELETE(at(`property=${encodeURIComponent(X)}`, "DELETE"))],
      ["idea", null, () => ideas.PATCH(json({ id: randomUUID(), status: "dismissed" }, "PATCH"))],
      ["publishing", null, () => publish.POST(json({ property: X, ids: [draft.id] }))],
      ["saving a draft", null, () => drafts.POST(json({ property: X, tweets: [{ text: "New" }] }))],
      ["saving a chat", null, () => chats.POST(json({ property: X, messages: [{ role: "user", content: "New" }] }))],
      ["opening a draft", null, () => drafts.GET(at(`property=${encodeURIComponent(X)}&id=${draft.id}`))],
    ];
    for (const [what, table, run] of tries) {
      if (!table) continue;
      await withBrokenDeletes(table, async () => {
        const res = await read(await run());
        assert.deepEqual([res.status, res.body.ok, /the disk is full/.test(res.body.message)], [500, undefined, true], what);
      });
    }
    const held = globalThis as { __seofyPg?: unknown };
    const db = held.__seofyPg;
    held.__seofyPg = null;
    try {
      for (const [what, , run] of tries) {
        const res = await read(await run());
        assert.deepEqual([res.status, res.body.ok, res.body.error], [503, undefined, "database unavailable"], what);
        assert.match(res.body.message, /nothing was changed/, what);
      }
    } finally {
      held.__seofyPg = db;
    }
    assert.deepEqual([(await getDraft(draft.id))?.status, (await getChat(chat.id))?.id, await count("x_trackers", X), (await listAssets(X)).length], ["draft", chat.id, 1, 1]);
    const missing = await read(await ideas.PATCH(json({ id: randomUUID(), status: "dismissed" }, "PATCH")));
    assert.deepEqual([missing.status, missing.body.error], [404, "gone"], "an idea that isn't there");
  });
});
