/**
 * Everything worth working out from the reviews already pulled. Free: nothing here is sent anywhere. Client-safe
 * and pure: `now` is passed in, so the same reviews always give the same numbers.
 *
 * Counts over time only use the part of history the pulls cover (Coverage): the newest 50 reviews of a busy
 * business may reach back three weeks, and twelve months of velocity can't be read from them.
 */

import { NOT_ALONE, STOP } from "./stopwords";
import type { Coverage, Review, ReviewSet, ReviewsSummary } from "./types";

export const DAY = 86_400_000;
/** An average month, for rates. */
export const MONTH_MS = 30.4375 * DAY;
/** The targets "reviews needed" works towards. */
export const TARGETS = [4.5, 4.7, 4.8, 4.9] as const;

const timeOf = (r: Review): number | null => {
  const t = r.at ? Date.parse(r.at) : NaN;
  return Number.isFinite(t) ? t : null;
};
const rated = (reviews: readonly Review[]): number[] => reviews.map((r) => r.rating).filter((v): v is number => v !== null);
const mean = (values: readonly number[]): number | null => (values.length ? values.reduce((s, v) => s + v, 0) / values.length : null);

export function average(reviews: readonly Review[]): number | null {
  return mean(rated(reviews));
}

/* ───────────────────────────── stars ───────────────────────────── */

export interface StarRow {
  stars: 1 | 2 | 3 | 4 | 5;
  count: number;
  /** Of the rated reviews, 0–1. */
  share: number;
}

/** How many reviews gave each number of stars, 5 first. */
export function distribution(reviews: readonly Review[]): StarRow[] {
  const values = rated(reviews);
  const total = values.length;
  return ([5, 4, 3, 2, 1] as const).map((stars) => {
    const count = values.filter((v) => Math.round(v) === stars).length;
    return { stars, count, share: total ? count / total : 0 };
  });
}

/* ───────────────────────────── over time ───────────────────────────── */

/** "2026-11" (UTC) for a time. */
export const monthOf = (t: number): string => new Date(t).toISOString().slice(0, 7);
const monthStart = (key: string): number => Date.parse(`${key}-01T00:00:00Z`);

/** The last `n` months up to and including now's, oldest first. */
export function lastMonths(now: number, n: number): string[] {
  const d = new Date(now);
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) out.push(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
  return out;
}

/** Whether the pulls cover a moment: everything since `since` is known. */
const covers = (coverage: Coverage | undefined, t: number): boolean =>
  !coverage || coverage.complete || (coverage.since !== null && t >= Date.parse(coverage.since));

export interface MonthRow {
  month: string;
  /** Reviews pulled from that month. When `covered` is false there may have been more. */
  count: number;
  /** Their average rating. */
  average: number | null;
  /** The average over this month and the two before it (the reviews pulled from them). */
  rolling: number | null;
  /** Every review of the month was pulled, so `count` is the month's real count. */
  covered: boolean;
}

/** Reviews a month and their ratings, for the last `months` months, oldest first. */
export function byMonth(reviews: readonly Review[], now: number, months = 24, coverage?: Coverage): MonthRow[] {
  const keys = lastMonths(now, months + 2);
  const buckets = new Map<string, number[]>(keys.map((k) => [k, []]));
  const counts = new Map<string, number>(keys.map((k) => [k, 0]));
  for (const r of reviews) {
    const t = timeOf(r);
    if (t === null || t > now) continue;
    const k = monthOf(t);
    if (!counts.has(k)) continue;
    counts.set(k, counts.get(k)! + 1);
    if (r.rating !== null) buckets.get(k)!.push(r.rating);
  }
  return keys.slice(2).map((month, i) => {
    const window = [keys[i], keys[i + 1], month].flatMap((k) => buckets.get(k)!);
    return {
      month,
      count: counts.get(month)!,
      average: mean(buckets.get(month)!),
      rolling: mean(window),
      covered: covers(coverage, monthStart(month)),
    };
  });
}

export interface Velocity {
  /** New reviews a month, or null when too little history was pulled to tell. */
  perMonth: number | null;
  /** The months it was measured over. */
  months: number;
  /** Reviews in that time. */
  count: number;
  /** Measured over less than the asked months, because the pulls don't reach back that far. */
  partial: boolean;
  /**
   * What the window is: the asked months ("year"), the business's whole history when it's younger than that and
   * every review was pulled ("history"), or the stretch the pulls reach back to ("pulled").
   */
  basis: "year" | "history" | "pulled";
  /** Their average rating: the mix new reviews have been arriving at. */
  average: number | null;
}

