/**
 * The made-up Search Console numbers: clicks, impressions and position for every query, page and day of the
 * last 16 months. Each answer adds up the same daily numbers, so totals, days, queries, pages, countries and
 * devices always agree with each other, and the two 28-day periods match world.ts exactly.
 *
 * As in the real Search Console, some searches are too rare to name ("anonymised"). They count in totals,
 * days and pages, but never in a list of queries.
 */
import { NOUNS, pagesOf, slug, urlOf } from "./site";
import { CLICKS_BEFORE, CLICKS_NOW, PROPERTIES, QUERIES, TOTALS, WINDOW_END_BACK, day, iso, seeded } from "./world";

const SPAN = 28, WINDOWS = 18;
/** Days held: every 28-day window, then the newer days up to and including today. */
const DAYS = SPAN * WINDOWS + WINDOW_END_BACK;
/** Search Console keeps 16 months. */
const KEEPS = 487;

/* ── splitting whole numbers ─────────────────────────────────────────────── */

export function random(text: string): () => number {
  let a = Math.floor(seeded(text) * 4294967296);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Splits a whole number by weight into whole numbers that add up to it exactly. */
export function spread(total: number, weights: ArrayLike<number>, caps?: ArrayLike<number>): number[] {
  const n = weights.length, out = new Array<number>(n).fill(0), rest = new Array<number>(n).fill(-1);
  let sum = 0, left = total;
  for (let i = 0; i < n; i += 1) sum += weights[i];
  if (total <= 0 || n === 0) return out;
  for (let i = 0; i < n; i += 1) {
    const raw = sum > 0 ? (total * weights[i]) / sum : total / n;
    out[i] = Math.min(Math.floor(raw), caps ? caps[i] : Infinity);
    rest[i] = raw - out[i];
    left -= out[i];
  }
  while (left > 0) {
    let best = -1;
    for (let i = 0; i < n; i += 1) if ((!caps || out[i] < caps[i]) && (best < 0 || rest[i] > rest[best])) best = i;
    if (best < 0) return out; // every place is full
    out[best] += 1; rest[best] -= 1; left -= 1;
  }
  return out;
}
const total = (list: ArrayLike<number>) => { let s = 0; for (let i = 0; i < list.length; i += 1) s += list[i]; return s; };

/* ── example.com's queries ───────────────────────────────────────────────── */

interface Term {
  /** null for searches too rare to name. */
  q: string | null;
  page: string;
  /** This period, then the one before. */
  clicks: [number, number]; impressions: [number, number]; position: [number, number];
  /** Days into this period it first appeared, when it's new. */
  starts?: number;
  fixed?: boolean;
  /** The search its numbers were made from, when a local search took its place (LOCAL). Every random choice still uses it. */
  seed?: string;
}

/**
 * Searches for Example Outdoors' store in Austin (sample/hosts/dataforseo/local-world.ts), with the position band
 * each one sits in. Each takes the place of a long-tail search in that band with the same numbers, day by day, so no
 * total, count, report or trend changes: only these searches' words.
 */
export const LOCAL: [q: string, from: number, to: number][] = [
  ["example outdoors austin", 1, 1.9], ["example outdoors hours", 1, 1.9], ["example outdoors near me", 1, 1.9],
  ["camping store austin", 2, 3], ["outdoor store near me", 3.1, 5.4], ["hiking boots austin", 3.1, 5.4],
  ["outdoor gear store austin tx", 5.5, 10], ["camping gear austin", 5.5, 10], ["camping store near me", 10.5, 20],
  ["trail running shoes austin", 10.5, 20], ["sporting goods store near me", 20.1, 58],
];

/** [query, clicks, impressions, position, clicks before, page]: written out by hand. */
const NAMED: [string, number, number, number, number, string][] = [
  ["hardshell vs softshell jacket", 259, 8260, 5.1, 171, "/blog/hardshell-vs-softshell"], ["how to layer for winter hiking", 402, 7480, 3.6, 186, "/blog/winter-layering"], ["best sleeping bag liner", 241, 6350, 4.6, 162, "/guides/sleeping-bag-liners"],
  ["how to wash a down jacket", 268, 5870, 3.9, 149, "/blog/wash-a-down-jacket"], ["tent pole repair", 488, 5120, 2.4, 531, "/blog/tent-pole-repair"], ["trekking pole length chart", 187, 4940, 4.4, 214, "/guides/trekking-pole-length"],
  ["example outdoor reviews", 164, 2180, 3.4, 139, "/reviews"], ["example gear warranty", 148, 1310, 2.6, 141, "/help/warranty"],
  ["best hiking packs for women", 259, 13260, 8.3, 287, "/gear/hiking-backpacks-women"], ["waterproof hiking shoes", 301, 11840, 7.6, 236, "/gear/waterproof-hiking-shoes"], ["camping checklist", 172, 10920, 9.1, 264, "/blog/camping-checklist"],
  ["best tent for rain", 158, 9480, 8.8, 139, "/guides/tents-for-rain"], ["how to pack a backpack", 96, 8150, 10.2, 151, "/blog/pack-a-backpack"], ["sleeping pad r value chart", 332, 7310, 6.2, 243, "/guides/sleeping-pad-r-value"],
  ["how to break in hiking boots", 361, 6940, 6.4, 372, "/blog/break-in-hiking-boots"], ["headlamp lumens guide", 214, 5260, 5.9, 158, "/guides/headlamp-lumens"], ["how to seal tent seams", 214, 3180, 5.7, 243, "/blog/seal-tent-seams"],
  ["example backpack sizing", 58, 1120, 6.1, 55, "/help/backpack-sizing"], ["example student discount", 22, 840, 7.4, 31, "/help/discounts"],
  ["camping gear", 61, 21940, 18.6, 78, "/gear"], ["hiking boots", 34, 19870, 24.3, 31, "/gear/footwear"], ["best camping tent", 152, 16420, 13.2, 206, "/guides/camping-tents"], ["winter camping", 182, 13950, 11.8, 64, "/blog/winter-camping"],
  ["trekking poles", 26, 12380, 21.7, 35, "/gear/accessories"], ["sleeping bag temperature rating", 117, 10860, 12.4, 52, "/guides/sleeping-bag-ratings"], ["rain jacket", 11, 9740, 31.5, 9, "/gear/jackets"], ["backpacking food ideas", 74, 8630, 14.9, 122, "/blog/backpacking-food"],
  ["down jacket", 14, 8120, 27.9, 6, "/gear/jackets"], ["how to choose a sleeping pad", 121, 7560, 11.1, 97, "/guides/sleeping-pads"], ["camping hammock", 42, 6940, 16.3, 131, "/gear/tents"], ["water filter for hiking", 63, 6280, 12.9, 108, "/guides/water-filters"],
  ["base layer", 4, 5830, 38.2, 2, "/gear/clothing"], ["how to start a campfire", 22, 5410, 19.4, 41, "/blog/start-a-campfire"], ["example camping", 9, 1180, 11.6, 12, "/"], ["example gear outlet", 6, 920, 13.8, 5, "/outlet"],
  ["example.com", 1168, 2660, 1, 1042, "/"], ["example outdoor", 512, 1240, 1, 478, "/"], ["example outdoor gear", 286, 820, 1.1, 263, "/gear"], ["tent guyline knots", 196, 1840, 1.4, 231, "/blog/guyline-knots"],
  ["down jacket clumping fix", 174, 1520, 1.6, 92, "/blog/wash-a-down-jacket"], ["example store locator", 88, 310, 1.2, 81, "/stores"],
];

/** Queries where two or three pages compete, as [page, position, clicks, impressions]. Each set adds up to the query's own numbers. */
const SPLIT: Record<string, [string, number, number, number][]> = {
  "best trail running shoes": [["/guides/trail-running-shoes", 3.9, 1108, 24700], ["/blog/boots-vs-trail-runners", 5.2, 176, 7200]],
  "ultralight backpack": [["/gear/ultralight-backpacks", 5.9, 512, 14900], ["/guides/backpack-buying-guide", 7.6, 183, 8460], ["/blog/pack-a-backpack", 8.4, 53, 4250]],
  "hiking boots vs trail runners": [["/blog/boots-vs-trail-runners", 2.3, 566, 10400], ["/guides/trail-running-shoes", 5.2, 45, 1680]],
  "down vs synthetic jacket": [["/blog/down-vs-synthetic", 4.8, 431, 12300], ["/gear/jackets", 7, 109, 4620]],
  "best camping stove": [["/guides/camping-stoves", 8.7, 298, 15100], ["/gear/cooking", 11.1, 119, 9200]],
  "what to pack for a day hike": [["/blog/day-hike-packing", 6.5, 301, 10250], ["/blog/pack-a-backpack", 8.5, 88, 4500]],
  "waterproof hiking shoes": [["/gear/waterproof-hiking-shoes", 7, 214, 8040], ["/gear/footwear", 8.9, 87, 3800]],
  "how to wash a down jacket": [["/blog/wash-a-down-jacket", 3.2, 221, 4310], ["/blog/down-vs-synthetic", 5.8, 47, 1560]],
  "best hiking packs for women": [["/gear/hiking-backpacks-women", 7.7, 148, 7400], ["/guides/backpack-buying-guide", 9.1, 111, 5860]],
  "camping checklist": [["/blog/camping-checklist", 8.4, 104, 6120], ["/blog/day-hike-packing", 10, 68, 4800]],
  "best camping tent": [["/guides/camping-tents", 12.3, 97, 9980], ["/gear/tents", 14.6, 55, 6440]],
  "example gear warranty": [["/help/warranty", 1.9, 117, 870], ["/help/returns", 4, 31, 440]],
};

/** Queries that weren't there before, as [query, impressions, clicks, position, page, days into this period]. All on page 2. */
const NEW: [string, number, number, number, string, number][] = [
  ["trail running shoes for wide feet", 1140, 9, 11.8, "/guides/trail-running-shoes", 8], ["winter tent condensation", 620, 5, 12.1, "/guides/winter-tents", 11], ["merino base layer care", 410, 3, 13.4, "/guides/choosing-base-layer", 13],
  ["how to choose a winter tent", 390, 6, 11.2, "/guides/winter-tents", 11], ["winter tent vs 3 season tent", 360, 5, 11.9, "/guides/winter-tents", 12], ["4 season tent guide", 330, 4, 12.8, "/guides/winter-tents", 12], ["best tent shape for snow", 290, 3, 13.1, "/guides/winter-tents", 13],
  ["snow stakes for tents", 250, 3, 14.2, "/guides/winter-tents", 14], ["winter tent ventilation", 210, 2, 12.6, "/guides/winter-tents", 15], ["single wall vs double wall tent", 160, 2, 15.3, "/guides/winter-tents", 16], ["how heavy is a winter tent", 110, 1, 14.7, "/guides/winter-tents", 18],
  ["how to waterproof hiking boots", 240, 4, 13.6, "/blog/boot-waterproofing", 14], ["boot wax vs spray", 160, 2, 14.4, "/blog/boot-waterproofing", 15], ["how often to waterproof boots", 100, 1, 15.8, "/blog/boot-waterproofing", 17],
  ["merino socks for hiking", 170, 2, 16.1, "/gear/merino-socks", 17], ["do merino socks smell", 100, 1, 14.9, "/gear/merino-socks", 18], ["snow gaiters for hiking", 130, 2, 16.6, "/guides/snow-gaiters", 19], ["how to wear gaiters in snow", 90, 1, 17.2, "/guides/snow-gaiters", 20],
];
/** Rare searches on the pages Google started showing in this period, as [clicks, impressions]. */
const NEW_PAGE_RARE: Record<string, [clicks: number, impressions: number, starts: number]> = { "/guides/winter-tents": [33, 140, 11], "/blog/boot-waterproofing": [4, 40, 14], "/gear/merino-socks": [2, 40, 17], "/guides/snow-gaiters": [1, 30, 19] };

/** How the demo's long tail is made: [start, count, best position, worst position, most impressions, fewest]. */
const TAIL: [number, number, number, number, number, number][] = [[0, 90, 2, 3, 190, 9], [90, 161, 3.1, 5.4, 230, 12], [251, 302, 5.5, 10, 260, 14], [553, 17, 10.1, 10.4, 120, 14], [570, 623, 10.5, 20, 290, 10], [1193, 1123, 20.1, 58, 150, 8], [2316, 115, 1, 1.9, 90, 6]];
const PREFIX = ["", "best ", "lightweight ", "affordable ", "compact ", "durable ", "winter ", "top rated ", "new "];
const SUFFIX = [" reviews", " 2026", " for women", " for men", " brands", " on sale"];

interface Row { q: string; page: string; clicks: number; before: number; impressions: number; position: number }

function tailRows(): Row[][] {
  const has = new Set(pagesOf("example.com").filter((p) => p.reason === "live" || p.reason === "extra").map((p) => p.path));
  const asks = (n: string) => [`how to repair ${n}`, `${n} repair`, `${n} mistakes`, `common ${n} mistakes`, `${n} buying mistakes`, `fix a broken ${n}`];
  return TAIL.map(([start, count, lo, hi, most, least]) => {
    const rows = Array.from({ length: count }, (_, j): Row => {
      const i = start + j, k = (i * 1009) % 2592, { noun, shelf } = NOUNS[k % 48], f = Math.floor(k / 48), pre = f % 9, suf = Math.floor(f / 9);
      const position = Math.round((lo + (((i * 37) % 101) / 100) * (hi - lo)) * 10) / 10;
      const impressions = Math.round(least + most * Math.pow(1 - j / count, 3)) + ((i * 13) % 17);
      const clicks = Math.floor(((impressions * 0.4) / Math.pow(position, 1.25)) * (0.5 + ((i * 29) % 90) / 100));
      const before = Math.round(clicks * (0.62 + ((i * 53) % 72) / 100));
      // The page that fits the search best, when the site has it.
      const s = slug(noun), question = pre === 8;
      const fits = question ? (suf < 2 || suf === 5 ? `/blog/${s}-repair` : `/blog/${s}-mistakes`)
        : suf === 0 ? `/gear/reviews/${s}` : pre === 1 || pre === 7 ? `/guides/choosing-${s}` : suf === 2 || suf === 3 ? `/guides/${s}-sizes` : suf === 5 ? `/collections/${s}` : shelf.path;
      return { q: question ? asks(noun)[suf] : PREFIX[pre] + noun + SUFFIX[suf], page: has.has(fits) ? fits : shelf.path, clicks, before, impressions, position };
    });
    return lo >= 10.5 ? uneven(rows) : rows;
  });
}

/** Past page 1, a few searches are seen often and most rarely, and positions bunch up. Totals don't change. */
function uneven(rows: Row[]): Row[] {
  let seed = 7919 + rows.length;
  const rand = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const bell = () => (rand() + rand() + rand() + rand() - 2) * 1.73;
  for (const [from, to] of [[10.5, 20], [20.1, 30], [30.1, 58]]) {
    const mine = rows.filter((r) => r.position >= from && r.position <= to);
    if (!mine.length) continue;
    const sizes = mine.map(() => Math.exp(bell() * 1.25)).sort((a, b) => b - a);
    const scale = (total(mine.map((r) => r.impressions)) - 5 * mine.length) / total(sizes);
    const middles = Array.from({ length: 5 }, () => from + (to - from) * rand());
    let run = 0, used = 0;
    mine.slice().sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions).forEach((r, k) => {
      run += sizes[k] * scale;
      const extra = Math.round(run + 1e-6) - used;
      used += extra;
      const near = middles[k % 5] + bell() * (to - from) * 0.07, any = from + (to - from) * Math.pow(rand(), 1.4);
      const position = rand() < 0.45 && near >= from && near <= to ? near : any;
      r.impressions = 5 + extra;
      r.position = Math.round(position * 10) / 10;
    });
  }
  return rows;
}

