// Deleting and renaming chats through the routes AI chat's rail calls: DELETE
// /api/history/[id] stops the chat's live run and nothing saves it back — by its row id, or by its
// stable id when the row id went stale because the run saved again; DELETE /api/history?tool=chat
// (and clearing everything) stops every chat run, while clearing another tool leaves them alone;
// a `tool` that is empty, unknown or repeated is refused, so it can never clear everything;
// and the rename the rail does (read the chat, save it back with a new title) works once no run
// is writing it, keeps every message, and is refused while one is.
// Same footing as the other files: a real PGlite, scripted plans and toolbox, no network.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pg, probe, request, setScript, waitFor } from "./setup";
import type { StartRunBody } from "../protocol";
import type { ChatConversation } from "@/lib/ai/chat";
import type { HistoryTool } from "@/lib/history/types";

const runs = await import("../runs");
const { conversationSaved, loadConversation } = await import("../conversation");
const runsRoute = await import("../../../../app/api/ai/runs/route");
const historyRoute = await import("../../../../app/api/history/route");
const historyItemRoute = await import("../../../../app/api/history/[id]/route");
const conversationRoute = await import("../../../../app/api/ai/chat/conversation/route");
const saveRoute = await import("../../../../app/api/ai/chat/save/route");
const { findHistoryEntry, saveHistory } = await import("@/lib/history/store");
const { HISTORY_TOOLS } = await import("@/lib/cleanup/targets");

async function start(body: Partial<StartRunBody> & { message: StartRunBody["message"] }) {
  const res = await runsRoute.POST(request("POST", "/api/ai/runs", { json: { surface: "chat", useMemory: false, ...body } }));
  const json = (await res.json()) as { runId: string; conversationId: string };
  assert.equal(res.status, 200, JSON.stringify(json));
  return { ...json, run: runs.getLiveRun(json.runId)! };
}

/** A run waiting at the gate tool, its chat saved (the row the rail lists). */
async function atGate(content: string) {
  setScript({ rounds: [{ tools: [{ name: "gate" }] }, { tools: [{ name: "echo", args: { text: "after delete" } }] }, { text: "never" }] });
  const started = await start({ message: { content } });
  await waitFor(() => probe.calls.at(-1)?.name === "gate" && probe.calls.at(-1)!.ctx.runId === started.run.id, "the gate");
  await conversationSaved(started.conversationId);
  const row = await findHistoryEntry("chat", started.conversationId);
  assert.ok(row, "the run saved the chat");
  return { ...started, rowId: row!.id };
}

async function rowsOf(conversationId: string) {
  const db = (await pg())!;
  const history = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM history WHERE tool = 'chat' AND query = $1", [conversationId])).rows[0].n;
  const stored = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM chat_runs WHERE conversation_id = $1", [conversationId])).rows[0].n;
  return { history, stored };
}

const itemParams = (id: string) => ({ params: Promise.resolve({ id }) });

