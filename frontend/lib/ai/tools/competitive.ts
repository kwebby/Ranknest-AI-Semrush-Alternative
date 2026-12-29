/**
 * The "competitive" tool family — Backlink and competitor tables, keyword filters, SERP AI read, auto-link, Sheets export. Catalog entries: ./meta/competitive.ts; services: ./svc/competitive.ts
 * (reach them through services()). Registered by ./registry.ts.
 *
 * What each one is on its page, and what it spends:
 *  - backlinks_list: the Backlink Analyzer's tables (backlinks with the page's own filter chips —
 *    lib/backlinks/filters.ts, shared with the page — referring domains, networks, anchors, pages).
 *    One DataForSEO Backlinks call, a card every time. The tables have no sample data: without a
 *    DataForSEO login it is a hint at Settings, nothing asked.
 *  - backlinks_gap_pages: the Backlink Gap tab at page level, plus its opt-in side-by-side compare
 *    (four more bulk calls, which the card says). backlinks_gap (./registry) stays the domain list.
 *  - domain_keywords: Competitor Analysis' tables (organic keywords with the page's chips —
 *    lib/domain/filters.ts — top pages, subdomains, competitors) and the top-pages drill-down.
 *  - domain_compare: the Compare tab (four bulk calls for 2-5 domains).
 *  - serp_analyze_ai: the SERP Analyzer's AI read (lib/serp/analyze). The results page comes from
 *    the page's History when one of the same lookup was saved in the last day (./saved: free), else
 *    a DataForSEO card; then an AI card. A saved run that already carries an AI read answers free.
 *    The read is filed in the SERP Analyzer's History as the page files it ({ report, analysis }).
 *  - internal_links_autolink: the Internal Links page's AI auto-link (lib/internal-links/autolink,
 *    shared with POST /api/internal-links/autolink): candidate pages from the chat property's
 *    knowledge base, one completion per paragraph, and the route's guard on every answer (anchor =
 *    words in the paragraph, URL = one of the candidates). Suggestions only; nothing is changed.
 *  - export_sheet: the Export menu's Google Sheets export. It creates a file in the user's Google
 *    Drive — an external write — so it is approved on a card naming the sheet and the account.
 *
 * The table views, the compare and the gap keep no History on their pages (only the overview and
 * the SERP do), so nothing here is filed there except the SERP read; every result keeps its whole
 * table for export_table / export_sheet. Anything a page, a SERP or a knowledge base returned is
 * framed as data.
 *
 * Server-only.
 */

import { changeText } from "@/lib/domain/change";
import { isPlanError } from "@/lib/ai/plans";
import { normalizeTarget } from "@/lib/backlinks/service";
import { backlinkFilter, BACKLINK_FILTERS, TOXIC_SPAM_SCORE, type BacklinkFilterKey } from "@/lib/backlinks/filters";
import type {
  AnchorTableRow,
  BacklinkCompetitorRow,
  BacklinkMode,
  BacklinkRow,
  BacklinkTableResult,
  BacklinkTableView,
  DomainPageTableRow,
  GapPageRow,
  ReferringDomainRow,
  ReferringNetworkRow,
} from "@/lib/backlinks/types";
import { parseCsv } from "@/lib/csv";
import { organicFilter, type OrganicFilterKey } from "@/lib/domain/filters";
import { normalizeDomain } from "@/lib/domain/service";
import type {
  DomainCompareRow,
  DomainCompetitorRow,
  DomainKeywordRow,
  DomainPageRow,
  DomainSubdomainRow,
  DomainTableResult,
  DomainTableView,
} from "@/lib/domain/types";
import {
  AUTOLINK_MAX_LINKS,
  plainParagraph,
  type ExistingLink,
  AUTOLINK_MIN_TEXT,
  autolinkMaxTokens,
  findAutolinkCandidates,
  samePage,
  suggestAutolinks,
  type AutolinkCandidate,
  type AutolinkSuggestion,
} from "@/lib/internal-links/autolink";
import type { KbSearchReport } from "@/lib/kb/types";
import { engineLabel } from "@/lib/serp/mappers";
import { GOOGLE_AI_MODE_PRICE, PRICES_CHECKED, usd } from "@/lib/dataforseo/prices";
import type { SerpAnalysis, SerpEngineKey, SerpReport } from "@/lib/serp/types";
import { flowByRef, flowNotFound, mainPart, partsOf, refOf } from "./docs";
import {
  artifact,
  asData,
  askApproval,
  askToSpend,
  bool,
  clean,
  define,
  hint,
  int,
  isOwnProperty,
  isToolResult,
  list,
  num,
  offLimits,
  offLimitsHost,
  pickEnum,
  plural,
  recallTable,
  rememberedTables,
  scopeOf,
  shortDate,
  status,
  stopped,
  str,
} from "./kit";
import { isLocale, localeLabel, localeParams, resolveLocale, type Locale } from "./locale";
import { compactRows, pathOf, ROWS_DEFAULT, ROWS_MAX, sectionNote, shortUrl, withNote, type NoteSection } from "./rows";
import { canReuse } from "@/lib/brand/used";
import { keepRun, lookupSaved, refreshParam, savedNote, savedTag, type SavedKey, type SavedRun } from "./saved";
import { services } from "./services";
import type { SpendAsk, ToolArgs, ToolContext, ToolDefinition, ToolParameterSchema, ToolResult } from "./types";

const BACKLINKS = "/seo/backlinks";
const DOMAIN = "/seo/domain";
const SERP = "/seo/serp-analyzer";
const LINKS = "/seo/internal-links";
const KEYS = "/settings/keys";
const PROPERTIES = "/properties";

/* ───────────────────────────── shared ───────────────────────────── */

/** How many rows a note lists: the `limit` argument, 30 by default, 100 at most. */
const limitOf = (args: ToolArgs): number => num(args.limit, ROWS_DEFAULT, 1, ROWS_MAX);

const LIMIT_PARAM: ToolParameterSchema["properties"] = {
  limit: { type: "number", description: `How many rows to list in the answer (default ${ROWS_DEFAULT}, at most ${ROWS_MAX}); export_table saves the whole table.` },
};

/** DataForSEO's 0-1000 rank as the pages show it: authority out of 100 ("DR"). */
const dr = (rank: number | null | undefined): string => (rank == null || !Number.isFinite(rank) ? "—" : String(Math.round(rank / 10)));

const spam = (score: number | null | undefined): string => (score == null ? "—" : `${score}%`);

const day = (iso: string | null | undefined): string => (iso ? String(iso).slice(0, 10) : "—");

/** What a card adds about the market when the call is not the pages' default one. */
const marketOf = (locale: Locale): string => (locale.defaulted ? "" : ` Market: ${localeLabel(locale)}.`);

/** Is a DataForSEO login set up? Without one the services answer with sample data (or, for the backlink tables, nothing). */
const dfsReady = async (): Promise<boolean> => services().hasDataForSeoCredentials().catch(() => false);

/**
 * The confirm card for a DataForSEO lookup, as runTool shows it before run() — or null (nothing to
 * ask) when no DataForSEO login is set up (sample data, or a hint, spends nothing) or the call
 * cannot run (run() then says why).
 */
const dataForSeoAsk =
  (describe: (args: ToolArgs, ctx: ToolContext) => Omit<SpendAsk, "spend"> | null | Promise<Omit<SpendAsk, "spend"> | null>) =>
  async (args: ToolArgs, ctx: ToolContext): Promise<SpendAsk | null> => {
    const ask = await describe(args, ctx);
    if (!ask || !(await dfsReady())) return null;
    return { ...ask, spend: "dataforseo" };
  };

const NO_DFS_TABLES =
  "The Backlink Analyzer's tables need a DataForSEO login (there is no sample version of them). Nothing was asked or spent. The user can connect DataForSEO in Settings → API keys & models; backlinks_overview shows a sample profile meanwhile.";

/* ───────────────────────────── backlinks_list ───────────────────────────── */

const LIST_VIEWS = ["backlinks", "referring_domains", "networks", "anchors", "pages"] as const;
type ListView = (typeof LIST_VIEWS)[number];

const VIEW_OF: Record<ListView, BacklinkTableView> = {
  backlinks: "backlinks",
  referring_domains: "referring-domains",
  networks: "networks",
  anchors: "anchors",
  pages: "pages",
};

const VIEW_WORD: Record<ListView, string> = {
  backlinks: "backlinks",
  referring_domains: "referring domains",
  networks: "referring networks (subnets)",
  anchors: "anchors",
  pages: "most-linked pages",
};

/** How many rows each tab of the Backlink Analyzer loads, and in what order (components/backlinks/BacklinkAnalyzerView.tsx). */
const VIEW_LOAD: Record<ListView, { limit: number; orderBy?: string[] }> = {
  backlinks: { limit: 500 },
  referring_domains: { limit: 200, orderBy: ["rank,desc"] },
  networks: { limit: 100 },
  anchors: { limit: 100 },
  pages: { limit: 100, orderBy: ["page_summary.referring_domains,desc"] },
};

const FILTER_KEYS = BACKLINK_FILTERS.map((f) => f.key) as BacklinkFilterKey[];

const ORDERS = ["default", "authority", "spam", "newest", "backlinks", "referring_domains"] as const;
type ListOrder = (typeof ORDERS)[number];

/** The DataForSEO order each view supports for each `order` word (a view leaves out what it has no field for). */
const ORDER_FIELDS: Record<ListView, Partial<Record<ListOrder, string>>> = {
  backlinks: { authority: "domain_from_rank,desc", spam: "backlink_spam_score,desc", newest: "first_seen,desc" },
  referring_domains: { authority: "rank,desc", spam: "backlinks_spam_score,desc", newest: "first_seen,desc", backlinks: "backlinks,desc" },
  networks: { authority: "rank,desc", backlinks: "backlinks,desc", referring_domains: "referring_domains,desc" },
  anchors: { backlinks: "backlinks,desc", referring_domains: "referring_domains,desc", spam: "backlinks_spam_score,desc" },
  pages: {
    authority: "page_summary.rank,desc",
    backlinks: "page_summary.backlinks,desc",
    referring_domains: "page_summary.referring_domains,desc",
    spam: "page_summary.backlinks_spam_score,desc",
  },
};

/** "strongest first", for the headline: what an order_by reads as. */
function orderWord(orderBy: string[] | undefined): string {
  const first = orderBy?.[0] ?? "";
  if (!first) return "in DataForSEO's order";
  if (/spam/.test(first)) return "most spammy first";
  if (/first_seen,asc/.test(first)) return "oldest first";
  if (/first_seen/.test(first)) return "newest first";
  if (/search_volume/.test(first)) return "by search volume";
  if (/referring_domains/.test(first)) return "by referring domains";
  if (/backlinks/.test(first)) return "by backlinks";
  if (/rank/.test(first)) return "strongest first";
  return "in DataForSEO's order";
}

