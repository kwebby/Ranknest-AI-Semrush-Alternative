/** DataForSEO Labs: keyword ideas, rankings, competitors and domain history. */
import { rankHistoryPrice } from "@/lib/dataforseo/prices";
import { sampleNow, seeded } from "../../world";
import { listProblem, missing, nothingFound, num, ok, page, str, strings, type Payload, type Task } from "./envelope";
import { answerFor, citesDomain } from "./answers";
import { drifting } from "./drift";
import { isQuestion, keywordFacts, normal, pastMonths, relatedTo, roundVolume, siteKeywords, suggestionsFor, type Market } from "./keywords";
import { isLocalSite, localCompetitors, localFacts, localRanked, localSuggestions } from "./local-labs";
import { byDomain, type Biz } from "./local-world";
import { locationCode } from "./places";
import { competitorsOf, hostOf, isOwn, pageFor, positionOf, rankedKeywords, type Ranked } from "./sites";

type Item = Record<string, unknown>;
const sum = (list: Ranked[], get: (r: Ranked) => number): number => list.reduce((n, r) => n + get(r), 0);
const cents = (n: number): number => Math.round(n * 100) / 100;
const cost = (rows: number): number => 0.012 + 0.00012 * rows;

const monthly = (keyword: string, market: Market) => keywordFacts(keyword, market).monthly.map((m) => ({ ...m }));

/** A keyword with everything Labs knows about it. */
export function keywordData(keyword: string, market: Market, se = "google"): Item {
  const f = keywordFacts(keyword, market);
  return {
    se_type: se, keyword: f.keyword, location_code: locationCode(market.location), language_code: market.language,
    keyword_info: { se_type: se, last_updated_time: `${f.monthly[0].year}-${String(f.monthly[0].month).padStart(2, "0")}-28 03:12:40 +00:00`, competition: f.competition, competition_level: f.level, cpc: f.cpc, search_volume: f.volume, low_top_of_page_bid: cents(f.cpc * 0.6), high_top_of_page_bid: cents(f.cpc * 1.9), categories: null, monthly_searches: monthly(keyword, market), search_volume_trend: f.trend },
    keyword_properties: { se_type: se, core_keyword: null, synonym_clustering_algorithm: "text_processing", keyword_difficulty: f.difficulty, detected_language: market.language, is_another_language: false, words_count: f.words },
    serp_info: { se_type: se, check_url: `https://www.google.com/search?q=${encodeURIComponent(f.keyword)}`, serp_item_types: f.features, se_results_count: f.volume * 900, last_updated_time: null },
    avg_backlinks_info: { se_type: se, backlinks: Math.round(f.difficulty * 4.2), dofollow: Math.round(f.difficulty * 3), referring_pages: Math.round(f.difficulty * 3.4), referring_domains: Math.round(f.difficulty * 1.3), rank: Math.round(f.difficulty * 5.5) },
    search_intent_info: { se_type: se, main_intent: f.intent, foreign_intent: null, last_updated_time: null },
  };
}

function metrics(list: Ranked[], lost = 0): Item {
  const count = (from: number, to: number) => list.filter((r) => r.position >= from && r.position <= to).length;
  return {
    pos_1: count(1, 1), pos_2_3: count(2, 3), pos_4_10: count(4, 10), pos_11_20: count(11, 20), pos_21_30: count(21, 30), pos_31_40: count(31, 40), pos_41_50: count(41, 50),
    pos_51_60: count(51, 60), pos_61_70: count(61, 70), pos_71_80: count(71, 80), pos_81_90: count(81, 90), pos_91_100: count(91, 100),
    etv: cents(sum(list, (r) => r.etv)), count: list.length, estimated_paid_traffic_cost: cents(sum(list, (r) => r.cost)),
    is_new: list.filter((r) => r.isNew).length, is_up: list.filter((r) => r.isUp).length, is_down: list.filter((r) => r.isDown).length, is_lost: lost,
  };
}
const none = (): Item => metrics([]);

/** Adverts. Only the sites in the sample world buy a few. */
const paid = (domain: string): Item => {
  const buys = isOwn(domain) || seeded(`paid|${domain}`) < 0.4, count = buys ? 4 + Math.floor(seeded(`paid-count|${domain}`) * 22) : 0;
  return { ...none(), count, etv: count * 21, pos_1: Math.round(count * 0.4), pos_2_3: count - Math.round(count * 0.4), estimated_paid_traffic_cost: cents(count * 31.4) };
};

