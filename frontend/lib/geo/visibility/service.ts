/**
 * AI Visibility tracking's service layer: what the routes under /api/geo/ai-visibility/track and AI
 * chat's ai_visibility_check / ai_visibility_report call, in-process. Server-only.
 *
 * The property and its Brain come from the header picker (the route's `property`, else the
 * rn_property cookie); a competitor is a typed target domain inside that Brain, never a second
 * property selector. Search Console reads are free; DataForSEO calls (Labs keyword lists, the
 * checks) run only after the user approved their exact price — this layer re-prices on the
 * server and refuses when the approved total no longer matches or the balance cannot cover it.
 */

import { brainScopeOf } from "@/lib/brain/scope";
import { hasDataForSeoCredentials } from "@/lib/dataforseo/client";
import { labsRankedKeywordsCost, roundUsd } from "@/lib/dataforseo/prices";
import { dfsBalance, dfsTaskPost } from "@/lib/dataforseo/tasks";
import { brandFromDomain, normalizeDomain } from "@/lib/geo/aivis-demo";
import { getAccessToken, searchAnalyticsRaw } from "@/lib/gsc/google";
import { listReports, reportBundle } from "@/lib/geo/mentions/reports";
import { storedQuestions } from "@/lib/geo/mentions/store";
import { balanceCovers, costCardText, estimateRun, type RunEstimate } from "./cost";
import {
  brandTermsFor,
  cleanKeyword,
  discoveredQuestions,
  facetCounts,
  gscKeywords,
  gscWindow,
  keywordKey,
  labsKeywords,
  markGscStale,
  mergeKeywords,
  parsePasted,
  retagBranded,
  selectKeywords,
  type KeywordInput,
  type LabsPage,
} from "./keywords";
import { planRun, startRun, type RunPlan } from "./runner";
import { deleteMentions, syncFindings } from "./findings";
import { answerModels } from "./models";
import * as store from "./store";
import type { KeywordFilter, Selection, VisKeyword, VisPlatform, VisQueue, VisSet } from "./types";
import { ALL_PLATFORMS, DEFAULT_PLATFORMS, isPlatform } from "./types";

/** "kelmio.example" from a Search Console property (sc-domain:…, a URL prefix). "" when it is not a site. */
export function domainOfProperty(property: string | null | undefined): string {
  const scope = brainScopeOf(property ?? "");
  const host = scope.split("/")[0];
  return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) ? host : "";
}

/** A typed competitor domain, cleaned: "https://www.Rival.com/x" → "rival.com". */
export function cleanTarget(raw: unknown): string {
  const d = normalizeDomain(String(raw ?? ""));
  // Every label real (not "a..b.com" or "-bad-.com"): a bad one would be priced and sent.
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i.test(d) && d.length <= 120 ? d : "";
}

export interface Market {
  locationName: string;
  languageCode: string;
}

export const DEFAULT_MARKET: Market = { locationName: "United States", languageCode: "en" };

export function marketOf(input: { locationName?: unknown; languageCode?: unknown }): Market {
  const location = String(input.locationName ?? "").trim();
  const language = String(input.languageCode ?? "").trim();
  return {
    // SERP and LLM Scraper tasks need one country: "Worldwide" is not a location there.
    locationName: location && !/^worldwide$/i.test(location) ? location.slice(0, 80) : DEFAULT_MARKET.locationName,
    languageCode: /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(language) ? language : DEFAULT_MARKET.languageCode,
  };
}

export function platformsOf(value: unknown): VisPlatform[] {
  const list = Array.isArray(value) ? value.filter(isPlatform) : [];
  const unique = ALL_PLATFORMS.filter((p) => list.includes(p));
  return unique.length ? unique : [...DEFAULT_PLATFORMS];
}

export const queueOf = (value: unknown): VisQueue => (value === "priority" ? "priority" : "standard");

export function selectionOf(value: unknown, fallback: Selection): Selection {
  const v = (value ?? {}) as Partial<Selection>;
  const top = Math.floor(Number(v.top));
  return { mode: v.mode === "all" ? "all" : v.mode === "top" ? "top" : fallback.mode, top: top >= 1 && top <= 60_000 ? top : fallback.top };
}

