"use client";

import { Suspense, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChartColumn,
  ChartNoAxesGantt,
  ChartScatter,
  ChevronDown,
  Columns3,
  FileText,
  LayoutGrid,
  Network,
  RefreshCw,
  Table2,
  Tag,
  X,
} from "lucide-react";
import { columnsItem, toExportRows, type Column } from "@/components/ui/DataTable";
import { usePageContextProvider } from "@/components/aichat/pageContext";
import { PAGE_CONTEXT_LIMITS } from "@/lib/ai/attachments/pageContext";
import { RowActions } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { EmptyState } from "@/components/ui/EmptyState";
import { ExportButtons } from "@/components/data/ExportButtons";
import { EngineToggle, useEngine } from "@/components/data/EngineToggle";
import { LlmPromptButton } from "@/components/ui/LlmPromptButton";
import { Frame } from "@/components/v2/Frame";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Segmented } from "@/components/v2/Segmented";
import { Site, SiteText } from "@/components/v2/SiteIcon";
import { buildCannibalizationPrompt, buildSearchOpportunityPrompt, type SearchOpportunityRow } from "@/lib/llm-prompt/searchConsole";
import { useProperty } from "@/components/providers/PropertyProvider";
import { formatNumber } from "@/lib/gsc/core";
import type { CannibalGroup, CannibalPage, ReportData, ReportGuide, ReportType } from "@/lib/gsc/types";
import { NotUpdated } from "@/components/data/NotUpdated";
import { timeAgo, useReport } from "@/lib/hooks/useReports";
import { useReducedMotion } from "@/lib/ui/useReducedMotion";
import { REPORT_META, brandTokens, matchesBrand } from "@/lib/reports/meta";
import type { ReportRow } from "@/lib/reports/types";
import { CannibalDuels, CannibalMap, CannibalTable, keepOf, type CannibalPick } from "./charts/Cannibal";
import { ClicksGap, FirstPage, PLACES, placeOf } from "./charts/MoreClicks";
import { RankBoard, RankScatter, RESULT_PAGES, resultPageOf, type ResultPage } from "./charts/RankHigher";
import { StrikersLadder, StrikersPages, groupByPage, type PageGroup } from "./charts/Strikers";
import { RiseAndFall, TrendSlopes, type Way } from "./charts/Trends";
import { Loading, PageLink, Panel, TipMore, num, pathOf, useShort, useTopOnChange, useUrlChoice, useWide } from "./kit";
import { BingStateNotice, EngineFacts, EngineNote, SplitCell, bingStateOf, engineColumns, engineFields, engineTipRows, splitLookup } from "./engines/parts";
import { PickTable } from "./PickTable";
import { CannibalDetails, MoreClicksDetails, RankDetails, StrikerDetails, StrikerPageDetails, TrendDetails } from "./ReportInspector";

/**
 * The screen behind /reports/strikers, /get-more-clicks, /search-trends,
 * /cannibalization and /rank-higher. One component, five column sets — the report
 * payloads only differ in which keys their rows carry.
 *
 * Cannibalization is the odd one out: its table is grouped (one group per keyword,
 * listing every competing page), but it still exports the flattened rows so the CSV
 * matches the other reports.
 *
 * Every view keeps the table on the page, under its chart. Picking something in the chart, the
 * table or a view selects it in all of them and opens it in the inspector.
 */

/** Right-aligned numeric column reading `row[key]`. */
function numberColumn(
  key: string,
  label: string,
  format: (value: number) => string = (value) => formatNumber(value),
): Column<ReportRow> {
  return {
    key,
    label,
    align: "right",
    render: (row) => format(num((row as Record<string, unknown>)[key])),
    value: (row) => num((row as Record<string, unknown>)[key]),
    sortValue: (row) => num((row as Record<string, unknown>)[key]),
  };
}

const textColumn = (key: string, label: string): Column<ReportRow> => ({
  key,
  label,
  render: (row) => String((row as Record<string, unknown>)[key]),
  value: (row) => String((row as Record<string, unknown>)[key] ?? ""),
  sortValue: (row) => String((row as Record<string, unknown>)[key] ?? ""),
});

const PAGE_COLUMN: Column<ReportRow> = {
  key: "page",
  label: "Page",
  noSort: true,
  render: (row) => <PageLink url={String(row.page ?? "")} />,
  value: (row) => String(row.page ?? ""),
};