/** The demo's Search Trends: how many queries went down and up, and the clicks lost and gained. */
export const MOVES = { down: 169, up: 186, lost: 1018, gained: 1973 };

function exampleTerms(): Term[] {
  const base = "https://example.com";
  const groups = tailRows(), page2 = groups[4], tail = groups.flat();

  // The new queries take the place of the busiest ones on page 2. The rest of page 2 takes up the difference, so its totals stay the same.
  const out = new Set(page2.slice().sort((a, b) => b.impressions - a.impressions || (a.q < b.q ? -1 : 1)).slice(0, NEW.length));
  const kept = page2.filter((r) => !out.has(r));
  const spareSeen = total([...out].map((r) => r.impressions)) - total(NEW.map((r) => r[1]));
  spread(Math.abs(spareSeen), kept.map((r) => r.impressions), spareSeen < 0 ? kept.map((r) => Math.max(0, r.impressions - r.clicks - 4)) : undefined)
    .forEach((n, i) => { kept[i].impressions += spareSeen < 0 ? -n : n; });
  const spareClicks = total([...out].map((r) => r.clicks)) - total(NEW.map((r) => r[2]));
  spread(Math.abs(spareClicks), kept.map((r) => (spareClicks < 0 ? r.clicks : r.impressions)), kept.map((r) => (spareClicks < 0 ? r.clicks : Math.max(0, Math.floor(r.impressions / 4) - r.clicks))))
    .forEach((n, i) => { kept[i].clicks += spareClicks < 0 ? -n : n; kept[i].before += spareClicks < 0 ? -Math.min(n, kept[i].before) : n; });
  const rows = tail.filter((r) => !out.has(r));
  // 29 more are new as well: quiet ones with no clicks, so they don't change the trends.
  const quiet = rows.filter((r) => r.clicks < 3 && r.before < 3 && r.impressions >= 12 && r.impressions < 400 && r.position > 10).sort((a, b) => seeded(a.q) - seeded(b.q)).slice(0, 29);
  const quietStart = new Map(quiet.map((r, i) => [r, 2 + ((i * 5) % 20)]));
  for (const r of quiet) r.before = 0;

  // Match the demo's trends by nudging the long tail's earlier clicks.
  const named = NAMED.map(([, clicks, , , before]) => ({ clicks, before })).concat(QUERIES.map((r) => ({ clicks: r.clicks, before: r.before.clicks })), NEW.map(([, , clicks]) => ({ clicks, before: 0 })));
  const counts = (r: { clicks: number; before: number }) => r.clicks >= 3 || r.before >= 3;
  const open = rows.filter((r) => !quietStart.has(r));
  const ups = () => open.filter((r) => counts(r) && r.clicks > r.before), downs = () => open.filter((r) => counts(r) && r.clicks < r.before);
  const flats = () => open.filter((r) => counts(r) && r.clicks === r.before).sort((a, b) => b.clicks - a.clicks);
  const fixed = (dir: 1 | -1) => named.filter((r) => counts(r) && Math.sign(r.clicks - r.before) === dir);
  const bySize = (a: Row, b: Row) => Math.abs(a.clicks - a.before) - Math.abs(b.clicks - b.before) || (a.q < b.q ? -1 : 1);
  const wantUp = MOVES.up - fixed(1).length, wantDown = MOVES.down - fixed(-1).length;
  for (const r of ups().sort(bySize).slice(0, Math.max(0, ups().length - wantUp))) r.before = r.clicks;
  for (const r of downs().sort(bySize).slice(0, Math.max(0, downs().length - wantDown))) r.before = r.clicks;
  for (const r of flats().slice(0, Math.max(0, wantUp - ups().length))) r.before = r.clicks - 1;
  for (const r of flats().slice(0, Math.max(0, wantDown - downs().length))) r.before = r.clicks + 1;
  const settle = (list: Row[], need: number, step: (r: Row, by: 1 | -1) => boolean) => {
    for (let guard = 0; need !== 0 && guard < 400; guard += 1) {
      let moved = false;
      for (const r of list) {
        if (need === 0) break;
        const by = need > 0 ? 1 : -1;
        if (step(r, by)) { need -= by; moved = true; }
      }
      if (!moved) break;
    }
  };
  const busiest = (list: Row[]) => list.sort((a, b) => b.clicks - a.clicks || (a.q < b.q ? -1 : 1));
  const gainedNow = total(fixed(1).concat(ups()).map((r) => r.clicks - r.before)), lostNow = total(fixed(-1).concat(downs()).map((r) => r.before - r.clicks));
  settle(busiest(ups()), MOVES.gained - gainedNow, (r, by) => { const next = r.before - by; if (next < Math.ceil(r.clicks * 0.35) || next >= r.clicks) return false; r.before = next; return true; });
  settle(busiest(downs()), MOVES.lost - lostNow, (r, by) => { const next = r.before + by; if (next <= r.clicks || next > r.clicks * 2 + 1) return false; r.before = next; return true; });

  const terms: Term[] = [];
  const add = (q: string, clicks: number, seen: number, position: number, before: number, path: string, was?: number, starts?: number, isFixed = false, name?: string) => {
    const r = random(`term ${q}`);
    const change = before ? clicks / before : 1;
    const wasAt = was ?? Math.max(1, Math.round((position + (change > 1.12 ? 0.5 + r() * 1.6 : change < 0.9 ? -(0.2 + r() * 0.9) : r() * 0.8 - 0.2)) * 10) / 10);
    const ratio = Math.min(1.16, Math.max(0.78, clicks && before ? (before / clicks) * Math.pow(wasAt / position, 0.6) : 0.84 + r() * 0.2));
    const seenBefore = starts === undefined ? Math.max(before * 2, Math.round(seen * ratio), 1) : 0;
    const parts = SPLIT[q] ?? [[path, position, clicks, seen] as [string, number, number, number]];
    const c = spread(before, parts.map((x) => x[2])), i = spread(seenBefore, parts.map((x) => x[3]));
    parts.forEach(([p, at, pc, pi], k) => terms.push({ q: name ?? q, page: base + p, clicks: [pc, c[k]], impressions: [pi, i[k]], position: [at, Math.max(1, Math.round((at + wasAt - position) * 10) / 10)], starts, fixed: isFixed, ...(name ? { seed: q } : {}) }));
  };
  for (const r of QUERIES) add(r.q, r.clicks, r.impressions, r.position, r.before.clicks, r.page, r.before.position, undefined, true);
  for (const [q, clicks, seen, position, before, path] of NAMED) add(q, clicks, seen, position, before, path, undefined, undefined, true);
  for (const [q, seen, clicks, position, path, starts] of NEW) add(q, clicks, seen, position, 0, path, undefined, starts, true);
  // The store's searches take the place of the busiest long-tail search in their band that's said only once and
  // isn't new, about tents, or one the reports name.
  const said = new Map<string, number>();
  for (const q of [...QUERIES.map((x) => x.q), ...NAMED.map((x) => x[0]), ...NEW.map((x) => x[0]), ...rows.map((x) => x.q)]) said.set(q, (said.get(q) ?? 0) + 1);
  const local = new Map<Row, string>();
  for (const [q, from, to] of LOCAL) {
    const pick = rows
      .filter((r) => !local.has(r) && !quietStart.has(r) && said.get(r.q) === 1 && !r.q.includes("tent") && r.clicks > 0 && r.position >= from && r.position <= to)
      .sort((a, b) => b.clicks - a.clicks || (a.q < b.q ? -1 : 1))[0];
    if (pick) local.set(pick, q);
  }
  for (const r of rows) add(r.q, r.clicks, r.impressions, r.position, r.before, r.page, undefined, quietStart.get(r), false, local.get(r));
  return terms;
}

