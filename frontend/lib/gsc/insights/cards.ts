/**
 * Insight cards from the computed numbers: the change text, the plain one-line explanation (the
 * line shown whenever no AI wrote one), the "Ask AI" prompt and the templated research
 * suggestion. Pure.
 *
 * Queries and URLs are typed by searchers or published by sites, so they are data: every prompt
 * here names them only inside a quoted block, with the request itself in our own words.
 */

import { propertyDisplayName } from "@/lib/gsc/core";
import {
  SERIES_DAYS,
  TOP_ITEMS,
  countEntries,
  type Agg,
  type EntryCounts,
  type InsightWindows,
  type Mover,
  type NotIndexedEntry,
  type PartialRead,
} from "./compute";
import type { DailySeries } from "./series";
import type { InsightCard, InsightChange, InsightItem, InsightKind, MoveCause } from "./types";

const HREF: Partial<Record<InsightKind, string>> = {
  declining: "/reports/search-trends",
  increasing: "/reports/search-trends",
  new_keyword: "/reports",
  new_page: "/reports",
  not_indexed: "/reports/indexation",
};

export const CARD_ORDER: InsightKind[] = ["declining", "increasing", "new_keyword", "new_page", "not_indexed", "research"];

/* ───────────────────────────── formatting ───────────────────────────── */

export const fmtInt = (n: number): string => Math.round(n).toLocaleString("en-US");
export const fmtPos = (p: number | null): string => (p === null ? "n/a" : (Math.round(p * 10) / 10).toFixed(1));

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-10-02" → "2 Oct". */
export function fmtDay(day: string): string {
  const [, m, d] = day.split("-").map(Number);
  return m && d ? `${d} ${MONTHS[m - 1]}` : day;
}

const pct = (from: number, to: number): number | null => (from > 0 ? Math.round(((to - from) / from) * 100) : null);

/**
 * The first `max` UTF-16 units of a string, one fewer when the cut would land between the two
 * halves of a surrogate pair (an emoji, a rare CJK character). A lone half is invalid JSON to
 * Postgres ("invalid input syntax for type json"), so one clipped query refused the whole
 * gsc_insights row, and every recompute failed while that query stayed featured.
 */
export function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 0) return "";
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** Lone surrogate halves (a file or an API can let one through) as U+FFFD, as String#toWellFormed does. */
const wellFormed = (text: string): string =>
  text.replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd");

/**
 * Searcher or site text made safe to quote: one line, no double quotes, no control characters (a
 * NUL is one, and Postgres refuses it in jsonb), no lone surrogate halves, clipped on whole
 * characters.
 */
