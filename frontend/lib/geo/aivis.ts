/**
 * AI Visibility — how often a brand is cited by Google's AI surfaces and by ChatGPT.
 *
 * One run fans out 17 DataForSEO calls in a single Promise.all. Every one goes through
 * `settle()`: a partial answer beats an error page, so a failing facet degrades to an
 * empty result, and the bundle says how many failed (`failed`). But when every call to
 * the AI mentions database failed there is nothing to report: the run throws
 * AllLookupsFailed, and nothing is filed. A missing DataForSEO credential short-circuits
 * to the demo bundle.
 *
 * ChatGPT's index is US/English-only, so the chat_gpt half is always requested with
 * `United States` / `en` regardless of what the user picked, while the Google half
 * honours the selected locale ("Worldwide" / "All languages" are sent as no scope).
 *
 * Domain citations are queried twice, for `www.` and the bare host, because DataForSEO
 * treats them as different source domains; the two lists are merged by question.
 *
 * Server-only.
 */

import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { aiKeywordSearchVolume } from "@/lib/keywords/api";
import {
  brandFromDomain,
  buildAiVisReport,
  combineAiVisReports,
  demoAiVisBundle,
  demoAiVisCompare,
  normalizeDomain,
  
  visibilityScore,
} from "./aivis-demo";
import { ownsHost } from "@/lib/geo/owns";
import {
  aggregatedMetrics,
  crossAggregatedMetrics,
  mentionsSearch,
  sumMentions,
  topDomains,
  topPages,
  type CrossTarget,
  type MentionLocale,
  type MentionTarget,
} from "./llm-mentions";
import type {
  AiVisBundle,
  AiVisCompare,
  AiVisCompareRow,
  AiVisPlatformKey,
  AiVisReport,
  MentionAggregates,
  MentionSearchItem,
  MentionTopList,
  MonthlySearches,
} from "./types";

export type AiVisibilityOpts = {
  domain: string;
  brand?: string;
  locationName?: string;
  languageCode?: string;
};

export type AiVisCompareOpts = {
  you: string;
  competitors?: string[];
  brand?: string;
  platform?: string;
  locationName?: string;
  languageCode?: string;
};

/**
 * Split the user's locale into what we send (empty = unscoped) and what we label the
 * report with. "Worldwide" implies all languages too — you cannot scope a language
 * without a location.
 */
function resolveLocale(
  locationName: string | undefined,
  languageCode: string | undefined,
): { loc: MentionLocale; displayLoc: string; displayLang: string } {
  const location = (locationName ?? "United States").trim();
  const language = (languageCode ?? "en").trim();
  const worldwide = !location || /^worldwide$/i.test(location);
  const allLanguages = worldwide || !language || /^all$/i.test(language);
  return {
    loc: { locationName: worldwide ? "" : location, languageCode: allLanguages ? "" : language },
    displayLoc: worldwide ? "Worldwide" : location,
    displayLang: allLanguages ? "All languages" : language,
  };
}

/** How the facets of one run went. */
interface Tally {
  /** Calls that failed, the AI search volume one included. */
  failed: number;
  /** Of those, the AI mentions database's: all of them failing means there is no report to file. */
  mentionsFailed: number;
  first: string;
}

/**
 * "No Search Results" and an empty result are DataForSEO's answer for a lookup with nothing in it, a
 * legitimate nothing (a misspelt brand): not a failure.
 */
const emptyAnswer = (message: string): boolean => /empty result|40102/.test(message);

/** Await a facet, degrading to `fallback` instead of failing the whole report, and count what failed. */
async function settle<T>(tally: Tally, promise: Promise<T>, fallback: T, mentions = true): Promise<T> {
  try {
    return await promise;
  } catch (err) {
    const message = String((err as Error)?.message ?? err);
    if (emptyAnswer(message)) return fallback;
    tally.failed++;
    if (mentions) tally.mentionsFailed++;
    tally.first ||= message.slice(0, 200);
    return fallback;
  }
}