/** Keywords a site used to rank for and no longer does. */
export function lostKeywords(domain: string): { keyword: string; page: string; was: number }[] {
  return siteKeywords().filter((k) => positionOf(domain, k.keyword) === null && drifting(`lost|${hostOf(domain)}|${k.keyword}`, 0.15, 20) < 0.22)
    .map((k) => ({ keyword: k.keyword, page: pageFor(domain, k.keyword).url, was: 8 + Math.floor(seeded(`lost-at|${hostOf(domain)}|${k.keyword}`) * 60) }));
}

const serpItem = (domain: string, r: { position: number; before: number | null; url: string; title: string; etv: number; cost: number; isNew: boolean; isUp: boolean; isDown: boolean }, type = "organic"): Item => ({
  se_type: "google", type, rank_group: r.position, rank_absolute: r.position + 1, position: "left", domain: hostOf(domain), title: r.title, url: r.url, description: null, breadcrumb: null, is_featured_snippet: false,
  etv: r.etv, estimated_paid_traffic_cost: r.cost, rank_changes: { previous_rank_absolute: r.before === null ? null : r.before + 1, is_new: r.isNew, is_up: r.isUp, is_down: r.isDown },
});

const rankedItem = (domain: string, r: Ranked, market: Market, type = "organic"): Item => {
  const f = keywordFacts(r.keyword, market);
  return { se_type: "google", keyword_data: keywordData(r.keyword, market), ranked_serp_element: { se_type: "google", serp_item: serpItem(domain, r, type), check_url: `https://www.google.com/search?q=${encodeURIComponent(r.keyword)}`, serp_item_types: f.features, se_results_count: f.volume * 900, keyword_difficulty: f.difficulty, is_lost: false, last_updated_time: null, previous_updated_time: null } };
};

