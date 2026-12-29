// Deleting a profile, an index source, media, a draft, a chat or a tracker, on the real pages, routes
// and database. If it can't be deleted, the user is told why, it stays listed, nothing is half
// deleted, and trying again works. Discarding a saved idea, in the same dialog as drafts, does too.
import assert from "node:assert/strict";
import { it } from "node:test";
import { answers, call, db, elements, group, HANDLE, open, PROPERTY, words, type El, type Opened } from "./harness";

const { ChatPage } = await import("../../ChatPage");
const { IndexPage } = await import("../../IndexPage");
const { MediaPage } = await import("../../MediaPage");
const { ProfilesPage } = await import("../../ProfilesPage");
const { SavedPage } = await import("../../SavedPage");
const { TrackersPage } = await import("../../TrackersPage");
const { ConfirmDialog } = await import("@/components/ui/ConfirmDialog");
const { addIdeas, saveChat, saveDraft, setIdeaStatus, upsertTracker } = await import("@/lib/x/profiles");
const { indexAssetText, setAssetStatus, upsertAsset } = await import("@/lib/x/assets");

/** Each test ends with a database that works again. */
const deletes = (name: string, tests: () => void) => group(name, tests, { after: () => unblockDeletes() });

/* ------------------------------------------------------------------ a database that refuses */

const REFUSED = "the disk is full";