const viewOf = (args: ToolArgs): ListView => {
  const raw = str(args.view, args.table).toLowerCase().replace(/[\s-]+/g, "_");
  const alias: Record<string, ListView> = { domains: "referring_domains", refdomains: "referring_domains", ref_domains: "referring_domains", referring: "referring_domains", subnets: "networks", top_pages: "pages", links: "backlinks" };
  return (LIST_VIEWS as readonly string[]).includes(raw) ? (raw as ListView) : (alias[raw] ?? "backlinks");
};

/** The target and how DataForSEO reads it: a URL with a path is read as that page unless a mode says otherwise. */
function listTarget(args: ToolArgs, ctx: ToolContext): { target: string; mode: BacklinkMode } {
  const given = str(args.target, args.domain, args.url);
  const raw = given || ctx.property || "";
  const inferred: BacklinkMode = /^https?:\/\/[^/]+\/[^?#]+/i.test(raw) ? "url" : "domain";
  const mode = pickEnum(args.mode, ["domain", "subdomain", "url"] as const, given ? inferred : "domain");
  return { target: raw ? normalizeTarget(raw, mode) : "", mode };
}

interface ListPlan {
  view: ListView;
  filter: BacklinkFilterKey;
  order: ListOrder;
  /** The order asked for that this view cannot sort by (the view's own order is used). */
  orderIgnored: boolean;
  filterIgnored: boolean;
  limit: number;
  orderBy?: string[];
  filters?: [string, string, string | number | boolean][];
  statusType?: "lost" | "new" | "live";
}

function listPlan(args: ToolArgs): ListPlan {
  const view = viewOf(args);
  const filter = pickEnum(str(args.filter).toLowerCase(), FILTER_KEYS, "all");
  const order = pickEnum(str(args.order, args.sort).toLowerCase().replace(/[\s-]+/g, "_"), ORDERS, "default");
  const load = VIEW_LOAD[view];
  const preset = view === "backlinks" ? backlinkFilter(filter).params : null;
  const field = order === "default" ? undefined : ORDER_FIELDS[view][order];
  return {
    view,
    filter: view === "backlinks" ? filter : "all",
    order,
    orderIgnored: order !== "default" && !field,
    filterIgnored: view !== "backlinks" && filter !== "all",
    limit: load.limit,
    orderBy: field ? [field] : (preset?.orderBy ?? load.orderBy),
    filters: preset?.filters,
    statusType: preset?.statusType,
  };
}

/** "Toxic backlinks (spam ≥ 30)", "Referring domains": what a list holds, for headlines and cards. */
function listWhat(plan: ListPlan): string {
  if (plan.view !== "backlinks") return VIEW_WORD[plan.view].replace(/^./, (c) => c.toUpperCase());
  const f = backlinkFilter(plan.filter);
  if (plan.filter === "all") return "Backlinks";
  if (plan.filter === "toxic") return `Toxic backlinks (spam ≥ ${TOXIC_SPAM_SCORE})`;
  if (plan.filter === "editorial") return "Editorial (in-article) backlinks";
  return `${f.label} backlinks`;
}

const backlinkFlags = (r: BacklinkRow): string =>
  [r.isNew ? "new" : "", r.isLost ? "lost" : "", r.isBroken ? `broken${r.urlToStatus ? ` (${r.urlToStatus})` : ""}` : ""].filter(Boolean).join(", ");

/** The note's rows, the card's table and the export, per view. */
function listTables(result: BacklinkTableResult, limit: number): { lines: string[]; card: { columns: string[]; rows: (string | number)[][] }; export: { headers: string[]; rows: (string | number | boolean | null)[][] } } {
  switch (result.view) {
    case "backlinks": {
      const rows = result.rows;
      return {
        lines: compactRows(rows.slice(0, limit), [
          { h: "from page", v: (r: BacklinkRow) => shortUrl(r.urlFrom), max: 80 },
          { h: "to", v: (r) => pathOf(r.urlTo), max: 50 },
          { h: "anchor", v: (r) => r.anchor || (r.itemType && r.itemType !== "anchor" ? `(${r.itemType})` : "(empty)"), max: 50 },
          { h: "follow", v: (r) => (r.dofollow ? "dofollow" : "nofollow") },
          { h: "DR", v: (r) => dr(r.domainFromRank) },
          { h: "spam", v: (r) => spam(r.spamScore) },
          { h: "first seen", v: (r) => day(r.firstSeen) },
          { h: "last seen", v: (r) => day(r.lastSeen) },
          { h: "status", v: (r) => backlinkFlags(r) },
          { h: "placement", v: (r) => r.semanticLocation },
        ]),
        card: {
          columns: ["From", "Anchor", "DR", "Spam"],
          rows: rows.slice(0, 8).map((r) => [clean(r.domainFrom, 50), clean(r.anchor || "(empty)", 50), dr(r.domainFromRank), spam(r.spamScore)]),
        },
        export: {
          headers: ["domain_from", "url_from", "url_to", "anchor", "type", "dofollow", "dr", "page_rank", "spam_score", "first_seen", "last_seen", "new", "lost", "broken", "target_status", "country", "platform", "placement"],
          rows: rows.map((r) => [r.domainFrom, r.urlFrom, r.urlTo, r.anchor, r.itemType, r.dofollow, Math.round(r.domainFromRank / 10), Math.round(r.rank / 10), r.spamScore, r.firstSeen, r.lastSeen, r.isNew, r.isLost, r.isBroken, r.urlToStatus, r.country, r.platformTypes.join("; "), r.semanticLocation]),
        },
      };
    }
    case "referring-domains": {
      const rows = result.rows;
      return {
        lines: compactRows(rows.slice(0, limit), [
          { h: "domain", v: (r: ReferringDomainRow) => r.domain, max: 60 },
          { h: "DR", v: (r) => dr(r.rank) },
          { h: "backlinks", v: (r) => int(r.backlinks) },
          { h: "dofollow", v: (r) => int(r.dofollow) },
          { h: "nofollow", v: (r) => int(r.nofollow) },
          { h: "spam", v: (r) => spam(r.spamScore) },
          { h: "first seen", v: (r) => day(r.firstSeen) },
          { h: "lost", v: (r) => (r.lostDate ? day(r.lostDate) : "") },
          { h: "broken", v: (r) => (r.brokenBacklinks ? int(r.brokenBacklinks) : "") },
          { h: "country", v: (r) => r.country },
          { h: "type", v: (r) => r.platformTypes.join(", "), max: 30 },
        ]),
        card: { columns: ["Domain", "DR", "Backlinks", "Spam"], rows: rows.slice(0, 8).map((r) => [clean(r.domain, 60), dr(r.rank), int(r.backlinks), spam(r.spamScore)]) },
        export: {
          headers: ["domain", "dr", "backlinks", "referring_pages", "dofollow", "nofollow", "spam_score", "first_seen", "lost_date", "broken_backlinks", "country", "platform"],
          rows: rows.map((r) => [r.domain, Math.round(r.rank / 10), r.backlinks, r.referringPages, r.dofollow, r.nofollow, r.spamScore, r.firstSeen, r.lostDate, r.brokenBacklinks, r.country, r.platformTypes.join("; ")]),
        },
      };
    }
    case "networks": {
      const rows = result.rows;
      return {
        lines: compactRows(rows.slice(0, limit), [
          { h: "network", v: (r: ReferringNetworkRow) => r.network, max: 40 },
          { h: "DR", v: (r) => dr(r.rank) },
          { h: "backlinks", v: (r) => int(r.backlinks) },
          { h: "ref. domains", v: (r) => int(r.referringDomains) },
          { h: "main domains", v: (r) => int(r.referringMainDomains) },
          { h: "broken", v: (r) => int(r.brokenBacklinks) },
          { h: "country", v: (r) => r.topCountry },
          { h: "TLD", v: (r) => r.topTld },
          { h: "platform", v: (r) => r.topPlatform },
          { h: "PBN risk", v: (r) => `${r.risk}/100` },
        ]),
        card: { columns: ["Network", "Ref. domains", "Backlinks", "Risk"], rows: rows.slice(0, 8).map((r) => [clean(r.network, 40), int(r.referringDomains), int(r.backlinks), `${r.risk}/100`]) },
        export: {
          headers: ["network", "dr", "backlinks", "referring_domains", "referring_main_domains", "broken_backlinks", "top_country", "top_tld", "top_platform", "pbn_risk"],
          rows: rows.map((r) => [r.network, Math.round(r.rank / 10), r.backlinks, r.referringDomains, r.referringMainDomains, r.brokenBacklinks, r.topCountry, r.topTld, r.topPlatform, r.risk]),
        },
      };
    }
    case "anchors": {
      const rows = result.rows;
      const flags = (r: AnchorTableRow) => [r.overOptimized ? "over-optimised" : "", r.spammy ? "footprint (many links, few domains)" : ""].filter(Boolean).join(", ");
      return {
        lines: compactRows(rows.slice(0, limit), [
          { h: "anchor", v: (r: AnchorTableRow) => r.anchor || "(empty)", max: 70 },
          { h: "backlinks", v: (r) => int(r.backlinks) },
          { h: "ref. domains", v: (r) => int(r.referringDomains) },
          { h: "dofollow domains", v: (r) => int(r.dofollowDomains) },
          { h: "spam", v: (r) => spam(r.spamScore) },
          { h: "flags", v: (r) => flags(r) },
        ]),
        card: { columns: ["Anchor", "Backlinks", "Ref. domains"], rows: rows.slice(0, 8).map((r) => [clean(r.anchor || "(empty)", 60), int(r.backlinks), int(r.referringDomains)]) },
        export: {
          headers: ["anchor", "backlinks", "referring_domains", "dofollow_domains", "spam_score", "over_optimized", "spammy"],
          rows: rows.map((r) => [r.anchor, r.backlinks, r.referringDomains, r.dofollowDomains, r.spamScore, r.overOptimized, r.spammy]),
        },
      };
    }
    case "pages": {
      const rows = result.rows;
      return {
        lines: compactRows(rows.slice(0, limit), [
          { h: "page", v: (r: DomainPageTableRow) => shortUrl(r.url), max: 90 },
          { h: "ref. domains", v: (r) => int(r.referringDomains) },
          { h: "backlinks", v: (r) => int(r.backlinks) },
          { h: "DR", v: (r) => dr(r.rank) },
          { h: "spam", v: (r) => spam(r.spamScore) },
          { h: "title", v: (r) => r.title, max: 60 },
          { h: "words", v: (r) => (r.wordsCount == null ? "—" : int(r.wordsCount)) },
        ]),
        card: { columns: ["Page", "Ref. domains", "Backlinks"], rows: rows.slice(0, 8).map((r) => [clean(shortUrl(r.url), 70), int(r.referringDomains), int(r.backlinks)]) },
        export: {
          headers: ["url", "referring_domains", "backlinks", "dr", "spam_score", "title", "words", "internal_links", "external_links"],
          rows: rows.map((r) => [r.url, r.referringDomains, r.backlinks, Math.round(r.rank / 10), r.spamScore, r.title, r.wordsCount, r.internalLinks, r.externalLinks]),
        },
      };
    }
  }
}

const backlinksListTool = define(
  "backlinks_list",
  {
    type: "object",
    properties: {
      target: { type: "string", description: "Domain, subdomain or URL. Defaults to the chat's property." },
      mode: { type: "string", enum: ["domain", "subdomain", "url"], description: "How the target is read: the whole domain (default), one subdomain, or one exact URL (a URL with a path is read as that page)." },
      view: { type: "string", enum: LIST_VIEWS, description: "Which table (default backlinks)." },
      filter: { type: "string", enum: FILTER_KEYS, description: `backlinks view only, the page's chips: all (default), dofollow, toxic (spam ≥ ${TOXIC_SPAM_SCORE}), new, lost, broken, editorial (in-article).` },
      order: { type: "string", enum: ORDERS, description: "Sort: default (the page's order for that table/filter), authority, spam, newest, backlinks, referring_domains — where the table has that column." },
      ...LIMIT_PARAM,
    },
  },
  async (args, ctx) => {
    const { target, mode } = listTarget(args, ctx);
    if (!target) return hint('Which domain? e.g. "toxic backlinks of example.com".', BACKLINKS);
    if (!(await dfsReady())) return hint("Not run: the backlink tables need a DataForSEO login.", KEYS, NO_DFS_TABLES);
    const plan = listPlan(args);
    const limit = limitOf(args);
    const s = services();
    const result = await s.backlinksTable({
      view: VIEW_OF[plan.view],
      target,
      mode,
      limit: plan.limit,
      offset: 0,
      filters: plan.filters,
      orderBy: plan.orderBy,
      backlinksStatusType: plan.statusType,
      // The page's defaults: subdomains rolled in, self-links left out.
      includeSubdomains: true,
      excludeInternal: true,
    });
    const what = listWhat(plan);
    const rows = result.rows.length;
    const total = result.view === "backlinks" ? result.total : null;
    const tables = listTables(result, limit);
    const empty = plan.view === "backlinks" ? backlinkFilter(plan.filter).empty : `No ${VIEW_WORD[plan.view]} returned.`;
    const orderText = orderWord(plan.orderBy);
    const modeText = mode === "domain" ? "" : mode === "url" ? " (this URL only)" : " (this subdomain)";
    const summary = withNote(
      {
        headline: rows
          ? `${what} of ${clean(target, 80)}${modeText}: ${total != null ? `${int(total)} in all, ` : ""}${int(rows)} loaded, ${orderText}`
          : `${what} of ${clean(target, 80)}${modeText}: none — ${empty}`,
        metrics: [
          ...(total != null ? [{ label: "matching", value: int(total) }] : []),
          { label: "rows loaded", value: int(rows) },
        ],
        ...(tables.card.rows.length ? { table: tables.card } : {}),
        link: { href: BACKLINKS, label: "Open Backlink Analyzer" },
      },
      (max) =>
        sectionNote(
          `${what.toUpperCase()} of ${clean(target, 120)}${modeText} (DataForSEO Backlinks; DR = rank / 10, as the Backlink Analyzer shows it; ${orderText})`,
          [
            {
              lines: [
                total != null
                  ? `${int(total)} match; ${int(rows)} loaded (the page's first load), listing ${Math.min(limit, rows)}. export_table saves the ${int(rows)} loaded rows.`
                  : `${int(rows)} rows (the page's load), listing ${Math.min(limit, rows)}. export_table saves all ${int(rows)}.`,
                ...(plan.filterIgnored ? ["The filter applies to the backlinks view only, so this table is unfiltered."] : []),
                ...(plan.orderIgnored ? [`This table cannot be sorted by ${plan.order.replace(/_/g, " ")}: it is in the page's own order.`] : []),
              ],
            },
            { lines: tables.lines, empty: `(${empty})` },
          ],
          max,
        ),
    );
    return {
      raw: { target, mode, view: plan.view, filter: plan.filter, order: plan.order, rows, total },
      summary,
      export: { title: `${what} of ${target}`, headers: tables.export.headers, rows: tables.export.rows },
    };
  },
  {
    spend: dataForSeoAsk((args, ctx) => {
      const { target, mode } = listTarget(args, ctx);
      if (!target) return null;
      const plan = listPlan(args);
      return {
        title: `${listWhat(plan)} of ${clean(target, 80)}${mode === "url" ? " (this URL)" : mode === "subdomain" ? " (this subdomain)" : ""}`,
        detail: `One DataForSEO Backlinks call: up to ${int(plan.limit)} rows, as the Backlink Analyzer's tab loads them.`,
      };
    }),
  },
);

/* ───────────────────────────── backlinks_gap_pages ───────────────────────────── */

const gapTargets = (args: ToolArgs, ctx: ToolContext): { target: string; competitors: string[] } => {
  const target = normalizeTarget(str(args.domain, ctx.property), "domain");
  const competitors = list(args.competitors, 19)
    .map((c) => normalizeTarget(c, "domain"))
    .filter((c, i, all) => c && c.toLowerCase() !== target.toLowerCase() && all.indexOf(c) === i);
  return { target, competitors };
};

const backlinksGapPagesTool = define(
  "backlinks_gap_pages",
  {
    type: "object",
    properties: {
      domain: { type: "string", description: "Your domain. Defaults to the chat's property." },
      competitors: { type: "array", items: { type: "string" }, description: "One or more competitor domains." },
      compare: { type: "boolean", description: "Also put you and the competitors side by side (DR, backlinks, referring domains, spam): 4 more DataForSEO bulk calls. Default false." },
      ...LIMIT_PARAM,
    },
    required: ["competitors"],
  },
  async (args, ctx) => {
    const { target, competitors } = gapTargets(args, ctx);
    if (!target || !competitors.length) return hint("I need your domain and at least one competitor domain.", BACKLINKS);
    const compare = bool(args.compare, false);
    const limit = limitOf(args);
    const s = services();
    // Without a DataForSEO login both answer with the sample set, which carries no flag of its own.
    const demo = !(await dfsReady());
    const [gap, side] = await Promise.all([
      s.backlinksGap({ target, competitors, level: "page", limit: 100 }),
      compare ? s.backlinksCompare({ target, competitors }) : Promise.resolve(null),
    ]);
    const rows = gap.pageRows;
    const rivals = gap.competitors.length ? gap.competitors : competitors;
    const sideRows: BacklinkCompetitorRow[] = side ?? [];
    const sections: NoteSection[] = [
      {
        lines: [
          `${int(rows.length)} linking pages${rows.length > limit ? `, listing ${limit}` : ""}${demo ? "." : ` (export_table saves all ${int(rows.length)}).`}`,
          ...(rows.length ? [`Domains among them: ${int(new Set(rows.map((r) => r.domain)).size)}.`] : []),
        ],
      },
      {
        lines: compactRows(rows.slice(0, limit), [
          { h: "linking page", v: (r: GapPageRow) => shortUrl(r.url), max: 90 },
          { h: "DR", v: (r) => dr(r.domainRank) },
          { h: "page rank", v: (r) => dr(r.pageRank) },
          { h: "anchor", v: (r) => r.anchor || (r.itemType !== "anchor" ? `(${r.itemType})` : "(empty)"), max: 50 },
          { h: "follow", v: (r) => (r.dofollow ? "dofollow" : "nofollow") },
          { h: "spam", v: (r) => spam(r.spamScore) },
          { h: "first seen", v: (r) => day(r.firstSeen) },
          { h: "links to", v: (r) => r.linksTo.join(", "), max: 70 },
        ]),
        empty: "(no gap pages)",
        share: compare ? 0.75 : undefined,
      },
      ...(compare
        ? [
            {
              title: "Side by side (DataForSEO bulk; DR = rank / 10):",
              lines: compactRows(sideRows, [
                { h: "domain", v: (r: BacklinkCompetitorRow) => (r.domain === target ? `${r.domain} (you)` : r.domain), max: 60 },
                { h: "DR", v: (r) => dr(r.rank) },
                { h: "backlinks", v: (r) => int(r.backlinks) },
                { h: "ref. domains", v: (r) => int(r.referringDomains) },
                { h: "spam", v: (r) => spam(r.spamScore) },
              ]),
              empty: "(the compare returned nothing)",
            },
          ]
        : []),
    ];
    const summary = withNote(
      {
        headline: `${int(rows.length)} pages link to ${clean(rivals.slice(0, 3).join(", "), 120)}${rivals.length > 3 ? ` +${rivals.length - 3}` : ""} but not ${clean(target, 80)}${demo ? " (demo)" : ""}`,
        metrics: [
          { label: "gap pages", value: int(rows.length) },
          { label: "competitors", value: String(rivals.length) },
        ],
        ...(rows.length
          ? { table: { columns: ["Linking page", "DR", "Links to"], rows: rows.slice(0, 8).map((r) => [clean(shortUrl(r.url), 70), dr(r.domainRank), clean(r.linksTo.join(", "), 60)]) } }
          : {}),
        link: { href: BACKLINKS, label: "Open Backlink Gap" },
      },
      (max) => sectionNote(`PAGE-LEVEL BACKLINK GAP: pages linking to ${clean(rivals.join(", "), 200)} but not ${clean(target, 80)} (DataForSEO, strongest first; DR = domain rank / 10)`, sections, max),
    );
    return {
      raw: { target, competitors: rivals, level: "page", rows: rows.length, compare: compare ? sideRows : null, demo },
      summary,
      export: {
        title: `Page-level backlink gap for ${target}`,
        headers: ["url", "domain", "anchor", "type", "dofollow", "dr", "page_rank", "spam_score", "first_seen", "links_to"],
        rows: rows.map((r) => [r.url, r.domain, r.anchor, r.itemType, r.dofollow, Math.round(r.domainRank / 10), Math.round(r.pageRank / 10), r.spamScore, r.firstSeen, r.linksTo.join("; ")]),
      },
    };
  },
  {
    spend: dataForSeoAsk((args, ctx) => {
      const { target, competitors } = gapTargets(args, ctx);
      if (!target || !competitors.length) return null;
      const compare = bool(args.compare, false);
      return {
        title: `Page-level backlink gap: ${clean(target, 80)} vs ${plural(competitors.length, "competitor")}`,
        detail: `One DataForSEO Backlinks page-intersection call.${compare ? " Plus 4 bulk calls (rank, spam score, backlinks, referring domains) for the side-by-side compare." : ""}`,
      };
    }),
  },
);

/* ───────────────────────────── domain_keywords ───────────────────────────── */

const DK_VIEWS = ["keywords", "pages", "subdomains", "competitors"] as const;
type DkView = (typeof DK_VIEWS)[number];

const DK_TABLE: Record<DkView, DomainTableView> = { keywords: "organic", pages: "pages", subdomains: "subdomains", competitors: "competitors" };

/** The chat's words for the page's chips (improved = the "up" chip, declined = "down"). */
const DK_FILTERS = ["all", "top3", "new", "improved", "declined", "lost"] as const;
type DkFilter = (typeof DK_FILTERS)[number];
const DK_PRESET: Record<DkFilter, OrganicFilterKey> = { all: "all", top3: "top3", new: "new", improved: "up", declined: "down", lost: "lost" };

/** Rows each tab of Competitor Analysis loads (components/domain/DomainResearchView.tsx); subdomains and competitors take the service's own. */
const DK_LOAD: Record<DkView, number | undefined> = { keywords: 1000, pages: 100, subdomains: undefined, competitors: undefined };

const dkFilterOf = (args: ToolArgs): DkFilter => {
  const raw = str(args.filter).toLowerCase().replace(/[\s_-]+/g, "");
  const alias: Record<string, DkFilter> = { up: "improved", down: "declined", top: "top3", top3: "top3", gained: "new" };
  return (DK_FILTERS as readonly string[]).includes(raw) ? (raw as DkFilter) : (alias[raw] ?? "all");
};

const dkViewOf = (args: ToolArgs): DkView => {
  const raw = str(args.view).toLowerCase();
  const alias: Record<string, DkView> = { organic: "keywords", keyword: "keywords", top_pages: "pages", page: "pages", subdomain: "subdomains", competitor: "competitors" };
  return (DK_VIEWS as readonly string[]).includes(raw) ? (raw as DkView) : (alias[raw] ?? "keywords");
};

/** A page to drill into: a full URL, or a path on the domain ("/blog/x"). */
function pageUrlOf(args: ToolArgs, target: string): string {
  const raw = str(args.page_url, args.page, args.url);
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith("/")) return target ? `https://${target}${raw}` : "";
  return `https://${raw}`;
}