export function filterOf(value: unknown): KeywordFilter {
  const v = (value ?? {}) as KeywordFilter;
  const out: KeywordFilter = {};
  if (v.branded === "exclude" || v.branded === "only") out.branded = v.branded;
  const min = Math.floor(Number(v.minImpressions));
  if (min > 0) out.minImpressions = Math.min(min, 10_000_000);
  if (Array.isArray(v.langs)) out.langs = v.langs.map(String).filter((l) => /^[a-z]{2,8}$/.test(l)).slice(0, 20);
  if (Array.isArray(v.sources)) out.sources = v.sources.filter((s) => s === "gsc" || s === "labs" || s === "discover" || s === "paste" || s === "fanout");
  if (typeof v.search === "string" && v.search.trim()) out.search = v.search.trim().slice(0, 100);
  return out;
}

/* ───────────────────────────── the set ───────────────────────────── */

/** The set for the Brain's own site or a competitor of it, created on first use (an explicit action: load, paste, count, run). */
export async function setFor(scope: string, target: string, own: boolean): Promise<VisSet> {
  return store.ensureSet({ scope, target, own, brand: brandFromDomain(target) });
}

/** The set if it exists — what every read (a GET, a price) uses, so looking never creates one. */
export async function findSet(scope: string, target: string): Promise<VisSet | null> {
  return store.getSet(scope, target);
}

/** A competitor's set and everything checked for it, gone (asked first on the page). The site's own set is never deleted here. */
export async function removeCompetitorSet(set: VisSet): Promise<{ keywords: number; runs: number }> {
  if (set.own) throw new RunRefused("not_competitor", "Only a competitor's keywords can be removed this way.");
  if (await store.activeRunOf(set.id)) throw new RunRefused("run_active", "A run of these keywords is still going: stop it first.");
  const out = await store.deleteSet(set.id);
  await deleteMentions(set.scope, set.target).catch(() => 0);
  return out;
}

async function mergeInto(set: VisSet, inputs: KeywordInput[]): Promise<{ added: number; total: number }> {
  const rows = await store.loadKeywords(set.id);
  const map = new Map(rows.map((r) => [r.key, r] as const));
  const before = map.size;
  mergeKeywords(map, inputs, brandTermsFor(set.target, set.brand || brandFromDomain(set.target), set.brandTerms));
  // Only the rows this source touched are written: pasting three keywords must not rewrite 50,000.
  const touched = new Set(inputs.map((i) => keywordKey(cleanKeyword(i.keyword))));
  await store.saveKeywords(set.id, [...map.values()].filter((r) => touched.has(r.key)));
  return { added: map.size - before, total: map.size };
}

/**
 * Every query Search Console reports for the property over the last three months: free, paged
 * 25,000 rows at a time (lib/gsc/google.ts passes rowLimit and startRow straight through).
 */
export async function refreshFromSearchConsole(set: VisSet, siteUrl: string): Promise<{ rows: number; pages: number; added: number; total: number; stale: number }> {
  const token = await getAccessToken();
  if (!token) throw new Error("not_connected");
  const range = gscWindow();
  const out = await gscKeywords(async (startRow, rowLimit) => {
    const res = await searchAnalyticsRaw(token, siteUrl, { ...range, dimensions: ["query"], rowLimit, startRow, type: "web" });
    return res.rows;
  });
  const merged = await mergeInto(set, out.inputs);
  // A keyword the new window does not report keeps its old numbers but is marked "not in the
  // latest window", so it is never shown — or ranked — as a current one.
  const seen = new Set(out.inputs.map((i) => keywordKey(cleanKeyword(i.keyword))));
  const rows = await store.loadKeywords(set.id);
  const changed = markGscStale(rows, seen).filter((r, i) => !!r.gscStale !== !!rows[i].gscStale);
  await store.saveKeywords(set.id, changed);
  await store.updateSet(set.id, { gscRange: range });
  return { rows: out.rows, pages: out.pages, ...merged, stale: rows.filter((r) => r.sources.includes("gsc") && !seen.has(r.key)).length };
}

export function addPasted(set: VisSet, text: string): Promise<{ added: number; total: number }> {
  return mergeInto(set, parsePasted(text));
}

/** Query Fan-Out's "Check in AI Visibility": the chosen fan-out queries join the set, tagged "fanout". Free. */
export function addFanout(set: VisSet, queries: string[]): Promise<{ added: number; total: number }> {
  // Each stored query is ONE keyword as it is: never split like a pasted list ("a;b" stays one).
  const seen = new Set<string>();
  const inputs: { keyword: string; source: "fanout" }[] = [];
  for (const q of queries.slice(0, 1000)) {
    const keyword = cleanKeyword(String(q ?? ""));
    const key = keywordKey(keyword);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    inputs.push({ keyword, source: "fanout" });
  }
  return mergeInto(set, inputs);
}

