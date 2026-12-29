// When an AI Flow canvas saves, and which property the save may name (components/flow/autosave.ts).
// Opening a document used to save it 2.5 s later with the property selected in the app, which moved
// it there. FlowApp sends exactly what canvasSave returns, so:
//  - opening, measuring, selecting, the grid re-laying posts and AI chat's merged changes send nothing;
//  - an edit is sent without a property; only a pick in the canvas's menu moves a document;
//  - a document with no property is filed (`defaultProperty`) by its first edit, not by being opened.
// The same bodies against the real route, database and Brain: lib/flow/__tests__/canvas-save.test.ts.
// No browser: `node components/flow/__tests__/run.mjs autosave`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { canvasSave, sameCanvas } = await import("../autosave");
const live = await import("../live");
type CanvasNodeLike = import("../live").CanvasNodeLike;
type CanvasEdgeLike = import("../live").CanvasEdgeLike;

const ALPHA = "sc-domain:alpha.example";
const BETA = "sc-domain:beta.example";

const doc = (): CanvasNodeLike => ({ id: "n_doc", type: "content", position: { x: 0, y: 0 }, data: { kind: "content", title: "Guide", markdown: "# Guide\n\nWords.", ver: 2 } });
const note = (): CanvasNodeLike => ({ id: "n_note", type: "sticky", position: { x: 460, y: 0 }, data: { kind: "sticky", text: "Remember", w: 190, h: 190 } });
const wire = (): CanvasEdgeLike => ({ id: "e_1", source: "n_doc", target: "n_note", markerEnd: { type: "arrowclosed", width: 18 } });

/** A canvas that has just loaded a document filed under `property`, with alpha selected in the app. */
function opened(property: string | null = BETA, nodes = [doc(), note()], edges = [wire()]) {
  const saved = { name: "Guide" as string | null, property, nodes: new Map(nodes.map((n) => [n.id, n])), order: nodes.map((n) => n.id), edges, unconfirmed: false };
  const state = { id: "flow-1", name: "Guide", nodes, edges, saved, picked: null as string | null, selected: ALPHA as string | null };
  const save = (over: Partial<typeof state> = {}) => canvasSave({ ...state, ...over });
  return { ...state, save };
}

const edit = (n: CanvasNodeLike, data: Record<string, unknown>): CanvasNodeLike => ({ ...n, data: { ...n.data, ...data } });

describe("opening a document saves nothing, whatever property is selected", () => {
  it("a document just loaded: filed under another property, under the selected one, or under none", () => {
    for (const property of [BETA, ALPHA, null]) {
      for (const selected of [ALPHA, BETA, null]) assert.equal(opened(property).save({ selected }), null, `${property} / ${selected}`);
    }
  });

  it("React Flow measuring, selecting and letting go of cards, and selecting an edge, are not edits", () => {
    const c = opened();
    const nodes = c.nodes.map((n) => ({ ...n, measured: { width: 380, height: 512 }, selected: true, dragging: false, resizing: false }));
    const edges = c.edges.map((e) => ({ ...e, selected: true }));
    assert.equal(c.save({ nodes, edges }), null);
  });

  it("a saved copy that carries an older measurement is not an edit either", () => {
    const c = opened(BETA, [{ ...doc(), measured: { width: 380, height: 90 }, selected: true }, note()]);
    assert.equal(c.save({ nodes: [{ ...doc(), measured: { width: 380, height: 512 } }, note()] }), null);
  });

  it("the canvas's own counters (an editor's remount, a job's phase) are not edits", () => {
    const c = opened();
    assert.equal(c.save({ nodes: [edit(c.nodes[0], { rev: 4, phase: "Writing…" }), c.nodes[1]] }), null);
  });

  it("a post's queued or running image is not an edit; one that stopped is saved", () => {
    const post = (): CanvasNodeLike => ({ id: "n_post", type: "social", position: { x: 0, y: 0 }, data: { kind: "social", markdown: "Post." } });
    const c = opened(BETA, [post()], []);
    assert.equal(c.save({ nodes: [edit(post(), { imageJob: { status: "running", specId: "x" } })] }), null);
    assert.ok(c.save({ nodes: [edit(post(), { imageJob: { status: "error", error: "Not made" } })] }));
    // One that was already in the last copy this canvas sent, and is over now.
    const was = opened(BETA, [edit(post(), { imageJob: { status: "running", specId: "x" } })], []);
    assert.equal(was.save({ nodes: [post()] }), null);
  });
});

