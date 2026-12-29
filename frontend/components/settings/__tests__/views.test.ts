// The sums behind two Settings views: which schedules are due on which day (schedules/week.ts), and the
// storage map's boxes (storage/treemap.ts). Both show the user's real data, so a wrong day or a box of
// the wrong size would be a wrong answer.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Cadence, ScheduleRecord } from "@/lib/schedule/types";
import { dayKey, dueOn, occurrences, weekDays, weekStart } from "../schedules/week";
import { SMALL_SHARE, splitSmall, squarify } from "../storage/treemap";

let seq = 0;
const schedule = (cadence: Cadence, over: Partial<ScheduleRecord> = {}): ScheduleRecord => ({
  id: `s${(seq += 1)}`,
  seq,
  property: "sc-domain:example.com",
  scope: "example.com",
  kind: "audit",
  params: {},
  cadence,
  nextRun: null,
  lastRun: null,
  lastResult: null,
  enabled: true,
  createdBy: "chat",
  createdAt: new Date(2026, 0, 1).toISOString(),
  updatedAt: new Date(2026, 0, 1).toISOString(),
  ...over,
});
const at = (d: Date | null) => d && `${dayKey(d)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

describe("the week calendar", () => {
  it("starts on a Sunday and covers seven days, across a month's end", () => {
    const days = weekDays(weekStart(new Date(2026, 11, 1, 14, 30)));
    assert.deepEqual(days.map(dayKey), ["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"]);
    assert.equal(dayKey(weekStart(new Date(2026, 11, 1), 1)), "2026-12-06");
    assert.equal(dayKey(weekStart(new Date(2026, 11, 6), -1)), "2026-11-29");
  });

  it("puts each cadence on the right days", () => {
    const wed = new Date(2026, 11, 2);
    assert.equal(at(dueOn(schedule({ every: "daily", time: "07:30" }), wed)), "2026-12-02 07:30");
    assert.equal(at(dueOn(schedule({ every: "weekly", weekday: 3, time: "13:05" }), wed)), "2026-12-02 13:05");
    assert.equal(dueOn(schedule({ every: "weekly", weekday: 4, time: "13:05" }), wed), null);
    // Sunday is 0, which must not be read as "no day".
    assert.equal(at(dueOn(schedule({ every: "weekly", weekday: 0, time: "09:00" }), new Date(2026, 11, 6))), "2026-12-06 09:00");
    assert.equal(at(dueOn(schedule({ every: "once", date: "2026-12-02", time: "18:00" }), wed)), "2026-12-02 18:00");
    assert.equal(dueOn(schedule({ every: "once", date: "2026-12-03", time: "18:00" }), wed), null);
  });

  it("runs a monthly schedule on the last day of a month that's too short for it", () => {
    const monthly = schedule({ every: "monthly", monthDay: 31, time: "08:00" });
    assert.equal(at(dueOn(monthly, new Date(2026, 1, 28))), "2026-02-28 08:00");
    assert.equal(dueOn(monthly, new Date(2026, 1, 27)), null);
    assert.equal(at(dueOn(monthly, new Date(2026, 2, 31))), "2026-03-31 08:00");
  });

  it("shows nothing before a repeating schedule was made", () => {
    const made = schedule({ every: "daily", time: "09:00" }, { createdAt: new Date(2026, 11, 2, 10, 0).toISOString() });
    assert.equal(dueOn(made, new Date(2026, 11, 2)), null, "due an hour before it was made");
    assert.equal(at(dueOn(made, new Date(2026, 11, 3))), "2026-12-03 09:00");
  });

  it("puts schedules due around the same time side by side, and no others", () => {
    const day = new Date(2026, 11, 2);
    const rows = [
      schedule({ every: "daily", time: "13:20" }),
      schedule({ every: "daily", time: "13:00" }),
      schedule({ every: "daily", time: "16:00" }),
    ];
    const found = occurrences(rows, day, 55);
    assert.deepEqual(found.map((o) => [at(o.at)?.slice(-5), o.lane, o.lanes]), [
      ["13:00", 0, 2],
      ["13:20", 1, 2],
      ["16:00", 0, 1],
    ]);
  });
});

describe("the storage map", () => {
  it("fills the space, with each box's size matching its value and none overlapping", () => {
    const values = [166, 71, 5, 4.6, 2.3, 2.2, 0.4];
    const boxes = squarify(values, (v) => v, 800, 500);
    const total = values.reduce((n, v) => n + v, 0);
    assert.equal(boxes.length, values.length);
    for (const b of boxes) {
      assert.ok(Math.abs((b.w * b.h) / (800 * 500) - b.item / total) < 1e-9, `${b.item} has the wrong size`);
      assert.ok(b.x >= -1e-6 && b.y >= -1e-6 && b.x + b.w <= 800 + 1e-6 && b.y + b.h <= 500 + 1e-6, `${b.item} is outside`);
    }
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1))
        assert.ok(a.x + a.w <= b.x + 1e-6 || b.x + b.w <= a.x + 1e-6 || a.y + a.h <= b.y + 1e-6 || b.y + b.h <= a.y + 1e-6, `${a.item} and ${b.item} overlap`);
  });

  it("draws nothing without room or values", () => {
    assert.deepEqual(squarify([1, 2], (v) => v, 0, 500), []);
    assert.deepEqual(squarify([0, 0], (v) => v, 800, 500), []);
    assert.equal(squarify([3, 0], (v) => v, 800, 500).length, 1);
  });

  it("groups the small areas, keeps every byte, and never hides a single small one", () => {
    const areas = [{ bytes: 1000 }, { bytes: 600 }, { bytes: 10 }, { bytes: 8 }, { bytes: 0 }];
    const { large, small } = splitSmall(areas);
    assert.deepEqual(large.map((a) => a.bytes), [1000, 600]);
    assert.deepEqual(small.map((a) => a.bytes), [10, 8]);
    for (const a of small) assert.ok(a.bytes / 1618 < SMALL_SHARE);
    assert.deepEqual(splitSmall([{ bytes: 1000 }, { bytes: 1 }]).small, []);
    assert.deepEqual(splitSmall([{ bytes: 0 }]), { large: [], small: [] });
  });
});
