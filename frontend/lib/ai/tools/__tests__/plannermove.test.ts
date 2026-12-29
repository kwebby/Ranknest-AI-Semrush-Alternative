// lib/planner/store.ts movePlannerItem as ONE statement. It used to read the item,
// then write the copy it had read back to the target page (savePageDiff): an edit or a lock that landed
// in between was overwritten — the text lost, the lock undone and the item moved anyway. Now the page,
// day and position change in one UPDATE on the row as it is, the lock is checked in it, and the
// connectors on the page it left go in the same statement. The race is made deterministic: the test
// lands the other write right after the move's one read (the target day's free-slot lookup), which
// in the old code sat between its read of the item and its write. Real PGlite (./harness).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { db } from "./harness";

const store = await import("../../../planner/store");

const PROPERTY = "sc-domain:plannermove.example";
const nodeOf = (rec: { data: Record<string, unknown> }) => rec.data.data as Record<string, unknown>;
const pageItems = async (page: string) => (await store.listPageItems(page))!;

async function seedNote(day: string, markdown: string, extra: Record<string, unknown> = {}) {
  const [placed] = (await store.addNotes([{ day, markdown, time: null, color: "yellow" }], PROPERTY))!;
  if (Object.keys(extra).length) {
    await db.query("UPDATE planner_items SET data = jsonb_set(data, '{data}', data->'data' || $2::jsonb) WHERE id = $1", [placed.item.id, JSON.stringify(extra)]);
  }
  return placed.item;
}

/**
 * Runs `write` (another writer: the board's autosave, chat's tick, a lock) right after the move's
 * free-slot lookup returns — before the move writes anything.
 */
async function withWriteDuringMove<T>(write: () => Promise<unknown>, move: () => Promise<T>): Promise<T> {
  const q = db.query.bind(db);
  let fired = false;
  (db as { query: unknown }).query = async (sql: string, params?: unknown[]) => {
    const res = await q(sql, params as never);
    if (!fired && typeof sql === "string" && sql.startsWith("SELECT kind, data FROM planner_items WHERE page = $1")) {
      fired = true;
      await write();
    }
    return res;
  };
  try {
    const out = await move();
    assert.ok(fired, "the other write ran in the middle of the move");
    return out;
  } finally {
    (db as { query: unknown }).query = q;
  }
}

describe("moving a planner item is one statement", () => {
  it("an edit that lands while the move is under way is kept, on the new day", async () => {
    const item = await seedNote("2027-03-01", "- [ ] Draft\n- [ ] Review");
    const moved = await withWriteDuringMove(
      () => store.patchPlannerItem(item.id, { markdown: "- [x] Draft\n- [ ] Review\n- [ ] Publish" }),
      () => store.movePlannerItem(item.id, "2027-03-05"),
    );
    assert.ok(moved && moved.ok, JSON.stringify(moved));
    const [row] = (await pageItems("day:2027-03-05")).filter((i) => i.id === item.id);
    assert.ok(row, "on the new day");
    assert.equal(row.day, "2027-03-05");
    assert.equal(nodeOf(row).markdown, "- [x] Draft\n- [ ] Review\n- [ ] Publish", "the edit made meanwhile is not overwritten by the move");
    assert.equal(nodeOf(moved.item).markdown, "- [x] Draft\n- [ ] Review\n- [ ] Publish", "and the move reports the row as it is");
    assert.equal(moved.from, "day:2027-03-01");
    assert.deepEqual((await pageItems("day:2027-03-01")).map((i) => i.id), [], "gone from the old day");
  });

  it("a lock that lands while the move is under way stops it: the item stays, locked", async () => {
    const item = await seedNote("2027-03-02", "Pinned plan");
    const moved = await withWriteDuringMove(
      () => db.query("UPDATE planner_items SET data = jsonb_set(data, '{data,locked}', 'true'::jsonb) WHERE id = $1", [item.id]),
      () => store.movePlannerItem(item.id, "2027-03-06"),
    );
    assert.deepEqual(moved, { ok: false, reason: "locked" });
    const [row] = await pageItems("day:2027-03-02");
    assert.equal(row?.id, item.id, "still on its day");
    assert.equal(nodeOf(row).locked, true, "and still locked");
    assert.deepEqual(await pageItems("day:2027-03-06"), []);
  });

  it("lands in a free slot, takes its connectors on the old page with it, leaves the rest; refuses what it should", async () => {
    const item = await seedNote("2027-03-03", "Write the brief");
    const neighbour = await seedNote("2027-03-03", "Neighbour");
    const other = await seedNote("2027-03-03", "Other");
    const blocker = await seedNote("2027-03-08", "Already here");
    await store.savePageDiff(
      "day:2027-03-03",
      [
        { id: "e_pm_link", kind: "edge", day: null, data: { id: "e_pm_link", source: item.id, target: neighbour.id, type: "floating", data: {} } },
        { id: "e_pm_keep", kind: "edge", day: null, data: { id: "e_pm_keep", source: neighbour.id, target: other.id, type: "floating", data: {} } },
      ],
      [],
      PROPERTY,
    );
    const moved = await store.movePlannerItem(item.id, "2027-03-08");
    assert.ok(moved && moved.ok);
    const target = await pageItems("day:2027-03-08");
    const a = target.find((i) => i.id === item.id)!.data.position as { x: number; y: number };
    const b = target.find((i) => i.id === blocker.id)!.data.position as { x: number; y: number };
    assert.ok(Math.abs(a.x - b.x) >= 300 || Math.abs(a.y - b.y) >= 200, "not on top of what was there");
    assert.deepEqual(
      (await pageItems("day:2027-03-03")).map((i) => i.id).sort(),
      [neighbour.id, other.id, "e_pm_keep"].sort(),
      "its connector went with it; the one between the others stayed",
    );

    assert.deepEqual(await store.movePlannerItem(item.id, "2027-03-08"), { ok: false, reason: "same_day" });
    assert.deepEqual(await store.movePlannerItem("n_does_not_exist", "2027-03-09"), { ok: false, reason: "not_found" });
    assert.deepEqual(await store.movePlannerItem("e_pm_keep", "2027-03-09"), { ok: false, reason: "not_found" }, "a connector is not an item to move");
    assert.deepEqual(await store.movePlannerItem(item.id, "next week"), { ok: false, reason: "bad_day" });
    const locked = await seedNote("2027-03-04", "Locked", { locked: true });
    assert.deepEqual(await store.movePlannerItem(locked.id, "2027-03-09"), { ok: false, reason: "locked" });
    await db.query("DELETE FROM planner_items WHERE data->'data'->>'markdown' IS NOT NULL AND property = $1", [PROPERTY]);
    await db.query("DELETE FROM planner_items WHERE id = 'e_pm_keep'");
  });
});
