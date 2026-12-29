// What's saved when an AI Flow page is hidden, reloaded or closed (../leaving.ts). The page here is pretend,
// but what it sends is the real canvasSave's, and the server keeps what the real merge says. How FlowApp and
// FlowEditor use it is checked in their code, and in the app itself.
// `node components/flow/__tests__/run.mjs leaving`
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { CanvasNodeLike } from "../live";

const { KEEPALIVE_BYTES, left, whenLeaving } = await import("../leaving");
const { canvasSave } = await import("../autosave");
const { mergeCanvasSave, verOf } = await import("@/lib/flow/merge");

const card = (id: string, markdown: string, ver = 0): CanvasNodeLike => ({ id, type: "content", position: { x: 0, y: 0 }, data: { kind: "content", markdown, ...(ver ? { ver } : {}) } }) as never;
const textOf = (nodes: readonly CanvasNodeLike[]) => Object.fromEntries(nodes.map((n) => [n.id, (n.data as { markdown: string }).markdown]));

/** A page with a canvas and one editor. Nothing here waits: a page that's closing can't. */
function page(saved: CanvasNodeLike[] = [card("a", "first")]) {
  let nodes = saved;
  let base = new Map(saved.map((n) => [n.id, n]));
  let order = saved.map((n) => n.id);
  let [timer, typed, writing, unconfirmed] = [false, null as string | null, false, false];
  const server = { nodes: saved };
  const sent: { text: string; keepalive?: true; answer: (ok?: boolean) => void }[] = [];
  let [open, queued] = [0, 0];
  const send = (leaving: boolean) => {
    timer = false;
    const was = nodes;
    const body = canvasSave({ id: "f", name: "n", nodes: was, edges: [], saved: { name: "n", property: "p", nodes: base, order, edges: [], unconfirmed }, picked: null, selected: "p" });
    if (!body) return;
    unconfirmed = true;
    open += 1;
    const text = JSON.stringify(body);
    sent.push({
      text, ...(leaving ? whenLeaving(text) : {}),
      answer(ok = true) {
        open -= 1;
        if (!ok) return;
        server.nodes = mergeCanvasSave({ nodes: server.nodes, edges: [] }, JSON.parse(text), JSON.parse(text).known).nodes as never;
        [unconfirmed, base, order] = [false, new Map(was.map((n) => [n.id, n])), was.map((n) => n.id)];
        if (queued && !open) for (; queued > 0; queued--) send(true);
      },
    });
  };
  const edit = (id: string, markdown: string) => void ([nodes, timer] = [nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, markdown } } : n)), true]);
  const hooks = {
    handOver: () => {
      if (typed === null || writing) return false;
      edit("a", typed);
      typed = null;
      return true;
    },
    waiting: () => timer || queued > 0, sending: () => open > 0, unconfirmed: () => unconfirmed, sendNow: () => send(true), sendNext: () => void (queued += 1),
  };
  return {
    server, sent,
    type: (text: string) => void (typed = text),
    /** 0.6 seconds after typing. */
    quiet: () => void hooks.handOver(),
    add: (id: string, text = id) => void ([nodes, timer] = [[...nodes, card(id, text)], true]),
    remove: (id: string) => void ([nodes, timer] = [nodes.filter((n) => n.id !== id), true]),
    /** 2.5 seconds after the last change. */
    autosave: () => send(false),
    ai: (on: boolean) => void (writing = on),
    hidden: () => left(false, hooks),
    going: () => left(true, hooks),
    answerAll: () => sent.splice(0).forEach((s) => s.answer()),
  };
}
type Page = ReturnType<typeof page>;

