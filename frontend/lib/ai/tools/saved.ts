/**
 * Paid research results kept where the pages keep theirs.
 *
 * A DataForSEO lookup made in AI chat used to live only in the chat: asking again paid again, and the
 * page's History drawer and its free "reopen last run" never saw it. Now a real (never sample) result
 * is filed in the same History row the page files — same tool key, query, engine, market, title and
 * payload shape, built by each tool from the route it mirrors — and read back for free:
 *
 *  - Saved in the chat's Brain (ctx, never args), not deduped (each paid run is kept, as audits are)
 *    and pruned to KEEP_PER_QUERY per query per Brain. Labelled for the user: the subtitle ends
 *    "· AI chat" (the drawer shows it) and meta.via says so for code.
 *  - Before the confirm card, a run of the same target + market (+ source / engine / brand) saved in
 *    this Brain within FRESH_DAYS answers instead: no card, nothing spent, the date in the headline and
 *    a note that tells the model to say so. `refresh: true` skips the saved copy and asks as always.
 *    Only when DataForSEO is set up: without a login the tools answer with sample data, as before.
 *
 *  - What the AI model wrote also records whose Brand Voice it was written with (lib/brand/used). It
 *    only answers for that exact property, or for any property in the Brain when it used none.
 *
 * The backlink and keyword GAPS are not here: their pages keep no History (they only remember the
 * comparison in the Brain), so there is no page row to share and a gap row filed under "backlinks" or
 * "domain" would open nothing in those drawers. Nor is AI Visibility's compare, for the same reason.
 *
 * AI Responses (./geox ai_responses) files its runs here too; Brand Performance's job files its own
 * row (lib/geo/brandperf-jobs, labelled the same way) and ./geox reads it back with findSaved.
 *
 * Server-only.
 */

import { brainScopeOf } from "@/lib/brain/scope";
import { brandMeta, brandUsed, canReuse, type BrandUsed } from "@/lib/brand/used";
import { REPORTS_KEPT } from "@/lib/geo/mentions/types";
import type { HistoryItem } from "@/lib/history/types";
import { bool, scopeOf, shortDate } from "./kit";
import { services } from "./services";
import type { ToolArgs, ToolContext, ToolParameterSchema } from "./types";

/** The History tools a chat lookup files into: the pages that keep a run per lookup. */
export type SavedTool = "backlinks" | "domain" | "keyword" | "serp" | "aivis" | "promptresearch" | "airesponses" | "brandperf";

/**
 * How long a saved run answers instead of a paid one. DataForSEO's backlink index, Labs domain
 * metrics and search volumes move monthly, so a week-old run is the same answer; a results page
 * and what AI assistants cite or say change day to day, so those stand for one day.
 */
export const FRESH_DAYS: Record<SavedTool, number> = {
  backlinks: 7,
  domain: 7,
  keyword: 7,
  promptresearch: 7,
  serp: 1,
  aivis: 1,
  airesponses: 1,
  brandperf: 1,
};

/** Paid runs kept per query per Brain; older ones are pruned (a backlink overview is ~100 KB). */
export const KEEP_PER_QUERY = 10;

/** meta.via on a row AI chat saved. */
export const SAVED_BY_CHAT = "ai-chat";

/** The name the user knows each page by, for the note. */
const PAGE: Record<SavedTool, string> = {
  backlinks: "Backlink Analyzer",
  domain: "Competitor Analysis",
  keyword: "Keyword Research",
  serp: "SERP Analyzer",
  aivis: "AI Visibility",
  promptresearch: "Prompt Research",
  airesponses: "AI Responses",
  brandperf: "Brand Performance",
};

/** How many of a tool's newest rows a lookup scans (list columns only, never `data`). */
const LOOKBACK = 500;
const DAY = 86_400_000;

/** The History row's lookup columns, exactly as the page files them. */
export interface SavedKey {
  tool: SavedTool;
  query: string;
  engine?: string | null;
  location?: string | null;
  language?: string | null;
  /**
   * For a result the AI model wrote: the property whose Brand Voice it has to have been written with,
   * or null for none. Left out, any run counts: nothing in it was written by the model.
   */
  brandSite?: string | null;
}

export interface SavedRun<T> {
  id: string;
  /** When it was saved (ISO). */
  at: string;
  tool: SavedTool;
  /** Saved by AI chat rather than by the page. */
  byChat: boolean;
  /** Whose Brand Voice anything the AI model wrote in it was written with. */
  brand: BrandUsed;
  data: T;
}

/** The `refresh` parameter, with how long a saved run stands for this tool. */
export function refreshParam(tool: SavedTool): ToolParameterSchema["properties"] {
  const days = FRESH_DAYS[tool];
  return {
    refresh: {
      type: "boolean",
      description: `Pay for fresh data (asked first) instead of answering free from a run of the same lookup saved in the page's History in the last ${days === 1 ? "day" : `${days} days`}. Only when the user asks to refresh.`,
    },
  };
}

/** Case and spacing do not make a different lookup ("Kelmio.example" = "kelmio.example"). */
const fold = (value: string | null | undefined): string => String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/**
 * The newest run of `key` saved in `scope` within the tool's FRESH_DAYS that `read` can answer from,
 * or null. Rows of other Brains never count, the same lookup in another market never counts.
 */
