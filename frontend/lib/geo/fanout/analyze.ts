/**
 * Query Fan-Out's read side and the Opportunities analysis. Server-only.
 *
 *  - queryRows: every fan-out query of a Brain as table rows, with "already tracked in AI
 *    Visibility" and the latest Knowledge Base coverage. Reads only; the first read of a Brain also
 *    runs the one-time backfill from its stored AI Visibility checks (free).
 *  - runCoverage (free): every fan-out query searched in the user's Knowledge Base by keywords
 *    alone (`queryVector: null`: no embeddings key is spent), rated covered / weak / not covered.
 *  - runOpportunities (asked first on the page): the weak and uncovered queries, grouped by the
 *    user's AI model into at most 15 opportunities, saved and reopened on the next visit. It's never
 *    paid for twice, and each AI call's answer is kept as it arrives (./paid). If it stops part-way,
 *    finishOpportunities pays only for what's missing, and keepOpportunities keeps what's there, free.
 */

import { spendHeld } from "@/lib/ai/no-spend";
import { getKbStats, listKbProperties } from "@/lib/kb/store";
import { DEFAULT_MARKET, type Market } from "@/lib/geo/visibility/service";
import { getSet, listRuns, loadKeywords } from "@/lib/geo/visibility/store";
import type { VisSet } from "@/lib/geo/visibility/types";
import { isNotSiteKb, kbPropertyFor } from "@/lib/kb/property";
import { searchKnowledgeBase } from "@/lib/kb/retrieve";
import { aiFailureMessage } from "@/lib/internal-links/readiness";
import type { ChatMessage } from "@/lib/ai/provider";
import { coverageOf, type CoverageAnalysis, type CoverageLevel, type CoverageRow, type FanoutQueryRow, type Opportunity, type OpportunityAnalysis } from "./model";
import { ANALYZE_MAX_TOKENS, MAX_OPPORTUNITIES, batchMessages, mergeMessages, parseMerged, planOpportunities, planTokens, rankOpportunities, readBatch, type OpportunityPlan, type PlanItem } from "./opportunities";
import { NOT_APPROVED, PaidRefused, changeOnce, continueOnce, discardWork, identityOf, isOnDisk, isRunningWork, ownWork, ownWorks, startOnce, stillApproved, type ApprovedAi, type Keeper, type PaidOwner, type PaidWork } from "./paid";
import { sameSiteKb } from "./kb";
import { backfillOnce, latestCoverage, newId, saveAnalysis } from "./store";
import { tableFor } from "./table";

/**
 * Fan-out queries one coverage run searches; past this, the most-searched ones go first and the rest
 * wait. Each is one keyword search (~12 ms over 2,000 chunks, measured): 2,000 is under half a minute.
 */
export const COVERAGE_MAX = 2000;

/** Every fan-out query of the Brain, joined with tracking and coverage. Runs the one-time backfill first. */
export async function queryRows(scope: string, trackedKeys: Set<string>): Promise<{ rows: FanoutQueryRow[]; coverage: CoverageAnalysis | null; backfilled: number }> {
  // The whole table is read here (the coverage search, AI chat): the backfill runs to the end first, in
  // its steps. The Queries and Opportunities pages drive it step by step instead (store backfillStep).
  const filled = await backfillOnce(scope).catch(() => ({ ran: false, rows: 0 }));
  const [table, coverage] = await Promise.all([tableFor(scope), latestCoverage(scope)]);
  const map = new Map<string, CoverageRow>((coverage?.rows ?? []).map((r) => [r.key, r] as const));
  return { rows: table.rows.map((r) => ({ ...r, tracked: trackedKeys.has(r.key), coverage: map.get(r.key) ?? null })), coverage, backfilled: filled.rows };
}

/**
 * queryRows for a site: "tracked" read from the Brain's own AI Visibility set for `target` (none: nothing
 * tracked). AI chat buys lookups with that set's brand and market, so a set that can't be read is an
 * error, never "no set".
 */
