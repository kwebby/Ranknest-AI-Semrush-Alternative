/**
 * An AI check's numbers, worked out from its saved answers when it's read. Client-safe and pure.
 *
 *   share        answers naming you ÷ answers given (no answer, failed and waiting don't count)
 *   avgPosition  your mean place among the businesses an answer names, over the answers naming you
 *   cited        answers citing a page of your website as a source
 *   leaderboard  every business named, by how many answers name it (then by mean place)
 *   sources      the sites answers cite, by how many answers cite them: "AI reads these sites"
 */

import { ownsHost } from "@/lib/geo/owns";
import { matchersOf, namedIn, type KnownBusiness, type Named } from "./match";
import { isOpen, type AiAnswer, type AiEngine, type AiRunData, type AiTask, type AiTaskStatus } from "./types";

export interface Cell {
  key: string;
  prompt: number;
  engine: AiEngine;
  status: AiTaskStatus;
  answered: boolean;
  named: Named[];
  /** Your place in the answer's order, or null when it doesn't name you. */
  position: number | null;
  /** The answer cites a page of your website. */
  cited: boolean;
  error: string | null;
  cost: number;
}

export interface EngineResult {
  engine: AiEngine;
  asked: number;
  answers: number;
  mentioned: number;
  share: number | null;
  avgPosition: number | null;
  cited: number;
  waiting: number;
  failed: number;
}

export interface Contender {
  key: string;
  name: string;
  domain: string | null;
  cid: string | null;
  you: boolean;
  known: boolean;
  /** Answers naming it. */
  answers: number;
  share: number;
  avgPosition: number;
  /** Answers listing it first. */
  first: number;
  engines: AiEngine[];
}

export interface CitedSite {
  domain: string;
  answers: number;
  share: number;
  /** Your own site, a business's site the scans know, or anyone else's (directories, news, guides). */
  kind: "you" | "business" | "other";
  name: string | null;
}

export interface AiAnalysis {
  prompts: number;
  asked: number;
  answers: number;
  mentioned: number;
  share: number | null;
  avgPosition: number | null;
  cited: number;
  waiting: number;
  failed: number;
  cost: number;
  cells: Cell[];
  engines: EngineResult[];
  leaderboard: Contender[];
  sources: CitedSite[];
}

const mean = (xs: number[]): number | null => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
const round1 = (n: number | null): number | null => (n === null ? null : Math.round(n * 10) / 10);

const citesYou = (a: AiAnswer | undefined, domain: string | null): boolean => !!(domain && a?.sources.some((s) => ownsHost(domain, s.domain)));

