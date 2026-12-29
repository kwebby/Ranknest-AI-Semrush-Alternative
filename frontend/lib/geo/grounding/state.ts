/**
 * Grounding states from what is stored — pure, so every rule is tested without a database.
 *
 * Two inputs: an AI Visibility check's CheckFacts (every platform; only ChatGPT's carry the pool,
 * `g`) and an on-demand FanoutAnswer from the Queries tab (its own `pool`, [] = not known). The
 * order of the rules is the order of certainty: a citation is a fact on any platform; "retrieved"
 * and "not retrieved" need a pool; everything else is "Not known" with the reason.
 */

import { ownsHost } from "@/lib/geo/owns";
import type { FanoutAnswer, FanoutEngine } from "@/lib/geo/fanout/types";
import { cleanUrl, hostKey } from "@/lib/geo/visibility/parse";
import type { CheckFacts, VisPlatform } from "@/lib/geo/visibility/types";
import type { CitedInstead, Grounding } from "./types";
import { isHost, webUrl } from "./url";

const INSTEAD_MAX = 5;

const hostOf = (url: string): string => {
  try {
    return hostKey(new URL(url).hostname);
  } catch {
    return "";
  }
};

const isYou = (domain: string, target: string): boolean => !!target && !!domain && ownsHost(target, domain);

/** The platform an on-demand answer's engine belongs to; null for Google's predicted list (no answer to ground). */
export function platformOfEngine(engine: FanoutEngine | string): VisPlatform | null {
  switch (engine) {
    case "chatgpt":
    case "gemini":
    case "claude":
    case "perplexity":
      return engine;
    default:
      return null;
  }
}

/**
 * One AI Visibility check. Null when there was no AI answer (nothing to ground). Only ChatGPT
 * reports a pool: elsewhere an uncited row is "Not known", never "Not retrieved".
 */
export function groundingOfFacts(platform: VisPlatform, facts: CheckFacts, target: string): Grounding | null {
  if (!facts || !facts.a) return null;
  // Checks stored before sources were scheme-checked can hold a "javascript:" one: never shown or linked.
  const citedInstead: CitedInstead[] = (facts.d ?? []).filter((d) => isHost(d.d) && (!d.u || webUrl(d.u)) && !isYou(d.d, target)).slice(0, INSTEAD_MAX).map((d) => ({ d: d.d, p: d.p, u: webUrl(d.u) }));
  const base = { mentioned: !!facts.m, citedInstead, cited: (facts.d ?? []).length };
  if (facts.c) return { ...base, state: "cited", why: null, yourUrl: facts.y?.[0] ?? null, position: facts.p ?? null, pool: facts.g ? facts.g.n : null };
  if (platform !== "chatgpt") return { ...base, state: "unknown", why: "no_pool", yourUrl: null, position: null, pool: null };
  const g = facts.g;
  if (!g) return { ...base, state: "unknown", why: "old_check", yourUrl: null, position: null, pool: null };
  if (!g.n) return { ...base, state: "unknown", why: "no_search", yourUrl: null, position: null, pool: 0 };
  if (g.y.length) return { ...base, state: "retrieved", why: null, yourUrl: g.y[0], position: null, pool: g.n };
  return { ...base, state: "not_retrieved", why: null, yourUrl: null, position: null, pool: g.n };
}

/**
 * One on-demand answer (FanoutAnswer). Null for Google's predicted list and for an empty answer.
 * Citations are ordered by first appearance; a URL cited twice is one position.
 */
export function groundingOfAnswer(answer: FanoutAnswer, target: string): Grounding | null {
  if (!answer || answer.predicted || !platformOfEngine(answer.engine)) return null;
  const citations = Array.isArray(answer.citations) ? answer.citations : [];
  if (!String(answer.text ?? "").trim() && !citations.length) return null;
  const urls: { url: string; domain: string }[] = [];
  const seen = new Set<string>();
  for (const c of citations) {
    // Only web pages count: a "javascript:" citation (or a domain that is not a host name) is no source.
    const url = webUrl(c?.url);
    if (c?.url && !url) continue;
    const domain = hostKey(String(c?.domain || hostOf(url)));
    const id = url || domain;
    if (!id || !isHost(domain) || seen.has(id)) continue;
    seen.add(id);
    urls.push({ url, domain });
  }
  let position: number | null = null;
  let yourUrl: string | null = null;
  const instead: CitedInstead[] = [];
  const domains = new Set<string>();
  urls.forEach((u, i) => {
    if (isYou(u.domain, target)) {
      if (position == null) {
        position = i + 1;
        yourUrl = u.url || null;
      }
      domains.add(u.domain);
      return;
    }
    if (!domains.has(u.domain)) {
      domains.add(u.domain);
      if (instead.length < INSTEAD_MAX) instead.push({ d: u.domain, p: i + 1, u: u.url });
    }
  });
  const brand = answer.brand ?? { cited: false, mentioned: false, position: null };
  const cited = position != null || !!brand.cited;
  const base = { mentioned: !!brand.mentioned, citedInstead: instead, cited: domains.size };
  const pool = Array.isArray(answer.pool) ? answer.pool : [];
  if (cited) return { ...base, state: "cited", why: null, yourUrl, position: position ?? brand.position ?? null, pool: pool.length || null };
  if (!pool.length) return { ...base, state: "unknown", why: answer.engine === "chatgpt" ? "no_search" : "no_pool", yourUrl: null, position: null, pool: null };
  const mine = pool.find((p) => webUrl(p?.url) && isYou(hostKey(String(p?.domain || hostOf(String(p?.url ?? "")))), target));
  const poolSize = new Set(pool.map((p) => cleanUrl(String(p?.url ?? "")) || String(p?.domain ?? ""))).size;
  if (mine) return { ...base, state: "retrieved", why: null, yourUrl: webUrl(mine.url) || null, position: null, pool: poolSize };
  return { ...base, state: "not_retrieved", why: null, yourUrl: null, position: null, pool: poolSize };
}
