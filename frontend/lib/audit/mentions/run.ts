/**
 * Runs the AI Visibility scopes the user approved, inside that approval, and puts what came back
 * together for the report. The transport is passed in (`send`), so this file reaches nothing by itself:
 * the audit passes DataForSEO's live client (lib/audit/service), the tests a fake.
 *
 * Spending: every call reserves its ceiling on a SpendGuard set to the approved total before it is sent,
 * and a call that would pass it is not sent (the plan already priced every call at its cap, so this only
 * trips if something is wrong). It is also refused when the real cost so far, plus the ceilings of the
 * calls still out and of any call that ended without a cost, plus its own ceiling, would pass the
 * approval. The real cost DataForSEO reports for each call is added up as `spent`; a call with no cost
 * (timed out, cut off) is shown as "cost unknown, up to $x" (`unknownCost`), never as $0.
 *
 * Order: Site summary, Full site, Sections and Indexed pages run side by side (a few calls at a time);
 * Prompts behind pages runs last, for the most-cited pages those found. A page nobody cites has no
 * prompts to find, so none is looked up (and nothing is spent on it).
 */

import { normalizeAiScopes, type AuditAiScopesConfig } from "../config";
import type { AiPageRow, AiPagePrompts, AiPlatformCount, AiScopeId, AiScopeRun, AiScopesResult, AiSectionRow, AiVisibilityMention } from "../types";
import { crawlOrigin, indexedPages, sectionsToCheck, type CrawledPage } from "./pages";
import { parseMultiTargetMetrics, parseSearchMentions, parseTargetMetrics, parseTopPages, urlKey, type Metrics } from "./parse";
import { SpendGuard, URL_MATCH_NOTE, approvalMatches, planAiScopes } from "./plan";
import { fullSiteCall, pagePromptsCall, promptListCall, sectionUrl, summaryCall, urlBatchCalls, type AiCall, type AiMarket } from "./requests";

/**
 * What one call returned. `noResults`: DataForSEO's 40102, an empty answer (still billed).
 * `costUnknown`: the call ended with no cost (timed out, cut off, or no cost in the answer), so it may
 * have been billed up to its ceiling; `cost` is 0 then.
 */
export interface SendResult {
  ok: boolean;
  noResults?: boolean;
  result: unknown;
  cost: number;
  costUnknown?: boolean;
  error?: string;
}
export type Send = (path: string, payload: Record<string, unknown>) => Promise<SendResult>;

/** The prompt list, read into the shape the tab has always shown. */
export type ReadPromptList = (result: unknown, domain: string) => { mentions: AiVisibilityMention[]; total: number; totalVolume: number };

export interface AiRunInput {
  domain: string;
  config: Partial<AuditAiScopesConfig> | null | undefined;
  /** What the user approved (USD). */
  approved: number;
  /** The crawl's pages (for Sections and the fallback list of Indexed pages). */
  pages: readonly CrawledPage[];
  /** Search Console's pages with their impressions; null when no property is connected. */
  gsc: readonly { url: string; impressions: number }[] | null;
  send: Send;
  readPromptList: ReadPromptList;
  /** Calls in flight at once. DataForSEO allows 30; a few is plenty here. */
  concurrency?: number;
  onPhase?: (phase: string) => void;
}

export interface AiRunOutput {
  result: AiScopesResult;
  /** The prompt list, when it ran. */
  promptList: { mentions: AiVisibilityMention[]; total: number; totalVolume: number; cost: number } | null;
  promptListError: string | null;
}

/** Runs `tasks` with at most `limit` at once, in order of start. */
async function pool<T>(tasks: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const out: T[] = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const i = next++;
      out[i] = await tasks[i]();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, tasks.length)) }, worker));
  return out;
}