/** Make the database refuse to delete from (or with "UPDATE", change) a table, as a full disk or a broken one would. */
async function refuse(table: string, change = "DELETE"): Promise<void> {
  const d = await db();
  await d.query(`CREATE OR REPLACE FUNCTION test_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '${REFUSED}'; END $$`);
  await d.query(`CREATE TRIGGER test_refuse BEFORE ${change} ON ${table} FOR EACH ROW EXECUTE FUNCTION test_refuse()`);
}
async function unblockDeletes(): Promise<void> {
  await (await db()).query("DROP FUNCTION IF EXISTS test_refuse() CASCADE");
}
async function count(table: string): Promise<number> {
  const { rows } = await (await db()).query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE property=$1`, [PROPERTY]);
  return rows[0].n;
}

/* ------------------------------------------------------------------ what can be deleted */

const URL_1 = "/api/thumbs/file?name=generated%2Fone.png";
const tracker = () => upsertTracker({ property: PROPERTY, kind: "topic", target: "tents" });
/** The trackers page has nothing but a sentence without live X data, so here it's on. */
const openTrackers = () => {
  answers.set("GET /api/x/provider", () => ({ on: true, label: "Test X data", site: "https://x-data.example", searchDays: null, prices: { profile: 0.00018, post: 0, author: 0, trends: 0.00045, request: 0.003 }, pages: { minPosts: 1, minSearch: 1, max: 20 }, needsUser: false }));
  return open(TrackersPage, { handle: HANDLE });
};
const draft = () => saveDraft({ property: PROPERTY, title: "My tent draft", tweets: [{ text: "Tents" }] });
const chat = () => saveChat({ property: PROPERTY, title: "Tent chat", messages: [{ role: "user", content: "Tents?" }] });

async function source() {
  const a = await upsertAsset({ property: PROPERTY, kind: "text", label: "Tent notes", sha256: "b".repeat(64) });
  await indexAssetText({ property: PROPERTY, assetId: a!.id, kind: "text", title: "Tent notes", markdown: "Tents keep rain out.", sourceRef: a!.sha256, derivation: {} });
}
async function picture() {
  const a = await upsertAsset({ property: PROPERTY, kind: "image", label: "A tent", sourceUrl: URL_1, sha256: "c".repeat(64) });
  await setAssetStatus(a!.id, "ready");
}
async function idea() {
  const [i] = await addIdeas(PROPERTY, [{ source: "trend", title: "Tent idea", angle: null, body: "Tents", shape: "post", evidence: [], relevance: 1, templateId: null }]);
  await setIdeaStatus(i.id, { saved: true });
}

interface Case {
  what: string;
  make: () => Promise<unknown>;
  page: () => Promise<Opened>;
  /** The button that asks. */
  button: string;
  /** Words on the page while it's listed. */
  listed: RegExp;
  table: string;
  request: string;
  /** Whether it's still there. */
  left?: () => Promise<number>;
  change?: string;
}
const CASES: Case[] = [
  { what: "a tracker", make: tracker, page: openTrackers, button: "Delete tracker tents", listed: /Delete tracker tents/, table: "x_trackers", request: "DELETE /api/x/trackers" },
  { what: "an index source", make: source, page: () => open(IndexPage, { handle: HANDLE }), button: "Remove Tent notes", listed: /Remove Tent notes/, table: "x_assets", request: "DELETE /api/x/assets" },
  { what: "a picture in Media", make: picture, page: () => open(MediaPage, { handle: HANDLE }), button: "Delete image", listed: /A tent/, table: "x_assets", request: "DELETE /api/x/assets" },
  { what: "a draft", make: draft, page: () => open(SavedPage, { handle: HANDLE }), button: "Discard", listed: /My tent draft/, table: "x_drafts", request: "DELETE /api/x/drafts" },
  {
    what: "a saved idea", make: idea, page: () => open(SavedPage, { handle: HANDLE }), button: "Discard", listed: /Tent idea/, table: "x_ideas", request: "PATCH /api/x/ideas", change: "UPDATE",
    left: async () => (await (await db()).query("SELECT 1 FROM x_ideas WHERE saved")).rows.length,
  },
  { what: "a chat", make: chat, page: () => open(ChatPage, { handle: HANDLE }), button: "Delete conversation", listed: /Tent chat/, table: "x_chats", request: "DELETE /api/x/chats" },
  { what: "a profile", make: async () => undefined, page: () => open(ProfilesPage, {}), button: "Delete Example Outdoors", listed: /@example_outdoors/, table: "x_profiles", request: "DELETE /api/x/profiles" },
];

const dialog = (p: Opened): El | undefined => p.find((el) => el.type === ConfirmDialog)[0];
/** Everything the page says outside the dialog, and the names of its buttons: the page draws some names in a row's own component. */
const listOf = (p: Opened) =>
  p.find((el) => el.type !== ConfirmDialog && el.type !== "option").slice(0, 1).map((el) => words(el)).join("") +
  p.find((el) => el.type !== ConfirmDialog && typeof el.props.onClick === "function").map((el) => ` ${String(el.props.label ?? "")}`).join("");
async function confirm(p: Opened) {
  (dialog(p)!.props.onConfirm as () => void)();
  await p.settle();
}
/** What the dialog says under its question, read out to a screen reader. */
const problemIn = (p: Opened) => (dialog(p) ? elements(dialog(p)!.props.children).map((el) => words(el)).join(" ") : "");

for (const c of CASES) {
  const left = c.left ?? (() => count(c.table));

  deletes(`deleting ${c.what}`, () => {
    it("that the database refuses says why, keeps it, and works when tried again", async () => {
      await c.make();
      assert.equal(await left(), 1);
      const p = await c.page();
      assert.match(listOf(p), c.listed);
      await refuse(c.table, c.change);
      await p.press(c.button);
      await confirm(p);
      assert.equal(await left(), 1);
      assert.match(problemIn(p), new RegExp(`RanknestAI couldn't make that change: .*${REFUSED}`));
      assert.match(listOf(p), c.listed);

      await unblockDeletes();
      await confirm(p);
      assert.equal(await left(), 0);
      assert.equal(dialog(p), undefined);
      assert.doesNotMatch(listOf(p), c.listed);
    });

    it("says so when the app doesn't answer, and can be cancelled", async () => {
      await c.make();
      const p = await c.page();
      answers.set(c.request, () => { throw new TypeError("fetch failed"); });
      await p.press(c.button);
      // The old pages' handlers rejected here, with nothing to catch it and nothing shown.
      await Promise.resolve((dialog(p)!.props.onConfirm as () => unknown)()).catch(() => undefined);
      await p.settle();
      assert.match(problemIn(p), /RanknestAI didn't answer, so this may not have been done/);
      assert.match(listOf(p), c.listed);
      (dialog(p)!.props.onCancel as () => void)();
      await p.settle();
      assert.equal(dialog(p), undefined);
      assert.equal(await left(), 1);
    });

    it("isn't taken as done when the answer is a page, such as after a redirect", async () => {
      await c.make();
      const p = await c.page();
      answers.set(c.request, () => new Response("<!doctype html><title>Sign in</title>", { status: 200, headers: { "content-type": "text/html" } }));
      await p.press(c.button);
      await confirm(p);
      assert.match(problemIn(p), /RanknestAI couldn't do that/);
      assert.match(listOf(p), c.listed);
      assert.equal(await left(), 1);
    });

    it("without a database, the route says nothing was deleted", async () => {
      await c.make();
      const { rows } = await (await db()).query<{ id: string }>(`SELECT id FROM ${c.table} LIMIT 1`);
      const g = globalThis as { __seofyPg?: unknown };
      const real = g.__seofyPg;
      g.__seofyPg = null; // how lib/db/pg says it couldn't start
      let res: Response;
      try {
        const [method, path] = c.request.split(" ");
        res =
          method === "PATCH"
            ? await call(method, path, { id: rows[0].id, saved: false, status: "dismissed" })
            : await call(method, `${path}?${c.table === "x_profiles" ? `property=${encodeURIComponent(PROPERTY)}` : `id=${rows[0].id}`}`);
      } finally {
        g.__seofyPg = real;
      }
      assert.equal(res.status, 503);
      assert.match((await res.json()).message, /database isn't available, so nothing was changed/);
      assert.equal(await left(), 1);
    });

    it("[control] that's already gone is fine", async () => {
      await c.make();
      const p = await c.page();
      if (c.table !== "x_ideas") await (await db()).query(`DELETE FROM ${c.table}`);
      await p.press(c.button);
      await confirm(p);
      assert.equal(dialog(p), undefined);
      assert.equal(await left(), 0);
    });
  });
}