/* ── the shop's and the blog's queries ───────────────────────────────────── */

function smallTerms(host: string, goal: { clicks: [number, number]; impressions: [number, number] }): Term[] {
  const shop = host.startsWith("shop.");
  const live = pagesOf(host).filter((p) => p.reason === "live");
  const ideas: { q: string; page: string; w: number }[] = [];
  live.forEach((p, i) => {
    const s = p.subject, url = urlOf(p), weight = 1 / Math.pow(i + 2, 0.45);
    const list = p.path === "/" ? (shop ? ["example outdoors shop", "example gear shop", "example outdoors store online"] : ["example outdoors blog", "example hiking blog", "hiking blog", "camping blog"])
      : shop ? (p.path.startsWith("/collections/") ? [`${s} shop`, `buy ${s}`, `${s} online`, `${s} sale`, `cheap ${s}`, `${s} free delivery`] : [`buy ${s}`, `${s} price`, `${s} sale`, `${s} online`, `${s} in stock`, `example ${s}`, `${s} free delivery`, `${s} size guide`, `${s} gift`])
      : [p.title.toLowerCase(), s, `${s} tips`, `${s} for beginners`, `${s} guide`, `${s} checklist`, `${s} explained`, `${s} mistakes`];
    for (const [k, q] of [...new Set(list)].entries()) ideas.push({ q, page: url, w: (weight / Math.pow(k + 1, 0.8)) * (p.path === "/" ? 5 : 0.5 + seeded(`w ${q}`)) });
  });
  const seen = new Set<string>(), unique = ideas.filter((x) => !seen.has(x.q) && seen.add(x.q));
  const position = unique.map((x) => (x.q.startsWith("example") ? 1 + seeded(x.q) * 0.8 : Math.round((2 + Math.pow(seeded(`p ${x.q}`), 1.5) * 44) * 10) / 10));
  const pull = unique.map((x, i) => x.w / Math.pow(position[i], 0.9));
  const c = [0, 1].map((k) => spread(Math.round(goal.clicks[k] * (k ? 0.93 : 0.91)), pull.map((w, i) => w * (k ? 0.7 + seeded(`b ${unique[i].q}`) * 0.6 : 1))));
  const n = [0, 1].map((k) => spread(Math.round(goal.impressions[k] * 0.94), unique.map((x, i) => 20 * x.w + c[k][i] * Math.min(60, 4 + position[i] * 2.4)), undefined));
  return unique.map((x, i): Term => ({
    q: x.q, page: x.page, clicks: [c[0][i], c[1][i]], impressions: [Math.max(n[0][i], c[0][i]), Math.max(n[1][i], c[1][i])],
    position: [position[i], Math.max(1, Math.round((position[i] + seeded(`o ${x.q}`) * 2 - 0.6) * 10) / 10)],
  }));
}

