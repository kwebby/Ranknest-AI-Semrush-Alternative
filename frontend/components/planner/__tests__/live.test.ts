// The planner board following AI chat (components/planner/live.ts, serialize.ts mergeReloaded) and
// the checklist rules both now share (lib/planner/markdown.ts, moved out of NoteNode):
//  - a planner tool's card becomes "planner:item-added" with the records really on the page, or
//    "planner:changed" { pages } — only on the planner page;
//  - reading the page again takes what chat changed, drops what it deleted or moved away, adds
//    what arrived, and leaves the board with nothing to save — so the stale copy can no longer come
//    back on the next autosave (shown both ways below);
//  - undo snapshots carry chat's changes, so undo never brings a deleted note back.
// No browser: `node components/planner/__tests__/run.mjs live`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const live = await import("../live");
const s = await import("../serialize");
const md = await import("@/lib/planner/markdown");
const t = await import("@/lib/planner/types");
const { PLANNER_CHANGED, PLANNER_ITEM_ADDED } = await import("@/components/minichat/frame");
type PlannerItemRecord = import("@/lib/planner/types").PlannerItemRecord;
type PlannerNode = import("../serialize").PlannerNode;
type PlannerEdge = import("../serialize").PlannerEdge;

const here = path.dirname(fileURLToPath(import.meta.url));

/* ───────────────────────────── the checklist rules ───────────────────────────── */

describe("checklist lines (lib/planner/markdown)", () => {
  it("toggleTaskLine moved out of the client-only NoteNode, which now imports it", () => {
    assert.equal(md.toggleTaskLine("- [ ] a\n- [x] b", 0), "- [x] a\n- [x] b");
    assert.equal(md.toggleTaskLine("- [ ] a\n- [x] b", 1), "- [ ] a\n- [ ] b");
    assert.equal(md.toggleTaskLine("plain line", 0), null);
    const source = readFileSync(path.join(here, "../NoteNode.tsx"), "utf8");
    assert.match(source, /import \{[^}]*\btoggleTaskLine\b[^}]*\} from "@\/lib\/planner\/markdown";/);
    assert.doesNotMatch(source, /function toggleTaskLine/);
    assert.doesNotMatch(source, /const TASK_RE =/);
  });

  it("setTaskLine ticks to a state (twice is once), and fenced code is never a task", () => {
    const note = "**T**\n\n```\n- [ ] in code\n```\n* [ ] one\n  - [X] two";
    const tasks = md.noteTasks(note);
    assert.deepEqual(tasks, [
      { line: 5, checked: false, text: "one" },
      { line: 6, checked: true, text: "two" },
    ]);
    const ticked = md.setTaskLine(note, 5, true)!;
    assert.equal(md.setTaskLine(ticked, 5, true), ticked);
    assert.equal(md.setTaskLine(ticked, 5, false), note);
    assert.equal(md.setTaskLine(note, 0, true), null, "the title is not a task");
  });

  it("findTask takes a 1-based number or words, and refuses an ambiguous match", () => {
    const tasks = md.noteTasks("- [ ] Draft post\n- [ ] Review draft\n- [ ] Ship");
    assert.equal(md.findTask(tasks, 2)?.text, "Review draft");
    assert.equal(md.findTask(tasks, "3")?.text, "Ship");
    assert.equal(md.findTask(tasks, "ship")?.text, "Ship");
    assert.equal(md.findTask(tasks, "draft"), null, "two items contain it");
    assert.equal(md.findTask(tasks, "Draft post")?.line, 0, "an exact match wins");
    assert.equal(md.findTask(tasks, 4), null);
    assert.equal(md.checklistMarkdown([" a ", "", "b  c"]), "- [ ] a\n- [ ] b c");
  });
});

/* ───────────────────────────── the card → the board's events ───────────────────────────── */