export async function siteRows(scope: string, target: string): Promise<Awaited<ReturnType<typeof queryRows>> & { set: VisSet | null }> {
  const set = target ? await getSet(scope, target) : null;
  const tracked = new Set((set ? await loadKeywords(set.id).catch(() => []) : []).map((k) => k.key));
  return { ...(await queryRows(scope, tracked)), set };
}

/**
 * The market the property's AI Visibility checks use (its newest run's), else United States / en. A
 * lookup can be bought for it, so runs that can't be read are an error, never "no runs".
 */
export async function marketFor(set: VisSet | null): Promise<Market> {
  if (!set) return DEFAULT_MARKET;
  const run = (await listRuns(set.id, 1))[0];
  return run ? { locationName: run.locationName, languageCode: run.languageCode } : DEFAULT_MARKET;
}

/** The Knowledge Base a property's queries are searched in. */
export interface KbUsed {
  /** Its name (a Search Console property), or null: there's none. */
  property: string | null;
  /** How many pages it holds (0 = none built yet). */
  pages: number;
  /**
   * Only when it was built under another form of the same website (`https://kelmio.example/` for
   * `sc-domain:kelmio.example`): the property that was asked about. The page says which one it searched.
   */
  insteadOf?: string;
  /** When it was last synced, for a Knowledge Base used instead. */
  lastSync?: string | null;
}

/**
 * The Knowledge Base a property's queries are searched in, and how many pages it holds (0 = none built yet).
 * The property's own, or else the same website's under another form of its property (./kb sameSiteKb):
 * never another website's, a Brain's or an X profile's.
 */
export async function kbOf(property: string | null): Promise<KbUsed> {
  // No site (none selected, or one the account no longer has) is no knowledge base. kbPropertyFor(null)
  // is the FIRST site's: its pages were searched, saved as this site's coverage and sent to the AI.
  if (!property || isNotSiteKb(property)) return { property: null, pages: 0 };
  const indexed = await listKbProperties().catch(() => []);
  let kb: string | null = null;
  try {
    kb = await kbPropertyFor(property);
  } catch {
    // No Search Console list (signed out): an index that already exists for the name still counts.
    kb = indexed.some((p) => p.property === property) ? property : null;
  }
  const own = kb ? (await getKbStats(kb)).pages : 0;
  if (kb && own) return { property: kb, pages: own };
  // Nothing under this exact property: the same website's, built while another form of it was selected.
  const other = sameSiteKb(property, indexed.filter((p) => !isNotSiteKb(p.property)));
  if (other) return { property: other.property, pages: other.pages, insteadOf: property, lastSync: other.lastSync };
  return { property: kb, pages: 0 };
}

