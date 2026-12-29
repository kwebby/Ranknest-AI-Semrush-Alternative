// "From the answer" must never end, or start, inside a Markdown link, a word or a character, and must
// only ever be plain text. The server cuts an answer at 240 UTF-16 units, and a check's at both ends.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { excerptText } from "../grounding/excerpt";

const MAX = 240;
/** What the server keeps of a fetched answer (lib/geo/grounding/server.ts). */
const serverCut = (text: string) => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > MAX ? `${one.slice(0, MAX)}…` : one;
};
const FILLER = "Pick the right pair of shoes for the ground you run on most of the time, then think about how they fit. ".repeat(4);
/** An excerpt that's cut exactly after `end`. */
const cutAfter = (end: string) => `${FILLER.slice(0, MAX - end.length - 1).replace(/\S+$/, (w) => "x".repeat(w.length))} ${end}…`;
const ending = (end: string, length = 30) => excerptText(cutAfter(end)).slice(-length);
const characters = (s: string) => Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s), (x) => x.segment);

/** Cuts `text` at every place it can be cut, and checks each result against the whole text as plain text. */
function everyCut(text: string, check: (shown: string, whole: string, saved: string) => void) {
  let cuts = 0;
  for (let before = 0; before < MAX; before += 1) {
    // The server closes up the spaces before it cuts.
    const whole = `${"a ".repeat(Math.floor(before / 2))}${before % 2 ? "b" : ""} ${text} ${FILLER}`.replace(/\s+/g, " ").trim();
    const saved = serverCut(whole);
    const shown = excerptText(saved);
    assert.ok(shown.endsWith("…"), saved);
    check(shown.slice(0, -1), excerptText(whole), saved);
    cuts += 1;
  }
  assert.equal(cuts, MAX);
}
/** The text is a start of the whole plain text, up to the end of a character. */
function isWholeStart(shown: string, whole: string, saved: string) {
  assert.ok(whole.startsWith(shown), `${JSON.stringify(shown)} isn't a start of ${JSON.stringify(whole.slice(0, 300))}, from ${JSON.stringify(saved)}`);
  let at = 0;
  for (const c of characters(whole)) {
    if (at >= shown.length) break;
    at += c.length;
  }
  assert.equal(at, shown.length, `${JSON.stringify(shown.slice(-20))} ends inside a character`);
  assert.ok(shown.isWellFormed(), "and has no half of one");
}

