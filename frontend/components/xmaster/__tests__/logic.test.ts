// X Master's sums (../logic): the hours on the user's own clock, the planner, the score strips,
// templates split into parts, and what the extra views count. A wrong one would be a wrong answer.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  along, axisRange, bestHours, dayDate, dayId, draftsOn, draftStage, fieldTime, firstLines, formatOf, ideaStage, initials, isStale, localHours, median,
  monthDays, monthsTo, niceTop, openingDay, openingHour, partLines, pLabel, postsByDay, profileStage, reachBack, readySources, shade, signed, statWords,
  stripAt, templateParts, timeSpan, weekOf, type UtcHour,
} from "../logic";

/** One lift for each UTC hour: the hour itself, so a test can see which one it got. */
const curve: UtcHour[] = Array.from({ length: 24 }, (_, hour) => ({ hour, medianLikes: hour * 10, liftPct: hour, n: hour + 100 }));
const at = (offset: number, hour: number) => localHours(curve, offset).find((h) => h.hour === hour)?.lift;

describe("the study's hours on the user's clock", () => {
  it("gives every hour of the day one answer, in every timezone", () => {
    for (const offset of [0, 60, -300, 330, 345, -210, 570, 765, -720, 840]) {
      const hours = localHours(curve, offset);
      assert.deepEqual(hours.map((h) => h.hour), Array.from({ length: 24 }, (_, i) => i), `offset ${offset}`);
      assert.equal(new Set(hours.map((h) => h.lift)).size, 24, `offset ${offset}: no hour twice`);
    }
  });
  it("shifts whole-hour timezones exactly", () => {
    assert.equal(at(0, 17), 17);
    assert.equal(at(60, 18), 17);
    assert.equal(at(-300, 12), 17);
    assert.equal(at(-300, 20), 1, "past midnight");
  });
  it("works in India, where adding 5.5 to an hour never gave a whole one and nothing was ever tinted", () => {
    // 22:00 to 23:00 in India is 16:30 to 17:30 UTC. Its middle, 22:30, is 17:00 UTC.
    assert.equal(at(330, 22), 17);
    assert.equal(at(330, 0), 19);
    assert.equal(bestHours(localHours(curve, 330)).length, 6);
  });
  it("uses the hour that covers most of it when they're 15 minutes apart (Nepal)", () => {
    // 12:00 to 13:00 in Nepal is 06:15 to 07:15 UTC.
    assert.equal(at(345, 12), 6);
  });
  it("leaves out hours without a lift, and only points out ones above the baseline, best first", () => {
    const some: UtcHour[] = [{ hour: 1, medianLikes: 5, liftPct: -3 }, { hour: 2, medianLikes: 5, liftPct: null }, { hour: 3, medianLikes: 5, liftPct: 4 }, { hour: 4, medianLikes: 5, liftPct: 9 }];
    const hours = localHours(some, 0);
    assert.deepEqual(hours.map((h) => h.hour), [1, 3, 4]);
    assert.deepEqual(bestHours(hours).map((h) => h.hour), [4, 3]);
    assert.deepEqual(localHours(undefined, 0), []);
  });
});

const draft = (scheduledAt: string | null, over: object = {}) => ({ scheduledAt, postedAt: null as string | null, status: "scheduled" as const, ...over });
const local = (y: number, m: number, d: number, h = 0) => new Date(y, m - 1, d, h).toISOString();

describe("the planner", () => {
  it("starts its week on Monday, across a month's end", () => {
    const week = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"];
    assert.deepEqual(weekOf(new Date(2026, 11, 1, 23, 50)).map(dayId), week);
    assert.deepEqual(weekOf(new Date(2026, 11, 6, 23, 50)).map(dayId), week, "Sunday is the last day of its week");
    assert.equal(dayId(dayDate("2026-12-01")), "2026-12-01");
  });
  it("shows a day's drafts by when they're planned or were published, earliest first", () => {
    const late = draft(local(2026, 12, 2, 20)), early = draft(local(2026, 12, 2, 9)), posted = draft(null, { postedAt: local(2026, 12, 2, 12), status: "posted" });
    assert.deepEqual(draftsOn([late, early, posted, draft(null), draft(local(2026, 12, 3))], "2026-12-02"), [early, posted, late]);
  });
  it("opens on today if something is on it, else the next day still to publish, else today", () => {
    const now = new Date(2026, 11, 1, 15);
    assert.equal(openingDay([draft(local(2026, 12, 1, 9)), draft(local(2026, 12, 4))], now), "2026-12-01");
    assert.equal(openingDay([draft(local(2026, 12, 6)), draft(local(2026, 12, 4)), draft(local(2026, 12, 2), { status: "posted" }), draft(local(2026, 11, 2))], now), "2026-12-04");
    assert.equal(openingDay([draft(null)], now), "2026-12-01");
  });
  it("opens an hour before the week's first planned post, or at 08:00", () => {
    const week = weekOf(new Date(2026, 11, 1));
    assert.equal(openingHour([draft(local(2026, 12, 2, 17)), draft(local(2026, 12, 3, 20)), draft(local(2026, 12, 1, 6), { status: "posted" })], week), 16);
    assert.equal(openingHour([draft(local(2026, 12, 2, 0))], week), 0);
    assert.equal(openingHour([draft(local(2026, 12, 20, 3))], week), 8);
  });
  it("gives the composer the user's own time, not UTC", () => {
    assert.equal(fieldTime(new Date(2026, 11, 2, 7, 5)), "2026-12-02T07:05");
  });
});

