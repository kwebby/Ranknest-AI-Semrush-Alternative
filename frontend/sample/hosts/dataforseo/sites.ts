/**
 * The sample sites: their names, pages, rankings and size. Search results, keyword gaps, domain numbers, AI
 * answers and backlinks all use these functions, so they always agree. example.com's come from Search Console.
 */
import { siteName } from "../../site";
import { COMPETITORS, OTHER_SITES, day, sampleNow, seeded } from "../../world";
import { SITE_TOPICS, capitalise, isOutdoors, topicFor } from "../ai/topics";
import { keywordFacts, marketSize, normal, siteKeywords, type Market, type SiteKeyword } from "./keywords";
import { grownSince, today, wave } from "./drift";
import { everRanked, inGoogle, ownRanks, pageTitle } from "./rankings";

export const OWN = "example.com";
export const OWN_NAME = siteName(OWN);

/** "https://www.Example.com/x" → "example.com" */
export const hostOf = (value: string): string => String(value ?? "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/?#].*$/, "").replace(/^www\./, "").replace(/:\d+$/, "");
export const isOwn = (domain: string): boolean => { const d = hostOf(domain); return d === OWN || d.endsWith(`.${OWN}`); };

/** A site's name, the same as on its own pages. */
export const nameOf = (domain: string): string => siteName(hostOf(domain));

/** The topics a site writes about most, so shoe sites rank for shoes. */
const FOCUS: Record<string, string[]> = {
  "trailreview.example": ["trail-shoes", "boots-vs-runners", "backpack"], "runlab.example": ["trail-shoes", "base-layer"], "peakgear.example": ["down-synthetic", "winter-tent", "backpack"],
  "campnotes.example": ["stove", "waterproof-tent", "sleeping-bag", "winter-tent"], "hillrunner.example": ["trail-shoes", "day-hike"], "shoefit.example": ["trail-shoes"], "shoedoctor.example": ["trail-shoes", "boots-vs-runners"],
  "footguide.example": ["boots-vs-runners", "trail-shoes"], "tentforum.example": ["waterproof-tent", "winter-tent"], "stovetalk.example": ["stove"], "packlight.example": ["backpack"], "dayhikers.example": ["day-hike"], "runnersguild.example": ["trail-shoes"],
};
const STRENGTH: Record<string, number> = { "trailreview.example": 0.95, "runlab.example": 0.82, "peakgear.example": 0.8, "campnotes.example": 0.74, "hillrunner.example": 0.6 };
const strengthOf = (d: string): number => STRENGTH[d] ?? 0.2 + seeded(`strength|${d}`) * 0.3;

/** Whether a site has a page for a keyword at all. Gaps come from here. */
const covers = (domain: string, keyword: string, topic: string): boolean => {
  const base = STRENGTH[domain] !== undefined ? 0.42 + STRENGTH[domain] * 0.42 : 0.5;
  return seeded(`covers|${domain}|${keyword}`) < (FOCUS[domain]?.includes(topic) ? Math.min(0.97, base + 0.2) : base);
};

/** Searches for the user's own brand. Other sites don't rank for these. */
const branded = (keyword: string): boolean => /^example\b|example(\.com| outdoors?)/.test(keyword);

/** example.com's position in Search Console, or null when it isn't in the top 100. */
export const ownPosition = (raw: string): number | null => {
  const k = normal(raw);
  return ownRanks().get(k)?.position ?? (/^example(\.com| outdoors?)$/.test(k) ? 1 : null);
};

/** example.com's page for a keyword: the one that ranks, or its guide on the subject if Google has it. */
export function ownPage(keyword: string): string | null {
  const ranked = ownRanks().get(normal(keyword)), page = topicFor(keyword).page;
  return ranked?.url ?? (page && inGoogle(OWN, page) ? `https://${OWN}${page}` : null);
}

/** Sites for subjects that aren't about the outdoors, named after the subject: crm-guide.example and so on. */
function inventedSites(keyword: string): string[] {
  const word = topicFor(keyword).name.replace(/^(how to|best|the|a|an)\s+/, "").split(/\s+/).filter((w) => w.length > 2 && /^[a-z0-9]+$/.test(w)).slice(0, 2).join("-").slice(0, 24) || "topic";
  return ["guide", "reviews", "hub", "journal", "lab", "notes", "weekly", "advice", "school", "forum", "insider", "academy", "compare", "daily", "tips", "experts", "club", "basics"].map((end) => `${word}-${end}.example`);
}

export interface Result { position: number; domain: string; site: string; url: string; title: string; description: string }

const slug = (text: string): string => normal(text).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 70) || "guide";

