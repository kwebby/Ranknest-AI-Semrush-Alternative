// An open AI Flow canvas following AI chat (components/flow/live.ts) and the save merge the server
// runs on every canvas PUT (lib/flow/merge.ts):
//  - a flow tool's card becomes "flow:changed" { flowId, nodeIds } — only where a document can be open;
//  - reading the document again takes AI chat's node, keeps the user's unsaved edit of ANOTHER
//    node, and turns an edit of the SAME node into a conflict (the user's words stay, nothing
//    is applied) — also while the user is still typing in it;
//  - nodes AI chat appended arrive with their edges; a node AI chat changed after the user
//    deleted it comes back (said in the notice); a replayed event changes nothing;
//  - the server keeps the newer stored copy of a node the canvas sends stale, keeps nodes the canvas
//    never saw, and still drops what the canvas deleted.
// No browser: `node components/flow/__tests__/run.mjs live`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const live = await import("../live");
const merge = await import("@/lib/flow/merge");
type CanvasNodeLike = import("../live").CanvasNodeLike;

const FLOW = "11111111-2222-4333-8444-555555555555";

const node = (id: string, data: Record<string, unknown>, x = 0): CanvasNodeLike => ({ id, type: "content", position: { x, y: 0 }, data });
const byId = (nodes: CanvasNodeLike[]) => new Map(nodes.map((n) => [n.id, n]));

/* ───────────────────────────── the event ───────────────────────────── */

describe("followFlowChange", () => {
  const capture = (path: string) => {
    const sent: [string, unknown][] = [];
    return { sent, deps: { dispatch: (name: string, detail: unknown) => sent.push([name, detail]), path: () => path } };
  };

  it("dispatches flow:changed with the flow and the nodes, on a canvas or the planner", () => {
    for (const path of ["/flow/12", "/dashboard/planner"]) {
      const { sent, deps } = capture(path);
      live.followFlowChange({ flowId: FLOW, nodeIds: ["n_a", "n_a", "n_b"] }, deps);
      assert.deepEqual(sent, [[live.FLOW_CHANGED, { flowId: FLOW, nodeIds: ["n_a", "n_b"] }]]);
    }
    assert.equal(live.FLOW_CHANGED, "flow:changed");
  });

  it("does nothing on other pages, for a bad id, or without a change — and never throws", () => {
    for (const [path, change] of [
      ["/ai/chat", { flowId: FLOW }],
      ["/flow", { flowId: FLOW }],
      ["/flow/3", { flowId: "not-a-uuid" }],
      ["/flow/3", null],
    ] as const) {
      const { sent, deps } = capture(path);
      live.followFlowChange(change as never, deps);
      assert.deepEqual(sent, [], `${path} ${JSON.stringify(change)}`);
    }
    assert.doesNotThrow(() => live.followFlowChange({ flowId: FLOW }, { dispatch: () => { throw new Error("x"); }, path: () => "/flow/1" }));
  });
});

/* ───────────────────────────── reading the canvas again ───────────────────────────── */

