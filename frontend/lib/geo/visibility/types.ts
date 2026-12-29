/**
 * AI Visibility tracking — the shared vocabulary of "domain → its keywords → check every
 * keyword on each AI platform → report".
 *
 * Client-safe: the pages paint from these types and labels; the server modules beside this file
 * (keywords, platforms, store, runner, report) do the work.
 */

/** Every platform a keyword can be checked on, in display order. */
export type VisPlatform = "ai_mode" | "ai_overview" | "chatgpt" | "gemini" | "claude" | "perplexity";

/** Queued on DataForSEO (task_post → tasks_ready → task_get), flat-priced per task. */
export const QUEUED_PLATFORMS: readonly VisPlatform[] = ["ai_mode", "ai_overview", "chatgpt", "gemini"];
/** Asked one answer at a time through LLM Responses, priced per answer by the model. Optional. */
export const ANSWER_PLATFORMS: readonly VisPlatform[] = ["claude", "perplexity"];
export const ALL_PLATFORMS: readonly VisPlatform[] = [...QUEUED_PLATFORMS, ...ANSWER_PLATFORMS];
/** On by default. */
export const DEFAULT_PLATFORMS: readonly VisPlatform[] = QUEUED_PLATFORMS;

export const PLATFORM_LABEL: Record<VisPlatform, string> = {
  ai_mode: "Google AI Mode",
  ai_overview: "Google AI Overviews",
  chatgpt: "ChatGPT",
  gemini: "Gemini",
  claude: "Claude",
  perplexity: "Perplexity",
};

/** Short column headers for the keyword × platform table. */
export const PLATFORM_SHORT: Record<VisPlatform, string> = {
  ai_mode: "AI Mode",
  ai_overview: "AI Overview",
  chatgpt: "ChatGPT",
  gemini: "Gemini",
  claude: "Claude",
  perplexity: "Perplexity",
};

export const isPlatform = (value: unknown): value is VisPlatform => typeof value === "string" && (ALL_PLATFORMS as readonly string[]).includes(value);

/** Standard (≤ 45 min, cheapest) is the default for bulk runs; Priority (≤ 5 min) costs 2x. */
export type VisQueue = "standard" | "priority";

/** Where a keyword in the set came from. */
export type KeywordSource = "gsc" | "labs" | "discover" | "paste" | "fanout";

export const SOURCE_LABEL: Record<KeywordSource, string> = {
  gsc: "Search Console",
  labs: "Ranked keywords",
  discover: "Found by AI Visibility",
  paste: "Pasted",
  fanout: "From query fan-out",
};

/** One keyword of a saved set, with what its sources said about it. */
export interface VisKeyword {
  /** Folded for matching: lower case, NFKC, spaces collapsed. Unique per set. */
  key: string;
  /** As first seen (Search Console's spelling wins). */
  keyword: string;
  sources: KeywordSource[];
  /** Contains a brand term: kept and tagged, never dropped. */
  branded: boolean;
  /** The script-detected language ("ja", "ru", …), or null for Latin script (the market's language). */
  lang: string | null;
  /** Search Console, over the set's window: summed clicks/impressions, impression-weighted position. */
  impressions: number | null;
  clicks: number | null;
  position: number | null;
  /** Impressions when the keyword was last sent to a run: "re-check keywords whose impressions changed". */
  checkedImpressions: number | null;
  /** Search Console: not in the latest window any more (its numbers are from an earlier one). */
  gscStale?: boolean;
  /** DataForSEO Labs: search volume, the target's rank and ranking URL. */
  volume: number | null;
  rank: number | null;
  url: string | null;
  /** Labs `ai_overview_reference`: DataForSEO's SERP database saw the target cited in this keyword's AI Overview. */
  aioCited: boolean | null;
  /** Platform → when a result for it was last saved (ISO); kept after old check rows are pruned (./batch, ./findings). */
  checkedOn?: Partial<Record<VisPlatform, string>>;
  /** The newest of checkedOn. */
  checkedAt?: string | null;
}

