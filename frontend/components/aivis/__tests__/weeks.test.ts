// The Timeline and the share ring: every mention is in exactly one place (a week, earlier, or with no
// date), in the same days the table shows, and the ring's shares are the table's and add up to 100%.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MergedPrompt } from "@/lib/geo/visibility/mentions";
import { dayKey, dayOfKey, daysOf, shareSlices, weeksOf } from "../mentions/weeks";

const mention = (question: string, firstFound: string | null, found: MergedPrompt["found"] = "database"): MergedPrompt => ({
  question, platform: "Google AI", model: "", volume: 1, cited: true, citedUrl: "", position: 1, sources: 1,
  found, isNew: false, named: true, checkPlatforms: [], excerpt: "", firstFound, lastSeen: firstFound, gone: false,
});
/** Local time, as the user's computer has it. */
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString();
// A Tuesday.
const now = new Date(2026, 11, 1, 15);

describe("weeksOf", () => {
  it("has the last 16 weeks, from Monday, oldest first", () => {
    const { weeks } = weeksOf([], now);
    assert.equal(weeks.length, 16);
    assert.equal(weeks[15].start, "2026-11-30");
    assert.equal(weeks[0].start, "2026-08-17");
    // The clocks change in this time in many places, so each step is checked, not the time between them.
    for (const w of weeks) assert.equal(dayOfKey(w.start).getDay(), 1, w.start);
    assert.equal(new Set(weeks.map((w) => w.start)).size, 16);
  });

  it("counts every mention once, and the parts of a week are all of it", () => {
    const rows = [
      mention("monday", at(2026, 11, 30, 0)),
      mention("sunday before", at(2026, 11, 29, 23), "check"),
      mention("both", at(2026, 11, 24), "both"),
      mention("first week", at(2026, 8, 17, 0)),
      mention("just before it", at(2026, 8, 16, 23)),
      mention("years ago", at(2019, 1, 1)),
      mention("tomorrow", at(2026, 12, 2)),
      mention("next week: another clock", at(2026, 12, 9)),
      mention("no date", null),
      mention("not a date", "soon"),
    ];
    const { weeks, earlier, undated } = weeksOf(rows, now);
    const by = (start: string) => weeks.find((w) => w.start === start)!.rows.map((r) => r.question);
    assert.deepEqual(by("2026-11-30"), ["monday", "tomorrow", "next week: another clock"]);
    assert.deepEqual(by("2026-11-23"), ["sunday before", "both"]);
    assert.deepEqual(by("2026-08-17"), ["first week"]);
    assert.deepEqual([earlier, undated], [2, 2]);
    assert.equal(weeks.reduce((n, w) => n + w.rows.length, 0) + earlier + undated, rows.length);
    for (const w of weeks) assert.equal(w.database + w.own, w.rows.length, w.start);
    const last = weeks.find((w) => w.start === "2026-11-23")!;
    assert.deepEqual([last.database, last.own], [1, 1], "one in the database too counts as in the database");
  });

  it("lists a week's days newest first, in the user's own days", () => {
    const days = daysOf([mention("a", at(2026, 11, 24, 23)), mention("b", at(2026, 11, 26, 0)), mention("c", at(2026, 11, 24, 1))]);
    assert.deepEqual(days.map((d) => [d.day, d.rows.map((r) => r.question)]), [["2026-11-26", ["b"]], ["2026-11-24", ["a", "c"]]]);
    assert.equal(dayKey(dayOfKey("2026-03-29")), "2026-03-29");
  });
});

describe("shareSlices", () => {
  const site = (domain: string, share: number, isYou = false) => ({ domain, share, isYou });
  it("shows the table's own shares, and everything else together", () => {
    const rows = [site("a", 0.3), site("example.com", 0.2, true), site("b", 0.1), site("c", 0.1), site("d", 0.05), site("e", 0.05)];
    const slices = shareSlices(rows);
    assert.deepEqual(slices.slice(0, 5).map((s) => s.share), rows.slice(0, 5).map((r) => r.share));
    assert.equal(slices[5].domain, null);
    assert.ok(Math.abs(slices[5].share - 0.25) < 1e-9, "the sites after the fifth, and those the report doesn't list");
    assert.ok(Math.abs(slices.reduce((n, s) => n + s.share, 0) - 1) < 1e-9);
    slices.forEach((s, i) => assert.ok(Math.abs(s.from - slices.slice(0, i).reduce((n, x) => n + x.share, 0)) < 1e-9));
  });
  it("has no extra slice when the sites are everything, and nothing without any", () => {
    assert.equal(shareSlices([site("a", 0.75), site("b", 0.25)]).length, 2);
    assert.deepEqual(shareSlices([]), []);
    assert.deepEqual(shareSlices([site("a", 0)]), []);
  });
});
