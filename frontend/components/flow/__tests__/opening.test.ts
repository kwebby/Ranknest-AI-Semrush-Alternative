// What a double-click (or Enter on a selected card) does on the AI Flow canvas (components/flow/opening).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { doubleClick, isTypingKey, opensAs } = await import("../opening");
type Press = import("../opening").Press;

const on = (id: string | null, more: Partial<Press> = {}): Press => ({ id, onCard: id !== "", typing: false, moved: false, ...more });
const board = on("");
const control = on(null);
const normal = { onCard: true, plain: true, selecting: true };

describe("what each card opens", () => {
  it("opens the editor for documents, posts and notes", () => {
    for (const kind of ["content", "social", "note"] as const) assert.equal(opensAs(kind), "editor");
  });
  it("shows what's inside research, outlines and images", () => {
    for (const kind of ["research", "outline", "image"] as const) assert.equal(opensAs(kind), "view");
  });
  it("starts typing in text and sticky notes", () => {
    for (const kind of ["text", "sticky"] as const) assert.equal(opensAs(kind), "typing");
  });
  it("opens nothing for shapes, icons, drawings or a card that has gone", () => {
    for (const kind of ["shape", "icon", "draw", undefined] as const) assert.equal(opensAs(kind), null);
  });
});

describe("a double-click", () => {
  it("opens the card both presses were on", () => {
    assert.deepEqual(doubleClick([on("a"), on("a")], normal), { open: "a" });
  });
  it("opens the pressed card even when the canvas gets the event", () => {
    assert.deepEqual(doubleClick([on("a"), on("a")], { ...normal, onCard: false }), { open: "a" });
  });
  it("zooms on empty canvas", () => {
    assert.equal(doubleClick([board, board], { ...normal, onCard: false }), "leave");
    assert.equal(doubleClick([null, board], { ...normal, onCard: false }), "leave");
  });
  it("leaves buttons, links, fields and connection points alone", () => {
    assert.equal(doubleClick([control, control], normal), "leave");
    assert.equal(doubleClick([on("a"), control], normal), "leave");
    assert.equal(doubleClick([control, on("a")], normal), "leave");
  });
  it("never zooms the canvas for a press on a card", () => {
    const sent = { ...normal, onCard: false };
    assert.equal(doubleClick([control, control], sent), "stop");
    assert.equal(doubleClick([on("a"), on("b")], sent), "stop");
    assert.equal(doubleClick([on("a"), on("a", { moved: true })], sent), "stop");
  });
  it("needs both presses on the same card", () => {
    assert.equal(doubleClick([on("a"), on("b")], normal), "leave");
    assert.equal(doubleClick([board, on("a")], normal), "leave");
    assert.equal(doubleClick([null, on("a")], normal), "leave");
  });
  it("doesn't open a card that was dragged", () => {
    assert.equal(doubleClick([on("a", { moved: true }), on("a")], normal), "leave");
    assert.equal(doubleClick([on("a"), on("a", { moved: true })], normal), "leave");
  });
  it("selects a word where the user is typing", () => {
    assert.equal(doubleClick([on("a", { typing: true }), on("a", { typing: true })], normal), "leave");
    // Only there: the rest of that card still opens it.
    assert.deepEqual(doubleClick([on("a", { typing: true }), on("a")], normal), { open: "a" });
  });
  it("doesn't open while selecting several cards or drawing", () => {
    assert.equal(doubleClick([on("a"), on("a")], { ...normal, plain: false }), "leave");
    assert.equal(doubleClick([on("a"), on("a")], { ...normal, selecting: false }), "leave");
  });
});

describe("typing", () => {
  it("counts letters, Backspace and the arrow keys, but not Shift, Tab or Escape", () => {
    for (const key of ["a", " ", "Enter", "Backspace", "ArrowLeft"]) assert.equal(isTypingKey(key), true, key);
    for (const key of ["Shift", "Meta", "Control", "Alt", "Tab", "Escape"]) assert.equal(isTypingKey(key), false, key);
  });
});