describe("the excerpt of an answer", () => {
  it("never ends inside a link, wherever it was cut", () => {
    const text = "Read [our **full** guide](https://example.com/guides/tents_(winter)?utm_source=x&b=2) first. It works. ([1](https://rival.example/best?utm_source=chatgpt.com)) Then see ![a tent](https://example.com/tent.png) and [[2]](https://b.example/x). ";
    everyCut(text, (shown, whole, saved) => {
      isWholeStart(shown, whole, saved);
      assert.doesNotMatch(shown, /\]\(|[[\]]|https?:|utm_|\.png|\($/, `${JSON.stringify(shown.slice(-60))} from ${JSON.stringify(saved.slice(-60))}`);
    });
    assert.equal(ending("well. ([1](https://campnotes.example/guides/best?utm_sou", 8), "x well.…", "a citation whose address is cut isn't there at all");
    assert.equal(ending("Read [our full guide](https://exa", 20), "Read our full guide…", "a link whose address is cut keeps its text");
    assert.equal(ending("Read [our full gui", 6), " Read…", "one whose text is cut isn't there");
    assert.equal(ending("see https://example.com/a-long-address/that-goes-on-for-quite-a-whi", 5), " see…", "part of an address isn't there either");
    assert.ok(excerptText(`[${"a long text ".repeat(30)}`.slice(0, MAX) + "…").startsWith("a long text a long"), "a link that's all there is keeps its words");
  });

  it("shows whole links as their text", () => {
    assert.equal(excerptText("Read [our guide](https://example.com/a_(b)) today."), "Read our guide today.");
    assert.equal(excerptText("It works. ([1](https://a.example/x)) Next"), "It works. (1) Next");
    assert.equal(excerptText("See <https://example.com/x> [a note] and [x] too"), "See https://example.com/x [a note] and [x] too", "brackets that aren't links stay");
  });

  it("keeps code as it's written", () => {
    assert.equal(excerptText("Use `[a](b)` and ``x ` y`` here, not `**c**`."), "Use [a](b) and x ` y here, not **c**.");
    assert.equal(excerptText("It is 5` tall. Read [this](https://example.com/x)"), "It is 5 tall. Read this", "a tick that nothing closes isn't code");
    everyCut("Run `npm run build -- --watch [all](x)` and then ``a ` b`` twice, in **bold** and *slanted* text. ", (shown) => {
      assert.ok(shown.isWellFormed());
      assert.doesNotMatch(shown, /``|\*\*(?!\w)/, shown);
    });
    assert.equal(ending("Use `npm run bui", 12), "Use npm run…");
  });

  it("never ends inside an emoji or a Hindi letter, with or without spaces", () => {
    const family = "👨‍👩‍👧‍👦";
    everyCut(`${family} 👍🏽 🇮🇳 ❤️ क्षेत्र में हिंदी की किताबें और ज्ञान श्री तम्बू, தமிழ் கூடாரம் `, (shown, whole, saved) => {
      isWholeStart(shown, whole, saved);
      const next = whole.slice(shown.length);
      assert.ok(!/^[\p{L}\p{M}]/u.test(next) || !/[\p{L}\p{M}]$/u.test(shown), `${JSON.stringify(shown.slice(-12))} ends inside a word, before ${JSON.stringify(next.slice(0, 6))}`);
    });
    for (const text of ["क्षेत्रज्ञान".repeat(30), family.repeat(40), "👍🏽🇮🇳".repeat(50), "帐篷很好用".repeat(60)])
      for (let skip = 0; skip < 12; skip += 1) {
        const whole = characters(text).slice(skip).join("");
        isWholeStart(excerptText(serverCut(`a${"b".repeat(skip)}${whole}`)).slice(0, -1), `a${"b".repeat(skip)}${whole}`, text.slice(0, 12));
      }
    assert.ok(excerptText(`${"a ".repeat(120).slice(0, MAX - 1)}\ud83d…`).isWellFormed(), "half an emoji");
  });

  it("doesn't start inside a word or a character either", () => {
    const rest = " in a tent works well here".repeat(8);
    assert.ok(excerptText(`…ेत्र${rest}`).startsWith("…in a tent"), "a Hindi letter");
    assert.ok(excerptText(`…\udc68‍👧${rest}`).startsWith("…in a tent"), "a joined emoji");
    const shown = excerptText(`…‍👧${"帐篷很好用".repeat(30)}`);
    assert.ok(shown.startsWith("…篷"), shown.slice(0, 6));
    assert.ok(shown.isWellFormed());
  });

  it("leaves text that wasn't cut alone", () => {
    for (const text of ["", "Wait for it…", "…and then it rained.", "क्षेत्र 👨‍👩‍👧", "Short, with a comma,"]) assert.equal(excerptText(text), text);
    assert.equal(excerptText("**Bold** and _not_ changed"), "Bold and _not_ changed");
  });

  it("is only ever text, whatever is in it", () => {
    assert.equal(excerptText("<img src=x onerror=alert(1)> [a](javascript:alert(1))"), "<img src=x onerror=alert(1)> a", "shown as text, with no address to open");
    assert.equal(excerptText("[a](https://x.example) 0 `code`"), "a 0 code", "text can't stand in for code");
    assert.equal(excerptText(null as unknown as string), "");
    // Text made to be slow to read.
    const started = performance.now();
    for (const hard of ["[", "![", "[[", "`", "(", "[a](", "\\", "*a"]) excerptText(`${hard.repeat(MAX).slice(0, MAX)}…`);
    assert.ok(performance.now() - started < 2000);
  });
});