/** The shortest history a rate is worked out from: a week. */
const MIN_SPAN = 7 * DAY;

/**
 * New reviews a month over the last `months` months (12 by default), from the part of history the pulls cover. A
 * business whose whole history is shorter (every review pulled, the oldest within the window) is measured from its
 * first review: 40 reviews in 2 months is 20 a month, not 40 spread over a year.
 */
export function velocity(reviews: readonly Review[], now: number, coverage: Coverage, months = 12): Velocity {
  const want = now - months * MONTH_MS;
  let from = want;
  let basis: Velocity["basis"] = "year";
  if (coverage.complete) {
    let oldest = Infinity;
    for (const r of reviews) {
      const t = timeOf(r);
      if (t !== null && t <= now && t < oldest) oldest = t;
    }
    if (Number.isFinite(oldest) && oldest > want) {
      from = oldest;
      basis = "history";
    }
  } else {
    const since = coverage.since ? Date.parse(coverage.since) : NaN;
    if (!Number.isFinite(since)) return { perMonth: null, months: 0, count: 0, partial: true, basis: "pulled", average: null };
    if (since > want) {
      from = since;
      basis = "pulled";
    }
  }
  const partial = basis === "pulled";
  const inWindow = reviews.filter((r) => {
    const t = timeOf(r);
    return t !== null && t >= from && t <= now;
  });
  const span = Math.max(now - from, MIN_SPAN);
  const shape = { months: span / MONTH_MS, count: inWindow.length, partial, basis, average: average(inWindow) };
  if (basis !== "year" && now - from < MIN_SPAN && inWindow.length < 2) return { perMonth: null, ...shape };
  return { perMonth: inWindow.length / (span / MONTH_MS), ...shape };
}

/** Days since the newest review, or null with none dated. */
export function recencyDays(reviews: readonly Review[], now: number): number | null {
  let newest = -Infinity;
  for (const r of reviews) {
    const t = timeOf(r);
    if (t !== null && t > newest) newest = t;
  }
  return Number.isFinite(newest) ? Math.max(0, Math.floor((now - newest) / DAY)) : null;
}

/* ───────────────────────────── replies and shares ───────────────────────────── */

export interface Replies {
  answered: number;
  total: number;
  /** 0–1, or null with no reviews. */
  rate: number | null;
  /** The middle time from a review to its reply, in hours. Null when no reply has both dates. */
  medianHours: number | null;
}

export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function replies(reviews: readonly Review[]): Replies {
  const answered = reviews.filter((r) => r.reply);
  const waits: number[] = [];
  for (const r of answered) {
    const a = timeOf(r), b = r.replyAt ? Date.parse(r.replyAt) : NaN;
    // A review edited after its reply looks answered before it was written: that wait isn't known.
    if (a !== null && Number.isFinite(b) && b >= a) waits.push((b - a) / 3_600_000);
  }
  return { answered: answered.length, total: reviews.length, rate: reviews.length ? answered.length / reviews.length : null, medianHours: median(waits) };
}

/** The share (0–1) of reviews that match, or null with no reviews. */
export function shareOf(reviews: readonly Review[], test: (r: Review) => boolean): number | null {
  return reviews.length ? reviews.filter(test).length / reviews.length : null;
}

export const hasText = (r: Review): boolean => !!r.text && r.text.trim().length > 0;

/** Unanswered 1–2 star reviews, newest first: the ones to answer before anything else. */
export function priority(reviews: readonly Review[]): Review[] {
  return reviews
    .filter((r) => r.rating !== null && r.rating <= 2 && !r.reply)
    .sort((a, b) => (timeOf(b) ?? -Infinity) - (timeOf(a) ?? -Infinity));
}

/* ───────────────────────────── reviews needed ───────────────────────────── */

/**
 * How many 5-star reviews take an average of `sum / n` to `target`: n = ceil((target × N − sum) / (5 − target)).
 * 0 when it's there already.
 */
export function reviewsNeeded(sum: number, n: number, target: number): number {
  if (target >= 5) return n > 0 && sum >= 5 * n ? 0 : Infinity;
  const raw = (target * n - sum) / (5 - target);
  // 1e-9: a sum read from a rounded rating mustn't turn "exactly there" into "one more".
  return raw <= 1e-9 ? 0 : Math.ceil(raw - 1e-9);
}

/** The numbers "reviews needed" starts from: Google's when the pulls don't have every review. */
export interface RatingBase {
  sum: number;
  n: number;
  /** From every review (exact), or from Google's rating, which it rounds to one decimal. */
  exact: boolean;
}

