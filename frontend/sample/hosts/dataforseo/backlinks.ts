/** DataForSEO Backlinks. The links, sites, anchors and pages are all built from one list, so they add up. */
import { OTHER_SITES, PAGES, day, iso, sampleNow, seeded } from "../../world";
import { SITE_TOPICS } from "../ai/topics";
import { listProblem, missing, nothingFound, ok, page, str, strings, type Payload, type Task } from "./envelope";
import { ago } from "./drift";
import { inGoogle } from "./rankings";
import { competitorsOf, hostOf, isOwn, nameOf, rankOf, siteSize, type SiteSize } from "./sites";

type Item = Record<string, unknown>;
const COUNTRIES = ["US", "GB", "CA", "DE", "AU", "FR", "NL", "IN"], PLATFORMS = ["blogs", "cms", "news", "message-boards", "organization", "ecommerce"];
const PLACES = ["article", "article", "article", "section", "main", "aside", "footer", "header"];
const cost = (rows: number): number => 0.02 + 0.00003 * rows;
const pickOne = <T,>(all: readonly T[], seed: string): T => all[Math.floor(seeded(seed) * all.length)];

/** Names for linking sites beyond the ones in world.ts: alpinejournal.example and so on. */
const A = "alpine ridge forest river valley summit wild north coast meadow canyon pine lake stone cloud birch harbor granite meridian lantern amber cedar copper dawn ember fern glacier hazel island juniper kestrel maple moss oak otter pebble prairie quiet raven sage silver spruce tidal upland willow winter yarrow autumn bramble cinder".split(" ");
const B = "journal notes walks weekend club diary outdoors trips paths blog magazine routes family adventure school weekly guides gear maps camp hikes travel stories reviews advice tips society shop base house studio corner post planner explorer wanderer rambler nomad collective co-op field trek escape life hub network guide forum daily review".split(" ");
const linkers = (target: string): string[] => [...OTHER_SITES, ...competitorsOf(target).filter((d) => !isOwn(d)), ...A.flatMap((a) => B.map((b) => `${a}${b}.example`))].filter((d, i, all) => all.indexOf(d) === i && d !== hostOf(target));

/** `start` and `end` are how many days before today its links appeared and were lost. They never change. */
interface Linker { domain: string; rank: number; links: number; spam: number; start: number; end: number | null; first: string; isNew: boolean; lost: string | null; nofollow: number; country: string; platform: string; broken: number }
const cache = new Map<string, Linker[]>();

/** Lost links are reported for this many days. */
const SHOWN = 82;
const dateOf = (back: number): string => iso(day(back, new Date()));

/** The sites linking to a target on the day this request is about, and those that stopped not long before. */
function sitesLinkingTo(target: string, n = ago()): Linker[] {
  return everyLinker(target).filter((s) => s.start >= n && (s.end === null || s.end - n <= SHOWN)).map((s) => {
    const lost = s.end !== null && s.end >= n;
    return { ...s, lost: lost ? dateOf(s.end!) : null, isNew: !lost && s.start - n < 27 };
  });
}

/** A site's links and authority on that day. Today's are exact, and earlier ones are counted from its links. */
function sizeOn(target: string, n = ago()): SiteSize {
  const size = siteSize(target);
  if (!n) return size;
  const live = sitesLinkingTo(target, n).filter((s) => !s.lost), domains = live.length;
  return { ...size, rank: rankOf(target, n), domains, mainDomains: Math.round((size.mainDomains * domains) / Math.max(1, size.domains)), backlinks: live.reduce((sum, s) => sum + s.links, 0) };
}