describe("planReload: AI chat changed a document the canvas has open", () => {
  const docA = node("n_a", { kind: "content", title: "Audit guide", markdown: "# Audit guide\n\nOld words." });
  const postB = node("n_b", { kind: "social", title: "LinkedIn", markdown: "Post." }, 460);

  it("other node kept: chat's node is taken live, the user's unsaved edit of another node stays", () => {
    const base = byId([docA, postB]);
    const local = [docA, { ...postB, data: { ...postB.data, markdown: "Post, edited by the user." } }];
    const server = [node("n_a", { ...docA.data, markdown: "# Audit guide\n\nChat's words.", ver: 1 }), postB];
    const plan = live.planReload({ local, localEdges: [], base, server, serverEdges: [] });
    assert.deepEqual([...plan.update.keys()], ["n_a"]);
    assert.equal(plan.update.get("n_a")!.markdown, "# Audit guide\n\nChat's words.");
    assert.equal(plan.update.get("n_a")!.ver, 1, "the canvas now holds the version it took");
    assert.equal(plan.update.get("n_a")!.rev, 1, "its editor remounts to show the new words");
    assert.ok(plan.remount.has("n_a"));
    assert.equal(plan.conflicts.size, 0);

    const applied = live.applyReload(local, plan, new Map(local.map((n) => [n.id, n.data])));
    assert.deepEqual(applied.applied, ["n_a"]);
    assert.equal(applied.nodes[0].data.markdown, "# Audit guide\n\nChat's words.");
    assert.equal(applied.nodes[1].data.markdown, "Post, edited by the user.", "the other node's unsaved edit is untouched");
    assert.deepEqual(applied.nodes[0].position, docA.position, "layout stays the canvas's");
  });

  it("same node conflict: both changed the words — the user's stay, nothing is applied, a conflict is open", () => {
    const base = byId([docA]);
    const local = [{ ...docA, data: { ...docA.data, markdown: "# Audit guide\n\nMember typing." } }];
    const server = [node("n_a", { ...docA.data, markdown: "# Audit guide\n\nChat's words.", ver: 2 })];
    const plan = live.planReload({ local, localEdges: [], base, server, serverEdges: [] });
    assert.equal(plan.update.size, 0);
    assert.deepEqual([...plan.conflicts.keys()], ["n_a"]);
    const c = plan.conflicts.get("n_a")!;
    assert.equal(c.ver, 2);
    assert.equal(c.title, "Audit guide");
    assert.equal(c.server.data.markdown, "# Audit guide\n\nChat's words.", "chat's version is kept for Reload");
    assert.equal(live.applyReload(local, plan, new Map()).nodes, local, "nothing changes on screen");

    // The same event again (or the next read): no second conflict, nothing applied.
    const again = live.planReload({ local, localEdges: [], base, server, serverEdges: [], conflicts: plan.conflicts });
    assert.equal(again.update.size, 0);
    assert.equal(again.conflicts.get("n_a")!.ver, 2);
  });

  it("a node the user is typing in counts as changed even before the editor hands the text over", () => {
    const base = byId([docA]);
    const server = [node("n_a", { ...docA.data, markdown: "Chat's words.", ver: 1 })];
    const plan = live.planReload({ local: [docA], localEdges: [], base, server, serverEdges: [], touched: new Set(["n_a"]) });
    assert.equal(plan.update.size, 0);
    assert.ok(plan.conflicts.has("n_a"), "never remount an editor under the user's caret");
  });

  it("disjoint fields merge: chat's score badge next to the user's new words is no conflict, and their side wins it", () => {
    const base = byId([docA]);
    const local = [{ ...docA, data: { ...docA.data, markdown: "New words.", score: undefined } }];
    const score = { overall: 71, notes: [] };
    const server = [node("n_a", { ...docA.data, score, ver: 1 })];
    const plan = live.planReload({ local, localEdges: [], base, server, serverEdges: [] });
    assert.equal(plan.conflicts.size, 0);
    assert.equal(plan.update.get("n_a")!.markdown, "New words.");
    assert.equal(plan.update.get("n_a")!.ver, 1, "the user's words now save onto chat's version");
    assert.ok(!plan.remount.has("n_a"), "their own words: no remount");

    const report = { claims: [] };
    const both = [node("n_a", { ...docA.data, factReport: report, ver: 1 })];
    const plan2 = live.planReload({ local, localEdges: [], base, server: both, serverEdges: [] });
    assert.deepEqual(plan2.update.get("n_a")!.factReport, report, "a fact-check lands next to the user's edit");
  });

  it("appended nodes arrive with their edges; a node chat changed after the user deleted it comes back", () => {
    const base = byId([docA, postB]);
    const local = [docA]; // the user deleted postB, not saved yet
    const added = node("n_c", { kind: "social", title: "X post", markdown: "x", ver: 1 }, 460);
    const server = [docA, node("n_b", { ...postB.data, markdown: "Chat edited it.", ver: 1 }, 460), added];
    const edges = [
      { id: "e_n_a_n_c", source: "n_a", target: "n_c" },
      { id: "e_gone", source: "n_zz", target: "n_c" },
    ];
    const plan = live.planReload({ local, localEdges: [], base, server, serverEdges: edges });
    assert.deepEqual(plan.add.map((n) => n.id), ["n_b", "n_c"]);
    assert.deepEqual(plan.restored, ["n_b"]);
    assert.deepEqual(plan.addEdges.map((e) => e.id), ["e_n_a_n_c"], "an edge to a node the canvas does not have is left out");
    const applied = live.applyReload(local, plan, new Map());
    assert.deepEqual(applied.nodes.map((n) => n.id), ["n_a", "n_b", "n_c"]);

    // Deleted on the canvas and NOT changed by chat: it stays deleted.
    const quiet = live.planReload({ local, localEdges: [], base, server: [docA, postB], serverEdges: [] });
    assert.equal(quiet.add.length, 0);
  });

  it("replays change nothing: a node the canvas already holds at that version is left alone", () => {
    const taken = node("n_a", { ...docA.data, markdown: "Chat's words.", ver: 3 });
    const local = [{ ...taken, data: { ...taken.data, markdown: "Member's newer words." } }];
    const plan = live.planReload({ local, localEdges: [], base: byId([taken]), server: [taken], serverEdges: [] });
    assert.equal(plan.update.size, 0);
    assert.equal(plan.conflicts.size, 0);
    assert.equal(plan.add.length, 0);
  });

  it("applyReload leaves a node the user changed after the plan was made (its next save is refused and read again)", () => {
    const base = byId([docA]);
    const server = [node("n_a", { ...docA.data, markdown: "Chat.", ver: 1 })];
    const plan = live.planReload({ local: [docA], localEdges: [], base, server, serverEdges: [] });
    const typedSince = [{ ...docA, data: { ...docA.data, markdown: "Typed just now." } }];
    const out = live.applyReload(typedSince, plan, new Map([["n_a", docA.data]]));
    assert.deepEqual(out.applied, []);
    assert.equal(out.nodes[0].data.markdown, "Typed just now.");
  });
});

