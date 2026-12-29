// An open AI Flow canvas (or the Planner's document overlay) can no longer save its older copy over
// what AI chat just changed — on a REAL PGlite in the run's scratch data folder (./setup):
//  - every write from outside the canvas stamps the node's `data.ver` (patchFlowNode +1,
//    appendFlowNodes 1);
//  - PUT /api/flow keeps the stored node when the canvas sends it at an older `ver` (its layout is
//    still taken), saves the canvas's other edits, keeps nodes appended since (with their edges),
//    still deletes what the canvas saw and deleted, and answers `kept` so the canvas reads again;
//  - the property: opening a document saves nothing and an edit never names a property, so neither
//    moves it, its "updated" time or its Brain node; only a pick in the canvas's menu moves it;
//    `defaultProperty` files a document that has none and never moves one that has;
//  - PATCH /api/planner/doc with `ifVer` writes only onto that version: 409 `stale` with the node
//    as it is now, nothing written.
// `node lib/flow/__tests__/run.mjs canvas-save`.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import "./setup";

const store = await import("../store");
const flowRoute = await import("../../../app/api/flow/route");
const docRoute = await import("../../../app/api/planner/doc/route");
const { canvasSave } = await import("../../../components/flow/autosave");
const { settleBeforeForget } = await import("../../brain/activity");
const { PROPERTY_LIST_CACHE_KEY } = await import("../../gsc/store");
const { pg } = await import("../../db/pg");
type CanvasNodeLike = import("../../../components/flow/live").CanvasNodeLike;
type CanvasEdgeLike = import("../../../components/flow/live").CanvasEdgeLike;

const ORIGIN = "http://127.0.0.1:7171";
const HEADERS = { host: "127.0.0.1:7171", "content-type": "application/json", "sec-fetch-site": "same-origin", origin: ORIGIN };

type Node = { id: string; type?: string; position: { x: number; y: number }; data: Record<string, unknown> };

async function canvas(): Promise<{ id: string; nodes: Node[] }> {
  const nodes: Node[] = [
    { id: "n_doc", type: "content", position: { x: 0, y: 0 }, data: { kind: "content", title: "Audit guide", markdown: "# Audit guide\n\nOld words." } },
    { id: "n_note", type: "note", position: { x: 460, y: 0 }, data: { kind: "note", markdown: "A note." } },
  ];
  const flow = await store.createFlowWithNodes("sc-domain:kelmio.example", "Audit guide", nodes);
  assert.ok(flow, "the database opens in the scratch folder");
  return { id: flow.id, nodes: flow.nodes as Node[] };
}

async function put(body: Record<string, unknown>): Promise<{ status: number; json: { ok?: boolean; kept?: { id: string; ver: number }[] } }> {
  const res = await flowRoute.PUT(new NextRequest(`${ORIGIN}/api/flow`, { method: "PUT", headers: HEADERS, body: JSON.stringify(body) }));
  return { status: res.status, json: await res.json() };
}

const stored = async (id: string) => ((await store.getFlow(id))!.nodes as Node[]);
const known = (nodes: Node[]) => Object.fromEntries(nodes.map((n) => [n.id, typeof n.data.ver === "number" ? n.data.ver : 0]));

describe("the canvas save cannot write back a stale copy (PUT /api/flow)", () => {
  it("AI chat's edit of one node survives the canvas's autosave; the user's edit of another node is saved", async () => {
    const { id, nodes: loaded } = await canvas();
    // AI chat (flow_edit) saves into the document while the canvas is open.
    const chat = await store.patchFlowNode(id, "n_doc", { markdown: "# Audit guide\n\nChat's words." });
    assert.equal((chat!.nodes as Node[])[0].data.ver, 1, "patchFlowNode stamps the node");
    const again = await store.patchFlowNode(id, "n_doc", { score: { overall: 70, notes: [] } });
    assert.equal((again!.nodes as Node[])[0].data.ver, 2, "one more per write");

    // The canvas still holds the old copy of n_doc (moved it) and edited the note.
    const local = [
      { ...loaded[0], position: { x: 120, y: 40 } },
      { ...loaded[1], data: { ...loaded[1].data, markdown: "A note, edited." } },
    ];
    const res = await put({ id, nodes: local, edges: [], known: known(loaded) });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.kept, [{ id: "n_doc", ver: 2 }], "the canvas is told to read n_doc again");

    const now = await stored(id);
    assert.equal(now[0].data.markdown, "# Audit guide\n\nChat's words.", "chat's words were not overwritten");
    assert.deepEqual(now[0].data.score, { overall: 70, notes: [] });
    assert.deepEqual(now[0].position, { x: 120, y: 40 }, "the user's move is kept");
    assert.equal(now[1].data.markdown, "A note, edited.", "the user's other edit is saved");

    // Having merged (it now holds ver 2), the canvas saves its own words over chat's — "Keep mine".
    const mine = [{ ...now[0], data: { ...now[0].data, markdown: "Mine." } }, now[1]];
    const res2 = await put({ id, nodes: mine, edges: [], known: known(now) });
    assert.deepEqual(res2.json.kept, []);
    assert.equal((await stored(id))[0].data.markdown, "Mine.");
  });

  it("posts AI chat appended stay with their edges; a node the canvas saw and deleted goes", async () => {
    const { id, nodes: loaded } = await canvas();
    const post = { id: "n_post", type: "social", position: { x: 460, y: 300 }, data: { kind: "social", title: "LinkedIn", markdown: "Post." } };
    const edge = { id: "e_n_doc_n_post", source: "n_doc", target: "n_post" };
    const appended = await store.appendFlowNodes(id, [post], [edge]);
    assert.equal((appended!.nodes as Node[])[2].data.ver, 1, "an appended node carries ver 1");
    assert.equal(post.data.markdown, "Post.", "the caller's node object is not changed");

    // The canvas (loaded before the posts) deletes the note and saves.
    const res = await put({ id, nodes: [loaded[0]], edges: [], known: known(loaded) });
    assert.deepEqual(res.json.kept, [{ id: "n_post", ver: 1 }]);
    const flow = (await store.getFlow(id))!;
    assert.deepEqual((flow.nodes as Node[]).map((n) => n.id), ["n_doc", "n_post"], "the note is gone, the post stays");
    assert.deepEqual(flow.edges, [edge]);
  });

  it("a canvas that says nothing about what it saw saves as before (absent = deleted), stale nodes still kept", async () => {
    const { id, nodes: loaded } = await canvas();
    await store.patchFlowNode(id, "n_doc", { markdown: "Chat." });
    const res = await put({ id, nodes: [loaded[0]], edges: [] });
    assert.deepEqual(res.json.kept, [{ id: "n_doc", ver: 1 }]);
    const now = await stored(id);
    assert.deepEqual(now.map((n) => n.id), ["n_doc"]);
    assert.equal(now[0].data.markdown, "Chat.");
  });
});