/** A saved keyword set: one per Brain and target domain (the property's own, or a competitor's). */
export interface VisSet {
  id: string;
  scope: string;
  target: string;
  /** The target is the header property's own site (Search Console applies). */
  own: boolean;
  brand: string;
  /** Extra words that mark a keyword as branded, besides the brand itself. */
  brandTerms: string[];
  count: number;
  bySource: Partial<Record<KeywordSource, number>>;
  branded: number;
  /** The Search Console window the impressions cover. */
  gscRange: { startDate: string; endDate: string } | null;
  /** What the user chose to check: the top N (default 100) or all of them. Re-checks reuse it. */
  selection: Selection;
  /** The filters applied before the selection. */
  filter: KeywordFilter;
  /** Labs' total_count for the target (competitor / no Search Console): what "All N" means there. */
  labsTotal: number | null;
  /** How far down Labs' ranked list the set has fetched (its offset): the next fetch starts there. */
  labsFetched: number | null;
  createdAt: string;
  updatedAt: string;
}

/** Default the top queries (100), with every keyword as the other option. */
export interface Selection {
  mode: "top" | "all";
  top: number;
}

export const TOP_CHOICES = [50, 100, 250, 500] as const;
export const DEFAULT_SELECTION: Selection = { mode: "top", top: 100 };

/** The user's filters before a run. Every field optional; the default is every keyword. */
export interface KeywordFilter {
  branded?: "all" | "exclude" | "only";
  minImpressions?: number;
  /** Detected languages to keep ("latin" = the market's own script). Empty/absent = all. */
  langs?: string[];
  sources?: KeywordSource[];
  /** Free-text contains. */
  search?: string;
  /** Only keywords whose impressions changed since they were last checked (or never were). */
  changedOnly?: boolean;
}

/**
 * One keyword × platform outcome, ordered so a higher number is better and sorts first:
 * 3 cited (your page is a source) · 2 mentioned (named, not linked) · 1 absent (an answer, not you)
 * · 0 no answer (the platform showed no AI answer for the query) · -1 failed · -2 skipped.
 */
export type CheckState = 3 | 2 | 1 | 0 | -1 | -2;
export const STATE: { cited: 3; mentioned: 2; absent: 1; noAnswer: 0; failed: -1; skipped: -2 } = {
  cited: 3,
  mentioned: 2,
  absent: 1,
  noAnswer: 0,
  failed: -1,
  skipped: -2,
};

/**
 * Both "Cited" and "Named" are mentions (cited wins over named): 2 is "Named", as the tables and charts
 * say, so a CSV never reads as though a cited answer weren't a mention.
 */
export const STATE_LABEL: Record<CheckState, string> = {
  3: "Cited",
  2: "Named",
  1: "Absent",
  0: "No AI answer",
  [-1]: "Failed",
  [-2]: "Skipped",
};

/** A cited source in one answer: domain (no www), its first 1-based position and first URL. */
export interface CitedDomain {
  d: string;
  p: number;
  u: string;
}

/**
 * The parsed facts kept per answer — never the raw answer (~1 GB raw for 10,000 × 4). Short keys:
 * a 50,000-keyword run keeps 200,000 of these.
 */
export interface CheckFacts {
  /** An AI answer was there at all. */
  a: boolean;
  /** Your domain is a cited source. */
  c: boolean;
  /** Your brand or domain is named in the answer's text. */
  m: boolean;
  /** Your first citation position, 1-based. */
  p: number | null;
  /** Your cited URLs (≤ 5). */
  y: string[];
  /** Every cited domain (≤ 30), by first position. */
  d: CitedDomain[];
  /** A short excerpt of the answer (≤ 240 chars), for the row's detail. */
  x: string;
  /** ChatGPT's fan-out queries. */
  f?: string[];
  /** Brands the answer names (ChatGPT brand_entities). */
  b?: string[];
  /** AI Overviews check: your organic rank in the top 10 and its URL. */
  r?: number | null;
  ru?: string | null;
  /** ChatGPT's retrieved pool (lib/geo/grounding): absent = not known (no pool on this platform, or an older check). */
  g?: PoolFacts;
}

/**
 * What ChatGPT retrieved for an answer (the LLM Scraper's `search_results`: every page it read,
 * cited or not), kept small for the 200,000-row runs: the pool's size, your URLs in it and the
 * other domains in it that the answer did not cite (the cited ones are already in `d`).
 */