/** "new", "up 2 on the whole results page", "lost (was #5)", as on the page (lib/domain/change). Never an earlier position: DataForSEO gives none. */
function changeOf(r: DomainKeywordRow): string {
  if (r.isLost) return `lost (was #${r.position})`;
  const change = changeText(r);
  return change && change !== "new" ? `${change} on the whole results page` : change;
}

const kwCols = (withUrl: boolean) =>
  [
    { h: "keyword", v: (r: DomainKeywordRow) => r.keyword, max: 60 },
    { h: "pos", v: (r: DomainKeywordRow) => (r.position ? `#${r.position}` : "—") },
    { h: "change", v: (r: DomainKeywordRow) => changeOf(r) },
    { h: "volume", v: (r: DomainKeywordRow) => int(r.volume) },
    { h: "KD", v: (r: DomainKeywordRow) => (r.kd == null ? "—" : Math.round(r.kd)) },
    { h: "intent", v: (r: DomainKeywordRow) => r.intent },
    { h: "traffic", v: (r: DomainKeywordRow) => int(r.etv) },
    { h: "SERP features", v: (r: DomainKeywordRow) => r.serpFeatures.join(", "), max: 60 },
    ...(withUrl ? [{ h: "URL", v: (r: DomainKeywordRow) => pathOf(r.url), max: 60 }] : []),
  ];