export function analyse(data: AiRunData, known: KnownBusiness[], you: { name: string; domain: string | null }, ignore: Set<string> = new Set()): AiAnalysis {
  const everyone: KnownBusiness[] = [{ key: "you", name: you.name, domain: you.domain, cid: null, you: true }, ...known.filter((k) => k.key !== "you")];
  const matchers = matchersOf(everyone, ignore);
  const cells: Cell[] = data.tasks.map((t: AiTask) => {
    const answered = t.status === "done" && !!t.answer?.answered;
    const named = answered && t.answer ? namedIn(t.answer, matchers, ignore) : [];
    const mine = named.find((n) => n.you);
    return { key: t.key, prompt: t.prompt, engine: t.engine, status: t.status, answered, named, position: mine?.position ?? null, cited: answered && citesYou(t.answer, you.domain), error: t.error ?? null, cost: t.cost };
  });
  const answered = cells.filter((c) => c.answered);
  const mentioned = answered.filter((c) => c.position !== null);

  const engines: EngineResult[] = data.engines.map((engine) => {
    const mine = cells.filter((c) => c.engine === engine);
    const ans = mine.filter((c) => c.answered);
    const men = ans.filter((c) => c.position !== null);
    return {
      engine,
      asked: mine.length,
      answers: ans.length,
      mentioned: men.length,
      share: ans.length ? men.length / ans.length : null,
      avgPosition: round1(mean(men.map((c) => c.position!))),
      cited: ans.filter((c) => c.cited).length,
      waiting: mine.filter((c) => isOpen(c)).length,
      failed: mine.filter((c) => c.status === "failed" || c.status === "interrupted" || c.status === "lost").length,
    };
  });

  const board = new Map<string, Contender & { places: number[]; engineSet: Set<AiEngine> }>();
  for (const c of answered) {
    for (const n of c.named) {
      const b = board.get(n.key) ?? { key: n.key, name: n.name, domain: n.domain, cid: n.cid, you: n.you, known: n.known, answers: 0, share: 0, avgPosition: 0, first: 0, engines: [], places: [], engineSet: new Set<AiEngine>() };
      b.answers += 1;
      b.places.push(n.position);
      if (n.position === 1) b.first += 1;
      b.engineSet.add(c.engine);
      if (!b.domain && n.domain) b.domain = n.domain;
      board.set(n.key, b);
    }
  }
  const leaderboard: Contender[] = [...board.values()]
    .map(({ places, engineSet, ...b }) => ({ ...b, share: answered.length ? b.answers / answered.length : 0, avgPosition: round1(mean(places)) ?? 0, engines: data.engines.filter((e) => engineSet.has(e)) }))
    .sort((a, b) => b.answers - a.answers || a.avgPosition - b.avgPosition || a.name.localeCompare(b.name));

  const sites = new Map<string, number>();
  for (const c of answered) {
    const t = data.tasks.find((x) => x.key === c.key);
    for (const d of new Set((t?.answer?.sources ?? []).map((s) => s.domain))) sites.set(d, (sites.get(d) ?? 0) + 1);
  }
  // A site is a business's when a scan knows it, or an answer gave it as that business's (ChatGPT's cards).
  const owners = [...everyone, ...leaderboard.filter((c) => !c.you && c.domain).map((c) => ({ key: c.key, name: c.name, domain: c.domain, cid: c.cid }))];
  const sources: CitedSite[] = [...sites]
    .map(([domain, n]) => {
      const owner = owners.find((k) => k.domain && ownsHost(k.domain, domain));
      return { domain, answers: n, share: answered.length ? n / answered.length : 0, kind: owner && "you" in owner && owner.you ? ("you" as const) : owner ? ("business" as const) : ("other" as const), name: owner?.name ?? null };
    })
    .sort((a, b) => b.answers - a.answers || a.domain.localeCompare(b.domain));

  return {
    prompts: data.prompts.length,
    asked: cells.length,
    answers: answered.length,
    mentioned: mentioned.length,
    share: answered.length ? mentioned.length / answered.length : null,
    avgPosition: round1(mean(mentioned.map((c) => c.position!))),
    cited: answered.filter((c) => c.cited).length,
    waiting: cells.filter((c) => isOpen(c)).length,
    failed: cells.filter((c) => c.status === "failed" || c.status === "interrupted" || c.status === "lost").length,
    cost: Math.round(data.tasks.reduce((s, t) => s + (t.cost || 0), 0) * 1e6) / 1e6,
    cells,
    engines,
    leaderboard,
    sources,
  };
}

/**
 * The run's summary for the Overview: `{ prompts, answers, mentioned, share, avgPosition }`. share is 0–1, or
 * null when no answer came back (unknown, not 0%).
 */
export function aiSummary(a: Pick<AiAnalysis, "prompts" | "answers" | "mentioned" | "share" | "avgPosition">): { prompts: number; answers: number; mentioned: number; share: number | null; avgPosition: number | null } {
  return { prompts: a.prompts, answers: a.answers, mentioned: a.mentioned, share: a.answers ? a.share : null, avgPosition: a.avgPosition };
}

/** Known places → the businesses answers are matched against (this business left out: `analyse` adds it). */
export function knownBusinesses(places: { cid: string; name: string; domain: string | null }[], ownCid: string): KnownBusiness[] {
  return places.filter((p) => p.cid !== ownCid && p.name).map((p) => ({ key: `c:${p.cid}`, name: p.name, domain: p.domain, cid: p.cid }));
}