export class AnalyzeRefused extends Error {
  constructor(
    readonly code: "no_kb" | "no_queries" | "no_coverage" | "nothing_open" | "price_changed" | "no_ai" | "ai_failed" | "unattended" | "unsaved" | "no_property" | PaidRefused["code"],
    message: string,
    readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** Search every fan-out query in the Knowledge Base (keywords only, free) and save the result. */
export async function runCoverage(scope: string, property: string | null): Promise<CoverageAnalysis> {
  const kb = await kbOf(property);
  if (!kb.property || !kb.pages) throw new AnalyzeRefused("no_kb", `No Knowledge Base has pages for ${property ?? "this site"} yet, under this property or another form of it. Build it first (Knowledge Base → Sync), then search again.`);
  const { rows } = await queryRows(scope, new Set());
  if (!rows.length) throw new AnalyzeRefused("no_queries", "There are no fan-out queries to search yet.");
  const todo = rows.slice(0, COVERAGE_MAX);
  const out: CoverageRow[] = [];
  for (const r of todo) {
    // queryVector: null — keyword search only. This step is free; an embeddings key is never spent here.
    const hits = await searchKnowledgeBase(kb.property, r.query, { k: 4, queryVector: null }).catch(() => []);
    out.push(coverageOf(r.key, r.query, hits));
  }
  const counts: Record<CoverageLevel, number> = { covered: 0, weak: 0, none: 0 };
  for (const c of out) counts[c.level]++;
  return saveAnalysis<CoverageAnalysis>(scope, "coverage", {
    id: newId(),
    createdAt: new Date().toISOString(),
    property: kb.property,
    kbPages: kb.pages,
    rows: out,
    counts,
    skipped: rows.length - todo.length,
  });
}

/** What "Analyze with AI" would send now: its calls, queries, and what is left out. */
export async function opportunityPlan(scope: string): Promise<{ plan: OpportunityPlan; coverage: CoverageAnalysis | null; rows: Map<string, FanoutQueryRow> }> {
  const [coverage, table] = await Promise.all([latestCoverage(scope), tableFor(scope)]);
  const rows = new Map(table.rows.map((r) => [r.key, r] as const));
  return { plan: planOpportunities(coverage, rows), coverage, rows };
}

/* ───────────────────────────── the AI step ───────────────────────────── */

/** What an analysis's record holds: everything needed to finish it, with the same batches, whatever has changed since. */
interface AnalysisOrder {
  site: string;
  coverageId: string;
  model: string;
  queries: number;
  skipped: number;
  /** The queries of each "batch" part, by its name. */
  batches: Record<string, PlanItem[]>;
  /** AI calls made so far. */
  calls: number;
  /** Paid answers that weren't the list they were asked for, as they came. */
  unusable: string[];
}
const MERGE = "merge";
/** The most an analysis's record takes: 300 queries with their pages, and up to seven answers. */
const ANALYSIS_ROOM = 1024 * 1024;

type Complete = (messages: ChatMessage[], opts: { maxTokens: number; temperature: number }) => Promise<string | null>;
interface AnalyzeWith {
  ai: { ready: boolean; label: string };
  complete: Complete;
  /** The AI model and size the price question showed. */
  approved?: ApprovedAi;
}

const todo = (work: PaidWork<AnalysisOrder>) => work.parts.filter((p) => p.state !== "kept");
const foundIn = (work: PaidWork<AnalysisOrder>): Opportunity[] => work.parts.filter((p) => p.name !== MERGE && p.state === "kept").flatMap((p) => p.data as Opportunity[]);

/** PaidRefused as the error the routes already answer. */
async function refusing<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    // An out-of-date card is the same to the page as a changed price: it shows the new one.
    if (err instanceof PaidRefused) throw new AnalyzeRefused(err.code === "stale" ? "price_changed" : err.code, err.message, err.work ? { work: err.work } : {});
    throw err;
  }
}

/** Nothing that spends runs without an AI model, or with nobody there to ask. */
function checkCanSpend(ai: { ready: boolean }): void {
  if (!ai.ready) throw new AnalyzeRefused("no_ai", "Pick an AI model or plan in Settings → API keys & models first.");
  // Defence in depth: the AI step spends, and nothing that spends runs with nobody there to ask.
  if (spendHeld()) throw new AnalyzeRefused("unattended", "Not run: the analysis uses your AI model, and nobody is here to approve it.");
}

export type AnalysisResult = OpportunityAnalysis & { joined?: boolean };

/**
 * The AI step, on the user's approval of `approvedCalls` (the card's number; a different plan
 * now — new queries since the card — is refused, nothing sent). Batches run one after another so a
 * plan's slot is not held twice. It stops at the first problem, and everything paid for so far is kept.
 */