const kwExport = (rows: DomainKeywordRow[]) => ({
  headers: ["keyword", "position", "change", "places_moved", "volume", "kd", "intent", "traffic_etv", "cpc", "serp_features", "url", "featured_snippet", "lost"],
  rows: rows.map((r) => [r.keyword, r.position, changeOf(r), r.moved ?? null, r.volume, r.kd, r.intent, Math.round(r.etv), r.cpc, r.serpFeatures.join(" "), r.url, r.isFeaturedSnippet, r.isLost]),
});

const kwCard = (rows: DomainKeywordRow[]) => ({
  columns: ["Keyword", "Pos", "Volume", "Change"],
  rows: rows.slice(0, 8).map((r) => [clean(r.keyword, 60), r.position ? `#${r.position}` : "—", int(r.volume), changeOf(r) || "—"]),
});

function domainViewTables(result: DomainTableResult, limit: number): { lines: string[]; card: { columns: string[]; rows: (string | number)[][] }; export: { headers: string[]; rows: (string | number | boolean | null)[][] } } {
  switch (result.view) {
    case "organic":
      return { lines: compactRows(result.rows.slice(0, limit), kwCols(true)), card: kwCard(result.rows), export: kwExport(result.rows) };
    case "pages":
      return {
        lines: compactRows(result.rows.slice(0, limit), [
          { h: "page", v: (r: DomainPageRow) => shortUrl(r.url), max: 90 },
          { h: "traffic", v: (r) => int(r.etv) },
          { h: "keywords", v: (r) => int(r.keywords) },
          { h: "value $/mo", v: (r) => (r.trafficCost == null ? "—" : int(r.trafficCost)) },
          { h: "#1 / 2-3 / 4-10", v: (r) => `${int(r.dist.p1)} / ${int(r.dist.p2_3)} / ${int(r.dist.p4_10)}` },
          { h: "up / down / new / lost", v: (r) => `${int(r.movers.up)} / ${int(r.movers.down)} / ${int(r.movers.neu)} / ${int(r.movers.lost)}` },
        ]),
        card: { columns: ["Page", "Traffic", "Keywords"], rows: result.rows.slice(0, 8).map((r) => [clean(shortUrl(r.url), 70), int(r.etv), int(r.keywords)]) },
        export: {
          headers: ["url", "traffic_etv", "keywords", "traffic_value", "pos_1", "pos_2_3", "pos_4_10", "pos_11_20", "up", "down", "new", "lost"],
          rows: result.rows.map((r) => [r.url, Math.round(r.etv), r.keywords, r.trafficCost, r.dist.p1, r.dist.p2_3, r.dist.p4_10, r.dist.p11_20, r.movers.up, r.movers.down, r.movers.neu, r.movers.lost]),
        },
      };
    case "subdomains":
      return {
        lines: compactRows(result.rows.slice(0, limit), [
          { h: "subdomain", v: (r: DomainSubdomainRow) => r.subdomain, max: 70 },
          { h: "traffic", v: (r) => int(r.etv) },
          { h: "keywords", v: (r) => int(r.keywords) },
        ]),
        card: { columns: ["Subdomain", "Traffic", "Keywords"], rows: result.rows.slice(0, 8).map((r) => [clean(r.subdomain, 60), int(r.etv), int(r.keywords)]) },
        export: { headers: ["subdomain", "traffic_etv", "keywords"], rows: result.rows.map((r) => [r.subdomain, Math.round(r.etv), r.keywords]) },
      };
    case "competitors":
      return {
        lines: compactRows(result.rows.slice(0, limit), [
          { h: "domain", v: (r: DomainCompetitorRow) => r.domain, max: 60 },
          { h: "shared keywords", v: (r) => int(r.intersections) },
          { h: "avg pos", v: (r) => (r.avgPosition ? r.avgPosition.toFixed(1) : "—") },
          { h: "their traffic on shared", v: (r) => int(r.commonTraffic) },
          { h: "total traffic", v: (r) => int(r.totalTraffic) },
          { h: "total keywords", v: (r) => int(r.totalKeywords) },
          { h: "authority", v: (r) => (r.authority == null ? "—" : r.authority) },
        ]),
        card: { columns: ["Domain", "Shared keywords", "Traffic"], rows: result.rows.slice(0, 8).map((r) => [clean(r.domain, 60), int(r.intersections), int(r.totalTraffic)]) },
        export: {
          headers: ["domain", "shared_keywords", "avg_position", "their_traffic_on_shared", "your_traffic_on_shared", "total_traffic", "total_keywords", "authority"],
          rows: result.rows.map((r) => [r.domain, r.intersections, r.avgPosition, Math.round(r.commonTraffic), Math.round(r.yourCommonTraffic), Math.round(r.totalTraffic), r.totalKeywords, r.authority]),
        },
      };
  }
}

const DK_WORD: Record<DkView, string> = { keywords: "organic keywords", pages: "top pages", subdomains: "subdomains", competitors: "organic competitors" };
const DK_FILTER_WORD: Record<DkFilter, string> = { all: "", top3: "top-3 ", new: "new ", improved: "improved ", declined: "declined ", lost: "lost " };

const DK_DETAIL: Record<DkView, string> = {
  keywords: "One DataForSEO Labs call: up to 1,000 ranked keywords, as Competitor Analysis' first load.",
  pages: "One DataForSEO Labs call: the top 100 pages.",
  subdomains: "One DataForSEO Labs call: the subdomains.",
  competitors: "Two DataForSEO calls: Labs competitors, then their authority.",
};