function columnsFor(type: ReportType): Column<ReportRow>[] {
  // Lower is better, so the first click lists the best positions first, as every other table does.
  const position = { ...numberColumn("position", "Position", (value) => `#${value.toFixed(1)}`), sortFirst: "asc" as const };

  switch (type) {
    case "strikers":
    case "get-more-clicks":
      return [
        textColumn("keyword", "Keyword"),
        position,
        numberColumn("currentClicks", "Current"),
        numberColumn("potentialClicks", "Potential"),
        numberColumn("uplift", "Uplift", (value) => `+${formatNumber(value)}`),
        numberColumn("impressions", "Impressions"),
        PAGE_COLUMN,
      ];
    case "search-trends":
      return [
        textColumn("query", "Query"),
        {
          key: "trend",
          label: "Trend",
          render: (row) => <TrendBadge trend={String(row.trend)} />,
          value: (row) => String(row.trend),
          sortValue: (row) => String(row.trend),
        },
        numberColumn("prevClicks", "Prev"),
        numberColumn("currentClicks", "Current"),
        {
          key: "deltaPct",
          label: "Change %",
          align: "right",
          render: (row) => {
            const delta = num(row.deltaPct);
            return `${delta >= 0 ? "+" : ""}${Math.round(delta)}%`;
          },
          value: (row) => Math.round(num(row.deltaPct)),
          sortValue: (row) => num(row.deltaPct),
        },
        PAGE_COLUMN,
      ];
    case "cannibalization":
      return [
        textColumn("keyword", "Keyword"),
        PAGE_COLUMN,
        position,
        numberColumn("clicks", "Clicks"),
        numberColumn("impressions", "Impressions"),
      ];
    case "rank-higher":
      return [
        textColumn("keyword", "Keyword"),
        position,
        numberColumn("clicks", "Clicks"),
        numberColumn("impressions", "Impressions"),
        PAGE_COLUMN,
      ];
  }
}

/** Every report flattened to one row set, so sorting + export work the same way. */
function rowsFor(data: ReportData): ReportRow[] {
  switch (data.type) {
    case "strikers":
    case "get-more-clicks":
    case "rank-higher":
      return data.items;
    case "search-trends":
      return [
        ...data.declining.map((row) => ({ ...row, trend: "declining" as const })),
        ...data.upward.map((row) => ({ ...row, trend: "upward" as const })),
      ];
    case "cannibalization":
      return data.groups.flatMap((group) =>
        group.pages.map((page) => ({
          keyword: group.keyword,
          page: page.url,
          position: page.position,
          clicks: page.clicks,
          impressions: page.impressions,
        })),
      );
  }
}

/** What each report's LLM prompt asks for, on the button's tooltip. */
const PROMPT_HINT: Record<Exclude<ReportType, "search-trends">, string> = {
  strikers: "Every keyword ranking #2–5 and what to change on its page to reach #1, as a Markdown prompt — for ChatGPT, Claude or a writer",
  "get-more-clicks": "Every keyword ranking #6–10 and new titles and descriptions for its page, as a Markdown prompt — for ChatGPT, Claude or a writer",
  "rank-higher": "Every page-2+ keyword and a content upgrade plan for its page, as a Markdown prompt — for ChatGPT, Claude or a writer",
  cannibalization: "Every keyword with competing pages, and how to consolidate them, as a Markdown prompt — for ChatGPT, Claude, a coding agent or a writer",
};

const keywordOf = (row: ReportRow): string => String(row.keyword ?? row.query ?? "");

/** Each report as a user names it, for the row actions' notes and AI questions. */
const ACTION_SOURCE: Record<ReportType, string> = {
  strikers: "Strikers",
  "get-more-clicks": "Get more clicks",
  "search-trends": "Search trends",
  cannibalization: "Cannibalization",
  "rank-higher": "Rank higher",
};

/**
 * A report row for Add to notes · Copy · Ask AI: the keyword is the title, every other column
 * a field as the table prints it ("#4.2", "+120"), and the page becomes the link.
 */
function reportItem(type: ReportType, columns: Column<ReportRow>[], row: ReportRow): RowActionItem {
  const item = columnsItem(
    columns.filter((c) => c !== PAGE_COLUMN),
    row,
    ACTION_SOURCE[type],
  );
  // Search trends draws these two as badges; spell them out the way the badges read.
  const delta = num(row.deltaPct);
  const badges: Record<string, string> = {
    Trend: row.trend === "declining" ? "Declining" : "Upward",
    "Change %": `${delta >= 0 ? "+" : ""}${Math.round(delta)}%`,
  };
  return {
    ...item,
    fields: (item.fields ?? []).map(([label, value]) => [label, badges[label] ?? value] as const),
    url: row.page ? String(row.page) : null,
  };
}

/* ------------------------------------------------------------------ views */

const REPORT: PageView = { value: "report", label: "Report", icon: ChartColumn };
const TABLE: PageView = { value: "table", label: "Table only", icon: Table2 };
const VIEWS: Record<ReportType, PageView[]> = {
  strikers: [REPORT, { value: "pages", label: "Pages", icon: LayoutGrid }, TABLE],
  "get-more-clicks": [REPORT, { value: "first", label: "First page", icon: FileText }, TABLE],
  "search-trends": [REPORT, { value: "bars", label: "Rise and fall", icon: ChartNoAxesGantt }, TABLE],
  cannibalization: [REPORT, { value: "map", label: "Map", icon: Network }],
  "rank-higher": [{ ...REPORT, icon: ChartScatter }, { value: "board", label: "Result pages", icon: Columns3 }, TABLE],
};

/** What Ask AI starts with on each report. The user can change it, and it's never sent for them. */
const ASK: Record<ReportType, string> = {
  strikers: "Which of my striker keywords should I work on first, and what should I change on their pages?",
  "get-more-clicks": "Which of my page-one keywords could win the most extra clicks, and how should I rewrite their titles?",
  "search-trends": "Which of my declining queries should I look into first, and what could be causing the drop?",
  cannibalization: "Which of my competing pages should I merge first, and how?",
  "rank-higher": "Which of my page-two keywords are the most realistic to move onto page one, and how?",
};