/**
 * The questions the AI mentions database has for the target, free: its newest saved report in this
 * Brain (else any, whatever brand or market it was saved under) and every row "Get every mention" fetched.
 */
export async function addDiscovered(set: VisSet): Promise<{ added: number; total: number; found: boolean }> {
  const inputs: KeywordInput[] = [];
  // A failed lookup is an error: "nothing found" sends the user to pay for what may be saved already.
  const reports = await store.lookUp(() => listReports(set.target, set.scope));
  for (const row of [...reports.filter((r) => !r.otherBrain), ...reports.filter((r) => r.otherBrain)]) {
    const opened = await store.lookUp(() => reportBundle(row.id, set.target));
    const questions = discoveredQuestions(opened?.bundle);
    if (questions.length) {
      inputs.push(...questions);
      break;
    }
  }
  const fetched = await store.lookUp(() => storedQuestions(set.scope, set.target));
  for (const keyword of fetched) inputs.push({ keyword, source: "discover" });
  if (inputs.length) return { ...(await mergeInto(set, inputs)), found: true };
  return { added: 0, total: set.count, found: false };
}

/** One Labs Ranked Keywords page, its real cost included (Live; one task per call). */
async function labsPage(payload: Record<string, unknown>): Promise<LabsPage> {
  const [env] = await dfsTaskPost("/dataforseo_labs/google/ranked_keywords/live", [payload]);
  if (!env || env.statusCode !== 20000) throw new Error(`dataforseo task ${env?.statusCode ?? 0}: ${env?.statusMessage ?? "no answer"}`);
  const result = (env.result?.[0] ?? {}) as { total_count?: number; items?: unknown[] };
  return { totalCount: Number(result.total_count) || 0, items: (result.items ?? []) as LabsPage["items"], cost: env.cost };
}

/** Labs' price for looking up how many keywords the target ranks for: one call, one keyword. */
export const LABS_COUNT_COST = labsRankedKeywordsCost(1);

/** How many keywords Labs has for the target (its total_count): one paid call of one item, asked first. */
export async function countLabsKeywords(set: VisSet, market: Market, fetchPage = labsPage): Promise<{ total: number; cost: number }> {
  const page = await fetchPage({ target: set.target, location_name: market.locationName, language_code: market.languageCode, item_types: ["organic", "ai_overview_reference"], limit: 1, offset: 0 });
  await store.updateSet(set.id, { labsTotal: page.totalCount });
  return { total: page.totalCount, cost: page.cost };
}

/**
 * The target's ranked keywords down to position `wanted` of Labs' list (by search volume, paged
 * 1,000 per call), starting where the set's last fetch stopped — so the price quoted for "the rest"
 * (labsRankedKeywordsCost(wanted − fetched)) is exactly what is fetched. Paid; the caller asked first.
 * Labs lists a keyword twice when it is both an organic rank and an AI Overview reference; those
 * merge, so the set can hold fewer keywords than were fetched — `labsFetched`, not the count, says
 * how far down the list it went, and nothing re-quotes them.
 */
export async function fetchLabsKeywords(set: VisSet, market: Market, wanted: number, fetchPage = labsPage): Promise<{ added: number; total: number; cost: number; items: number; totalCount: number }> {
  const from = Math.max(0, set.labsFetched ?? 0);
  if (wanted <= from) return { added: 0, total: set.count, cost: 0, items: 0, totalCount: set.labsTotal ?? 0 };
  const out = await labsKeywords(fetchPage, set.target, { ...market, wanted, offset: from });
  const merged = await mergeInto(set, out.inputs);
  await store.updateSet(set.id, { labsTotal: out.totalCount, labsFetched: out.offset });
  return { ...merged, cost: roundUsd(out.cost), items: out.items, totalCount: out.totalCount };
}

export async function setBrandTerms(set: VisSet, terms: string[]): Promise<void> {
  const clean = [...new Set(terms.map((t) => t.trim().slice(0, 60)).filter(Boolean))].slice(0, 20);
  await store.updateSet(set.id, { brandTerms: clean });
  const rows = await store.loadKeywords(set.id);
  await store.saveKeywords(set.id, retagBranded(rows, brandTermsFor(set.target, set.brand || brandFromDomain(set.target), clean)));
}