export async function runOpportunities(input: AnalyzeWith & { scope: string; property?: string | null; site: string; approvedCalls: number; card?: string }): Promise<AnalysisResult> {
  // General isn't a site: its data is never analyzed as one.
  if (!input.scope || !input.site) throw new AnalyzeRefused("no_property", "Pick a property first: the analysis is about its site. Nothing was sent.");
  const { plan, coverage } = await opportunityPlan(input.scope);
  if (!coverage) throw new AnalyzeRefused("no_coverage", "Search your Knowledge Base first (free), then analyze with AI.");
  if (!plan.calls) throw new AnalyzeRefused("nothing_open", "Every fan-out query is covered by a page of yours: nothing to analyze.");
  if (plan.calls !== Number(input.approvedCalls)) throw new AnalyzeRefused("price_changed", "The number of AI calls changed since the card was shown. Review it again.", { calls: plan.calls });
  checkCanSpend(input.ai);
  if (!stillApproved(input.approved, input.ai.label, planTokens(plan, input.site))) throw new AnalyzeRefused("price_changed", NOT_APPROVED, { calls: plan.calls });
  const names = plan.batches.map((_, i) => `batch ${i + 1}`);
  const order: AnalysisOrder = {
    site: input.site,
    coverageId: coverage.id,
    model: input.ai.label,
    queries: plan.queries,
    skipped: plan.skipped,
    batches: Object.fromEntries(plan.batches.map((b, i) => [names[i], b])),
    calls: 0,
    unusable: [],
  };
  // Everything that changes the answers or the price, down to each message that would be sent.
  const identity = identityOf(["analysis", input.scope, input.site, coverage.id, input.ai.label, ANALYZE_MAX_TOKENS, plan.batches.map((b) => batchMessages(input.site, b))]);
  const property = input.property || null;
  return refusing(async () => {
    // No `await` from here until it has started: two requests at the same moment must not both start it.
    const begin = () => {
      try {
        return startOnce<AnalysisOrder, OpportunityAnalysis>({
          kind: "analysis",
          identity,
          scope: input.scope,
          property,
          target: input.site,
          order,
          parts: [...names, ...(names.length > 1 ? [MERGE] : [])].map((name) => ({ name, state: "waiting" as const })),
          room: ANALYSIS_ROOM,
          card: input.card,
          run: (keeper) => analyzeParts(keeper, input, plan.calls),
        });
      } catch (err) {
        // The same analysis stopped earlier without anything useful, so all of it is still to be done, at
        // exactly the price that was just approved. It goes on in the same record. Anything useful in it,
        // or anything that may have been charged, is first shown to the user, with what's left to pay.
        if (!(err instanceof PaidRefused) || err.code !== "waiting" || !err.work) throw err;
        const owner: PaidOwner = { scope: input.scope, property: property ?? "-", target: input.site };
        try {
          return continueOnce<AnalysisOrder, OpportunityAnalysis>(owner, "analysis", err.work, ANALYSIS_ROOM, (keeper) => analyzeParts(keeper, input, plan.calls), (work) => {
            if (todo(work).length !== plan.calls || work.parts.some((p) => p.state === "sent" || p.state === "kept")) throw err;
          });
        } catch (other) {
          // It belongs to a property this request doesn't name: it's still waiting there.
          throw other instanceof PaidRefused && other.code === "unknown_work" ? err : other;
        }
      }
    };
    const started = begin();
    const analysis = await started.done;
    return started.joined ? { ...analysis, joined: true } : analysis;
  });
}

/**
 * Finishes an analysis that stopped part-way, on the user's approval of the AI calls that are left:
 * only what's missing is paid for.
 */
export async function finishOpportunities(owner: PaidOwner, id: string, input: AnalyzeWith & { approvedCalls: number }): Promise<AnalysisResult> {
  checkCanSpend(input.ai);
  return refusing(async () => {
    const started = continueOnce<AnalysisOrder, OpportunityAnalysis>(owner, "analysis", id, ANALYSIS_ROOM, (keeper) => analyzeParts(keeper, input, Number(input.approvedCalls)), (work) => {
      const calls = todo(work).length;
      if (calls !== Number(input.approvedCalls)) throw new AnalyzeRefused("price_changed", "The number of AI calls changed since the card was shown. Review it again.", { calls });
      if (!stillApproved(input.approved, input.ai.label, tokensLeft(work))) throw new AnalyzeRefused("price_changed", NOT_APPROVED, { calls });
    });
    const analysis = await started.done;
    return started.joined ? { ...analysis, joined: true } : analysis;
  });
}