const domainKeywordsTool = define(
  "domain_keywords",
  {
    type: "object",
    properties: {
      domain: { type: "string", description: "Domain to read. Defaults to the chat's property." },
      view: { type: "string", enum: DK_VIEWS, description: "Which table (default keywords)." },
      filter: { type: "string", enum: DK_FILTERS, description: "keywords view only, the page's chips: all (default), top3, new, improved, declined, lost (keywords it no longer ranks for)." },
      page_url: { type: "string", description: "Instead of a table: the keywords this one page ranks for (a URL, or a path on the domain such as /blog/x)." },
      ...LIMIT_PARAM,
      ...localeParams(),
    },
  },
  async (args, ctx) => {
    const target = normalizeDomain(str(args.domain, ctx.property));
    const pageUrl = pageUrlOf(args, target);
    if (!target && !pageUrl) return hint('Which domain? e.g. "keywords competitor.com lost".', DOMAIN);
    const locale = await resolveLocale(args, DOMAIN);
    if (!isLocale(locale)) return locale;
    const limit = limitOf(args);
    const market = localeLabel(locale);
    const s = services();
    const demo = !(await dfsReady());

    if (pageUrl) {
      const rows = await s.pageKeywords({ url: pageUrl, locationName: locale.location, languageCode: locale.language, limit: Math.max(25, limit) });
      const summary = withNote(
        {
          headline: `${clean(shortUrl(pageUrl), 120)} ranks for ${plural(rows.length, "keyword")} · ${market}${demo ? " (demo)" : ""}`,
          metrics: [
            { label: "keywords", value: int(rows.length) },
            { label: "traffic", value: int(rows.reduce((n, r) => n + r.etv, 0)) },
          ],
          ...(rows.length ? { table: kwCard(rows) } : {}),
          link: { href: DOMAIN, label: "Open Competitor Analysis" },
        },
        (max) =>
          sectionNote(
            `KEYWORDS OF ONE PAGE ${clean(pageUrl, 200)} · ${market} (DataForSEO Labs, by estimated traffic)`,
            [{ lines: compactRows(rows.slice(0, limit), kwCols(false)), empty: "(no ranking keywords found for this page)" }],
            max,
          ),
      );
      return {
        raw: { page: pageUrl, rows: rows.length, location: locale.location, language: locale.language, demo },
        summary,
        export: { title: `Keywords of ${shortUrl(pageUrl)} · ${market}`, ...kwExport(rows) },
      };
    }

    const view = dkViewOf(args);
    const filter = view === "keywords" ? dkFilterOf(args) : "all";
    const filterIgnored = view !== "keywords" && dkFilterOf(args) !== "all";
    const preset = view === "keywords" ? organicFilter(DK_PRESET[filter]) : null;
    const result = await s.domainTable({
      view: DK_TABLE[view],
      target,
      locationName: locale.location,
      languageCode: locale.language,
      limit: DK_LOAD[view],
      offset: 0,
      filters: preset?.params.filters,
      orderBy: preset?.params.orderBy,
      historicalSerpMode: preset?.params.historicalSerpMode,
    });
    const tables = domainViewTables(result, limit);
    const rows = result.rows.length;
    const total = result.view === "organic" ? result.total : null;
    const what = `${DK_FILTER_WORD[filter]}${DK_WORD[view]}`;
    const empty = preset?.empty ?? `No ${DK_WORD[view]} found.`;
    const summary = withNote(
      {
        headline: rows
          ? `${clean(target, 80)}: ${total != null ? `${int(total)} ` : ""}${what}${total != null && total > rows ? ` (top ${int(rows)} loaded)` : ""} · ${market}${demo ? " (demo)" : ""}`
          : `${clean(target, 80)}: no ${what} — ${empty} · ${market}${demo ? " (demo)" : ""}`,
        metrics: [...(total != null ? [{ label: what, value: int(total) }] : []), { label: "rows loaded", value: int(rows) }],
        ...(tables.card.rows.length ? { table: tables.card } : {}),
        link: { href: DOMAIN, label: "Open Competitor Analysis" },
      },
      (max) =>
        sectionNote(
          `${what.toUpperCase()} of ${clean(target, 100)} · ${market} (DataForSEO Labs${view === "keywords" ? (filter === "lost" ? ", by search volume" : ", by estimated traffic") : ""}; positions are Google ranks)`,
          [
            {
              lines: [
                `${total != null ? `${int(total)} in all; ` : ""}${int(rows)} loaded (the page's first load), listing ${Math.min(limit, rows)}.${demo ? "" : ` export_table saves the ${int(rows)} loaded rows.`}`,
                ...(filterIgnored ? ["The filter applies to the keywords view only, so this table is unfiltered."] : []),
              ],
            },
            { lines: tables.lines, empty: `(${empty})` },
          ],
          max,
        ),
    );
    return {
      raw: { target, view, filter, rows, total, location: locale.location, language: locale.language, demo },
      summary,
      export: { title: `${what.replace(/^./, (c) => c.toUpperCase())} of ${target} · ${market}`, headers: tables.export.headers, rows: tables.export.rows },
    };
  },
  {
    spend: dataForSeoAsk(async (args, ctx) => {
      const target = normalizeDomain(str(args.domain, ctx.property));
      const pageUrl = pageUrlOf(args, target);
      const locale = await resolveLocale(args, DOMAIN);
      if ((!target && !pageUrl) || !isLocale(locale)) return null;
      if (pageUrl) return { title: `Keywords of ${clean(shortUrl(pageUrl), 100)}`, detail: `One DataForSEO Labs call (ranked keywords of one page).${marketOf(locale)}` };
      const view = dkViewOf(args);
      const filter = view === "keywords" ? dkFilterOf(args) : "all";
      const what = `${DK_FILTER_WORD[filter]}${DK_WORD[view]}`;
      return { title: `${what.replace(/^./, (c) => c.toUpperCase())} of ${clean(target, 80)}`, detail: `${DK_DETAIL[view]}${marketOf(locale)}` };
    }),
  },
);

/* ───────────────────────────── domain_compare ───────────────────────────── */

/** The domains to compare, the chat's property first when only one was named; or why not. */
function compareTargets(args: ToolArgs, ctx: ToolContext): { domains: string[]; error?: string } {
  const named = list(args.domains ?? args.targets ?? args.competitors, 20)
    .map(normalizeDomain)
    .filter((d, i, all) => d && all.indexOf(d) === i);
  const own = normalizeDomain(str(ctx.property));
  const domains = named.length === 1 && own && own !== named[0] ? [own, ...named] : named;
  if (domains.length < 2) return { domains, error: "Name at least two domains to compare (or one, to compare it with this chat's property)." };
  if (domains.length > 5) return { domains, error: `Compare at most 5 domains at once (${domains.length} were given). Which five?` };
  return { domains };
}

const domainCompareTool = define(
  "domain_compare",
  {
    type: "object",
    properties: {
      domains: { type: "array", items: { type: "string" }, description: "2-5 domains (one = compared with the chat's property)." },
      ...localeParams(),
    },
    required: ["domains"],
  },
  async (args, ctx) => {
    const { domains, error } = compareTargets(args, ctx);
    if (error) return hint(error, DOMAIN, "Nothing was asked or spent.");
    const locale = await resolveLocale(args, DOMAIN);
    if (!isLocale(locale)) return locale;
    const market = localeLabel(locale);
    const s = services();
    const demo = !(await dfsReady());
    const rows = await s.compareDomains({ targets: domains, locationName: locale.location, languageCode: locale.language });
    const own = normalizeDomain(str(ctx.property));
    const name = (d: string) => (d === own ? `${d} (you)` : d);
    const leader = (label: string, pick: (r: DomainCompareRow) => number | null) => {
      const ranked = rows.filter((r) => pick(r) != null).sort((a, b) => (pick(b) ?? 0) - (pick(a) ?? 0));
      return ranked.length ? `${label}: ${name(ranked[0].domain)} (${int(pick(ranked[0]))})` : "";
    };
    const summary = withNote(
      {
        headline: `${rows.map((r) => r.domain).slice(0, 5).join(" vs ")} · ${market}${demo ? " (demo)" : ""}`,
        table: {
          columns: ["Domain", "Organic traffic", "Keywords", "Authority", "Ref. domains"],
          rows: rows.map((r) => [clean(r.domain, 50), int(r.organicTraffic), int(r.organicKeywords), r.authority == null ? "—" : r.authority, int(r.referringDomains)]),
        },
        link: { href: DOMAIN, label: "Open Competitor Analysis" },
      },
      (max) =>
        sectionNote(
          `DOMAIN COMPARISON · ${market} (DataForSEO: Labs traffic estimation, backlink ranks and counts; traffic is estimated monthly visits; authority out of 100)`,
          [
            {
              lines: compactRows(rows, [
                { h: "domain", v: (r: DomainCompareRow) => name(r.domain), max: 60 },
                { h: "organic traffic", v: (r) => int(r.organicTraffic) },
                { h: "organic keywords", v: (r) => int(r.organicKeywords) },
                { h: "paid traffic", v: (r) => int(r.paidTraffic) },
                { h: "paid keywords", v: (r) => int(r.paidKeywords) },
                { h: "authority", v: (r) => (r.authority == null ? "—" : r.authority) },
                { h: "backlinks", v: (r) => int(r.backlinks) },
                { h: "ref. domains", v: (r) => int(r.referringDomains) },
              ]),
              empty: "(the comparison returned nothing)",
            },
            {
              title: "Leaders:",
              lines: [
                leader("Most organic traffic", (r) => r.organicTraffic),
                leader("Most organic keywords", (r) => r.organicKeywords),
                leader("Most paid traffic", (r) => r.paidTraffic),
                leader("Highest authority", (r) => r.authority),
                leader("Most referring domains", (r) => r.referringDomains),
              ].filter(Boolean),
            },
          ],
          max,
        ),
    );
    return {
      raw: { domains, location: locale.location, language: locale.language, rows, demo },
      summary,
      export: {
        title: `Domain comparison · ${market}`,
        headers: ["domain", "organic_traffic", "organic_keywords", "paid_traffic", "paid_keywords", "authority", "backlinks", "referring_domains"],
        rows: rows.map((r) => [r.domain, Math.round(r.organicTraffic), r.organicKeywords, Math.round(r.paidTraffic), r.paidKeywords, r.authority, r.backlinks, r.referringDomains]),
      },
    };
  },
  {
    spend: dataForSeoAsk(async (args, ctx) => {
      const { domains, error } = compareTargets(args, ctx);
      const locale = await resolveLocale(args, DOMAIN);
      if (error || !isLocale(locale)) return null;
      return {
        title: `Compare ${clean(domains.join(", "), 160)}`,
        detail: `Four DataForSEO bulk calls (traffic estimation, ranks, backlinks, referring domains) for ${domains.length} domains.${marketOf(locale)}`,
      };
    }),
  },
);

/* ───────────────────────────── serp_analyze_ai ───────────────────────────── */

const SERP_ENGINES = ["google", "bing", "yahoo", "baidu", "ai_mode", "youtube", "amazon"] as const;

interface SavedSerp {
  report: SerpReport;
  analysis: SerpAnalysis | null;
}

/** The SERP Analyzer's row (app/api/serp/analyze/route.ts): { report, analysis } — analysis null when chat's serp_analyzer filed it. */
const readSavedSerp = (data: unknown): SavedSerp | null => {
  const d = data as { report?: SerpReport; analysis?: SerpAnalysis | null } | null;
  const r = d?.report;
  if (!(r && typeof r.keyword === "string" && Array.isArray(r.rows) && Array.isArray(r.features) && !r.demo)) return null;
  const a = d?.analysis;
  const analysis = a && typeof a === "object" && Array.isArray(a.topicIdeas) && Array.isArray(a.facts) && Array.isArray(a.relatedKeywords) && Array.isArray(a.social) ? a : null;
  return { report: r, analysis };
};