/** Every site that links to a target or ever did. The links that remain today add up to its total. */
function everyLinker(target: string): Linker[] {
  const host = hostOf(target), key = `${host}|${dateOf(0)}`, known = cache.get(key);
  if (known) return known;
  const size = siteSize(host), names = linkers(host), live = Math.min(size.domains, names.length), gone = Math.min(names.length - live, Math.round(size.domains * 0.05) + 1), older = Math.min(names.length - live - gone, gone * 4);
  // The world's own sites link often. The rest are picked by the target, so each site has different links.
  const chosen = names.map((domain, i) => ({ domain, order: (i < 25 ? 0 : 0.35) + seeded(`links|${domain}|${host}`) })).sort((a, b) => a.order - b.order).slice(0, live + gone + older).map((x) => x.domain);
  const weights = chosen.map((d) => 0.2 + seeded(`weight|${d}|${host}`) ** 4 * 12), all = weights.slice(0, live).reduce((a, b) => a + b, 0);
  const out = chosen.map((domain, i): Linker => {
    const r = (name: string) => seeded(`${name}|${domain}|${host}`), links = i < live ? Math.max(1, Math.round((weights[i] / all) * size.backlinks)) : 1 + Math.floor(r("were") * 3), age = Math.round(r("age") ** 1.4 * 1800);
    // A few stopped recently, and the rest during the year before that.
    const end = i < live ? null : i < live + gone ? Math.round(r("lost-on") * 80) + 2 : SHOWN + 1 + Math.round(r("lost-on") * 320), start = end === null ? age + 3 : Math.max(age + 120, end + 30);
    const spam = r("spam") < 0.07 ? 32 + Math.round(r("bad") * 45) : Math.round(r("low") * 18);
    return { domain, rank: siteSize(domain).rank, links, spam, start, end, first: dateOf(start), isNew: false, lost: null, nofollow: Math.round(links * (r("nofollow") < 0.2 ? 0.85 : 0.08)), country: pickOne(COUNTRIES, `country|${domain}`), platform: pickOne(PLATFORMS, `platform|${domain}`), broken: r("broken") < 0.05 ? 1 : 0 };
  }).sort((a, b) => b.rank - a.rank);
  // Rounding can leave the total a little off. The sites with the most links make up the difference.
  let left = size.backlinks - out.reduce((n, x) => n + (x.end === null ? x.links : 0), 0);
  for (const s of [...out].filter((x) => x.end === null).sort((a, b) => b.links - a.links)) { if (!left) break; const move = Math.max(1 - s.links, Math.sign(left) * Math.min(Math.abs(left), 4)); s.links += move; left -= move; }
  if (cache.size > 60) cache.clear();
  cache.set(key, out);
  return out;
}

const pagesOf = (target: string): { url: string; title: string }[] => {
  const host = hostOf(target);
  if (isOwn(host)) return (host === "example.com" ? PAGES.filter((p) => inGoogle(host, p.path)) : [{ path: "/", title: nameOf(host) }]).map((p) => ({ url: `https://${host}${p.path}`, title: p.title }));
  return [{ url: `https://${host}/`, title: nameOf(host) }, ...SITE_TOPICS.slice(0, 7).map((t) => ({ url: `https://${host}/guides/${t.id}`, title: t.title }))];
};