/** Makes the AI calls that are left, and never more than were approved. Then saves the analysis. */
async function analyzeParts(keeper: Keeper<AnalysisOrder>, { ai, complete }: AnalyzeWith, approved: number): Promise<OpportunityAnalysis> {
  const { work } = keeper;
  const { order } = work;
  const ended = (message: string): AnalyzeRefused => {
    // Nothing came back, so nothing was lost, and there's nothing to finish.
    const empty = !work.parts.some((p) => p.state === "kept" || p.state === "sent") && !order.unusable.length;
    if (empty) keeper.close();
    return new AnalyzeRefused("ai_failed", message, empty ? {} : { work: work.id });
  };
  for (let made = 0, part = todo(work)[0]; part; part = todo(work)[0]) {
    // A cut-off answer adds a call, which needs its own approval.
    if (made >= approved) throw ended(`${order.calls} AI calls were made, and what they found is kept. Finishing it takes ${todo(work).length} more, so it asks you first.`);
    const { name } = part;
    const messages = name === MERGE ? mergeMessages(order.site, foundIn(work)) : batchMessages(order.site, order.batches[name]);
    if (!order.model.split(" + ").includes(ai.label)) order.model = `${order.model} + ${ai.label}`;
    // It's on disk as sent before it is. If that can't be written, this throws, and it isn't sent.
    keeper.send(name);
    let text: string | null;
    try {
      text = await complete(messages as ChatMessage[], { maxTokens: ANALYZE_MAX_TOKENS, temperature: 0.3 });
    } catch (err) {
      keeper.failed(name, aiFailureMessage(err));
      throw ended(`The AI model could not answer: ${aiFailureMessage(err)}.`);
    }
    if (text == null) {
      keeper.failed(name, "No AI model is set up.");
      throw ended("No AI model is set up (Settings → API keys & models).");
    }
    made += 1;
    order.calls += 1;
    if (name === MERGE) {
      // A merge that can't be used is still done: the lists stay as they are, and it isn't paid for again.
      keeper.keep(name, parseMerged(text, foundIn(work), newId));
      continue;
    }
    const items = order.batches[name];
    const got = readBatch(text, items, newId);
    if (!got) {
      order.unusable.push(text.slice(0, 20_000));
      keeper.failed(name, "Its answer was not the list it was asked for.");
      const batches = work.parts.filter((p) => p.name !== MERGE);
      throw ended(
        `The AI model's answer for part ${batches.findIndex((p) => p.name === name) + 1} of ${batches.length} was not the list it was asked for, so the analysis stopped there (${order.calls} of ${work.parts.length} AI call${work.parts.length === 1 ? "" : "s"} made). ${foundIn(work).length ? "What was found before it is kept." : "Nothing was saved; you can try again."}`,
      );
    }
    if (got.left.length) {
      // Cut off: what it found is kept, and the queries it never got to are a part of their own.
      let rest = `${name}, the rest`;
      while (order.batches[rest]) rest += " again";
      order.batches[rest] = got.left;
      work.parts.splice(work.parts.findIndex((p) => p.name === name) + 1, 0, { name: rest, state: "waiting" });
      if (!work.parts.some((p) => p.name === MERGE)) work.parts.push({ name: MERGE, state: "waiting" });
    }
    keeper.keep(name, got.found);
    if (got.left.length) {
      throw ended(`The AI model's answer was cut off. What it found is kept, but ${got.left.length} quer${got.left.length === 1 ? "y is" : "ies are"} missing. You can finish the rest.`);
    }
  }
  return saveAnalysisOf(keeper);
}

/** The analysis a record makes, with what's missing from it. */
function analysisOf(work: PaidWork<AnalysisOrder>): OpportunityAnalysis {
  const { order } = work;
  const merged = work.parts.find((p) => p.name === MERGE);
  const list = merged?.state === "kept" && (merged.data as Opportunity[]).length ? (merged.data as Opportunity[]) : foundIn(work);
  const missing = todo(work);
  return {
    id: work.id,
    createdAt: new Date().toISOString(),
    coverageId: order.coverageId,
    model: order.model,
    calls: order.calls,
    queries: order.queries,
    skipped: order.skipped,
    opportunities: rankOpportunities(list),
    ...(missing.length ? { missing: { queries: missingQueries(work), merged: !missing.some((p) => p.name === MERGE) } } : {}),
  };
}
const missingQueries = (work: PaidWork<AnalysisOrder>): number => todo(work).reduce((n, p) => n + (p.name === MERGE ? 0 : work.order.batches[p.name].length), 0);