/* ── every day ───────────────────────────────────────────────────────────── */

interface Goal { clicks: [number, number]; impressions: [number, number]; position: [number, number]; share: number }

const WEEK = [0.79, 1.05, 1.04, 1.06, 1.05, 1.04, 0.97];
/** Clicks and impressions for the whole property on each day, oldest first. */
export function dailyTotals(share: number, now: Date): { clicks: number[]; impressions: number[] } {
  const clicks = new Array<number>(DAYS).fill(0), impressions = new Array<number>(DAYS).fill(0);
  const end = DAYS - 1 - WINDOW_END_BACK;
  // world.ts's weeks start on a Sunday. Each block of seven days uses its own week's numbers in weekday
  // order, so weekends stay quiet whatever day it is today, and the totals don't change.
  const fill = (list: readonly number[], first: number) => {
    for (let i = 0; i < SPAN; i += 1) clicks[first + i] = list[Math.floor(i / 7) * 7 + day(DAYS - 1 - (first + i), now).getUTCDay()];
  };
  fill(CLICKS_NOW, end - SPAN + 1);
  fill(CLICKS_BEFORE, end - 2 * SPAN + 1);
  for (let t = end - 2 * SPAN; t >= 0; t -= 1) {
    const back = end - t, date = day(DAYS - 1 - t, now);
    clicks[t] = Math.round((586 - (back - 56) * 0.4) * WEEK[date.getUTCDay()] * (0.965 + seeded(`day ${iso(date)}`) * 0.07));
  }
  // The newest days follow the same day last week.
  [1.015, 1.0093, 1.01].slice(0, WINDOW_END_BACK).forEach((grow, i) => { clicks[end + 1 + i] = Math.round(clicks[end + 1 + i - 7] * grow); });
  if (share !== 1) {
    // The two periods still add up to their share of the main property's exactly.
    for (const [from, sum] of [[end - SPAN + 1, TOTALS.now.clicks], [end - 2 * SPAN + 1, TOTALS.before.clicks]]) {
      spread(Math.round(sum * share), clicks.slice(from, from + SPAN)).forEach((n, i) => { clicks[from + i] = n; });
    }
    for (let t = 0; t < DAYS; t += 1) if (t <= end - 2 * SPAN || t > end) clicks[t] = Math.round(clicks[t] * share);
  }
  const tilt = (t: number) => clicks[t] * (1 + Math.sin(t * 1.7) * 0.04);
  for (const [from, sum] of [[end - SPAN + 1, TOTALS.now.impressions], [end - 2 * SPAN + 1, TOTALS.before.impressions]]) {
    spread(Math.round(sum * share), Array.from({ length: SPAN }, (_, i) => tilt(from + i))).forEach((n, i) => { impressions[from + i] = n; });
  }
  for (let t = 0; t < DAYS; t += 1) if (!impressions[t]) impressions[t] = Math.round(clicks[t] * (t > end ? 34.6 : 36.5 + Math.sin(t * 0.9) * 1.4));
  return { clicks, impressions };
}

