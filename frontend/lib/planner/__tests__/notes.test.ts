// How long a note can be, and where its title is cut. Nothing here needs the database.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { fitsInNote, noteTitle } = (await import("../types")) as typeof import("../types") & { fitsInNote?: (text: string) => boolean };
const { parseSaveBody } = await import("../store");

/** The way the board saves a note, with everything a note's data can have. */
const saved = (markdown: string) => {
  const data = { id: "n_abcdefghijkl", type: "note", position: { x: -12345.678, y: 98765.432 }, zIndex: 99999, width: 1200.5, height: 9000.25, data: { kind: "note", markdown, color: "yellow", w: 1200, h: 9000, time: "23:45", remindAt: 1_800_000_000_000, locked: true } };
  const result = parseSaveBody({ page: "day:2027-11-17", upserts: [{ id: data.id, kind: "note", day: "2027-11-17", data }], deletes: [] });
  return result.ok && !result.rejected.length;
};

describe("a pasted note", () => {
  it("can be as long as the server will save, and never longer", () => {
    assert.ok(fitsInNote, "the board checks before it adds one");
    // Each kind of text takes a different number of bytes: quotes and line breaks are written as two.
    for (const unit of ["a", "é", "漢", "😀", '"', "\n", "\\", "\u0001", "\ud83d"]) {
      let fits = 0;
      for (let step = 1 << 18; step >= 1; step >>= 1) if (fitsInNote(unit.repeat(fits + step))) fits += step;
      assert.ok(fits > 20_000, JSON.stringify(unit));
      assert.ok(saved(unit.repeat(fits)), `${JSON.stringify(unit)}: the longest one that fits is saved`);
      assert.ok(!fitsInNote(unit.repeat(fits + 1)));
    }
    assert.ok(fitsInNote("a".repeat(150_000)), "far longer than the 50,000 characters it used to be cut to");
    assert.ok(!saved("a".repeat(210 * 1024)), "so it's the server's limit that matters");
  });
});

describe("a note's title", () => {
  it("is never cut through an emoji", () => {
    for (const before of ["", "a"]) {
      for (const max of [10, 11, 80, 160]) {
        const title = noteTitle(before + "😀".repeat(200), max);
        assert.doesNotMatch(title, /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
        assert.ok(title.length <= max && title.length >= max - 2 && title.endsWith("…"), title);
      }
    }
    assert.equal(noteTitle("# Plan 😀"), "Plan 😀");
    assert.equal(noteTitle("a".repeat(100)), `${"a".repeat(79)}…`);
  });

  it("is a toggle's title when the note starts with one", () => {
    assert.equal(noteTitle("<details>\n<summary>Jobs &amp; <strong>more</strong></summary>\n\nInside\n\n</details>"), "Jobs & more");
    assert.equal(noteTitle("\n<details>\n<summary><h2>Head</h2></summary>\n</details>"), "Head");
    assert.equal(noteTitle("<details>\n\nInside\n\n</details>"), "Inside");
  });
});