/** The sample site a search or question is about, such as "is Trail Review any good". */
export const siteAskedAbout = (text: string): string | null => (/example(\.com| outdoors)/i.test(text) ? OWN : (COMPETITORS.find((d) => text.toLowerCase().includes(d) || text.toLowerCase().includes(nameOf(d).toLowerCase())) ?? null));

export function pageFor(domain: string, keyword: string): { url: string; title: string } {
  const topic = topicFor(keyword), year = sampleNow().getUTCFullYear();
  if (isOwn(domain)) {
    const host = hostOf(domain), url = host === OWN ? (ownPage(keyword) ?? `https://${OWN}/`) : (ownRanks(host).get(normal(keyword))?.url ?? `https://${host}/`);
    return { url, title: pageTitle(host, new URL(url).pathname) ?? topic.title };
  }
  const r = seeded(`title|${domain}|${keyword}`), forum = /forum|talk|club|guild/.test(domain), about = siteAskedAbout(keyword);
  // Each site has its own style of title, so results next to each other don't repeat one.
  const at = ([...COMPETITORS, ...OTHER_SITES] as string[]).indexOf(domain), style = (at < 0 ? Math.floor(seeded(`site|${domain}`) * 60) : at) + Math.floor(seeded(`titles|${keyword}`) * 60);
  const pick = (titles: string[]) => titles[style % titles.length];
  if (about) {
    const n = nameOf(about);
    return { url: `https://${domain}/${forum ? "threads" : "reviews"}/${slug(n)}`, title: forum ? pick([`Has anyone used ${n}?`, `${n}: what our members say`, `Is ${n} any good?`]) : pick([`${n} review: what to know`, `${n}: pros and cons`, `Is ${n} worth it?`, `We tried ${n}`, `${n}: a closer look`, `${n}: our honest review`, `${n} and similar sites compared`]) };
  }
  const name = topic.name, subject = capitalise(name), guide = topic.kind === "guide" && !/^(what|how) /.test(name);
  const title = forum
    ? pick([`${capitalise(keyword)}: what our members say`, `${capitalise(keyword)}: share your tips`, `${capitalise(keyword)}: your questions answered`])
    : topic.kind === "vs" ? pick([`${subject}: the differences explained`, `${subject}: our verdict for ${year}`, `${subject}: which should you choose?`, `${subject}: pros and cons`, `${subject}, tested side by side`, `${subject}: a simple comparison`, `${subject}: what matters most`, `${subject}: what we'd choose`])
      : guide ? pick([`The best ${name} of ${year}, tested`, `${subject}: how to choose in ${year}`, `${subject}: our full guide`, `${subject} for beginners`, `What to look for in ${name}`, `${subject}: our favourites this year`, `${subject} compared`, `${subject}: questions answered`, `${subject} on a budget`, `${subject}: what we learned`, `How we test ${name}`])
        : pick([`${subject}: a simple guide`, `${subject}, with photos`, `${subject}: tips that work`, `${subject}, explained`, `${subject}: a beginner's guide`, `${subject}: mistakes to avoid`, `${subject}: what worked for us`, `${subject}: a quick checklist`, `${subject}: common questions`]);
  return { url: `https://${domain}/${forum ? "threads" : r < 0.5 ? "guides" : "reviews"}/${slug(keyword)}`, title };
}

const snippet = (domain: string, keyword: string): string => {
  const topic = topicFor(keyword), s = topic.sections[Math.floor(seeded(`snippet|${domain}|${keyword}`) * topic.sections.length)];
  return `${s.text[0]} ${s.text[1] ?? ""}`.trim().slice(0, 170);
};