interface Dataset { terms: Term[]; clicks: Int32Array[]; impressions: Int32Array[]; position: Float64Array[]; today: string; now: Date }

function build(siteUrl: string, now: Date): Dataset {
  const property = PROPERTIES.find((p) => p.siteUrl === siteUrl)!;
  const share = property.share, scaled = (n: number) => Math.round(n * share);
  const goal: Goal = {
    share, clicks: [scaled(TOTALS.now.clicks), scaled(TOTALS.before.clicks)], impressions: [scaled(TOTALS.now.impressions), scaled(TOTALS.before.impressions)],
    position: share === 1 ? [TOTALS.now.position, TOTALS.before.position] : property.host.startsWith("shop.") ? [12.6, 13.4] : [17.8, 18.6],
  };
  const days = dailyTotals(share, now), end = DAYS - 1 - WINDOW_END_BACK;
  const terms = share === 1 ? exampleTerms() : smallTerms(property.host, goal);
  // Earlier totals for queries are scaled so they and the rare ones add up to the property's.
  const roomBefore = Math.round(goal.impressions[1] * 0.945), seenBefore = terms.filter((t) => t.starts === undefined);
  const fitted = spread(Math.max(0, roomBefore - total(seenBefore.map((t) => Math.max(1, t.clicks[1])))), seenBefore.map((t) => t.impressions[1]));
  seenBefore.forEach((t, i) => { t.impressions[1] = fitted[i] + Math.max(1, t.clicks[1]); });

  const named = terms.length, live = pagesOf(property.host).filter((p) => p.reason === "live" || p.reason === "extra");
  const newPages = new Set(Object.keys(NEW_PAGE_RARE).map((p) => `https://example.com${p}`));
  for (const p of live) {
    const url = urlOf(p), rare = share === 1 ? NEW_PAGE_RARE[p.path] : undefined;
    terms.push({ q: null, page: url, clicks: [rare?.[0] ?? 0, 0], impressions: [rare?.[1] ?? 0, 0], position: [0, 0], starts: rare?.[2] });
  }
  const pull = new Map<string, number>();
  for (const t of terms.slice(0, named)) pull.set(t.page, (pull.get(t.page) ?? 0) + t.impressions[0]);

  const make = () => terms.map(() => new Int32Array(DAYS));
  const clicks = make(), impressions = make(), position = terms.map(() => new Float64Array(DAYS));
  const order = terms.slice(0, named).map((_, i) => i).sort((a, b) => terms[b].clicks[0] - terms[a].clicks[0] || terms[b].impressions[0] - terms[a].impressions[0] || a - b);

  for (let w = -1; w < WINDOWS; w += 1) {
    const from = w < 0 ? end + 1 : end - SPAN * (w + 1) + 1, n = w < 0 ? WINDOW_END_BACK : SPAN;
    const dayClicks = days.clicks.slice(from, from + n), daySeen = days.impressions.slice(from, from + n);
    const sumClicks = total(dayClicks), sumSeen = total(daySeen);
    const side = w === 1 ? 1 : 0;
    // Each query's clicks and impressions in this stretch of days.
    let wantClicks: number[], wantSeen: number[], at: number[];
    if (w === 0 || w === 1) {
      wantClicks = terms.slice(0, named).map((t) => t.clicks[side]);
      wantSeen = terms.slice(0, named).map((t) => t.impressions[side]);
      at = terms.slice(0, named).map((t) => t.position[side]);
    } else if (w < 0) {
      wantSeen = spread(Math.round(sumSeen * 0.94), terms.slice(0, named).map((t) => t.impressions[0]));
      wantClicks = spread(Math.round(sumClicks * 0.91), terms.slice(0, named).map((t) => t.clicks[0] + 0.02), wantSeen);
      at = terms.slice(0, named).map((t) => t.position[0]);
    } else {
      // Further back, each query drifts its own way, and some weren't there yet.
      const past = terms.slice(0, named).map((t) => {
        const key = `${t.seed ?? t.q} ${t.page}`, born = seeded(`born ${key}`) < 0.14 && !t.fixed ? 2 + Math.floor(seeded(`when ${key}`) * 14) : Infinity;
        const drift = Math.exp((seeded(`drift ${key}`) - 0.5) * 0.11 * (w - 1)) * (0.88 + seeded(`${w} ${key}`) * 0.24);
        return t.starts !== undefined || w >= born ? 0 : drift;
      });
      wantSeen = spread(Math.round(sumSeen * 0.945), terms.slice(0, named).map((t, i) => t.impressions[1] * past[i]));
      wantClicks = spread(Math.round(sumClicks * 0.93), terms.slice(0, named).map((t, i) => t.clicks[1] * past[i]), wantSeen);
      at = terms.slice(0, named).map((t) => Math.max(1, Math.round((t.position[1] + (seeded(`pos ${t.seed ?? t.q}`) * 0.34 - 0.06) * (w - 1) + (seeded(`${w} pos ${t.seed ?? t.q}`) - 0.5) * 0.6) * 10) / 10));
    }

    const leftClicks = dayClicks.slice(), leftSeen = daySeen.slice();
    for (const starting of [true, false]) {
      for (const i of order) {
        const t = terms[i], first = w === 0 ? (t.starts ?? 0) : 0;
        if ((first > 0) !== starting) continue;
        const r = random(`${siteUrl} ${t.seed ?? t.q} ${t.page} ${w}`), small = wantSeen[i] < 60;
        const slope = w === 0 && t.clicks[1] > 20 ? Math.max(-0.5, Math.min(0.5, (t.clicks[0] - t.clicks[1]) / t.clicks[0])) : 0;
        const pullOf = (left: number[]) => left.map((v, d) => (d < first ? 0 : v * (1 + slope * (d / n - 0.5)) * (first ? 0.4 + (d - first) / n : 1) * (small ? 0.2 + r() * 1.8 : 0.93 + r() * 0.14)));
        const seen = spread(wantSeen[i], pullOf(leftSeen), leftSeen);
        let got = spread(wantClicks[i], pullOf(leftClicks).map((v, d) => (small ? v * seen[d] : v)), seen.map((s, d) => Math.min(s, leftClicks[d])));
        let missing = wantClicks[i] - total(got);
        // No room on the days it was seen: move some of its impressions to a day that has room.
        for (let d = first; d < n && missing > 0; d += 1) {
          while (missing > 0 && leftClicks[d] > got[d] && leftSeen[d] > seen[d]) {
            const donor = seen.findIndex((s, k) => s > got[k] && k !== d);
            if (donor >= 0) seen[donor] -= 1;
            seen[d] += 1; got[d] += 1; missing -= 1;
          }
        }
        // Positions move a little each day, and still average out to the period's own.
        const wobble = seen.map(() => (r() - 0.5) * Math.min(1.6, at[i] * 0.12)), seenSum = total(seen);
        const mean = seenSum ? seen.reduce((s, v, d) => s + v * wobble[d], 0) / seenSum : 0;
        const safe = seen.every((_, d) => at[i] + wobble[d] - mean >= 1);
        for (let d = 0; d < n; d += 1) {
          clicks[i][from + d] = got[d]; impressions[i][from + d] = seen[d];
          position[i][from + d] = seen[d] ? at[i] + (safe ? wobble[d] - mean : 0) : 0;
          leftClicks[d] -= got[d]; leftSeen[d] -= seen[d];
        }
      }
    }

    // Whatever is left over each day belongs to the rare searches. The new pages' own share comes first.
    const rare = terms.map((_, i) => i).slice(named);
    for (const i of rare) {
      const t = terms[i];
      if (w !== 0 || t.starts === undefined) continue;
      const open = (left: number[]) => left.map((v, d) => (d < t.starts! ? 0 : v));
      const seen = spread(t.impressions[0], open(leftSeen), open(leftSeen)), got = spread(t.clicks[0], open(leftClicks), seen.map((s, d) => Math.min(s, open(leftClicks)[d])));
      for (let d = 0; d < n; d += 1) { clicks[i][from + d] = got[d]; impressions[i][from + d] = seen[d]; leftClicks[d] -= got[d]; leftSeen[d] -= seen[d]; }
    }
    const others = rare.filter((i) => !newPages.has(terms[i].page) && (w <= 1 || seeded(`rare ${terms[i].page}`) > 0.02 * w));
    for (let d = 0; d < n; d += 1) {
      const weight = others.map((i) => ((pull.get(terms[i].page) ?? 0) + 60) * (0.5 + seeded(`${terms[i].page} ${from + d - DAYS}`)));
      const seen = spread(leftSeen[d], weight), got = spread(leftClicks[d], seen, seen);
      others.forEach((i, k) => { clicks[i][from + d] = got[k]; impressions[i][from + d] = seen[k]; });
    }
    // The rare searches sit wherever they must for the whole property to average the position it should.
    let weighted = 0, rareSeen = 0;
    for (let i = 0; i < named; i += 1) for (let d = from; d < from + n; d += 1) weighted += impressions[i][d] * position[i][d];
    for (const i of rare) for (let d = from; d < from + n; d += 1) rareSeen += impressions[i][d];
    const target = w <= 0 ? goal.position[0] : w === 1 ? goal.position[1] : goal.position[1] + Math.min(1.6, (w - 1) * 0.12);
    const rareAt = rareSeen ? (target * sumSeen - weighted) / rareSeen : 0;
    for (const i of rare) for (let d = from; d < from + n; d += 1) if (impressions[i][d]) position[i][d] = Math.max(1, rareAt);
  }
  return { terms, clicks, impressions, position, today: iso(now), now };
}