type PlatformInput = {
  domain: string;
  brand: string;
  locationName: string;
  languageCode: string;
  generatedAt: string;
  /** Partial: a failed aggregated_metrics call degrades to `{}`. */
  agg: Partial<MentionAggregates>;
  search: MentionSearchItem[];
  topD: MentionTopList;
  topP: MentionTopList;
  domainItems: MentionSearchItem[];
  /** Same facets, but scoped to the site as a cited SOURCE rather than to the brand name. */
  domainAgg: Partial<MentionAggregates>;
  domainTopP: MentionTopList;
  kwMonthly: MonthlySearches | null;
};

/**
 * Assemble one engine's report. Totals come from the location facet, falling back to
 * the top-domains total (Worldwide runs report nothing per location), and the platform
 * facet in turn falls back to those totals.
 */
function toReport(platform: AiVisPlatformKey, input: PlatformInput): AiVisReport {
  const location = sumMentions(input.agg.location);
  // A brand can be cited constantly and never named — for those the brand-keyword
  // facets are all zero, which used to render the whole Overview as 0/0/0. Fall back to
  // the same facets scoped to the site as a cited source.
  const citedLocation = sumMentions(input.domainAgg.location);
  const mentions = location.mentions || input.topD.total.mentions || citedLocation.mentions;
  const audience = location.volume || input.topD.total.audience || citedLocation.volume;
  const platformFacet = sumMentions(input.agg.platform);
  const citedFacet = sumMentions(input.domainAgg.platform);
  const counts = {
    mentions: platformFacet.mentions || citedFacet.mentions || mentions,
    volume: platformFacet.volume || citedFacet.volume || audience,
  };
  return buildAiVisReport({
    domain: input.domain,
    brand: input.brand,
    locationName: input.locationName,
    languageCode: input.languageCode,
    platform,
    generatedAt: input.generatedAt,
    total: { mentions, audience },
    // Share of voice, and therefore `citations` and the 0-100 score, is read off these
    // rows. When the brand name draws a blank, use the domains cited ALONGSIDE the site
    // in answers that cite it — the same facet, seen from the citation side.
    sovRows: input.topD.rows.length ? input.topD.rows : (input.domainAgg.sources_domain ?? []),
    pageRows: input.topP.rows.length ? input.topP.rows : input.domainTopP.rows,
    brandRows: input.agg.brand_entities_title ?? [],
    platformCounts: platform === "google" ? { google: counts } : { chat_gpt: counts },
    // Prompts = answers that name the brand, PLUS answers that cite the site as a
    // source. Many sites are cited without ever being named — searching the name alone
    // left the Prompts tab (and its Cited page column) empty even when AI demonstrably
    // cites them. Domain-cited items go first so that when the same question appears in
    // both lists the row carrying the citation wins.
    promptItems: mergeByQuestion(input.domainItems, input.search),
    domainItems: input.domainItems,
    kwMonthly: input.kwMonthly,
  });
}

/** Merge the www./bare-host citation lists, keeping the first item per question. */
function mergeByQuestion(a: MentionSearchItem[], b: MentionSearchItem[]): MentionSearchItem[] {
  const seen = new Set<string>();
  const out: MentionSearchItem[] = [];
  for (const item of [...a, ...b]) {
    const question = String(item.question ?? "").toLowerCase();
    if (question && !seen.has(question)) {
      seen.add(question);
      out.push(item);
    }
  }
  return out;
}

/**
 * The DataForSEO AI Optimization calls one bundle makes: the seventeen in the Promise.all below
 * (each engine's brand counts, brand prompts, top domains and pages, the www and bare domain's
 * citing answers, the domain's own counts and pages, and the brand's AI search volume). AI chat's
 * card quotes it; lib/ai/tools/__tests__/calls.test.ts counts the real calls against it.
 */
export const AI_VISIBILITY_CALLS = 17;

/** DataForSEO answered none of a run's lookups. Nothing was found, and nothing may be filed. */
export class AllLookupsFailed extends Error {
  readonly code = "all_failed";
  constructor(first: string) {
    super(`DataForSEO did not answer any of this report's lookups (${first || "no answer"}).`);
  }
}