/** An AI read with something in it (a failed one carries only its note). */
const usableAnalysis = (a: SerpAnalysis | null | undefined): boolean =>
  !!a && (!!a.summary.trim() || a.topicIdeas.length > 0 || a.facts.length > 0 || a.relatedKeywords.length > 0);

function analysisResult(
  report: SerpReport,
  analysis: SerpAnalysis,
  opts: { saved: SavedRun<SavedSerp> | null; freeRead: boolean; filed: boolean },
): ToolResult {
  const engine = engineLabel(report.engine);
  const market = `${report.locationName}, ${report.languageCode}`;
  const keyword = clean(report.keyword, 100);
  const savedOn = opts.saved ? shortDate(opts.saved.at) : "";
  const tag = opts.freeRead ? savedTag(opts.saved) : opts.saved ? ` · results saved on ${savedOn}` : "";
  const lead = opts.freeRead
    ? ""
    : opts.saved
      ? `The results page was read free from the SERP Analyzer History (saved on ${savedOn}); the AI read was run now on the user's AI model${opts.filed ? " and saved to that History" : ""}. Say so when you quote it.\n`
      : `Live results (DataForSEO) and an AI read on the user's AI model, run now${opts.filed ? " and saved to the SERP Analyzer History" : ""}.\n`;
  const sections: NoteSection[] = [
    {
      lines: [
        `Intent: ${analysis.intent || "—"}`,
        `Summary: ${analysis.summary || "—"}`,
        `SERP features: ${report.features.length ? report.features.join(", ") : "none"} · ${int(report.rows.length)} result rows`,
        ...(analysis.note ? [`Note from the analysis: ${analysis.note}`] : []),
      ],
      share: 0.3,
    },
    { title: "Facts the results mention:", lines: analysis.facts.map((f) => `- ${f}`), share: 0.18 },
    { title: "Related searches:", lines: [analysis.relatedKeywords.join("; ")], share: 0.12 },
    { title: "Topic ideas:", lines: analysis.topicIdeas.map((t, i) => `${i + 1}. ${t}`), share: 0.25 },
    { title: "Social ideas:", lines: analysis.social.map((p) => `${p.platform}: ${p.ideas.join(" / ")}`), share: 0.12 },
    {
      title: "Top results:",
      lines: compactRows(report.rows.slice(0, 10), [
        { h: "#", v: (r) => r.rank },
        { h: "domain", v: (r) => r.domain, max: 40 },
        { h: "title", v: (r) => r.title, max: 70 },
      ]),
    },
  ];
  const build = (max: number) =>
    `${lead}${sectionNote(`AI READ of the ${engine} results for “${keyword}” · ${market} (results ${report.generatedAt.slice(0, 10)}; written by the user's AI model ${clean(analysis.model, 60)} from the page's titles and snippets)`, sections, Math.max(300, max - lead.length))}`;
  const summary = withNote(
    {
      headline: `${engine} “${keyword}” · ${market}: ${clean(analysis.intent || "intent unclear", 80)} · ${analysis.topicIdeas.length} topic ideas${tag}`,
      metrics: [
        { label: "results", value: int(report.rows.length) },
        { label: "facts", value: int(analysis.facts.length) },
        { label: "related searches", value: int(analysis.relatedKeywords.length) },
        { label: "topic ideas", value: int(analysis.topicIdeas.length) },
      ],
      ...(analysis.topicIdeas.length ? { table: { columns: ["#", "Topic idea"], rows: analysis.topicIdeas.slice(0, 8).map((t, i) => [i + 1, clean(t, 120)]) } } : {}),
      link: { href: SERP, label: "Open SERP Analyzer" },
    },
    opts.freeRead ? savedNote(opts.saved, build) : build,
  );
  const exportRows: (string | number)[][] = [
    ["intent", analysis.intent],
    ["summary", analysis.summary],
    ...analysis.facts.map((f) => ["fact", f]),
    ...analysis.relatedKeywords.map((k) => ["related search", k]),
    ...analysis.topicIdeas.map((t) => ["topic idea", t]),
    ...analysis.social.flatMap((p) => p.ideas.map((idea) => [`${p.platform} idea`, idea])),
  ];
  return {
    raw: {
      keyword: report.keyword,
      engine: report.engine,
      location: report.locationName,
      language: report.languageCode,
      analysis,
      ...(opts.saved ? { saved: { id: opts.saved.id, at: opts.saved.at } } : {}),
    },
    summary,
    export: { title: `AI read of ${engine} “${report.keyword}” · ${market}`, headers: ["kind", "text"], rows: exportRows },
  };
}

const serpAnalyzeAiTool = define(
  "serp_analyze_ai",
  {
    type: "object",
    properties: {
      keyword: { type: "string", description: "The search query whose results to read." },
      engine: { type: "string", enum: SERP_ENGINES, description: "Search engine (default google); ai_mode is Google AI Mode." },
      device: { type: "string", enum: ["desktop", "mobile"], description: "Google AI Mode only: the desktop (default) or mobile answer." },
      ...localeParams(),
      ...refreshParam("serp"),
    },
    required: ["keyword"],
  },
  async (args, ctx) => {
    const keyword = str(args.keyword, args.query);
    if (!keyword) return hint("Which query's results should I read?", SERP);
    const device = args.device === "mobile" ? "mobile" : "desktop";
    const locale = await resolveLocale(args, SERP);
    if (!isLocale(locale)) return locale;
    const engine = pickEnum(args.engine, SERP_ENGINES, "google") as SerpEngineKey;
    const s = services();
    if (!(await s.aiConfigured().catch(() => false))) {
      return hint("Not run: the AI read needs an AI model.", KEYS, "Nothing was asked or spent. The user picks one in Settings → API keys & models; serp_analyzer lists the results themselves without one.");
    }
    if (!(await dfsReady())) {
      return hint(
        "Not run: an AI read needs a real results page, and no DataForSEO login is set up.",
        KEYS,
        "Nothing was asked or spent (reading sample results would spend the AI model on made-up data). The user can connect DataForSEO in Settings → API keys & models.",
      );
    }

    // Google AI Mode files its run under the code it asked in (pt → pt-BR): the saved lookup uses that one.
    let language = locale.language;
    if (engine === "ai_mode") {
      // Free, and before any card: an unsupported language would pay for an error or an empty answer.
      const checked = await s.checkAiModeLanguage(locale.language);
      if (!checked.ok) return hint(checked.message, SERP, "Nothing was asked or spent. Offer one of the languages it supports (pass it as language) — only if the user wants that.");
      language = checked.code;
    }

    const key: SavedKey = { tool: "serp", query: keyword, engine, location: locale.location, language };
    // For AI Mode, a saved answer of the same device (an older one was desktop).
    const saved = await lookupSaved(args, ctx, key, (data) => {
      const d = readSavedSerp(data);
      return d && (engine !== "ai_mode" || (d.report.device ?? "desktop") === device) ? d : null;
    });
    // The page's own AI read of the same lookup, or chat's: answered as it was, nothing asked. Not one
    // written in another property's Brand Voice. Its results page has no brand, so that's still free.
    const brandSite = ctx.siteUrl ?? null;
    if (saved?.data.analysis && usableAnalysis(saved.data.analysis) && canReuse(saved.brand, brandSite)) {
      return analysisResult(saved.data.report, saved.data.analysis, { saved, freeRead: true, filed: false });
    }

    const where = engineLabel(engine);
    const refused = await askToSpend(ctx, [
      !saved &&
        (engine === "ai_mode"
          ? {
              title: `Google AI Mode answer for “${clean(keyword, 80)}”`,
              detail: `One live Google AI Mode answer (${device}) from DataForSEO: ${usd(GOOGLE_AI_MODE_PRICE.live)} at list price (checked ${PRICES_CHECKED}); the answer reports what was charged.${marketOf(locale)}`,
              spend: "dataforseo" as const,
            }
          : { title: `Live ${where} results for “${clean(keyword, 80)}”`, detail: `One DataForSEO SERP call.${marketOf(locale)}`, spend: "dataforseo" as const }),
      {
        title: `AI read of the ${where} results for “${clean(keyword, 80)}”`,
        detail: `Three calls to the user's AI model: intent and summary, 20 topic ideas, social ideas.${saved ? ` The results page is the one saved on ${shortDate(saved.at)} (no DataForSEO credits).` : ""}`,
        spend: "ai",
      },
    ]);
    if (refused) return refused;

    const report = saved?.data.report ?? (await s.analyzeSerp({ engine, keyword, locationName: locale.location, languageCode: locale.language, ...(engine === "ai_mode" ? { device } : {}) }));
    if (report.demo) return hint("Not run: the results came back as sample data.", KEYS, "Nothing more was spent. Check the DataForSEO login in Settings → API keys & models.");
    status(ctx, `Reading the ${where} results with the AI model`);
    const analysis = await s.analyzeSerpReport(report, brandSite);
    const usable = usableAnalysis(analysis);
    // Filed as the page files it — whenever this call paid for something: a paid results page is
    // kept even when the AI read failed (analysis null, as serp_analyzer files it).
    const filed = usable || !saved;
    if (filed) {
      await keepRun(ctx, { tool: "serp", query: report.keyword, engine: report.engine, location: report.locationName, language: report.languageCode }, {
        title: report.keyword,
        subtitle: `${engineLabel(report.engine)} · ${report.rows.length} results${usable ? ` · ${analysis.topicIdeas.length} topic ideas` : ""}`,
        data: { report, analysis: usable ? analysis : null },
        ...(usable ? { brandSite } : {}),
      });
    }
    if (!usable) {
      return hint(
        `The AI read of “${clean(keyword, 80)}” came back empty${analysis.note ? `: ${clean(analysis.note, 160)}` : "."}`,
        SERP,
        `${!saved ? "The results page was paid for and saved to the SERP Analyzer History; serp_analyzer reads it free. " : ""}Say so in one line; do not retry unless the user asks.`,
      );
    }
    return analysisResult(report, analysis, { saved, freeRead: false, filed });
  },
);

/* ───────────────────────────── internal_links_autolink ───────────────────────────── */

/** Paragraphs one call links at most (one completion each). */
export const AUTOLINK_MAX_PARAGRAPHS = 40;

/**
 * The prose paragraphs of a Markdown article the auto-linker reads, as the page's editor walks its
 * blocks: headings, lists, quotes, tables, images and code are left out (links do not go there).
 * Links are reduced to their words and emphasis markers dropped, so an anchor can be matched in the
 * text as read. A paragraph that already has a link is read too, with
 * where its links are (`existing`): it gets one more at most, only when clearly relevant
 * (lib/internal-links/autolink checkAutolinks). `articleLinks` is every page the article links to,
 * which such a paragraph never gets a second link to. `linked` counts those paragraphs; one whose
 * link is raw HTML is still left out (`htmlLinked`), as its link's words cannot be placed.
 */