/* ───────────────────────────── pricing ───────────────────────────── */

const balanceMemo: { at: number; value: number | null } = { at: 0, value: null };

/** The free DataForSEO balance (/v3/appendix/user_data), kept a minute; null when it cannot be read. */
export async function readBalance(opts: { fresh?: boolean } = {}): Promise<number | null> {
  if (!opts.fresh && Date.now() - balanceMemo.at < 60_000) return balanceMemo.value;
  let value: number | null = null;
  try {
    value = (await hasDataForSeoCredentials()) ? await dfsBalance() : null;
  } catch {
    value = null;
  }
  balanceMemo.at = Date.now();
  balanceMemo.value = value;
  return value;
}

export interface EstimateInput {
  set: VisSet;
  platforms: VisPlatform[];
  queue: VisQueue;
  filter: KeywordFilter;
  selection: Selection;
  kind: "all" | "changed";
  market: Market;
  /** The model each answer platform asks; resolved (cheapest web-searching) when left out. */
  models?: Record<string, string>;
  /**
   * "Re-check keywords already checked". Off (the default): both options draw only from keywords not
   * checked yet on every chosen platform — "Next 50" is the next 50 unchecked.
   */
  recheck?: boolean;
}

export interface OptionPrice {
  mode: "top" | "all";
  label: string;
  keywords: number;
  estimate: RunEstimate;
  /** Labs keywords still to fetch for this option (competitor sets). */
  labsToFetch: number;
  /** A Labs set not counted yet: "All" cannot be priced until the user counts the keywords. */
  needsCount?: boolean;
}

export interface EstimateResult {
  options: { top: OptionPrice; all: OptionPrice };
  chosen: OptionPrice;
  plan: Pick<RunPlan, "skipped" | "skippedByPlatform" | "unsupported"> & { keywords: number };
  card: ReturnType<typeof costCardText>;
  balance: number | null;
  covers: { ok: boolean; short: number };
  facets: ReturnType<typeof facetCounts>;
  /** The model each answer platform will ask (Claude / Perplexity), for the card. */
  models: Record<string, string>;
  /**
   * Over the filters, for the chosen platforms: keywords checked on each one that answers them, still
   * to do, answered by none of them; and (competitor sets) Labs keywords not fetched yet, all unchecked.
   */
  progress: RunPlan["progress"] & { notFetched: number; recheck: boolean };
  /** Earlier checks are still being brought in (first read after an update): the price may still drop. */
  catchingUp: boolean;
}

/**
 * Both options priced side by side — "Top N keywords" and "All N keywords" — for the platforms and
 * queue picked, plus the chosen one's exact plan and approval card. For a competitor (or a site
 * without Search Console) the keywords come from Labs, so each option includes what fetching its
 * keywords still costs (Labs' total_count is what "All" means there). Unless `recheck`, both options
 * leave out keywords already checked on every chosen platform: "Next 50 unchecked" / "All 380
 * unchecked" — the plan startApprovedRun sends is drawn the same way (./batch).
 */