describe("the property of a document (what the canvas sends, through PUT /api/flow)", () => {
  const ALPHA = "sc-domain:alpha.example";
  const BETA = "sc-domain:beta.example";

  // Both are connected: a document is only filed under a connected property (PUT /api/flow).
  const holder = globalThis as unknown as Record<string, unknown>;
  before(() => {
    holder[PROPERTY_LIST_CACHE_KEY] = { at: Date.now() + 3_600_000, result: { properties: [ALPHA, BETA].map((siteUrl) => ({ siteUrl })), connected: true } };
  });
  after(() => {
    holder[PROPERTY_LIST_CACHE_KEY] = null;
  });

  async function filed(property: string | null): Promise<string> {
    const flow = await store.createFlowWithNodes(property, "Guide", [
      { id: "n_doc", type: "content", position: { x: 0, y: 0 }, data: { kind: "content", title: "Guide", markdown: "# Guide\n\nWords." } },
    ]);
    return flow!.id;
  }

  /** The canvas: reads the document as it does on open, then sends what it would (null: it sends nothing). */
  async function open(id: string) {
    const { seq } = (await store.getFlow(id))!;
    const res = await flowRoute.GET(new NextRequest(`${ORIGIN}/api/flow?seq=${seq}`, { headers: HEADERS }));
    const { flow } = (await res.json()) as {
      flow: { id: string; name: string; property: string | null; nodes: CanvasNodeLike[]; edges: CanvasEdgeLike[] };
    };
    const saved = { name: flow.name, property: flow.property, nodes: new Map(flow.nodes.map((n) => [n.id, n])), order: flow.nodes.map((n) => n.id), edges: flow.edges };
    // What React Flow does to every card once it is on screen.
    const nodes = flow.nodes.map((n) => ({ ...n, measured: { width: 380, height: 412 }, selected: false }));
    return async (over: { nodes?: CanvasNodeLike[]; picked?: string; selected?: string | null } = {}) => {
      const body = canvasSave({ id, name: flow.name, nodes, edges: flow.edges, saved, picked: null, selected: ALPHA, ...over });
      if (!body) return null;
      const sent = await put(body as unknown as Record<string, unknown>);
      assert.equal(sent.status, 200);
      return sent.json as { ok: boolean; property: string | null };
    };
  }

  const edited = (markdown: string): CanvasNodeLike[] => [
    { id: "n_doc", type: "content", position: { x: 0, y: 0 }, data: { kind: "content", title: "Guide", markdown } },
  ];
  const now = async (id: string) => {
    const flow = (await store.getFlow(id))!;
    return { property: flow.property, updatedAt: flow.updatedAt, markdown: (flow.nodes as Node[])[0].data.markdown };
  };
  /** The Brains that hold this document. */
  const brains = async (id: string): Promise<string[]> => {
    await settleBeforeForget({ scope: "(nothing held is dropped)" });
    const { rows } = await (await pg())!.query<{ scope: string }>("SELECT scope FROM brain_nodes WHERE kind = 'flow' AND right(id, $1) = $2", [
      id.length + 5,
      `flow:${id}`,
    ]);
    return rows.map((r) => r.scope);
  };

  it("opening a document filed under another property sends nothing: same property, same updated time, no Brain node", async () => {
    for (const property of [BETA, null]) {
      const id = await filed(property);
      const before = await now(id);
      const send = await open(id);
      assert.equal(await send(), null, `${property}: nothing to send`);
      assert.deepEqual(await now(id), before);
      assert.equal(before.property, property);
      assert.deepEqual(await brains(id), []);
    }
  });

  it("an edit made with another property selected is saved and remembered under the document's own", async () => {
    const id = await filed(BETA);
    const before = await now(id);
    const answer = await (await open(id))({ nodes: edited("Edited.") });
    assert.equal(answer?.property, BETA, "the answer says where the document is");
    const after = await now(id);
    assert.equal(after.markdown, "Edited.");
    assert.equal(after.property, BETA);
    assert.notEqual(after.updatedAt, before.updatedAt, "a real edit still counts as an update");
    assert.deepEqual(await brains(id), ["beta.example"]);
  });

  it("a pick in the canvas's menu moves the document, and its Brain node is the new property's", async () => {
    const id = await filed(BETA);
    assert.equal((await (await open(id))({ picked: ALPHA, selected: ALPHA }))?.property, ALPHA);
    assert.equal((await now(id)).property, ALPHA);
    assert.deepEqual(await brains(id), ["alpha.example"]);
  });

  it("a pick of a property that isn't connected saves the edit, and leaves the document and its Brain node where they are", async () => {
    const id = await filed(BETA);
    const answer = await (await open(id))({ nodes: edited("Kept."), picked: "sc-domain:gone.example" });
    assert.equal(answer?.property, BETA);
    assert.deepEqual(await now(id).then((f) => [f.property, f.markdown]), [BETA, "Kept."]);
    assert.deepEqual(await brains(id), ["beta.example"]);
  });

  it("a document with no property is filed by its first edit and stays there", async () => {
    const id = await filed(null);
    assert.equal((await (await open(id))({ nodes: edited("First.") }))?.property, ALPHA);
    assert.deepEqual(await brains(id), ["alpha.example"]);
    // Opened and edited again with another property selected.
    assert.equal((await (await open(id))({ nodes: edited("Second."), selected: BETA }))?.property, ALPHA);
    assert.deepEqual(await now(id).then((f) => [f.property, f.markdown]), [ALPHA, "Second."]);
  });

  it("defaultProperty never moves a document, even from a canvas that still thinks it has none", async () => {
    const id = await filed(null);
    const stale = await open(id); // this canvas read the document before it was filed
    assert.equal((await (await open(id))({ picked: BETA }))?.property, BETA);
    const answer = await stale({ nodes: edited("From the older canvas."), selected: ALPHA });
    assert.equal(answer?.property, BETA, "the answer puts that canvas right");
    assert.deepEqual(await now(id).then((f) => [f.property, f.markdown]), [BETA, "From the older canvas."]);
    for (const defaultProperty of ["", 7, null]) {
      const unfiled = await filed(null);
      await put({ id: unfiled, nodes: edited("x"), edges: [], defaultProperty });
      assert.equal((await now(unfiled)).property, null, `${JSON.stringify(defaultProperty)} files nothing`);
    }
  });
});

