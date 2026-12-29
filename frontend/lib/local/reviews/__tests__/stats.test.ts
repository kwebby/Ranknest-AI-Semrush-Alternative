// The free calculations: each worked by hand, including the edges (nothing pulled, history the pulls don't
// reach, a rating already at the target, a rival growing faster).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  average, baseOf, byMonth, compare, distribution, lastMonths, median, monthsToPass, nameWords, phrasesOf, priority, recencyDays,
  replies, reviewsNeeded, shareOf, hasText, summaryOf, targetRows, topics, velocity, monthEndOf, snapshotAt, countAsOf,
} from "../stats";
import { COMPLETE, DAY, NOW, review, set } from "./fixture";

const close = (a: number | null, b: number, eps = 1e-6) => assert.ok(a !== null && Math.abs(a - b) < eps, `${a} ≈ ${b}`);

describe("stars", () => {
  const rs = [5, 5, 5, 4, 3, 1].map((rating) => review({ rating })).concat(review({ rating: null }));
  it("averages the rated reviews only", () => close(average(rs), 23 / 6));
  it("counts each star, 5 first, with shares of the rated", () => {
    const d = distribution(rs);
    assert.deepEqual(d.map((r) => [r.stars, r.count]), [[5, 3], [4, 1], [3, 1], [2, 0], [1, 1]]);
    close(d[0].share, 0.5);
  });
  it("has nothing to average with no ratings", () => assert.equal(average([]), null));
});

describe("reviews needed: n = ceil((target × N − sum) / (5 − target))", () => {
  it("works the owner's formula", () => {
    assert.equal(reviewsNeeded(420, 100, 4.5), 60); // (450 − 420) / 0.5
    assert.equal(reviewsNeeded(420, 100, 4.7), 167); // 50 / 0.3 = 166.7
    assert.equal(reviewsNeeded(420, 100, 4.9), 700); // 70 / 0.1
  });
  it("is 0 when already there, even with float dust", () => {
    assert.equal(reviewsNeeded(4.8 * 50, 50, 4.5), 0);
    assert.equal(reviewsNeeded(0.1 * 3 * 15, 1, 4.5), 0); // 4.5000000000000001-style sums
    assert.equal(reviewsNeeded(4.5 * 37, 37, 4.5), 0);
    assert.equal(reviewsNeeded(4.5 - 1e-13, 1, 4.5), 0);
  });
  it("checks: one more than needed would overshoot, one fewer falls short", () => {
    const [sum, n, t] = [431, 100, 4.6];
    const need = reviewsNeeded(sum, n, t);
    assert.ok((sum + 5 * need) / (n + need) >= t);
    assert.ok((sum + 5 * (need - 1)) / (n + need - 1) < t);
  });

  it("gives months at the current pace, and at the current mix of ratings", () => {
    const rows = targetRows({ sum: 420, n: 100, exact: false }, { perMonth: 10, average: 4.8 });
    const [r45, r47, r48, r49] = rows;
    assert.equal(r45.needed, 60);
    close(r45.monthsAllFive, 6);
    // (4.5·100 − 420) / (10 · (4.8 − 4.5)) = 30 / 3 = 10 months
    close(r45.monthsAtMix, 10);
    close(r47.monthsAtMix, 50 / (10 * 0.1));
    assert.equal(r48.monthsAtMix, null); // the mix is 4.8: it never gets above it
    assert.equal(r49.monthsAtMix, null);
    assert.equal(r49.needed, 700);
  });
  it("says 'already there' and has no months with no pace", () => {
    const rows = targetRows({ sum: 4.85 * 200, n: 200, exact: true }, { perMonth: null, average: null });
    assert.deepEqual(rows.map((r) => r.already), [true, true, true, false]);
    assert.equal(rows[0].monthsAllFive, 0);
    assert.equal(rows[3].monthsAllFive, null);
  });

  it("starts from every review when the pulls hold them all, else from Google's rounded rating", () => {
    const reviews = [5, 4, 4].map((rating) => review({ rating }));
    assert.deepEqual(baseOf(set({ reviews, rating: 4.3, reviewsCount: 3 })), { sum: 13, n: 3, exact: true });
    assert.deepEqual(baseOf(set({ reviews, rating: 4.3, reviewsCount: 90, coverage: { complete: false, since: reviews[2].at, gap: false } })), { sum: 4.3 * 90, n: 90, exact: false });
    assert.equal(baseOf(set({ reviews: [], rating: null, reviewsCount: null, coverage: { complete: false, since: null, gap: false } })), null);
  });
});

