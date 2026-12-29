// The schedule's pure rules (lib/local/schedule/types): the settings a page may send, when it runs next on the
// user's clock (weekly, every two weeks, monthly; one run after the app was closed, never several), the local
// month a run counts in, and the cap math: what each ledger row counts, and when a run may start.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const t = await import("../types");

/** Wednesday 2 December 2026, 10:00 local. */
const WED = new Date(2026, 11, 2, 10, 0, 0);
const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min, 0, 0);
const weekly = { every: "weekly" as const, weekday: 1, monthDay: 1, hour: 9 };

describe("settings", () => {
  it("takes what the page sends and refuses what it shouldn't", () => {
    const ok = t.settingsOf({ every: "weekly", weekday: 1, hour: 9, speed: "standard", capUsd: "$5.50", reviews: true, ai: "yes" });
    assert.deepEqual(ok, { tracking: true, reviews: true, ai: false, every: "weekly", weekday: 1, monthDay: 1, hour: 9, speed: "standard", capUsd: 5.5 });
    assert.equal(typeof t.settingsOf({ every: "daily", hour: 9 }), "string", "not daily: weekly, every two weeks or monthly");
    assert.equal(typeof t.settingsOf({ every: "monthly", monthDay: 31, hour: 9 }), "string", "monthly days are 1–28");
    assert.equal(typeof t.settingsOf({ every: "weekly", hour: 24 }), "string");
    assert.equal(typeof t.settingsOf({ every: "weekly", hour: 9, capUsd: 0 }), "string", "a cap is above $0");
    assert.equal(typeof t.settingsOf({ every: "weekly", hour: 9, capUsd: -3 }), "string");
    assert.equal(typeof t.settingsOf({ every: "weekly", hour: 9, capUsd: t.MAX_CAP_USD + 1 }), "string", "a typo can't make a huge cap");
    assert.equal((t.settingsOf({ every: "weekly", hour: 9, capUsd: null }) as { capUsd: unknown }).capUsd, null, "no cap: it can be saved, never turned on");
    assert.equal((t.settingsOf({ every: "weekly", hour: 9, speed: "turbo" }) as { speed: unknown }).speed, "standard", "Standard unless Live is asked for");
    assert.deepEqual(t.storedSettings({ every: "nonsense" }), t.DEFAULT_SCHEDULE, "odd stored settings read back as the defaults (off, no cap)");
    assert.equal(t.DEFAULT_SCHEDULE.capUsd, null);
  });
});

describe("when it runs", () => {
  it("weekly: the next chosen weekday at the chosen hour, on the local clock", () => {
    assert.deepEqual(t.nextLocalRun(weekly, null, WED), at(2026, 12, 7, 9));
    assert.deepEqual(t.nextLocalRun(weekly, null, at(2026, 12, 7, 9)), at(2026, 12, 14, 9), "strictly after: never the same run twice");
  });

  it("every two weeks keeps alternating weeks from its anchor", () => {
    const s = { ...weekly, every: "biweekly" as const };
    const anchor = t.anchorFor(s, WED);
    assert.equal(anchor, "2026-12-07", "the first run after turning it on");
    assert.deepEqual(t.nextLocalRun(s, anchor, WED), at(2026, 12, 7, 9));
    assert.deepEqual(t.nextLocalRun(s, anchor, at(2026, 12, 7, 9)), at(2026, 12, 21, 9), "not the 14th");
    assert.deepEqual(t.nextLocalRun(s, anchor, at(2026, 12, 14, 10)), at(2026, 12, 21, 9));
    assert.deepEqual(t.nextLocalRun(s, anchor, at(2026, 12, 21, 9, 1)), at(2027, 1, 4, 9), "across the year end");
  });

  it("monthly: the chosen day at the chosen hour", () => {
    const s = { every: "monthly" as const, weekday: 1, monthDay: 15, hour: 7 };
    assert.deepEqual(t.nextLocalRun(s, null, WED), at(2026, 12, 15, 7));
    assert.deepEqual(t.nextLocalRun(s, null, at(2026, 12, 15, 7)), at(2027, 1, 15, 7));
  });

  it("a run missed while the app was closed is one run: the next is worked out from now", () => {
    // Due Mon 7 Dec 09:00; the app opens again on Wed 30 Dec. From now, the next is Mon 4 Jan: the weeks in
    // between are not owed.
    assert.deepEqual(t.nextLocalRun(weekly, null, at(2026, 12, 30, 15)), at(2027, 1, 4, 9));
  });

  it("keeps the wall-clock hour through the year (daylight-saving changes included)", () => {
    let from: Date = at(2026, 1, 1);
    for (let i = 0; i < 60; i++) {
      const next = t.nextLocalRun(weekly, null, from)!;
      assert.equal(next.getHours(), 9, `run ${i} at 09:00 local`);
      assert.equal(next.getDay(), 1);
      from = next;
    }
  });
});