/** Saves it, then removes its record. It has the record's id, so saving it twice keeps one. */
async function saveAnalysisOf(keeper: Keeper<AnalysisOrder>): Promise<OpportunityAnalysis> {
  const analysis = analysisOf(keeper.work);
  if (!analysis.opportunities.length) throw new AnalyzeRefused("ai_failed", "The AI model did not return the list it was asked for. Nothing was saved; you can try again.", { work: keeper.id });
  try {
    await saveAnalysis<OpportunityAnalysis>(keeper.work.scope, "opportunities", analysis);
  } catch (err) {
    console.error("[fanout] could not save an analysis:", (err as Error)?.message ?? err);
    throw new AnalyzeRefused("unsaved", "The analysis is paid for, but it could not be saved on this computer. It's kept: save it again, free.", { work: keeper.id });
  }
  keeper.close();
  return analysis;
}

/** What the calls that are left may use, at most: each one's messages, and what it may write. A merge also reads what's still to be found. */
function tokensLeft(work: PaidWork<AnalysisOrder>): number {
  const left = todo(work);
  const of = (messages: { content: string }[]) => Math.round(messages.reduce((n, m) => n + m.content.length, 0) / 4) + ANALYZE_MAX_TOKENS;
  const toFind = left.filter((p) => p.name !== MERGE).length * MAX_OPPORTUNITIES;
  return left.reduce((n, p) => n + (p.name === MERGE ? of(mergeMessages(work.order.site, foundIn(work))) + Math.round((toFind * 450) / 4) : of(batchMessages(work.order.site, work.order.batches[p.name]))), 0);
}

/** An analysis that's running, or stopped and waiting for a person. */
export interface HeldAnalysis {
  id: string;
  state: "running" | "waiting";
  startedAt: string;
  model: string;
  /** AI calls made, and the ones still needed. */
  made: number;
  calls: number;
  /** What finishing it would send, at most (as for a whole analysis), and what each call may write. */
  tokens: number;
  maxOut: number;
  missing: { queries: number; merged: boolean };
  /** Calls that were cut off when the app stopped. They may have been charged. */
  cutOff: number;
  opportunities: Opportunity[];
  /** Paid answers that weren't a list, to read or copy. */
  unusable: string[];
  onDisk: boolean;
}

export function heldAnalyses(owner: PaidOwner): HeldAnalysis[] {
  return ownWorks<AnalysisOrder>(owner, "analysis").map((work) => {
    const left = todo(work);
    const running = isRunningWork(work.id);
    return {
      id: work.id,
      state: running ? "running" : "waiting",
      startedAt: work.startedAt,
      model: work.order.model,
      made: work.order.calls,
      calls: left.length,
      tokens: tokensLeft(work),
      maxOut: ANALYZE_MAX_TOKENS,
      missing: { queries: missingQueries(work), merged: !left.some((p) => p.name === MERGE) },
      cutOff: running ? 0 : work.parts.filter((p) => p.state === "sent").length,
      opportunities: foundIn(work),
      unusable: work.order.unusable,
      onDisk: isOnDisk(work.id),
    };
  });
}

/** Keeps what was found as the analysis, marked with what's missing. Free. The rest can't be finished after this. */
export async function keepOpportunities(owner: PaidOwner, id: string): Promise<OpportunityAnalysis> {
  return refusing(() => {
    const work = ownWork<AnalysisOrder>(owner, "analysis", id);
    if (!isRunningWork(id) && !foundIn(work).length) throw new AnalyzeRefused("ai_failed", "Nothing usable came back, so there's nothing to keep. You can copy what the AI sent, or discard it.", { work: id });
    return changeOnce<AnalysisOrder, OpportunityAnalysis>(owner, "analysis", id, "keep", (keeper) => saveAnalysisOf(keeper));
  });
}

/** Discards it for good. Only after someone was told what would be lost, and said yes. */
export const discardOpportunities = (owner: PaidOwner, id: string): Promise<void> => refusing(() => discardWork(owner, "analysis", id));
