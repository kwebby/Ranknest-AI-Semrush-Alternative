/**
 * The AI Visibility tracking report, worked out from a run's stored facts — pure functions, so the
 * numbers are tested without a database: per keyword × platform state, share of citations vs every
 * other cited domain (all of them come free with the answers), the gap list (a competitor cited,
 * you not), your cited pages, the Search Console overlay ("you rank #3 but no AI cites you"),
 * ChatGPT's fan-out queries as content ideas, and the trend across re-checks.
 *
 * Shares are over CITATIONS: each answer counts each domain it cites once, so your share is the
 * answers citing you over every (answer, cited domain) pair.
 */

import { ownsHost } from "@/lib/geo/owns";
import { cleanUrl } from "./parse";
import type {
  CheckFacts,
  CheckState,
  CitedPageRow,
  DomainShare,
  GapRow,
  IdeaRow,
  KeywordRow,
  PlatformSummary,
  RunSummary,
  TrendPoint,
  VisKeyword,
  VisPlatform,
  VisRun,
} from "./types";
import { STATE } from "./types";
import { keywordKey } from "./keywords";

/** cited > mentioned > absent > no answer. */
export function stateOf(facts: CheckFacts): CheckState {
  if (!facts.a) return STATE.noAnswer;
  if (facts.c) return STATE.cited;
  if (facts.m) return STATE.mentioned;
  return STATE.absent;
}

export interface FactRow {
  platform: VisPlatform;
  key: string;
  facts: CheckFacts;
}

export interface CountRow {
  platform: VisPlatform;
  status: string;
}

const round = (v: number, d = 4) => Math.round(v * 10 ** d) / 10 ** d;

/** Run totals per platform and overall, plus the top cited domains. */
export function summarize(input: {
  runId: string;
  at: string;
  target: string;
  platforms: VisPlatform[];
  keywordCount: number;
  facts: FactRow[];
  /** Every check's status (done / failed / skipped / cancelled / pending…), for the failed and skipped counts. */
  statuses: CountRow[];
  topN?: number;
  counts?: RunSummary["counts"];
}): RunSummary {
  const per = new Map<VisPlatform, PlatformSummary & { posSum: number; posN: number; cites: number }>();
  for (const p of input.platforms) {
    per.set(p, { platform: p, checked: 0, answered: 0, cited: 0, mentioned: 0, absent: 0, noAnswer: 0, failed: 0, skipped: 0, share: 0, avgPosition: null, posSum: 0, posN: 0, cites: 0 });
  }
  for (const s of input.statuses) {
    const row = per.get(s.platform);
    if (!row) continue;
    if (s.status === "failed") row.failed++;
    if (s.status === "skipped" || s.status === "cancelled") row.skipped++;
  }
  const domains = new Map<string, { citations: number; keys: Set<string>; byPlatform: Partial<Record<VisPlatform, number>> }>();
  const citedKeys = new Set<string>();
  let totalCitations = 0;
  let youCitations = 0;
  for (const { platform, key, facts } of input.facts) {
    const row = per.get(platform);
    if (!row) continue;
    row.checked++;
    const state = stateOf(facts);
    if (state === STATE.noAnswer) row.noAnswer++;
    else {
      row.answered++;
      if (state === STATE.cited) row.cited++;
      else if (state === STATE.mentioned) row.mentioned++;
      else row.absent++;
    }
    if (facts.c) {
      citedKeys.add(key);
      youCitations++;
      if (facts.p != null) {
        row.posSum += facts.p;
        row.posN++;
      }
    }
    // Your apex and subdomains in one answer are ONE citation of you, in the total as in your count.
    const cited = [...new Set(facts.d.map((d) => (ownsHost(input.target, d.d) ? input.target : d.d)))];
    row.cites += cited.length;
    totalCitations += cited.length;
    for (const domain of cited) {
      const entry = domains.get(domain) ?? { citations: 0, keys: new Set<string>(), byPlatform: {} };
      entry.citations++;
      entry.keys.add(key);
      entry.byPlatform[platform] = (entry.byPlatform[platform] ?? 0) + 1;
      domains.set(domain, entry);
    }
  }
  const platforms: PlatformSummary[] = [...per.values()].map(({ posSum, posN, cites, ...p }) => ({
    ...p,
    share: cites ? round(p.cited / cites) : 0,
    avgPosition: posN ? Math.round((posSum / posN) * 10) / 10 : null,
  }));
  const topDomains: DomainShare[] = [...domains.entries()]
    .map(([domain, e]) => ({
      domain,
      citations: e.citations,
      keywords: e.keys.size,
      share: totalCitations ? round(e.citations / totalCitations) : 0,
      byPlatform: e.byPlatform,
      isYou: ownsHost(input.target, domain),
    }))
    .sort((a, b) => b.citations - a.citations || a.domain.localeCompare(b.domain));
  // Your own row is always listed (folded across subdomains), even when it is outside the top N.
  const topN = input.topN ?? 50;
  const top = topDomains.slice(0, topN);
  if (!top.some((d) => d.isYou)) {
    const yours = topDomains.filter((d) => d.isYou);
    if (yours.length) top.push(yours[0]);
  }
  return {
    runId: input.runId,
    at: input.at,
    platforms,
    overall: {
      checked: platforms.reduce((s, p) => s + p.checked, 0),
      cited: platforms.reduce((s, p) => s + p.cited, 0),
      mentioned: platforms.reduce((s, p) => s + p.mentioned, 0),
      share: totalCitations ? round(youCitations / totalCitations) : 0,
      keywordsCited: citedKeys.size,
      keywords: input.keywordCount,
    },
    topDomains: top,
    totalCitations,
    ...(input.counts ? { counts: input.counts } : {}),
  };
}