export function articleParagraphs(markdown: string): {
  paragraphs: string[];
  existing: ExistingLink[][];
  articleLinks: string[];
  linked: number;
  htmlLinked: number;
  short: number;
} {
  const source = String(markdown ?? "").replace(/\r\n?/g, "\n").replace(/```[\s\S]*?```/g, "\n\n");
  const blocks = source
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);
  const articleLinks = [...new Set([...source.matchAll(/\]\(([^)\s]+)[^)]*\)/g)].map((m) => m[1]).filter((u) => !/^#/.test(u)))];
  const paragraphs: string[] = [];
  const existing: ExistingLink[][] = [];
  let linked = 0;
  let htmlLinked = 0;
  let short = 0;
  for (const block of blocks) {
    if (/^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\||!\[|<[a-z!/]|---|\*\*\*)/i.test(block)) continue;
    if (/<a\s/i.test(block)) {
      htmlLinked++;
      continue;
    }
    const p = plainParagraph(block);
    if (p.text.length < AUTOLINK_MIN_TEXT) {
      short++;
      continue;
    }
    if (p.linked.length) linked++;
    paragraphs.push(p.text);
    existing.push(p.linked.map(([start, end], i) => ({ start, end, url: p.linksTo[i] ?? "" })));
  }
  return { paragraphs, existing, articleLinks, linked, htmlLinked, short };
}

interface Article {
  title: string;
  markdown: string;
  /** Where it came from, for the note: the page's address or "AI Flow #12". */
  source: string;
  flowSeq: number | null;
  /** The article's own URL: never suggested as a link target in itself. */
  url: string | null;
}