describe("the score", () => {
  const cuts = { n: 100, p25: 2, p50: 3, p75: 4, p90: 5 };
  it("puts the marker inside its own block, never on a border or off the end", () => {
    const block = (index: number) => Math.floor(stripAt(index, cuts) / 25);
    assert.deepEqual([0, 1.99, 2, 2.99, 3, 3.99, 4, 99].map(block), [0, 0, 1, 1, 2, 2, 3, 3]);
    for (const index of [0, 2, 3, 4, 1e9]) {
      const x = stripAt(index, cuts);
      assert.ok(x > 0 && x < 100 && x % 25 !== 0, `${index}: ${x}`);
    }
    assert.ok(stripAt(2.2, cuts) < stripAt(2.8, cuts));
  });
  it("copes with two marks in the same place, as the study's saves have", () => {
    const same = { n: 100, p25: 1, p50: 1, p75: 1.2487, p90: 1.2487 };
    assert.ok(Number.isFinite(stripAt(1.3, same)) && stripAt(1.3, same) < 100);
    assert.ok(Number.isFinite(stripAt(1, same)));
  });
  it("says very small p-values in words people can read", () => {
    assert.deepEqual([null, 1e-300, 1e-5, 0.004, 0.03, 0.2].map(pLabel), [null, "p < 1e-10", "p < 0.001", "p < 0.01", "p < 0.05", "p = 0.20"]);
  });
});

describe("templates", () => {
  it("splits a pattern into named parts, and picks out its slots", () => {
    const one = templateParts("{Thing} {did this}.");
    assert.deepEqual(one.map((p) => p.label), ["Line"]);
    assert.deepEqual(one[0].lines[0], [{ text: "Thing", slot: true }, { text: " ", slot: false }, { text: "did this", slot: true }, { text: ".", slot: false }]);
    assert.deepEqual(templateParts("a\n\nb").map((p) => p.label), ["Opening", "Body"]);
    assert.deepEqual(templateParts("a\n\nb\n\nc\n\n\nd").map((p) => p.label), ["Opening", "Body", "Body", "Close"]);
    assert.equal(templateParts("broken { brace")[0].lines[0][0].slot, false);
  });
  it("shows the first lines of a long one, without empty parts", () => {
    const parts = templateParts("a\n\nb\nc\nd\n\ne");
    assert.equal(partLines(parts), 5);
    const first = firstLines(parts, 4);
    assert.equal(partLines(first), 4);
    assert.deepEqual(first.map((p) => p.lines.length), [1, 3]);
  });
});

describe("the boards", () => {
  it("puts everything in one column", () => {
    assert.equal(profileStage({ onboardedAt: null }, 5), "setup");
    assert.equal(profileStage({ onboardedAt: "x" }, 1), "index");
    assert.equal(profileStage({ onboardedAt: "x" }, 0), "ready");
    assert.deepEqual([ideaStage({ status: "used", saved: true }), ideaStage({ status: "new", saved: true }), ideaStage({ status: "new", saved: false })], ["Used", "Saved", "New"]);
    assert.deepEqual([draftStage({ status: "posted", scheduledAt: "x" }), draftStage({ status: "scheduled", scheduledAt: "x" }), draftStage({ status: "draft", scheduledAt: null })], ["published", "planned", "draft"]);
  });
  it("calls an idea old after a day", () => {
    const now = Date.parse("2026-12-02T10:00:00Z");
    assert.equal(isStale("2026-12-01T10:00:01Z", now), false);
    assert.equal(isStale("2026-12-01T09:59:59Z", now), true);
  });
});