/** The full AI Visibility bundle: Google AI, ChatGPT and the combined view. */
export async function aiVisibility(opts: AiVisibilityOpts): Promise<AiVisBundle> {
  const domain = normalizeDomain(opts.domain);
  if (!domain) throw new Error("empty_target");
  const brand = opts.brand?.trim() || brandFromDomain(domain);
  const { loc, displayLoc, displayLang } = resolveLocale(opts.locationName, opts.languageCode);
  const generatedAt = new Date().toISOString();

  if (!(await hasDataForSeoCredentials())) return demoAiVisBundle(domain, brand, displayLoc, displayLang, generatedAt);

  const brandTarget: MentionTarget[] = [{ keyword: brand }];
  // ChatGPT data only exists for en-US.
  const chatGptLocale: MentionLocale = { locationName: "United States", languageCode: "en" };
  // AI keyword volume, unlike mentions, always needs a concrete locale.
  const keywordLocale = {
    locationName: loc.locationName || "United States",
    languageCode: loc.languageCode || "en",
  };
  const emptyTop: MentionTopList = { total: { mentions: 0, audience: 0 }, rows: [] };
  const tally: Tally = { failed: 0, mentionsFailed: 0, first: "" };
  const facet = <T,>(promise: Promise<T>, fallback: T, mentions = true) => settle(tally, promise, fallback, mentions);
  const domainTarget = (host: string): MentionTarget[] => [{ domain: host, search_scope: ["sources"] }];

  const [
    googleAgg,
    googleSearch,
    googleTopD,
    googleTopP,
    googleWww,
    googleBare,
    chatAgg,
    chatSearch,
    chatTopD,
    chatTopP,
    chatWww,
    chatBare,
    googleDomAgg,
    googleDomTopP,
    chatDomAgg,
    chatDomTopP,
    keywordVolume,
  ] = await Promise.all([
    facet<Partial<MentionAggregates>>(aggregatedMetrics(brandTarget, "google", loc), {}),
    facet(mentionsSearch(brandTarget, "google", loc, 100), []),
    facet(topDomains(brandTarget, "google", loc, "sources"), emptyTop),
    facet(topPages(brandTarget, "google", loc, "sources"), emptyTop),
    facet(mentionsSearch(domainTarget("www." + domain), "google", loc, 50), []),
    facet(mentionsSearch(domainTarget(domain), "google", loc, 50), []),
    facet<Partial<MentionAggregates>>(aggregatedMetrics(brandTarget, "chat_gpt", chatGptLocale), {}),
    facet(mentionsSearch(brandTarget, "chat_gpt", chatGptLocale, 100), []),
    facet(topDomains(brandTarget, "chat_gpt", chatGptLocale, "sources"), emptyTop),
    facet(topPages(brandTarget, "chat_gpt", chatGptLocale, "sources"), emptyTop),
    facet(mentionsSearch(domainTarget("www." + domain), "chat_gpt", chatGptLocale, 50), []),
    facet(mentionsSearch(domainTarget(domain), "chat_gpt", chatGptLocale, 50), []),
    facet<Partial<MentionAggregates>>(aggregatedMetrics(domainTarget(domain), "google", loc), {}),
    facet(topPages(domainTarget(domain), "google", loc, "sources"), emptyTop),
    facet<Partial<MentionAggregates>>(aggregatedMetrics(domainTarget(domain), "chat_gpt", chatGptLocale), {}),
    facet(topPages(domainTarget(domain), "chat_gpt", chatGptLocale, "sources"), emptyTop),
    facet(aiKeywordSearchVolume([brand], keywordLocale), [], false),
  ]);

  // Not one answer from the database: there is no report here, however the empty one would look.
  if (tally.mentionsFailed >= AI_VISIBILITY_CALLS - 1) throw new AllLookupsFailed(tally.first);

  const kwMonthly = keywordVolume[0]?.ai_monthly_searches ?? null;

  const google = toReport("google", {
    domain,
    brand,
    locationName: displayLoc,
    languageCode: displayLang,
    generatedAt,
    agg: googleAgg,
    search: googleSearch,
    topD: googleTopD,
    topP: googleTopP,
    domainItems: mergeByQuestion(googleWww, googleBare),
    domainAgg: googleDomAgg,
    domainTopP: googleDomTopP,
    kwMonthly,
  });
  const chatgpt = toReport("chat_gpt", {
    domain,
    brand,
    locationName: "United States",
    languageCode: "en",
    generatedAt,
    agg: chatAgg,
    search: chatSearch,
    topD: chatTopD,
    topP: chatTopP,
    domainItems: mergeByQuestion(chatWww, chatBare),
    domainAgg: chatDomAgg,
    domainTopP: chatDomTopP,
    kwMonthly: null,
  });
  const combined = combineAiVisReports(google, chatgpt);

  return {
    domain,
    brand,
    locationName: displayLoc,
    languageCode: displayLang,
    generatedAt,
    demo: false,
    ...(tally.failed ? { failed: { calls: tally.failed, of: AI_VISIBILITY_CALLS } } : {}),
    google,
    chatgpt,
    combined,
  };
}