export async function estimate(
  input: EstimateInput,
  opts: { languages?: (p: VisPlatform) => Promise<Set<string> | null>; balance?: number | null; models?: (platforms: VisPlatform[]) => Promise<Record<string, string>> } = {},
): Promise<EstimateResult> {
  // What came back since the last read counts as checked before anything is priced; a long first
  // back-fill carries on in the background and the card says so (startApprovedRun refuses meanwhile).
  // If that fails, nothing is priced or run: it could pay again for answers that are already back.
  const { catchingUp } = await store.lookUp(() => syncFindings(input.set.id));
  const keywords = await store.loadKeywords(input.set.id);
  const labsMode = !input.set.own || (!input.set.bySource.gsc && input.set.labsTotal != null);
  const needsCount = labsMode && input.set.labsTotal == null;
  const filtered = selectKeywords(keywords, input.filter, { mode: "all", top: 0 });
  const have = filtered.length;
  const topN = input.selection.top;
  const allN = labsMode && input.set.labsTotal != null ? Math.max(have, input.set.labsTotal) : have;
  const fetched = Math.max(0, input.set.labsFetched ?? 0);
  // The next batch: keywords already checked on every chosen platform are left out of both options.
  const skip = !input.recheck && input.kind !== "changed";
  const notFetched = labsMode && input.set.labsTotal != null ? Math.max(0, input.set.labsTotal - fetched) : 0;
  // Claude / Perplexity are priced at the model they will actually ask (the cheapest web-searching one).
  const answers = input.platforms.some((p) => p === "claude" || p === "perplexity");
  const models = input.models ?? (answers ? await (opts.models ?? answerModels)(input.platforms) : {});
  const priceOf = async (mode: "top" | "all"): Promise<{ price: OptionPrice; plan: RunPlan }> => {
    const sel: Selection = { mode, top: topN };
    const plan = await planRun(
      { keywords, filter: input.filter, selection: sel, kind: input.kind, platforms: input.platforms, queue: input.queue, languageCode: input.market.languageCode, models, skipChecked: skip },
      opts.languages ? { languages: opts.languages } : undefined,
    );
    // How many keywords the option checks. From Labs, "All" is its total_count and "Top N" at most
    // that; from Search Console, what the set already holds.
    const labsCap = input.set.labsTotal ?? Infinity;
    let labsToFetch: number;
    let missing: number;
    if (skip) {
      // Unchecked keywords held come first; Labs keywords not fetched yet (all unchecked) make up the
      // rest — exactly what startApprovedRun fetches before it plans the same batch again.
      const short = mode === "all" ? notFetched : Math.max(0, topN - plan.keywords.length);
      labsToFetch = labsMode ? Math.min(short, Math.max(0, labsCap - fetched)) : 0;
      missing = labsToFetch;
    } else {
      const wanted = labsMode ? (mode === "all" ? allN : Math.min(topN, Math.max(have, labsCap))) : mode === "all" ? have : Math.min(topN, have);
      // Exactly what fetchLabsKeywords will fetch: from where the last fetch stopped down to `wanted`.
      labsToFetch = labsMode ? Math.max(0, wanted - fetched) : 0;
      // Keywords Labs has not sent yet are priced as if each will be checked on every platform.
      missing = labsToFetch > 0 ? Math.max(0, wanted - plan.keywords.length) : 0;
    }
    const est = estimateRun({
      keywords: plan.keywords.length + missing,
      platforms: input.platforms,
      queue: input.queue,
      skipped: plan.skippedByPlatform,
      already: plan.alreadyByPlatform,
      labsKeywords: labsToFetch,
      models: models as Partial<Record<VisPlatform, string>>,
    });
    const n = plan.keywords.length + missing;
    const word = skip ? " unchecked" : "";
    const label =
      mode === "all"
        ? needsCount
          ? `All${word} keywords`
          : `All ${n.toLocaleString("en-US")}${word} keywords`
        : skip
          ? `Next ${n.toLocaleString("en-US")} unchecked keywords`
          : `Top ${n.toLocaleString("en-US")} keywords`;
    return {
      price: { mode, label, keywords: n, estimate: est, labsToFetch, ...(mode === "all" && needsCount ? { needsCount: true } : {}) },
      plan,
    };
  };
  const [top, all] = await Promise.all([priceOf("top"), priceOf("all")]);
  const chosen = input.selection.mode === "all" ? all : top;
  const balance = opts.balance !== undefined ? opts.balance : await readBalance();
  return {
    options: { top: top.price, all: all.price },
    chosen: chosen.price,
    plan: { skipped: chosen.plan.skipped.slice(0, 500), skippedByPlatform: chosen.plan.skippedByPlatform, unsupported: chosen.plan.unsupported, keywords: chosen.plan.keywords.length },
    card: costCardText(chosen.price.estimate, { target: input.set.target, skippedTotal: chosen.plan.skipped.length, balance }),
    balance,
    covers: balanceCovers(balance, chosen.price.estimate.total),
    facets: facetCounts(keywords),
    models,
    progress: { ...top.plan.progress, notFetched, recheck: !skip },
    catchingUp,
  };
}