describe("the Planner's document overlay saves only onto the version it read (PATCH /api/planner/doc ifVer)", () => {
  const patch = (body: Record<string, unknown>) =>
    docRoute.PATCH(new NextRequest(`${ORIGIN}/api/planner/doc`, { method: "PATCH", headers: HEADERS, body: JSON.stringify(body) }));

  it("a save made from before AI chat's change is refused with 409 and the node as it is now; nothing is written", async () => {
    const { id } = await canvas();
    const first = await patch({ flowId: id, nodeId: "n_doc", ifVer: 0, patch: { markdown: "Overlay typed." } });
    assert.equal(first.status, 200);
    const firstJson = await first.json();
    assert.equal(firstJson.node.data.ver, 1, "the answer carries the new version for the next save");

    await store.patchFlowNode(id, "n_doc", { markdown: "Chat's words." }); // ver 2
    const stale = await patch({ flowId: id, nodeId: "n_doc", ifVer: 1, patch: { markdown: "Overlay typed more." } });
    assert.equal(stale.status, 409);
    const body = await stale.json();
    assert.equal(body.error, "stale");
    assert.equal(body.exists, true);
    assert.equal(body.node.data.markdown, "Chat's words.");
    assert.equal(body.node.data.ver, 2);
    assert.equal((await stored(id))[0].data.markdown, "Chat's words.", "nothing was written");

    const onto = await patch({ flowId: id, nodeId: "n_doc", ifVer: 2, patch: { markdown: "Mine over chat's." } });
    assert.equal(onto.status, 200);
    assert.equal((await stored(id))[0].data.markdown, "Mine over chat's.");

    const gone = await patch({ flowId: id, nodeId: "n_missing", ifVer: 0, patch: { markdown: "x" } });
    assert.equal(gone.status, 404, "a deleted node is still not_found, not stale");
    const plain = await patch({ flowId: id, nodeId: "n_doc", patch: { title: "No precondition" } });
    assert.equal(plain.status, 200, "a PATCH without ifVer saves as before");
  });
});