describe("DELETE /api/history/[id] for a chat stops its run", () => {
  it("by row id: the live run is cancelled at once, nothing after it runs, and the chat stays deleted", async () => {
    const { run, conversationId, rowId } = await atGate("delete me from the rail");
    const res = await historyItemRoute.DELETE(request("DELETE", `/api/history/${rowId}`), itemParams(rowId));
    assert.deepEqual(await res.json(), { ok: true });
    // Stopped by the delete itself — the gate is still closed.
    await run.finished;
    assert.equal(run.status, "cancelled");
    probe.openGate();
    assert.ok(!probe.calls.some((c) => c.name === "echo" && c.ctx.runId === run.id), "nothing ran after the delete");
    await conversationSaved(conversationId);
    await waitFor(async () => (await rowsOf(conversationId)).stored === 0, "its chat_runs rows to go");
    assert.deepEqual(await rowsOf(conversationId), { history: 0, stored: 0 });
    assert.equal(await loadConversation(conversationId), null);
  });

  it("by a stale row id plus ?conversation=: the run re-saved under a new row id, the chat still goes", async () => {
    const { run, conversationId, rowId } = await atGate("delete me after another save");
    // What a run's next save does to the row id the rail holds (dedupe is delete + insert).
    const saved = (await loadConversation(conversationId))!;
    const fresh = await saveHistory({ tool: "chat", query: conversationId, title: saved.conversation.title, data: { conversation: saved.conversation }, dedupe: true, scope: saved.scope });
    assert.notEqual(fresh, rowId);
    const res = await historyItemRoute.DELETE(request("DELETE", `/api/history/${rowId}?conversation=${conversationId}`), itemParams(rowId));
    assert.equal(res.status, 200);
    await run.finished;
    assert.equal(run.status, "cancelled");
    probe.openGate();
    await conversationSaved(conversationId);
    await waitFor(async () => (await rowsOf(conversationId)).stored === 0, "its chat_runs rows to go");
    assert.deepEqual(await rowsOf(conversationId), { history: 0, stored: 0 });
  });

  it("a stale row id without ?conversation= deletes nothing else; a non-chat row is deleted as before", async () => {
    const other = await saveHistory({ tool: "keyword", query: "seo tools", title: "seo tools", data: { rows: [] }, dedupe: false, scope: "" });
    const res = await historyItemRoute.DELETE(request("DELETE", `/api/history/${other}?conversation=not-a-chat`), itemParams(other));
    assert.equal(res.status, 200);
    const db = (await pg())!;
    assert.equal((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM history WHERE id = $1", [other])).rows[0].n, 0);
    // An id that names nothing, and a conversation value that is not an id: harmless.
    const odd = await historyItemRoute.DELETE(request("DELETE", "/api/history/nope?conversation=a%20b%3Cc"), itemParams("nope"));
    assert.equal(odd.status, 200);
  });
});

describe("DELETE /api/history clears chats with their runs", () => {
  it("?tool=chat stops every chat run; clearing another tool leaves them working", async () => {
    const a = await atGate("first chat working");
    // Clearing keyword history is not clearing chats: the run keeps going.
    await historyRoute.DELETE(request("DELETE", "/api/history?tool=keyword"));
    assert.equal(a.run.status, "running");
    const res = await historyRoute.DELETE(request("DELETE", "/api/history?tool=chat"));
    assert.equal(res.status, 200);
    await a.run.finished;
    assert.equal(a.run.status, "cancelled");
    probe.openGate();
    await conversationSaved(a.conversationId);
    assert.deepEqual(await rowsOf(a.conversationId), { history: 0, stored: 0 });
    const db = (await pg())!;
    assert.equal((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM chat_runs")).rows[0].n, 0);
  });

  it("clearing everything (no tool) stops chat runs too", async () => {
    const b = await atGate("second chat working");
    await historyRoute.DELETE(request("DELETE", "/api/history"));
    await b.run.finished;
    assert.equal(b.run.status, "cancelled");
    probe.openGate();
    await conversationSaved(b.conversationId);
    assert.deepEqual(await rowsOf(b.conversationId), { history: 0, stored: 0 });
  });
});

describe("DELETE /api/history clears everything only when `tool` is left out", () => {
  /** How many rows each tool has saved. */
  const rows = async (): Promise<Record<string, number>> => {
    const found = await (await pg())!.query<{ tool: string; n: number }>("SELECT tool, count(*)::int AS n FROM history GROUP BY tool");
    return Object.fromEntries(found.rows.map((r) => [r.tool, r.n]));
  };
  const save = (tool: HistoryTool) => saveHistory({ tool, query: `kept ${tool}`, data: { ok: true }, scope: "" });
  const clear = (query: string) => historyRoute.DELETE(request("DELETE", `/api/history${query}`));

  /** Not just still marked as running: the chat does its next step, finishes and stays saved. */
  async function finishes({ run, conversationId }: Awaited<ReturnType<typeof atGate>>) {
    probe.openGate();
    await run.finished;
    assert.equal(run.status, "done");
    assert.ok(probe.calls.some((c) => c.name === "echo" && c.ctx.runId === run.id), "the step after the gate ran");
    await conversationSaved(conversationId);
    assert.deepEqual(await rowsOf(conversationId), { history: 1, stored: 1 });
  }

  // "constructor" is a name every object has, so a plain lookup would take it for a tool.
  const refused = ["?tool=", "?tool=nope", "?tool=LLMS", "?tool=all", "?tool=keyword%20", "?tool=constructor"];
  const repeated = ["?tool=keyword&tool=nope", "?tool=nope&tool=keyword", "?tool=keyword&tool=keyword"];
  for (const query of [...refused, ...repeated]) {
    it(`${query} is refused: nothing is deleted, and a running chat keeps going`, async () => {
      const chat = await atGate(`still working after ${query}`);
      await save("keyword");
      await save("llms");
      const before = await rows();
      assert.ok(before.chat && before.keyword && before.llms, "a chat, a keyword run and an llms.txt file are saved");

      const res = await clear(query);
      const body = (await res.json()) as { error?: string; message?: string };
      // Checked together, so a failure shows what was deleted and whether the chat was stopped.
      assert.deepEqual(
        { status: res.status, error: body.error, rows: await rows(), chat: chat.run.status },
        { status: 400, error: "unknown_tool", rows: before, chat: "running" },
      );
      assert.ok(body.message, "the answer says why");
      await finishes(chat);
    });
  }

  it("?tool=llms clears only llms.txt files, and a running chat keeps going", async () => {
    const chat = await atGate("still working while llms.txt files are cleared");
    await save("keyword");
    await save("llms");
    const { llms, ...others } = await rows();
    assert.ok(llms && others.chat && others.keyword, "a chat, a keyword run and an llms.txt file are saved");

    const res = await clear("?tool=llms");
    assert.deepEqual(
      { status: res.status, body: await res.json(), rows: await rows(), chat: chat.run.status },
      { status: 200, body: { ok: true, removed: llms }, rows: others, chat: "running" },
    );
    await finishes(chat);
  });

  it("every history tool clears its own rows and no others", async () => {
    for (const { id } of HISTORY_TOOLS) await save(id);
    const left = await rows();
    assert.deepEqual(Object.keys(left).sort(), HISTORY_TOOLS.map((t) => t.id).sort());
    for (const { id } of HISTORY_TOOLS) {
      const res = await clear(`?tool=${id}`);
      delete left[id];
      assert.deepEqual({ status: res.status, rows: await rows() }, { status: 200, rows: left }, `clearing ${id}`);
    }
  });

  it("leaving `tool` out still clears every tool", async () => {
    for (const { id } of HISTORY_TOOLS) await save(id);
    const res = await clear("");
    assert.deepEqual({ status: res.status, rows: await rows() }, { status: 200, rows: {} });
  });

  it("listing takes llms as a filter, and an unknown tool still lists everything", async () => {
    await clear("");
    await save("keyword");
    await save("llms");
    const listed = async (query: string) => {
      const res = await historyRoute.GET(request("GET", `/api/history${query}`));
      assert.equal(res.status, 200);
      return ((await res.json()) as { items: { tool: string }[] }).items.map((i) => i.tool).sort();
    };
    assert.deepEqual(await listed("?tool=llms"), ["llms"]);
    assert.deepEqual(await listed("?tool=nope"), ["keyword", "llms"]);
  });
});

describe("renaming a chat the way the rail does", () => {
  it("works once no run is writing it, keeps every message, and is refused while one is", async () => {
    setScript({ rounds: [{ tools: [{ name: "gate" }] }, { text: "The answer." }] });
    const { run, conversationId } = await start({ message: { content: "name me later" } });
    await waitFor(() => probe.calls.at(-1)?.name === "gate" && probe.calls.at(-1)!.ctx.runId === run.id, "the gate");
    const read = async () =>
      ((await (await conversationRoute.GET(request("GET", `/api/ai/chat/conversation?id=${conversationId}`))).json()) as { conversation: ChatConversation }).conversation;
    const busy = await saveRoute.POST(request("POST", "/api/ai/chat/save", { json: { conversation: { ...(await read()), title: "Too early" } } }));
    assert.equal(busy.status, 409);
    assert.equal(((await busy.json()) as { error: string }).error, "run_active");

    probe.openGate();
    await run.finished;
    await conversationSaved(conversationId);
    const before = await read();
    const ok = await saveRoute.POST(request("POST", "/api/ai/chat/save", { json: { conversation: { ...before, title: "Dentist SEO plan" } } }));
    assert.equal(ok.status, 200);
    const after = await read();
    assert.equal(after.title, "Dentist SEO plan");
    assert.deepEqual(after.messages, before.messages);
    // The rail lists it under the new name, once.
    const list = (await (await historyRoute.GET(request("GET", "/api/history?tool=chat"))).json()) as { items: { query: string; title: string }[] };
    assert.deepEqual(list.items.filter((i) => i.query === conversationId).map((i) => i.title), ["Dentist SEO plan"]);
    // A later turn keeps the name.
    setScript({ rounds: [{ text: "More." }] });
    const again = await start({ conversationId, message: { content: "one more thing" } });
    await again.run.finished;
    await conversationSaved(conversationId);
    assert.equal((await loadConversation(conversationId))!.conversation.title, "Dentist SEO plan");
  });
});