function fakeDeps(opts: { path?: string; items?: PlannerItemRecord[]; fail?: boolean } = {}) {
  const events: { name: string; detail: unknown }[] = [];
  const fetched: string[] = [];
  return {
    events,
    fetched,
    deps: {
      path: () => opts.path ?? "/dashboard/planner",
      dispatch: (name: string, detail: unknown) => void events.push({ name, detail }),
      fetch: async (url: string) => {
        fetched.push(url);
        if (opts.fail) throw new Error("offline");
        return new Response(JSON.stringify({ items: opts.items ?? [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      },
    },
  };
}

const rec = (id: string, page = "day:2026-10-13", data: Record<string, unknown> = {}): PlannerItemRecord => ({
  id,
  page,
  kind: "note",
  day: page.slice(4),
  data: { id, type: "note", position: { x: 400, y: 200 }, data: { kind: "note", markdown: id, ...data } },
});

describe("followPlannerChange", () => {
  it("adds only the notes chat added that are really on the page now", async () => {
    const f = fakeDeps({ items: [rec("n_old"), rec("n_new")] });
    await live.followPlannerChange({ pages: ["day:2026-10-13"], added: ["n_new", "n_deleted_since"] }, f.deps);
    assert.deepEqual(f.fetched, ["/api/planner?page=day%3A2026-10-13"]);
    assert.deepEqual(f.events.map((e) => [e.name, (e.detail as PlannerItemRecord).id]), [[PLANNER_ITEM_ADDED, "n_new"]]);
  });

  it("asks the board to read the page again for a change, a move or a delete", async () => {
    const f = fakeDeps();
    await live.followPlannerChange({ pages: ["day:2026-10-12", "day:2026-10-16", "not a page", "day:2026-10-12"] }, f.deps);
    assert.deepEqual(f.events, [{ name: PLANNER_CHANGED, detail: { pages: ["day:2026-10-12", "day:2026-10-16"] } }]);
    assert.equal(f.fetched.length, 0);
  });

  it("falls back to a reload when the page can't be read, and does nothing off the planner page", async () => {
    const down = fakeDeps({ fail: true });
    await live.followPlannerChange({ pages: ["day:2026-10-13"], added: ["n_x"] }, down.deps);
    assert.deepEqual(down.events, [{ name: PLANNER_CHANGED, detail: { pages: ["day:2026-10-13"] } }]);
    const away = fakeDeps({ path: "/dashboard" });
    await live.followPlannerChange({ pages: ["day:2026-10-13"] }, away.deps);
    await live.followPlannerChange(null, away.deps);
    assert.equal(away.events.length + away.fetched.length, 0);
  });
});

/* ───────────────────────────── reading the page again ───────────────────────────── */

const page = t.pageFor("day", t.parseDay("2026-10-12")!);
const layout = t.templateFor(page);

/** A board that loaded `records`: its nodes and edges, and the saver's baseline. */
function boardOf(records: PlannerItemRecord[]) {
  const { nodes, edges } = s.recordsToElements(records);
  const saver = new s.PageSaver({ page: page.id, send: async () => ({ ok: true }) });
  saver.markSaved(s.toRecords(nodes, edges, page, layout));
  return { nodes, edges, saver };
}

const onPage = (id: string, data: Record<string, unknown> = {}) => rec(id, page.id, data);
const edgeRec = (id: string, source: string, target: string): PlannerItemRecord => ({
  id,
  page: page.id,
  kind: "edge",
  day: null,
  data: { id, source, target, type: "floating", data: {} },
});

describe("mergeReloaded: the board after chat changed its page", () => {
  it("closes the stale-board hazard: a note chat moved away would come back on the next autosave — after the merge it can't", () => {
    const loaded = [onPage("n_moved"), onPage("n_stays"), edgeRec("e_1", "n_moved", "n_stays")];
    // Without a reload: the user drags the note chat already moved to Friday. The board's diff
    // upserts it on THIS page (ON CONFLICT moves the row back) — the hazard.
    const stale = boardOf(loaded);
    const dragged = stale.nodes.map((n) => (n.id === "n_moved" ? { ...n, position: { x: 999, y: 999 } } : n));
    const staleDiff = stale.saver.diff(s.toRecords(dragged, stale.edges, page, layout));
    assert.deepEqual(staleDiff.upserts.map((r) => r.id), ["n_moved"]);

    // With the reload: the server no longer has it here (moved), nor its connector.
    const board = boardOf(loaded);
    const merge = s.mergeReloaded({ nodes: board.nodes, edges: board.edges }, [onPage("n_stays")], board.saver.saved, page, layout);
    assert.deepEqual(merge.removed.sort(), ["e_1", "n_moved"]);
    assert.deepEqual(merge.nodes.map((n) => n.id), ["n_stays"]);
    assert.equal(merge.edges.length, 0);
    for (const id of merge.removed) board.saver.forget(id);
    const after = board.saver.diff(s.toRecords(merge.nodes, merge.edges, page, layout));
    assert.deepEqual(after, { upserts: [], deletes: [] }, "nothing to write: the moved note stays moved");
  });

  it("takes chat's edit (keeping the selection), adds what arrived, and keeps what the board never saved", () => {
    const board = boardOf([onPage("n_ticked"), onPage("n_same")]);
    const unsaved: PlannerNode = s.decorateNode({ id: "n_too_big", type: "note", position: { x: 0, y: 0 }, data: { kind: "note", markdown: "x" } });
    const local = {
      nodes: [...board.nodes.map((n) => (n.id === "n_ticked" ? { ...n, selected: true } : n)), unsaved],
      edges: [] as PlannerEdge[],
    };
    const sameBefore = local.nodes.find((n) => n.id === "n_same");
    const server = [onPage("n_ticked", { markdown: "- [x] done" }), onPage("n_same"), onPage("n_new")];
    const merge = s.mergeReloaded(local, server, board.saver.saved, page, layout);
    assert.deepEqual(merge.updated, ["n_ticked"]);
    assert.deepEqual(merge.arrived, ["n_new"]);
    assert.deepEqual(merge.removed, []);
    assert.deepEqual(merge.nodes.map((n) => n.id), ["n_ticked", "n_same", "n_too_big", "n_new"]);
    const ticked = merge.nodes[0];
    assert.equal((ticked.data as { markdown: string }).markdown, "- [x] done");
    assert.equal(ticked.selected, true);
    assert.equal(merge.nodes[1], sameBefore, "an unchanged item is the board's own object");
    // Marking the server's versions saved leaves the board with nothing to send but its own unsaved item.
    const known = [...merge.fromServer.values()].flatMap((k) => ("node" in k ? [k.node] : []));
    board.saver.markSaved(s.toRecords(known, [], page, layout));
    assert.deepEqual(board.saver.diff(s.toRecords(merge.nodes, merge.edges, page, layout)).upserts.map((r) => r.id), ["n_too_big"]);
  });

  it("rewrites undo snapshots so undo never brings back what chat deleted or undoes its edit", () => {
    const board = boardOf([onPage("n_gone"), onPage("n_edit")]);
    const merge = s.mergeReloaded({ nodes: board.nodes, edges: [] }, [onPage("n_edit", { markdown: "new" }), onPage("n_arrived")], board.saver.saved, page, layout);
    const oldSnap = { nodes: board.nodes, edges: [] as PlannerEdge[] };
    const mapped = s.mapSnapshot(oldSnap, merge);
    assert.deepEqual(mapped.nodes.map((n) => n.id), ["n_edit", "n_arrived"]);
    assert.equal((mapped.nodes[0].data as { markdown: string }).markdown, "new");
  });
});