/** The keyword × platform table rows (every keyword of the run, waiting checks included). */
export function keywordRows(input: {
  keywords: VisKeyword[];
  checks: { platform: VisPlatform; key: string; status: string; state: CheckState | null; position: number | null }[];
  organic?: Map<string, number | null>;
}): KeywordRow[] {
  const byKey = new Map<string, KeywordRow>();
  for (const k of input.keywords) {
    byKey.set(k.key, {
      key: k.key,
      keyword: k.keyword,
      branded: k.branded,
      lang: k.lang,
      sources: k.sources,
      impressions: k.impressions,
      clicks: k.clicks,
      position: k.position,
      volume: k.volume,
      checks: {},
      citedOn: 0,
      organicRank: input.organic?.get(k.key) ?? null,
    });
  }
  for (const c of input.checks) {
    const row = byKey.get(c.key);
    if (!row) continue;
    const s = c.status === "done" || c.status === "failed" || c.status === "skipped" || c.status === "cancelled" ? c.state : null;
    row.checks[c.platform] = { s, p: c.position };
    if (s === STATE.cited) row.citedOn++;
  }
  // Only keywords that are part of the run (a keyword added to the set after it is not).
  return [...byKey.values()].filter((r) => Object.keys(r.checks).length > 0);
}

/** "You rank #3 but no AI cites you": a top-10 Search Console position (or top-10 organic rank), answered, cited nowhere. */
export function rankButUncited(row: KeywordRow): boolean {
  const rank = row.position ?? row.organicRank;
  if (rank == null || rank > 10) return false;
  const states = Object.values(row.checks).map((c) => c?.s);
  return row.citedOn === 0 && states.some((s) => s === STATE.absent || s === STATE.mentioned);
}

export type KeywordSortCol = "keyword" | "impressions" | "clicks" | "position" | "volume" | "citedOn" | VisPlatform;

/** Sort the table rows. Missing values sort last either way; platform columns sort by state, then position. */
export function sortKeywordRows(rows: KeywordRow[], col: KeywordSortCol, dir: "asc" | "desc"): KeywordRow[] {
  const sign = dir === "asc" ? 1 : -1;
  const value = (r: KeywordRow): number | string | null => {
    switch (col) {
      case "keyword":
        return r.keyword.toLowerCase();
      case "impressions":
        return r.impressions;
      case "clicks":
        return r.clicks;
      case "position":
        return r.position;
      case "volume":
        return r.volume;
      case "citedOn":
        return r.citedOn;
      default: {
        const c = r.checks[col];
        if (!c || c.s == null) return null;
        // State first; within "cited", a better (lower) position ranks higher.
        return c.s * 1000 - (c.s === STATE.cited && c.p != null ? Math.min(c.p, 999) : 999);
      }
    }
  };
  return [...rows].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    if (x == null && y == null) return a.keyword.localeCompare(b.keyword);
    if (x == null) return 1;
    if (y == null) return -1;
    if (typeof x === "string" || typeof y === "string") return sign * String(x).localeCompare(String(y));
    return sign * (x - y) || a.keyword.localeCompare(b.keyword);
  });
}