/** The report without its branded keywords. No tokens means nothing is hidden. */
function withoutBranded(data: ReportData, tokens: string[]): ReportData {
  if (!tokens.length) return data;
  const keep = (keyword: string) => !matchesBrand(keyword, tokens);
  switch (data.type) {
    case "strikers":
    case "get-more-clicks":
      return { ...data, items: data.items.filter((row) => keep(row.keyword)) };
    case "rank-higher":
      return { ...data, items: data.items.filter((row) => keep(row.keyword)) };
    case "search-trends":
      return { ...data, declining: data.declining.filter((row) => keep(row.query)), upward: data.upward.filter((row) => keep(row.query)) };
    case "cannibalization":
      return { ...data, groups: data.groups.filter((group) => keep(group.keyword)) };
  }
}

const count = (label: string, n: number): string => `${label} (${formatNumber(n)})`;

/** One cannibalized keyword with every page competing for it, the "Keep" page as the link. */
function cannibalGroupItem(group: CannibalGroup): RowActionItem {
  const keepUrl = keepOf(group)?.url;
  return {
    source: ACTION_SOURCE.cannibalization,
    title: group.keyword,
    fields: [
      ["Pages competing", group.pages.length],
      ["Combined clicks", formatNumber(group.totalClicks)],
      ["Keep", keepUrl ? pathOf(keepUrl) : null],
    ],
    text: group.pages
      .map(
        (p) =>
          `#${p.position.toFixed(1)} ${pathOf(p.url)} ` +
          `(${formatNumber(p.clicks)} clicks, ${formatNumber(p.impressions)} impr.)`,
      )
      .join("; "),
    url: keepUrl ?? null,
  };
}

/** One page competing for one keyword. */
function cannibalPageItem(group: CannibalGroup, page: CannibalPage): RowActionItem {
  return {
    source: ACTION_SOURCE.cannibalization,
    title: group.keyword,
    fields: [
      ["Page", pathOf(page.url)],
      ["Position", `#${page.position.toFixed(1)}`],
      ["Clicks", formatNumber(page.clicks)],
      ["Impressions", formatNumber(page.impressions)],
      ["Keep", page.url === keepOf(group)?.url ? "Yes — most clicks" : null],
    ],
    url: page.url,
  };
}

/** One page across every keyword it competes for (picked on the map). */
function cannibalUrlItem(url: string, groups: CannibalGroup[]): RowActionItem {
  const hits = groups.flatMap((group) => group.pages.filter((page) => page.url === url).map((page) => ({ group, page })));
  return {
    source: ACTION_SOURCE.cannibalization,
    title: pathOf(url),
    fields: [
      ["Keywords it competes for", hits.length],
      ["Keep for", hits.filter(({ group }) => keepOf(group)?.url === url).length],
      ["Clicks", formatNumber(hits.reduce((sum, { page }) => sum + page.clicks, 0))],
    ],
    text: hits.map(({ group, page }) => `${group.keyword} (#${page.position.toFixed(1)}, ${formatNumber(page.clicks)} clicks)`).join("; "),
    url,
  };
}

/** A page in The Strikers with the keywords it ranks #2–5 for. */
function strikerPageItem(group: PageGroup): RowActionItem {
  return {
    source: ACTION_SOURCE.strikers,
    title: pathOf(group.url),
    fields: [
      ["Keywords", group.items.length],
      ["Uplift", `+${formatNumber(group.uplift)}`],
      ["Average position", `#${group.position.toFixed(1)}`],
      ["Impressions", formatNumber(group.impressions)],
    ],
    text: [...group.items].sort((a, b) => b.uplift - a.uplift).slice(0, 20).map((row) => `${row.keyword} (+${formatNumber(row.uplift)})`).join("; "),
    url: group.url,
  };
}

/* ------------------------------------------------------------------- page */

/** The engine choice is read from the address (useEngine), which needs a Suspense boundary. */
export function ReportView({ type }: { type: ReportType }) {
  return (
    <Suspense>
      <ReportScreen type={type} />
    </Suspense>
  );
}