export interface PoolFacts {
  /** Distinct URLs retrieved; 0 = the answer reported no search results. */
  n: number;
  /** Your retrieved URLs (≤ 5). */
  y: string[];
  /** Retrieved domains not among the cited `d` (≤ 20), in retrieval order. */
  o: string[];
}

export type RunStatus = "posting" | "running" | "paused" | "stopping" | "stopped" | "done" | "error";

export const RUN_ACTIVE: readonly RunStatus[] = ["posting", "running", "stopping"];

export interface VisRun {
  id: string;
  setId: string;
  scope: string;
  target: string;
  brand: string;
  status: RunStatus;
  queue: VisQueue;
  platforms: VisPlatform[];
  locationName: string;
  languageCode: string;
  /** "all" — every keyword (after filters); "changed" — impressions changed since last checked. */
  kind: "all" | "changed";
  keywordCount: number;
  /** Checks that will be paid for (keywords × platforms minus skipped). */
  total: number;
  /** Checks with a result (done + failed). */
  done: number;
  failed: number;
  /** Checks not sent: language unsupported, or the run was stopped first. */
  skipped: number;
  /** Sent with no clear answer, and not listed as finished since: it may already have been charged, and may still be running. */
  unconfirmed: number;
  /** The card's total in USD. */
  estimate: number;
  /** What DataForSEO's `cost` fields add up to so far. */
  cost: number;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

/** Why a keyword was not sent to a platform. */
export interface SkippedCheck {
  key: string;
  keyword: string;
  platform: VisPlatform;
  reason: string;
}

/** Per platform totals of a run (the report's header cards and the trend). */
export interface PlatformSummary {
  platform: VisPlatform;
  checked: number;
  answered: number;
  cited: number;
  mentioned: number;
  absent: number;
  noAnswer: number;
  failed: number;
  skipped: number;
  /** Your share of every citation the answers gave (citations to you / all citations). */
  share: number;
  avgPosition: number | null;
}

export interface DomainShare {
  domain: string;
  /** Answers citing the domain. */
  citations: number;
  /** Distinct keywords. */
  keywords: number;
  share: number;
  byPlatform: Partial<Record<VisPlatform, number>>;
  isYou: boolean;
}

export interface RunSummary {
  runId: string;
  at: string;
  platforms: PlatformSummary[];
  /** All platforms together. */
  overall: { checked: number; cited: number; mentioned: number; share: number; keywordsCited: number; keywords: number };
  topDomains: DomainShare[];
  totalCitations: number;
  /** The run's check counts and DataForSEO's reported cost when it was summarised (kept after old check rows are pruned). */
  counts?: { total: number; done: number; failed: number; skipped: number; cost: number };
}

/** A row of the keyword × platform table. */
export interface KeywordRow {
  key: string;
  keyword: string;
  branded: boolean;
  lang: string | null;
  sources: KeywordSource[];
  impressions: number | null;
  clicks: number | null;
  position: number | null;
  volume: number | null;
  /** Platform → state and your citation position. Missing = not part of the run. Null state = still waiting. */
  checks: Partial<Record<VisPlatform, { s: CheckState | null; p: number | null }>>;
  /** How many platforms cite you. */
  citedOn: number;
  organicRank: number | null;
}

export interface GapRow {
  key: string;
  keyword: string;
  platform: VisPlatform;
  impressions: number | null;
  position: number | null;
  /** The competitors cited where you are not, by position. */
  competitors: CitedDomain[];
}

export interface CitedPageRow {
  url: string;
  citations: number;
  keywords: number;
  byPlatform: Partial<Record<VisPlatform, number>>;
  sample: string[];
}

export interface IdeaRow {
  query: string;
  /** Keywords whose ChatGPT answer fanned out to it. */
  count: number;
  from: string[];
  /** Fan-out query already in the keyword set. */
  tracked: boolean;
}

export interface TrendPoint {
  runId: string;
  at: string;
  kind: "all" | "changed";
  keywords: number;
  byPlatform: Partial<Record<VisPlatform, { cited: number; checked: number; share: number }>>;
  overallShare: number;
  cited: number;
  /** The run was stopped part-way: fewer keywords checked than the set holds. */
  stopped?: boolean;
}
