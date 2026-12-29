import type { BacklinkOverview } from "@/lib/backlinks/types";
import type { KeywordReport } from "@/lib/keywords/types";
import type { SerpAnalysis, SerpReport } from "@/lib/serp/types";

/**
 * Saved-run history: every SEO/GEO tool writes one row per successful run so the
 * user can reopen it later without re-spending API credits.
 *
 * The list endpoint returns metadata only (`HistoryItem`); the heavy `data` payload
 * is fetched per-row from /api/history/[id] when the user opens one.
 */

export type HistoryTool =
  | "keyword"
  | "serp"
  | "backlinks"
  | "domain"
  | "audit"
  | "aivis"
  | "brandperf"
  | "promptresearch"
  | "airesponses"
  | "llms"
  | "chat";

export interface HistoryItem {
  id: string;
  tool: HistoryTool;
  query: string;
  engine: string | null;
  location: string | null;
  language: string | null;
  title: string | null;
  subtitle: string | null;
  createdAt: string;
  /** The Brain the run was done in; "" = General. */
  scope?: string;
  /**
   * A small summary readable without `data` (lib/history/meta). Audits only for now; null for
   * every other tool and for a row saved before the column existed and not yet backfilled.
   */
  meta?: Record<string, unknown> | null;
}

/** What the SERP tool stores — the raw report plus the AI pass, if it ran. */
export interface SerpHistoryData {
  report: SerpReport;
  analysis?: SerpAnalysis | null;
}

/** Only the slice of a backlink run the drawer preview renders. */
export interface BacklinkHistoryData {
  overview: BacklinkOverview;
  analysis?: { verdict?: string; opportunities?: string[] } | null;
}

export interface HistoryDetail extends HistoryItem {
  data: KeywordReport | SerpHistoryData | BacklinkHistoryData | unknown;
}

export interface SaveHistoryInput {
  tool: HistoryTool;
  query: string;
  engine?: string | null;
  location?: string | null;
  language?: string | null;
  title?: string | null;
  subtitle?: string | null;
  data?: unknown;
  /**
   * Replace any earlier run with the same tool/query/engine/location/language in the same
   * Brain. Default true — re-running the same lookup should update the row, not pile up.
   */
  dedupe?: boolean;
  /**
   * The Brain this run belongs to (lib/brain/scope brainScopeOf; "" = General). Omit it inside
   * a request and it is taken from the selected-property cookie. A background job that saves
   * after its request has ended MUST pass it — captured when the job started.
   */
  scope?: string | null;
  /**
   * "auto" for a run nobody asked for just now — a scheduled refresh. The row is saved like any
   * other, but it is not the user doing something today, so the Brain does not record it as
   * a visit (it keeps what the user's own last run recorded).
   */
  trigger?: "member" | "auto";
  /**
   * The run's list summary (history.meta), so a list never has to read `data`. Small — a few
   * numbers and flags (lib/history/meta auditMetaOf), never report content.
   */
  meta?: Record<string, unknown> | null;
}

/**
 * A row in the local write-ahead buffer (node:sqlite) used while Postgres is
 * unavailable. `data` is still a JSON string here: the buffer stores it verbatim so it
 * can be handed straight to Postgres as jsonb on flush.
 */
export interface PendingHistoryRow {
  id: string;
  tool: HistoryTool;
  query: string;
  engine: string | null;
  location: string | null;
  language: string | null;
  title: string | null;
  subtitle: string | null;
  data: string;
  createdAt: string;
  dedupe: boolean;
  /** The Brain the run belongs to; "" = General. */
  scope: string;
  /** history.meta as a JSON string (like `data`), or null. */
  meta: string | null;
}

export interface HistoryStatus {
  /** Whether the embedded Postgres is currently reachable. */
  postgres: boolean;
  /** Rows still sitting in the local buffer, waiting to be flushed. */
  pending: number;
}