describe("the index", () => {
  it("counts each ready source once (files used to be counted twice)", () => {
    // Two files, one account and one sample, as /api/x/indexation lists them.
    assert.equal(readySources([{ indexed: true }, { indexed: true }, { indexed: true }, { indexed: true }, { indexed: false }]), 4);
  });
  it("lists every month to now, and can't run away with a wrong date", () => {
    const now = new Date(2027, 0, 15);
    assert.deepEqual(monthsTo(["2026-12-30", "2026-11-02"], now), ["2026-11", "2026-12", "2027-01"]);
    assert.deepEqual(monthsTo([], now), ["2027-01"]);
    assert.deepEqual(monthsTo(["2031-05-01"], now), ["2027-01"]);
    assert.ok(monthsTo(["0001-01-01"], now).length <= 240);
  });
  it("lays out a month under the right weekday, with Monday first", () => {
    assert.deepEqual([monthDays("2026-12").lead, monthDays("2026-12").days.length], [1, 31], "1 December 2026 is a Tuesday");
    assert.deepEqual([monthDays("2026-11").lead, monthDays("2026-11").days.at(-1)], [6, "2026-11-30"], "1 November 2026 is a Sunday");
    assert.equal(monthDays("2028-02").days.length, 29);
  });
  it("shades from no posts to the busiest day", () => {
    assert.deepEqual([0, 1, 4, 5, 8].map((n) => shade(n, 8)), [0, 1, 2, 3, 4]);
  });
  it("shows how far back each account goes, matching handles however they're written", () => {
    const now = new Date(2026, 11, 11);
    const posts = [
      { handle: "Example_A", createdAt: new Date(2026, 11, 1).toISOString() }, { handle: "example_a", createdAt: new Date(2026, 11, 9).toISOString() },
      { handle: "example_b", createdAt: new Date(2026, 11, 6).toISOString() }, { handle: "example_b", createdAt: "not a date" },
    ];
    assert.deepEqual(reachBack(posts, ["@example_a", "@example_b", "@example_none"], now), [
      { handle: "@example_a", posts: 2, from: "2026-12-01", share: 1 },
      { handle: "@example_b", posts: 1, from: "2026-12-06", share: 0.5 },
    ]);
    assert.equal(postsByDay(posts).size, 3, "a post without a date is left out");
  });
});

describe("numbers and words", () => {
  it("rounds an axis up, and keeps 0 on it", () => {
    assert.deepEqual([0, 7, 540, 600, 41300, 96].map(niceTop), [10, 8, 600, 600, 50000, 100]);
    assert.deepEqual(axisRange([77.2, -38.6], 10), [-40, 80]);
    assert.deepEqual(axisRange([5], 10), [0, 10]);
    assert.deepEqual([along(5, 0, 10), along(-5, 0, 10), along(50, 0, 10), along(1, 3, 3)], [50, 0, 100, 0]);
  });
  it("finds the middle value", () => {
    assert.deepEqual([median([]), median([3, 1, 2]), median([4, 1, 2, 3])], [0, 2, 2.5]);
  });
  it("says counts in words, and leaves out the ones X didn't report", () => {
    assert.equal(statWords({ replies: 1, reposts: 22, likes: 214, views: 15900 }), "1 reply, 22 reposts, 214 likes, 15,900 views");
    assert.equal(statWords({ replies: 0, likes: 1 }), "0 replies, 1 like");
    assert.equal(statWords({}), "");
    assert.deepEqual([signed(12.345), signed(-3), signed(0, 0)], ["+12.3%", "-3.0%", "0%"]);
  });
  it("sorts X's kinds of media into three formats", () => {
    assert.deepEqual(["text", "image", "carousel", "video", "gif", "something new"].map(formatOf), ["text", "image", "image", "video", "video", "text"]);
  });
  it("makes letters from any name", () => {
    assert.deepEqual(["Example Outdoors", "@example_trail_journal", "Solo", ""].map(initials), ["EO", "ET", "SO", ""]);
  });
  it("spans the previewed posts up to now, and ignores dates that can't be right", () => {
    assert.equal(timeSpan([], 100), null);
    assert.equal(timeSpan([Number.NaN, 500], 100), null);
    const span = timeSpan([1_000_000, 9_000_000], 10_000_000)!;
    assert.equal(span.to, 10_000_000);
    assert.ok(span.from < 1_000_000);
  });
});
