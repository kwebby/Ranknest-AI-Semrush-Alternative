/**
 * Server-side implementations of the chat tools.
 *
 * Each entry pairs a catalog meta with a JSON Schema (what the model is told it may
 * pass) and a `run` that calls the same service the corresponding page uses — the chat
 * never has its own data path, so a number quoted in chat always matches the report.
 *
 * Two conventions matter for behaviour:
 *  - A tool that CAN'T run returns a plain headline (see `hint`) instead of throwing,
 *    so the model gets an actionable sentence ("no property selected…") to relay rather
 *    than an error. Real failures are caught in `runTool` and summarised the same way.
 *  - `summary.note` is the field the model reads for content; headline/metrics/table are
 *    for the UI (the model gets the whole summary as JSON, capped at 6 000 characters by
 *    lib/ai/agent/loop summaryForModel, which drops table rows first). The research
 *    and Search Console tools put the top 30 rows (limit, up to 100) with the columns the page
 *    shows into the note, sized by ./rows withNote so the summary is sent whole; the card
 *    table stays eight rows, and export_table keeps the full list. The DataForSEO lookups
 *    take a location and a language, checked against the pages' own list (./locale).
 *
 * Tools that start and wait on work and make deliverables: ./audit, ./jobs, ./content, ./carousel,
 * ./llms, ./library, ./gsc. runTool enforces three rules for every tool: a metered call asks the user first, every time (a tool's `spend`, or
 * the tool itself through askToSpend — one card per kind of spend), Stop ends the call at once
 * (ctx.signal), and the full table behind a result is kept for export_table.
 *
 * Server-only.
 */

import { TOOL_META } from "./catalog";
import {
  brainForget,
  brainForgetParams,
  brainOpen,
  brainOpenParams,
  brainOverview,
  brainOverviewParams,
  brainRecent,
  brainRecentParams,
  brainRemember,
  brainRememberParams,
  brainSearch,
  brainSearchParams,
} from "./brain";
import { brainScopeOf } from "@/lib/brain/scope";
import { auditTools } from "./audit";
import { createCarouselTool } from "./carousel";
import { createThumbnailTool } from "./thumbnail";
import { contentTools } from "./content";
import { plannerTools } from "./planner";
import { docsTools } from "./docs";
import { insightTools, RESYNC_GAP_MS, syncedJustNow } from "./insight";
import { jobsxTools } from "./jobsx";
import { xdraftsTools } from "./xdrafts";
import { brandTools } from "./brand";
import { floweditTools } from "./flowedit";
import { flowimagesTools } from "./flowimages";
import { creativeTools } from "./creative";
import { geoxTools } from "./geox";
import { aivisTools } from "./aivis";
import { fanoutTools } from "./fanout";
import { competitiveTools } from "./competitive";
import { trendsTools } from "./trends";
import { appTools } from "./app";
import { scheduleTools } from "./schedule";
import { chatrunTools } from "./chatrun";
import { localTools } from "./local";
import { gscTools } from "./gsc";
import { jobWaitTool } from "./jobs";
import { asData, askToSpend, bool, clean, define, hint, isOwnProperty, num, offLimits, offLimitsHost, plural, refusalOf, rememberTable, status, stopped, type SpendRefusal } from "./kit";
import { isLocale, localeLabel, localeParams, resolveLocale, type Locale } from "./locale";
import { compactRows, pathOf, ROWS_DEFAULT, ROWS_MAX, sectionNote, shortUrl, withNote, type NoteSection, type RowCol } from "./rows";
import { libraryTools } from "./library";
import { keepRun, lookupSaved, refreshParam, savedFor, savedNote, savedTag, takeSaved, type SavedKey, type SavedRun } from "./saved";
import { llmsTxtTool } from "./llms";
import { services } from "./services";
import type {
  SpendAsk,
  ToolArgs,
  ToolContext,
  ToolDefinition,
  ToolExportTable,
  ToolMeta,
  ToolParameterSchema,
  ToolResult,
  ToolSpec,
  ToolSummary,
} from "./types";

import { BACKLINKS_OVERVIEW_CALLS, normalizeTarget } from "@/lib/backlinks/service";
import { gapCompetitors, GAP_MAX_COMPETITORS, normalizeDomain } from "@/lib/domain/service";
import { compactNumber, propertyDisplayName } from "@/lib/gsc/core";
import { aggregateByQuery, reportTakeaways } from "@/lib/gsc/reports";
import { AI_VISIBILITY_CALLS } from "@/lib/geo/aivis";
import { recordReport } from "@/lib/geo/mentions/local";
import { bundleHasContent } from "@/lib/geo/mentions/types";
import { brandFromDomain, normalizeDomain as aivisDomain } from "@/lib/geo/aivis-demo";
import { engineLabel } from "@/lib/serp/mappers";
import { postsUsd, searchUsd, upToUsd, usdWords, X_DATA_OFF, type XDataProvider } from "@/lib/x/data-provider";
import { accountPosts, knownUser } from "@/lib/x/people";
import { ABOUT_PEOPLE } from "@/lib/x/shapes";
import { GOOGLE_AI_MODE_PRICE, PRICES_CHECKED, usd } from "@/lib/dataforseo/prices";
import { REPORT_META, brandTokens, matchesBrand } from "@/lib/reports/meta";
import { crawlHref } from "@/lib/internal-links/saved";
import { searchKnowledgeBase } from "@/lib/kb/retrieve";
import { fetchPage } from "@/lib/kb/fetch";
import { webSearch } from "@/lib/ai/web-search";
import { ambientSignal, anySignal, withAmbientSignal } from "@/lib/ai/agent/signal";
import type { CannibalPage, IndexationPage, QueryPageRow, ReportData, ReportType, TrendRow } from "@/lib/gsc/types";
import type { AiVisBundle, AiVisReport, PromptResearchReport } from "@/lib/geo/types";
import type { BacklinkOverview } from "@/lib/backlinks/types";
import type { DomainOverview, GapKeywordRow } from "@/lib/domain/types";
import type { KeywordReport, KeywordRow } from "@/lib/keywords/types";
import { keywordPrice } from "@/lib/keywords/price";
import type { SerpReport, SerpRow } from "@/lib/serp/types";

/* ------------------------------------------------------------------ formatting */

const int = (value: unknown): string =>
  value == null || Number.isNaN(value) ? "—" : Math.round(Number(value)).toLocaleString("en-US");

const pct = (value: unknown): string =>
  value == null ? "—" : `${(100 * Number(value)).toFixed(1)}%`;

const text = (value: unknown): string => (value == null ? "—" : String(value));

const money = (value: unknown): string =>
  value == null ? "—" : `$${Math.round(Number(value)).toLocaleString("en-US")}`;

/* --------------------------------------------------------------- arg coercion */

/** First truthy argument as a string — mirrors `String(args.domain || ctx.property || "")`. */
function firstString(...values: unknown[]): string {
  for (const value of values) if (value) return String(value);
  return "";
}

/** Models pass array-ish arguments as either a real array or a comma-joined string. */
function toList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  if (typeof value === "string") {
    return value
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return [];
}

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

/* ------------------------------------------------------------------- helpers */

/*
 * hint() — a "can't do that (yet)" result — and define() live in ./kit, shared with the other
 * tool files.
 */

/**
 * The confirm card for a DataForSEO lookup — or null (nothing to ask) when no DataForSEO login is
 * set up: the services then answer with demo data, which spends nothing. `describe` returns null
 * too when the call cannot run (no target, a location the list does not know): run() then says why.
 */
const dataForSeoAsk =
  (
    describe: (args: ToolArgs, ctx: ToolContext) => Omit<SpendAsk, "spend"> | null | Promise<Omit<SpendAsk, "spend"> | null>,
    /** A fresh run of the same lookup saved in the page's History (./saved): it answers, so nothing to ask. */
    saved?: (args: ToolArgs, ctx: ToolContext) => Promise<SavedRun<unknown> | null>,
  ) =>
  async (args: ToolArgs, ctx: ToolContext): Promise<SpendAsk | null> => {
    const ask = await describe(args, ctx);
    if (!ask || !(await services().hasDataForSeoCredentials().catch(() => false))) return null;
    if (saved && (await saved(args, ctx))) return null;
    return { ...ask, spend: "dataforseo" };
  };

/** A result's raw data, marked with the History row it was read from when it cost nothing. */
const withSaved = <T extends object>(data: T, saved: SavedRun<unknown> | null): T =>
  saved ? { ...data, saved: { id: saved.id, at: saved.at } } : data;

/**
 * Any list of service rows as an export table: plain values (arrays joined), the column order of
 * the first row. A column whose values are objects (a SERP row's `extra`: channel, views, price…)
 * is spread one level into "extra.channel", "extra.views"… — every key any row has, in the order
 * first seen — where it used to be a column of empty cells; anything nested deeper is left out.
 * Explicit `keys` are kept as given. For export_table, which saves it whole.
 */
function tableOf(title: string, rows: readonly object[] | null | undefined, keys?: string[]): ToolExportTable | undefined {
  if (!rows?.length) return undefined;
  const all = rows as readonly Record<string, unknown>[];
  const isObject = (v: unknown): v is Record<string, unknown> => v != null && typeof v === "object" && !Array.isArray(v);
  const cell = (v: unknown): string | number | boolean | null =>
    v == null
      ? null
      : typeof v === "string" || typeof v === "number" || typeof v === "boolean"
        ? v
        : Array.isArray(v)
          ? v.filter((x) => x == null || typeof x !== "object").join("; ")
          : null;
  const columns: { header: string; read: (r: Record<string, unknown>) => unknown }[] = [];
  for (const key of keys ?? Object.keys(all[0]).filter((k) => !k.startsWith("_"))) {
    const nested = !keys && all.some((r) => isObject(r[key])) && all.every((r) => r[key] == null || isObject(r[key]));
    const inner = new Set<string>();
    if (nested) for (const r of all) for (const k of Object.keys((r[key] as Record<string, unknown> | null) ?? {})) if (!k.startsWith("_")) inner.add(k);
    if (!inner.size) {
      columns.push({ header: key, read: (r) => r[key] });
      continue;
    }
    for (const k of inner) columns.push({ header: `${key}.${k}`, read: (r) => (r[key] as Record<string, unknown> | null)?.[k] });
  }
  return { title, headers: columns.map((c) => c.header), rows: all.map((r) => columns.map((c) => cell(c.read(r)))) };
}

const GSC_NOT_CONNECTED =
  "Google Search Console isn't connected for this property. Authorize it in Properties.";
const NO_PROPERTY = "No Search Console property selected — connect one in Properties.";

/** How many rows a note lists: the `limit` argument, 30 by default, 100 at most. */
const limitOf = (args: ToolArgs): number => num(args.limit, ROWS_DEFAULT, 1, ROWS_MAX);

const LIMIT_PARAM = {
  limit: { type: "number" as const, description: `How many rows to list in the answer (default ${ROWS_DEFAULT}, at most ${ROWS_MAX}).` },
};

/** DataForSEO's 0-1000 rank as the Backlink Analyzer shows it: authority out of 100 ("DR"). */
const dr = (rank: number | null | undefined): string => (rank == null ? "—" : String(Math.round(rank / 10)));

const signedPct = (value: number | null | undefined): string =>
  value == null || !Number.isFinite(value) ? "—" : `${value > 0 ? "+" : ""}${Math.round(value)}%`;

const cpc = (value: number | null | undefined): string => (value == null ? "—" : `$${Number(value).toFixed(2)}`);

/** What a card adds about the market when the call is not the pages' default one. */
const marketOf = (locale: Locale): string => (locale.defaulted ? "" : ` Market: ${localeLabel(locale)}.`);

/** "a, b and c" counts: "3 competitors". */
const competitorsWord = (n: number): string => `${n} competitor${n === 1 ? "" : "s"}`;

/* --------------------------------------------------------------------- tools */

/*
 * Saved runs (./saved): each paid lookup below that has a page History is filed in that page's
 * row — the key and payload of the route it mirrors (named on each key) — and a fresh saved row of the
 * same lookup answers for free before any card. The `read*` functions take a stored payload only in
 * the shape the tool renders, never sample data.
 */

/** The Backlink Analyzer's row (app/api/backlinks/route.ts): target + mode, payload { overview }. */
const backlinksKey = (args: ToolArgs, ctx: ToolContext): SavedKey | null => {
  const target = normalizeTarget(firstString(args.domain, ctx.property), "domain");
  return target ? { tool: "backlinks", query: target, engine: "domain" } : null;
};
const readBacklinks = (data: unknown): BacklinkOverview | null => {
  const ov = (data as { overview?: BacklinkOverview } | null)?.overview;
  return ov && typeof ov.target === "string" && Array.isArray(ov.topAnchors) && !ov.demo ? ov : null;
};