export function baseOf(set: Pick<ReviewSet, "rating" | "reviewsCount" | "reviews" | "coverage">): RatingBase | null {
  const values = rated(set.reviews);
  if (set.coverage.complete && values.length) return { sum: values.reduce((s, v) => s + v, 0), n: values.length, exact: true };
  if (set.rating !== null && set.reviewsCount !== null && set.reviewsCount > 0) return { sum: set.rating * set.reviewsCount, n: set.reviewsCount, exact: false };
  if (values.length) return { sum: values.reduce((s, v) => s + v, 0), n: values.length, exact: false };
  return null;
}

export interface TargetRow {
  target: number;
  /** 5-star reviews needed; 0 when already there. */
  needed: number;
  already: boolean;
  /** Months to get them at the current pace, if every new one were 5 stars. Null with no pace. */
  monthsAllFive: number | null;
  /** Months at the current pace AND the current mix of ratings. Null when that mix never gets there. */
  monthsAtMix: number | null;
}

export function targetRows(base: RatingBase, pace: Pick<Velocity, "perMonth" | "average">, targets: readonly number[] = TARGETS): TargetRow[] {
  return targets.map((target) => {
    const needed = reviewsNeeded(base.sum, base.n, target);
    const already = needed === 0;
    const rate = pace.perMonth !== null && pace.perMonth > 0 ? pace.perMonth : null;
    const monthsAllFive = already ? 0 : rate === null ? null : needed / rate;
    // At the mix: after m months, (sum + rate·m·avg) / (n + rate·m) ≥ target  ⇒  m ≥ (target·n − sum) / (rate·(avg − target)).
    const mix = pace.average;
    const monthsAtMix = already ? 0 : rate === null || mix === null || mix <= target ? null : (target * base.n - base.sum) / (rate * (mix - target));
    return { target, needed, already, monthsAllFive, monthsAtMix };
  });
}

/**
 * Months until `own` has more reviews than `rival`, both at their current pace (a rival with no known pace is
 * taken as standing still). 0 when already ahead; null when never at these paces.
 */
export function monthsToPass(own: { count: number; perMonth: number | null }, rival: { count: number; perMonth: number | null }): number | null {
  if (own.count > rival.count) return 0;
  if (own.perMonth === null) return null;
  const closing = own.perMonth - (rival.perMonth ?? 0);
  if (closing <= 0) return null;
  return (rival.count - own.count + 1) / closing;
}

/* ───────────────────────────── topics ───────────────────────────── */

