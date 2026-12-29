/**
 * Each question across AI checks: in every check, on every engine, was this business named and where.
 * Client-safe and pure. The route reads the last few finished checks and passes them here.
 *
 * Rows: the tracked questions first, in the business's order, then questions asked in a check but no longer
 * tracked (newest check first). Questions match ignoring case and spaces. Columns: the checks, oldest first.
 */

import { analyse } from "./analyse";
import type { KnownBusiness } from "./match";
import type { AiEngine, AiMode, AiRunData, AiTaskStatus } from "./types";

export interface HistoryCheck {
  id: string;
  at: string;
  engines: AiEngine[];
  mode: AiMode;
}

export interface EngineResult {
  engine: AiEngine;
  /** "named": in the answer's list (position set); "not named": answered without you; "no answer"; "failed" (or stopped, lost); "waiting". */
  state: "named" | "not named" | "no answer" | "failed" | "waiting";
  position: number | null;
  cited: boolean;
}

export interface HistoryCell {
  engines: EngineResult[];
  /** Engines that answered, and how many of them named you. */
  answered: number;
  named: number;
  /** Mean place over the engines naming you. */
  avgPosition: number | null;
}

export interface QuestionRow {
  text: string;
  tracked: boolean;
  /** One per check (same order as `checks`), null when that check didn't ask it. */
  cells: (HistoryCell | null)[];
}

export interface QuestionHistory {
  checks: HistoryCheck[];
  rows: QuestionRow[];
}

const key = (q: string): string => q.toLowerCase().replace(/\s+/g, " ").trim();

const stateOf = (status: AiTaskStatus, answered: boolean, position: number | null): EngineResult["state"] => {
  if (status === "posting" || status === "posted" || status === "asking") return "waiting";
  if (status !== "done") return "failed";
  if (!answered) return "no answer";
  return position === null ? "not named" : "named";
};

/** `runs`: finished AI checks, any order; the newest `max` are kept. */
export function questionHistory(
  runs: { id: string; createdAt: string; data: AiRunData }[],
  input: { known: KnownBusiness[]; you: { name: string; domain: string | null }; ignore?: Set<string>; tracked: string[]; max?: number },
): QuestionHistory {
  const kept = runs
    .filter((r) => r.data && Array.isArray(r.data.tasks) && Array.isArray(r.data.prompts))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(-(input.max ?? 6));
  const checks: HistoryCheck[] = kept.map((r) => ({ id: r.id, at: r.createdAt, engines: r.data.engines, mode: r.data.mode }));
  const byQuestion = new Map<string, { text: string; cells: (HistoryCell | null)[]; last: number }>();
  const row = (text: string) => {
    const k = key(text);
    let r = byQuestion.get(k);
    if (!r) {
      r = { text, cells: kept.map(() => null), last: -1 };
      byQuestion.set(k, r);
    }
    return r;
  };
  kept.forEach((run, c) => {
    const a = analyse(run.data, input.known, input.you, input.ignore ?? new Set());
    run.data.prompts.forEach((text, p) => {
      const engines = run.data.engines.map((engine): EngineResult => {
        const cell = a.cells.find((x) => x.prompt === p && x.engine === engine);
        if (!cell) return { engine, state: "failed", position: null, cited: false };
        return { engine, state: stateOf(cell.status, cell.answered, cell.position), position: cell.position, cited: cell.cited };
      });
      const named = engines.filter((e) => e.state === "named");
      const r = row(text);
      r.cells[c] = {
        engines,
        answered: engines.filter((e) => e.state === "named" || e.state === "not named").length,
        named: named.length,
        avgPosition: named.length ? Math.round((named.reduce((s, e) => s + (e.position ?? 0), 0) / named.length) * 10) / 10 : null,
      };
      r.last = c;
    });
  });
  const tracked = input.tracked.map((t) => key(t));
  const rows: QuestionRow[] = [];
  for (const text of input.tracked) {
    const k = key(text);
    if (rows.some((r) => key(r.text) === k)) continue;
    const r = byQuestion.get(k);
    rows.push({ text, tracked: true, cells: r?.cells ?? kept.map(() => null) });
  }
  [...byQuestion.values()]
    .filter((r) => !tracked.includes(key(r.text)))
    .sort((a, b) => b.last - a.last)
    .forEach((r) => rows.push({ text: r.text, tracked: false, cells: r.cells }));
  return { checks, rows };
}

/** How a question moved between its last two checks that asked it: more engines naming you, fewer, the same. */
export function trendOf(row: QuestionRow): "up" | "down" | "same" | null {
  const seen = row.cells.filter((c): c is HistoryCell => !!c && c.answered > 0);
  if (seen.length < 2) return null;
  const [before, now] = seen.slice(-2);
  const share = (c: HistoryCell) => c.named / c.answered;
  if (share(now) > share(before)) return "up";
  if (share(now) < share(before)) return "down";
  if (now.avgPosition !== null && before.avgPosition !== null && now.avgPosition !== before.avgPosition) return now.avgPosition < before.avgPosition ? "up" : "down";
  return "same";
}

/** The tracked list after a check asks `asked`: what was asked first, then the rest still tracked, at most 20. */
export function mergeTracked(asked: string[], tracked: string[], max = 20): string[] {
  const out: string[] = [];
  for (const q of [...asked, ...tracked]) {
    const t = q.replace(/\s+/g, " ").trim();
    if (t && !out.some((x) => key(x) === key(t))) out.push(t);
  }
  return out.slice(0, max);
}
