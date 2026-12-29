// A chat scrolling to the cards a run stops at (../cardScroll): a new waiting card shows from its
// top (one that fits, whole), a tall one holds the scroll while it waits — the chat no longer
// follows its end until the user scrolls down to it or the card is answered — and a hidden chat
// (the Dock closed) brings the card into view when it is shown. A stand-in scroll box, no DOM.
// `node components/aichat/__tests__/run.mjs cardScroll`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { CardScroller, cardScrollTop } = await import("../cardScroll");

describe("where a card is scrolled to", () => {
  it("a card taller than the chat: its top, just below the chat's top edge", () => {
    // 1100×760 AI chat: a 386 px box, the setup card 1,700 px tall starting 900 px down.
    assert.equal(cardScrollTop({ scrollTop: 2214, viewHeight: 386, cardTop: 900, cardHeight: 1700 }), 888);
    assert.equal(cardScrollTop({ scrollTop: 888, viewHeight: 386, cardTop: 900, cardHeight: 1700 }), null, "already there");
    assert.equal(cardScrollTop({ scrollTop: 50, viewHeight: 386, cardTop: 4, cardHeight: 1700 }), 0, "never above the top");
  });

  it("a card that fits: whole, moving as little as possible", () => {
    assert.equal(cardScrollTop({ scrollTop: 0, viewHeight: 600, cardTop: 700, cardHeight: 200 }), 312, "below: its bottom comes into view");
    assert.equal(cardScrollTop({ scrollTop: 900, viewHeight: 600, cardTop: 700, cardHeight: 200 }), 688, "above: its top comes into view");
    assert.equal(cardScrollTop({ scrollTop: 400, viewHeight: 600, cardTop: 700, cardHeight: 200 }), null, "already whole");
  });
});

/** A scroll box holding cards at given offsets (in its scrolled content). */
function box(viewHeight: number, cards: { id: string; top: number; height: number }[]) {
  const scrolls: { top: number; behavior: string }[] = [];
  const el = {
    scrollTop: 0,
    clientHeight: viewHeight,
    cards,
    scrolls,
    getBoundingClientRect: () => ({ top: 100 }),
    querySelectorAll: () =>
      el.cards.map((c) => ({
        getAttribute: (name: string) => (name === "data-waiting-card" ? c.id : null),
        // The box sits 100 px down the window; a card's rect moves with the scroll.
        getBoundingClientRect: () => ({ top: 100 + c.top - el.scrollTop, height: c.height }),
      })),
    scrollTo: (o: { top: number; behavior: "auto" | "smooth" }) => {
      scrolls.push(o);
      el.scrollTop = o.top;
    },
  };
  return el;
}

describe("a chat with cards", () => {
  it("a new tall card is brought in from its top, and the chat stops following its end while it waits", () => {
    const stick = { current: true };
    let now = 1_000;
    const s = new CardScroller(stick, () => now, () => false);
    const el = box(386, [{ id: "ch_1", top: 900, height: 1700 }]);
    el.scrollTop = 2214;
    assert.equal(s.settle(el), "new", "the chat must not jump to its end");
    assert.deepEqual(el.scrolls, [{ top: 888, behavior: "smooth" }]);
    assert.equal(s.holding, "ch_1");
    assert.equal(stick.current, false);
    // Later updates (a status line, a ping) leave it where the user is reading.
    assert.equal(s.settle(el), "held");
    assert.equal(el.scrolls.length, 1, "brought into view once, not on every update");
    // Scroll events while the smooth scroll runs are not the user's.
    s.scrolled(true);
    assert.equal(s.holding, "ch_1");
    // The user reads down to the buttons: the end is theirs again.
    now += 1_000;
    s.scrolled(false);
    assert.equal(s.holding, "ch_1");
    s.scrolled(true);
    assert.equal(s.holding, null);
    assert.equal(s.settle(el), false, "the chat follows its end again");
  });

  it("answering the card hands the scroll back; the next card is brought in from its top", () => {
    const stick = { current: true };
    const s = new CardScroller(stick, () => 0, () => true);
    const el = box(400, [{ id: "setup", top: 300, height: 1200 }]);
    s.settle(el);
    assert.deepEqual(el.scrolls, [{ top: 288, behavior: "auto" }], "asked for less motion: a jump");
    assert.equal(stick.current, false);
    el.cards = [];
    assert.equal(s.settle(el), false, "answered: follow the end");
    assert.equal(stick.current, true);
    assert.equal(s.holding, null);
    // The approval card arrives in the same update the setup card leaves.
    el.cards = [{ id: "approval", top: 1600, height: 900 }];
    assert.equal(s.settle(el), "new");
    assert.equal(el.scrolls.at(-1)!.top, 1588);
    assert.equal(s.holding, "approval");
  });

  it("a card that fits is shown whole and holds nothing: the chat keeps following its end", () => {
    const stick = { current: true };
    const s = new CardScroller(stick, () => 0, () => true);
    const el = box(600, [{ id: "spend", top: 700, height: 150 }]);
    assert.equal(s.settle(el), "new");
    assert.deepEqual(el.scrolls, [{ top: 262, behavior: "auto" }]);
    assert.equal(s.holding, null);
    assert.equal(stick.current, true);
    assert.equal(s.settle(el), false);
  });

  it("a chat with no height (the Dock closed) brings the card in when it is shown; reopening shows it again", () => {
    const s = new CardScroller(undefined, () => 0, () => true);
    const el = box(0, [{ id: "ch_1", top: 900, height: 1700 }]);
    assert.equal(s.settle(el), false);
    assert.equal(el.scrolls.length, 0);
    el.clientHeight = 500;
    assert.equal(s.settle(el), "new");
    assert.equal(el.scrolls.at(-1)!.top, 888);
    // Closed and opened again while it still waits: the user came back for it.
    el.scrollTop = 2100;
    assert.equal(s.settle(el, { again: true }), "new");
    assert.equal(el.scrolls.at(-1)!.top, 888);
    assert.equal(el.scrolls.length, 2);
    assert.equal(s.settle(null), false);
  });
});