describe("months and the cap", () => {
  it("a run counts in the local month it started in", () => {
    assert.equal(t.monthKeyOf(at(2026, 12, 31, 23, 59)), "2026-12");
    assert.equal(t.monthKeyOf(at(2027, 1, 1, 0, 0)), "2027-01");
    assert.deepEqual(t.nextMonthStart(at(2026, 12, 15, 9)), at(2027, 1, 1));
    assert.deepEqual(t.nextMonthStart(at(2027, 2, 28, 23)), at(2027, 3, 1));
  });

  it("counts finished rows at their real cost, running or cut-off ones at least at their quote, refused ones at nothing", () => {
    assert.equal(t.committedOf({ status: "done", quoted: 0.2, cost: 0.15 }), 0.15, "the real cost, even below the quote");
    assert.equal(t.committedOf({ status: "partial", quoted: 0.2, cost: 0.05 }), 0.05);
    assert.equal(t.committedOf({ status: "failed", quoted: 0.2, cost: 0 }), 0, "nothing bought");
    assert.equal(t.committedOf({ status: "running", quoted: 0.2, cost: null }, 0.05), 0.2, "still running: at least the quote");
    assert.equal(t.committedOf({ status: "running", quoted: 0.2, cost: null }, 0.3), 0.3, "or what its runs already report, if more");
    assert.equal(t.committedOf({ status: "interrupted", quoted: 0.2, cost: 0.1 }), 0.2, "cut off while ordering: at its quote");
    assert.equal(t.committedOf({ status: "capped", quoted: 0.2, cost: null }), 0);
    assert.equal(t.committedOf({ status: "skipped", quoted: 0, cost: 0 }), 0);
    assert.equal(t.monthSpent([{ status: "done", quoted: 0.2, cost: 0.15 }, { status: "running", quoted: 0.1, cost: null, live: 0.02 }, { status: "capped", quoted: 5, cost: null }]), 0.25);
  });

  it("starts a run only with a cap, and only when it fits what's left", () => {
    assert.equal(t.capAllows(null, 0, 0.01).ok, false, "never without a cap");
    assert.equal(t.capAllows(0, 0, 0).ok, false);
    assert.deepEqual(t.capAllows(1, 0.9, 0.1), { ok: true, left: 0.1 }, "exactly up to the cap");
    assert.equal(t.capAllows(1, 0.9, 0.1001).ok, false, "a hair over is refused");
    assert.equal(t.capAllows(1, 1.2, 0).ok, true, "a free run fits");
    assert.equal(t.capAllows(1, 1.2, 0.01).ok, false, "over already: nothing more");
    assert.equal(t.capAllows(0.01, 0, 0.0294).ok, false, "a cap below one run's price stops it");
  });

  it("estimates a month from one run", () => {
    assert.deepEqual(t.runsPerMonth("weekly"), { typical: 4.35, most: 5 });
    assert.deepEqual(t.runsPerMonth("biweekly"), { typical: 2.17, most: 3 });
    assert.deepEqual(t.runsPerMonth("monthly"), { typical: 1, most: 1 });
  });

  it("says when and what in words", () => {
    assert.equal(t.describeWhen(weekly), "Every Monday at 09:00");
    assert.equal(t.describeWhen({ ...weekly, every: "biweekly" }), "Every other Monday at 09:00");
    assert.equal(t.describeWhen({ ...weekly, every: "monthly", monthDay: 2 }), "Monthly on the 2nd at 09:00");
    assert.equal(t.describeWhat({ reviews: true, ai: true }), "map scans of your tracked keywords, the new reviews and your AI questions");
    assert.equal(t.describeWhat({ reviews: false, ai: false }), "map scans of your tracked keywords");
  });
});