export class RunRefused extends Error {
  constructor(
    public code: "price_changed" | "balance_short" | "nothing_to_check" | "not_configured" | "run_active" | "not_competitor" | "needs_count" | "catching_up" | "bad_target",
    message: string,
    public detail: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** One start at a time per set in this process: a second click waits, then finds the first run active. */
const startLocks = new Map<string, Promise<unknown>>();

/**
 * Start the run the user approved. The plan is priced again here; a total other than the one
 * approved (the set changed, a language list loaded) is refused so the user sees the new card;
 * so is a total the balance cannot cover, and a set that already has an active run (sending,
 * collecting, stopping or paused) — checked before any Labs call, and enforced by the database's
 * one-active-run index, so simultaneous starts can never create two runs. Labs keywords the option
 * needs are fetched first.
 */
export async function startApprovedRun(
  input: EstimateInput & { approvedTotal: number },
  opts: { fetchPage?: (p: Record<string, unknown>) => Promise<LabsPage>; models?: (platforms: VisPlatform[]) => Promise<Record<string, string>> } = {},
): Promise<{ runId: string; estimate: RunEstimate }> {
  const key = input.set.id;
  const before = startLocks.get(key) ?? Promise.resolve();
  const mine = before.catch(() => undefined).then(() => startLocked(input, opts));
  startLocks.set(key, mine);
  try {
    return await mine;
  } finally {
    if (startLocks.get(key) === mine) startLocks.delete(key);
  }
}

async function startLocked(
  input: EstimateInput & { approvedTotal: number },
  opts: { fetchPage?: (p: Record<string, unknown>) => Promise<LabsPage>; models?: (platforms: VisPlatform[]) => Promise<Record<string, string>> },
): Promise<{ runId: string; estimate: RunEstimate }> {
  if (!(await hasDataForSeoCredentials())) throw new RunRefused("not_configured", "AI Visibility checks need DataForSEO credentials (Settings → API Keys).");
  const active = await store.activeRunOf(input.set.id);
  if (active) throw new RunRefused("run_active", "These keywords already have a run going (or paused): follow it, stop it, or continue it first.", { runId: active });
  let set = (await store.getSetById(input.set.id)) ?? input.set;
  const answers = input.platforms.some((p) => p === "claude" || p === "perplexity");
  const models = input.models ?? (answers ? await (opts.models ?? answerModels)(input.platforms) : {});
  const priced = await estimate({ ...input, set, models }, { balance: await readBalance({ fresh: true }) });
  // Not while earlier checks are still coming in: the plan could re-check keywords already checked.
  if (priced.catchingUp) throw new RunRefused("catching_up", "Your earlier checks are still being brought in. Try again in a moment: nothing was spent.");
  if (priced.chosen.needsCount) throw new RunRefused("needs_count", "Count their keywords first to price this.");
  const total = priced.chosen.estimate.total;
  if (Math.abs(total - input.approvedTotal) > 0.000001) {
    throw new RunRefused("price_changed", "The price changed since the card was shown. Review it again.", { total, approved: input.approvedTotal });
  }
  if (!priced.covers.ok) {
    throw new RunRefused("balance_short", `Your DataForSEO balance cannot cover this run: it is $${(priced.balance ?? 0).toFixed(2)}, the run costs $${total.toFixed(2)}.`, { balance: priced.balance, total });
  }
  let labsCost = 0;
  if (priced.chosen.labsToFetch > 0) {
    const wanted = Math.max(0, set.labsFetched ?? 0) + priced.chosen.labsToFetch;
    labsCost = (await fetchLabsKeywords(set, input.market, wanted, opts.fetchPage)).cost;
    set = (await store.getSetById(set.id))!;
  }
  const keywords = await store.loadKeywords(set.id);
  const plan = await planRun({ keywords, filter: input.filter, selection: input.selection, kind: input.kind, platforms: input.platforms, queue: input.queue, languageCode: input.market.languageCode, models, skipChecked: !input.recheck });
  if (!plan.checks.some((c) => c.status === "pending")) throw new RunRefused("nothing_to_check", "No keyword is left to check with these filters.");
  await store.updateSet(set.id, { selection: input.selection, filter: input.filter });
  let runId: string;
  try {
    runId = await startRun({
      set,
      plan,
      platforms: input.platforms,
      queue: input.queue,
      locationName: input.market.locationName,
      languageCode: input.market.languageCode,
      kind: input.kind,
      models,
      // The card's total and DataForSEO's real cost both include the keyword list fetched for the run.
      approvedTotal: input.approvedTotal,
      extraCost: labsCost,
    });
  } catch (err) {
    if (err instanceof store.RunActiveError) throw new RunRefused("run_active", "These keywords already have a run going (or paused): follow it, stop it, or continue it first.");
    throw err;
  }
  return { runId, estimate: plan.estimate };
}

export type { VisKeyword };