const orders = new Map<string, string[]>();
/** The sites ranking for a keyword on a day, best first, without example.com. */
function othersFor(keyword: string, on = today()): string[] {
  const k = normal(keyword), key = `${on}|${k}`, known = orders.get(key);
  if (known) return known;
  const topic = topicFor(k).id;
  const pool = isOutdoors(k) || everRanked(k) || SITE_TOPICS.some((t) => t.id === topic) ? [...COMPETITORS, ...OTHER_SITES].filter((d) => (branded(k) ? !(COMPETITORS as readonly string[]).includes(d) : true) && covers(d, k, topic)) : inventedSites(k);
  const list = pool.map((d) => ({ d, // Strong sites do better overall, but no site wins everything.
  score: strengthOf(d) * 0.45 + (FOCUS[d]?.includes(topic) ? 0.2 : 0) + seeded(`rank|${d}|${k}`)
    // Each page moves a little from day to day, and each site has better and worse months.
    + wave(`page|${d}|${k}`, on, 11) * 0.07 + wave(`form|${d}`, on, 40) * 0.09 })).sort((a, b) => b.score - a.score).map((x) => x.d);
  if (orders.size > 16000) orders.clear();
  orders.set(key, list);
  return list;
}

/** The organic results for a keyword, up to `depth`. example.com is exactly where ownPosition says. */
export function resultsFor(keyword: string, depth = 20): Result[] {
  const k = normal(keyword), own = ownPosition(k), out: Result[] = [];
  const others = othersFor(k);
  for (let position = 1; position <= depth; position += 1) {
    const nth = position - 1 - (own !== null && own < position ? 1 : 0);
    const isOwnRow = position === own, again = nth >= others.length;
    if (!isOwnRow && nth >= others.length * 4) break;
    const domain = isOwnRow ? OWN : others[nth % others.length];
    // Sites come round again with another of their pages, so deep result pages stay full.
    const page = pageFor(domain, k), round = again && !isOwnRow ? Math.floor(nth / others.length) : 0;
    out.push({
      position, domain, site: nameOf(domain), title: round ? `${page.title} (part ${round + 1})` : page.title,
      url: round ? `${page.url}-part-${round + 1}` : page.url, description: snippet(domain, k),
    });
  }
  return out;
}

/** A site's position for a keyword on a day, or null when it isn't in the top 100. */
export function positionOf(domain: string, keyword: string, on = today()): number | null {
  const d = hostOf(domain), own = on === today() ? ownPosition(keyword) : (ownRanks().get(normal(keyword))?.before ?? null);
  if (isOwn(d)) return d === OWN ? own : (ownRanks(d).get(normal(keyword))?.position ?? null);
  if (branded(normal(keyword))) return null;
  const at = othersFor(keyword, on).indexOf(d);
  if (at >= 0) return own !== null && own <= at + 1 ? at + 2 : at + 1;
  if (STRENGTH[d] !== undefined || (OTHER_SITES as readonly string[]).includes(d)) return null;
  // Any other site someone types in: it ranks for some of the same keywords, lower down.
  return seeded(`typed|${d}|${normal(keyword)}`) < 0.3 ? Math.max(8, Math.min(98, Math.round(12 + seeded(`typed-at|${d}|${normal(keyword)}`) * 80 + wave(`typed|${d}|${normal(keyword)}`, on, 11) * 4))) : null;
}

/** The share of searchers who click a position, similar to example.com's own clicks in Search Console. */
export const clickShare = (position: number): number => 0.55 * (position <= 10 ? [0.28, 0.15, 0.1, 0.07, 0.052, 0.04, 0.031, 0.025, 0.02, 0.017][position - 1] : position <= 20 ? 0.008 : 0.002);

export interface Ranked extends SiteKeyword { position: number; before: number | null; isNew: boolean; isUp: boolean; isDown: boolean; url: string; title: string; volume: number; etv: number; cost: number }
const rankedCache = new Map<string, Ranked[]>();