deletes("a delete that only partly works", () => {
  const TABLES = ["x_trackers", "x_drafts", "x_chats", "x_assets", "x_ideas", "kb_pages", "kb_chunks", "x_profiles"];

  for (const table of ["x_drafts", "x_chats", "kb_chunks"]) {
    it(`leaves a whole profile as it was when its ${table} can't be deleted`, async () => {
      for (const make of [tracker, draft, chat, source, idea]) await make();
      const before = await Promise.all(TABLES.map(count));
      assert.ok(before.every((n) => n > 0), `something wasn't made: ${before}`);
      await refuse(table);
      const p = await open(ProfilesPage, {});
      await p.press("Delete Example Outdoors");
      await confirm(p);
      assert.deepEqual(await Promise.all(TABLES.map(count)), before, "part of the profile was deleted");
      assert.match(problemIn(p), new RegExp(REFUSED));

      await unblockDeletes();
      await confirm(p);
      assert.deepEqual(await Promise.all(TABLES.map(count)), TABLES.map(() => 0));
    });
  }

  for (const table of ["kb_chunks", "kb_pages", "x_assets"]) {
    it(`leaves a source and its words as they were when its ${table} can't be deleted`, async () => {
      await source();
      await refuse(table);
      const p = await open(IndexPage, { handle: HANDLE });
      await p.press("Remove Tent notes");
      await confirm(p);
      assert.deepEqual([await count("x_assets"), await count("kb_pages"), await count("kb_chunks")], [1, 1, 1], "part of the source was deleted");
      assert.match(problemIn(p), new RegExp(REFUSED));
    });
  }

  it("[control] a profile can still be deleted when one of its tables was never made", async () => {
    await draft();
    const d = await db();
    await d.query("ALTER TABLE x_samples RENAME TO x_samples_away");
    try {
      const p = await open(ProfilesPage, {});
      await p.press("Delete Example Outdoors");
      await confirm(p);
      assert.deepEqual([await count("x_profiles"), await count("x_drafts")], [0, 0]);
      assert.equal(dialog(p), undefined);
    } finally {
      await d.query("ALTER TABLE x_samples_away RENAME TO x_samples");
    }
  });

  it("the database still works for everything else after a refused delete", async () => {
    await source();
    await refuse("kb_chunks");
    const { rows } = await (await db()).query<{ id: string }>("SELECT id FROM x_assets");
    assert.equal((await call("DELETE", `/api/x/assets?id=${rows[0].id}`)).status, 500);
    assert.equal((await call("DELETE", `/api/x/profiles?property=${encodeURIComponent(PROPERTY)}`)).status, 500);
    // Neither is left half open: what's saved now stays saved.
    assert.ok(await draft());
    assert.equal(await count("x_drafts"), 1);
  });
});

deletes("a delete that works, when the list then can't be loaded", () => {
  it("isn't called a failure, and the item is gone from the page", async () => {
    await tracker();
    const p = await openTrackers();
    answers.set("GET /api/x/trackers", () => { throw new TypeError("fetch failed"); });
    await p.press("Delete tracker tents");
    await Promise.resolve((dialog(p)!.props.onConfirm as () => unknown)()).catch(() => undefined);
    await p.settle();
    assert.equal(dialog(p), undefined);
    assert.doesNotMatch(listOf(p), /Delete tracker tents/);
    assert.equal(await count("x_trackers"), 0);
  });
});