describe("passing a competitor's review count", () => {
  it("closes the gap at the difference in pace", () => close(monthsToPass({ count: 100, perMonth: 10 }, { count: 150, perMonth: 5 }), 51 / 5));
  it("is 0 when already ahead", () => assert.equal(monthsToPass({ count: 151, perMonth: 1 }, { count: 150, perMonth: 9 }), 0));
  it("never, when the rival grows as fast or faster", () => assert.equal(monthsToPass({ count: 10, perMonth: 4 }, { count: 50, perMonth: 4 }), null));
  it("takes a rival with no known pace as standing still", () => close(monthsToPass({ count: 10, perMonth: 5 }, { count: 50, perMonth: null }), 41 / 5));
  it("can't tell without the user's own pace", () => assert.equal(monthsToPass({ count: 10, perMonth: null }, { count: 50, perMonth: 1 }), null));
});

describe("over time", () => {
  it("lists the last months, oldest first, ending with now's", () => {
    assert.deepEqual(lastMonths(NOW, 3), ["2026-10", "2026-11", "2026-12"]);
    assert.deepEqual(lastMonths(Date.parse("2026-01-15T00:00:00Z"), 2), ["2025-12", "2026-01"]);
  });

  it("counts reviews a month, averages them, and rolls three months", () => {
    // Dec 5 now: 2 days ago is December, 20 and 30 days ago November, 40 days ago October.
    const rs = [review({ daysAgo: 2, rating: 5 }), review({ daysAgo: 20, rating: 3 }), review({ daysAgo: 30, rating: 4 }), review({ daysAgo: 40, rating: 1 })];
    const rows = byMonth(rs, NOW, 3);
    assert.deepEqual(rows.map((r) => [r.month, r.count]), [["2026-10", 1], ["2026-11", 2], ["2026-12", 1]]);
    close(rows[1].average, 3.5);
    close(rows[2].rolling, (1 + 3 + 4 + 5) / 4);
    assert.ok(rows.every((r) => r.covered));
  });

  it("marks months the pulls don't fully reach", () => {
    const rs = [review({ daysAgo: 2 }), review({ daysAgo: 20 })];
    const rows = byMonth(rs, NOW, 3, { complete: false, since: rs[1].at, gap: false });
    // since = Nov 15: November is only partly pulled, October not at all.
    assert.deepEqual(rows.map((r) => r.covered), [false, false, true]);
  });

  it("measures velocity over twelve months when everything was pulled", () => {
    // Reviews 1, 16, …, 346 days ago, and one 500 days ago: the business is older than a year, so it's 24 in 12 months.
    const rs = [...Array.from({ length: 24 }, (_, i) => review({ daysAgo: i * 15 + 1 })), review({ daysAgo: 500 })];
    const v = velocity(rs, NOW, COMPLETE);
    assert.equal(v.count, 24);
    close(v.perMonth, 24 / 12);
    assert.equal(v.partial, false);
    assert.equal(v.basis, "year");
  });

  it("measures a business younger than a year from its first review, when every review was pulled", () => {
    // Its whole history: 40 reviews over the last 60 days. That's about 20 a month, not 40 / 12.
    const rs = Array.from({ length: 40 }, (_, i) => review({ daysAgo: 60 - i * 1.5 }));
    const v = velocity(rs, NOW, COMPLETE);
    assert.equal(v.basis, "history");
    assert.equal(v.partial, false);
    assert.equal(v.count, 40);
    close(v.perMonth, 40 / ((60 * DAY) / (30.4375 * DAY)));
    assert.ok(v.perMonth! > 20 && v.perMonth! < 21);
    close(v.months, 60 / 30.4375);
  });

  it("keeps a week as the shortest history, and can't tell a pace from one brand-new review", () => {
    const three = [review({ daysAgo: 0.5 }), review({ daysAgo: 1 }), review({ daysAgo: 2 })];
    close(velocity(three, NOW, COMPLETE).perMonth, 3 / (7 / 30.4375));
    assert.equal(velocity([review({ daysAgo: 1 })], NOW, COMPLETE).perMonth, null);
  });

  it("feeds the young business's real pace into months to a target and to pass a rival", () => {
    const own = set({ cid: "me", own: true, rating: 4.4, reviewsCount: 40, reviews: Array.from({ length: 40 }, (_, i) => review({ daysAgo: 60 - i * 1.5 })) });
    const rival = set({ cid: "them", own: false, name: "Rival", rating: 4.6, reviewsCount: 100, reviews: [...Array.from({ length: 12 }, (_, i) => review({ daysAgo: i * 30 + 1 })), review({ daysAgo: 400 })] });
    const pace = velocity(own.reviews, NOW, own.coverage);
    const [, b] = compare([own, rival], NOW);
    // 61 more at about 20.3 − 1 a month: a little over 3 months, where 40 / 12 a month would have said over 25.
    close(b.monthsToPass, 61 / (pace.perMonth! - 1));
    assert.ok(b.monthsToPass! > 3 && b.monthsToPass! < 3.3);
    assert.equal(summaryOf(own, NOW).perMonth, Math.round(pace.perMonth! * 100) / 100);
  });

  it("measures over the pulled stretch only when the pulls don't reach back a year", () => {
    const since = new Date(NOW - 61 * DAY).toISOString();
    const rs = Array.from({ length: 10 }, (_, i) => review({ daysAgo: i * 6 + 1, rating: i % 2 ? 4 : 5 }));
    const v = velocity(rs, NOW, { complete: false, since, gap: false });
    assert.equal(v.partial, true);
    close(v.perMonth, 10 / ((61 * DAY) / (30.4375 * DAY)));
    close(v.average, 4.5);
  });

  it("can't tell a pace with nothing to measure from", () => {
    assert.equal(velocity([], NOW, { complete: false, since: null, gap: false }).perMonth, null);
    assert.equal(velocity([], NOW, COMPLETE).perMonth, 0);
  });

  it("counts days since the newest review", () => {
    assert.equal(recencyDays([review({ daysAgo: 9.5 }), review({ daysAgo: 30 })], NOW), 9);
    assert.equal(recencyDays([], NOW), null);
  });
});