/** Domains and pages can be given with or without "https://". */
const targetOf = (v: unknown): string => { const t = str(v); return /^https?:\/\//i.test(t) ? t : hostOf(t); };
const list = (data: Payload, items: Item[], extra: Item = {}, fallback = 100): Task => {
  const problem = listProblem(data);
  if (problem) return problem;
  const p = page(items, data, fallback);
  if (!p.total) return nothingFound(0.012);
  return ok([{ se_type: "google", ...extra, location_code: locationCode(str(data.location_name) || "United States"), language_code: str(data.language_code) || "en", total_count: p.total, items_count: p.items.length, offset: p.offset, offset_token: null, items: p.items }], cost(p.items.length));
};

export function labs(path: string[], data: Payload, market: Market): Task | undefined {
  const [engine, what] = path, se = engine ?? "google";
  // The made-up local businesses' sites and local searches (./local-labs.ts). Anything else is answered below.
  const local = localBranch(what, data, market);
  if (local) return local;
  const keywords = strings(data.keywords).map(normal), keyword = normal(str(data.keyword)), target = targetOf(data.target);

  switch (what) {
    case "keyword_suggestions":
      if (!keyword) return missing("keyword");
      return list(data, suggestionsFor(keyword, market.language).slice(data.include_seed_keyword === false ? 1 : 0).map((k) => keywordData(k, market)), { seed_keyword: keyword, seed_keyword_data: null });
    case "keyword_ideas": {
      if (!keywords.length) return missing("keywords");
      if (keywords.length > 200) return missing("keywords");
      const all = new Set(keywords.flatMap((k) => [k, ...relatedTo(k, market.language)]));
      for (const k of keywords) for (const s of suggestionsFor(k, market.language)) if (isQuestion(s)) all.add(s);
      return list(data, [...all].map((k) => keywordData(k, market)), { seed_keywords: keywords });
    }
    case "related_keywords": {
      if (!keyword) return missing("keyword");
      const depth = Math.max(0, Math.min(4, num(data.depth, 1)));
      const all = [keyword, ...relatedTo(keyword, market.language)].slice(0, [1, 8, 72, 584, 4680][depth]);
      // Bing and Amazon see fewer searches than Google.
      const share = se === "bing" ? 0.09 : se === "amazon" ? 0.34 : 1;
      return list(data, all.map((k, i) => {
        const d = keywordData(k, market, se), info = d.keyword_info as Item;
        if (share < 1) {
          info.search_volume = Math.max(10, Math.round((info.search_volume as number) * share / 10) * 10);
          info.monthly_searches = (info.monthly_searches as { year: number; month: number; search_volume: number }[]).map((m) => ({ ...m, search_volume: Math.max(10, Math.round(m.search_volume * share / 10) * 10) }));
          if (se === "amazon") { info.cpc = null; info.competition = null; info.competition_level = null; }
        }
        return { se_type: se, keyword_data: d, depth: i === 0 ? 0 : 1 + Math.floor(Math.log(Math.max(1, i)) / Math.log(8)), related_keywords: all.filter((x) => x !== k).slice(i, i + 8) };
      }), { seed_keyword: keyword, seed_keyword_data: null });
    }
    case "bulk_keyword_difficulty":
      if (!keywords.length || keywords.length > 1000) return missing("keywords");
      return ok([{ se_type: "google", location_code: locationCode(market.location), language_code: market.language, total_count: keywords.length, items_count: keywords.length, items: keywords.map((k) => ({ se_type: "google", keyword: k, keyword_difficulty: keywordFacts(k, market).difficulty })) }], cost(keywords.length));
    case "search_intent":
      if (!keywords.length || keywords.length > 1000) return missing("keywords");
      return ok([{ language_code: market.language, items_count: keywords.length, items: keywords.map((k) => ({ keyword: k, keyword_intent: { label: keywordFacts(k).intent, probability: Math.round((0.68 + seeded(`probability|${k}`) * 0.3) * 100) / 100 }, secondary_keyword_intents: null })) }], 0.0012 + 0.00012 * keywords.length);
    case "domain_rank_overview": {
      if (!target) return missing("target");
      const ranked = rankedKeywords(target, market);
      return ok([{ se_type: "google", target, location_code: locationCode(market.location), language_code: market.language, total_count: 1, items_count: 1, items: [{ se_type: "google", location_code: locationCode(market.location), language_code: market.language, metrics: { organic: metrics(ranked, lostKeywords(target).length), paid: paid(target), featured_snippet: none(), local_pack: none() } }] }], cost(1));
    }
    case "historical_rank_overview": {
      if (!target) return missing("target");
      const now = metrics(rankedKeywords(target, market)), grown = 0.28 + seeded(`grown|${target}`) * 0.3, ads = paid(target);
      // Ends with this month's numbers, and gets smaller going back two years.
      const items = [{ year: sampleNow().getUTCFullYear(), month: sampleNow().getUTCMonth() + 1 }, ...pastMonths(23)].map((m, i) => {
        const size = i === 0 ? 1 : (1 - grown * (i / 23)) * (1 + 0.08 * Math.cos(((m.month - 7) / 12) * 2 * Math.PI) - 0.08 * Math.cos(((sampleNow().getUTCMonth() - 6) / 12) * 2 * Math.PI) + (seeded(`${target}|${m.year}-${m.month}`) - 0.5) * 0.04);
        const scale = (o: Item) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v !== "number" ? v : k === "etv" || k.startsWith("estimated") ? cents(v * size) : Math.round(v * size)]));
        return { se_type: "google", ...m, metrics: { organic: scale(now), paid: scale(ads) } };
      });
      return ok([{ se_type: "google", target, location_code: locationCode(market.location), language_code: market.language, items_count: items.length, items }], rankHistoryPrice(items.length));
    }
    case "ranked_keywords": {
      if (!target) return missing("target");
      if (str(data.historical_serp_mode) === "lost") {
        return list(data, lostKeywords(target).map((x) => {
          const item = rankedItem(target, { keyword: x.keyword, page: "", topic: "", position: x.was, before: x.was, isNew: false, isUp: false, isDown: true, url: x.page, title: pageFor(target, x.keyword).title, volume: 0, etv: 0, cost: 0 }, market);
          (item.ranked_serp_element as Item).is_lost = true;
          return item;
        }), { target });
      }
      const types = strings(data.item_types), ranked = rankedKeywords(target, market), rows: Item[] = [];
      if (!types.length || types.includes("organic")) rows.push(...ranked.map((r) => rankedItem(target, r, market)));
      if (types.includes("ai_overview_reference")) {
        for (const r of ranked) {
          if (!keywordFacts(r.keyword, market).features.includes("ai_overview")) continue;
          const answer = answerFor(r.keyword, "ai_overview", market.language), at = answer.sources.findIndex((s) => citesDomain([s], target));
          if (at >= 0) rows.push(rankedItem(target, { ...r, url: answer.sources[at].url, position: at + 1, etv: 0, cost: 0 }, market, "ai_overview_reference"));
        }
      }
      const result = list(data, rows, { target, metrics: { organic: metrics(ranked), paid: paid(target) } });
      return result;
    }
    case "relevant_pages": {
      if (!target) return missing("target");
      const byPage = new Map<string, Ranked[]>();
      for (const r of rankedKeywords(target, market)) byPage.set(r.url, [...(byPage.get(r.url) ?? []), r]);
      return list(data, [...byPage].map(([url, rows]) => ({ se_type: "google", page_address: url, metrics: { organic: metrics(rows), paid: none() } })), { target });
    }
    case "subdomains": {
      if (!target) return missing("target");
      const host = hostOf(target), names = isOwn(host) && host === "example.com" ? [host, "shop.example.com", "blog.example.com"] : [host];
      return list(data, names.map((subdomain) => ({ se_type: "google", subdomain, metrics: { organic: metrics(rankedKeywords(subdomain, market)), paid: paid(subdomain) } })), { target: host });
    }
    case "competitors_domain": {
      if (!target) return missing("target");
      const mine = new Map(rankedKeywords(target, market).map((r) => [r.keyword, r]));
      return list(data, [target, ...competitorsOf(target)].map((domain) => {
        const theirs = rankedKeywords(domain, market), both = theirs.filter((r) => mine.has(r.keyword));
        const average = both.length ? sum(both, (r) => r.position) / both.length : 0;
        return { se_type: "google", domain: hostOf(domain), avg_position: cents(average), sum_position: Math.round(average * both.length), intersections: both.length, full_domain_metrics: { organic: metrics(theirs), paid: paid(domain) }, metrics: { organic: metrics(both), paid: none() }, competitor_metrics: { organic: metrics(both.map((r) => mine.get(r.keyword)!)), paid: none() } };
      }).filter((i) => i.intersections > 0), { target: hostOf(target) }, 20);
    }
    case "bulk_traffic_estimation": {
      const targets = strings(data.targets);
      if (!targets.length || targets.length > 1000) return missing("targets");
      const types = strings(data.item_types);
      return ok([{ se_type: "google", location_code: locationCode(market.location), language_code: market.language, total_count: targets.length, items_count: targets.length, items: targets.map((t) => ({ se_type: "google", target: hostOf(t), metrics: { organic: metrics(rankedKeywords(t, market)), ...(!types.length || types.includes("paid") ? { paid: paid(hostOf(t)) } : {}) } })) }], cost(targets.length));
    }
    case "domain_intersection": {
      const first = targetOf(data.target1), second = targetOf(data.target2);
      if (!first) return missing("target1");
      if (!second) return missing("target2");
      const theirs = new Map(rankedKeywords(second, market).map((r) => [r.keyword, r])), shared = data.intersections !== false;
      const rows = rankedKeywords(first, market).filter((r) => theirs.has(r.keyword) === shared);
      return list(data, rows.map((r) => ({ se_type: "google", keyword_data: keywordData(r.keyword, market), first_domain_serp_element: serpItem(first, r), second_domain_serp_element: shared ? serpItem(second, theirs.get(r.keyword)!) : null })), { target1: hostOf(first), target2: hostOf(second), intersections: shared });
    }
    default: return undefined;
  }
}