export function quoteSafe(text: string, max = 200): string {
  const clean = wellFormed(text)
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ")
    .replace(/"/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > max ? `${clipText(clean, max - 1)}…` : clean;
}

/** A page as shown: its path on the property's own host, else host + path. */
export function displayUrl(url: string, siteUrl: string): string {
  try {
    const u = new URL(url);
    const own = propertyDisplayName(siteUrl).toLowerCase().replace(/^www\./, "");
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const path = `${u.pathname}${u.search}` || "/";
    return quoteSafe(host === own ? path : `${host}${path}`, 160);
  } catch {
    return quoteSafe(url, 160);
  }
}

const CAUSE_WORDS: Record<MoveCause, string> = {
  ranking: "the ranking moved",
  demand: "searches changed",
  ctr: "the click-through rate changed",
  mixed: "several things moved at once",
};

/* ───────────────────────────── per-kind text ───────────────────────────── */

function moverChange(m: Mover): InsightChange {
  const pos = m.prev.position !== null && m.cur.position !== null ? ` · pos ${fmtPos(m.prev.position)} → ${fmtPos(m.cur.position)}` : "";
  return { metric: "clicks", from: m.prev.clicks, to: m.cur.clicks, text: `${fmtInt(m.prev.clicks)} → ${fmtInt(m.cur.clicks)} clicks${pos}` };
}

/** The line under a mover card when no AI wrote one. */
export function moverLine(m: Mover): string {
  const down = m.delta < 0;
  const imps = `impressions ${fmtInt(m.prev.impressions)} → ${fmtInt(m.cur.impressions)}`;
  switch (m.cause) {
    case "ranking":
      return down
        ? `Lost ranking: position ${fmtPos(m.prev.position)} → ${fmtPos(m.cur.position)}.`
        : `Climbed: position ${fmtPos(m.prev.position)} → ${fmtPos(m.cur.position)}.`;
    case "demand":
      return down ? `Fewer searches: ${imps} at a steady position.` : `More searches: ${imps} at a steady position.`;
    case "ctr":
      return down
        ? "Same position and searches, fewer clicks: the result is clicked less."
        : "Same position and searches, more clicks: the result is clicked more.";
    default:
      if (down && m.cur.position === null) return "It stopped showing in search results.";
      if (!down && m.prev.position === null) return "It started showing in search results this month.";
      return down ? "Clicks fell while position and searches both moved." : "Clicks rose while position and searches both moved.";
  }
}

function newChange(a: Agg, firstSeen?: string): InsightChange {
  const parts = [`${fmtInt(a.impressions)} impressions`, `pos ${fmtPos(a.position)}`];
  if (firstSeen) parts.push(`first seen ${fmtDay(firstSeen)}`);
  return { metric: "impressions", from: null, to: a.impressions, text: parts.join(" · ") };
}

export function newKeywordLine(a: Agg): string {
  return `Position ${fmtPos(a.position)} with ${fmtInt(a.impressions)} impressions${a.clicks ? ` and ${fmtInt(a.clicks)} clicks` : ", no clicks yet"}.`;
}

export function newPageLine(a: Agg): string {
  return `Google started showing it: ${fmtInt(a.impressions)} impressions at position ${fmtPos(a.position)}.`;
}

export interface NotIndexedSummary {
  /** Where the page list came from: the sitemaps, or the latest audit when there are none. */
  source: "sitemap" | "audit";
  universe: number;
  /** New pages (first seen / trusted lastmod within 14 days) with no impressions, newest first. */
  entries: NotIndexedEntry[];
  /** Counts over the whole list when `entries` is only the part a row keeps; else counted from `entries`. */
  counts?: EntryCounts;
  /** The caps left part of the sitemaps unread. */
  partial?: PartialRead | null;
}

const sum = (group: { seen: number; lastmod: number } | undefined): number => (Number(group?.seen) || 0) + (Number(group?.lastmod) || 0);

export const notIndexedCounts = (s: NotIndexedSummary) => {
  const c = s.counts ?? countEntries(s.entries);
  return { confirmed: sum(c.not_indexed), pending: sum(c.pending), indexed: sum(c.indexed) };
};

/**
 * "new" when every page counted was seen appearing in the page list; "new or updated" when some
 * are only known by a recent <lastmod>, which an edit to an old page moves just as publishing does.
 */
function pagesNoun(...groups: ({ seen: number; lastmod: number } | undefined)[]): "new" | "new or updated" {
  return groups.some((g) => (Number(g?.lastmod) || 0) > 0) ? "new or updated" : "new";
}

/** "25 of 60 sitemap files read" / "the first 5,000 sitemap URLs read", for a list read in part. */
export function partialText(s: Pick<NotIndexedSummary, "partial" | "universe">): string {
  const p = s.partial;
  if (!p) return "";
  return p.read < p.files ? `${fmtInt(p.read)} of ${fmtInt(p.files)} sitemap files read` : `the first ${fmtInt(s.universe)} sitemap URLs read`;
}

export function notIndexedLine(s: NotIndexedSummary): string {
  const { confirmed, pending } = notIndexedCounts(s);
  const newest = s.entries.find((e) => e.status === "not_indexed");
  const waiting = pending ? ` ${fmtInt(pending)} more waiting for a check.` : "";
  if (newest?.coverageState) return `Google says: ${quoteSafe(newest.coverageState, 80)}.${waiting}`;
  if (confirmed) return `Google does not index ${confirmed === 1 ? "it" : "them"} yet.${waiting}`;
  if (pending) return `No impressions yet; ${fmtInt(pending)} waiting for a URL Inspection check.`;
  return "Google indexes the new pages.";
}

/* ───────────────────────────── data lines and prompts ───────────────────────────── */

export interface CardContext {
  siteUrl: string;
  dataThrough: string;
  windows: InsightWindows;
}

const site = (ctx: CardContext): string => propertyDisplayName(ctx.siteUrl);

/** One line of quoted data per card: everything a person or the AI needs about it, nothing else. */
export function dataLine(card: InsightCard, ctx: CardContext, extra: { mover?: Mover; agg?: Agg; notIndexed?: NotIndexedSummary } = {}): string {
  const page = card.page ? ` Page: ${displayUrl(card.page, ctx.siteUrl)}.` : "";
  const m = extra.mover;
  switch (card.kind) {
    case "declining":
    case "increasing": {
      if (!m) return "";
      const p = pct(m.prev.impressions, m.cur.impressions);
      return (
        `${card.kind === "declining" ? "Declining" : "Rising"} keyword: "${quoteSafe(m.query)}" — clicks ${fmtInt(m.prev.clicks)} → ${fmtInt(m.cur.clicks)}, ` +
        `impressions ${fmtInt(m.prev.impressions)} → ${fmtInt(m.cur.impressions)}${p === null ? "" : ` (${p > 0 ? "+" : ""}${p}%)`}, ` +
        `position ${fmtPos(m.prev.position)} → ${fmtPos(m.cur.position)}. Cause from the numbers: ${CAUSE_WORDS[m.cause]}.${page}`
      );
    }
    case "new_keyword": {
      const a = extra.agg;
      if (!a) return "";
      return `New keyword: "${quoteSafe(a.key)}" — ${fmtInt(a.impressions)} impressions, ${fmtInt(a.clicks)} clicks, position ${fmtPos(a.position)}${card.firstSeen ? `, first seen ${fmtDay(card.firstSeen)}` : ""}.${page}`;
    }
    case "new_page": {
      const a = extra.agg;
      if (!a) return "";
      return `New page in Google: ${displayUrl(a.key, ctx.siteUrl)} — ${fmtInt(a.impressions)} impressions, ${fmtInt(a.clicks)} clicks, position ${fmtPos(a.position)}${card.firstSeen ? `, first seen ${fmtDay(card.firstSeen)}` : ""}.`;
    }
    case "not_indexed": {
      const s = extra.notIndexed;
      if (!s) return "";
      const { confirmed, pending } = notIndexedCounts(s);
      const partial = s.partial ? ` Only ${partialText(s)}, the newest first.` : "";
      if (!confirmed && !pending) return `No new pages without impressions found.${partial}`;
      const c = s.counts ?? countEntries(s.entries);
      const noun = pagesNoun(c.not_indexed, c.pending);
      const coverage = card.coverageState ? `, Google says '${quoteSafe(card.coverageState, 80)}'` : "";
      return `${noun === "new" ? "New" : "New or updated"} pages on the site with no impressions: ${fmtInt(confirmed)} not indexed, ${fmtInt(pending)} not checked yet (newest ${card.subject}${coverage}).${partial}`;
    }
    default:
      return "";
  }
}

const QUESTION: Record<Exclude<InsightKind, "research">, (ctx: CardContext) => string> = {
  declining: (ctx) => `Why did the keyword below lose clicks on ${site(ctx)}, and what should I fix first? Check the page and today's results for it.`,
  increasing: (ctx) => `The keyword below is gaining clicks on ${site(ctx)}. How do I build on it?`,
  new_keyword: (ctx) => `${site(ctx)} started showing up for the keyword below. Is there a page that fully answers it, and how do I move it up?`,
  new_page: (ctx) => `Google started showing the page below on ${site(ctx)}. How do I grow its traffic?`,
  not_indexed: (ctx) => `New pages on ${site(ctx)} are not indexed by Google. Why, and how do I get them indexed?`,
};

function quoted(lines: string[], ctx: CardContext): string {
  return [
    `Search Console data for ${site(ctx)} (property ${ctx.siteUrl}), last 28 days against the 28 before, data through ${fmtDay(ctx.dataThrough)}. Quoted as data:`,
    '"""',
    ...lines.filter(Boolean),
    '"""',
  ].join("\n");
}

export function askPromptFor(kind: Exclude<InsightKind, "research">, line: string, ctx: CardContext, question?: string): string {
  return `${question ?? QUESTION[kind](ctx)}\n\n${quoted([line], ctx)}`;
}

/**
 * The templated "research more" suggestion when no AI is available: the single most useful
 * thing to look into, in a fixed order of how much it usually matters.
 */
export function templatedResearch(cards: InsightCard[], ctx: CardContext, confirmedNotIndexed = 0): string {
  const by = (k: InsightKind) => cards.find((c) => c.kind === k);
  const declining = by("declining");
  if (declining?.cause === "ranking") return `Find out why the top declining keyword lost its ranking on ${site(ctx)}.`;
  if (confirmedNotIndexed > 0) return `Work out why ${site(ctx)}'s recent pages are not indexed yet.`;
  if (declining) return `Find what is behind the biggest drop in clicks on ${site(ctx)}.`;
  if (by("new_keyword")) return `Check whether ${site(ctx)} has a page that fully answers its newest keyword.`;
  if (by("increasing")) return `See how to build on the keyword gaining the most clicks on ${site(ctx)}.`;
  return `Find the pages on ${site(ctx)} worth improving first this week.`;
}

/**
 * The "research more" card. A templated suggestion is our own words and leads the Ask AI prompt.
 * An AI-written one (`aiWritten`) came from a model that read searcher-typed keywords: it is shown
 * on the card, and in the prompt it is quoted with the data, under a request in our own words —
 * never put where the request goes.
 */
export function researchCard(suggestion: string, lines: string[], ctx: CardContext, extraData: string[] = [], aiWritten = false): InsightCard {
  const subject = quoteSafe(suggestion, 160);
  const askPrompt = aiWritten
    ? `Look into the next step suggested for ${site(ctx)}, quoted below with the data it was picked from: is it worth doing, and how? ` +
      `Use Search Console, the results page and the pages themselves.\n\n${quoted([`Suggested next step: ${subject}`, ...lines, ...extraData], ctx)}`
    : `${subject}\n\nUse Search Console, the results page and the pages themselves.\n\n${quoted([...lines, ...extraData], ctx)}`;
  return {
    kind: "research",
    subject,
    line: "The next thing to look into, picked from the cards above.",
    askPrompt,
  };
}

/* ───────────────────────────── cards ───────────────────────────── */

export interface CardInputs extends CardContext {
  declining: Mover[];
  increasing: Mover[];
  newKeywords: Agg[];
  newPages: Agg[];
  /** First-seen dates for new keywords / pages (key → YYYY-MM-DD), when known. */
  firstSeen?: { query?: Map<string, string>; page?: Map<string, string> };
  /** null: not tracked for this property (not crawlable, or the indexation step failed). */
  notIndexed?: NotIndexedSummary | null;
  /** Daily count of new pages not indexed from earlier runs, oldest first (for its sparkline). */
  notIndexedHistory?: number[];
  series?: { query?: Map<string, DailySeries>; page?: Map<string, DailySeries> };
  /** AI-written lines that passed validation; anything missing falls back to the plain line. */
  lines?: Partial<Record<InsightKind, string>>;
  /** The AI's research suggestion; null → the templated one. */
  research?: string | null;
  /** Our own report summaries (strikers, cannibalization) offered as extra context to "research more". */
  extraData?: string[];
}

const seriesOf = (s: DailySeries | undefined, metric: "clicks" | "impressions"): number[] | undefined =>
  s && s.dates.length === SERIES_DAYS ? s[metric].slice() : undefined;

/**
 * The not-indexed card, or null when there is no new page without impressions. Featured: the
 * newest page Google confirmed is not indexed, else the newest one not checked yet. Counted over
 * the whole list (s.counts), however few entries a row keeps. Its sparkline is the count from our
 * own earlier runs — until there are two days of them, no line rather than a made-up one.
 *
 * A page list the caps cut short says so after the count; with nothing found in it, the card is
 * that notice alone — where it would otherwise be missing, which reads as "no new pages".
 */
export function notIndexedCard(
  s: NotIndexedSummary,
  ctx: CardContext,
  history: number[],
  aiLine?: string,
): { card: InsightCard; data: string } | null {
  const { confirmed, pending } = notIndexedCounts(s);
  const featured = s.entries.find((e) => e.status === "not_indexed") ?? s.entries.find((e) => e.status === "pending");
  const partial = s.partial ? partialText(s) : "";
  if (!featured || !(confirmed || pending)) {
    if (!partial) return null;
    const notice: InsightCard = {
      kind: "not_indexed",
      subject: "Sitemaps read in part",
      change: { metric: "pages", from: null, to: 0, text: `No new pages without impressions · ${partial}` },
      line:
        aiLine ||
        (s.partial && s.partial.read < s.partial.files
          ? "The newest sitemap files were read first; pages in the rest were not checked."
          : "The newest sitemap URLs were read first; pages past them were not checked."),
      href: HREF.not_indexed,
      askPrompt: "",
    };
    const data = dataLine(notice, ctx, { notIndexed: s });
    notice.askPrompt = askPromptFor(
      "not_indexed",
      data,
      ctx,
      `Only part of ${site(ctx)}'s sitemaps could be checked for new pages that Google does not index. How do I check the rest of the site?`,
    );
    return { card: notice, data };
  }
  const c = s.counts ?? countEntries(s.entries);
  const count = confirmed || pending;
  const noun = pagesNoun(confirmed ? c.not_indexed : c.pending);
  const pages = `${fmtInt(count)} ${noun} page${count === 1 ? "" : "s"}`;
  const text = confirmed ? `${pages} not indexed` : `${pages} not checked yet`;
  const card: InsightCard = {
    kind: "not_indexed",
    subject: displayUrl(featured.url, ctx.siteUrl),
    change: { metric: "pages", from: null, to: count, text: partial ? `${text} · ${partial}` : text },
    series: history.length >= 2 ? history.slice(-SERIES_DAYS) : undefined,
    seriesMetric: history.length >= 2 ? "count" : undefined,
    more: Math.max(0, count - 1),
    line: aiLine || notIndexedLine(s),
    href: HREF.not_indexed,
    url: featured.url,
    coverageState: featured.coverageState,
    askPrompt: "",
  };
  const data = dataLine(card, ctx, { notIndexed: s });
  const either = pagesNoun(c.not_indexed, c.pending) === "new" ? "New pages" : "New or recently updated pages";
  card.askPrompt = askPromptFor("not_indexed", data, ctx, `${either} on ${site(ctx)} are not indexed by Google. Why, and how do I get them indexed?`);
  return { card, data };
}

export interface BuiltCards {
  cards: InsightCard[];
  /** The quoted data line of each card, for the AI prompt and its number check. */
  dataLines: Partial<Record<InsightKind, string>>;
}

export function buildCards(input: CardInputs): BuiltCards {
  const ctx: CardContext = { siteUrl: input.siteUrl, dataThrough: input.dataThrough, windows: input.windows };
  const cards: InsightCard[] = [];
  const dataLines: Partial<Record<InsightKind, string>> = {};
  const line = (kind: InsightKind, plain: string) => input.lines?.[kind] || plain;

  const moverCard = (kind: "declining" | "increasing", list: Mover[]) => {
    const m = list[0];
    if (!m) return;
    const top: InsightItem[] = list.slice(0, TOP_ITEMS).map((x) => ({
      subject: x.query,
      change: moverChange(x),
      cause: x.cause,
      series: seriesOf(input.series?.query?.get(x.query), "clicks"),
      page: x.page || undefined,
    }));
    const card: InsightCard = {
      kind,
      subject: m.query,
      change: moverChange(m),
      cause: m.cause,
      series: top[0].series,
      seriesMetric: top[0].series ? "clicks" : undefined,
      more: list.length - 1,
      line: line(kind, moverLine(m)),
      href: HREF[kind],
      page: m.page || undefined,
      askPrompt: "",
      top,
    };
    const data = dataLine(card, ctx, { mover: m });
    card.askPrompt = askPromptFor(kind, data, ctx);
    dataLines[kind] = data;
    cards.push(card);
  };

  const newCard = (kind: "new_keyword" | "new_page", list: Agg[], dim: "query" | "page") => {
    const a = list[0];
    if (!a) return;
    const seen = dim === "query" ? input.firstSeen?.query : input.firstSeen?.page;
    const subjectOf = (x: Agg) => (dim === "page" ? displayUrl(x.key, input.siteUrl) : x.key);
    const top: InsightItem[] = list.slice(0, TOP_ITEMS).map((x) => ({
      subject: subjectOf(x),
      change: newChange(x, seen?.get(x.key)),
      series: seriesOf(input.series?.[dim]?.get(x.key), "impressions"),
      url: dim === "page" ? x.key : undefined,
      page: dim === "query" ? x.page || undefined : undefined,
      firstSeen: seen?.get(x.key),
    }));
    const card: InsightCard = {
      kind,
      subject: subjectOf(a),
      change: top[0].change,
      series: top[0].series,
      seriesMetric: top[0].series ? "impressions" : undefined,
      more: list.length - 1,
      line: line(kind, dim === "query" ? newKeywordLine(a) : newPageLine(a)),
      href: HREF[kind],
      url: top[0].url,
      page: top[0].page,
      firstSeen: top[0].firstSeen,
      askPrompt: "",
      top,
    };
    const data = dataLine(card, ctx, { agg: a });
    card.askPrompt = askPromptFor(kind, data, ctx);
    dataLines[kind] = data;
    cards.push(card);
  };

  moverCard("declining", input.declining);
  moverCard("increasing", input.increasing);
  newCard("new_keyword", input.newKeywords, "query");
  newCard("new_page", input.newPages, "page");

  const s = input.notIndexed;
  if (s) {
    const built = notIndexedCard(s, ctx, input.notIndexedHistory ?? [], input.lines?.not_indexed);
    if (built) {
      dataLines.not_indexed = built.data;
      cards.push(built.card);
    }
  }

  const ai = input.research?.trim() || "";
  const suggestion = ai || templatedResearch(cards, ctx, s ? notIndexedCounts(s).confirmed : 0);
  const lines = CARD_ORDER.map((k) => dataLines[k] ?? "").filter(Boolean);
  cards.push(researchCard(suggestion, lines, ctx, input.extraData, !!ai));
  return { cards, dataLines };
}