describe("generated posts on the grid", () => {
  const post = (x: number, placed = x, data: Record<string, unknown> = {}): CanvasNodeLike => ({
    id: "n_post",
    type: "social",
    position: { x, y: 60 },
    data: { kind: "social", markdown: "Post.", slot: 0, placedAt: { x: placed, y: 60 }, ...data },
  });

  it("the grid re-laying a post once it is measured is not an edit", () => {
    assert.equal(opened(BETA, [post(460)], []).save({ nodes: [post(512)] }), null);
  });

  it("a post the user drags off the grid, drags again, or edits is saved", () => {
    const c = opened(BETA, [post(460)], []);
    assert.ok(c.save({ nodes: [post(900, 460)] }), "dragged off the grid");
    assert.ok(opened(BETA, [post(900, 460)], []).save({ nodes: [post(950, 460)] }), "dragged again");
    assert.ok(c.save({ nodes: [post(512, 512, { markdown: "Edited." })] }), "edited while the grid moved it");
  });

  it("a card with no slot is the user's, wherever it is", () => {
    const loose = (x: number) => ({ ...post(x), data: { kind: "social", markdown: "Post.", placedAt: { x, y: 60 } } });
    assert.ok(opened(BETA, [loose(460)], []).save({ nodes: [loose(512)] }));
  });
});

describe("an edit is saved without a property, so it cannot move the document", () => {
  const edits: [string, (c: ReturnType<typeof opened>) => ReturnType<ReturnType<typeof opened>["save"]>][] = [
    ["words", (c) => c.save({ nodes: [edit(c.nodes[0], { markdown: "# Guide\n\nNew words." }), c.nodes[1]] })],
    ["a dropped score", (c) => opened(BETA, [edit(doc(), { score: { overall: 70 } }), note()]).save({ nodes: [doc(), c.nodes[1]] })],
    ["a moved card", (c) => c.save({ nodes: [{ ...c.nodes[0], position: { x: 5, y: 0 } }, c.nodes[1]] })],
    ["a resized card", (c) => c.save({ nodes: [c.nodes[0], { ...edit(c.nodes[1], { w: 300 }), width: 300 }] })],
    ["a new card", (c) => c.save({ nodes: [...c.nodes, { id: "n_new", type: "text", position: { x: 1, y: 1 }, data: { kind: "text", text: "" } }] })],
    ["a deleted card and its edge", (c) => c.save({ nodes: [c.nodes[0]], edges: [] })],
    ["every card deleted", (c) => c.save({ nodes: [], edges: [] })],
    ["a card sent to the back", (c) => c.save({ nodes: [c.nodes[1], c.nodes[0]] })],
    ["a new edge", (c) => c.save({ edges: [...c.edges, { id: "e_2", source: "n_note", target: "n_doc" }] })],
    ["a deleted edge", (c) => c.save({ edges: [] })],
    ["a re-wired edge", (c) => c.save({ edges: [{ ...c.edges[0], source: "n_note", target: "n_doc" }] })],
    ["a new name", (c) => c.save({ name: "New name" })],
  ];
  for (const [what, change] of edits) {
    it(what, () => {
      const body = change(opened());
      assert.ok(body, "saved");
      assert.equal("property" in body, false, "the selected property is not sent");
      assert.equal("defaultProperty" in body, false, "a filed document needs no default");
      assert.equal("name" in body, what === "a new name", "only a changed name is sent");
      assert.deepEqual(body.known, { n_doc: 2, n_note: 0 }, "what the canvas last saw goes with it");
    });
  }

  it("putting an edit back leaves nothing to save", () => {
    const c = opened();
    const typed = edit(c.nodes[0], { markdown: "x" });
    assert.ok(c.save({ nodes: [typed, c.nodes[1]] }));
    assert.equal(c.save({ nodes: [edit(typed, { markdown: c.nodes[0].data.markdown }), c.nodes[1]] }), null);
  });

  it("after a save that got no answer the next one goes out even if nothing differs, still without a property", () => {
    const c = opened();
    const body = c.save({ saved: { ...c.saved, unconfirmed: true } });
    assert.ok(body);
    assert.equal("property" in body, false);
  });
});