export function ReportScreen({ type }: { type: ReportType }) {
  const meta = REPORT_META[type];
  const { selected, loading: propertyLoading } = useProperty();
  // Google (Search Console), Bing, or both merged: Google asks for the report exactly as before.
  const [engine, setEngine] = useEngine();
  const { record, engineRecord, problem, loading, refreshing, refresh, property } = useReport(type, engine);
  const wide = useWide();
  const short = useShort();
  const reducedMotion = useReducedMotion();

  // Kept in the address, so the report's tab comes back to them.
  const [view, setView] = useUrlChoice("view", VIEWS[type].map((v) => v.value), "report");
  const [branded, setBranded] = useUrlChoice("branded", ["shown", "hidden"], "shown");
  const [placeKey, setPlaceKey] = useUrlChoice("place", ["all", ...PLACES.map(String)], "all");
  const [way, setWay] = useUrlChoice<Way>("way", ["all", "up", "down"], "all");
  const [pageKey, setPageKey] = useUrlChoice("page", ["all", ...RESULT_PAGES.map((p) => String(p.page))], "all");
  useTopOnChange(view);
  const hideBranded = branded === "hidden";
  const place = placeKey === "all" ? 0 : Number(placeKey);
  const resultPage = (pageKey === "all" ? 0 : Number(pageKey)) as ResultPage | 0;

  const [picked, setPicked] = useState<CannibalPick | null>(null);
  /** The Strikers' Pages view: the page whose keywords the table shows. */
  const [onlyPage, setOnlyPage] = useState<string | null>(null);
  const [turnTo, setTurnTo] = useState(0);
  const [groupLimit, setGroupLimit] = useState(CannibalTable.STEP);
  const [mapLimit, setMapLimit] = useState(CannibalMap.START);
  const tableBox = useRef<HTMLDivElement>(null);

  const displayName = property?.displayName ?? selected?.displayName ?? "";
  const tokens = useMemo(() => brandTokens(displayName), [displayName]);
  const columns = useMemo(() => columnsFor(type), [type]);

  // Both, with Bing there: every row's Google and Bing parts, in the table, the tooltips, the
  // inspector and the CSV. Google alone and Bing alone show their own numbers only.
  const lookup = useMemo(
    () => (engine === "both" && engineRecord && engineRecord.bing.state === "ok" ? splitLookup(engineRecord.split) : null),
    [engine, engineRecord],
  );
  const measure = type === "rank-higher" ? "impressions" : "clicks";
  const splitOf = useMemo(
    () =>
      lookup
        ? (row: ReportRow) => (type === "cannibalization" ? lookup.queryPage(keywordOf(row), String(row.page ?? "")) : lookup.query(keywordOf(row)))
        : null,
    [lookup, type],
  );
  const engineCols = useMemo(() => (splitOf ? engineColumns<ReportRow>(splitOf, measure, type !== "search-trends") : null), [splitOf, measure, type]);
  const tableColumns = useMemo(() => (engineCols ? [...columns, ...engineCols.table] : columns), [columns, engineCols]);
  const exportColumns = useMemo(() => (engineCols ? [...columns, ...engineCols.csv] : columns), [columns, engineCols]);
  const tipMore = useMemo(() => (lookup ? engineTipRows(lookup, measure) : null), [lookup, measure]);
  /** A row's item for the row actions, with its Google and Bing parts in Both. */
  const rowItem = (r: ReportRow): RowActionItem => {
    const base = reportItem(type, columns, r);
    const parts = splitOf?.(r);
    return parts ? { ...base, fields: [...(base.fields ?? []), ...engineFields(parts)] } : base;
  };

  const rows = useMemo(() => (record ? rowsFor(record.data) : []), [record]);
  const shown = useMemo(() => (record ? withoutBranded(record.data, hideBranded ? tokens : []) : null), [record, hideBranded, tokens]);
  const visibleRows = useMemo(() => (shown ? rowsFor(shown) : []), [shown]);
  const pages = useMemo(() => (shown?.type === "strikers" ? groupByPage(shown.items) : []), [shown]);

  const brandedCount = useMemo(
    () =>
      record?.data.type === "cannibalization"
        ? record.data.groups.filter((group) => matchesBrand(group.keyword, tokens)).length
        : rows.filter((row) => matchesBrand(keywordOf(row), tokens)).length,
    [record, rows, tokens],
  );

  const canHideBranded = tokens.length > 0 && brandedCount > 0;

  // The table's own filter: one place, one direction, one results page, or one of the user's pages.
  const filterUrl = type === "strikers" && view === "pages" && pages.some((page) => page.url === onlyPage) ? onlyPage : null;
  const tableRows = useMemo(() => {
    if (type === "get-more-clicks" && place) return visibleRows.filter((row) => placeOf({ position: num(row.position) }) === place);
    if (type === "search-trends" && way !== "all") return visibleRows.filter((row) => (row.trend === "upward") === (way === "up"));
    if (type === "rank-higher" && resultPage) return visibleRows.filter((row) => resultPageOf({ position: num(row.position) }) === resultPage);
    if (filterUrl) return visibleRows.filter((row) => row.page === filterUrl);
    return visibleRows;
  }, [type, visibleRows, place, way, resultPage, filterUrl]);
  const filterText =
    tableRows === visibleRows
      ? null
      : type === "get-more-clicks"
        ? `Only keywords nearest #${place}`
        : type === "search-trends"
          ? `Only ${way === "up" ? "upward" : "declining"} queries`
          : type === "rank-higher"
            ? `Only ${RESULT_PAGES.find((p) => p.page === resultPage)?.label.toLowerCase()}`
            : `Only keywords on ${pathOf(filterUrl)}`;

  // "Include this page": the report as the user sees it — its summary, takeaways and the
  // rows the table shows (branded ones hidden when the user hid them), first ones first. Sent to
  // AI chat only when the user turns the chip on (components/aichat/pageContext.ts).
  usePageContextProvider(() => {
    if (!record) return null;
    const { headers, data } = toExportRows(columns, tableRows.slice(0, PAGE_CONTEXT_LIMITS.rows));
    const facts: [string, string][] = [
      ["Property", displayName],
      ["Report run", new Date(record.generatedAt).toLocaleDateString()],
      ["Criteria", String(meta.criteria ?? "")],
    ];
    if (hideBranded) facts.push(["Branded keywords", "hidden"]);
    if (filterText) facts.push(["Filter", filterText]);
    if (engine !== "google") facts.push(["Search engine", engine === "both" ? "Google and Bing added together" : "Bing"]);
    return {
      href: `/reports/${type}`,
      title: `${meta.title} report · ${displayName || "this property"}`,
      facts,
      summary: [record.summary, ...record.data.takeaways.map((t, i) => `${i + 1}. ${t}`)].filter(Boolean).join("\n"),
      table: { columns: headers, rows: data, total: tableRows.length },
    };
  }, [record, tableRows, hideBranded, filterText, displayName, type, engine]);

  /* ── what's selected ── */

  const groups = shown?.type === "cannibalization" ? shown.groups : [];
  // A selection that's no longer in the report (filtered out, another property) doesn't count.
  const stillThere =
    picked &&
    (type === "cannibalization"
      ? groups.some((group) =>
          picked.kind === "page"
            ? group.pages.some((page) => page.url === picked.url)
            : group.keyword === picked.keyword && (picked.kind === "keyword" || group.pages.some((page) => page.url === picked.url)),
        )
      : picked.kind === "page"
        ? view === "pages" && pages.some((page) => page.url === picked.url)
        : tableRows.some((row) => keywordOf(row) === picked.keyword))
      ? picked
      : null;
  // Beside the page there's room for the first one from the start. In a small window the details
  // open under the page, so they wait for a pick.
  const firstKeyword = type === "cannibalization" ? groups[0]?.keyword : tableRows[0] && keywordOf(tableRows[0]);
  const pick: CannibalPick | null = stillThere ?? (wide && firstKeyword ? { kind: "keyword", keyword: firstKeyword } : null);
  const keyword = pick && pick.kind !== "page" ? pick.keyword : null;
  const row = type === "cannibalization" ? undefined : tableRows.find((r) => keywordOf(r) === keyword);

  const pickKeyword = (next: string) => setPicked({ kind: "keyword", keyword: next });
  /** From a chart: the table turns to the page that row is on. */
  const pickFromChart = (next: string) => {
    pickKeyword(next);
    setTurnTo((n) => n + 1);
  };
  const pickCannibal = (next: CannibalPick) => {
    setPicked(next);
    if (next.kind === "page") return;
    const at = groups.findIndex((group) => group.keyword === next.keyword);
    if (at >= groupLimit) setGroupLimit(Math.ceil((at + 1) / CannibalTable.STEP) * CannibalTable.STEP);
  };
  /** From a lane or a place: filters the table and brings it into view. */
  const showInTable = (apply: () => void) => {
    apply();
    requestAnimationFrame(() => tableBox.current?.scrollIntoView({ block: "start", behavior: reducedMotion ? "auto" : "smooth" }));
  };

  const closeDetails = wide ? undefined : () => setPicked(null);
  const item = () => (row ? rowItem(row) : null);
  let details: ReactNode = null;
  if (shown && pick) {
    if (shown.type === "cannibalization") {
      details = (
        <CannibalDetails
          pick={pick}
          groups={groups}
          branded={pick.kind !== "page" && matchesBrand(pick.keyword, tokens)}
          onPick={pickCannibal}
          onClose={closeDetails}
          extra={
            lookup ? (
              <EngineFacts split={pick.kind === "page" ? lookup.page(pick.url) : pick.kind === "entry" ? lookup.queryPage(pick.keyword, pick.url) : lookup.query(pick.keyword)} />
            ) : undefined
          }
          item={() => {
            if (pick.kind === "page") return cannibalUrlItem(pick.url, groups);
            const group = groups.find((g) => g.keyword === pick.keyword) ?? groups[0];
            const page = pick.kind === "entry" ? group.pages.find((p) => p.url === pick.url) : undefined;
            return page ? cannibalPageItem(group, page) : cannibalGroupItem(group);
          }}
        />
      );
    } else if (pick.kind === "page") {
      const group = pages.find((page) => page.url === pick.url);
      if (group) details = <StrikerPageDetails group={group} item={() => strikerPageItem(group)} onClose={closeDetails} extra={lookup ? <EngineFacts split={lookup.page(group.url)} /> : undefined} />;
    } else if (row) {
      const shared = { item: () => rowItem(row), onClose: closeDetails, extra: splitOf ? <EngineFacts split={splitOf(row)} /> : undefined };
      if (shown.type === "strikers") {
        const hit = shown.items.find((r) => r.keyword === keyword);
        if (hit) details = <StrikerDetails row={hit} {...shared} />;
      } else if (shown.type === "get-more-clicks") {
        const hit = shown.items.find((r) => r.keyword === keyword);
        if (hit) details = <MoreClicksDetails row={hit} past={shown.items.filter((r) => r.potentialClicks < r.currentClicks).length} {...shared} />;
      } else if (shown.type === "rank-higher") {
        const hit = shown.items.find((r) => r.keyword === keyword);
        if (hit) details = <RankDetails row={hit} {...shared} />;
      } else {
        const hit = [...shown.declining, ...shown.upward].find((r) => r.query === keyword);
        if (hit) details = <TrendDetails row={hit} {...shared} />;
      }
    }
  }

  /* ── the chart or view above the table ── */

  let chart: ReactNode = null;
  if (shown && visibleRows.length && view !== "table") {
    if (shown.type === "strikers") {
      chart =
        view === "pages" ? (
          <StrikersPages
            groups={pages}
            picked={pick?.kind === "page" ? pick.url : (row?.page ?? null)}
            onPick={(url) => {
              setPicked({ kind: "page", url });
              setOnlyPage(url);
            }}
          />
        ) : (
          <StrikersLadder items={shown.items} picked={keyword} onPick={pickFromChart} short={short} />
        );
    } else if (shown.type === "get-more-clicks") {
      chart =
        view === "first" ? (
          <FirstPage
            items={shown.items}
            place={place}
            picked={keyword}
            onPlace={(n) => showInTable(() => setPlaceKey(n ? String(n) : "all"))}
            // A keyword from another place would be filtered out of the table.
            onPick={(next) => {
              if (place) setPlaceKey("all");
              pickFromChart(next);
            }}
          />
        ) : (
          <ClicksGap items={place ? shown.items.filter((r) => placeOf(r) === place) : shown.items} place={place} picked={keyword} onPick={pickFromChart} short={short} />
        );
    } else if (shown.type === "search-trends") {
      const all = [...shown.declining, ...shown.upward];
      const some = way === "up" ? shown.upward : way === "down" ? shown.declining : all;
      chart =
        view === "bars" ? (
          <RiseAndFall rows={some} way={way} picked={keyword} onPick={pickFromChart} />
        ) : (
          <TrendSlopes rows={some} all={all} way={way} picked={keyword} onPick={pickFromChart} />
        );
    } else if (shown.type === "rank-higher") {
      const choose = (next: string) => {
        const hit = shown.items.find((r) => r.keyword === next);
        if (resultPage && hit && resultPageOf(hit) !== resultPage) setPageKey("all");
        pickFromChart(next);
      };
      chart =
        view === "board" ? (
          <RankBoard items={shown.items} page={resultPage} picked={keyword} onPick={choose} onPage={(n) => showInTable(() => setPageKey(n ? String(n) : "all"))} />
        ) : (
          <RankScatter items={shown.items} page={resultPage} picked={keyword} onPick={choose} />
        );
    } else {
      chart =
        view === "map" ? (
          <CannibalMap groups={groups} picked={pick} onPick={pickCannibal} limit={mapLimit} onMore={() => setMapLimit((n) => n + CannibalTable.STEP)} />
        ) : (
          <CannibalDuels groups={groups} current={keyword} onPick={(next) => pickCannibal({ kind: "keyword", keyword: next })} />
        );
    }
  }

  /* ── the table's filter ── */

  let filter: ReactNode = null;
  if (shown?.type === "get-more-clicks") {
    filter = (
      <Segmented
        label="Place on the first page"
        size="sm"
        options={[
          { value: "all", label: count("All", shown.items.length) },
          ...PLACES.map((n) => ({ value: String(n), label: count(`#${n}`, shown.items.filter((r) => placeOf(r) === n).length), title: `Keywords nearest #${n}` })),
        ]}
        value={placeKey}
        onChange={setPlaceKey}
      />
    );
  } else if (shown?.type === "search-trends") {
    filter = (
      <Segmented<Way>
        label="Direction"
        size="sm"
        options={[
          { value: "all", label: count("Both", shown.upward.length + shown.declining.length) },
          { value: "up", label: count("Upward", shown.upward.length), icon: ArrowUp },
          { value: "down", label: count("Declining", shown.declining.length), icon: ArrowDown },
        ]}
        value={way}
        onChange={setWay}
      />
    );
  } else if (shown?.type === "rank-higher") {
    filter = (
      <Segmented
        label="Results page"
        size="sm"
        options={[
          { value: "all", label: count("Every page", shown.items.length) },
          ...RESULT_PAGES.map((p) => ({
            value: String(p.page),
            label: count(p.page === 4 ? "Page 4+" : p.label, shown.items.filter((r) => resultPageOf(r) === p.page).length),
            title: `${p.label}: ${p.range.toLowerCase()}`,
          })),
        ]}
        value={pageKey}
        onChange={setPageKey}
      />
    );
  } else if (filterUrl) {
    filter = (
      <button type="button" onClick={() => setOnlyPage(null)} className="rn-btn rn-btn-sm">
        <X /> Show every page
      </button>
    );
  }

  const toolbar = record && (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
      {canHideBranded ? (
        <BrandedSwitch
          checked={hideBranded}
          onChange={(next) => setBranded(next ? "hidden" : "shown")}
          count={brandedCount}
          hint={`Hides keywords containing your brand name: ${tokens.join(", ")}`}
        />
      ) : (
        <span />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <ExportButtons name={`${type}${engine === "google" ? "" : `-${engine}`}-${property?.displayName ?? "report"}`} columns={exportColumns} rows={tableRows} />
        {record.data.type !== "search-trends" && (
          <LlmPromptButton
            siteUrl={property?.siteUrl}
            disabled={!visibleRows.length}
            disabledReason="Nothing in this report right now"
            hint={PROMPT_HINT[record.data.type]}
            build={() => {
              const data = record.data;
              const base = { siteUrl: property?.siteUrl ?? "", displayName, generatedAt: record.generatedAt, demo: record.demo };
              if (data.type === "cannibalization") {
                const kept = hideBranded ? data.groups.filter((g) => !matchesBrand(g.keyword, tokens)) : data.groups;
                return buildCannibalizationPrompt({ ...base, groups: kept, brandedHidden: data.groups.length - kept.length });
              }
              if (data.type === "search-trends") return null;
              const items: SearchOpportunityRow[] = data.items;
              const kept = hideBranded ? items.filter((i) => !matchesBrand(i.keyword, tokens)) : items;
              return buildSearchOpportunityPrompt({ ...base, type: data.type, items: kept, brandedHidden: items.length - kept.length });
            }}
          />
        )}
      </div>
    </div>
  );

  const ready = !!record && !(loading && !record);
  return (
    <>
      <Frame
        title={meta.title}
        subtitle={meta.tagline}
        meta={
          <span className="flex flex-wrap items-center justify-end gap-x-1.5 gap-y-0.5 text-ink2">
            {property ? (
              <Site site={property.siteUrl} size={14}>
                {property.displayName}
              </Site>
            ) : (
              "—"
            )}
            <span>· Synced {timeAgo(record?.generatedAt ?? null)}</span>
          </span>
        }
        actions={
          <>
            <EngineToggle value={engine} onChange={setEngine} />
            <button type="button" onClick={refresh} disabled={refreshing} aria-busy={refreshing || undefined} className="rn-btn rn-btn-pri">
              <RefreshCw className={refreshing ? "animate-spin motion-reduce:animate-none" : ""} />
              {refreshing ? "Running…" : "Run report now"}
            </button>
          </>
        }
        tabs={toolbar}
        inspector={details}
        inspectorLabel="Selection"
      >
        {selected || propertyLoading ? (
          loading && !record ? (
            <>
              <About criteria={meta.criteria} short={short} />
              <Loading label="Loading the report" heights={[96, 96, 96]} />
            </>
          ) : record && shown ? (
            <>
              <NotUpdated problem={problem} onRetry={refresh} busy={refreshing} />
              {engine === "both" && engineRecord && engineRecord.bing.state !== "ok" && <BingStateNotice compact state={engineRecord.bing.state} />}
              {engineRecord && engine !== "google" && <EngineNote engine={engine} side={engineRecord.bing} notes={engineRecord.notes} />}
              {view === "report" && (
                <Busy busy={refreshing}>
                  <About
                    criteria={meta.criteria}
                    short={short}
                    summary={record.summary}
                    takeaways={record.data.takeaways}
                    item={() => ({
                      source: ACTION_SOURCE[type],
                      title: `${meta.title}: AI summary`,
                      fields: [
                        ["Property", property?.displayName ?? selected?.displayName],
                        ["Report run", new Date(record.generatedAt).toLocaleDateString()],
                      ],
                      text: [record.summary, ...record.data.takeaways.map((t, i) => `${i + 1}. ${t}`)].join(" "),
                    })}
                  />
                </Busy>
              )}
              {chart && (
                <Busy busy={refreshing}>
                  <TipMore value={tipMore}>{chart}</TipMore>
                </Busy>
              )}
              <div ref={tableBox}>
                <Busy busy={refreshing}>
                  {shown.type === "cannibalization" ? (
                    groups.length ? (
                      <CannibalTable
                        groups={groups}
                        isBranded={(k) => matchesBrand(k, tokens)}
                        picked={pick}
                        current={keyword}
                        onPick={pickCannibal}
                        limit={groupLimit}
                        onMore={() => setGroupLimit((n) => n + CannibalTable.STEP)}
                        groupItem={cannibalGroupItem}
                        pageItem={cannibalPageItem}
                        byEngine={lookup ? (keyword, url) => <SplitCell split={lookup.queryPage(keyword, url)} measure="clicks" /> : undefined}
                      />
                    ) : (
                      <Panel label="Competing pages">
                        <p className="px-5 py-8 text-center text-xs text-ink2">
                          {record.data.type === "cannibalization" && record.data.groups.length === 0
                            ? "No cannibalization detected — each keyword maps cleanly to a single page."
                            : "All competing keywords are branded — nothing left after filtering."}
                        </p>
                      </Panel>
                    )
                  ) : (
                    <Panel
                      label={type === "search-trends" ? "Queries" : "Keywords"}
                      // With no filter to hold, a heading would only push the rows further down.
                      title={filter ? (filterText ?? (type === "search-trends" ? "Queries" : "Keywords")) : undefined}
                      count={filter ? tableRows.length : undefined}
                      actions={filter}
                    >
                      <PickTable
                        columns={tableColumns}
                        rows={tableRows}
                        rowKey={keywordOf}
                        picked={keyword}
                        onPick={(r) => pickKeyword(keywordOf(r))}
                        turnTo={turnTo}
                        emptyMessage="No rows match this report's criteria."
                        actions={rowItem}
                      />
                    </Panel>
                  )}
                </Busy>
              </div>
              {view === "report" && <GuidePanel guide={record.data.guide} />}
            </>
          ) : (
            <>
              <About criteria={meta.criteria} short={short} />
              {engine === "bing" && bingStateOf(problem) ? (
                <BingStateNotice state={bingStateOf(problem)!} onGoogle={() => setEngine("google")} />
              ) : (
                <EmptyState
                  title="Couldn't load this report"
                  message={problem?.text}
                />
              )}
            </>
          )
        ) : (
          <>
            <About criteria={meta.criteria} short={short} />
            <EmptyState />
          </>
        )}
      </Frame>
      <PageTools
        views={ready ? VIEWS[type] : undefined}
        view={view}
        onView={setView}
        ask={() => {
          const it = stillThere ? item() : null;
          return it ? `${ASK[type]} I'm looking at “${it.title}”.` : ASK[type];
        }}
      />
    </>
  );
}

/** Dims what it holds while the report runs again. It stays readable and usable. */
function Busy({ busy, children }: { busy: boolean; children: ReactNode }) {
  return <div className={`transition-opacity motion-reduce:transition-none ${busy ? "opacity-60" : ""}`}>{children}</div>;
}

function BrandedSwitch({ checked, onChange, count: n, hint }: { checked: boolean; onChange: (next: boolean) => void; count: number; hint: string }) {
  return (
    <label className="inline-flex cursor-pointer select-none items-center gap-2 text-xs text-ink" title={hint}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-[18px] w-8 shrink-0 cursor-pointer items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc motion-reduce:transition-none ${checked ? "bg-acc" : "bg-ink3"}`}
      >
        <span className={`inline-block size-3.5 rounded-full bg-panel transition-transform motion-reduce:transition-none ${checked ? "translate-x-4" : "translate-x-0.5"}`} />
      </button>
      <Tag aria-hidden className="size-3.5 text-ink2" />
      Hide branded keywords
      {n > 0 && <span className="rn-tag">{n}</span>}
    </label>
  );
}

/**
 * What the report looks for, its AI summary and its takeaways. In a short window only the summary's
 * first line shows until it's opened, so the chart and the table both fit on the first screen.
 */
function About({
  criteria,
  short,
  summary,
  takeaways = [],
  item,
}: {
  criteria: string;
  short: boolean;
  summary?: string;
  takeaways?: string[];
  item?: () => RowActionItem;
}) {
  const [opened, setOpened] = useState(false);
  const all = !short || opened || !summary;
  return (
    <section aria-label="About this report" className="grid grid-cols-[92px_minmax(0,1fr)] gap-x-3 gap-y-2 rounded-lg border border-line bg-panel px-4 py-2.5 text-xs leading-[18px] text-ink">
      {all && (
        <>
          <h2 className="font-bold">Criteria</h2>
          <p>{criteria}</p>
        </>
      )}
      {summary && (
        <>
          <h2 className="font-bold">AI Summary</h2>
          <div className="flex min-w-0 items-start justify-between gap-3">
            <p className={all ? "" : "min-w-0 truncate"}>
              {/* Written about the user's data, so its sites only ever show icons the app already has. */}
              <SiteText untrusted>{summary}</SiteText>
            </p>
            <span className="-my-[5px] -mr-2 flex shrink-0 items-center">
              {short && (
                <button type="button" aria-expanded={opened} onClick={() => setOpened((o) => !o)} className="rn-btn rn-btn-quiet rn-btn-sm px-2">
                  {opened ? "Less" : "More"} <ChevronDown className={opened ? "rotate-180" : ""} />
                </button>
              )}
              {item && <RowActions alwaysVisible item={item} />}
            </span>
          </div>
        </>
      )}
      {all && takeaways.length > 0 && (
        <>
          <h2 className="font-bold">Key takeaways</h2>
          <ul className="flex flex-col gap-[3px]">
            {takeaways.map((text, i) => (
              <li key={i}>
                <SiteText untrusted>{text}</SiteText>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function GuidePanel({ guide }: { guide: ReportGuide }) {
  return (
    <section aria-label={guide.title} className="flex flex-col gap-3 rounded-lg border border-line bg-panel px-4 py-3.5 text-xs text-ink">
      <h2 className="font-bold">{guide.title}</h2>
      <ol className="flex flex-col gap-1.5">
        {guide.bullets.map((bullet, i) => (
          <li key={i} className="flex items-start gap-2">
            <span className="rn-tag">{i + 1}</span>
            <span className="leading-5">{bullet}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function TrendBadge({ trend }: { trend: string }) {
  const declining = trend === "declining";
  const Icon = declining ? ArrowDown : ArrowUp;
  return (
    <span className="rn-tag">
      <Icon aria-hidden className="size-3" />
      {declining ? "Declining" : "Upward"}
    </span>
  );
}