/** Every keyword a site or page ranks for, the most visited first. For the user's sites, this is their Search Console data. */
export function rankedKeywords(domainOrUrl: string, market: Market): Ranked[] {
  const isPage = /^https?:\/\/[^/]+\/[^?#\s]/.test(domainOrUrl), host = hostOf(domainOrUrl), clean = (u: string) => u.replace(/[?#].*$/, "").replace(/\/$/, "");
  const want = isPage ? clean(domainOrUrl) : "", key = `${want || host}|${market.location}|${market.language}|${day(0).toISOString().slice(0, 10)}`;
  const known = rankedCache.get(key);
  if (known) return known;
  const list: Ranked[] = [];
  const add = (k: SiteKeyword, position: number, before: number | null, url: string, title: string, visits: number | null) => {
    const facts = keywordFacts(k.keyword, market), etv = Math.round((visits ?? facts.volume * clickShare(position)) * 100) / 100;
    list.push({ ...k, position, before, isNew: before === null, isUp: before !== null && before > position, isDown: before !== null && before < position, url, title, volume: facts.volume, etv, cost: Math.round(etv * facts.cpc * 100) / 100 });
  };
  if (isOwn(host)) {
    const size = market.location === "United States" ? 1 : marketSize(market.location);
    for (const r of ownRanks(host).values()) {
      const at = isPage ? r.pages.find((p) => clean(p.url) === want) : { url: r.url, position: r.position, clicks: r.clicks };
      if (at) add({ keyword: r.query, page: new URL(at.url).pathname, topic: topicFor(r.query).id }, at.position, r.before, at.url, pageTitle(host, new URL(at.url).pathname) ?? "", ((at.clicks * 30) / 28) * size);
    }
  } else {
    for (const k of siteKeywords()) {
      const position = positionOf(host, k.keyword);
      if (position === null) continue;
      const page = pageFor(host, k.keyword), r = seeded(`change|${host}|${k.keyword}`);
      if (isPage && clean(page.url) !== want) continue;
      // Compared with where it ranked 30 days earlier. A few pages are new.
      add(k, position, r < 0.06 ? null : positionOf(host, k.keyword, today() - 30), page.url, page.title, null);
    }
  }
  list.sort((a, b) => b.etv - a.etv || a.position - b.position);
  if (rankedCache.size > 300) rankedCache.clear();
  rankedCache.set(key, list);
  return list;
}

export interface SiteSize { rank: number; backlinks: number; domains: number; mainDomains: number; spam: number; firstSeen: string }
const SIZES: Record<string, SiteSize> = {
  "example.com": { rank: 412, backlinks: 2340, domains: 612, mainDomains: 574, spam: 6, firstSeen: "2019-03-11" },
  "trailreview.example": { rank: 584, backlinks: 9860, domains: 2310, mainDomains: 2164, spam: 5, firstSeen: "2016-05-02" },
  "runlab.example": { rank: 503, backlinks: 6120, domains: 1480, mainDomains: 1392, spam: 8, firstSeen: "2017-09-18" },
  "peakgear.example": { rank: 471, backlinks: 4730, domains: 1120, mainDomains: 1047, spam: 11, firstSeen: "2017-02-27" },
  "campnotes.example": { rank: 438, backlinks: 3610, domains: 890, mainDomains: 836, spam: 7, firstSeen: "2018-06-14" },
  "hillrunner.example": { rank: 365, backlinks: 1690, domains: 430, mainDomains: 405, spam: 9, firstSeen: "2020-01-22" },
};
/** A site's authority on the day this request is about. It's exact today. backlinks.ts works out its links. */
export const rankOf = (domain: string, n?: number): number => Math.max(1, Math.round(siteSize(domain).rank * grownSince(`rank|${hostOf(domain)}`, 0.012, 0.006, n)));
/** A site's backlink numbers today. Any site can be looked up. */
export function siteSize(domain: string): SiteSize {
  const d = hostOf(domain), known = SIZES[d];
  if (known) return known;
  const r = (name: string) => seeded(`size|${name}|${d}`), domains = Math.round(25 + r("domains") ** 2 * 700);
  return {
    rank: Math.round(90 + (Math.log10(domains) - 1.3) * 170 + r("rank") * 60), domains, mainDomains: Math.round(domains * 0.93),
    backlinks: Math.round(domains * (2 + r("links") * 4)), spam: Math.round(r("spam") * 24), firstSeen: `20${17 + Math.floor(r("year") * 6)}-0${1 + Math.floor(r("month") * 9)}-1${Math.floor(r("day") * 9)}`,
  };
}

/** The sites that compete with one: world.ts's, and example.com when someone looks at another site. */
export const competitorsOf = (domain: string): string[] => [...(isOwn(domain) ? [] : [OWN]), ...COMPETITORS, ...OTHER_SITES.slice(0, 8)].filter((d) => d !== hostOf(domain));