describe("replies and shares", () => {
  const at = (d: number) => new Date(NOW - d * DAY).toISOString();
  const rs = [
    review({ daysAgo: 10, reply: "Thanks", replyAt: at(9) }), // 24 h
    review({ daysAgo: 10, reply: "Thanks", replyAt: at(10 - 2 / 24) }), // 2 h
    review({ daysAgo: 10, reply: "Thanks", replyAt: at(6) }), // 96 h
    review({ daysAgo: 5, reply: "Edited after", replyAt: at(8) }), // reply before the (edited) review: not counted
    review({ daysAgo: 3, text: "Words", localGuide: true }),
  ];
  it("gives the response rate and the median wait in hours", () => {
    const r = replies(rs);
    assert.equal(r.answered, 4);
    close(r.rate, 4 / 5);
    close(r.medianHours, 24);
  });
  it("medians even and odd lists", () => {
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(median([4, 1, 3, 2]), 2.5);
    assert.equal(median([]), null);
  });
  it("gives shares with text and from local guides", () => {
    close(shareOf(rs, hasText), 1 / 5);
    close(shareOf(rs, (r) => r.localGuide), 1 / 5);
    assert.equal(shareOf([], hasText), null);
  });
  it("lists unanswered unhappy reviews, newest first", () => {
    const list = [review({ daysAgo: 9, rating: 1 }), review({ daysAgo: 2, rating: 2 }), review({ daysAgo: 1, rating: 3 }), review({ daysAgo: 1, rating: 1, reply: "Sorry" })];
    assert.deepEqual(priority(list).map((r) => r.id), [list[1].id, list[0].id]);
  });
});

