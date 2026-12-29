/**
 * The Grounding table from what is stored — pure: rows per keyword × platform (the newest answer
 * wins: an AI Visibility check or an answer fetched on the Queries tab), the per-platform summary,
 * the table's filter and sort, and the detail's pool vs cited list.
 */

import { ownsHost } from "@/lib/geo/owns";
import type { FanoutAnswer } from "@/lib/geo/fanout/types";
import { keywordKey } from "@/lib/geo/visibility/keywords";
import { ALL_PLATFORMS, type CheckFacts, type VisKeyword, type VisPlatform } from "@/lib/geo/visibility/types";
import { groundingOfAnswer, groundingOfFacts, platformOfEngine } from "./state";
import type { GroundingQuery, GroundingRow, GroundingState, PlatformGrounding, PoolEntry } from "./types";
import { isHost, webUrl } from "./url";

/** A stored check as the loader hands it: the newest done check per keyword × platform. */
export interface CheckInput {
  platform: VisPlatform;
  key: string;
  facts: CheckFacts;
  /** When its answer came back (ISO). */
  at: string | null;
}

export function buildRows(input: { checks: CheckInput[]; answers: FanoutAnswer[]; keywords: Map<string, VisKeyword>; target: string }): GroundingRow[] {
  const rows = new Map<string, GroundingRow>();
  const answerFor = new Map<string, FanoutAnswer>();
  // Newest on-demand answer per keyword × platform, kept for the detail even when a check is newer.
  for (const a of input.answers) {
    const platform = platformOfEngine(a.engine);
    if (!platform || a.predicted) continue;
    const key = keywordKey(a.keyword);
    if (!key) continue;
    const id = `${platform}:${key}`;
    const prev = answerFor.get(id);
    if (!prev || String(a.createdAt) > String(prev.createdAt)) answerFor.set(id, a);
  }
  for (const c of input.checks) {
    const g = groundingOfFacts(c.platform, c.facts, input.target);
    if (!g) continue;
    const id = `${c.platform}:${c.key}`;
    const k = input.keywords.get(c.key);
    rows.set(id, { ...g, id, key: c.key, keyword: k?.keyword ?? c.key, platform: c.platform, impressions: k?.impressions ?? null, source: "check", answerId: answerFor.get(id)?.id ?? null, at: c.at });
  }
  for (const [id, a] of answerFor) {
    const prev = rows.get(id);
    if (prev && prev.at && String(prev.at) >= String(a.createdAt)) continue;
    const g = groundingOfAnswer(a, input.target);
    if (!g) continue;
    const platform = platformOfEngine(a.engine)!;
    const key = keywordKey(a.keyword);
    const k = input.keywords.get(key);
    rows.set(id, { ...g, id, key, keyword: k?.keyword ?? a.keyword, platform, impressions: k?.impressions ?? null, source: "answer", answerId: a.id, at: a.createdAt });
  }
  return [...rows.values()].sort((a, b) => (b.impressions ?? -1) - (a.impressions ?? -1) || a.keyword.localeCompare(b.keyword) || ALL_PLATFORMS.indexOf(a.platform) - ALL_PLATFORMS.indexOf(b.platform));
}

/** Per platform counts, in the app's platform order; platforms with no row are left out. */
export function summarize(rows: readonly GroundingRow[]): PlatformGrounding[] {
  const by = new Map<VisPlatform, PlatformGrounding>();
  for (const r of rows) {
    const s = by.get(r.platform) ?? { platform: r.platform, cited: 0, retrieved: 0, notRetrieved: 0, unknown: 0, total: 0 };
    s.total++;
    if (r.state === "cited") s.cited++;
    else if (r.state === "retrieved") s.retrieved++;
    else if (r.state === "not_retrieved") s.notRetrieved++;
    else s.unknown++;
    by.set(r.platform, s);
  }
  return ALL_PLATFORMS.filter((p) => by.has(p)).map((p) => by.get(p)!);
}

/** Better states sort first on a descending sort: cited, retrieved, not retrieved, not known. */
const STATE_RANK: Record<GroundingState, number> = { cited: 3, retrieved: 2, not_retrieved: 1, unknown: 0 };

/** A row the user can act on: the AI found pages and yours either lost the citation or was not found. */
export const isFixable = (r: Pick<GroundingRow, "state">): boolean => r.state === "retrieved" || r.state === "not_retrieved";