/**
 * You vs up to four competitors on one engine.
 *
 * A competitor is given as either a domain or a brand name: anything with a space is
 * treated as a brand (no domain to match citations against), otherwise the first label
 * of the domain doubles as the brand term. Citations are found by matching the
 * competitor's own domain among its cited sources, falling back to a prefix match on
 * the brand's first word.
 */
export async function aiVisibilityCompare(opts: AiVisCompareOpts): Promise<AiVisCompare> {
  const you = normalizeDomain(opts.you);
  if (!you) throw new Error("empty_target");
  const competitors = (opts.competitors ?? [])
    .map((c) => c.trim().toLowerCase())
    .filter((c) => c && c !== you)
    .slice(0, 4);
  const platform: AiVisPlatformKey = opts.platform === "chat_gpt" ? "chat_gpt" : "google";
  const { loc, displayLoc, displayLang } = resolveLocale(opts.locationName, opts.languageCode);
  const generatedAt = new Date().toISOString();

  if (!competitors.length) throw new Error("no_competitors");
  if (!(await hasDataForSeoCredentials()))
    return demoAiVisCompare(you, competitors, platform, displayLoc, displayLang, generatedAt);

  const entries = [
    { key: you, term: opts.brand?.trim() || brandFromDomain(you), domain: you },
    ...competitors.map((c) => ({
      key: c,
      term: c.includes(" ") ? c : brandFromDomain(c),
      domain: c.includes(" ") ? "" : normalizeDomain(c),
    })),
  ];
  const targets: CrossTarget[] = entries.map((e) => ({ aggregation_key: e.key, target: [{ keyword: e.term }] }));
  const { groups } = await crossAggregatedMetrics(targets, platform, loc);

  const rows: AiVisCompareRow[] = groups.map((group) => {
    const entry = entries.find((e) => e.key === group.key);
    const firstWord = (entry?.term ?? "").split(" ")[0];
    const own =
      (entry?.domain && group.sourcesDomain.find((s) => ownsHost(entry.domain, s.key))) ||
      (firstWord ? group.sourcesDomain.find((s) => normalizeDomain(s.key).split(".")[0].includes(firstWord)) : undefined);
    const citations = own ? own.mentions : 0;
    const total = group.sourcesDomain.reduce((sum, s) => sum + s.mentions, 0) || 1;
    const leader = group.sourcesDomain.reduce((max, s) => Math.max(max, s.mentions), 0);
    return {
      key: group.key,
      label: group.key,
      brand: entry?.term ?? group.key,
      mentions: group.mentions,
      audience: group.volume,
      citations,
      score: visibilityScore(citations, leader, total),
      isYou: group.key === you,
    };
  });
  // You always pin to the top; everyone else sorts by mentions.
  rows.sort((a, b) => (a.isYou ? -1 : b.isYou ? 1 : b.mentions - a.mentions));

  return { generatedAt, demo: false, locationName: displayLoc, languageCode: displayLang, platform, rows };
}