describe("topics", () => {
  it("takes 1–3 word phrases with no stop word, not made only of words every review says", () => {
    const p = phrasesOf("The front desk was friendly, and the wait time was short. Highly recommend!");
    for (const want of ["front desk", "front", "desk", "friendly", "wait time", "wait", "short"]) assert.ok(p.has(want), want);
    for (const not of ["the", "was", "time", "highly recommend", "recommend", "desk was", "friendly and"]) assert.ok(!p.has(not), not);
  });
  it("never runs a phrase over a full stop, a comma or a dropped word", () => {
    const p = phrasesOf("Great dentist. Office clean, vitamin c tablets");
    assert.ok(p.has("great dentist"));
    assert.ok(!p.has("dentist office"));
    assert.ok(!p.has("clean vitamin"));
    assert.ok(!p.has("vitamin tablets"));
  });
  it("keeps a title with its name, but never a title alone", () => {
    const p = phrasesOf("Dr. Castillo has a gentle touch.");
    assert.ok(p.has("dr castillo") && p.has("castillo") && p.has("gentle touch"));
    assert.ok(!p.has("dr"));
  });
  it("leaves out the business's own name", () => {
    const p = phrasesOf("Bright Smile Dental fixed my crown", new Set(nameWords("Bright Smile Dental")));
    assert.ok(!p.has("bright") && !p.has("dental") && !p.has("smile"));
    assert.ok(p.has("fixed") && p.has("crown"));
  });

  it("splits what happy and unhappy reviewers mention, with counts and average rating", () => {
    const rs = [
      review({ rating: 5, text: "Friendly staff and a short wait time." }),
      review({ rating: 5, text: "Friendly staff, painless cleaning." }),
      review({ rating: 4, text: "Painless cleaning. Friendly staff." }),
      review({ rating: 1, text: "Long wait time. Billing errors." }),
      review({ rating: 2, text: "Billing errors again, long wait time." }),
      review({ rating: 3, text: "Friendly staff but long wait time." }),
    ];
    const t = topics(rs);
    const staff = t.happy.find((x) => x.phrase === "friendly staff")!;
    assert.equal(staff.count, 4);
    assert.equal(staff.happy, 3);
    close(staff.average, (5 + 5 + 4 + 3) / 4);
    assert.ok(t.happy.some((x) => x.phrase === "painless cleaning"));
    // "long wait time" says "wait time" in most of its mentions, so the longer phrase stands for both.
    const wait = t.unhappy.find((x) => x.phrase === "long wait time")!;
    assert.equal(wait.unhappy, 2);
    assert.equal(wait.ids.length, 3);
    assert.ok(!t.unhappy.some((x) => x.phrase === "wait" || x.phrase === "long wait"));
    assert.ok(t.unhappy.some((x) => x.phrase === "billing errors"));
    assert.ok(!t.happy.some((x) => x.phrase === "billing errors"));
  });

  it("lists as unhappy only what leans unhappy, most-mentioned and lowest-rated first", () => {
    const rs = [
      ...Array.from({ length: 10 }, () => review({ rating: 5, text: "Dr. Lane was gentle." })),
      review({ rating: 1, text: "Dr. Lane was rude. Billing errors." }),
      review({ rating: 2, text: "Dr. Lane was late. Billing errors." }),
      review({ rating: 2, text: "Parking is hard." }),
      review({ rating: 1, text: "Parking is hard." }),
    ];
    const t = topics(rs);
    // "dr lane": 2 unhappy of 12 mentions, under a quarter: not an unhappy topic, but a happy one.
    assert.deepEqual(t.unhappy.map((x) => x.phrase), ["billing errors", "hard", "parking"]);
    assert.ok(t.happy.some((x) => x.phrase === "dr lane"));
  });

  it("needs at least two reviews for a topic", () => {
    const t = topics([review({ rating: 1, text: "Rude receptionist." })]);
    assert.equal(t.unhappy.length, 0);
  });
});