const built = new Map<string, Dataset>();
function dataset(siteUrl: string, now: Date): Dataset {
  let d = built.get(siteUrl);
  if (!d || d.today !== iso(now)) built.set(siteUrl, (d = build(siteUrl, now)));
  return d;
}

/* ── answering a query ───────────────────────────────────────────────────── */

export interface SearchRequest {
  startDate?: string; endDate?: string; dimensions?: string[]; type?: string; searchType?: string; dataState?: string;
  rowLimit?: number; startRow?: number; aggregationType?: string;
  dimensionFilterGroups?: { groupType?: string; filters?: { dimension?: string; operator?: string; expression?: string }[] }[];
}
export interface SearchRow { keys?: string[]; clicks: number; impressions: number; ctr: number; position: number }
export interface SearchAnswer { rows?: SearchRow[]; responseAggregationType: string; metadata?: Record<string, string> }
/** A request Google would turn down. google.ts answers it with this status and message. */
export class SearchError extends Error { constructor(readonly status: number, message: string) { super(message); } }

/** [name, clicks, impressions, position], adding up to the whole property's numbers. */
type Part = [key: string, clicks: number, impressions: number, position: number];
const COUNTRIES: Part[] = [["usa", 8912, 289400, 13.6], ["gbr", 2486, 84200, 13.9], ["can", 1874, 61300, 13.1], ["aus", 1392, 47900, 14], ["deu", 868, 36800, 16.2], ["nzl", 642, 19600, 12.2], ["irl", 498, 15900, 12.8], ["nld", 437, 17200, 15.6], ["swe", 356, 14100, 15.9], ["zaf", 335, 17400, 16.9], ["ind", 331, 28700, 19.8], ["nor", 289, 10400, 14.7]];
const DEVICES: Part[] = [["MOBILE", 10684, 398600, 13.6], ["DESKTOP", 6999, 213400, 15.3], ["TABLET", 737, 30900, 14.3]];
const APPEARANCE: Part[] = [["PRODUCT_SNIPPETS", 1942, 58300, 9.8], ["REVIEW_SNIPPET", 1318, 34900, 7.4], ["VIDEO", 486, 21700, 11.2], ["TRANSLATED_RESULT", 74, 3100, 15]];
/** The other search types, next to web search: [share of clicks, share of impressions, position against web's]. */
const TYPES: Record<string, [number, number, number]> = { web: [1, 1, 1], image: [0.043, 0.31, 1.9], video: [0.011, 0.052, 1.4], news: [0.004, 0.012, 1.2], discover: [0.092, 0.22, 0], googlenews: [0.006, 0.015, 0] };
const DIMENSIONS = new Set(["query", "page", "country", "device", "date", "searchappearance", "hour"]);

/** When each hour is busy, in Pacific time, like Search Console reports it. */
const HOURS = [9, 7, 6, 5, 5, 8, 14, 22, 28, 32, 34, 34, 33, 32, 32, 33, 36, 41, 46, 48, 44, 35, 24, 14];
/** Google publishes hours this long after they end, and the three before that are still filling up. */
const HOUR_LAG = 2, HOURS_FILLING = 3;

type Cell = { keys: string[]; clicks: number; impressions: number; weighted: number };