/* ───────────────────────────── the server's save merge ───────────────────────────── */

describe("mergeCanvasSave: a canvas PUT cannot write back a stale copy", () => {
  const chatA = { id: "n_a", position: { x: 0, y: 0 }, data: { kind: "content", markdown: "Chat's words.", ver: 2 } };
  const b = { id: "n_b", position: { x: 400, y: 0 }, data: { kind: "note", markdown: "B" } };

  it("a node sent with an older ver keeps the stored words (and the canvas's layout), and is reported kept", () => {
    const staleA = { id: "n_a", position: { x: 50, y: 80 }, data: { kind: "content", markdown: "Old words.", ver: 1 } };
    const editedB = { ...b, data: { ...b.data, markdown: "B, edited" } };
    const out = merge.mergeCanvasSave({ nodes: [chatA, b], edges: [] }, { nodes: [staleA, editedB], edges: [] }, { n_a: 1, n_b: 0 });
    assert.deepEqual(out.kept, [{ id: "n_a", ver: 2 }]);
    assert.equal((out.nodes[0].data as { markdown: string }).markdown, "Chat's words.");
    assert.deepEqual(out.nodes[0].position, { x: 50, y: 80 }, "where the user moved it");
    assert.equal((out.nodes[1].data as { markdown: string }).markdown, "B, edited", "the canvas's own edit is saved");
  });

  it("a node sent at the stored ver (taken from chat, or 'Keep mine') is saved as sent", () => {
    const mine = { ...chatA, data: { ...chatA.data, markdown: "Mine over chat's." } };
    const out = merge.mergeCanvasSave({ nodes: [chatA], edges: [] }, { nodes: [mine], edges: [] }, { n_a: 2 });
    assert.deepEqual(out.kept, []);
    assert.equal((out.nodes[0].data as { markdown: string }).markdown, "Mine over chat's.");
  });

  it("nodes the canvas never saw stay with their edges; what it saw and deleted goes", () => {
    const appended = { id: "n_c", position: { x: 0, y: 300 }, data: { kind: "social", markdown: "post", ver: 1 } };
    const edge = { id: "e_n_b_n_c", source: "n_b", target: "n_c" };
    const stored = { nodes: [chatA, b, appended], edges: [edge] };
    const out = merge.mergeCanvasSave(stored, { nodes: [b], edges: [] }, { n_a: 2, n_b: 0 });
    assert.deepEqual(out.nodes.map((n) => n.id), ["n_b", "n_c"], "n_a was seen at ver 2 and deleted; n_c was never seen");
    assert.deepEqual(out.kept, [{ id: "n_c", ver: 1 }]);
    assert.deepEqual(out.edges, [edge]);

    // Changed by chat after the canvas saw it, then deleted on the canvas: kept.
    const out2 = merge.mergeCanvasSave(stored, { nodes: [b], edges: [] }, { n_a: 1, n_b: 0, n_c: 1 });
    assert.deepEqual(out2.nodes.map((n) => n.id), ["n_b", "n_a"]);
  });

  it("an older canvas that sends no `known` keeps the old rule for missing nodes (absent = deleted)", () => {
    const out = merge.mergeCanvasSave({ nodes: [chatA, b], edges: [] }, { nodes: [b], edges: [] }, null);
    assert.deepEqual(out.nodes.map((n) => n.id), ["n_b"]);
    assert.deepEqual(out.kept, []);
  });

  it("verOf and sameJson", () => {
    assert.equal(merge.verOf({ data: { ver: 4 } }), 4);
    assert.equal(merge.verOf({ data: { ver: "4" } }), 0);
    assert.equal(merge.verOf(null), 0);
    assert.ok(merge.sameJson({ a: 1, b: undefined }, { a: 1 }));
    assert.ok(!merge.sameJson({ a: [1, 2] }, { a: [2, 1] }));
  });
});