describe("per business", () => {
  it("sums up a business for the overview", () => {
    const at = (d: number) => new Date(NOW - d * DAY).toISOString();
    const s = set({ rating: 4.6, reviewsCount: 3, reviews: [review({ daysAgo: 10, reply: "Hi", replyAt: at(9) }), review({ daysAgo: 40 }), review({ daysAgo: 400 })] });
    assert.deepEqual(summaryOf(s, NOW), { count: 3, average: 4.6, responseRate: 0.3333, perMonth: 0.17 });
  });

  it("compares the business with each competitor, with months to pass each", () => {
    // Each has a review older than a year, so both paces are over the last 12 months.
    const own = set({ cid: "me", own: true, rating: 4.5, reviewsCount: 100, reviews: [...Array.from({ length: 24 }, (_, i) => review({ daysAgo: i * 15 + 1 })), review({ daysAgo: 400 })] });
    const rival = set({ cid: "them", own: false, name: "Rival", rating: 4.7, reviewsCount: 120, reviews: [...Array.from({ length: 12 }, (_, i) => review({ daysAgo: i * 30 + 1, reply: "Thanks" })), review({ daysAgo: 400, reply: "Thanks" })] });
    const [a, b] = compare([own, rival], NOW);
    assert.equal(a.own, true);
    assert.equal(a.monthsToPass, null);
    close(a.perMonth, 2);
    close(b.responseRate, 1);
    // 21 more to pass at 2 − 1 = 1 a month.
    close(b.monthsToPass, 21);
  });
});

describe("as of a moment (the timeline)", () => {
  it("ends a month at its last millisecond, or now when that's sooner", () => {
    assert.equal(new Date(monthEndOf("2026-11", NOW)).toISOString(), "2026-11-30T23:59:59.999Z");
    assert.equal(new Date(monthEndOf("2025-12", NOW)).toISOString(), "2025-12-31T23:59:59.999Z");
    assert.equal(monthEndOf("2026-12", NOW), NOW);
  });

  it("counts only reviews posted by then, and replies written by then", () => {
    const at = (d: number) => new Date(NOW - d * DAY).toISOString();
    const rs = [
      review({ daysAgo: 40, rating: 5, reply: "Thanks", replyAt: at(39), localGuide: true, text: "Great" }),
      review({ daysAgo: 30, rating: 3, reply: "Sorry", replyAt: at(5) }), // answered only later
      review({ daysAgo: 2, rating: 1 }),
    ];
    const then = snapshotAt(set({ reviews: rs }), NOW - 20 * DAY);
    assert.equal(then.count, 2);
    close(then.average, 4);
    assert.equal(then.answered, 1);
    close(then.answeredRate, 0.5);
    close(then.guides, 0.5);
    assert.equal(then.recency, 10);
    const now = snapshotAt(set({ reviews: rs }), NOW);
    assert.equal(now.count, 3);
    assert.equal(now.answered, 2);
    assert.equal(snapshotAt(set({ reviews: rs }), NOW - 100 * DAY).count, 0);
  });

  it("works out a review count back in time from today's, where the pulls reach", () => {
    const rs = [review({ daysAgo: 5 }), review({ daysAgo: 15 }), review({ daysAgo: 45 })];
    const all = set({ reviews: rs, reviewsCount: 120 });
    assert.equal(countAsOf(all, NOW, NOW), 120);
    assert.equal(countAsOf(all, NOW - 10 * DAY, NOW), 119);
    assert.equal(countAsOf(all, NOW - 60 * DAY, NOW), 117);
    // Pulled only back to 20 days ago: before that the count isn't known.
    const part = set({ reviews: rs.slice(0, 2), reviewsCount: 300, coverage: { complete: false, since: rs[1].at, gap: false } });
    assert.equal(countAsOf(part, NOW - 10 * DAY, NOW), 299);
    assert.equal(countAsOf(part, NOW - 30 * DAY, NOW), null);
  });
});