const addPlatforms = (into: AiPlatformCount[], from: AiPlatformCount[]) => {
  for (const p of from) {
    const at = into.find((x) => x.platform === p.platform);
    if (at) {
      at.mentions = Math.max(at.mentions, p.mentions);
      at.volume = Math.max(at.volume, p.volume);
    } else into.push({ ...p });
  }
  into.sort((a, b) => b.mentions - a.mentions);
};

/** The scopes the user picked but that won't run, each with the reason. */
export function notRun(raw: Partial<AuditAiScopesConfig> | null | undefined, note: string, moduleOn = true): Partial<Record<AiScopeId, AiScopeRun>> {
  const plan = planAiScopes(raw, moduleOn);
  return Object.fromEntries(plan.lines.map((l) => [l.scope, { state: "skipped", note, cost: 0, calls: 0 } satisfies AiScopeRun]));
}

export async function runAiScopes(input: AiRunInput): Promise<AiRunOutput> {
  const cfg = normalizeAiScopes(input.config);
  const plan = planAiScopes(cfg, true);
  const domain = input.domain;
  const market: AiMarket = plan.market;
  const guard = new SpendGuard(approvalMatches(input.approved, plan) ? input.approved : Math.min(input.approved, plan.total));
  const runs: Partial<Record<AiScopeId, AiScopeRun>> = {};
  for (const id of ["promptList", "summary", "fullSite", "sections", "exactPages", "pagePrompts"] as AiScopeId[]) {
    const picked = plan.lines.some((l) => l.scope === id);
    runs[id] = picked ? { state: "ran", cost: 0, calls: 0 } : { state: "off", cost: 0, calls: 0 };
  }
  const failures: Partial<Record<AiScopeId, string[]>> = {};
  const ok: Partial<Record<AiScopeId, number>> = {};
  const crawledUrls = input.pages.map((p) => p.url);
  // Folders are checked on the scheme and host the crawl found the site on, never the bare domain.
  const origin = crawlOrigin(crawledUrls, domain);

  /** Sends one call inside the approval; null when it was refused or failed (recorded on its scope). */
  const call = async (c: AiCall): Promise<SendResult | null> => {
    const run = runs[c.scope]!;
    if (!guard.take(c.ceiling)) {
      (failures[c.scope] ??= []).push("not sent: it would have gone past the amount you approved");
      return null;
    }
    let res: SendResult;
    try {
      res = await input.send(c.path, c.payload);
    } catch (err) {
      res = { ok: false, result: null, cost: 0, costUnknown: true, error: String((err as Error)?.message ?? err) };
    }
    // A call with no cost counts its ceiling as spent for every later check, and the report says so.
    const unknown = !!res.costUnknown || !Number.isFinite(res.cost);
    guard.settle(c.ceiling, unknown ? null : res.cost);
    run.cost = Math.round((run.cost + (unknown ? 0 : res.cost || 0)) * 1e6) / 1e6;
    if (unknown) {
      run.unknownCost = Math.round(((run.unknownCost ?? 0) + c.ceiling) * 1e6) / 1e6;
      run.unknownCalls = (run.unknownCalls ?? 0) + 1;
    }
    run.calls += 1;
    if (!res.ok) {
      (failures[c.scope] ??= []).push(res.error || "DataForSEO didn't answer");
      return null;
    }
    ok[c.scope] = (ok[c.scope] ?? 0) + 1;
    return res;
  };

  // ── what each scope found
  let promptList: AiRunOutput["promptList"] = null;
  let summary: AiScopesResult["summary"] = null;
  let summaryRead: Metrics | null = null;
  let fullSitePages: ReturnType<typeof parseTopPages> | null = null;
  let fullSiteRead: ReturnType<typeof parseTopPages> | null = null;
  const sectionRows: AiSectionRow[] = [];
  const exact = new Map<string, Metrics>();
  const exactRead = new Map<string, Metrics>();
  let exactList: AiScopesResult["exactList"] = null;
  let exactListSize = 0;

  const tasks: (() => Promise<void>)[] = [];
  const read = plan.read;
  /** Puts the folders' rows together once their calls are back. */
  let sectionFinish: (() => void) | undefined;

  if (cfg.promptList) {
    tasks.push(async () => {
      const c = promptListCall(domain, market);
      const res = await call(c);
      if (!res) return;
      const list = res.noResults ? { mentions: [], total: 0, totalVolume: 0 } : input.readPromptList(res.result, domain);
      promptList = { ...list, cost: res.cost };
    });
  }
  if (cfg.summary) {
    tasks.push(async () => {
      const res = await call(summaryCall(domain, market, false));
      if (res) {
        const m = res.noResults ? { mentions: 0, volume: 0, platforms: [] } : parseTargetMetrics(res.result);
        summary = { mentions: m.mentions, volume: m.volume, platforms: m.platforms, read: null };
      }
    });
    if (read)
      tasks.push(async () => {
        const res = await call(summaryCall(domain, market, true));
        if (res) summaryRead = res.noResults ? { mentions: 0, volume: 0, platforms: [] } : parseTargetMetrics(res.result);
      });
  }
  if (cfg.fullSite) {
    tasks.push(async () => {
      const res = await call(fullSiteCall(domain, market, cfg.fullSiteLimit, false));
      if (res) fullSitePages = res.noResults ? { pages: [], other: 0, total: 0 } : parseTopPages(res.result, domain);
    });
    if (read)
      tasks.push(async () => {
        const res = await call(fullSiteCall(domain, market, cfg.fullSiteLimit, true));
        if (res) fullSiteRead = res.noResults ? { pages: [], other: 0, total: 0 } : parseTopPages(res.result, domain);
      });
  }

  const sections = cfg.sections ? sectionsToCheck(cfg.sectionPaths, cfg.sectionCount, crawledUrls, domain) : [];
  if (cfg.sections) {
    if (!sections.length) runs.sections = { state: "skipped", note: "The crawl found no folder with two or more pages, and none was ticked.", cost: 0, calls: 0 };
    const urls = sections.map((s) => sectionUrl(origin, s.path));
    const found = new Map<string, Metrics>();
    const foundRead = new Map<string, Metrics>();
    for (const r of [false, ...(read ? [true] : [])]) {
      for (const c of urlBatchCalls("sections", urls, market, r)) {
        tasks.push(async () => {
          const res = await call(c);
          if (!res) return;
          const into = r ? foundRead : found;
          const zero = { mentions: 0, volume: 0, platforms: [] };
          if (c.path.endsWith("/multi_target_metrics/live")) {
            const got = res.noResults ? new Map<string, Metrics>() : parseMultiTargetMetrics(res.result);
            for (const k of c.keys ?? []) into.set(k.value, got.get(k.key) ?? zero);
          } else into.set(c.keys![0].value, res.noResults ? zero : parseTargetMetrics(res.result));
        });
      }
    }
    sectionFinish = () => {
      for (const s of sections) {
        const url = sectionUrl(origin, s.path);
        const m = found.get(url);
        if (!m) continue;
        sectionRows.push({ path: s.path, url, pages: s.pages, mentions: m.mentions, volume: m.volume, platforms: m.platforms, read: read ? (foundRead.get(url)?.mentions ?? null) : null });
      }
      sectionRows.sort((a, b) => b.mentions - a.mentions || b.volume - a.volume);
    };
  }

  if (cfg.exactPages) {
    const list = indexedPages(input.pages, input.gsc, domain, cfg.exactLimit);
    exactList = list.source;
    exactListSize = list.size;
    if (!list.urls.length) runs.exactPages = { state: "skipped", note: "The audit found no indexed page to check.", cost: 0, calls: 0 };
    for (const r of [false, ...(read ? [true] : [])]) {
      for (const c of urlBatchCalls("exactPages", list.urls, market, r)) {
        tasks.push(async () => {
          const res = await call(c);
          if (!res) return;
          const into = r ? exactRead : exact;
          const zero = { mentions: 0, volume: 0, platforms: [] };
          if (c.path.endsWith("/multi_target_metrics/live")) {
            const got = res.noResults ? new Map<string, Metrics>() : parseMultiTargetMetrics(res.result);
            for (const k of c.keys ?? []) into.set(k.value, got.get(k.key) ?? zero);
          } else into.set(c.keys![0].value, res.noResults ? zero : parseTargetMetrics(res.result));
        });
      }
    }
  }

  input.onPhase?.("AI visibility: what AI answers cite");
  await pool(tasks, input.concurrency ?? 4);
  sectionFinish?.();

  // ── pages, one row each: Full site's and Indexed pages' together
  const rows = new Map<string, AiPageRow>();
  const rowFor = (url: string): AiPageRow => {
    const k = urlKey(url);
    let row = rows.get(k);
    if (!row) {
      row = { url, mentions: 0, volume: 0, platforms: [], read: read ? 0 : null, readNotCited: false, from: [] };
      rows.set(k, row);
    }
    return row;
  };
  const fs = fullSitePages as ReturnType<typeof parseTopPages> | null;
  for (const p of fs?.pages ?? []) {
    const row = rowFor(p.url);
    row.mentions = Math.max(row.mentions, p.mentions);
    row.volume = Math.max(row.volume, p.volume);
    addPlatforms(row.platforms, p.platforms);
    row.from.push("fullSite");
  }
  for (const [url, m] of exact) {
    const row = rowFor(url);
    // Exact is a direct count for this one page: it wins over Full site's share of a top list.
    row.mentions = Math.max(row.mentions, m.mentions);
    row.volume = Math.max(row.volume, m.volume);
    addPlatforms(row.platforms, m.platforms);
    if (!row.from.includes("exactPages")) row.from.push("exactPages");
  }
  const readCounts = new Map<string, { url: string; read: number; volume: number }>();
  const fsr = fullSiteRead as ReturnType<typeof parseTopPages> | null;
  for (const p of fsr?.pages ?? []) readCounts.set(urlKey(p.url), { url: p.url, read: p.mentions, volume: p.volume });
  for (const [url, m] of exactRead) {
    const k = urlKey(url);
    const at = readCounts.get(k);
    if (!at || m.mentions > at.read) readCounts.set(k, { url, read: m.mentions, volume: m.volume });
  }
  for (const [k, r] of readCounts) {
    const row = rows.get(k);
    if (row) row.read = Math.max(row.read ?? 0, r.read);
  }
  const chatGptCites = (row: AiPageRow | undefined) => row?.platforms.find((p) => p.platform === "chat_gpt")?.mentions ?? 0;
  let readNotCited: AiScopesResult["readNotCited"] = null;
  if (read && (fsr || exactRead.size)) {
    readNotCited = [...readCounts.entries()]
      .filter(([k, r]) => r.read > 0 && chatGptCites(rows.get(k)) === 0)
      .map(([, r]) => r)
      .sort((a, b) => b.read - a.read || b.volume - a.volume);
    for (const r of readNotCited) rowFor(r.url).readNotCited = true;
    for (const r of readNotCited) {
      const row = rows.get(urlKey(r.url))!;
      row.read = Math.max(row.read ?? 0, r.read);
    }
  }
  const pages = [...rows.values()].sort((a, b) => b.mentions - a.mentions || b.volume - a.volume || (b.read ?? 0) - (a.read ?? 0));

  // ── prompts behind the most-cited pages
  const prompts: AiPagePrompts[] = [];
  if (cfg.pagePrompts) {
    const cited = pages.filter((p) => p.mentions > 0).slice(0, cfg.pagePromptPages);
    if (!cited.length) {
      runs.pagePrompts = {
        state: "skipped",
        note:
          !cfg.fullSite && !cfg.exactPages
            ? "Turn on Full site or Indexed pages: prompts are looked up for the pages they find cited. Nothing was spent on them."
            : "No page of the site was cited, so there were no prompts to look up. Nothing was spent on them.",
        cost: 0,
        calls: 0,
      };
    }
    input.onPhase?.("AI visibility: prompts behind pages");
    const found = await pool(
      cited.map((p) => async (): Promise<AiPagePrompts> => {
        const res = await call(pagePromptsCall(p.url, market, cfg.pagePromptLimit));
        if (!res) return { url: p.url, total: 0, prompts: [], error: failures.pagePrompts?.at(-1) ?? "It didn't run." };
        const page = res.noResults ? { total: 0, offset: 0, prompts: [] } : parseSearchMentions(res.result, p.url);
        return { url: p.url, total: page.total, prompts: page.prompts };
      }),
      input.concurrency ?? 4,
    );
    prompts.push(...found);
  }

  // ── how each scope went
  for (const id of Object.keys(runs) as AiScopeId[]) {
    const run = runs[id]!;
    if (run.state === "off" || run.state === "skipped") continue;
    const failed = failures[id] ?? [];
    if (!failed.length) continue;
    run.state = ok[id] ? "partial" : "failed";
    run.error = sentence(failed);
  }
  if (cfg.fullSite && fs && fs.other) {
    runs.fullSite!.note = `${fs.other.toLocaleString("en-US")} of the rows were other sites' pages in the same answers: billed by DataForSEO, and left out here.`;
  }
  if (cfg.exactPages && exactList && runs.exactPages?.state !== "skipped") {
    const shown = Math.min(exactListSize, cfg.exactLimit);
    runs.exactPages!.note = `${exactList === "gsc" ? "Pages with Search Console impressions" : "The crawl's indexable pages that answered 200 (no Search Console property was joined)"}: ${shown.toLocaleString("en-US")}${exactListSize > shown ? ` of ${exactListSize.toLocaleString("en-US")}, the cap you set` : ""}. ${URL_MATCH_NOTE}`;
  }
  if (cfg.sections && sections.length && runs.sections && runs.sections.state !== "skipped" && runs.sections.state !== "off") {
    runs.sections.note = `Folders checked on ${origin}. ${URL_MATCH_NOTE}`;
  }

  const summaryValue = summary as AiScopesResult["summary"];
  const sr = summaryRead as Metrics | null;
  if (summaryValue && sr) summaryValue.read = { mentions: sr.mentions, volume: sr.volume };

  return {
    result: {
      market,
      approved: input.approved,
      spent: guard.spent,
      ...(guard.unknownCalls ? { unknownCost: guard.unknown, unknownCalls: guard.unknownCalls } : {}),
      scopes: runs,
      summary: summaryValue,
      pages,
      fullSiteOther: fs?.other ?? 0,
      exactList,
      exactListSize,
      sections: sectionRows,
      readNotCited,
      prompts,
    },
    promptList,
    promptListError: cfg.promptList && !promptList ? sentence(failures.promptList ?? ["It didn't run."]) : null,
  };
}

/** One or more failures as a sentence: the first, and how many more. */
function sentence(failed: string[]): string {
  const first = cleanError(failed[0]);
  return failed.length > 1 ? `${first} (and ${failed.length - 1} more ${failed.length === 2 ? "call" : "calls"} failed)` : first;
}

/** A DataForSEO or network error as the user reads it. */
export function cleanError(raw: string): string {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (/not_configured/i.test(text)) return "DataForSEO isn't set up (Settings → API keys).";
  if (/timeout|timed out|aborted/i.test(text)) return "DataForSEO didn't answer in time.";
  if (/^not sent:/.test(text)) return text.charAt(0).toUpperCase() + text.slice(1) + ".";
  if (/fetch failed|ECONN|ENOTFOUND|network/i.test(text)) return "Couldn't reach DataForSEO.";
  const t = text.replace(/^dataforseo(?: task)? /i, "DataForSEO ").slice(0, 200);
  return t || "DataForSEO didn't answer.";
}