function matcher(operator: string, expression: string): (value: string) => boolean {
  const want = expression.toLowerCase();
  switch (operator.toLowerCase()) {
    case "equals": return (v) => v === expression || v.toLowerCase() === want;
    case "notequals": return (v) => v.toLowerCase() !== want;
    case "contains": return (v) => v.toLowerCase().includes(want);
    case "notcontains": return (v) => !v.toLowerCase().includes(want);
    case "includingregex": case "excludingregex": {
      const flags = /^\(\?i\)/.test(expression) ? "iu" : "u";
      let re: RegExp;
      try { re = new RegExp(expression.replace(/^\(\?[ims]+\)/, "").replace(/\\Q|\\E/g, ""), flags); } catch {
        try { re = new RegExp(expression.replace(/^\(\?[ims]+\)/, ""), flags.replace("u", "")); } catch { throw new SearchError(400, "Invalid regular expression in a dimension filter."); }
      }
      return operator.toLowerCase() === "includingregex" ? (v) => re.test(v) : (v) => !re.test(v);
    }
    default: throw new SearchError(400, `Invalid value at 'dimension_filter_groups[0].filters[0].operator': "${operator}"`);
  }
}

/** Splits each row by country or device, keeping its totals. */
function splitBy(rows: Cell[], parts: Part[], at: number): Cell[] {
  const whole = total(parts.map((p) => p[2])), middle = parts.reduce((s, p) => s + p[2] * p[3], 0) / whole;
  return rows.flatMap((row) => {
    // Only a single query or page leans towards some countries: the property as a whole never does.
    const lean = (k: string) => (row.keys.some((x) => x.includes(" ") || x.startsWith("http")) ? 0.75 + seeded(`${row.keys.join(" ")} ${k}`) * 0.5 : 1);
    const seen = spread(row.impressions, parts.map((p) => p[2] * lean(p[0])));
    const got = spread(row.clicks, parts.map((p) => p[1] * lean(p[0])), seen);
    const average = row.impressions ? row.weighted / row.impressions : 0;
    const raw = parts.map((p, i) => (seen[i] ? Math.max(1, (average * p[3]) / middle) * seen[i] : 0)), fit = total(raw) ? row.weighted / total(raw) : 1;
    return parts.map((p, i): Cell => ({ keys: [...row.keys.slice(0, at), p[0], ...row.keys.slice(at)], clicks: got[i], impressions: seen[i], weighted: raw[i] * fit }));
  }).filter((r) => r.impressions > 0);
}

function merge(rows: Cell[], drop: number): Cell[] {
  const out = new Map<string, Cell>();
  for (const r of rows) {
    const keys = r.keys.filter((_, i) => i !== drop), id = keys.join("\u0000"), was = out.get(id);
    if (was) { was.clicks += r.clicks; was.impressions += r.impressions; was.weighted += r.weighted; } else out.set(id, { ...r, keys });
  }
  return [...out.values()];
}

const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && iso(new Date(`${s}T00:00:00Z`)) === s;

