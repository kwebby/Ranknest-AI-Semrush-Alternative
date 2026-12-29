import type { EngineChange, Market } from "@/lib/geo/fanout/history";
import type { BrandState, CoverageRow } from "@/lib/geo/fanout/model";
import type { AnswerLimits, SeenSearch } from "@/lib/geo/fanout/runs";
import type { FanoutAnswer, FanoutEngine } from "@/lib/geo/fanout/types";
import { keywordKey } from "@/lib/geo/visibility/keywords";
import type { BackfillState } from "./ui";

/** What a keyword's page works with. Pure. */

export interface SlimRun {
  id: string;
  at: string;
  market: Market | null;
  searches: number;
  brand: BrandState;
  cost: number;
  old: boolean;
  trimmed: boolean;
  engines: { engine: FanoutEngine; searches: number; failed: boolean; predicted: boolean }[];
}

export interface KeywordData {
  property: string | null;
  site: string;
  market: Market;
  backfill: BackfillState;
  limits: AnswerLimits;
  keyword: string;
  key: string;
  runs: SlimRun[];
  run: { id: string; at: string; market: Market | null; cost: number; old: boolean; trimmed: boolean; answers: FanoutAnswer[]; failed: { engine: FanoutEngine; message: string }[] } | null;
  runMissing: boolean;
  changes: EngineChange[];
  seen: SeenSearch[];
  tracked: string[];
}

export interface CoverageState {
  loading: boolean;
  kbPages: number;
  rows: Map<string, CoverageRow>;
  skipped: number;
}

/** Your brand in one saved answer, by the app's own rule. */
export const brandOfAnswer = (a: FanoutAnswer): BrandState => (a.predicted || (!a.text && !a.citations.length) ? "none" : a.brand.cited ? "cited" : a.brand.mentioned ? "named" : "absent");

/** What happened to a search since each engine's own previous run. Nothing for an engine that can't be compared. */
export function sinceLastRun(changes: readonly EngineChange[], key: string, engines: readonly FanoutEngine[]): { engine: FanoutEngine; word: string }[] {
  return engines.flatMap((engine) => {
    const c = changes.find((x) => x.engine === engine);
    if (c?.status === "first") return [{ engine, word: "First run" }];
    if (c?.status !== "compared") return [];
    const word = c.added.some((q) => keywordKey(q) === key) ? "New" : c.reworded.some((r) => keywordKey(r.to) === key) ? "Reworded" : "The same";
    return [{ engine, word }];
  });
}