export function queryGroundingRows(rows: readonly GroundingRow[], q: GroundingQuery): GroundingRow[] {
  const search = keywordKey(q.search ?? "");
  let out = rows as GroundingRow[];
  if (q.platform) out = out.filter((r) => r.platform === q.platform);
  if (q.state === "fixable") out = out.filter(isFixable);
  else if (q.state) out = out.filter((r) => r.state === q.state);
  if (search) out = out.filter((r) => r.key.includes(search) || r.citedInstead.some((c) => c.d.includes(search)) || (r.yourUrl ?? "").toLowerCase().includes(search));
  if (!q.sort) return out === rows ? [...out] : out;
  const sign = q.dir === "asc" ? 1 : -1;
  const nil = q.dir === "asc" ? Infinity : -Infinity;
  const val = (r: GroundingRow): number | string => {
    switch (q.sort) {
      case "keyword":
        return r.keyword.toLowerCase();
      case "platform":
        return ALL_PLATFORMS.indexOf(r.platform);
      case "state":
        return STATE_RANK[r.state];
      case "impressions":
        return r.impressions ?? nil;
      case "cited":
        return r.cited;
      case "pool":
        return r.pool ?? nil;
      case "at":
        return r.at ?? "";
      default:
        return 0;
    }
  };
  return [...out].sort((a, b) => {
    const x = val(a);
    const y = val(b);
    const c = typeof x === "string" && typeof y === "string" ? x.localeCompare(y) : (x as number) - (y as number);
    return (Number.isNaN(c) ? 0 : sign * c) || (b.impressions ?? -1) - (a.impressions ?? -1) || a.keyword.localeCompare(b.keyword);
  });
}

/**
 * Pool vs cited for the detail, you highlighted: every cited domain by position, then the pages
 * read and not cited (yours first). From a check's facts — `d` (cited, ≤ 30) and `g` (the pool's
 * other domains and your URLs) — or an answer's citations and pool.
 */
export function poolOfFacts(facts: CheckFacts, target: string): { pool: PoolEntry[]; poolKnown: boolean } {
  const you = (d: string) => !!target && ownsHost(target, d);
  const cited: PoolEntry[] = (facts.d ?? []).filter((d) => isHost(d.d) && (!d.u || webUrl(d.u))).map((d) => ({ domain: d.d, url: webUrl(d.u) || null, position: d.p, you: you(d.d) }));
  const g = facts.g;
  if (!g || !g.n) return { pool: cited, poolKnown: false };
  const citedDomains = new Set(cited.map((c) => c.domain));
  const read: PoolEntry[] = [];
  for (const url of g.y.filter((u) => webUrl(u))) {
    const domain = (() => {
      try {
        return new URL(url).hostname.replace(/^www\./, "");
      } catch {
        return url;
      }
    })();
    if (!citedDomains.has(domain) && !read.some((r) => r.url === url)) read.push({ domain, url, position: null, you: true });
  }
  for (const d of g.o) if (isHost(d) && !citedDomains.has(d) && !read.some((r) => r.domain === d)) read.push({ domain: d, url: null, position: null, you: you(d) });
  return { pool: [...cited, ...read.sort((a, b) => Number(b.you) - Number(a.you))], poolKnown: true };
}

export function poolOfAnswer(answer: FanoutAnswer, target: string): { pool: PoolEntry[]; poolKnown: boolean } {
  const you = (d: string) => !!target && !!d && ownsHost(target, d);
  const cited: PoolEntry[] = [];
  for (const c of answer.citations ?? []) {
    const domain = String(c.domain || "").replace(/^www\./, "");
    if ((c.url && !webUrl(c.url)) || !isHost(domain) || cited.some((x) => x.domain === domain)) continue;
    cited.push({ domain, url: webUrl(c.url) || null, position: cited.length + 1, you: you(domain) });
  }
  const pool = answer.pool ?? [];
  if (!pool.length) return { pool: cited, poolKnown: false };
  const citedDomains = new Set(cited.map((c) => c.domain));
  const read: PoolEntry[] = [];
  for (const p of pool) {
    const domain = String(p.domain || "").replace(/^www\./, "");
    if ((p.url && !webUrl(p.url)) || !isHost(domain) || citedDomains.has(domain) || read.some((r) => r.domain === domain)) continue;
    read.push({ domain, url: webUrl(p.url) || null, position: null, you: you(domain) });
  }
  return { pool: [...cited, ...read.sort((a, b) => Number(b.you) - Number(a.you))], poolKnown: true };
}