/** Read the article a call names, or the hint that refuses it. */
async function loadArticle(args: ToolArgs, ctx: ToolContext): Promise<Article | ToolResult> {
  const url = str(args.url);
  const flowRef = refOf(str(args.flow, args.seq, args.flow_seq, args.flow_id, args.id)).ref;
  if (url && flowRef) return hint("Pass either url or flow, not both.", LINKS);
  if (!url && !flowRef) return hint("Which article? Pass its url, or an AI Flow document (flow: its #).", LINKS);

  if (flowRef) {
    const flow = await flowByRef(flowRef, scopeOf(ctx));
    if (!flow) return flowNotFound(flowRef, "internal_links_autolink");
    const main = mainPart(partsOf(flow));
    if (!main || main.kind === "research") {
      return hint(`AI Flow #${flow.seq} has no written document to link.`, `/flow/${flow.seq}`, "Nothing was asked or spent.");
    }
    return { title: flow.name || main.title, markdown: main.body, source: `AI Flow #${flow.seq}`, flowSeq: flow.seq, url: null };
  }

  if (!/^https?:\/\//i.test(url)) return hint("Give the article's full URL, starting with http(s)://.", LINKS);
  // The server reads it: never this computer, the user's network or an address shaped to carry
  // data out (kit offLimits, as fetch_url); fetchPage checks what the name resolves to and every
  // redirect. The chat's own property is read wherever it lives (a dev box), as fetch_url does.
  const refused = offLimits(url, ctx, LINKS, "reads");
  if (refused) return refused;
  const devBox = isOwnProperty(url, ctx) && !!offLimitsHost(url, { siteUrl: null, property: null });
  status(ctx, "Reading the article");
  const page = await services().autolinkFetchPage(url, { signal: ctx.signal, allowPrivate: devBox, directFirst: true, rendered: true });
  if (ctx.signal?.aborted) return stopped();
  if (!page || !page.ok || !page.markdown.trim()) {
    return hint(
      `Couldn't read ${clean(url, 200)} — the page may be blocked, empty, or not on the public web.`,
      LINKS,
      "Nothing was asked or spent. AI chat reads only public web pages; do not retry it with another spelling.",
    );
  }
  return { title: page.title || shortUrl(page.finalUrl), markdown: page.markdown, source: page.finalUrl, flowSeq: null, url: page.finalUrl };
}

const autolinkTool = define(
  "internal_links_autolink",
  {
    type: "object",
    properties: {
      url: { type: "string", description: "The article to link: a public page (https://…)." },
      flow: { type: "string", description: "Or an AI Flow document of this property: its # (seq) or id." },
      max_per_paragraph: { type: "number", description: `Links per paragraph, 1 or ${AUTOLINK_MAX_LINKS} (default ${AUTOLINK_MAX_LINKS}).` },
    },
  },
  async (args, ctx) => {
    const property = ctx.siteUrl;
    if (!property) return hint("No property selected — the auto-linker picks pages from the property's knowledge base.", PROPERTIES);
    const max = num(args.max_per_paragraph ?? args.max, AUTOLINK_MAX_LINKS, 1, AUTOLINK_MAX_LINKS);
    const article = await loadArticle(args, ctx);
    if (isToolResult(article)) return article;

    const read = articleParagraphs(article.markdown);
    const paragraphs = read.paragraphs.slice(0, AUTOLINK_MAX_PARAGRAPHS);
    const cut = read.paragraphs.length - paragraphs.length;
    if (!paragraphs.length) {
      return hint(`Nothing to link in “${clean(article.title, 80)}”: no paragraph of ${AUTOLINK_MIN_TEXT}+ characters.`, LINKS, "Nothing was asked or spent.");
    }

    // Candidate pages first (free: the same knowledge-base search search_knowledge_base runs), so the
    // card asks only for the paragraphs the model can link at all.
    const s = services();
    const work: { index: number; text: string; candidates: AutolinkCandidate[]; existing: ExistingLink[] }[] = [];
    // How the knowledge base was searched: by keywords alone without an embeddings key, or when the
    // key was refused — said in the result, as the page says it (the search no longer fails silently).
    const report: KbSearchReport = {};
    let keyRefused = "";
    for (let i = 0; i < paragraphs.length; i++) {
      if (ctx.signal?.aborted) return stopped();
      status(ctx, "Finding pages to link to in the knowledge base", i + 1, paragraphs.length);
      const existing = read.existing[i] ?? [];
      let candidates: AutolinkCandidate[];
      try {
        // Never the article itself, never a page it links to already (one link per page per article),
        // both kept out of the search itself so a long article cannot fill the whole pool.
        candidates = await findAutolinkCandidates(s.autolinkSearch, property, paragraphs[i], {
          exclude: [article.url, ...read.articleLinks],
          titles: [article.title],
          strict: true,
          report,
          // A refused key is asked once: the rest of the article is searched by keywords.
          keywordOnly: !!keyRefused,
        });
      } catch (err) {
        const down = /database/.test(String((err as Error)?.message ?? ""));
        return hint(
          `The knowledge base couldn't be searched just now (${down ? "the app's database is not available" : "the search failed"}).`,
          "/kb",
          "Nothing was asked or spent. Say so in one line; it can be tried again in a moment.",
        );
      }
      if (report.embedError) keyRefused = report.embedError;
      if (candidates.length) work.push({ index: i + 1, text: paragraphs[i], candidates, existing });
    }
    // Status only, never the provider's text: it echoes part of the key ("sk-abcde****xyz1").
    const refusedStatus = /(?:HTTP |embeddings )(\d{3})/.exec(keyRefused)?.[1];
    const searchedBy = keyRefused
      ? `The knowledge base was searched by keywords only: the user's embeddings key was refused (${refusedStatus ? `the embeddings API answered HTTP ${refusedStatus}` : "the embeddings request failed"}) — they can check it in Settings → API keys & models.`
      : report.mode === "keyword"
        ? "The knowledge base was searched by keywords only (no OpenAI or OpenRouter key); an embeddings key adds meaning-based search."
        : "";
    if (!work.length) {
      return hint(
        "The knowledge base has no pages that match this article's paragraphs.",
        "/kb",
        `Nothing was asked or spent. The auto-linker only links to pages in this property's knowledge base: build or sync it on the Knowledge Base page (kb_sync starts a sync from chat; kb_status says whether it is built and searchable).${searchedBy ? ` ${searchedBy}` : ""}`,
      );
    }
    if (!(await s.aiConfigured().catch(() => false))) {
      return hint("Not run: the auto-linker needs an AI model to pick the anchors.", KEYS, "Nothing was asked or spent. The user picks one in Settings → API keys & models.");
    }

    const withLinks = work.filter((p) => p.existing.length).length;
    const refused = await askToSpend(ctx, [
      {
        title: `AI auto-link “${clean(article.title, 80)}”`,
        detail: `${plural(work.length, "call")} to the user's AI model — one per paragraph with matching pages in the knowledge base (${work.length} of ${paragraphs.length}${withLinks ? `; ${withLinks} already ${withLinks === 1 ? "has a link and gets" : "have a link and get"} one more at most, only when clearly relevant` : ""}). Suggestions only: nothing is changed.`,
        spend: "ai",
      },
    ]);
    if (refused) return refused;

    const found: (AutolinkSuggestion & { paragraph: number; text: string })[] = [];
    // A reasoning model thinks inside the answer budget: at the default it returned nothing.
    const reasoning = await s.autolinkReasoning().catch(() => false);
    let failures = 0;
    let lastError = "";
    let done = 0;
    for (const p of work) {
      if (ctx.signal?.aborted) return stopped();
      status(ctx, `Linking paragraph ${p.index} of ${paragraphs.length}`, done + 1, work.length);
      // One link per page per article: a page an earlier paragraph got is not offered again (and a
      // paragraph left with nothing to offer costs no call).
      const offered = p.candidates.filter((c) => !found.some((f) => samePage(f.url, c.url)));
      if (!offered.length) {
        done++;
        continue;
      }
      try {
        const links = await suggestAutolinks(p.text, offered, s.autolinkComplete, max, { maxTokens: autolinkMaxTokens(reasoning), existing: p.existing });
        for (const l of links) found.push({ ...l, paragraph: p.index, text: p.text });
        failures = 0;
      } catch (err) {
        failures++;
        lastError = isPlanError(err) ? String((err as Error).message) : "the AI model did not answer";
        // A plan's limit or two failures in a row: the rest would fail the same way.
        if (isPlanError(err) || failures >= 2) break;
      }
      done++;
    }
    if (ctx.signal?.aborted) return stopped();

    const stoppedEarly = done < work.length;
    const repeated = new Map<string, number>();
    for (const f of found) repeated.set(f.url, (repeated.get(f.url) ?? 0) + 1);
    const lead = [
      `Suggestions only — nothing was changed. Each anchor is words already in its paragraph and each URL a page of this property's knowledge base (checked after the model answered; anything else was dropped).`,
      article.flowSeq
        ? `To put links into AI Flow #${article.flowSeq}, offer flow_add_links {"seq":${article.flowSeq}}: it runs the link step on the draft itself and shows the result on an approval card (it asks before using the AI model).`
        : "The user can place them in their editor, or on the Internal Links page's AI Auto-Link tab.",
      ...(stoppedEarly ? [`Stopped after ${done} of ${work.length} paragraphs: ${clean(lastError, 200)}.`] : []),
      ...(searchedBy ? [searchedBy] : []),
      ...(cut > 0 ? [`Only the first ${AUTOLINK_MAX_PARAGRAPHS} paragraphs were read; ${cut} more were left out.`] : []),
      ...([...repeated.values()].some((n) => n > 1) ? ["Some pages are suggested in more than one paragraph: link each page once."] : []),
      ...(found.some((f) => f.reason)
        ? ["A paragraph that already had a link got one more only where the model judged it clearly relevant; its reason is in the \"why\" column."]
        : []),
    ].join("\n");
    const summary = withNote(
      {
        headline: found.length
          ? `${plural(found.length, "internal link")} suggested for “${clean(article.title, 80)}” (${work.length} of ${paragraphs.length} paragraphs read)`
          : `No internal link fits “${clean(article.title, 80)}” (${work.length} paragraphs with candidate pages read)`,
        metrics: [
          { label: "suggestions", value: int(found.length) },
          { label: "paragraphs linked", value: int(new Set(found.map((f) => f.paragraph)).size) },
          { label: "pages linked to", value: int(repeated.size) },
        ],
        ...(found.length ? { table: { columns: ["¶", "Anchor", "Links to"], rows: found.slice(0, 8).map((f) => [f.paragraph, clean(f.anchor, 60), clean(shortUrl(f.url), 70)]) } } : {}),
        link: { href: LINKS, label: "Open Internal Links" },
      },
      (max) =>
        `${lead}\n${sectionNote(
          `AUTO-LINK SUGGESTIONS for ${clean(article.source, 200)} (¶ = paragraph number; the excerpt is the article's own text)`,
          [
            {
              lines: compactRows(found, [
                { h: "¶", v: (f) => f.paragraph },
                { h: "anchor", v: (f) => f.anchor, max: 60 },
                { h: "links to", v: (f) => f.url, max: 100 },
                { h: "page", v: (f) => f.title, max: 60 },
                { h: "in the sentence", v: (f) => excerptAround(f.text, f.anchor), max: 140 },
                ...(found.some((f) => f.reason) ? [{ h: "why (it already had a link)", v: (f: (typeof found)[number]) => f.reason ?? "", max: 120 }] : []),
              ]),
              empty: "(the model found no natural spot for a link)",
            },
          ],
          Math.max(300, max - lead.length - 1),
        )}`,
    );
    return {
      raw: { source: article.source, flow: article.flowSeq, paragraphs: paragraphs.length, read: work.length, suggestions: found.length },
      summary,
      export: {
        title: `Internal link suggestions for ${clean(article.title, 100)}`,
        headers: ["paragraph", "anchor", "url", "page_title", "paragraph_text"],
        rows: found.map((f) => [f.paragraph, f.anchor, f.url, f.title, f.text]),
      },
    };
  },
);

/** The words around an anchor in its paragraph, so the user sees where the link goes. */
function excerptAround(text: string, anchor: string): string {
  const at = text.toLowerCase().indexOf(anchor.toLowerCase());
  if (at < 0) return text.slice(0, 120);
  const from = Math.max(0, at - 50);
  const to = Math.min(text.length, at + anchor.length + 50);
  return `${from > 0 ? "…" : ""}${text.slice(from, to)}${to < text.length ? "…" : ""}`;
}

/* ───────────────────────────── export_sheet ───────────────────────────── */

/** Rows a CSV written by the model may carry (as export_table). */
const MODEL_CSV_ROWS = 5000;

/** A cell as Google Sheets takes it (values are written RAW: never run as a formula). */
const sheetCell = (v: unknown): string | number =>
  typeof v === "number" ? (Number.isFinite(v) ? v : "") : typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : v == null ? "" : String(v);

/** The first rows as a Markdown table, for the approval card. */
function previewTable(headers: string[], rows: unknown[][], n = 10, cols = 8): string {
  const cell = (v: unknown) => clean(v == null ? "" : String(v), 60).replace(/\|/g, "/") || " ";
  const h = headers.slice(0, cols);
  return [
    `| ${h.map(cell).join(" | ")} |`,
    `| ${h.map(() => "---").join(" | ")} |`,
    ...rows.slice(0, n).map((r) => `| ${h.map((_, i) => cell((Array.isArray(r) ? r : [])[i])).join(" | ")} |`),
  ].join("\n");
}

const SHEETS_NOT_CONNECTED = "Not exported: Google isn't connected. Connect it on the Properties page to export to Google Sheets.";
const SHEETS_NEEDS_SCOPE = "Not exported: the Google connection has no Sheets access. Reconnect Google on the Properties page to grant it.";

const exportSheetTool = define(
  "export_sheet",
  {
    type: "object",
    properties: {
      title: { type: "string", description: "The new sheet's name, e.g. \"kelmio.example toxic backlinks\". Default: the table's own title." },
      from_tool: { type: "string", description: "Export the full table behind the latest result of this tool in this chat (e.g. backlinks_list, keyword_research, gsc_strikers, audit_report)." },
      section: { type: "string", description: "audit_report only: which section's table — one read earlier in this chat. Default: the section read last." },
      csv: { type: "string", description: "Or: the table as CSV text, first line the headers." },
    },
  },
  async (args, ctx) => {
    const s = services();
    const fromTool = str(args.from_tool, args.fromTool, args.table, args.tool);
    const section = str(args.section);
    const csv = typeof args.csv === "string" ? args.csv : "";
    let headers: string[] = [];
    let rows: unknown[][] = [];
    let title = str(args.title);
    let partial = false;
    if (fromTool) {
      const key = section && !fromTool.includes(":") ? `${fromTool}:${section}` : fromTool;
      const kept = recallTable(ctx, key);
      if (!kept) {
        const have = rememberedTables(ctx);
        return hint(
          `No table from ${clean(key, 60)} in this chat to export.`,
          undefined,
          have.length ? `Tables this chat can export: ${have.join(", ")}.` : "Run the tool first (tables are kept until the app restarts), or pass the table as csv.",
        );
      }
      if (kept.demo) {
        return hint(
          `Not exported: the last ${clean(fromTool, 40)} result in this chat was sample data, not the user's — no DataForSEO login is set up.`,
          KEYS,
          "Nothing was created. Tell the user to connect DataForSEO in Settings → API keys & models and run it again; do not pass the sample rows as csv either.",
        );
      }
      headers = kept.headers;
      rows = kept.rows;
      partial = !!kept.partial;
      title ||= kept.title;
    } else if (csv.trim()) {
      const parsed = parseCsv(csv, { maxRows: MODEL_CSV_ROWS });
      headers = parsed.headers.map((h) => h.trim());
      rows = parsed.rows;
    } else {
      return hint("What should I export? Pass from_tool (a tool used earlier in this chat) or the table as csv.");
    }
    if (!headers.some(Boolean)) return hint("That table has no header line.");
    if (!rows.length) return hint("That table has no rows to export.");
    title = clean(title || "RanknestAI export", 120);

    // Where it would go, before the card: there is no point asking about an export that cannot run.
    const account = await s.sheetsAccount().catch(() => ({ connected: false, email: null, sheets: null }));
    if (!account.connected) return hint(SHEETS_NOT_CONNECTED, PROPERTIES, "Nothing was created. Connecting Google is the user's own step (it opens Google's consent screen); AI chat cannot do it.");
    if (account.sheets === false) return hint(SHEETS_NEEDS_SCOPE, PROPERTIES, "Nothing was created. The Google account was connected before Sheets access was asked for; reconnecting on the Properties page asks for it.");

    const who = account.email ? clean(account.email, 120) : "the connected Google account";
    const answer = await askApproval(ctx, {
      title: `Create the Google Sheet “${title}”?`,
      detail: `A new spreadsheet in the Google Drive of ${who}: ${int(rows.length)} rows × ${headers.length} columns${partial ? " (only the rows shown in chat)" : ""}. RanknestAI does not edit or delete it afterwards.`,
      preview: { title, markdown: `**${title}** — ${who}\n\n${previewTable(headers, rows)}${rows.length > 10 ? `\n\n…and ${int(rows.length - 10)} more rows.` : ""}` },
      approveLabel: "Create sheet",
      allowRevise: false,
    });
    if (isToolResult(answer)) return answer;

    let url: string;
    try {
      url = await s.exportToSheet(title, headers.map((h) => String(h)), rows.map((r) => (Array.isArray(r) ? r : []).map(sheetCell)));
    } catch (err) {
      const message = String((err as Error)?.message ?? err);
      if (message === "not_connected") return hint(SHEETS_NOT_CONNECTED, PROPERTIES, "Nothing was created.");
      // The route's own test for a token without the Sheets scope (app/api/gsc/export/sheets).
      if (/insufficient|scope|PERMISSION_DENIED|forbidden|\b403\b/i.test(message)) return hint(SHEETS_NEEDS_SCOPE, PROPERTIES, "Nothing was created.");
      return hint(`Google Sheets export failed: ${clean(message, 140)}`, PROPERTIES, "Say so in one line; export_table saves the same table to the Library as a CSV instead.");
    }
    artifact(ctx, { id: `sheet:${url}`, kind: "link", title: `Google Sheet — ${title}`, href: url, preview: { excerpt: `${int(rows.length)} rows × ${headers.length} columns in ${who}'s Google Drive` } });
    return {
      raw: { sheet: url, rows: rows.length, columns: headers.length, fromTool: fromTool || null, ...(partial ? { partial: true } : {}) },
      summary: {
        headline: `Created the Google Sheet “${clean(title, 100)}” — ${int(rows.length)} rows × ${headers.length} columns`,
        note: `Created after the user approved it, in the Google Drive of ${who}. Its link: ${url}${partial ? `\n${clean(fromTool, 40)} keeps no full table, so the sheet holds only the ${int(rows.length)} rows its result showed. Tell the user so.` : ""}`,
        link: { href: url, label: "Open in Google Sheets" },
      },
    };
  },
);

export const competitiveTools: ToolDefinition[] = [
  backlinksListTool,
  backlinksGapPagesTool,
  domainKeywordsTool,
  domainCompareTool,
  serpAnalyzeAiTool,
  autolinkTool,
  exportSheetTool,
];