describe("only a pick in the canvas's property menu moves a document", () => {
  it("a pick alone is saved and names the property, also when it is the one already selected in the app", () => {
    for (const selected of [ALPHA, BETA]) {
      const body = opened().save({ picked: ALPHA, selected });
      assert.equal(body?.property, ALPHA);
      assert.equal("defaultProperty" in body!, false);
    }
  });

  it("picking the property the document is already in saves nothing", () => {
    assert.equal(opened().save({ picked: BETA }), null);
  });

  it("a pick goes with edits made at the same time; the pick wins over the selected property", () => {
    const c = opened();
    const body = c.save({ picked: ALPHA, selected: "sc-domain:gamma.example", nodes: [c.nodes[0]] });
    assert.equal(body?.property, ALPHA);
    assert.equal(body?.nodes.length, 1);
  });
});

describe("a document with no property", () => {
  it("is filed under the selected property by its first edit, as a default only", () => {
    const c = opened(null);
    const body = c.save({ name: "First edit" });
    assert.equal(body?.defaultProperty, ALPHA);
    assert.equal("property" in body!, false);
  });

  it("stays unfiled while nothing is selected, and a pick names the property outright", () => {
    const none = opened(null).save({ name: "First edit", selected: null });
    assert.ok(none);
    assert.equal("defaultProperty" in none || "property" in none, false);
    const picked = opened(null).save({ picked: BETA });
    assert.equal(picked?.property, BETA);
    assert.equal("defaultProperty" in picked!, false);
  });
});

describe("AI chat's changes merged into an open canvas (planReload, applyReload)", () => {
  /** What FlowApp's reconcile does with the document read again. */
  const merge = (local: CanvasNodeLike[], c: ReturnType<typeof opened>, server: CanvasNodeLike[], serverEdges: CanvasEdgeLike[]) => {
    const plan = live.planReload({ local, localEdges: c.edges, base: c.saved.nodes, server, serverEdges });
    const out = live.applyReload(local, plan, new Map(local.map((n) => [n.id, n.data])));
    const base = new Map(c.saved.nodes);
    for (const id of out.applied) base.set(id, plan.synced.get(id)!);
    return { plan, nodes: out.nodes, edges: [...c.edges, ...plan.addEdges], saved: { ...c.saved, nodes: base, order: server.map((n) => n.id), edges: serverEdges } };
  };
  const chatWords = () => edit(doc(), { markdown: "# Guide\n\nChat's words.", ver: 3 });

  it("new words, a new post and its edge are already saved: nothing to send back", () => {
    const c = opened();
    const post: CanvasNodeLike = { id: "n_post", type: "social", position: { x: 0, y: 900 }, data: { kind: "social", markdown: "Post.", ver: 1 } };
    const m = merge(c.nodes, c, [chatWords(), note(), post], [wire(), { id: "e_post", source: "n_doc", target: "n_post" }]);
    assert.equal(m.nodes[0].data.rev, 1, "its editor was remounted with chat's words");
    assert.equal(m.nodes.length, 3);
    assert.equal(sameCanvas(m, m.saved), true);
    assert.equal(c.save(m), null);
  });

  it("the user's unsaved edit of another card is still sent", () => {
    const c = opened();
    const m = merge([c.nodes[0], edit(c.nodes[1], { text: "Mine" })], c, [chatWords(), note()], [wire()]);
    const body = c.save(m);
    assert.equal(body?.nodes[1].data.text, "Mine");
    assert.equal(body?.nodes[0].data.markdown, "# Guide\n\nChat's words.");
    assert.equal(body?.known.n_doc, 3);
  });

  it("a conflict's two answers: Keep mine is sent, the saved version has nothing to send", () => {
    const c = opened();
    const mine = edit(c.nodes[0], { markdown: "Mine." });
    const m = merge([mine, c.nodes[1]], c, [chatWords(), note()], [wire()]);
    const conflict = m.plan.conflicts.get("n_doc");
    assert.ok(conflict);
    const saved = { ...m.saved, nodes: new Map(m.saved.nodes).set("n_doc", conflict.server) };
    assert.equal(c.save({ saved, nodes: [edit(mine, { ver: conflict.ver }), c.nodes[1]] })?.nodes[0].data.markdown, "Mine.");
    assert.equal(c.save({ saved, nodes: [{ ...mine, data: { ...conflict.server.data, rev: 1 } }, c.nodes[1]] }), null);
  });
});