const backlinksOverviewTool = define(
  "backlinks_overview",
  {
    type: "object",
    properties: {
      domain: {
        type: "string",
        description: "Domain to analyze (e.g. example.com). Defaults to the selected property.",
      },
      ...refreshParam("backlinks"),
    },
  },
  async (args, ctx) => {
    const target = normalizeTarget(firstString(args.domain, ctx.property), "domain");
    if (!target) return hint('Which domain? e.g. "backlinks for example.com".');

    const saved = await takeSaved("backlinks_overview", args, ctx, backlinksKey, readBacklinks);
    const data = saved?.data ?? (await services().backlinksOverview({ target, mode: "domain" }));
    if (!saved && !data.demo) {
      await keepRun(ctx, { tool: "backlinks", query: data.target, engine: data.mode }, {
        title: data.target,
        subtitle: `${data.referringDomains.toLocaleString()} ref domains · rank ${data.rank ?? "—"} · spam ${data.spamScore ?? "—"}`,
        data: { overview: data },
      });
    }
    const linked = data.dofollow + data.nofollow;
    const counts = (label: string, list: { label: string; count: number }[] | undefined) =>
      list?.length ? `${label}: ${list.slice(0, 6).map((x) => `${clean(x.label, 40)} ${int(x.count)}`).join(", ")}` : "";
    const history = data.history ?? [];
    const yearAgo = history.length > 12 ? history[history.length - 13] : history[0];
    const latest = history[history.length - 1];
    const summary = withNote(
      {
        headline: `${data.target}: DR ${dr(data.rank)} · ${int(data.backlinks)} backlinks from ${int(data.referringDomains)} referring domains${data.demo ? " (demo)" : ""}${savedTag(saved)}`,
        metrics: [
          { label: "backlinks", value: int(data.backlinks) },
          { label: "ref. domains", value: int(data.referringDomains) },
          { label: "domain rank (DR)", value: dr(data.rank) },
          { label: "spam score", value: data.spamScore == null ? "—" : `${data.spamScore}%` },
          { label: "new / lost ref. domains", value: `${int(data.newReferringDomains)} / ${int(data.lostReferringDomains)}` },
        ],
        table: {
          columns: ["Anchor", "Backlinks", "Ref. domains"],
          rows: data.topAnchors
            .slice(0, 5)
            .map((a) => [clean(a.anchor, 60) || "(empty)", int(a.backlinks), int(a.referringDomains)]),
        },
        link: { href: "/seo/backlinks", label: "Open Backlink Analyzer" },
      },
      savedNote(saved, (max) =>
        sectionNote(
          `BACKLINK PROFILE of ${data.target} (DataForSEO, ${data.generatedAt.slice(0, 10)}; DR = DataForSEO rank / 10, as the Backlink Analyzer shows it)`,
          [
            {
              lines: [
                `DR ${dr(data.rank)}/100 · spam score ${data.spamScore ?? "—"}% (lower is better)${data.health ? ` · link health ${data.health.score}/100 (${data.health.grade}, ${data.health.editorialPct}% editorial)` : ""}`,
                `Backlinks ${int(data.backlinks)} · referring domains ${int(data.referringDomains)} (${int(data.referringMainDomains)} main domains) · referring pages ${int(data.referringPages)} · referring IPs ${int(data.referringIps)} · subnets ${int(data.referringSubnets)}`,
                `Dofollow ${int(data.dofollow)} · nofollow ${int(data.nofollow)}${linked ? ` (${Math.round((100 * data.dofollow) / linked)}% dofollow)` : ""} · broken backlinks ${int(data.brokenBacklinks)} · broken pages ${int(data.brokenPages)}`,
                `Recently new / lost: ${int(data.newBacklinks)} / ${int(data.lostBacklinks)} backlinks · ${int(data.newReferringDomains)} / ${int(data.lostReferringDomains)} referring domains`,
                `First seen ${data.firstSeen ?? "—"}${data.info?.country ? ` · hosted in ${clean(data.info.country, 40)}` : ""}${latest && yearAgo && latest !== yearAgo ? ` · since ${yearAgo.date.slice(0, 7)}: backlinks ${int(yearAgo.backlinks)} → ${int(latest.backlinks)}, referring domains ${int(yearAgo.referringDomains)} → ${int(latest.referringDomains)}` : ""}`,
                counts("Link types", data.linkTypes),
                counts("Link attributes", data.linkAttributes),
                counts("Referring countries", data.countries),
                counts("TLDs", data.tld),
                counts("Site types", data.platformTypes),
                data.authorityBuckets?.length ? `Referring domains by authority (DR, top 1,000 by rank): ${data.authorityBuckets.map((b) => `${b.range} ${int(b.count)}`).join(", ")}` : "",
              ].filter(Boolean),
            },
            {
              title: "Top pages by referring domains:",
              lines: compactRows(data.topPages, [
                { h: "page", v: (p) => shortUrl(p.url), max: 90 },
                { h: "ref. domains", v: (p) => int(p.referringDomains) },
                { h: "backlinks", v: (p) => int(p.backlinks) },
                { h: "DR", v: (p) => dr(p.rank) },
                { h: "title", v: (p) => p.title, max: 60 },
              ]),
              empty: "(none returned)",
              share: 0.22,
            },
            {
              title: "Top anchors:",
              lines: compactRows(data.topAnchors, [
                { h: "anchor", v: (a) => a.anchor || "(empty)", max: 60 },
                { h: "backlinks", v: (a) => int(a.backlinks) },
                { h: "ref. domains", v: (a) => int(a.referringDomains) },
                { h: "dofollow domains", v: (a) => int(a.dofollowDomains) },
                { h: "spam", v: (a) => (a.spamScore == null ? "—" : `${a.spamScore}%`) },
              ]),
              empty: "(none returned)",
              share: 0.22,
            },
            {
              title: "Domains sharing the most referring domains:",
              lines: compactRows(data.competitors, [
                { h: "domain", v: (c) => c.domain, max: 60 },
                { h: "DR", v: (c) => dr(c.rank) },
                { h: "shared ref. domains", v: (c) => int(c.intersections) },
                { h: "backlinks", v: (c) => int(c.backlinks) },
                { h: "ref. domains", v: (c) => int(c.referringDomains) },
              ]),
              share: 0.18,
            },
            {
              title: "Monthly new / lost:",
              lines: (data.newLost ?? [])
                .slice(-6)
                .map((p) => `${p.date.slice(0, 7)}: referring domains +${int(p.newReferringDomains)} / −${int(p.lostReferringDomains)} · backlinks +${int(p.newBacklinks)} / −${int(p.lostBacklinks)}`),
            },
          ],
          max,
        )),
    );
    // Every anchor, as numbers: the table above shows five, formatted as text.
    return { raw: withSaved(data, saved), summary, export: tableOf(`Top anchors of ${data.target}`, data.topAnchors) };
  },
  { spend: dataForSeoAsk(
      (args, ctx) => {
        const target = normalizeTarget(firstString(args.domain, ctx.property), "domain");
        return target
          ? {
              title: `Backlink profile of ${clean(target, 80)}`,
              detail: `${BACKLINKS_OVERVIEW_CALLS} DataForSEO Backlinks calls: the summary, then its history, new and lost links and domains, referring domains, competitors, top pages and anchors.`,
            }
          : null;
      },
      (args, ctx) => savedFor("backlinks_overview", args, ctx, backlinksKey, readBacklinks),
    ) },
);

const backlinksGapTool = define(
  "backlinks_gap",
  {
    type: "object",
    properties: {
      domain: { type: "string", description: "Your domain. Defaults to the selected property." },
      competitors: {
        type: "array",
        items: { type: "string" },
        description: "One or more competitor domains.",
      },
      ...LIMIT_PARAM,
    },
    required: ["competitors"],
  },
  async (args, ctx) => {
    const target = normalizeTarget(firstString(args.domain, ctx.property), "domain");
    const competitors = toList(args.competitors).map((c) => normalizeTarget(c, "domain"));
    if (!target || !competitors.length) {
      return hint("I need your domain and at least one competitor domain.");
    }

    // The gap result carries no demo flag of its own: without a DataForSEO login it is the sample set.
    const s = services();
    const demo = !(await s.hasDataForSeoCredentials().catch(() => false));
    const data = await s.backlinksGap({ target, competitors, level: "domain" });
    const limit = limitOf(args);
    const summary = withNote(
      {
        headline: `${int(data.rows.length)} domains link to your competitors but not ${target}${demo ? " (demo)" : ""}`,
        metrics: [
          { label: "gap domains", value: int(data.rows.length) },
          { label: "competitors", value: String(competitors.length) },
        ],
        table: {
          columns: ["Referring domain", "DR", "Links to"],
          rows: data.rows.slice(0, 8).map((r) => [clean(r.domain, 60), dr(r.rank), clean(r.linksTo.join(", "), 80)]),
        },
        link: { href: "/seo/backlinks", label: "Open Backlink Gap" },
      },
      (max) =>
        sectionNote(
          `BACKLINK GAP: domains linking to ${clean(data.competitors.join(", "), 200)} but not ${target} (DataForSEO, strongest first; DR = rank / 10)`,
          [
            {
              lines: compactRows(data.rows.slice(0, limit), [
                { h: "domain", v: (r) => r.domain, max: 60 },
                { h: "DR", v: (r) => dr(r.rank) },
                { h: "backlinks", v: (r) => int(r.backlinks) },
                { h: "dofollow", v: (r) => int(r.dofollow) },
                { h: "spam", v: (r) => (r.spamScore == null ? "—" : `${r.spamScore}%`) },
                { h: "links to", v: (r) => r.linksTo.join(", "), max: 80 },
                { h: "first seen", v: (r) => r.firstSeen },
                { h: "country", v: (r) => r.country },
                { h: "type", v: (r) => r.platformTypes.join(", "), max: 30 },
              ]),
              empty: "(no gap domains)",
            },
            ...(data.rows.length > limit ? [{ lines: [`${int(data.rows.length - limit)} more in the full list (export_table saves all ${int(data.rows.length)}).`] }] : []),
          ],
          max,
        ),
    );
    return { raw: { ...data, demo }, summary, export: tableOf(`Backlink gap for ${target}`, data.rows) };
  },
  { spend: dataForSeoAsk((args, ctx) => {
      const target = normalizeTarget(firstString(args.domain, ctx.property), "domain");
      const competitors = toList(args.competitors);
      return target && competitors.length
        ? { title: `Backlink gap: ${clean(target, 80)} vs ${competitors.length} competitor${competitors.length > 1 ? "s" : ""}`, detail: "One DataForSEO Backlinks domain-intersection call." }
        : null;
    }) },
);

const KEYWORD_SOURCES = ["ai", "google", "bing", "amazon"] as const;
type KeywordSourceArg = (typeof KEYWORD_SOURCES)[number];
const KEYWORD_MATCHES = ["all", "questions", "phrase", "broad", "related"] as const;
type KeywordMatch = (typeof KEYWORD_MATCHES)[number];
const KEYWORD_INTENTS = ["informational", "navigational", "commercial", "transactional"] as const;

/** The Keyword Research page's "Questions" match: a keyword that starts like a question. */
const QUESTION_RE = /^(who|what|when|where|why|how|which|is|are|can|do|does|will|should|would|whose|whom)\b/;

const SOURCE_LABEL: Record<KeywordSourceArg, string> = { ai: "AI", google: "Google", bing: "Bing", amazon: "Amazon" };

/** What each source's DataForSEO card says it calls. */
const SOURCE_SPEND: Record<KeywordSourceArg, string> = {
  ai: "One DataForSEO AI Optimization call: AI-assistant search volume for about 30 keywords.",
  google: "Two DataForSEO Labs calls (keyword suggestions plus question ideas, with volume, difficulty, CPC and intent).",
  bing: "One DataForSEO Labs call (related Bing keywords with volume, difficulty and CPC).",
  amazon: "One DataForSEO Labs call (related Amazon keywords with Amazon search volume).",
};

/**
 * Which source a call runs on: the one named, else the page's own default (AI) — except that only
 * Google rows carry intent (an intent filter means Google), and the AI source with no AI model
 * could only price the seed itself.
 */
function keywordSourceOf(args: ToolArgs, aiReady: boolean): { source: KeywordSourceArg; why: string } {
  const asked = typeof args.source === "string" ? args.source.toLowerCase() : "";
  if ((KEYWORD_SOURCES as readonly string[]).includes(asked)) return { source: asked as KeywordSourceArg, why: "" };
  if (keywordIntentOf(args)) return { source: "google", why: "Google, the only source whose keywords carry intent" };
  if (!aiReady) return { source: "google", why: "Google, since the AI source needs an AI model to suggest the keywords" };
  return { source: "ai", why: "" };
}

const keywordIntentOf = (args: ToolArgs): (typeof KEYWORD_INTENTS)[number] | null => {
  const v = typeof args.intent === "string" ? args.intent.toLowerCase() : "";
  return (KEYWORD_INTENTS as readonly string[]).includes(v) ? (v as (typeof KEYWORD_INTENTS)[number]) : null;
};

/** Keyword Research's row (app/api/keywords/research/route.ts): seed + source + market, payload the report. */
const readKeywords = (data: unknown): KeywordReport | null => {
  const r = data as KeywordReport | null;
  return r && typeof r.seed === "string" && Array.isArray(r.rows) && r.totals && !r.demo ? r : null;
};

const keywordResearchTool = define(
  "keyword_research",
  {
    type: "object",
    properties: {
      seed: { type: "string", description: "Seed keyword or topic to expand." },
      source: {
        type: "string",
        enum: KEYWORD_SOURCES,
        description: "Data source (default ai, as on the Keyword Research page; google for KD, CPC, intent and questions).",
      },
      match: { type: "string", enum: KEYWORD_MATCHES, description: "Keep only questions, phrase (contains the seed), broad (all seed words) or related (none of them). Default all." },
      intent: { type: "string", enum: KEYWORD_INTENTS, description: "Keep only one search intent (Google source)." },
      min_volume: { type: "number", description: "Keep only keywords with at least this monthly volume." },
      ...LIMIT_PARAM,
      ...localeParams(),
      ...refreshParam("keyword"),
    },
    required: ["seed"],
  },
  async (args, ctx) => {
    // Models routinely call this with `keyword` instead of `seed` — accept both.
    const seed = firstString(args.seed, args.keyword).trim();
    if (!seed) return hint("Give me a seed keyword to research.");
    const locale = await resolveLocale(args, "/seo/keyword-research");
    if (!isLocale(locale)) return locale;

    const s = services();
    const [dfs, ai] = await Promise.all([s.hasDataForSeoCredentials().catch(() => false), s.aiConfigured().catch(() => false)]);
    const { source, why } = keywordSourceOf(args, ai);
    const label = clean(seed, 80);
    // The model suggests the AI source's keywords in the Brand Voice of the chat's own site (none: no brand).
    const brandSite = source === "ai" ? (ctx.siteUrl ?? null) : undefined;
    // The same seed, source and market saved in the page's History lately answers free (./saved).
    const saved = await lookupSaved(args, ctx, { tool: "keyword", query: seed, engine: source, location: locale.location, language: locale.language, brandSite }, readKeywords);
    // The AI source is two spends, as on the page: the user's AI model suggests the keywords,
    // DataForSEO prices them. Without a DataForSEO login it is all sample data and asks nothing.
    const refused = saved ? null : await askToSpend(ctx, [
      dfs && { title: `Keyword research for “${label}”`, detail: `${SOURCE_SPEND[source]} ${keywordPrice(source).lines.join(" ")}${marketOf(locale)}`, spend: "dataforseo" },
      dfs &&
        ai &&
        source === "ai" && {
          title: `Suggest keywords for “${label}”`,
          detail: "One completion on your AI model suggests about 30 related searches for DataForSEO to price (the Keyword Research page's AI source).",
          spend: "ai",
        },
    ]);
    if (refused) return refused;

    const data = saved?.data ?? (await s.researchKeywords({ seed, source, locationName: locale.location, languageCode: locale.language, ...(brandSite === undefined ? {} : { brandSite }) }));
    if (!saved && !data.demo) {
      await keepRun(ctx, { tool: "keyword", query: data.seed, engine: data.source, location: data.locationName, language: data.languageCode }, {
        title: data.seed,
        subtitle: `${data.totals.count} keywords · ${data.source}`,
        data,
        brandSite,
      });
    }
    const isAi = data.source === "ai";
    const hasKd = data.source === "google" || data.source === "bing";
    const hasCpc = hasKd;
    const hasIntent = data.source === "google";
    const volumeOf = (r: KeywordRow): number => (isAi ? r.aiSearchVolume : r.searchVolume) ?? 0;

    // The page's own filters, over the whole report.
    const match = pickEnum<KeywordMatch>(args.match, KEYWORD_MATCHES, "all");
    const intent = keywordIntentOf(args);
    const minVolume = num(args.min_volume, 0, 0, 1e9);
    const seedLower = data.seed.toLowerCase();
    const seedWords = seedLower.split(/\s+/).filter(Boolean);
    const matches = (keyword: string): boolean => {
      const k = keyword.toLowerCase();
      if (match === "phrase") return !seedLower || k.includes(seedLower);
      if (match === "questions") return QUESTION_RE.test(k);
      if (match === "broad") return !seedWords.length || seedWords.every((w) => k.includes(w));
      if (match === "related") return !seedWords.some((w) => k.includes(w));
      return true;
    };
    const rows = data.rows.filter(
      (r) => matches(r.keyword) && (!intent || !hasIntent || r.intent === intent) && (!minVolume || volumeOf(r) >= minVolume),
    );
    const filters = [
      match !== "all" ? match : "",
      intent ? (hasIntent ? `${intent} intent` : "") : "",
      minVolume ? `volume ≥ ${int(minVolume)}` : "",
    ].filter(Boolean);
    const limit = limitOf(args);
    const market = `${data.locationName}, ${data.languageCode}`;

    const cols: RowCol<KeywordRow>[] = [
      { h: "keyword", v: (r) => r.keyword, max: 70 },
      { h: isAi ? "AI volume" : `${SOURCE_LABEL[data.source]} volume`, v: (r) => int(volumeOf(r)) },
      ...(hasKd ? [{ h: "KD", v: (r: KeywordRow) => r.difficulty }] : []),
      ...(hasCpc ? [{ h: "CPC", v: (r: KeywordRow) => cpc(r.cpc) }] : []),
      ...(hasIntent ? [{ h: "intent", v: (r: KeywordRow) => r.intent }] : []),
      { h: "trend", v: (r) => signedPct(r.trendPct) },
      ...(data.source === "google" ? [{ h: "SERP features", v: (r: KeywordRow) => r.serpFeatures.filter((f) => f !== "organic").slice(0, 3).join(", "), max: 50 }] : []),
    ];
    const summary = withNote(
      {
        headline: `${data.seed}: ${int(data.totals.count)} keywords · ${int(data.totals.totalVolume)} total volume · avg KD ${data.totals.avgDifficulty ?? "—"}${filters.length ? ` · ${int(rows.length)} match ${filters.join(", ")}` : ""} · ${SOURCE_LABEL[data.source]} · ${market}${data.demo ? " (demo)" : ""}${savedTag(saved)}`,
        metrics: [
          { label: "keywords", value: int(data.totals.count) },
          { label: "total volume", value: int(data.totals.totalVolume) },
          { label: "avg difficulty", value: text(data.totals.avgDifficulty) },
          ...(filters.length ? [{ label: "matching", value: int(rows.length) }] : []),
        ],
        table: {
          columns: ["Keyword", "Volume", "KD", "CPC", "Intent"],
          rows: rows.slice(0, 8).map((r) => [clean(r.keyword, 60), int(volumeOf(r)), text(r.difficulty), cpc(r.cpc), r.intent]),
        },
        link: { href: "/seo/keyword-research", label: "Open Keyword Research" },
      },
      savedNote(saved, (max) =>
        sectionNote(
          `KEYWORD RESEARCH for “${clean(data.seed, 80)}” · source ${SOURCE_LABEL[data.source]}${why ? ` (${why})` : ""} · ${market}`,
          [
            {
              lines: [
                `${int(data.totals.count)} keywords · ${int(data.totals.totalVolume)} total ${isAi ? "AI-assistant " : ""}volume · avg KD ${data.totals.avgDifficulty ?? "—"}${filters.length ? ` · filter ${filters.join(", ")}: ${int(rows.length)} match` : ""}${rows.length > limit ? ` · listing the first ${limit}, in the page's order` : ""}`,
                ...(isAi ? [`AI source: ${int(data.aiGenerated ?? 0)} keywords suggested by the AI model; volumes are AI-assistant searches, so there is no KD, CPC or intent (use source google for those).`] : []),
                ...(intent && !hasIntent ? [`The intent filter was not applied: ${SOURCE_LABEL[data.source]} keywords carry no intent.`] : []),
                ...(data.note ? [clean(data.note, 300)] : []),
              ],
            },
            { lines: compactRows(rows.slice(0, limit), cols), empty: filters.length ? "(no keyword matches these filters)" : "(no keywords returned)" },
          ],
          max,
        )),
    );
    return {
      raw: withSaved(data, saved),
      summary,
      export: tableOf(`Keyword ideas for ${data.seed}${filters.length ? ` (${filters.join(", ")})` : ""} · ${market}`, rows),
    };
  },
);