export async function findSaved<T>(key: SavedKey, scope: string, read: (data: unknown) => T | null): Promise<SavedRun<T> | null> {
  const s = services();
  const now = s.now();
  const since = now - FRESH_DAYS[key.tool] * DAY;
  const brain = brainScopeOf(scope);
  const rows: HistoryItem[] = await s.listRunHistory(key.tool, LOOKBACK);
  const hits = rows.filter((r) => {
    const at = Date.parse(r.createdAt);
    return (
      (r.scope ?? "") === brain &&
      fold(r.query) === fold(key.query) &&
      fold(r.engine) === fold(key.engine) &&
      fold(r.location) === fold(key.location) &&
      fold(r.language) === fold(key.language) &&
      (key.brandSite === undefined || canReuse(brandUsed(r.meta), key.brandSite)) &&
      Number.isFinite(at) &&
      at >= since
    );
  });
  // Newest first already; a row whose payload this tool cannot read (an older shape) is passed over.
  for (const hit of hits.slice(0, 3)) {
    const entry = await s.getRunHistory(hit.id);
    const data = entry ? read(entry.data) : null;
    if (data) return { id: hit.id, at: hit.createdAt, tool: key.tool, byChat: hit.meta?.via === SAVED_BY_CHAT, brand: brandUsed(hit.meta), data };
  }
  return null;
}

/**
 * The saved run a call may answer from, or null when it must pay: `refresh`, no DataForSEO login
 * (sample data, which spends nothing anyway) or nothing fresh enough. Never throws.
 */
export async function lookupSaved<T>(
  args: ToolArgs,
  ctx: ToolContext,
  key: SavedKey | null,
  read: (data: unknown) => T | null,
): Promise<SavedRun<T> | null> {
  if (!key?.query || ctx.demo || bool(args.refresh, false)) return null;
  if (!(await services().hasDataForSeoCredentials().catch(() => false))) return null;
  return findSaved(key, scopeOf(ctx), read).catch(() => null);
}

/**
 * For a tool whose confirm card runTool shows before run(): its spend hook and run() must agree on
 * the saved run (a row saved in between must not answer after a card was shown, or the other way
 * round), so the hook's lookup is kept against the call's own args object and run() takes it once.
 */
const PENDING = new WeakMap<ToolArgs, Map<string, Promise<SavedRun<unknown> | null>>>();

export function savedFor<T>(
  tool: string,
  args: ToolArgs,
  ctx: ToolContext,
  key: (args: ToolArgs, ctx: ToolContext) => SavedKey | null | Promise<SavedKey | null>,
  read: (data: unknown) => T | null,
): Promise<SavedRun<T> | null> {
  let byTool = PENDING.get(args);
  if (!byTool) PENDING.set(args, (byTool = new Map()));
  let pending = byTool.get(tool);
  if (!pending) {
    pending = Promise.resolve(key(args, ctx))
      .then((k) => lookupSaved(args, ctx, k, read))
      .catch(() => null);
    byTool.set(tool, pending);
  }
  return pending as Promise<SavedRun<T> | null>;
}

/** run()'s side of savedFor: the lookup the card was decided on (or a new one), used once. */
export function takeSaved<T>(
  tool: string,
  args: ToolArgs,
  ctx: ToolContext,
  key: (args: ToolArgs, ctx: ToolContext) => SavedKey | null | Promise<SavedKey | null>,
  read: (data: unknown) => T | null,
): Promise<SavedRun<T> | null> {
  const pending = savedFor(tool, args, ctx, key, read);
  PENDING.get(args)?.delete(tool);
  return pending;
}

/** What a headline adds when it answers from a saved run. */
export const savedTag = (saved: SavedRun<unknown> | null): string => (saved ? ` · saved on ${shortDate(saved.at)} (no credits used)` : "");

/**
 * The note builder for a result answered from a saved run: our own line first, outside the data
 * frame, telling the model what to say; the tool's own note after it, in the room that is left.
 */
export function savedNote(saved: SavedRun<unknown> | null, build: (max: number) => string): (max: number) => string {
  if (!saved) return build;
  const date = shortDate(saved.at);
  const line =
    `SAVED RUN — answered free from the ${PAGE[saved.tool]} History: saved on ${date}${saved.byChat ? " by AI chat" : " on the page"}, no credits used. ` +
    `Tell the user: "saved on ${date} (no credits used) — say 'refresh' to pay for fresh data". Never present it as live data.`;
  return (max) => `${line}\n${build(Math.max(300, max - line.length - 1))}`;
}

/**
 * File a paid result in the page's History, in the chat's Brain, labelled as AI chat's. Best-effort,
 * as on the pages: a History failure never fails a result the user already paid for. `brandSite`:
 * the property whose Brand Voice the AI model wrote it with (null: none), when the model wrote any of it.
 */
export async function keepRun(
  ctx: ToolContext,
  key: SavedKey,
  row: { title: string; subtitle: string; data: unknown; brandSite?: string | null },
): Promise<void> {
  if (ctx.demo || !key.query) return;
  const s = services();
  const scope = brainScopeOf(scopeOf(ctx));
  try {
    await s.saveRunHistory({
      tool: key.tool,
      query: key.query,
      engine: key.engine ?? null,
      location: key.location ?? null,
      language: key.language ?? null,
      title: row.title,
      subtitle: `${row.subtitle} · AI chat`,
      data: row.data,
      // Every paid run is kept (dedupe would delete the earlier one), bounded by the prune below.
      dedupe: false,
      scope,
      meta: { via: SAVED_BY_CHAT, conversationId: ctx.conversationId ?? null, ...(row.brandSite === undefined ? {} : brandMeta(row.brandSite)) },
    });
    // AI Visibility's page keeps more per lookup and shares these rows: a chat run must not trim them to less.
    await s.pruneRunHistory(key.tool, key.query, key.tool === "aivis" ? REPORTS_KEPT : KEEP_PER_QUERY, scope);
  } catch {
    // History is a convenience; the answer stands without it.
  }
}