const linkCache = new Map<string, Item[]>();
/** Every link to a site, or to one page when the target is a page. */
function linksTo(target: string): Item[] {
  const host = hostOf(target), isPage = /^https?:\/\/[^/]+\/./.test(target), key = `${host}|${iso(day(0))}`;
  const all = linkCache.get(key) ?? allLinks(host);
  if (linkCache.size > 12) linkCache.clear();
  linkCache.set(key, all);
  return isPage ? all.filter((x) => String(x.url_to).replace(/\/$/, "") === target.replace(/[?#].*$/, "").replace(/\/$/, "")) : all;
}

function allLinks(host: string): Item[] {
  const pages = pagesOf(host), out: Item[] = [];
  for (const s of sitesLinkingTo(host)) {
    for (let i = 0; i < s.links; i += 1) {
      const key = `${s.domain}|${host}|${i}`, p = pickOne(pages, `to|${key}`), r = (n: string) => seeded(`${n}|${key}`);
      const topic = pickOne(SITE_TOPICS, `about|${key}`), anchor = anchorFor(host, p, key), place = pickOne(PLACES, `place|${key}`);
      const broken = s.broken > i;
      out.push({
        type: "backlink", domain_from: s.domain, url_from: `https://${s.domain}/${topic.id}${i ? `-${i + 1}` : ""}`, url_from_https: true, domain_to: host, url_to: broken ? `https://${host}/old-page` : p.url, url_to_https: true, tld_from: "example",
        is_new: s.isNew, is_lost: !!s.lost, backlink_spam_score: s.spam, rank: Math.max(1, Math.round(s.rank * (0.25 + r("rank") * 0.6))), page_from_rank: Math.round(s.rank * 0.4 * r("page")), domain_from_rank: s.rank,
        domain_from_platform_type: [s.platform], domain_from_is_ip: false, domain_from_ip: null, domain_from_country: s.country, page_from_external_links: 4 + Math.round(r("external") * 30), page_from_internal_links: 20 + Math.round(r("internal") * 80),
        page_from_size: 48000, page_from_encoding: "utf-8", page_from_language: "en", page_from_title: topic.title, page_from_status_code: 200, first_seen: `${s.first} 07:20:00 +00:00`, prev_seen: `${latest(s.first, iso(day(30)))} 07:20:00 +00:00`, last_seen: `${s.lost ?? latest(s.first, iso(day(2)))} 07:20:00 +00:00`,
        item_type: r("image") < 0.08 ? "image" : "anchor", attributes: i < s.nofollow ? ["nofollow"] : null, dofollow: !(i < s.nofollow), original: true, alt: null, image_url: null, anchor,
        text_pre: "If you want to know more, read ", text_post: " before your next trip.", semantic_location: place, links_count: 1, group_count: 0, is_broken: broken, url_to_status_code: broken ? 404 : 200, url_to_spam_score: null, url_to_redirect_target: null, ranked_keywords_info: null, is_indirect_link: false, indirect_link_path: null,
      });
    }
  }
  return out;
}

/** The later of two dates, so a link is never last seen before it was first seen. */
const latest = (a: string, b: string): string => (a > b ? a : b);

function anchorFor(host: string, p: { url: string; title: string }, key: string): string {
  const r = seeded(`anchor|${key}`);
  if (r < 0.34) return nameOf(host);
  if (r < 0.5) return host;
  if (r < 0.84) return p.title.toLowerCase();
  return r < 0.93 ? "this guide" : "read more";
}

/** The first day of each month, up to the month this request is about. */
const byDate = (count: number, from = 0): Date[] => Array.from({ length: count }, (_, i) => { const now = sampleNow(); return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (count - 1 - i) - from, 1)); });
/** How many days before today a date was. */
const daysBack = (d: Date): number => Math.round((day(0, new Date()).getTime() - d.getTime()) / 86_400_000);
const tally = (all: Linker[], get: (s: Linker) => string): Record<string, number> => all.reduce<Record<string, number>>((m, s) => { m[get(s)] = (m[get(s)] ?? 0) + s.links; return m; }, {});

function summary(target: string): Item {
  const host = hostOf(target), size = sizeOn(host), sites = sitesLinkingTo(host).filter((x) => !x.lost), r = (n: string) => seeded(`${n}|${host}`);
  const nofollow = sites.reduce((n, s) => n + s.nofollow, 0), pages = Math.round(size.backlinks * 0.86);
  const places: Record<string, number> = { article: 0.52, section: 0.14, main: 0.12, footer: 0.1, aside: 0.08, header: 0.04 };
  return {
    target, first_seen: `${size.firstSeen} 00:00:00 +00:00`, lost_date: null, rank: size.rank, backlinks: size.backlinks, backlinks_spam_score: size.spam, crawled_pages: 1400 + Math.round(r("crawled") * 3000),
    info: { server: "sample-server", cms: null, platform_type: ["blogs"], ip_address: "203.0.113.10", country: "US", is_ip: false, target_spam_score: size.spam },
    internal_links_count: 12800, external_links_count: 900 + Math.round(r("external") * 2400), broken_backlinks: sites.reduce((n, s) => n + s.broken, 0), broken_pages: 3 + Math.round(r("broken") * 9),
    referring_domains: size.domains, referring_domains_nofollow: Math.round(size.domains * 0.19), referring_main_domains: size.mainDomains, referring_main_domains_nofollow: Math.round(size.mainDomains * 0.18),
    referring_ips: Math.round(size.domains * 0.82), referring_subnets: Math.round(size.domains * 0.71), referring_pages: pages, referring_pages_nofollow: Math.round(nofollow * 0.86),
    referring_links_tld: { example: size.backlinks }, referring_links_types: { anchor: size.backlinks - Math.round(size.backlinks * 0.11), image: Math.round(size.backlinks * 0.08), redirect: Math.round(size.backlinks * 0.02), canonical: Math.round(size.backlinks * 0.01) },
    referring_links_attributes: { nofollow: Math.round(nofollow * 0.86), ugc: Math.round(nofollow * 0.1), sponsored: Math.round(nofollow * 0.05), noopener: Math.round(size.backlinks * 0.3) },
    referring_links_platform_types: tally(sites, (s) => s.platform), referring_links_countries: tally(sites, (s) => s.country),
    referring_links_semantic_locations: Object.fromEntries(Object.entries(places).map(([k, v]) => [k, Math.round(size.backlinks * v)])),
  };
}

const domainItem = (s: Linker): Item => ({
  type: "backlinks_referring_domain", domain: s.domain, rank: s.rank, backlinks: s.links, first_seen: `${s.first} 07:20:00 +00:00`, lost_date: s.lost ? `${s.lost} 07:20:00 +00:00` : null, backlinks_spam_score: s.spam,
  broken_backlinks: s.broken, broken_pages: s.broken ? 1 : 0, referring_domains: 1, referring_main_domains: 1, referring_pages: Math.max(1, Math.round(s.links * 0.86)), referring_ips: 1, referring_subnets: 1,
  referring_links_tld: { example: s.links }, referring_links_types: { anchor: s.links }, referring_links_attributes: s.nofollow ? { nofollow: s.nofollow } : null, referring_links_platform_types: { [s.platform]: s.links }, referring_links_countries: { [s.country]: s.links },
});

const list = (data: Payload, target: string, items: Item[]): Task => {
  const problem = listProblem(data);
  if (problem) return problem;
  const p = page(items, data);
  if (!p.total) return nothingFound(0.02);
  return ok([{ target, total_count: p.total, items_count: p.items.length, items: p.items }], cost(p.items.length));
};

export function backlinks(what: string, data: Payload): Task | undefined {
  const raw = str(data.target), target = /^https?:\/\//i.test(raw) ? raw : hostOf(raw), host = hostOf(raw);
  const targets = strings(data.targets);

  if (what.startsWith("bulk_")) {
    if (!targets.length || targets.length > 1000) return missing("targets");
    const fields: Record<string, (d: string) => Item> = {
      bulk_ranks: (d) => ({ rank: rankOf(d) }), bulk_spam_score: (d) => ({ spam_score: siteSize(d).spam }), bulk_backlinks: (d) => ({ backlinks: sizeOn(d).backlinks }),
      bulk_referring_domains: (d) => { const s = sizeOn(d); return { referring_domains: s.domains, referring_domains_nofollow: Math.round(s.domains * 0.19), referring_main_domains: s.mainDomains }; },
      bulk_new_lost_backlinks: (d) => { const s = sitesLinkingTo(d); return { new_backlinks: s.filter((x) => x.isNew).reduce((n, x) => n + x.links, 0), lost_backlinks: s.filter((x) => x.lost).reduce((n, x) => n + x.links, 0) }; },
      bulk_new_lost_referring_domains: (d) => { const s = sitesLinkingTo(d); return { new_referring_domains: s.filter((x) => x.isNew).length, lost_referring_domains: s.filter((x) => x.lost).length, new_referring_main_domains: s.filter((x) => x.isNew).length, lost_referring_main_domains: s.filter((x) => x.lost).length }; },
    };
    const get = fields[what];
    return get ? ok([{ items_count: targets.length, items: targets.map((t) => ({ target: t, ...get(t) })) }], cost(targets.length)) : undefined;
  }

  if (what === "domain_intersection" || what === "page_intersection") {
    const map = (data.targets ?? {}) as Record<string, string>, keys = Object.keys(map);
    if (!keys.length || keys.length > 20) return missing("targets");
    const leaveOut = new Set(strings(data.exclude_targets).flatMap((t) => sitesLinkingTo(t).filter((s) => !s.lost).map((s) => s.domain)));
    const problem = listProblem(data);
    if (problem) return problem;
    const found = new Map<string, Record<string, Linker>>();
    for (const k of keys) for (const s of sitesLinkingTo(map[k])) if (!s.lost && !leaveOut.has(s.domain)) found.set(s.domain, { ...found.get(s.domain), [k]: s });
    // Like the real service, this starts with the sites that link to the most targets.
    const rows = [...found.values()].sort((a, b) => Object.keys(b).length - Object.keys(a).length || Object.values(b)[0].rank - Object.values(a)[0].rank);
    const offset = Number(data.offset) || 0, shown = rows.slice(offset, offset + (Number(data.limit) || 100));
    if (!shown.length) return nothingFound(0.02);
    const firstLink = new Map(what === "page_intersection" ? keys.map((k) => [k, new Map(linksTo(map[k]).map((l) => [String(l.domain_from), l] as const).reverse())] as const) : []);
    const items = shown.map((row) => {
      const entries = Object.entries(row), count = { intersections_count: entries.length };
      if (what === "domain_intersection") return { domain_intersection: Object.fromEntries(entries.map(([k, s]) => [k, { ...domainItem(s), target: s.domain }])), summary: count };
      // One page that links to each of them.
      const from = `https://${entries[0][1].domain}/guides`;
      return { url_from: from, page_intersection: Object.fromEntries(entries.map(([k, s]) => [k, [{ ...firstLink.get(k)?.get(s.domain), url_from: from }]])), summary: count };
    });
    return ok([{ targets: map, total_count: rows.length, items_count: items.length, items }], cost(items.length));
  }

  if (!host) return missing("target");
  switch (what) {
    case "summary": return ok([summary(target)], cost(1));
    case "timeseries_summary": case "history": {
      // Counted from the links that were live at the end of each month, so a month never changes later.
      const now = summary(host), months = byDate(13);
      const items = months.map((d, i) => {
        const then = i === 12 ? sizeOn(host) : sizeOn(host, daysBack(months[i + 1]) + 1), n = (k: string) => Math.round((now[k] as number) * (k === "backlinks" || k === "referring_pages" ? then.backlinks / Number(now.backlinks) : then.domains / Number(now.referring_domains)));
        return { type: "backlinks_timeseries_summary", date: `${iso(d)} 00:00:00 +00:00`, rank: then.rank, backlinks: then.backlinks, backlinks_nofollow: Math.round(n("backlinks") * 0.18), referring_pages: n("referring_pages"), referring_domains: n("referring_domains"), referring_domains_nofollow: n("referring_domains_nofollow"), referring_main_domains: n("referring_main_domains"), referring_ips: n("referring_ips"), referring_subnets: n("referring_subnets") };
      });
      return ok([{ target, date_from: items[0].date, date_to: items[12].date, group_range: "month", items_count: items.length, items }], cost(items.length));
    }
    case "timeseries_new_lost_summary": {
      const all = everyLinker(host), sites = sitesLinkingTo(host), months = byDate(13), sum = (s: Linker[]) => s.reduce((n, x) => n + x.links, 0);
      const items = months.map((d, i) => {
        // The last one is what's new and lost now. The others are what started or ended during that month.
        const first = daysBack(d), last = i === 12 ? 0 : daysBack(months[i + 1]) + 1, during = (n: number | null) => n !== null && n <= first && n >= last;
        const fresh = i === 12 ? sites.filter((s) => s.isNew) : all.filter((s) => during(s.start)), gone = i === 12 ? sites.filter((s) => s.lost) : all.filter((s) => during(s.end));
        return { type: "backlinks_timeseries_new_lost_summary", date: `${iso(d)} 00:00:00 +00:00`, new_backlinks: sum(fresh), lost_backlinks: sum(gone), new_referring_domains: fresh.length, lost_referring_domains: gone.length, new_referring_main_domains: fresh.length, lost_referring_main_domains: gone.length };
      });
      return ok([{ target, date_from: items[0].date, date_to: items[12].date, group_range: "month", items_count: items.length, items }], cost(items.length));
    }
    case "backlinks": {
      const status = str(data.backlinks_status_type) || "live";
      const all = linksTo(target).filter((l) => (status === "lost" ? l.is_lost : status === "all" || !l.is_lost));
      return list(data, target, all);
    }
    case "referring_domains": return list(data, target, sitesLinkingTo(host).filter((s) => !s.lost || str(data.backlinks_status_type) === "lost").map(domainItem));
    case "anchors": {
      const groups = new Map<string, Item[]>();
      for (const l of linksTo(target)) if (!l.is_lost) groups.set(String(l.anchor), [...(groups.get(String(l.anchor)) ?? []), l]);
      const row = (anchor: string, links: Item[]): Item => {
        const domains = new Set(links.map((l) => l.domain_from)), no = new Set(links.filter((l) => !l.dofollow).map((l) => l.domain_from));
        return { type: "backlinks_anchor", anchor, rank: Math.max(...links.map((l) => Number(l.rank))), backlinks: links.length, first_seen: links[0].first_seen, lost_date: null, backlinks_spam_score: Math.round(links.reduce((n, l) => n + Number(l.backlink_spam_score), 0) / links.length), broken_backlinks: links.filter((l) => l.is_broken).length, referring_domains: domains.size, referring_domains_nofollow: no.size, referring_main_domains: domains.size, referring_pages: links.length };
      };
      return list(data, target, [...groups].map(([a, l]) => row(a, l)));
    }
    case "domain_pages": {
      const links = linksTo(host).filter((l) => !l.is_lost);
      return list(data, target, pagesOf(host).map((p) => {
        const mine = links.filter((l) => l.url_to === p.url), domains = new Set(mine.map((l) => l.domain_from)).size;
        return { type: "backlinks_domain_page", page: p.url, main_domain: host, domain: host, status_code: 200, location: null, size: 52000, fetch_time: `${iso(day(4))} 09:10:00 +00:00`, meta: { title: p.title, words_count: 700 + Math.round(seeded(`words|${p.url}`) * 1500), internal_links_count: 24 + Math.round(seeded(`in|${p.url}`) * 60), external_links_count: 3 + Math.round(seeded(`out|${p.url}`) * 14) }, page_summary: { rank: Math.round(siteSize(host).rank * (0.4 + seeded(`rank|${p.url}`) * 0.4)), backlinks: mine.length, backlinks_spam_score: Math.round(seeded(`spam|${p.url}`) * 14), referring_domains: domains, referring_main_domains: domains, broken_backlinks: 0 } };
      }));
    }
    case "referring_networks": {
      const groups = new Map<string, Linker[]>();
      // These are private addresses (10.x.x.x), which can't belong to a website.
      for (const s of sitesLinkingTo(host).filter((x) => !x.lost)) {
        const net = `10.${Math.floor(seeded(`net|${s.domain}`) * 8)}.${Math.floor(seeded(`subnet|${s.domain}`) ** 1.6 * 70)}`, key = str(data.network_address_type) === "ip" ? `${net}.${1 + Math.floor(seeded(`ip|${s.domain}`) * 250)}` : `${net}.0`;
        groups.set(key, [...(groups.get(key) ?? []), s]);
      }
      return list(data, target, [...groups].map(([network, s]) => ({ type: "backlinks_referring_network", network_address: network, rank: Math.max(...s.map((x) => x.rank)), backlinks: s.reduce((n, x) => n + x.links, 0), first_seen: `${s[0].first} 07:20:00 +00:00`, lost_date: null, backlinks_spam_score: Math.round(s.reduce((n, x) => n + x.spam, 0) / s.length), broken_backlinks: s.reduce((n, x) => n + x.broken, 0), referring_domains: s.length, referring_main_domains: s.length, referring_links_tld: { example: s.length }, referring_links_platform_types: tally(s, (x) => x.platform), referring_links_countries: tally(s, (x) => x.country) })));
    }
    case "competitors": {
      const live = (d: string) => sitesLinkingTo(d).filter((s) => !s.lost), mine = new Set(live(host).map((s) => s.domain));
      return list(data, host, [host, ...competitorsOf(host)].map((d) => ({ type: "backlinks_competitors", target: d, rank: rankOf(d), intersections: d === host ? mine.size : live(d).filter((s) => mine.has(s.domain)).length, backlinks: sizeOn(d).backlinks, referring_domains: sizeOn(d).domains, spam_score: siteSize(d).spam })).filter((i) => i.intersections > 0));
    }
    default: return undefined;
  }
}