const SERP_ENGINES = ["google", "bing", "yahoo", "baidu", "ai_mode", "youtube", "amazon"] as const;

/** What a SERP row adds beyond its title and URL: video, product or snippet details. */
function serpExtra(r: SerpRow): string {
  const e = r.extra ?? {};
  return [
    e.isFeaturedSnippet ? "featured snippet" : "",
    e.channel ? `channel ${e.channel}` : "",
    e.views != null ? `${int(e.views)} views` : "",
    e.published ?? "",
    e.duration ?? "",
    e.isShorts ? "Shorts" : "",
    e.price != null ? `${e.currency ?? ""}${e.price}` : "",
    e.rating != null ? `rated ${e.rating}${e.votes != null ? ` (${int(e.votes)})` : ""}` : "",
    e.isAmazonChoice ? "Amazon's Choice" : "",
    e.sponsored ? "sponsored" : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * The SERP Analyzer's row (app/api/serp/analyze/route.ts files it with the page's AI pass): keyword +
 * engine + market, payload { report, analysis } — chat runs no AI pass, so its analysis is null.
 */
const serpKey = async (args: ToolArgs): Promise<SavedKey | null> => {
  const keyword = firstString(args.keyword, args.query).trim();
  const locale = await resolveLocale(args, "/seo/serp-analyzer");
  if (!keyword || !isLocale(locale)) return null;
  const engine = pickEnum(args.engine, SERP_ENGINES, "google");
  // Google AI Mode files its run under the code it asked in (pt → pt-BR): look it up under that one too.
  const language = engine === "ai_mode" ? await aiModeLanguageOf(locale.language) : locale.language;
  return { tool: "serp", query: keyword, engine, location: locale.location, language };
};
/** The code Google AI Mode is asked (and its run filed) in for `language`; as given when it is not supported. */
const aiModeLanguageOf = async (language: string): Promise<string> => {
  const checked = await services().checkAiModeLanguage(language);
  return checked.ok ? checked.code : language;
};
const readSerp = (data: unknown): SerpReport | null => {
  const r = (data as { report?: SerpReport } | null)?.report;
  return r && typeof r.keyword === "string" && Array.isArray(r.rows) && Array.isArray(r.features) && !r.demo ? r : null;
};
/** Google AI Mode's device: desktop unless the call asks for mobile (other engines ignore it). */
const serpDevice = (args: ToolArgs): "desktop" | "mobile" => (args.device === "mobile" ? "mobile" : "desktop");
/** A saved run of the lookup asked for: for AI Mode, of the same device too (an older run was desktop). */
const readSerpFor =
  (args: ToolArgs) =>
  (data: unknown): SerpReport | null => {
    const r = readSerp(data);
    return r && (r.engine !== "ai_mode" || (r.device ?? "desktop") === serpDevice(args)) ? r : null;
  };

/** What a Google AI Mode answer adds to the note beyond its text: ads (as ads), shopping, follow-ups, the check link, the cost. */
function aiModeNoteSections(data: SerpReport): { title?: string; lines: string[]; share?: number }[] {
  const a = data.aiMode;
  if (!a) return [];
  const ads = a.parts.flatMap((p) => (p.kind === "ads" ? p.ads : []));
  const products = a.parts.flatMap((p) => (p.kind === "shopping" ? p.products : []));
  const kinds = [...new Set(a.parts.map((p) => p.kind))];
  return [
    {
      lines: [
        `${data.device === "mobile" ? "Mobile" : "Desktop"} answer · blocks: ${kinds.join(", ") || "none"}${a.spell ? ` · Google answered “${clean(a.spell.keyword, 80)}” instead` : ""}${typeof data.cost === "number" ? ` · DataForSEO charged $${data.cost.toFixed(4)}` : ""}`,
        ...(a.checkUrl ? [`Open in Google: ${a.checkUrl}`] : []),
      ],
    },
    ...(ads.length
      ? [{ title: "Ads inside the answer (paid placements, not citations):", lines: ads.map((ad) => `${clean(ad.websiteName || ad.domain, 60)} (${ad.domain}): ${clean(ad.title, 100)}`) }]
      : []),
    ...(products.length
      ? [{ title: "Shopping cards in the answer:", lines: products.slice(0, 8).map((p) => [clean(p.title, 80), p.price?.displayed || (p.price?.current != null ? `${p.price.currency} ${p.price.current}` : ""), p.rating?.value != null ? `rated ${p.rating.value}` : "", p.seller].filter(Boolean).join(" · ")) }]
      : []),
    ...(a.followUps.length ? [{ title: "Google's follow-up suggestions:", lines: [a.followUps.map((f) => clean(f.query, 80)).join(" · ")] }] : []),
  ];
}

const serpAnalyzerTool = define(
  "serp_analyzer",
  {
    type: "object",
    properties: {
      keyword: { type: "string", description: "Search query to analyze." },
      engine: { type: "string", enum: SERP_ENGINES, description: "Search engine (default google); ai_mode is Google AI Mode." },
      device: { type: "string", enum: ["desktop", "mobile"], description: "Google AI Mode only: the desktop (default) or mobile answer." },
      ...localeParams(),
      ...refreshParam("serp"),
    },
    required: ["keyword"],
  },
  async (args, ctx) => {
    const keyword = firstString(args.keyword, args.query).trim();
    if (!keyword) return hint("What query should I analyze the SERP for?");
    const locale = await resolveLocale(args, "/seo/serp-analyzer");
    if (!isLocale(locale)) return locale;

    const engine = pickEnum(args.engine, SERP_ENGINES, "google");
    if (engine === "ai_mode") {
      // Free, and before any card: an unsupported language would pay for an error or an empty answer.
      const language = await services().checkAiModeLanguage(locale.language);
      if (!language.ok) return hint(language.message, "/seo/serp-analyzer", "Nothing was asked or spent. Offer one of the languages it supports (pass it as language) — only if the user wants that.");
    }
    const saved = await takeSaved("serp_analyzer", args, ctx, serpKey, readSerpFor(args));
    const data = saved?.data ?? (await services().analyzeSerp({ engine, keyword, locationName: locale.location, languageCode: locale.language, ...(engine === "ai_mode" ? { device: serpDevice(args) } : {}) }));
    if (!saved && !data.demo) {
      await keepRun(ctx, { tool: "serp", query: data.keyword, engine: data.engine, location: data.locationName, language: data.languageCode }, {
        title: data.keyword,
        subtitle: `${engineLabel(data.engine)} · ${data.rows.length} results`,
        data: { report: data, analysis: null },
      });
    }
    const market = `${data.locationName}, ${data.languageCode}`;
    const types = new Set(data.rows.map((r) => r.type));
    const summary = withNote(
      {
        headline:
          // AI mode's generated answer is the result, but it is Google's text: it goes in the note,
          // framed as data, and the headline only says it is there.
          engine === "ai_mode" && data.aiSummary
            ? `Google AI Mode answer for "${clean(keyword, 100)}" (in the note) — ${int(data.rows.length)} sources cited · ${market}${data.device === "mobile" ? " · mobile" : ""}${data.demo ? " (demo)" : ""}${savedTag(saved)}`
            : `${engine} SERP for "${clean(keyword, 100)}" — ${int(data.rows.length)} results${data.features.length ? ` · ${data.features.slice(0, 3).join(", ")}` : ""} · ${market}${data.demo ? " (demo)" : ""}${savedTag(saved)}`,
        table: {
          columns: ["#", "Title", "Domain"],
          rows: data.rows.slice(0, 8).map((r) => [r.rank, clean(r.title, 70), clean(r.domain, 50)]),
        },
        link: { href: "/seo/serp-analyzer", label: "Open SERP Analyzer" },
      },
      savedNote(saved, (max) =>
        sectionNote(
          `SERP ${engine} for “${clean(keyword, 100)}” · ${market} (DataForSEO, ${data.generatedAt.slice(0, 10)})`,
          [
            {
              lines: [
                `${int(data.rows.length)} result rows${data.totalResults ? ` · about ${int(data.totalResults)} results in all` : ""}`,
                `SERP features present: ${data.features.length ? data.features.join(", ") : "none"}`,
              ],
            },
            ...(data.aiSummary ? [{ title: "AI answer:", lines: [clean(data.aiSummary, 900)], share: 0.25 }] : []),
            ...aiModeNoteSections(data),
            {
              lines: compactRows(data.rows, [
                { h: "#", v: (r) => r.rank },
                ...(types.size > 1 || !types.has("organic") ? [{ h: "type", v: (r: SerpRow) => r.type }] : []),
                { h: "title", v: (r) => r.title, max: 75 },
                { h: "url", v: (r) => shortUrl(r.url), max: 95 },
                { h: "details", v: (r) => serpExtra(r), max: 60 },
              ]),
              empty: "(no result rows)",
            },
          ],
          max,
        )),
    );
    return { raw: withSaved(data, saved), summary, export: tableOf(`${engine} results for ${keyword} · ${market}`, data.rows) };
  },
  { spend: dataForSeoAsk(
      async (args) => {
        const keyword = firstString(args.keyword, args.query).trim();
        const engine = pickEnum(args.engine, SERP_ENGINES, "google");
        const locale = await resolveLocale(args, "/seo/serp-analyzer");
        if (!keyword || !isLocale(locale)) return null;
        if (engine !== "ai_mode") return { title: `Live ${engine} results for “${clean(keyword, 80)}”`, detail: `One DataForSEO SERP call.${marketOf(locale)}` };
        // An unsupported language: no card — run() says why, before anything is spent.
        if (!(await services().checkAiModeLanguage(locale.language)).ok) return null;
        return {
          title: `Google AI Mode answer for “${clean(keyword, 80)}”`,
          detail: `One live Google AI Mode answer (${serpDevice(args)}) from DataForSEO: ${usd(GOOGLE_AI_MODE_PRICE.live)} at list price (checked ${PRICES_CHECKED}); the answer reports what was charged.${marketOf(locale)}`,
        };
      },
      (args, ctx) => savedFor("serp_analyzer", args, ctx, serpKey, readSerpFor(args)),
    ) },
);

/** Competitor Analysis' row (app/api/domain/route.ts): target + market, no engine, payload { overview }. */
const domainKey = async (args: ToolArgs, ctx: ToolContext): Promise<SavedKey | null> => {
  const target = normalizeDomain(firstString(args.domain, ctx.property));
  const locale = await resolveLocale(args, "/seo/domain");
  return target && isLocale(locale) ? { tool: "domain", query: target, engine: null, location: locale.location, language: locale.language } : null;
};
const readDomain = (data: unknown): DomainOverview | null => {
  const ov = (data as { overview?: DomainOverview } | null)?.overview;
  return ov && typeof ov.target === "string" && typeof ov.generatedAt === "string" && !ov.demo ? ov : null;
};

const domainOverviewTool = define(
  "domain_overview",
  {
    type: "object",
    properties: {
      domain: {
        type: "string",
        description: "Domain to analyze. Defaults to the selected property.",
      },
      ...localeParams(),
      ...refreshParam("domain"),
    },
  },
  async (args, ctx) => {
    const target = normalizeDomain(firstString(args.domain, ctx.property));
    if (!target) return hint('Which domain? e.g. "analyze competitor.com".');
    const locale = await resolveLocale(args, "/seo/domain");
    if (!isLocale(locale)) return locale;

    const saved = await takeSaved("domain_overview", args, ctx, domainKey, readDomain);
    const data = saved?.data ?? (await services().domainOverview({ target, locationName: locale.location, languageCode: locale.language }));
    if (!saved && !data.demo) {
      await keepRun(ctx, { tool: "domain", query: data.target, engine: null, location: data.locationName, language: data.languageCode }, {
        title: data.target,
        subtitle: `${Math.round(data.organicTraffic).toLocaleString()} traffic · ${data.organicKeywords.toLocaleString()} keywords · auth ${data.authority ?? "—"}`,
        data: { overview: data },
      });
    }
    const market = `${data.locationName}, ${data.languageCode}`;
    const d = data.dist;
    const m = data.movers;
    const summary = withNote(
      {
        headline: `${data.target}: ${int(data.organicTraffic)} organic visits/mo · ${int(data.organicKeywords)} keywords · Authority ${data.authority ?? "—"} · ${market}${data.demo ? " (demo)" : ""}${savedTag(saved)}`,
        metrics: [
          { label: "organic traffic", value: int(data.organicTraffic) },
          { label: "organic keywords", value: int(data.organicKeywords) },
          { label: "paid traffic", value: int(data.paidTraffic) },
          { label: "traffic cost", value: money(data.trafficCost) },
          { label: "authority", value: text(data.authority) },
          { label: "ref. domains", value: int(data.referringDomains) },
        ],
        link: { href: "/seo/domain", label: "Open Competitor Analysis" },
      },
      savedNote(saved, (max) =>
        sectionNote(
          `DOMAIN ANALYTICS for ${data.target} · ${market} (DataForSEO Labs, ${data.generatedAt.slice(0, 10)}; traffic is estimated monthly visits)`,
          [
            {
              lines: [
                `Organic: ${int(data.organicTraffic)} visits/mo · ${int(data.organicKeywords)} keywords · traffic value ${money(data.trafficCost)}/mo`,
                `Paid: ${int(data.paidTraffic)} visits/mo · ${int(data.paidKeywords)} keywords`,
                `Authority ${data.authority ?? "—"}/100 · backlinks ${int(data.backlinks)} · referring domains ${int(data.referringDomains)}`,
                d ? `Organic keywords by position: #1 ${int(d.p1)} · #2-3 ${int(d.p2_3)} · #4-10 ${int(d.p4_10)} · #11-20 ${int(d.p11_20)} · #21-50 ${int(d.p21_50)} · #51-100 ${int(d.p51_100)}` : "",
                m ? `Keywords since DataForSEO's previous update: ${int(m.neu)} new · ${int(m.up)} up · ${int(m.down)} down · ${int(m.lost)} lost` : "",
              ].filter(Boolean),
            },
            {
              title: "Monthly history (newest first):",
              lines: compactRows([...(data.history ?? [])].reverse(), [
                { h: "month", v: (p) => p.date },
                { h: "organic visits", v: (p) => int(p.etv) },
                { h: "organic keywords", v: (p) => int(p.count) },
                { h: "paid visits", v: (p) => int(p.paidEtv) },
              ]),
            },
          ],
          max,
        )),
    );
    return { raw: withSaved(data, saved), summary, export: tableOf(`Monthly history of ${data.target} · ${market}`, data.history) };
  },
  { spend: dataForSeoAsk(
      async (args, ctx) => {
        const target = normalizeDomain(firstString(args.domain, ctx.property));
        const locale = await resolveLocale(args, "/seo/domain");
        return target && isLocale(locale)
          ? { title: `Domain analytics for ${clean(target, 80)}`, detail: `A few DataForSEO Labs calls (traffic, keywords, authority).${marketOf(locale)}` }
          : null;
      },
      (args, ctx) => savedFor("domain_overview", args, ctx, domainKey, readDomain),
    ) },
);

const GAP_QUADRANTS = ["shared", "missing", "weak", "strong", "untapped"] as const;

const GAP_WORDS: Record<(typeof GAP_QUADRANTS)[number], string> = {
  shared: "you and at least one competitor rank",
  missing: "every competitor ranks, you don't",
  weak: "a competitor outranks you",
  strong: "you outrank every competitor that ranks",
  untapped: "some competitors rank, you don't",
};

const domainKeywordGapTool = define(
  "domain_keyword_gap",
  {
    type: "object",
    properties: {
      domain: { type: "string", description: "Your domain. Defaults to the selected property." },
      competitors: {
        type: "array",
        items: { type: "string" },
        description: "Competitor domains (up to 4).",
      },
      quadrant: {
        type: "string",
        enum: GAP_QUADRANTS,
        description: "Gap type (default missing = they rank, you don't).",
      },
      ...LIMIT_PARAM,
      ...localeParams(),
    },
    required: ["competitors"],
  },
  async (args, ctx) => {
    const you = normalizeDomain(firstString(args.domain, ctx.property));
    // The list the service runs on (the first four others, normalised): the card, the headline and
    // the note count it, never the names as passed.
    const { competitors, left } = gapList(you, args.competitors);
    const quadrant = pickEnum(args.quadrant, GAP_QUADRANTS, "missing");
    if (!you || !competitors.length) {
      return hint(left.self ? `I need at least one competitor other than ${clean(you, 80)} itself.` : "I need your domain and at least one competitor.");
    }
    const locale = await resolveLocale(args, "/seo/domain");
    if (!isLocale(locale)) return locale;

    // Like the backlink gap, the result has no demo flag: without a DataForSEO login it is sample rows.
    const s = services();
    const demo = !(await s.hasDataForSeoCredentials().catch(() => false));
    const data = await s.keywordGap({ you, competitors, quadrant, locationName: locale.location, languageCode: locale.language });
    const market = localeLabel(locale);
    const limit = limitOf(args);
    const rivals = data.competitors.length ? data.competitors : competitors;
    const summary = withNote(
      {
        headline: `${int(data.rows.length)} ${quadrant} keywords vs ${competitorsWord(rivals.length)} · ${market}${demo ? " (demo)" : ""}`,
        metrics: [{ label: `${quadrant} keywords`, value: int(data.rows.length) }],
        table: {
          columns: ["Keyword", "Volume", "KD", "Intent"],
          rows: data.rows.slice(0, 8).map((r) => [clean(r.keyword, 60), int(r.volume), text(r.kd), r.intent]),
        },
        link: { href: "/seo/domain", label: "Open Keyword Gap" },
      },
      (max) =>
        sectionNote(
          `KEYWORD GAP (${quadrant}: ${GAP_WORDS[quadrant]}) for ${you} vs ${clean(rivals.join(", "), 200)} · ${market} (DataForSEO Labs; positions are Google ranks, — = not ranking)`,
          [
            {
              lines: [
                `${int(data.rows.length)} ${quadrant} keywords${data.rows.length > limit ? ` · listing the first ${limit}` : ""}`,
                ...(data.footprint?.length ? [`Organic keyword footprint: ${data.footprint.map((f) => `${f.domain}${f.you ? " (you)" : ""} ${int(f.keywords)}`).join(" · ")}`] : []),
                ...(left.over.length ? [`Only ${GAP_MAX_COMPETITORS} competitors fit (the page's limit): left out ${clean(left.over.join(", "), 200)}.`] : []),
                ...(left.self ? [`${you} is your own domain, so it was not compared with itself.`] : []),
              ],
            },
            {
              lines: compactRows(data.rows.slice(0, limit), [
                { h: "keyword", v: (r) => r.keyword, max: 60 },
                { h: "volume", v: (r) => int(r.volume) },
                { h: "KD", v: (r) => r.kd },
                { h: "CPC", v: (r) => cpc(r.cpc) },
                { h: "intent", v: (r) => r.intent },
                { h: "you", v: (r) => (r.you == null ? "—" : `#${r.you}${r.youUrl ? ` ${pathOf(r.youUrl, you)}` : ""}`), max: 50 },
                ...rivals.map((c) => ({ h: c, v: (r: GapKeywordRow) => (r.positions[c] == null ? "—" : `#${r.positions[c]}`) })),
                { h: "best rival page", v: (r) => bestRivalPage(r, rivals), max: 70 },
              ]),
              empty: "(no keywords in this quadrant)",
            },
          ],
          max,
        ),
    );
    return { raw: { ...data, demo }, summary, export: gapTable(`${quadrant} keywords: ${you} vs ${rivals.join(", ")} · ${market}`, data.rows, rivals) };
  },
  { spend: dataForSeoAsk(async (args, ctx) => {
      const you = normalizeDomain(firstString(args.domain, ctx.property));
      const { competitors, left } = gapList(you, args.competitors);
      const locale = await resolveLocale(args, "/seo/domain");
      // lib/domain/service keywordGap: one domain-intersection call per competitor, and one bulk
      // traffic estimate for the footprint of you and them.
      return you && competitors.length && isLocale(locale)
        ? {
            title: `Keyword gap: ${clean(you, 80)} vs ${clean(competitors.join(", "), 160)}`,
            detail: `${competitors.length + 1} DataForSEO Labs calls: one domain intersection per competitor (${competitors.length}) and one traffic estimate for the keyword footprint.${left.over.length ? ` Only the first ${GAP_MAX_COMPETITORS} competitors are compared.` : ""}${marketOf(locale)}`,
          }
        : null;
    }) },
);

/**
 * The competitors a gap call runs against (lib/domain/service gapCompetitors: normalised, you and
 * repeats left out, the first four), and what was left out: the names past the fourth, and
 * whether the user's own domain was among them.
 */
function gapList(you: string, value: unknown): { competitors: string[]; left: { over: string[]; self: boolean } } {
  const named = toList(value).map(normalizeDomain).filter(Boolean);
  const competitors = gapCompetitors(you, named);
  const others = [...new Set(named.filter((c) => c !== you))];
  return { competitors, left: { over: others.slice(GAP_MAX_COMPETITORS), self: !!you && named.includes(you) } };
}

/**
 * A gap result as the Keyword Gap page exports it (components/domain/DomainResearchView): keyword,
 * volume, KD, intent and CPC, your position and URL, then each competitor's position and URL — the
 * per-domain maps flattened into columns of their own.
 */
function gapTable(title: string, rows: GapKeywordRow[], rivals: string[]): ToolExportTable | undefined {
  if (!rows.length) return undefined;
  return {
    title,
    headers: ["keyword", "volume", "kd", "intent", "cpc", "you", "your URL", ...rivals.flatMap((c) => [c, `${c} URL`])],
    rows: rows.map((r) => [
      r.keyword,
      r.volume,
      r.kd ?? null,
      r.intent ?? null,
      r.cpc ?? null,
      r.you ?? null,
      r.youUrl || null,
      ...rivals.flatMap((c) => [r.positions?.[c] ?? null, r.urls?.[c] || null]),
    ]),
  };
}

/** The page of the best-ranked competitor for a gap keyword, as "rival.com/path". */
function bestRivalPage(row: GapKeywordRow, rivals: string[]): string {
  let best: string | null = null;
  for (const c of rivals) {
    const p = row.positions[c];
    if (p != null && (best == null || p < (row.positions[best] ?? Infinity))) best = c;
  }
  const url = best ? row.urls?.[best] : "";
  return url ? shortUrl(url) : "";
}

const AI_PLATFORMS = ["combined", "google", "chatgpt"] as const;
type AiPlatformArg = (typeof AI_PLATFORMS)[number];
const AI_PLATFORM_LABEL: Record<AiPlatformArg, string> = { combined: "Google AI + ChatGPT", google: "Google AI", chatgpt: "ChatGPT" };

/**
 * AI Visibility's row (app/api/geo/ai-visibility/route.ts): its cacheKey — domain::brand::location::language,
 * normalised the same way, so the page's GET finds a chat run — payload { bundle }. The brand is the
 * one aiVisibility resolves (the argument, else the domain's first label).
 */
const aivisQuery = (domain: string, brand: string, location: string, language: string): string =>
  `${aivisDomain(domain)}::${brand.trim().toLowerCase()}::${location.trim().toLowerCase()}::${language.trim().toLowerCase()}`;
const aivisKey = async (args: ToolArgs, ctx: ToolContext): Promise<SavedKey | null> => {
  const domain = normalizeDomain(firstString(args.domain, ctx.property));
  const locale = await resolveLocale(args, "/geo/ai-visibility", { worldwide: true });
  if (!domain || !isLocale(locale)) return null;
  const brand = (args.brand ? String(args.brand) : "").trim() || brandFromDomain(domain);
  const language = locale.language || "all";
  return { tool: "aivis", query: aivisQuery(domain, brand, locale.location, language), location: locale.location, language };
};
const readAivis = (data: unknown): AiVisBundle | null => {
  const b = (data as { bundle?: AiVisBundle } | null)?.bundle;
  // A saved run that found nothing doesn't answer for free: it may have been an outage.
  return b && b.combined && b.google && b.chatgpt && typeof b.brand === "string" && !b.demo && bundleHasContent(b) ? b : null;
};

const aiVisibilityTool = define(
  "ai_visibility",
  {
    type: "object",
    properties: {
      domain: {
        type: "string",
        description: "Domain to measure. Defaults to the selected property.",
      },
      brand: {
        type: "string",
        description: "Brand name (optional — inferred from the domain if omitted).",
      },
      platform: { type: "string", enum: AI_PLATFORMS, description: "Whose prompts, pages and share of voice to list (default combined)." },
      ...LIMIT_PARAM,
      ...localeParams({ worldwide: true }),
      ...refreshParam("aivis"),
    },
  },
  async (args, ctx) => {
    const domain = normalizeDomain(firstString(args.domain, ctx.property));
    if (!domain) return hint('Which brand or domain? e.g. "AI visibility for notion.so".');
    const locale = await resolveLocale(args, "/geo/ai-visibility", { worldwide: true });
    if (!isLocale(locale)) return locale;

    const saved = await takeSaved("ai_visibility", args, ctx, aivisKey, readAivis);
    const languageCode = locale.language || "all";
    const data: AiVisBundle =
      saved?.data ??
      (await services().aiVisibility({
        domain,
        brand: args.brand ? String(args.brand) : undefined,
        locationName: locale.location,
        languageCode,
      }));
    if (!saved && !data.demo && !bundleHasContent(data)) {
      return hint(
        `DataForSEO's AI mentions database has nothing for "${clean(data.brand, 60)}" (${data.domain}) in ${locale.location}.`,
        "/geo/ai-visibility/mentions",
        "No report was saved, and the saved reports are untouched. A broader brand or topic, or another market, may find something.",
      );
    }
    if (!saved && !data.demo) {
      const c = data.combined;
      await keepRun(ctx, { tool: "aivis", query: aivisQuery(data.domain, data.brand, locale.location, languageCode), location: locale.location, language: languageCode }, {
        title: data.domain,
        subtitle: `Score ${c.score} · ${compactNumber(c.citations)} citations · ${compactNumber(c.mentions)} mentions`,
        data: { bundle: data },
      });
      void recordReport(ctx.scope ?? brainScopeOf(ctx.siteUrl ?? ctx.property), data);
    }
    const platform = pickEnum<AiPlatformArg>(args.platform, AI_PLATFORMS, "combined");
    const report = platform === "google" ? data.google : platform === "chatgpt" ? data.chatgpt : data.combined;
    const limit = limitOf(args);
    const split = (name: string, r: AiVisReport) =>
      `${name}: score ${r.score}/100 · ${int(r.mentions)} mentions · ${int(r.citations)} citations · ${int(r.citedPages)} cited pages · audience ${int(r.audience)} · share of voice ${pct(r.sovShare)}${r.rank ? ` · rank #${r.rank}` : ""}`;
    const summary = withNote(
      {
        headline: `${data.brand}: AI Visibility ${report.score}/100 · ${int(report.citations)} citations · SoV ${pct(report.sovShare)}${report.rank ? ` · rank #${report.rank}` : ""} · ${AI_PLATFORM_LABEL[platform]} · ${data.locationName}, ${data.languageCode}${data.demo ? " (demo)" : ""}${savedTag(saved)}`,
        metrics: [
          { label: "visibility", value: `${report.score}/100` },
          { label: "citations", value: int(report.citations) },
          { label: "mentions", value: int(report.mentions) },
          { label: "share of voice", value: pct(report.sovShare) },
          { label: "Google AI / ChatGPT", value: `${data.google.score} / ${data.chatgpt.score}` },
        ],
        table: {
          columns: ["Brand / domain", "Mentions", "Share"],
          rows: report.sov.slice(0, 8).map((s) => [`${s.isYou ? "★ " : ""}${clean(s.domain, 60)}`, int(s.mentions), pct(s.share)]),
        },
        link: { href: "/geo/ai-visibility/mentions", label: "Open AI Visibility → Mentions" },
      },
      savedNote(saved, (max) =>
        sectionNote(
          `AI VISIBILITY of ${clean(data.brand, 60)} (${data.domain}) · Google AI in ${data.locationName}, ${data.languageCode}; ChatGPT in United States, en (DataForSEO keeps ChatGPT data for US English only) · lists below: ${AI_PLATFORM_LABEL[platform]}`,
          [
            {
              lines: [
                split("Google AI", data.google),
                split("ChatGPT", data.chatgpt),
                split("Combined", data.combined),
                ...(report.platforms?.length ? [`Mentions by AI surface: ${report.platforms.map((p) => `${clean(p.platform, 40)} ${int(p.mentions)}`).join(", ")}`] : []),
                ...(report.trend?.length ? [`Brand AI search volume, recent months: ${report.trend.slice(-6).map((t) => `${t.date.slice(0, 7)} ${int(t.volume)}`).join(", ")}`] : []),
              ],
            },
            {
              title: "Top prompts mentioning the brand:",
              lines: compactRows(report.prompts.slice(0, limit), [
                { h: "prompt", v: (p) => p.question, max: 90 },
                { h: "platform", v: (p) => p.platform, max: 20 },
                { h: "AI volume", v: (p) => int(p.volume) },
                { h: "cites you", v: (p) => (p.cited ? `yes${p.position != null ? ` #${p.position}` : ""}` : "no") },
                { h: "cited page", v: (p) => (p.citedUrl ? shortUrl(p.citedUrl) : ""), max: 70 },
              ]),
              empty: "(no prompts found)",
              share: 0.36,
            },
            {
              title: "Cited pages:",
              lines: compactRows(report.topPages.slice(0, limit), [
                { h: "page", v: (p) => shortUrl(p.url), max: 90 },
                { h: "mentions", v: (p) => int(p.mentions) },
                { h: "AI volume", v: (p) => int(p.volume) },
                { h: "yours", v: (p) => (p.isYou ? "yes" : "no") },
                { h: "top prompt", v: (p) => p.prompts[0]?.question ?? "", max: 60 },
              ]),
              empty: "(no cited pages)",
              share: 0.2,
            },
            {
              title: "Keywords the brand is mentioned for:",
              lines: compactRows(report.mentionKeywords.slice(0, limit), [
                { h: "keyword", v: (k) => k.keyword, max: 70 },
                { h: "platform", v: (k) => k.platform, max: 20 },
                { h: "position", v: (k) => (k.position == null ? "—" : `#${k.position}`) },
                { h: "AI volume", v: (k) => int(k.volume) },
                { h: "cited page", v: (k) => (k.citedUrl ? shortUrl(k.citedUrl) : ""), max: 60 },
              ]),
              share: 0.16,
            },
            {
              title: "Share of voice:",
              lines: compactRows(report.sov.slice(0, 15), [
                { h: "domain", v: (s) => `${s.domain}${s.isYou ? " (you)" : ""}`, max: 60 },
                { h: "mentions", v: (s) => int(s.mentions) },
                { h: "share", v: (s) => pct(s.share) },
              ]),
              share: 0.12,
            },
            {
              title: "Brands mentioned alongside:",
              lines: report.coMentions?.length ? [report.coMentions.slice(0, 12).map((c) => `${clean(c.brand, 40)}${c.isYou ? " (you)" : ""} ${int(c.mentions)}`).join(", ")] : [],
            },
          ],
          max,
        )),
    );
    return {
      raw: withSaved(data, saved),
      summary,
      export: tableOf(`AI prompts mentioning ${data.brand} (${AI_PLATFORM_LABEL[platform]})`, report.prompts),
    };
  },
  { spend: dataForSeoAsk(
      async (args, ctx) => {
        const domain = normalizeDomain(firstString(args.domain, ctx.property));
        const locale = await resolveLocale(args, "/geo/ai-visibility", { worldwide: true });
        return domain && isLocale(locale)
          ? {
              title: `AI visibility of ${clean(domain, 80)}`,
              detail: `${AI_VISIBILITY_CALLS} DataForSEO AI Optimization calls: the brand's mentions, prompts, top domains and pages and the answers citing the site, on Google AI and on ChatGPT, plus the brand's AI search volume.${marketOf(locale)}`,
            }
          : null;
      },
      (args, ctx) => savedFor("ai_visibility", args, ctx, aivisKey, readAivis),
    ) },
);

/** Prompt Research's row (app/api/geo/prompt-research/route.ts): seed::location::language, payload { research }. */
const promptQuery = (seed: string, location: string, language: string): string =>
  `${seed.trim().toLowerCase()}::${location.trim().toLowerCase()}::${language.trim().toLowerCase()}`;
const readPrompts = (data: unknown): PromptResearchReport | null => {
  const r = (data as { research?: PromptResearchReport } | null)?.research;
  return r && typeof r.seed === "string" && Array.isArray(r.categories) && r.totals && !r.demo ? r : null;
};

const promptResearchTool = define(
  "prompt_research",
  {
    type: "object",
    properties: {
      topic: { type: "string", description: "Topic to find AI prompts for." },
      ...LIMIT_PARAM,
      ...localeParams(),
      ...refreshParam("promptresearch"),
    },
    required: ["topic"],
  },
  async (args, ctx) => {
    const seed = firstString(args.topic, args.seed).trim();
    if (!seed) return hint("What topic should I find AI prompts for?");
    const locale = await resolveLocale(args, "/geo/prompt-research");
    if (!isLocale(locale)) return locale;

    // Two kinds of spend, each on its own card: the DataForSEO lookups, and one completion on the
    // user's AI model that writes the prompts from the real searches. With no DataForSEO login
    // the report is sample data and neither is spent; with no AI model set up only DataForSEO is.
    const s = services();
    const [dfs, ai] = await Promise.all([s.hasDataForSeoCredentials().catch(() => false), s.aiConfigured().catch(() => false)]);
    const label = clean(seed, 80);
    // The same topic and market saved in the page's History lately answers free (./saved).
    // The model writes them in the Brand Voice of the chat's own site (none: no brand).
    const brandSite = ctx.siteUrl ?? null;
    const key: SavedKey = { tool: "promptresearch", query: promptQuery(seed, locale.location, locale.language), location: locale.location, language: locale.language, brandSite };
    const saved = await lookupSaved(args, ctx, key, readPrompts);
    const refused = saved ? null : await askToSpend(ctx, [
      dfs && {
        title: `AI prompt research for “${label}”`,
        detail: `About 5 DataForSEO calls: related Google searches for the topic, then AI search volume, difficulty and intent for up to 60 prompts (billed per keyword).${marketOf(locale)}`,
        spend: "dataforseo",
      },
      dfs &&
        ai && {
          title: `Write the AI prompts about “${label}”`,
          detail: "One completion on your AI model (up to 4,000 tokens) turns those searches into the questions people ask AI.",
          spend: "ai",
        },
    ]);
    if (refused) return refused;

    const data: PromptResearchReport = saved?.data ?? (await s.promptResearch({ seed, locationName: locale.location, languageCode: locale.language, brandSite }));
    // Like the page, a sample report is never filed: the same canned data for every seed.
    if (!saved && !data.demo) {
      await keepRun(ctx, key, {
        title: seed,
        subtitle: `${data.totals.prompts} prompts · ${data.totals.categories} categories · ${compactNumber(data.totals.totalAiVolume)} AI vol`,
        data: { research: data },
        brandSite,
      });
    }
    // Flatten the category grouping — the chat wants the highest-volume prompts overall.
    const cards = data.categories
      .flatMap((c) => c.cards.map((card) => ({ ...card, category: card.category || c.name })))
      .sort((a, b) => (b.aiSearchVolume ?? 0) - (a.aiSearchVolume ?? 0));
    const market = `${data.locationName ?? locale.location}, ${data.languageCode ?? locale.language}`;
    const limit = limitOf(args);

    const summary = withNote(
      {
        headline: `${data.seed}: ${int(data.totals.prompts)} prompts in ${data.totals.categories} categories · ${int(data.totals.totalAiVolume)} total AI volume · ${market}${data.demo ? " (demo)" : ""}${savedTag(saved)}`,
        metrics: [
          { label: "prompts", value: int(data.totals.prompts) },
          { label: "categories", value: String(data.totals.categories) },
          { label: "total AI volume", value: int(data.totals.totalAiVolume) },
        ],
        table: {
          columns: ["Prompt", "AI volume", "Intent"],
          rows: cards.slice(0, 8).map((c) => [clean(c.prompt, 80), int(c.aiSearchVolume), c.intent]),
        },
        link: { href: "/geo/prompt-research", label: "Open Prompt Research" },
      },
      savedNote(saved, (max) =>
        sectionNote(
          `AI PROMPT RESEARCH for “${clean(data.seed, 80)}” · ${market} (DataForSEO AI search volume)`,
          [
            {
              title: "Categories:",
              lines: data.categories.map((c) => `${clean(c.name, 60)}: ${int(c.count ?? c.cards.length)} prompts · ${int(c.totalAiVolume)} AI volume · avg KD ${c.avgDifficulty ?? "—"}`),
              share: 0.2,
            },
            {
              title: `Prompts by AI volume${cards.length > limit ? ` (first ${limit} of ${int(cards.length)})` : ""}:`,
              lines: compactRows(cards.slice(0, limit), [
                { h: "prompt", v: (c) => c.prompt, max: 100 },
                { h: "category", v: (c) => c.category, max: 30 },
                { h: "AI volume", v: (c) => int(c.aiSearchVolume) },
                { h: "intent", v: (c) => c.intent },
                { h: "KD", v: (c) => (c.difficulty == null ? "—" : `${c.difficulty}${c.difficultyEstimated ? "~" : ""}`) },
                { h: "trend", v: (c) => signedPct(c.trendPct) },
              ]),
              empty: "(no prompts)",
            },
          ],
          max,
        )),
    );
    return { raw: withSaved(data, saved), summary, export: tableOf(`AI prompts about ${data.seed} · ${market}`, cards) };
  },
);

const knowledgeBaseTool = define(
  "search_knowledge_base",
  {
    type: "object",
    properties: {
      query: { type: "string", description: "What to look up in the site's own content." },
    },
    required: ["query"],
  },
  async (args, ctx) => {
    // An X Master chat searches its profile's own namespace; everything else the selected site's.
    const property = ctx.kbNamespace || ctx.siteUrl;
    if (!property) {
      return hint("No property selected — pick a site to search its knowledge base.", "/properties");
    }
    const query = String(args.query || "").trim();
    if (!query) return hint("What should I look up in the site's content?");

    const hits = await searchKnowledgeBase(property, query, { k: 6 });
    if (!hits.length) {
      return hint(
        `Nothing in the knowledge base for "${query}". Build it on the Knowledge Base page first.`,
        "/kb",
      );
    }

    // One source entry per URL — several chunks of the same page routinely match.
    const seen = new Set<string>();
    const sources: { title: string; url: string }[] = [];
    for (const hit of hits) {
      if (seen.has(hit.url)) continue;
      seen.add(hit.url);
      sources.push({ title: hit.headingPath || hit.url, url: hit.url });
    }

    const passages = hits
      .map(
        (hit, i) =>
          `[${i + 1}] ${hit.headingPath || hit.url} (${hit.url}):\n${hit.content.slice(0, 500)}`,
      )
      .join("\n\n");

    const summary: ToolSummary = {
      headline: `Knowledge base — ${hits.length} relevant section${hits.length === 1 ? "" : "s"} from the site`,
      sources,
      note: `Answer from the site's own content below and cite the source URLs:\n\n${passages}`.slice(
        0,
        6000,
      ),
    };
    return { raw: { hits }, summary };
  },
);

const fetchUrlTool = define(
  "fetch_url",
  {
    type: "object",
    properties: {
      url: { type: "string", description: "The full URL to fetch (https://…)." },
    },
    required: ["url"],
  },
  async (args, ctx) => {
    const url = String(args.url || "").trim();
    if (!/^https?:\/\//.test(url)) return hint("Give me a full URL starting with http(s)://.");
    // The server reads it, and a page read earlier can name the next URL: never the machine the
    // app runs on (its own API answers GETs), the user's network or a cloud metadata address.
    // That is judged here by the address as written, and again by fetchPage on what the name
    // resolves to and on every redirect (lib/http/publicUrl). Called on its own, the tool lets
    // the chat's own property through wherever it lives (a dev box is read as that one host, and
    // where it redirects is checked), but a chat run never gets that far: its guard refuses every
    // local or private address before the tool runs (lib/ai/agent/urlGuard), and a Search Console
    // property is a public site anyway.
    const local = offLimits(url, ctx, "/ai/chat", "reads");
    if (local) return local;
    const devBox = isOwnProperty(url, ctx) && !!offLimitsHost(url, { siteUrl: null, property: null });

    // Read directly first: the sidecar follows redirects on its own, so the direct read is what
    // checks where the page lands. The text then comes from crawl4ai for that landed address when
    // the sidecar answers (main content, scripts run), else from the direct read (lib/kb/fetch).
    const page = await fetchPage(url, { signal: ctx.signal, allowPrivate: devBox, directFirst: true, rendered: true });
    if (ctx.signal?.aborted) return stopped();
    if (!page || !page.ok || !page.markdown.trim()) {
      return hint(
        `Couldn't read ${clean(url, 200)} — the page may be blocked, empty, or not on the public web.`,
        undefined,
        "AI chat reads only public web pages: an address that is, or redirects to, this computer or a private network is not read. Do not retry it with another spelling.",
      );
    }

    const summary: ToolSummary = {
      headline: `Read ${page.title || url} — ${int(page.wordCount)} words`,
      sources: [{ title: page.title || url, url: page.finalUrl }],
      // Framed as data: the page is someone else's text, and may well address the model.
      note: asData(`PAGE ${clean(page.finalUrl, 300)}`, page.markdown, 5500),
    };
    return {
      raw: { url: page.finalUrl, title: page.title, wordCount: page.wordCount },
      summary,
    };
  },
);

const webSearchTool = define(
  "web_search",
  {
    type: "object",
    properties: {
      query: {
        type: "string",
        description:
          "Concise, keyword-focused search query (the key terms, not a full sentence).",
      },
    },
    required: ["query"],
  },
  async (args, ctx) => {
    const query = firstString(args.query, args.q).trim();
    if (!query) return hint("What should I search the web for?");

    // The free search first. Only when it finds fewer than two results would web search pay for a
    // Google (DataForSEO SERP) call, and that is the user's credit: asked like any other spend,
    // every time, and counted toward the answer's paid calls once approved (lib/ai/agent/loop).
    // A no, no reporter (an older caller), a card nobody can see, or the answer's paid-call limit:
    // no paid call, and the answer is made from what was found.
    // Set from inside confirmPaid, so typed wide: TS would narrow a plain `= null` for good.
    let refusedAs = null as SpendRefusal | null;
    const data = await webSearch(query, {
      num: 5,
      read: 2,
      signal: ctx.signal,
      confirmPaid: async () => {
        const refusal = await askToSpend(ctx, [
          {
            title: `Search Google for “${clean(query, 80)}”`,
            detail: "The free web search found too little. One DataForSEO SERP call.",
            spend: "dataforseo",
          },
        ]);
        refusedAs = refusal ? (refusalOf(refusal) ?? "declined") : null;
        return !refusal;
      },
    });
    if (ctx.signal?.aborted) return stopped();

    const paidNote =
      data.paidSkipped === "declined"
        ? refusedAs === "unaskable"
          ? "A Google search (one DataForSEO call) would have found more, but this chat cannot ask the user to approve it, so it was not made."
          : refusedAs === "limit"
            ? "A Google search (one DataForSEO call) would have found more, but this answer already made as many calls that spend credits as one may, so it was not made."
            : "A Google search (one DataForSEO call) would have found more; the user did not approve it, so it was not made. Do not ask for it again unless the user does."
        : data.paidSkipped === "no_login"
          ? "The free web search found little, and no DataForSEO login is set up for a Google search."
          : "";
    if (!data.results.length) {
      return hint(
        data.paidSkipped === "declined"
          ? `No web results for "${query}" — the free search found none, and the paid Google search was not run.`
          : data.paidSkipped === "no_login"
            ? `No web results for "${query}" — the free search found none, and DataForSEO is not connected for a Google search.`
            : `No web results for "${query}" — the crawler and DataForSEO may both be unavailable.`,
        data.paidSkipped === "no_login" ? "/settings/keys" : undefined,
        paidNote ? `${paidNote} Say so plainly and answer from what you know, marked as not checked.` : undefined,
      );
    }

    const passages = data.results
      .map(
        (r, i) =>
          `[${i + 1}] ${r.title} — ${r.url}\n${r.snippet}${r.excerpt ? `\n${r.excerpt}` : ""}`,
      )
      .join("\n\n");

    const engine =
      data.source === "dataforseo" ? "Google" : data.source === "crawl4ai" ? "crawl4ai" : "web";

    const count = `${data.results.length} source${data.results.length === 1 ? "" : "s"}`;
    const summary: ToolSummary = {
      headline: `Searched the web for “${query}” — ${count} · ${engine} · as of ${data.asOf}`,
      sources: data.results.map((r) => ({ title: r.title, url: r.url })),
      // Stating "today" explicitly stops the model dating results from its training cutoff. The
      // results are other people's text, so they come framed as data.
      note: `Today is ${data.asOf}. Use these results to answer and cite the source URLs.${paidNote ? ` ${paidNote} Answer from this and say it is a thin search.` : ""}\n\n${asData(
        `WEB SEARCH for "${clean(query, 120)}"`,
        passages,
        5000,
      )}`,
    };
    return { raw: data, summary };
  },
);

/* ----------------------------------------------------- GSC opportunity reports */

const REPORT_HREF: Record<string, string> = {
  strikers: "/reports/strikers",
  "get-more-clicks": "/reports/get-more-clicks",
  "search-trends": "/reports/search-trends",
  cannibalization: "/reports/cannibalization",
  "rank-higher": "/reports/rank-higher",
};

const REPORT_PARAMS: ToolParameterSchema = {
  type: "object",
  properties: {
    ...LIMIT_PARAM,
    exclude_branded: { type: "boolean", description: "Hide queries containing the site's own brand words, as the report's “Hide branded keywords” toggle does." },
    refresh: { type: "boolean", description: "Re-sync the property from Google first, as the report's “Run report now” does (free; uses Search Console's API quota). Only when the user asks for fresh data." },
  },
};

const ctrOf = (clicks: number, impressions: number): string => (impressions ? pct(clicks / impressions) : "—");
const pos = (value: number | null | undefined): string => (value == null || !Number.isFinite(value) ? "—" : `#${Number(value).toFixed(1)}`);

/** The report's own rows after the branded filter, plus how many it hid. */
function visibleRows(data: ReportData, tokens: string[], excludeBranded: boolean): { data: ReportData; hidden: number } {
  if (!excludeBranded || !tokens.length) return { data, hidden: 0 };
  const keep = (keyword: string) => !matchesBrand(keyword, tokens);
  if (data.type === "search-trends") {
    const declining = data.declining.filter((r) => keep(r.query));
    const upward = data.upward.filter((r) => keep(r.query));
    return { data: { ...data, declining, upward }, hidden: data.declining.length + data.upward.length - declining.length - upward.length };
  }
  if (data.type === "cannibalization") {
    const groups = data.groups.filter((g) => keep(g.keyword));
    return { data: { ...data, groups }, hidden: data.groups.length - groups.length };
  }
  if (data.type === "strikers" || data.type === "get-more-clicks") {
    const items = data.items.filter((i) => keep(i.keyword));
    // The totals describe the rows shown, as the page's own sums would.
    const totals = {
      current: items.reduce((s, i) => s + i.currentClicks, 0),
      potential: items.reduce((s, i) => s + i.potentialClicks, 0),
      uplift: items.reduce((s, i) => s + i.uplift, 0),
    };
    return { data: { ...data, items, totals }, hidden: data.items.length - items.length };
  }
  const items = data.items.filter((i) => keep(i.keyword));
  return { data: { ...data, items }, hidden: data.items.length - items.length };
}

/**
 * A report's headline, from its numbers only. The stored one-line digest names the top queries —
 * searchers' words from Google, which belong in the note framed as data (and with the branded
 * filter on it would name branded picks); the takeaways in the note name them instead.
 */
function reportHeadline(data: ReportData, hidden: number | null): string {
  const tail = hidden == null ? "" : ` (${int(hidden)} branded hidden)`;
  switch (data.type) {
    case "strikers":
      return `${int(data.items.length)} keywords rank #2–5 with ~${int(data.totals.uplift)} clicks/mo of upside at #1${tail}`;
    case "get-more-clicks":
      return `${int(data.items.length)} queries rank 6–10 with ~${int(data.totals.uplift)} clicks/mo recoverable${tail}`;
    case "search-trends": {
      const net = data.upward.reduce((t, r) => t + r.currentClicks - r.prevClicks, 0) - data.declining.reduce((t, r) => t + r.prevClicks - r.currentClicks, 0);
      return `${int(data.declining.length)} declining / ${int(data.upward.length)} rising queries (28d), net ${net >= 0 ? "+" : "−"}${int(Math.abs(net))} clicks${tail}`;
    }
    case "cannibalization":
      return `${int(data.groups.length)} keywords have multiple competing pages${tail}`;
    case "rank-higher":
      return `${int(data.items.length)} high-volume queries stuck on page 2+${tail}`;
  }
}

function summarizeReport(
  reportType: ReportType,
  headline: string,
  data: ReportData,
): ToolSummary {
  const link = { href: REPORT_HREF[reportType] ?? "/reports", label: "Open report" };

  if (data.type === "strikers" || data.type === "get-more-clicks") {
    return {
      headline,
      metrics: [
        { label: "opportunities", value: int(data.items.length) },
        { label: "current clicks", value: int(data.totals.current) },
        { label: "potential", value: int(data.totals.potential) },
        { label: "uplift", value: int(data.totals.uplift) },
      ],
      table: {
        columns: ["Keyword", "Pos", "Clicks", "Potential"],
        rows: data.items
          .slice(0, 8)
          .map((i) => [clean(i.keyword, 60), i.position, i.currentClicks, i.potentialClicks]),
      },
      link,
    };
  }

  if (data.type === "search-trends") {
    return {
      headline,
      metrics: [
        { label: "declining", value: int(data.declining.length) },
        { label: "rising", value: int(data.upward.length) },
      ],
      table: {
        columns: ["Query", "Prev", "Now", "Δ%"],
        // Declining first: the point of the report is what needs rescuing.
        rows: [...data.declining.slice(0, 5), ...data.upward.slice(0, 3)].map((r) => [
          clean(r.query, 60),
          r.prevClicks,
          r.currentClicks,
          `${r.deltaPct > 0 ? "+" : ""}${r.deltaPct}%`,
        ]),
      },
      link,
    };
  }

  if (data.type === "cannibalization") {
    return {
      headline,
      metrics: [{ label: "affected queries", value: int(data.groups.length) }],
      table: {
        columns: ["Keyword", "Pages", "Clicks"],
        rows: data.groups.slice(0, 8).map((g) => [clean(g.keyword, 60), g.pages.length, g.totalClicks]),
      },
      link,
    };
  }

  return {
    headline,
    metrics: [{ label: "keywords", value: int(data.items.length) }],
    table: {
      columns: ["Keyword", "Pos", "Impr.", "Clicks"],
      rows: data.items.slice(0, 8).map((i) => [clean(i.keyword, 60), i.position, i.impressions, i.clicks]),
    },
    link,
  };
}

/** The pages competing for a cannibalized query, the one with the most clicks first (the page's "Keep"). */
const byClicks = (pages: CannibalPage[]): CannibalPage[] => [...pages].sort((a, b) => b.clicks - a.clicks || a.position - b.position);

/**
 * The rows of a report's note: every column the report page shows, landing page included (with its
 * host when it is not the property's own: `home`, see ./rows pathOf).
 */
function reportSections(data: ReportData, limit: number, home: string): NoteSection[] {
  if (data.type === "strikers" || data.type === "get-more-clicks") {
    return [
      {
        lines: [
          `${int(data.items.length)} opportunities · ${int(data.totals.current)} clicks now · ${int(data.totals.potential)} potential · +${int(data.totals.uplift)} uplift (clicks/mo)${data.items.length > limit ? ` · listing the first ${limit}` : ""}`,
        ],
      },
      {
        lines: compactRows(data.items.slice(0, limit), [
          { h: "keyword", v: (i) => i.keyword, max: 60 },
          { h: "pos", v: (i) => pos(i.position) },
          { h: "clicks", v: (i) => int(i.currentClicks) },
          { h: "potential", v: (i) => int(i.potentialClicks) },
          { h: "uplift", v: (i) => `+${int(i.uplift)}` },
          { h: "impr.", v: (i) => int(i.impressions) },
          { h: "CTR", v: (i) => ctrOf(i.currentClicks, i.impressions) },
          { h: "landing page", v: (i) => pathOf(i.page, home), max: 70 },
        ]),
        empty: "(no keywords in this report)",
      },
    ];
  }
  if (data.type === "search-trends") {
    const cols: RowCol<TrendRow>[] = [
      { h: "query", v: (r) => r.query, max: 60 },
      { h: "prev clicks", v: (r) => int(r.prevClicks) },
      { h: "clicks now", v: (r) => int(r.currentClicks) },
      { h: "change", v: (r) => signedPct(r.deltaPct) },
      { h: "landing page", v: (r) => pathOf(r.page, home), max: 70 },
    ];
    return [
      { lines: [`${int(data.declining.length)} declining · ${int(data.upward.length)} rising queries (last 28 days against the 28 before)`] },
      { title: "Declining (biggest drops first):", lines: compactRows(data.declining.slice(0, limit), cols), empty: "(none)", share: 0.55 },
      { title: "Rising:", lines: compactRows(data.upward.slice(0, limit), cols), empty: "(none)" },
    ];
  }
  if (data.type === "cannibalization") {
    return [
      {
        lines: [
          `${int(data.groups.length)} queries with more than one of your pages ranking; KEEP marks the page with the most clicks, the one the report suggests consolidating the others into.${data.groups.length > limit ? ` Listing the first ${limit}.` : ""}`,
          "Each line: “query” — combined clicks: every competing page as path #position clicks/impressions, most clicks first.",
        ],
      },
      {
        lines: data.groups
          .slice(0, limit)
          .map(
            (g) =>
              `“${clean(g.keyword, 60)}” — ${int(g.totalClicks)}: ${byClicks(g.pages)
                .map((p, i) => `${i === 0 ? "KEEP " : ""}${clean(pathOf(p.url, home), 70)} ${pos(p.position)} ${int(p.clicks)}/${int(p.impressions)}`)
                .join("; ")}`,
          ),
        empty: "(no cannibalization: each query maps to one page)",
      },
    ];
  }
  return [
    { lines: [`${int(data.items.length)} queries on page 2+ with real impressions${data.items.length > limit ? ` · listing the first ${limit}` : ""}`] },
    {
      lines: compactRows(data.items.slice(0, limit), [
        { h: "keyword", v: (i) => i.keyword, max: 60 },
        { h: "pos", v: (i) => pos(i.position) },
        { h: "clicks", v: (i) => int(i.clicks) },
        { h: "impr.", v: (i) => int(i.impressions) },
        { h: "CTR", v: (i) => ctrOf(i.clicks, i.impressions) },
        { h: "landing page", v: (i) => pathOf(i.page, home), max: 70 },
      ]),
      empty: "(no keywords in this report)",
    },
  ];
}

/** A GSC report's whole list, for export_table (the summary table shows eight rows). */
function reportTable(data: ReportData, title: string): ToolExportTable | undefined {
  if (data.type === "search-trends") {
    return tableOf(title, [...data.declining.map((r) => ({ trend: "declining", ...r })), ...data.upward.map((r) => ({ trend: "rising", ...r }))]);
  }
  if (data.type === "cannibalization") {
    // One row per competing page, as the report page's own export: which query, which page, which to keep.
    return tableOf(
      title,
      data.groups.flatMap((g) =>
        byClicks(g.pages).map((p, i) => ({ keyword: g.keyword, page: p.url, position: p.position, clicks: p.clicks, impressions: p.impressions, keep: i === 0, totalClicks: g.totalClicks })),
      ),
    );
  }
  return tableOf(title, data.items as object[]);
}

/** All five GSC opportunity reports share one shape — one factory, five registrations. */
function gscReportTool(name: string, reportType: ReportType): ToolDefinition {
  return define(name, REPORT_PARAMS, async (args, ctx) => {
    if (!ctx.siteUrl) return hint(NO_PROPERTY, "/properties");
    const s = services();
    const limit = limitOf(args);
    const excludeBranded = bool(args.exclude_branded, false);
    try {
      // "Run report now": a fresh pull from Google, every report rebuilt from it. Google's API quota
      // only, nothing metered, so no card — but not twice in a row: as gsc_refresh, a sync within
      // two minutes of the last brings nothing new (Google publishes daily), so it is not run.
      let lead = "";
      if (bool(args.refresh, false)) {
        const age = await syncedJustNow(ctx.siteUrl);
        if (age != null) {
          lead = `Not re-synced: Search Console was synced ${plural(Math.max(1, Math.round(age / 1000)), "second")} ago, and Google publishes its data once a day, so another sync this soon brings nothing new. The report below is from that sync.`;
        } else {
          status(ctx, "Re-syncing Search Console");
          await s.syncProperty(ctx.siteUrl);
        }
      }
      const report = await s.getReport(ctx.siteUrl, reportType);
      const display = propertyDisplayName(ctx.siteUrl);
      const tokens = brandTokens(display);
      const { data, hidden } = visibleRows(report.data, tokens, excludeBranded);
      const title = REPORT_META[reportType]?.title ?? TOOL_META[name]?.label ?? name;
      const headline = clean(reportHeadline(data, excludeBranded ? hidden : null), 280);
      // With branded queries hidden, the stored takeaways describe (and name) rows that are not shown:
      // they are rebuilt from the rows that are, with the report's own formulas.
      const takeaways = hidden > 0 ? reportTakeaways(data) : (report.data.takeaways ?? []);
      const rows = reportSections(data, limit, ctx.siteUrl);
      const body = (max: number) =>
        sectionNote(
          `SEARCH CONSOLE ${title} for ${display} (synced ${report.generatedAt.slice(0, 10)}; last 28 days against the 28 before; positions are averages, clicks per 28 days)${excludeBranded ? ` · branded queries hidden (brand words: ${tokens.join(", ") || "none"})` : ""}`,
          // The takeaways go before the rows: a long list (limit 100) must not crowd them out.
          [
            ...rows.slice(0, 1),
            { title: `The report's takeaways${hidden > 0 ? " (for the rows shown, branded hidden)" : ""}:`, lines: takeaways.map((t) => `- ${clean(t, 300)}`), share: 0.18 },
            ...(report.data.guide ? [{ title: `${clean(report.data.guide.title, 80)}:`, lines: report.data.guide.bullets.map((b) => `- ${clean(b, 200)}`), share: 0.12 }] : []),
            ...rows.slice(1),
          ],
          max,
        );
      const summary = withNote(summarizeReport(report.type, headline, data), (max) => (lead ? `${lead}\n${body(Math.max(300, max - lead.length - 1))}` : body(max)));
      return {
        raw: report,
        summary,
        export: reportTable(data, `${TOOL_META[name]?.label ?? name} — ${ctx.property ?? ctx.siteUrl}${excludeBranded ? " (branded hidden)" : ""}`),
      };
    } catch (err) {
      if (String((err as Error).message).includes("not_connected")) {
        return hint(GSC_NOT_CONNECTED, "/properties");
      }
      throw err;
    }
  });
}

/** The 28-day snapshot's rows per query or per page: clicks, impressions, weighted position. */
function rollUp(rows: QueryPageRow[], by: "query" | "page") {
  const acc = new Map<string, { key: string; clicks: number; impressions: number; posW: number; other: Map<string, number> }>();
  for (const r of rows) {
    const key = by === "query" ? r.query : r.page;
    if (!key) continue;
    const a = acc.get(key) ?? { key, clicks: 0, impressions: 0, posW: 0, other: new Map<string, number>() };
    a.clicks += r.clicks;
    a.impressions += r.impressions;
    a.posW += r.position * r.impressions;
    const o = by === "query" ? r.page : r.query;
    a.other.set(o, (a.other.get(o) ?? 0) + r.clicks + r.impressions / 1000);
    acc.set(key, a);
  }
  return [...acc.values()]
    .map((a) => ({
      key: a.key,
      clicks: a.clicks,
      impressions: a.impressions,
      ctr: a.impressions ? a.clicks / a.impressions : 0,
      position: a.impressions ? a.posW / a.impressions : 0,
      /** The best page of a query, or the best query of a page. */
      top: [...a.other.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? "",
      count: a.other.size,
    }))
    .sort((x, y) => y.clicks - x.clicks || y.impressions - x.impressions);
}

const gscMetricsTool = define("gsc_metrics", { type: "object", properties: { ...LIMIT_PARAM } }, async (args, ctx) => {
  if (!ctx.siteUrl) return hint(NO_PROPERTY, "/properties");
  const s = services();
  const limit = limitOf(args);
  try {
    const data = await s.getMetrics(ctx.siteUrl);
    // The same cached snapshot getMetrics was built from (just ensured), for the full query and page lists.
    const stored = await s.gscDataset(ctx.siteUrl).catch(() => null);
    const m = data.metrics;
    // A query's top page is the one the dashboard shows (lib/gsc/reports aggregateByQuery: the page
    // with the most clicks, the first one seen on a tie), not a pick of this tool's own.
    const attributed = new Map(stored ? aggregateByQuery(stored.dataset.current).map((q) => [q.query, q.page]) : []);
    const queries = stored ? rollUp(stored.dataset.current, "query").map((q) => ({ ...q, top: attributed.get(q.key) ?? q.top })) : [];
    const pages = stored ? rollUp(stored.dataset.current, "page") : [];
    const daily = m.daily ?? [];
    const sum = (pts: typeof daily) => pts.reduce((t, p) => t + p.clicks, 0);
    const best = [...daily].sort((a, b) => b.clicks - a.clicks)[0];
    const worst = [...daily].sort((a, b) => a.clicks - b.clicks)[0];
    const last7 = sum(daily.slice(-7));
    const prev7 = sum(daily.slice(-14, -7));
    const summary = withNote(
      {
        headline: `${data.property.displayName}: ${int(m.clicks)} clicks · ${int(m.impressions)} impressions (CTR ${pct(m.ctr)}, avg pos ${m.position.toFixed(1)})`,
        metrics: [
          { label: "clicks", value: int(m.clicks), delta: m.delta.clicks },
          { label: "impressions", value: int(m.impressions), delta: m.delta.impressions },
          { label: "CTR", value: pct(m.ctr), delta: m.delta.ctr },
          { label: "avg position", value: m.position.toFixed(1), delta: m.delta.position },
        ],
        table: {
          columns: ["Query", "Clicks", "Impr.", "Pos"],
          rows: m.topQueries
            .slice(0, 8)
            .map((q) => [clean(q.query, 60), q.clicks, q.impressions, q.position.toFixed(1)]),
        },
        link: { href: "/reports", label: "Open Search Performance" },
      },
      (max) =>
        sectionNote(
          `SEARCH CONSOLE performance of ${data.property.displayName}, last 28 days${daily.length ? ` (${daily[0].date} to ${daily[daily.length - 1].date})` : ""} against the 28 before (synced ${data.generatedAt.slice(0, 10)})`,
          [
            {
              lines: [
                `Clicks ${int(m.clicks)} (${signedPct(m.delta.clicks)}) · impressions ${int(m.impressions)} (${signedPct(m.delta.impressions)}) · CTR ${pct(m.ctr)} (${signedPct(m.delta.ctr)}) · avg position ${m.position.toFixed(1)} (${signedPct(m.delta.position)}; a + means it improved)`,
                `Queries by average position: ${m.positionBuckets.map((b) => `${b.label} ${int(b.count)}`).join(" · ")}`,
                ...(daily.length
                  ? [
                      `Daily clicks: best ${best.date} ${int(best.clicks)} · worst ${worst.date} ${int(worst.clicks)} · average ${int(sum(daily) / daily.length)}/day${daily.length >= 14 ? ` · last 7 days ${int(last7)} vs the 7 before ${int(prev7)} (${signedPct(prev7 ? ((last7 - prev7) / prev7) * 100 : null)})` : ""}`,
                      `Clicks/impressions per day: ${daily.map((p) => `${p.date.slice(5)} ${int(p.clicks)}/${int(p.impressions)}`).join(", ")}`,
                    ]
                  : []),
              ],
            },
            {
              title: `Top queries${queries.length > limit ? ` (first ${limit} of ${int(queries.length)})` : ""}:`,
              lines: compactRows((queries.length ? queries : m.topQueries.map((q) => ({ key: q.query, clicks: q.clicks, impressions: q.impressions, ctr: q.impressions ? q.clicks / q.impressions : 0, position: q.position, top: q.page, count: 1 }))).slice(0, limit), [
                { h: "query", v: (q) => q.key, max: 60 },
                { h: "clicks", v: (q) => int(q.clicks) },
                { h: "impr.", v: (q) => int(q.impressions) },
                { h: "CTR", v: (q) => pct(q.ctr) },
                { h: "pos", v: (q) => q.position.toFixed(1) },
                { h: "top page", v: (q) => pathOf(q.top, ctx.siteUrl), max: 60 },
              ]),
              share: 0.42,
            },
            {
              title: `Top pages${pages.length > limit ? ` (first ${limit} of ${int(pages.length)})` : ""}:`,
              lines: compactRows(pages.slice(0, limit), [
                { h: "page", v: (p) => pathOf(p.key, ctx.siteUrl), max: 70 },
                { h: "clicks", v: (p) => int(p.clicks) },
                { h: "impr.", v: (p) => int(p.impressions) },
                { h: "CTR", v: (p) => pct(p.ctr) },
                { h: "pos", v: (p) => p.position.toFixed(1) },
                { h: "queries", v: (p) => int(p.count) },
                { h: "top query", v: (p) => p.top, max: 50 },
              ]),
              empty: "(the page list is not available)",
            },
          ],
          max,
        ),
    );
    const exportRows = queries.map((q) => ({ query: q.key, clicks: q.clicks, impressions: q.impressions, ctr: Math.round(q.ctr * 10000) / 100, position: Math.round(q.position * 10) / 10, topPage: q.top }));
    return {
      raw: data,
      summary,
      export: exportRows.length ? tableOf(`Queries — ${data.property.displayName} (last 28 days)`, exportRows) : tableOf(`Top queries — ${data.property.displayName}`, m.topQueries),
    };
  } catch (err) {
    if (String((err as Error).message).includes("not_connected")) {
      return hint(GSC_NOT_CONNECTED, "/properties");
    }
    throw err;
  }
});

const INDEX_FILTERS = ["not_indexed", "problems", "crawled-not-indexed", "discovered-not-indexed", "excluded", "error", "unknown", "indexed", "all"] as const;
type IndexFilter = (typeof INDEX_FILTERS)[number];

const INDEX_FILTER_WORDS: Record<IndexFilter, string> = {
  not_indexed: "pages not known to be indexed (problems first, then pages never inspected)",
  problems: "pages Google reported a problem for (crawled or discovered but not indexed, excluded, error)",
  "crawled-not-indexed": "crawled, currently not indexed",
  "discovered-not-indexed": "discovered, currently not indexed",
  excluded: "excluded (noindex, canonical, redirect, 404, blocked …)",
  error: "inspection errors",
  unknown: "never inspected and no impressions",
  indexed: "indexed pages",
  all: "every page",
};

const PROBLEMS = new Set(["crawled-not-indexed", "discovered-not-indexed", "excluded", "error"]);

const indexationTool = define(
  "indexation",
  {
    type: "object",
    properties: {
      status: { type: "string", enum: INDEX_FILTERS, description: "Which pages to list (default not_indexed)." },
      ...LIMIT_PARAM,
      refresh: { type: "boolean", description: "Re-read the sitemaps and Search Console traffic first (free; spends no URL Inspection quota). Only when the user asks for fresh data." },
    },
  },
  async (args, ctx) => {
    if (!ctx.siteUrl) return hint(NO_PROPERTY, "/properties");
    const s = services();
    const filter = pickEnum<IndexFilter>(args.status, INDEX_FILTERS, "not_indexed");
    const limit = limitOf(args);
    try {
      let data = await s.getIndexation(ctx.siteUrl, {});
      // refresh re-reads the sitemaps and Search Console traffic — but not twice in a row: as
      // gsc_refresh, a report rebuilt in the last two minutes (by a refresh, an inspection, or the
      // read above when the saved one was stale) is answered as it is.
      let lead = "";
      if (bool(args.refresh, false)) {
        const age = s.now() - Date.parse(data.generatedAt);
        if (age >= 0 && age < RESYNC_GAP_MS) {
          lead = `Not rebuilt again: the Indexation report was rebuilt ${plural(Math.max(1, Math.round(age / 1000)), "second")} ago, and another rebuild this soon brings nothing new. The report below is that one.`;
        } else {
          data = await s.getIndexation(ctx.siteUrl, { force: true });
        }
      }
      const totals = data.totals;
      const pages = data.pages.filter((p) =>
        filter === "all" ? true : filter === "not_indexed" ? p.status !== "indexed" : filter === "problems" ? PROBLEMS.has(p.status) : p.status === filter,
      );
      const byStatus = new Map<string, number>();
      for (const p of data.pages) byStatus.set(p.status, (byStatus.get(p.status) ?? 0) + 1);
      const inSitemap = data.pages.filter((p) => p.inSitemap);
      const sitemapIndexed = inSitemap.filter((p) => p.status === "indexed").length;
      const canonicalOf = (p: IndexationPage): string =>
        p.googleCanonical && p.userCanonical && p.googleCanonical !== p.userCanonical ? `Google chose ${shortUrl(p.googleCanonical)} over ${shortUrl(p.userCanonical)}` : "";
      const summary = withNote(
        {
          headline: `${data.displayName}: ${int(totals.indexed)}/${int(totals.universe)} indexed (${totals.coveragePct}% coverage)${filter !== "not_indexed" ? ` · ${int(pages.length)} ${filter.replace(/_/g, " ")}` : ""}`,
          metrics: [
            { label: "indexed", value: int(totals.indexed) },
            { label: "not indexed", value: int(totals.notIndexed) },
            { label: "excluded", value: int(totals.excluded) },
            { label: "errors", value: int(totals.errors) },
          ],
          table: {
            columns: ["URL", "Status"],
            // Whole URLs: the Brain files each one as a page of the site (lib/brain/ingest TOOL_TABLE).
            rows: pages.slice(0, 8).map((p) => [clean(p.url, 160), p.status]),
          },
          link: { href: "/reports/indexation", label: "Open Indexation" },
        },
        (max) =>
          (lead ? `${lead}\n` : "") +
          sectionNote(
            `INDEXATION of ${data.displayName} (built ${data.generatedAt.slice(0, 10)}: the sitemaps, Search Console traffic and every URL Inspection saved so far; a page with impressions counts as indexed)`,
            [
              {
                lines: [
                  `${int(totals.universe)} pages known · ${int(totals.submitted)} in sitemaps · ${int(totals.indexed)} indexed (${totals.coveragePct}%) · ${int(totals.notIndexed)} not indexed · ${int(totals.excluded)} excluded · ${int(totals.errors)} errors · ${int(totals.unknown)} unknown (never inspected) · ${int(totals.inspected)} inspected`,
                  `By status: ${[...byStatus.entries()].map(([k, v]) => `${k} ${int(v)}`).join(" · ")}`,
                  `Sitemap URLs indexed: ${int(sitemapIndexed)}/${int(inSitemap.length)} · URL Inspection quota used today ${int(data.quota.usedToday)}/${int(data.quota.limit)} (indexation_inspect spends it)`,
                ],
              },
              {
                title: "Sitemaps (Google reports no per-sitemap indexed count):",
                lines: compactRows(data.sitemaps, [
                  { h: "sitemap", v: (m) => shortUrl(m.path), max: 90 },
                  { h: "submitted", v: (m) => int(m.submitted) },
                  { h: "errors", v: (m) => int(m.errors) },
                  { h: "warnings", v: (m) => int(m.warnings) },
                  { h: "last read", v: (m) => (m.lastDownloaded ?? "").slice(0, 10) },
                  { h: "pending", v: (m) => (m.isPending ? "yes" : "") },
                ]),
                empty: "(no sitemaps registered in Search Console)",
                share: 0.2,
              },
              {
                title: `${INDEX_FILTER_WORDS[filter]} — ${int(pages.length)}${pages.length > limit ? `, first ${limit}` : ""}:`,
                lines: compactRows(pages.slice(0, limit), [
                  { h: "page", v: (p) => pathOf(p.url, ctx.siteUrl), max: 70 },
                  { h: "status", v: (p) => p.status },
                  { h: "Google coverage", v: (p) => p.coverageState, max: 50 },
                  { h: "verdict", v: (p) => p.verdict },
                  { h: "last crawl", v: (p) => (p.lastCrawlTime ?? "").slice(0, 10) },
                  { h: "sitemap", v: (p) => (p.inSitemap ? "yes" : "no") },
                  { h: "impr.", v: (p) => int(p.impressions) },
                  { h: "canonical", v: canonicalOf, max: 90 },
                  { h: "diagnosis", v: (p) => p.ai?.whyNotIndexed ?? "", max: 110 },
                ]),
                empty: "(no pages with this status)",
              },
            ],
            lead ? Math.max(300, max - lead.length - 1) : max,
          ),
      );
      return {
        raw: data,
        summary,
        export: tableOf(`Indexation — ${data.displayName}${filter !== "all" ? ` (${filter.replace(/_/g, " ")})` : ""}`, pages, [
          "url", "status", "inSitemap", "impressions", "clicks", "coverageState", "verdict", "lastCrawlTime", "googleCanonical", "userCanonical", "inspectedAt",
        ]),
      };
    } catch (err) {
      if (String((err as Error).message).includes("not_connected")) {
        return hint(GSC_NOT_CONNECTED, "/properties");
      }
      throw err;
    }
  },
);

const internalLinksParams: ToolParameterSchema = {
  type: "object",
  properties: {
    job_id: { type: "string", description: "The jobId internal_links_start gave, once job_wait says it has finished: reads that crawl. Left out, the site's latest saved one." },
    ...LIMIT_PARAM,
  },
};

const internalLinksTool = define("internal_links", internalLinksParams, async (args, ctx) => {
  if (!ctx.siteUrl) {
    return hint("No property selected — pick a site to see its internal link graph.", "/properties");
  }

  // A job's crawl is read from the job itself. The latest saved one can be a different crawl: this one's
  // save can fail, and another crawl of the same site can be saved after it.
  const jobId = firstString(args.job_id, args.jobId);
  const job = jobId ? services().getInternalLinksJob(jobId) : null;
  if (jobId && job?.property !== ctx.siteUrl) {
    return hint(
      "No internal-links crawl with that id for this site — the app may have been restarted since.",
      "/seo/internal-links",
      "Call internal_links without job_id for the latest saved crawl. It can be an older one, so say when it's from.",
    );
  }
  if (job?.status === "running") {
    return hint("That internal-links crawl hasn't finished.", undefined, `Call job_wait with job_id "${jobId}" and kind "internal_links" first.`);
  }
  if (job && !job.map) return hint("That internal-links crawl failed, so there's nothing to read.", "/seo/internal-links");

  // Otherwise read-only: the graph is expensive to build, so chat uses the last saved run.
  const analysis = job?.map ?? (await services().getLatestInternalLinks(ctx.siteUrl));
  if (!analysis) {
    return hint(
      "No Internal Links analysis saved yet for this site — run it on the Internal Links page first, then ask again.",
      "/seo/internal-links",
    );
  }

  const stats = analysis.stats;
  const limit = limitOf(args);
  const day = analysis.generatedAt.slice(0, 10);
  const which = !job
    ? `the analysis saved ${day}`
    : job.saved === "yes"
      ? `the crawl made ${day}, now saved`
      : job.saved === "no"
        ? `the crawl made ${day}, which could NOT be saved: tell the user it's gone once the app restarts`
        : `the crawl made ${day}; whether it was saved isn't known yet, so don't say it was`;
  const href = job ? crawlHref(job.runId) : "/seo/internal-links";
  // Pages print as paths, with their host when it is not the property's own (a domain property spans subdomains).
  const home = ctx.siteUrl;
  const orphans = analysis.pages.filter((p) => p.isOrphan);
  // The page's own "weak" rule (lib/internal-links/build): indexed, not orphaned, under 3 in-content links in.
  const weak = analysis.pages.filter((p) => p.indexed && !p.isOrphan && p.inlinksContextual < 3).sort((a, b) => a.inlinksContextual - b.inlinksContextual || b.authority - a.authority);
  const strongest = [...analysis.pages].sort((a, b) => b.authority - a.authority).slice(0, 10);
  const suggestions = [...analysis.suggestions].sort((a, b) => b.score - a.score);

  const summary = withNote(
    {
      headline: `Internal links: ${int(stats.indexedPages)} indexed pages · ${int(stats.orphans)} orphans · ${int(stats.opportunities)} link opportunities`,
      metrics: [
        { label: "indexed pages", value: int(stats.indexedPages) },
        { label: "internal links", value: int(stats.contextualLinks) },
        { label: "orphans", value: int(stats.orphans) },
        { label: "opportunities", value: int(stats.opportunities) },
        { label: "weak pages", value: int(stats.weakPages) },
      ],
      table: {
        columns: ["Add link on", "Target", "Anchor", "Match"],
        rows: suggestions.slice(0, 8).map((s) => [
          clean(pathOf(s.sourceUrl, home), 60),
          clean(pathOf(s.targetUrl, home), 60),
          clean(s.anchor, 50),
          `${Math.round(100 * s.score)}%`,
        ]),
      },
      ...(href ? { link: { href, label: "Open Internal Links" } } : {}),
    },
    (max) =>
      sectionNote(
        `INTERNAL LINKS of ${analysis.property} (${which}; in-content links only, nav and footer links left out)`,
        [
          {
            lines: [
              `${int(stats.pages)} pages · ${int(stats.indexedPages)} indexed · ${int(stats.contextualLinks)} in-content links · ${stats.avgInlinks} links in per page on average · ${int(stats.orphans)} orphans · ${int(stats.weakPages)} weak pages · ${int(stats.opportunities)} link opportunities`,
            ],
          },
          {
            title: `Orphan pages — indexed, nothing links to them (${int(orphans.length)}):`,
            lines: compactRows(orphans.slice(0, limit), [
              { h: "page", v: (p) => pathOf(p.url, home), max: 70 },
              { h: "title", v: (p) => p.title, max: 60 },
              { h: "top query", v: (p) => p.topQuery, max: 40 },
            ]),
            empty: "(none — every indexed page has at least one in-content link)",
            share: 0.22,
          },
          {
            title: `Weak pages — under 3 in-content links in (${int(weak.length)}):`,
            lines: compactRows(weak.slice(0, limit), [
              { h: "page", v: (p) => pathOf(p.url, home), max: 70 },
              { h: "links in", v: (p) => p.inlinksContextual },
              { h: "links out", v: (p) => p.outlinks },
              { h: "authority", v: (p) => p.authority },
              { h: "top query", v: (p) => p.topQuery, max: 40 },
            ]),
            empty: "(none)",
            share: 0.2,
          },
          {
            title: `Best link opportunities (${int(suggestions.length)}; add a link ON the first page TO the second):`,
            lines: compactRows(suggestions.slice(0, limit), [
              { h: "on page", v: (s) => pathOf(s.sourceUrl, home), max: 60 },
              { h: "to page", v: (s) => pathOf(s.targetUrl, home), max: 60 },
              { h: "anchor", v: (s) => s.anchor, max: 50 },
              { h: "match", v: (s) => `${Math.round(100 * s.score)}%` },
              { h: "sentence", v: (s) => s.context, max: 110 },
            ]),
            empty: "(no opportunities)",
            share: 0.45,
          },
          {
            title: "Strongest pages (internal authority 0-100):",
            lines: strongest.map((p) => `${clean(pathOf(p.url, home), 70)} ${p.authority} · ${p.inlinksContextual} links in`),
          },
        ],
        max,
      ),
  );
  return {
    raw: analysis,
    summary,
    export: tableOf(`Internal link opportunities — ${analysis.property}`, suggestions, ["sourceUrl", "targetUrl", "anchor", "score", "direction", "context"]),
  };
});

/* ------------------------------------------------------------------ the registry */

/** Order matters: this is the order the model sees the tools in. */

/* --------------------------------------------------------------------- X tools */

/**
 * X is read through the one data provider (lib/x/data-provider). Without one these two tools aren't
 * offered to the model at all (lib/ai/agent/loop), and a call that comes anyway says so.
 *
 * Every call costs X data credits, so each one asks first (its `spend`) and counts toward the
 * answer's paid calls (catalog cost "x"). Nothing is asked when the call would spend nothing:
 * no query or handle (the tool asks the model what it meant) or no provider (it says so).
 */
const xOff = () => hint(X_DATA_OFF, undefined, "Say plainly that this app can't read X, and answer from what you have.");
const counted = (n: number | null | undefined): string => (typeof n === "number" ? String(n) : "—");
/** Posts one look reads, and gives the AI. Each one costs money, so it's no more than an answer uses. */
const X_READ = 10;
/** Goes above the posts: what they are, what they cost, and what they may be used for. */
const xNote = (x: XDataProvider, usd: number, lines: string[]): string =>
  [`Data from X, read just now${usd ? ` for ${usdWords(usd)}` : ""}${x.searchDays ? `. X searches cover the last ${x.searchDays} days` : ""}. ${ABOUT_PEOPLE}`, ...lines].join("\n");

const xQueryOf = (args: ToolArgs): string => firstString(args.query, args.q, args.topic).trim();
const xHandleOf = (args: ToolArgs): string => firstString(args.handle, args.username, args.account).replace(/^@/, "").trim();

/** The confirm card for an X call, or null when the call would spend nothing. */
const xAsk =
  (describe: (args: ToolArgs, x: XDataProvider) => Omit<SpendAsk, "spend"> | null | Promise<Omit<SpendAsk, "spend"> | null>) =>
  async (args: ToolArgs): Promise<SpendAsk | null> => {
    const x = await services().xData().catch(() => null);
    const ask = x && (await describe(args, x));
    return ask ? { ...ask, spend: "x" } : null;
  };

const xSearchTool = define(
  "x_search",
  {
    type: "object",
    properties: {
      query: { type: "string", description: "Topic, phrase or hashtag to search X for." },
      sort: { type: "string", description: "'Top' (default) or 'Latest'." },
    },
    required: ["query"],
  },
  async (args) => {
    const query = xQueryOf(args);
    if (!query) return hint("What should I search X for?");
    const x = await services().xData().catch(() => null);
    if (!x) return xOff();
    const sort = firstString(args.sort).toLowerCase() === "latest" ? "Latest" : "Top";
    const res = await x.search({ query, type: sort, limit: Math.max(X_READ, x.pages.minSearch) });
    if (!res.items.length) return hint(`No X posts found for "${query}"${x.searchDays ? ` in the last ${x.searchDays} days` : ""}.`);

    const lines = res.items.slice(0, X_READ).map((t, i) => {
      const s = t.stats ?? {};
      return `[${i + 1}] ${t.subtitle ?? ""} — ${(t.snippet ?? t.title).replace(/\s+/g, " ").slice(0, 240)}\n    ${counted(s.likes)} likes · ${counted(s.retweets)} reposts · ${counted(s.replies)} replies${s.views ? ` · ${s.views} views` : ""}`;
    });
    return {
      raw: { query, count: res.items.length },
      summary: {
        headline: `Searched X for “${query}” — ${res.items.length} posts`,
        note: xNote(x, res.usd, lines),
      },
    };
  },
  {
    spend: xAsk((args, x) => {
      const query = xQueryOf(args);
      return query
        ? {
            title: `Search X for “${clean(query, 80)}”`,
            detail: `Reads ${X_READ} posts through ${x.label}, for ${upToUsd(searchUsd(x, Math.max(X_READ, x.pages.minSearch)))}.${x.searchDays ? ` It covers the last ${x.searchDays} days.` : ""}`,
          }
        : null;
    }),
  },
);

const xAccountPostsTool = define(
  "x_account_posts",
  {
    type: "object",
    properties: {
      handle: { type: "string", description: "The X handle, with or without the leading @." },
    },
    required: ["handle"],
  },
  async (args) => {
    const handle = xHandleOf(args);
    if (!handle) return hint("Which X account should I read?");
    const x = await services().xData().catch(() => null);
    if (!x) return xOff();
    const got = await accountPosts(x, { handle, limit: X_READ }, (_step, run) => run(x));
    // Reposts are someone else's words — noise when studying how an account writes.
    const posts = got.posts.filter((p) => !p.isRetweet).slice(0, X_READ);
    if (!posts.length) return hint(got.why ?? `No public posts found for @${handle}.`);

    const lines = posts.map(
      (p, i) =>
        `[${i + 1}] ${p.text.replace(/\s+/g, " ").slice(0, 240)}\n    ${counted(p.likeCount)} likes · ${counted(p.retweetCount)} reposts · ${counted(p.replyCount)} replies${p.viewCount ? ` · ${p.viewCount} views` : ""}`,
    );
    return {
      raw: { handle, count: posts.length, followers: posts[0]?.authorFollowers ?? null },
      summary: {
        headline: `@${handle} — ${posts.length} recent posts`,
        note: xNote({ ...x, searchDays: undefined }, got.usd, lines),
      },
    };
  },
  {
    spend: xAsk(async (args, x) => {
      const handle = xHandleOf(args);
      return handle
        ? {
            title: `Read @${clean(handle, 60)}'s recent X posts`,
            detail: `Reads its latest ${X_READ} posts through ${x.label}, for ${upToUsd(postsUsd(x, X_READ, !!(await knownUser(handle))))}.`,
          }
        : null;
    }),
  },
);

const xScoreDraftTool = define(
  "x_score_draft",
  {
    type: "object",
    properties: {
      text: { type: "string", description: "The draft post text to score." },
      followers: { type: "number", description: "The author's follower count; picks which fitted stratum applies." },
    },
    required: ["text"],
  },
  async (args) => {
    const text = firstString(args.text, args.draft, args.post);
    if (!text.trim()) return hint("Give me the draft text to score.");
    const { scoreBothLanes } = await import("@/lib/x/score/score");
    const followers = typeof args.followers === "number" ? args.followers : null;
    const { reach, saves } = scoreBothLanes(
      { text, externalUrls: text.match(/https?:\/\/[^\s]+/g) ?? [] },
      { followers },
    );
    const factors = reach.factors
      .filter((f) => f.applied)
      .map((f) => `  · ${f.label}: ${f.lift > 0 ? "+" : ""}${f.lift.toFixed(1)}% (n=${f.n}, CI ${f.ciLow.toFixed(0)}–${f.ciHigh.toFixed(0)}%)`);
    return {
      raw: { reachBand: reach.band, savesBand: saves.band, population: reach.population },
      summary: {
        headline: `Reach ${reach.band} · Saves ${saves.band} (${reach.population} stratum)`,
        note: [
          `Reach: ${reach.band}. Saves: ${saves.band}.`,
          factors.length ? `Measured factors present:\n${factors.join("\n")}` : "No measured factors detected.",
          reach.limitation,
        ].join("\n\n"),
      },
    };
  },
);

/** The chat's memory — see ./brain. Offered whenever the chat has memory on. */
const brainTools: ToolDefinition[] = [
  define("brain_overview", brainOverviewParams, brainOverview),
  define("brain_search", brainSearchParams, brainSearch),
  define("brain_open", brainOpenParams, brainOpen),
  define("brain_recent", brainRecentParams, brainRecent),
  define("brain_remember", brainRememberParams, brainRemember),
  define("brain_forget", brainForgetParams, brainForget),
];

/** Names of the Brain tools, for the route's allowed-set logic. */
export const BRAIN_TOOL_NAMES: readonly string[] = brainTools.map((t) => t.meta.name);

const TOOLS: ToolDefinition[] = [
  ...brainTools,
  backlinksOverviewTool,
  backlinksGapTool,
  keywordResearchTool,
  serpAnalyzerTool,
  domainOverviewTool,
  domainKeywordGapTool,
  aiVisibilityTool,
  promptResearchTool,
  internalLinksTool,
  knowledgeBaseTool,
  fetchUrlTool,
  webSearchTool,
  xSearchTool,
  xAccountPostsTool,
  xScoreDraftTool,
  gscReportTool("gsc_strikers", "strikers"),
  gscReportTool("gsc_get_more_clicks", "get-more-clicks"),
  gscReportTool("gsc_search_trends", "search-trends"),
  gscReportTool("gsc_cannibalization", "cannibalization"),
  gscReportTool("gsc_rank_higher", "rank-higher"),
  gscMetricsTool,
  indexationTool,
  // Start and wait on work, make deliverables.
  ...gscTools,
  ...auditTools,
  jobWaitTool,
  ...contentTools,
  createCarouselTool,
  createThumbnailTool,
  llmsTxtTool,
  ...libraryTools,
  // Tool families
  ...plannerTools,
  ...docsTools,
  ...insightTools,
  ...jobsxTools,
  ...xdraftsTools,
  ...brandTools,
  ...floweditTools,
  ...flowimagesTools,
  ...creativeTools,
  ...geoxTools,
  ...aivisTools,
  ...fanoutTools,
  ...competitiveTools,
  ...trendsTools,
  ...appTools,
  ...scheduleTools,
  ...chatrunTools,
  ...localTools,
];

const BY_NAME: Record<string, ToolDefinition> = Object.fromEntries(
  TOOLS.map((tool) => [tool.meta.name, tool]),
);

/**
 * The `tools` array for a completion request. Passing `names` restricts the model to the tools
 * the user @-mentioned and their companions (the free tools their results send the model to:
 * audit_start's job_wait and audit_report); omitting it exposes all of them.
 */
export function buildToolSpecs(names?: string[]): ToolSpec[] {
  const wanted = new Set(names ?? []);
  for (const name of names ?? []) for (const next of TOOL_META[name]?.companions ?? []) wanted.add(next);
  const selected = names?.length ? TOOLS.filter((t) => wanted.has(t.meta.name)) : TOOLS;
  return selected.map((tool) => ({
    type: "function",
    function: {
      name: tool.meta.name,
      description: tool.meta.description,
      parameters: tool.parameters,
    },
  }));
}

/** Every tool the registry runs, for the catalog checks (tests) and the text protocol's list. */
export const REGISTERED_TOOL_NAMES: readonly string[] = TOOLS.map((tool) => tool.meta.name);

/** What the model is told about a result built from sample data. */
const SAMPLE_NOTE =
  "Sample data: no DataForSEO login is set up, so these rows and numbers are made up to show what the tool returns. Say so plainly, never present them as the user's real data, and point the user to Settings → API keys & models to connect DataForSEO. They cannot be saved with export_table.";

/** A sample (demo) result, marked so in its headline and its note. */
function asSample(result: ToolResult): ToolResult {
  const s = result.summary;
  return {
    ...result,
    summary: {
      ...s,
      headline: /\(demo\)/.test(s.headline) ? s.headline : `${s.headline} (demo)`,
      note: s.note ? `${SAMPLE_NOTE}\n${s.note}` : SAMPLE_NOTE,
    },
  };
}

/** "1,234" → 1234: the shown tables format their numbers for reading. */
const READABLE_NUMBER = /^-?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/;

/**
 * For a tool that keeps no full table of its own: the rows its result showed, numbers back as
 * numbers, marked partial so export_table says it saved only those, never "all rows".
 */
export function shownTable(summary: ToolSummary): ToolExportTable | undefined {
  if (!summary.table?.rows.length) return undefined;
  const cell = (v: string | number): string | number => (typeof v === "string" && READABLE_NUMBER.test(v.trim()) ? Number(v.replace(/,/g, "")) : v);
  return {
    title: summary.headline.slice(0, 120),
    headers: summary.table.columns,
    rows: summary.table.rows.map((row) => row.map(cell)),
    partial: true,
  };
}

/** Settles with "stopped" as soon as `signal` aborts, whatever `work` is still doing. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T | "stopped"> {
  if (!signal) return work;
  if (signal.aborted) return Promise.resolve("stopped");
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve("stopped");
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/**
 * Execute a tool call. Never throws: a failure becomes a one-line summary so the model
 * can explain it and carry on instead of the whole stream dying mid-answer.
 *
 * Order: a metered tool asks first (its `spend`; a decline or "nobody to ask" ends the call
 * with nothing spent and nothing recorded); the tool runs inside ctx.signal's reach — Stop
 * settles the call at once, and code below it reads the signal as the ambient one
 * (lib/ai/agent/signal: the DataForSEO client, AI calls, web search and page fetches end with it);
 * the full table behind the result is kept for export_table; then the Brain records it.
 */
export async function runTool(
  name: string,
  args: ToolArgs,
  ctx: ToolContext,
): Promise<ToolResult> {
  const tool = BY_NAME[name];
  if (!tool) return hint(`Unknown tool "${name}".`);
  if (ctx.signal?.aborted) return stopped();
  let result: ToolResult;
  let ok = true;
  try {
    if (tool.spend) {
      const ask = await tool.spend(args, ctx);
      const refused = ask ? await askToSpend(ctx, [ask]) : null;
      if (refused) return refused;
    }
    const outcome = await untilAborted(
      withAmbientSignal(anySignal(ctx.signal, ambientSignal()), () => tool.run(args, ctx)),
      ctx.signal,
    );
    // Stopped: whatever the tool was doing is no longer this run's business, and a half-done
    // call is not something the Brain should remember.
    if (outcome === "stopped") return stopped();
    result = outcome;
  } catch (err) {
    ok = false;
    result = {
      summary: {
        headline: `${TOOL_META[name]?.label ?? name} failed: ${String((err as Error)?.message ?? err).slice(0, 140)}`,
      },
    };
  }
  const raw = result.raw as { demo?: unknown; section?: unknown } | undefined;
  // Sample data (no DataForSEO login): every service marks it raw.demo. The model is told so in
  // the result itself, so it never quotes made-up numbers as the user's.
  const demo = ok && raw != null && raw.demo === true;
  if (demo) result = asSample(result);
  // The whole table behind the result, for export_table later in the conversation. Server-side only.
  if (ok && raw !== undefined) {
    if (demo) {
      // Nothing real to save, and an older real table of this tool must not be saved in its name.
      rememberTable(ctx, name, { title: result.summary.headline.slice(0, 120), headers: [], rows: [], demo: true });
    } else {
      const table = result.export ?? shownTable(result.summary);
      if (table) {
        rememberTable(ctx, name, table);
        // audit_report reads one section per call: "save the issues" must not get the pages
        // because they were read last, so each section's table is kept under its own name too.
        if (typeof raw?.section === "string" && raw.section) rememberTable(ctx, `${name}:${raw.section}`, table);
      }
    }
  }
  // Every call the agent makes feeds the Brain — this is the one place all of them pass.
  // Skipped: thrown failures; hint() results ("Search Console isn't connected", "couldn't read
  // that URL"), which carry no `raw` — recording those would overwrite a real earlier result
  // with a non-result; and demo data, which would otherwise plant sample domains as hubs. The
  // import is dynamic so the tool path never waits on it or cycles through it.
  const learned = ok && !ctx.demo && raw !== undefined && raw !== null && !demo;
  if (learned) {
    const summary = result.summary;
    void import("@/lib/brain/ingest")
      .then((m) =>
        m.recordToolCall({
          name,
          label: TOOL_META[name]?.label ?? name,
          args,
          summary,
          conversationId: ctx.conversationId ?? null,
          // What the tool actually ran against: the GSC site when one is selected.
          property: ctx.siteUrl ?? ctx.property ?? null,
          scope: ctx.scope ?? brainScopeOf(ctx.siteUrl ?? ctx.property),
        }),
      )
      .catch(() => undefined);
  }
  // The full table stays here (rememberTable): the result travels on to the model and the browser.
  const { export: _kept, ...out } = result;
  void _kept;
  return out;
}

export function getToolMeta(name: string): ToolMeta | undefined {
  return TOOL_META[name];
}