/** Competitor cited, you not: one row per keyword × platform, highest impressions first. */
export function gapRows(facts: FactRow[], keywords: Map<string, VisKeyword>, target: string): GapRow[] {
  const out: GapRow[] = [];
  for (const { platform, key, facts: f } of facts) {
    if (!f.a || f.c) continue;
    const competitors = f.d.filter((d) => !ownsHost(target, d.d));
    if (!competitors.length) continue;
    const k = keywords.get(key);
    out.push({
      key,
      keyword: k?.keyword ?? key,
      platform,
      impressions: k?.impressions ?? null,
      position: k?.position ?? null,
      competitors: competitors.slice(0, 8),
    });
  }
  return out.sort((a, b) => (b.impressions ?? -1) - (a.impressions ?? -1) || a.keyword.localeCompare(b.keyword));
}

/** Your pages AI cites: one row per URL, most citations first. */
export function citedPages(facts: FactRow[], keywords: Map<string, VisKeyword>): CitedPageRow[] {
  const pages = new Map<string, { citations: number; keys: Set<string>; byPlatform: Partial<Record<VisPlatform, number>> }>();
  for (const { platform, key, facts: f } of facts) {
    for (const url of new Set(f.y.map(cleanUrl))) {
      if (!url) continue;
      const entry = pages.get(url) ?? { citations: 0, keys: new Set<string>(), byPlatform: {} };
      entry.citations++;
      entry.keys.add(key);
      entry.byPlatform[platform] = (entry.byPlatform[platform] ?? 0) + 1;
      pages.set(url, entry);
    }
  }
  return [...pages.entries()]
    .map(([url, e]) => ({
      url,
      citations: e.citations,
      keywords: e.keys.size,
      byPlatform: e.byPlatform,
      sample: [...e.keys].slice(0, 5).map((k) => keywords.get(k)?.keyword ?? k),
    }))
    .sort((a, b) => b.citations - a.citations || a.url.localeCompare(b.url));
}

/** ChatGPT's fan-out queries as content ideas: how many keywords fanned out to each, and whether you already track it. */
export function fanOutIdeas(facts: FactRow[], keywords: Map<string, VisKeyword>): IdeaRow[] {
  const ideas = new Map<string, { query: string; from: Set<string> }>();
  for (const { key, facts: f } of facts) {
    for (const q of f.f ?? []) {
      const k = keywordKey(q);
      if (!k || k === key) continue;
      const entry = ideas.get(k) ?? { query: q, from: new Set<string>() };
      entry.from.add(key);
      ideas.set(k, entry);
    }
  }
  return [...ideas.entries()]
    .map(([k, e]) => ({ query: e.query, count: e.from.size, from: [...e.from].slice(0, 5).map((x) => keywords.get(x)?.keyword ?? x), tracked: keywords.has(k) }))
    .sort((a, b) => b.count - a.count || a.query.localeCompare(b.query));
}

/** One point per finished (or stopped) run with a summary, oldest first. */
export function trendOf(runs: (Pick<VisRun, "id" | "createdAt" | "kind" | "keywordCount" | "status"> & { summary: RunSummary | null })[]): TrendPoint[] {
  return runs
    .filter((r) => r.summary && (r.status === "done" || r.status === "stopped"))
    .map((r) => {
      const s = r.summary!;
      const byPlatform: TrendPoint["byPlatform"] = {};
      for (const p of s.platforms ?? []) byPlatform[p.platform] = { cited: p.cited, checked: p.checked, share: p.share };
      return { runId: r.id, at: r.createdAt, kind: r.kind, keywords: r.keywordCount, byPlatform, overallShare: s.overall.share, cited: s.overall.cited, ...(r.status === "stopped" ? { stopped: true } : {}) };
    })
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** A slice of rows for one page of a large table. */
export function pageOf<T>(rows: T[], page: number, size: number): { rows: T[]; page: number; pages: number; total: number } {
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const p = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  return { rows: rows.slice((p - 1) * size, p * size), page: p, pages, total };
}