/* ───────────────────────────── the local businesses' sites ───────────────────────────── */

/** A keyword's data, with the local numbers (./local-labs.ts) when it's a local search. */
function localKeyword(keyword: string, market: Market, near: Biz | null): Item {
  const item = keywordData(keyword, market), f = localFacts(keyword, market, near?.city ?? null, near ?? undefined);
  if (!f) return item;
  const info = item.keyword_info as Item, scale = f.volume / Math.max(1, Number(info.search_volume) || 1);
  Object.assign(info, {
    search_volume: f.volume, cpc: f.cpc, competition: f.competition, competition_level: f.level, low_top_of_page_bid: cents(f.cpc * 0.6), high_top_of_page_bid: cents(f.cpc * 1.9),
    monthly_searches: (info.monthly_searches as { year: number; month: number; search_volume: number }[]).map((m) => ({ ...m, search_volume: roundVolume(Math.max(10, m.search_volume * scale)) })),
  });
  (item.keyword_properties as Item).keyword_difficulty = f.difficulty;
  Object.assign(item.serp_info as Item, { serp_item_types: f.features, se_results_count: f.volume * 140 });
  (item.search_intent_info as Item).main_intent = f.intent;
  return item;
}

/** Labs for a local business's site, or a local search's suggestions. Undefined for anything else. */
function localBranch(what: string | undefined, data: Payload, market: Market): Task | undefined {
  const target = targetOf(data.target), first = targetOf(data.target1), second = targetOf(data.target2), seed = normal(str(data.keyword));
  const site = (t: string): Biz | null => (t && isLocalSite(t) ? (byDomain(hostOf(t)) ?? null) : null);
  const ranked = (t: string): Ranked[] => localRanked(t, market) ?? rankedKeywords(t, market);
  const withData = (item: Item, keyword: string, near: Biz | null): Item => {
    const kd = localKeyword(keyword, market, near), el = item.ranked_serp_element as Item | undefined;
    if (el) Object.assign(el, { keyword_difficulty: (kd.keyword_properties as Item).keyword_difficulty, serp_item_types: (kd.serp_info as Item).serp_item_types, se_results_count: (kd.serp_info as Item).se_results_count });
    return { ...item, keyword_data: kd };
  };
  switch (what) {
    case "ranked_keywords": {
      const b = site(target);
      if (!b) return undefined;
      const types = strings(data.item_types);
      // A local site has never lost a search here, and isn't cited in AI Overviews.
      const rows = str(data.historical_serp_mode) === "lost" || (types.length && !types.includes("organic")) ? [] : ranked(target);
      return list(data, rows.map((r) => withData(rankedItem(target, r, market), r.keyword, b)), { target, metrics: { organic: metrics(ranked(target)), paid: paid(target) } });
    }
    case "domain_intersection": {
      const a = site(first), c = site(second);
      if (!a && !c) return undefined;
      if (!first) return missing("target1");
      if (!second) return missing("target2");
      const theirs = new Map(ranked(second).map((r) => [r.keyword, r])), shared = data.intersections !== false;
      const rows = ranked(first).filter((r) => theirs.has(r.keyword) === shared);
      return list(data, rows.map((r) => ({ se_type: "google", keyword_data: localKeyword(r.keyword, market, a ?? c), first_domain_serp_element: serpItem(first, r), second_domain_serp_element: shared ? serpItem(second, theirs.get(r.keyword)!) : null })), { target1: hostOf(first), target2: hostOf(second), intersections: shared });
    }
    case "keyword_suggestions": {
      const suggestions = seed ? localSuggestions(seed) : null;
      if (!suggestions) return undefined;
      return list(data, suggestions.slice(data.include_seed_keyword === false ? 1 : 0).map((k) => localKeyword(k, market, null)), { seed_keyword: seed, seed_keyword_data: null });
    }
    case "domain_rank_overview": {
      if (!site(target)) return undefined;
      return ok([{ se_type: "google", target, location_code: locationCode(market.location), language_code: market.language, total_count: 1, items_count: 1, items: [{ se_type: "google", location_code: locationCode(market.location), language_code: market.language, metrics: { organic: metrics(ranked(target)), paid: paid(target), featured_snippet: none(), local_pack: none() } }] }], cost(1));
    }
    case "competitors_domain": {
      if (!site(target)) return undefined;
      const mine = new Map(ranked(target).map((r) => [r.keyword, r]));
      return list(data, [target, ...localCompetitors(target)].map((domain) => {
        const theirs = ranked(domain), both = theirs.filter((r) => mine.has(r.keyword)), average = both.length ? sum(both, (r) => r.position) / both.length : 0;
        return { se_type: "google", domain: hostOf(domain), avg_position: cents(average), sum_position: Math.round(average * both.length), intersections: both.length, full_domain_metrics: { organic: metrics(theirs), paid: paid(domain) }, metrics: { organic: metrics(both), paid: none() }, competitor_metrics: { organic: metrics(both.map((r) => mine.get(r.keyword)!)), paid: none() } };
      }).filter((i) => i.intersections > 0), { target: hostOf(target) }, 20);
    }
    case "relevant_pages": {
      if (!site(target)) return undefined;
      const byPage = new Map<string, Ranked[]>();
      for (const r of ranked(target)) byPage.set(r.url, [...(byPage.get(r.url) ?? []), r]);
      return list(data, [...byPage].map(([url, rows]) => ({ se_type: "google", page_address: url, metrics: { organic: metrics(rows), paid: none() } })), { target });
    }
    default: return undefined;
  }
}
