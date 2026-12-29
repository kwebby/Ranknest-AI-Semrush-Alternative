// Renaming and deleting a chat from AI chat's rail: the two client calls (chatList renameChat
// and deleteChat, with a stub fetch) and the rail drawn to HTML — each row's Rename and Delete
// buttons with their labels, Rename off while the chat's reply is being written.
// `node components/aichat/__tests__/run.mjs manage`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// jiti compiles JSX to the classic React.createElement; the app's own build uses the automatic runtime.
(globalThis as { React?: typeof React }).React = React;

const list = await import("../chatList");
const { ChatSidebar } = await import("../ChatSidebar");

type Call = { url: string; method: string; body: unknown };

/** A fetch that records each call and answers from `answer(url, method)`. */
function stubFetch(answer: (url: string, method: string) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return answer(url, method);
  }) as typeof fetch;
  return { f, calls };
}

const SAVED = { id: "conv-1", title: "old name", messages: [{ id: "u1", role: "user", content: "hi", runId: "run_1" }], property: "kelmio.example" };

describe("renameChat", () => {
  it("reads the chat by its stable id, then saves it back whole with the new name", async () => {
    const { f, calls } = stubFetch((url) => (url.startsWith("/api/ai/chat/conversation") ? Response.json({ conversation: SAVED }) : Response.json({ id: "row-2" })));
    assert.equal(await list.renameChat("conv-1", "  Dentist   SEO\nplan  ", f), null);
    assert.deepEqual(
      calls.map((c) => `${c.method} ${c.url}`),
      ["GET /api/ai/chat/conversation?id=conv-1", "POST /api/ai/chat/save"],
    );
    assert.deepEqual(calls[1].body, { conversation: { ...SAVED, title: "Dentist SEO plan" } });
  });

  it("says why when it can't: a run is writing it, it was deleted, an empty name, the server failed", async () => {
    const busy = stubFetch((url) => (url.startsWith("/api/ai/chat/conversation") ? Response.json({ conversation: SAVED }) : Response.json({ error: "run_active" }, { status: 409 })));
    assert.equal(await list.renameChat("conv-1", "New", busy.f), "AI chat is still writing this chat's reply. Rename it once the reply is done.");
    const gone = stubFetch(() => Response.json({ error: "not_found" }, { status: 404 }));
    assert.equal(await list.renameChat("conv-1", "New", gone.f), "That chat no longer exists.");
    assert.equal(gone.calls.length, 1, "nothing is saved for a chat that is gone");
    const none = stubFetch(() => Response.json({}));
    assert.equal(await list.renameChat("conv-1", "   ", none.f), "A chat needs a name.");
    assert.equal(none.calls.length, 0);
    const down = stubFetch(() => {
      throw new TypeError("fetch failed");
    });
    assert.match((await list.renameChat("conv-1", "New", down.f))!, /^Couldn't rename the chat/);
  });

  it("a name is one line of at most 120 characters", () => {
    assert.equal(list.cleanChatTitle(`a\tb\n${"x".repeat(200)}`).length, 120);
    assert.equal(list.cleanChatTitle("  a \n b  "), "a b");
  });
});

describe("deleteChat", () => {
  it("deletes by row id and names the chat by its stable id, so a stale row id still finds it", async () => {
    const { f, calls } = stubFetch(() => Response.json({ ok: true }));
    assert.equal(await list.deleteChat("conv 1", "row-9", f), true);
    assert.deepEqual(calls.map((c) => `${c.method} ${c.url}`), ["DELETE /api/history/row-9?conversation=conv%201"]);
    // No row id at hand (the list had not loaded it): the stable id alone.
    const second = stubFetch(() => Response.json({ ok: true }));
    await list.deleteChat("conv-2", null, second.f);
    assert.equal(second.calls[0].url, "/api/history/conv-2?conversation=conv-2");
  });

  it("false when the server or the network fails, so the dialog can say so", async () => {
    assert.equal(await list.deleteChat("c", "r", stubFetch(() => Response.json({ error: "db_error" }, { status: 500 })).f), false);
    assert.equal(
      await list.deleteChat(
        "c",
        "r",
        stubFetch(() => {
          throw new TypeError("fetch failed");
        }).f,
      ),
      false,
    );
  });
});

describe("the rail's row actions", () => {
  const draw = (running: string[] = []) =>
    renderToStaticMarkup(
      createElement(ChatSidebar, {
        conversations: [
          { id: "c1", title: "Dentist SEO plan", createdAt: new Date().toISOString(), scope: "kelmio.example" },
          { id: "c2", title: "Working on it", createdAt: new Date().toISOString(), scope: "kelmio.example" },
        ],
        activeId: "c1",
        loading: false,
        propertyName: "kelmio.example",
        allProperties: false,
        runningIds: new Set(running),
        placeOf: (s: string) => s,
        onToggleAll: () => {},
        onRetry: () => {},
        onSelect: () => {},
        onNew: () => {},
        onOpenSettings: () => {},
        onCollapse: () => {},
        onRename: async () => null,
        onDelete: async () => true,
      }),
    );

  it("every row has a labelled Rename and Delete, outside the row's own button", () => {
    const html = draw();
    for (const title of ["Dentist SEO plan", "Working on it"]) {
      assert.match(html, new RegExp(`<button type="button" aria-label="Rename “${title}”"[^>]*title="Rename"`));
      assert.match(html, new RegExp(`<button type="button" aria-label="Delete “${title}”"[^>]*title="Delete"`));
    }
    // A button inside a button is invalid HTML: the actions sit beside the row's select button.
    assert.ok(!/<button[^>]*>(?:(?!<\/button>).)*<button/s.test(html), "no nested buttons");
    // Shown on hover and keyboard focus, always on a touch screen.
    assert.match(html, /group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100/);
    assert.ok(!html.includes('role="alertdialog"'), "nothing asks until Delete is pressed");
  });

  it("Rename is off while that chat's reply is being written; Delete stays on (it stops the run)", () => {
    const html = draw(["c2"]);
    assert.match(html, /<button type="button" disabled="" aria-label="Rename “Working on it”"[^>]*title="Rename it once the reply is done"/);
    assert.match(html, /<button type="button" aria-label="Delete “Working on it”"/);
    assert.match(html, /<button type="button" aria-label="Rename “Dentist SEO plan”"[^>]*title="Rename"/);
  });
});