/** Lower-case words, clause by clause (a phrase never runs over a full stop or a comma). */
export function clausesOf(text: string): string[][] {
  return text
    .toLowerCase()
    .replace(/[‘’`´]/g, "'")
    // A title's full stop doesn't end the sentence: "Dr. Castillo" stays one phrase.
    .replace(/\b(dr|mr|mrs|ms|st|jr|sr)\./g, "$1")
    .split(/[.,!?;:()[\]{}"“”…\n\r\t/|]+|\s[-–—]\s/)
    .map((clause) =>
      clause
        .split(/[^\p{L}\p{N}'&-]+/u)
        .map((w) => w.replace(/^['&-]+|['&-]+$/g, ""))
        .filter(Boolean),
    )
    .filter((c) => c.length);
}

/** A word that can't be part of a phrase. Single letters and bare numbers break a phrase rather than vanish, so the words either side never join up. */
const breaks = (w: string, exclude: ReadonlySet<string>): boolean => w.length < 2 || /^\d+$/.test(w) || STOP.has(w) || exclude.has(w);

/**
 * The phrases a review mentions: runs of 1–3 words with no stop word in them, and not made only of words every
 * review says. `exclude` takes out more words, such as the business's own name.
 */
export function phrasesOf(text: string, exclude: ReadonlySet<string> = new Set()): Set<string> {
  const out = new Set<string>();
  for (const words of clausesOf(text)) {
    for (let i = 0; i < words.length; i++) {
      for (let n = 1; n <= 3 && i + n <= words.length; n++) {
        const gram = words.slice(i, i + n);
        if (gram.some((w) => breaks(w, exclude))) break;
        if (gram.every((w) => NOT_ALONE.has(w))) continue;
        out.add(gram.join(" "));
      }
    }
  }
  return out;
}

export interface Topic {
  phrase: string;
  /** Reviews that mention it. */
  count: number;
  /** Of them, 4–5 stars and 1–2 stars. */
  happy: number;
  unhappy: number;
  /** Their average rating. */
  average: number | null;
  /** Which reviews, for filtering the wall. */
  ids: string[];
}

const contains = (long: string, short: string): boolean => ` ${long} `.includes(` ${short} `);

/**
 * Most-mentioned first, then the one that leans further that way (by its average rating). A topic must lean: at
 * least `lean` of its mentions on that side. A phrase that's nearly always part of a longer one gives way to it
 * ("wait" → "wait time").
 */
function rank(all: Map<string, Topic>, by: (t: Topic) => number, min: number, limit: number, lean: number, side: 1 | -1): Topic[] {
  const sorted = [...all.values()]
    .filter((t) => by(t) >= min && by(t) >= lean * t.count)
    .sort((a, b) => by(b) - by(a) || side * ((b.average ?? 3) - (a.average ?? 3)) || b.phrase.split(" ").length - a.phrase.split(" ").length || a.phrase.localeCompare(b.phrase));
  const kept: Topic[] = [];
  for (const t of sorted) {
    if (kept.length >= limit) break;
    const n = t.phrase.split(" ").length;
    // A longer phrase already kept that says this one in most of its mentions.
    if (kept.some((k) => k.phrase.split(" ").length > n && contains(k.phrase, t.phrase) && by(k) >= 0.75 * by(t))) continue;
    // A shorter one already kept that this one would only repeat.
    const i = kept.findIndex((k) => k.phrase.split(" ").length < n && contains(t.phrase, k.phrase) && by(t) >= 0.75 * by(k));
    if (i >= 0) {
      kept[i] = t;
      continue;
    }
    kept.push(t);
  }
  return kept;
}

/**
 * Topics from the reviews' words: what happy (4–5★) and unhappy (1–2★) reviewers mention most, with how many
 * mention each and their average rating. A topic needs at least `min` reviews (2), and must lean that way: half its
 * mentions happy to be a happy topic, a quarter unhappy to be an unhappy one (unhappy reviews are fewer, so a staff
 * user praised 36 times and blamed 3 isn't an unhappy topic).
 */
export function topics(reviews: readonly Review[], opts: { exclude?: Iterable<string>; limit?: number; min?: number } = {}): { happy: Topic[]; unhappy: Topic[] } {
  const exclude = new Set([...(opts.exclude ?? [])].map((w) => w.toLowerCase()));
  const limit = opts.limit ?? 12;
  const min = opts.min ?? 2;
  const all = new Map<string, Topic & { sum: number; rated: number }>();
  for (const r of reviews) {
    if (!r.text) continue;
    for (const phrase of phrasesOf(r.text, exclude)) {
      let t = all.get(phrase);
      if (!t) all.set(phrase, (t = { phrase, count: 0, happy: 0, unhappy: 0, average: null, ids: [], sum: 0, rated: 0 }));
      t.count++;
      t.ids.push(r.id);
      if (r.rating !== null) {
        t.sum += r.rating;
        t.rated++;
        if (r.rating >= 4) t.happy++;
        else if (r.rating <= 2) t.unhappy++;
      }
    }
  }
  const tidy = new Map<string, Topic>();
  for (const [k, { sum, rated: n, ...t }] of all) tidy.set(k, { ...t, average: n ? sum / n : null });
  return { happy: rank(tidy, (t) => t.happy, min, limit, 0.5, 1), unhappy: rank(tidy, (t) => t.unhappy, min, limit, 0.25, -1) };
}

/** The words of a name, for leaving it out of topics ("Bright Smile Dental" → bright, smile, dental). */
export const nameWords = (name: string | null | undefined): string[] => (name ? clausesOf(name).flat().filter((w) => w.length > 1) : []);

/* ───────────────────────────── per business ───────────────────────────── */

/** The run summary the overview reads. */
export function summaryOf(set: ReviewSet, now: number): ReviewsSummary {
  const v = velocity(set.reviews, now, set.coverage);
  const avg = set.rating ?? average(set.reviews);
  const round = (n: number | null, d: number) => (n === null ? null : Math.round(n * 10 ** d) / 10 ** d);
  return { count: set.reviews.length, average: round(avg, 2), responseRate: round(replies(set.reviews).rate, 4), perMonth: round(v.perMonth, 2) };
}

export interface CompareRow {
  cid: string;
  name: string;
  own: boolean;
  rating: number | null;
  reviewsCount: number | null;
  perMonth: number | null;
  partial: boolean;
  responseRate: number | null;
  medianHours: number | null;
  /** Reviews pulled. */
  pulled: number;
  /** Months for the user's business to pass this one's review count (own row: null). */
  monthsToPass: number | null;
}

/** The user's business and each competitor side by side. */
export function compare(sets: readonly ReviewSet[], now: number): CompareRow[] {
  const own = sets.find((s) => s.own) ?? null;
  const ownPace = own ? velocity(own.reviews, now, own.coverage).perMonth : null;
  const ownCount = own ? (own.reviewsCount ?? own.reviews.length) : null;
  return sets.map((s) => {
    const v = velocity(s.reviews, now, s.coverage);
    const r = replies(s.reviews);
    const count = s.reviewsCount ?? s.reviews.length;
    return {
      cid: s.cid,
      name: s.name,
      own: s.own,
      rating: s.rating ?? average(s.reviews),
      reviewsCount: s.reviewsCount,
      perMonth: v.perMonth,
      partial: v.partial,
      responseRate: r.rate,
      medianHours: r.medianHours,
      pulled: s.reviews.length,
      monthsToPass: s.own || ownCount === null ? null : monthsToPass({ count: ownCount, perMonth: ownPace }, { count, perMonth: v.perMonth }),
    };
  });
}

/* ───────────────────────────── as of a moment (the Numbers tab's timeline) ───────────────────────────── */

/** The last moment of a month ("2026-11" → Nov 30, 23:59:59.999 UTC), or `now` when that's earlier. */
export function monthEndOf(key: string, now: number): number {
  const [y, m] = key.split("-").map(Number);
  const end = Date.UTC(y, m, 1) - 1;
  return Number.isFinite(end) ? Math.min(end, now) : now;
}

export interface Snapshot {
  /** Reviews pulled that were posted by then. */
  count: number;
  /** Their average. */
  average: number | null;
  /** Of them, answered by then (a reply written later doesn't count yet). */
  answered: number;
  answeredRate: number | null;
  withText: number | null;
  guides: number | null;
  /** Days from the newest of them to then. */
  recency: number | null;
  pace: Velocity;
}

/** What the pulled reviews said at moment `at`: only reviews posted by then, and replies written by then. */
export function snapshotAt(set: Pick<ReviewSet, "reviews" | "coverage">, at: number): Snapshot {
  const upTo = set.reviews.filter((r) => {
    const t = timeOf(r);
    return t !== null && t <= at;
  });
  const answered = upTo.filter((r) => r.reply && (!r.replyAt || Date.parse(r.replyAt) <= at)).length;
  return {
    count: upTo.length,
    average: average(upTo),
    answered,
    answeredRate: upTo.length ? answered / upTo.length : null,
    withText: shareOf(upTo, hasText),
    guides: shareOf(upTo, (r) => r.localGuide),
    recency: recencyDays(upTo, at),
    pace: velocity(upTo, at, set.coverage),
  };
}

/**
 * A business's review count on Google at moment `at`: today's count less the reviews posted since, which is exact
 * as long as the pulls hold every review since then. Null before the stretch the pulls cover (it isn't known).
 */
export function countAsOf(set: Pick<ReviewSet, "reviews" | "coverage" | "reviewsCount">, at: number, now: number): number | null {
  const total = set.reviewsCount ?? set.reviews.length;
  if (at >= now) return total;
  if (!set.coverage.complete) {
    const since = set.coverage.since ? Date.parse(set.coverage.since) : NaN;
    if (!Number.isFinite(since) || at < since) return null;
  }
  const after = set.reviews.filter((r) => {
    const t = timeOf(r);
    return t !== null && t > at && t <= now;
  }).length;
  return Math.max(0, total - after);
}

/** From the first month a row is kept for (`keep`), at least `min` months, up to now. */
export function trimMonths(rows: MonthRow[], keep: (r: MonthRow) => boolean, min = 6): MonthRow[] {
  const first = rows.findIndex(keep);
  if (first < 0) return [];
  return rows.slice(Math.max(0, Math.min(first, rows.length - min)));
}

/**
 * The months the Numbers tab shows: every month of the last 24 (`months`), the ones the rating chart draws (from
 * the first with a review), and the ones the table lists and the timeline steps through (from the first with a
 * review or fully pulled). At least six each.
 */
export function monthRows(set: Pick<ReviewSet, "reviews" | "coverage">, now: number): { months: MonthRow[]; rated: MonthRow[]; table: MonthRow[] } {
  const months = byMonth(set.reviews, now, 24, set.coverage);
  return { months, rated: trimMonths(months, (r) => r.count > 0), table: trimMonths(months, (r) => r.count > 0 || r.covered) };
}