describe("a page that's reloaded or closed", () => {
  const EVENTS: [string, (p: Page) => void][] = [["pagehide", (p) => p.going()], ["visibilitychange", (p) => p.hidden()], ["both, at once", (p) => (p.going(), p.hidden())], ["both, the other way round", (p) => (p.hidden(), p.going())], ["both, twice", (p) => (p.going(), p.hidden(), p.going(), p.hidden())]];
  for (const [event, leave] of EVENTS) {
    for (const [when, wait] of [["0.5 seconds", () => undefined], ["2 seconds", (p: Page) => p.quiet()]] as const) {
      it(`saves what was typed and added ${when} before, once, as it returns (${event})`, () => {
        for (const change of [(p: Page) => p.type("typed"), (p: Page) => p.add("b"), (p: Page) => (p.type("typed"), p.add("b"))]) {
          const p = page();
          change(p);
          const wanted = textOf([card("a", String(change).includes("typed") ? "typed" : "first"), ...(String(change).includes('"b"') ? [card("b", "b")] : [])]);
          wait(p);
          leave(p);
          assert.equal(p.sent.length, 1, "saved once, before it returned");
          assert.equal(p.sent[0].keepalive, true);
          p.answerAll();
          assert.deepEqual(textOf(p.server.nodes), wanted);
          leave(p);
          assert.equal(p.sent.length, 0, "and never again");
        }
      });
    }
    it(`with nothing to save, sends nothing (${event})`, () => {
      const p = page();
      leave(p);
      p.type("typed");
      p.quiet();
      p.autosave();
      p.answerAll();
      leave(p);
      assert.equal(p.sent.length, 0);
    });
  }

  it("never saves text the AI is still writing", () => {
    const p = page();
    p.type("half of it");
    p.ai(true);
    p.going();
    assert.equal(p.sent.length, 0);
    p.add("b");
    p.going();
    p.answerAll();
    assert.deepEqual(textOf(p.server.nodes), { a: "first", b: "b" }, "another change is still saved");
  });

  it("while another save is being sent: one that's going saves at once, and one that's only hidden waits its turn", () => {
    for (const going of [true, false]) {
      const p = page();
      p.add("b");
      p.autosave();
      p.type("typed");
      if (going) p.going();
      else p.hidden();
      assert.equal(p.sent.length, going ? 2 : 1);
      p.answerAll();
      p.answerAll();
      assert.deepEqual(textOf(p.server.nodes), { a: "typed", b: "b" });
    }
    // Hidden, then closed while it's still waiting.
    const p = page();
    p.add("b");
    p.autosave();
    p.type("typed");
    p.hidden();
    p.going();
    assert.ok(p.sent.at(-1)!.text.includes("typed"));
  });

  it("never sends again what's already on its way, and tries again after one that failed", () => {
    const p = page();
    p.type("typed");
    p.going();
    p.going();
    p.hidden();
    assert.equal(p.sent.length, 1);
    p.sent.shift()!.answer(false);
    assert.deepEqual(textOf(p.server.nodes), { a: "first" });
    p.hidden();
    p.going();
    assert.equal(p.sent.length, 1, "once");
    p.answerAll();
    assert.deepEqual(textOf(p.server.nodes), { a: "typed" });
  });

  it("never overwrites a newer version, and never brings back what was deleted", () => {
    const p = page([card("a", "first"), card("gone", "deleted here"), card("theirs", "old")]);
    p.server.nodes = [card("a", "AI chat's newer words", 1), card("gone", "deleted here"), card("theirs", "old"), card("new", "added since", 1)];
    p.type("older words");
    p.remove("gone");
    p.going();
    p.answerAll();
    assert.deepEqual(textOf(p.server.nodes), { a: "AI chat's newer words", theirs: "old", new: "added since" });
    assert.equal(verOf(p.server.nodes.find((n) => n.id === "a")!), 1);
  });

  it("uses keepalive only for a save that fits, in bytes, and still sends a bigger one", () => {
    assert.deepEqual(whenLeaving("a".repeat(KEEPALIVE_BYTES)), { keepalive: true });
    for (const big of ["a".repeat(KEEPALIVE_BYTES + 1), "é".repeat(KEEPALIVE_BYTES / 2 + 1), "漢".repeat(KEEPALIVE_BYTES / 3 + 1), "😀".repeat(KEEPALIVE_BYTES / 4 + 1)]) assert.deepEqual(whenLeaving(big), {});
    assert.ok(KEEPALIVE_BYTES < 64 * 1024);
    const p = page();
    p.type("long ".repeat(30_000));
    p.going();
    p.hidden();
    assert.equal(p.sent.length, 1);
    assert.equal(p.sent[0].keepalive, undefined);
  });
});

describe("AI Flow's page and editors", () => {
  const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  it("use it for both events, and draw what the editors hand over before saving", () => {
    const app = read("FlowApp.tsx");
    assert.match(app, /window\.addEventListener\("pagehide", onHide\)/);
    assert.match(app, /document\.addEventListener\("visibilitychange", onVisibility\)/);
    assert.match(app, /flushSync\(\(\) => void window\.dispatchEvent\(event\)\)/);
    assert.match(app, /\.\.\.\(leaving \? whenLeaving\(text\) : \{\}\)/);
    const editor = read("FlowEditor.tsx");
    assert.match(editor, /if \(!timerRef\.current \|\| busyRef\.current\) return;\s*clearTimeout\(timerRef\.current\);\s*timerRef\.current = null;\s*flush\(\);/);
    assert.match(editor, /const flush = \(\) => \{/, "it can't wait for anything");
    for (const src of [app, editor, read("leaving.ts")]) assert.doesNotMatch(src, /["']beforeunload["']|sendBeacon|localStorage\.setItem\([^)]*markdown/);
  });
});