export function searchAnalytics(siteUrl: string, req: SearchRequest, now = new Date()): SearchAnswer {
  const dims = (req.dimensions ?? []).map((d) => String(d));
  const names = dims.map((d) => d.toLowerCase().replace(/_/g, ""));
  if (!isDate(req.startDate) || !isDate(req.endDate)) throw new SearchError(400, `Invalid value at 'start_date' or 'end_date': dates must be YYYY-MM-DD.`);
  if (req.startDate > req.endDate) throw new SearchError(400, "'endDate' must be on or after 'startDate'.");
  names.forEach((d, i) => { if (!DIMENSIONS.has(d)) throw new SearchError(400, `Invalid value at 'dimensions[${i}]': "${dims[i]}"`); });
  if (new Set(names).size !== names.length) throw new SearchError(400, "Dimensions must not repeat.");
  const limit = req.rowLimit ?? 1000, skip = req.startRow ?? 0;
  if (!(Number.isInteger(limit) && limit >= 1 && limit <= 25000)) throw new SearchError(400, "'rowLimit' must be between 1 and 25000.");
  if (!(Number.isInteger(skip) && skip >= 0)) throw new SearchError(400, "'startRow' must not be negative.");
  const type = String(req.type ?? req.searchType ?? "web").toLowerCase().replace(/_/g, ""), kind = TYPES[type];
  if (!kind) throw new SearchError(400, `Invalid value at 'type': "${req.type}"`);
  const state = String(req.dataState ?? "final").toLowerCase();
  if (!["final", "all", "hourly_all"].includes(state)) throw new SearchError(400, `Invalid value at 'data_state': "${req.dataState}"`);
  const hourly = names.includes("hour");
  if (hourly && state !== "hourly_all") throw new SearchError(400, "The HOUR dimension needs dataState HOURLY_ALL.");
  if (names.includes("searchappearance") && names.length > 1) throw new SearchError(400, "searchAppearance can't be grouped with another dimension.");

  const filters = (req.dimensionFilterGroups ?? []).flatMap((g) => g.filters ?? []).map((f) => ({ on: String(f.dimension ?? "").toLowerCase().replace(/_/g, ""), test: matcher(f.operator ?? "equals", String(f.expression ?? "")) }));
  if ((type === "discover" || type === "googlenews") && (names.includes("query") || filters.some((f) => f.on === "query"))) throw new SearchError(400, "The query dimension isn't available for this search type.");
  for (const f of filters) if (!["query", "page", "country", "device", "searchappearance"].includes(f.on)) throw new SearchError(400, `Can't filter by "${f.on}".`);

  const by = names.includes("page") || filters.some((f) => f.on === "page") ? "byPage" : "byProperty";
  const finish = (rows: Cell[], metadata?: Record<string, string>): SearchAnswer => {
    if (!names.length) rows = rows.filter((r) => r.impressions > 0);
    // Dates and hours come oldest first. Everything else comes with the most clicks first.
    if (hourly || names[0] === "date") rows.sort((a, b) => (a.keys[0] < b.keys[0] ? -1 : a.keys[0] > b.keys[0] ? 1 : b.clicks - a.clicks));
    else rows.sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions || (a.keys.join() < b.keys.join() ? -1 : 1));
    const page = rows.slice(skip, skip + limit).map((r): SearchRow => ({
      ...(names.length ? { keys: r.keys } : {}), clicks: r.clicks, impressions: r.impressions, ctr: r.impressions ? r.clicks / r.impressions : 0,
      position: r.impressions && kind[2] ? Math.round((r.weighted / r.impressions) * 1e6) / 1e6 : 0,
    }));
    return { ...(page.length ? { rows: page } : {}), responseAggregationType: by, ...(metadata ? { metadata } : {}) };
  };

  const data = dataset(siteUrl, now);
  const first = DAYS - 1 - KEEPS, last = DAYS - 1 - (state === "final" ? 2 : state === "all" ? 1 : 0);
  const indexOf = (date: string) => DAYS - 1 - Math.round((Date.parse(iso(now)) - Date.parse(date)) / 86_400_000);
  const from = Math.max(first, indexOf(req.startDate)), to = Math.min(last, indexOf(req.endDate));

  const onQuery = filters.filter((f) => f.on === "query"), onPage = filters.filter((f) => f.on === "page");
  const chosen: number[] = [];
  data.terms.forEach((t, i) => {
    if (t.q === null && (onQuery.length || names.includes("query"))) return;
    if (onQuery.some((f) => !f.test(t.q!)) || onPage.some((f) => !f.test(t.page))) return;
    chosen.push(i);
  });

  // 1. Add up the days, grouped by whichever of query, page and date were asked for.
  const groupBy = names.filter((d) => d === "query" || d === "page" || d === "date"), perDay = groupBy.includes("date") || hourly;
  const groups = new Map<string, Cell>();
  for (const i of chosen) {
    const t = data.terms[i], clicks = data.clicks[i], seen = data.impressions[i], at = data.position[i];
    let sum: Cell | null = null;
    for (let d = from; d <= to; d += 1) {
      if (!seen[d]) continue;
      if (perDay || !sum) {
        const date = perDay ? iso(day(DAYS - 1 - d, now)) : "";
        const keys = (hourly ? ["date"] : groupBy).map((g) => (g === "query" ? t.q! : g === "page" ? t.page : date));
        const id = keys.join("\u0000");
        sum = groups.get(id) ?? null;
        if (!sum) groups.set(id, (sum = { keys, clicks: 0, impressions: 0, weighted: 0 }));
      }
      sum.clicks += clicks[d]; sum.impressions += seen[d]; sum.weighted += seen[d] * at[d];
    }
  }
  let rows = [...groups.values()];

  // 2. Another search type is a share of web search, split so its rows still add up.
  if (type !== "web") {
    const sum = (k: "clicks" | "impressions") => total(rows.map((r) => r[k]));
    const seen = spread(Math.round(sum("impressions") * kind[1]), rows.map((r) => r.impressions)), got = spread(Math.round(sum("clicks") * kind[0]), rows.map((r) => r.clicks), seen);
    rows = rows.map((r, i): Cell => ({ keys: r.keys, clicks: got[i], impressions: seen[i], weighted: r.impressions ? (r.weighted / r.impressions) * kind[2] * seen[i] : 0 })).filter((r) => r.impressions > 0);
  }

  // 3. Hours share out each day.
  if (hourly) return finishHours(rows, req.startDate, req.endDate, now, finish);

  // 4. Countries and devices. One that's only a filter goes first, so whatever is grouped by afterwards adds up to it.
  const have: string[] = [...groupBy], splits: Record<string, Part[]> = { country: COUNTRIES, device: DEVICES };
  for (const name of Object.keys(splits).sort((a, b) => Number(names.includes(a)) - Number(names.includes(b)))) {
    const mine = filters.filter((f) => f.on === name), grouped = names.includes(name);
    if (!grouped && !mine.length) continue;
    const at = grouped ? names.slice(0, names.indexOf(name)).filter((d) => have.includes(d)).length : have.length;
    rows = splitBy(rows, splits[name], at).filter((r) => mine.every((f) => f.test(r.keys[at])));
    if (grouped) have.splice(at, 0, name); else rows = merge(rows, at);
  }

  // 5. Search appearance isn't a split: each kind of result covers only some of the impressions.
  const looks = filters.filter((f) => f.on === "searchappearance");
  if (names[0] === "searchappearance" || looks.length) {
    const parts = APPEARANCE.filter((p) => looks.every((f) => f.test(p[0])));
    const of = (r: Cell, p: Part): Cell => {
      const seen = Math.round((r.impressions * p[2]) / TOTALS.now.impressions);
      return { keys: names[0] === "searchappearance" ? [p[0]] : r.keys, clicks: Math.min(seen, Math.round((r.clicks * p[1]) / TOTALS.now.clicks)), impressions: seen, weighted: seen * (r.impressions ? ((r.weighted / r.impressions) * p[3]) / TOTALS.now.position : 0) };
    };
    const found = rows.flatMap((r) => parts.map((p) => of(r, p))).filter((r) => r.impressions > 0);
    rows = names[0] === "searchappearance" ? found : merge(found.map((r) => ({ ...r, keys: [...r.keys, ""] })), found[0]?.keys.length ?? 0);
  }

  const lastAsked = indexOf(req.endDate), incomplete = state === "all" && lastAsked >= DAYS - 2 && to >= DAYS - 2;
  return finish(rows, incomplete ? { firstIncompleteDate: iso(day(1, now)) } : undefined);
}

/** A time in Pacific time, as Search Console writes its hours: "2026-11-30T13:00:00-08:00". */
export function pacificHour(at: Date): { key: string; date: string; hour: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", timeZoneName: "longOffset" }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const date = `${get("year")}-${get("month")}-${get("day")}`, offset = get("timeZoneName").replace("GMT", "") || "+00:00";
  return { key: `${date}T${get("hour")}:00:00${offset}`, date, hour: Number(get("hour")) };
}

function finishHours(days: Cell[], start: string, end: string, now: Date, finish: (rows: Cell[], metadata?: Record<string, string>) => SearchAnswer): SearchAnswer {
  const HOUR = 3_600_000, byDate = new Map(days.map((r) => [r.keys[0], r]));
  const newest = Math.floor(now.getTime() / HOUR) * HOUR - HOUR_LAG * HOUR, oldest = newest - 10 * 24 * HOUR;
  // Every hour of the Pacific days asked for, so days with 23 or 25 hours come out right.
  const hours = new Map<string, { at: number; key: string; hour: number }[]>();
  for (let at = Date.parse(`${start}T00:00:00Z`); at < Date.parse(`${end}T00:00:00Z`) + 48 * HOUR; at += HOUR) {
    const p = pacificHour(new Date(at));
    if (p.date < start || p.date > end) continue;
    const list = hours.get(p.date) ?? [];
    list.push({ at, key: p.key, hour: p.hour });
    hours.set(p.date, list);
  }
  const rows: Cell[] = [];
  let firstIncomplete = "";
  for (const [date, list] of hours) {
    const row = byDate.get(date);
    if (!row) continue;
    const weight = list.map((h) => HOURS[h.hour] * (0.92 + seeded(`hour ${h.key}`) * 0.16));
    const seen = spread(row.impressions, weight.map((w) => w * 1.02 + 3)), got = spread(row.clicks, weight, seen);
    list.forEach((h, i) => {
      if (h.at > newest || h.at < oldest) return;
      const age = Math.round((newest - h.at) / HOUR), filling = age < HOURS_FILLING;
      const part = filling ? [0.18, 0.43, 0.71][age] : 1;
      if (filling && (!firstIncomplete || h.key < firstIncomplete)) firstIncomplete = h.key;
      const impressions = Math.round(seen[i] * part);
      if (impressions) rows.push({ keys: [h.key], clicks: Math.min(impressions, Math.round(got[i] * part)), impressions, weighted: impressions * (row.weighted / row.impressions + (seeded(`at ${h.key}`) - 0.5) * 1.2) });
    });
  }
  return finish(rows, firstIncomplete ? { firstIncompleteHour: firstIncomplete } : undefined);
}

