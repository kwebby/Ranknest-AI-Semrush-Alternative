"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ExternalLink, LoaderCircle, MessageSquareQuote, PanelRightOpen, RotateCw } from "lucide-react";
import type { RowActionItem } from "@/components/actions/actionItems";
import { RowActions, RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import { FoundSplit } from "@/components/aivis/mentions/FoundSplit";
import { MentionState } from "@/components/aivis/mentions/MentionState";
import { Timeline } from "@/components/aivis/mentions/Timeline";
import { PlatformLabel, type PickedRow, type Picking } from "@/components/aivis/mentions/parts";
import { Empty, dateOf as day, linkCls, pickCls, rowOn, tight } from "@/components/aivis/track/ui";
import { Segmented } from "@/components/v2/Segmented";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { LlmPromptButton } from "@/components/ui/LlmPromptButton";
import { Pager } from "@/components/ui/Pager";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { useProperty } from "@/components/providers/PropertyProvider";
import { compact } from "@/lib/geo/aivis-demo";
import { MENTION_CSV_HEADERS, foundLabel, mentionCsvRow, originsOfRow } from "@/lib/geo/mentions/csv";
import { ORIGIN_LABEL } from "@/lib/geo/mentions/types";
import { buildMentionsPrompt } from "@/lib/llm-prompt/mentions";
import type { AiVisReport } from "@/lib/geo/types";
import type { MergedPrompt } from "@/lib/geo/visibility/mentions";
import { PLATFORM_LABEL } from "@/lib/geo/visibility/types";

/**
 * The Mentions tab's "Prompts mentioning {brand}": the AI mentions database's prompts (a saved report's,
 * and every row "Get every mention" fetched) merged with what the user's own AI Visibility keyword
 * checks found (cited or named), deduped by folded question + platform family. Each row says where it
 * was found; a check's find the database lacks is "New" (and never also "not found by the latest
 * check"). A fetched row opens its answer, sources and the rest in a drawer.
 *
 * Two more layouts show the same rows: the feed lists them with their excerpts, and the timeline draws
 * when each was first seen, above the table. A row can come from an AI answer to the user's own
 * question, so its words and addresses are `untrusted` for icons.
 *
 * When there is anything to merge, the server merges, counts, sorts and pages (lib/geo/visibility/
 * findings.ts mentionsTable) — the same counts as the Overview and the banner, for sets of any size,
 * free. Otherwise the report's own prompts show as before (a sample report's rows never mix with real finds).
 */

export interface OwnCounts {
  total: number;
  /** Of `total`, the ones your checks and searches still find citing you (the rest only name you). */
  totalCited?: number;
  fresh: number;
  /** Of `fresh`, the ones citing you. */
  freshCited?: number;
  own: number;
  database: boolean;
  /** Rows "Get every mention" fetched. */
  fetched: number;
  rows: number;
  cited: number;
  /** Rows the local database's bound has dropped for this site. */
  dropped?: number;
}

export interface OwnMentions {
  counts: OwnCounts | null;
  loading: boolean;
  error: string | null;
  catchingUp: boolean;
  retry: () => void;
}

const mentionsUrl = (property: string, target: string, extra: Record<string, string | number | undefined> = {}) => {
  const sp = new URLSearchParams({ target });
  if (property) sp.set("property", property);
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== "") sp.set(k, String(v));
  return `/api/geo/ai-visibility/track/mentions?${sp}`;
};

/**
 * The counts of the user's own mentions for a domain (free: a read of what the checks found). `family`:
 * one platform family's counts (the Mentions tab's source picker), else every platform's.
 */
export function useOwnMentions(domain: string, family: "all" | "google" | "chatgpt" = "all"): OwnMentions {
  const { selected, loading: propertyLoading } = useProperty();
  const property = selected?.siteUrl ?? "";
  const [state, setState] = useState<Omit<OwnMentions, "retry">>({ counts: null, loading: true, error: null, catchingUp: false });
  const [tick, setTick] = useState(0);
  const retry = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    if (propertyLoading) return;
    if (!domain) {
      setState({ counts: null, loading: false, error: null, catchingUp: false });
      return;
    }
    let live = true;
    setState((s) => ({ ...s, loading: !s.counts, error: null }));
    fetch(mentionsUrl(property, domain, { size: 1, family: family === "all" ? undefined : family }), { cache: "no-store" })
      .then(async (res) => {
        const json = (await res.json().catch(() => ({}))) as { counts?: OwnCounts; catchingUp?: boolean; message?: string };
        if (!live) return;
        if (!res.ok) setState({ counts: null, loading: false, error: json.message ?? "Your checks' mentions could not be loaded.", catchingUp: false });
        else setState({ counts: json.counts ?? null, loading: false, error: null, catchingUp: !!json.catchingUp });
      })
      .catch(() => live && setState({ counts: null, loading: false, error: "Could not reach the app's server.", catchingUp: false }));
    return () => {
      live = false;
    };
  }, [domain, family, property, propertyLoading, tick]);
  // Earlier checks still coming in (first read after an update): ask again shortly.
  useEffect(() => {
    if (!state.catchingUp) return;
    const timer = setTimeout(retry, 2500);
    return () => clearTimeout(timer);
  }, [state.catchingUp, retry]);
  return { ...state, retry };
}

/** The cited page as the table prints it: the path, "/" for the home page. */
const pagePath = (url: string) => (url ? url.replace(/^https?:\/\/[^/]+/, "") || "/" : null);

const FOUND_RANK: Record<MergedPrompt["found"], number> = { both: 2, check: 1, database: 0 };

// The report's own prompts (no check finds): sorted here. Positions sort #1-first.
const PROMPT_SORT: SortColumns<MergedPrompt> = {
  prompt: (p) => p.question,
  platform: (p) => p.platform,
  volume: (p) => p.volume,
  cited: (p) => (p.cited ? 2 : p.named ? 1 : 0),
  position: { value: (p) => p.position, first: "asc" },
  page: (p) => pagePath(p.citedUrl),
  first: { value: (p) => p.firstFound, first: "desc" },
  last: { value: (p) => p.lastSeen, first: "desc" },
  found: { value: (p) => FOUND_RANK[p.found] + (p.isNew ? 0.5 : 0), first: "desc" },
};
const SERVER_COLS = Object.keys(PROMPT_SORT);
const FIRST_ASC = new Set(["prompt", "platform", "position", "page"]);

/** What a page can hold in memory. The CSV has no such limit: the server streams every row. */
const SHEETS_ROWS = 10_000;
const PROMPT_ROWS = 2_000;

/** The order the rows are in, in words, for the LLM prompt. */
const ORDER_WORDS: Record<string, [string, string]> = {
  prompt: ["prompts A to Z", "prompts Z to A"],
  platform: ["by platform, A to Z", "by platform, Z to A"],
  volume: ["the least AI search volume first", "the most AI search volume first"],
  cited: ["those not citing the site first", "those citing the site first"],
  position: ["the best citation position first", "the lowest citation position first"],
  page: ["by cited page, A to Z", "by cited page, Z to A"],
  first: ["the earliest seen first", "the most recently first seen first"],
  last: ["the longest since last seen first", "the most recently seen first"],
  found: ["those from the AI mentions database first", "those your own checks and searches found first"],
};

/** The report's prompts as table rows (no check finds to merge). */
const fromReport = (report: AiVisReport): MergedPrompt[] =>
  report.prompts.map((p) => ({ ...p, found: "database", isNew: false, named: false, checkPlatforms: [], excerpt: "", firstFound: null, lastSeen: null, gone: false, origins: ["database"] }));

interface Sorter {
  key: string | null;
  dir: "asc" | "desc";
  can: (k: string) => boolean;
  toggle: (k: string) => void;
}

/** The feed's orders. The table sorts from its headers. */
const ORDERS: { value: string; label: string }[] = [
  { value: ":desc", label: "As listed" },
  { value: "volume:desc", label: "AI volume, highest" },
  { value: "cited:desc", label: "Cites you first" },
  { value: "found:desc", label: "Your checks' finds first" },
  { value: "first:desc", label: "First seen, newest" },
  { value: "last:desc", label: "Last seen, newest" },
  { value: "prompt:asc", label: "Prompt A–Z" },
];

/** The same mention has the same id wherever it's listed. */
export const promptId = (p: MergedPrompt): string => `prompt:${p.platform}:${p.fkey ?? p.question}`;

/** A mention as something to keep, copy or ask about. */
const promptItem = (p: MergedPrompt, brand: string): RowActionItem => ({
  source: "AI visibility",
  title: p.question,
  fields: [
    ["Brand", brand],
    ["Platform", p.platform],
    ["Model", p.model || null],
    ["AI volume", p.found === "check" ? null : compact(p.volume)],
    ["Cites you", p.cited],
    ["Named", p.named || null],
    ["Position", p.position != null ? `#${p.position}` : null],
    ["Cited page", p.citedUrl ? pagePath(p.citedUrl) : null],
    ["Found by", foundLabel(p)],
    ["Last seen", p.lastSeen ? day(p.lastSeen) : null],
    ["Excerpt", p.excerpt || null],
  ],
  url: p.citedUrl,
});

export const promptPick = (p: MergedPrompt, brand: string): PickedRow => ({ id: promptId(p), kind: "Mention", item: promptItem(p, brand), untrusted: true, prompt: p });

export type PromptsLayout = "table" | "feed" | "timeline";

export function PromptsTable({
  report,
  own,
  demo,
  source,
  reportId,
  query = "",
  olderReport,
  version,
  layout = "table",
  picked,
  onPick,
  onOpen,
  onFirst,
}: {
  report: AiVisReport;
  own: OwnMentions;
  /** The sample report: its rows are shown on their own, never merged with real finds. */
  demo: boolean;
  source: "combined" | "google" | "chatgpt";
  /** The saved report on screen: its prompts are the ones merged (the newest when none is picked). */
  reportId?: string | null;
  /** The search box: a plain string, looked for by the server over the whole local database. */
  query?: string;
  /** The date of the saved report on screen when it isn't the newest: the table can show only its prompts. */
  olderReport?: string | null;
  /** Changes when a new report is loaded or run, so the merged rows load again. */
  version: string;
  layout?: PromptsLayout;
  /** Opens a fetched mention's answer, sources and the rest. */
  onOpen: (p: MergedPrompt) => void;
  /** Told which mention is listed first: the one the details panel starts with. */
  onFirst: (p: MergedPrompt | null) => void;
} & Picking) {
  // The table is everything saved here, so nothing drops off when a new report comes in. Only a sample
  // (no real rows) or "Only this report" reads the report on screen instead.
  const [onlyThis, setOnlyThis] = useState(false);
  useEffect(() => setOnlyThis(false), [reportId]);
  const server = !!query || (!onlyThis && (own.counts?.rows ?? 0) > 0);
  const local = useTableSort(useMemo(() => fromReport(report), [report]), PROMPT_SORT);
  const { selected } = useProperty();
  const property = selected?.siteUrl ?? "";
  const [sort, setSort] = useState<{ key: string | null; dir: "asc" | "desc" }>({ key: null, dir: "desc" });
  const [page, setPage] = useState(0);
  const [data, setData] = useState<{ rows: MergedPrompt[]; pages: number; total: number; counts: OwnCounts; q: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const family = source === "combined" ? "all" : source;
  useEffect(() => setPage(0), [sort, family, query]);
  useEffect(() => {
    if (!server) return;
    let live = true;
    setLoading(true);
    fetch(mentionsUrl(property, report.domain, { family, report: reportId ?? undefined, q: query || undefined, sort: sort.key ?? undefined, dir: sort.dir, page: page + 1, size: 50 }), { cache: "no-store" })
      .then(async (res) => {
        const json = (await res.json().catch(() => ({}))) as { rows?: MergedPrompt[]; pages?: number; total?: number; counts?: OwnCounts; message?: string };
        if (!live) return;
        if (!res.ok) {
          setError(json.message ?? "Your checks' mentions could not be loaded.");
          return;
        }
        setError(null);
        setData({ rows: json.rows ?? [], pages: json.pages ?? 1, total: json.total ?? 0, counts: json.counts ?? (own.counts as OwnCounts), q: query });
      })
      .catch(() => live && setError("Could not reach the app's server."))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [server, property, report.domain, family, query, sort, page, version, own.counts?.own, own.counts?.total]); // eslint-disable-line react-hooks/exhaustive-deps

  const sorter: Sorter = server
    ? {
        key: sort.key,
        dir: sort.dir,
        can: (k) => SERVER_COLS.includes(k),
        toggle: (k) => setSort((s) => (s.key === k ? { key: k, dir: s.dir === "asc" ? "desc" : "asc" } : { key: k, dir: FIRST_ASC.has(k) ? "asc" : "desc" })),
      }
    : local;
  const rows = server ? (data?.rows ?? []) : local.rows;
  const counts = server ? (data?.counts ?? own.counts) : null;
  const first = rows[0] ?? null;
  useEffect(() => onFirst(first), [first, onFirst]);

  /** The table's query, for the routes that read all of it. */
  const exportQuery = { family, report: reportId ?? undefined, q: query || undefined, sort: sort.key ?? undefined, dir: sort.dir };
  const exportUrl = (extra: Record<string, string | number | undefined> = {}) => mentionsUrl(property, report.domain, { ...exportQuery, ...extra }).replace("/track/mentions?", "/track/mentions/export?");
  /** The first `max` rows, read by the server in one pass, and how many there are in all. In the table's order, unless another is given. */
  const readRows = async (max: number, order: { sort?: string; dir?: "asc" | "desc" } = {}): Promise<{ rows: MergedPrompt[]; total: number }> => {
    const res = await fetch(exportUrl({ format: "json", limit: max, ...order }), { cache: "no-store" });
    const json = (await res.json().catch(() => ({}))) as { rows?: MergedPrompt[]; total?: number; message?: string };
    if (!res.ok) throw new Error(json.message ?? "The rows could not be loaded.");
    return { rows: json.rows ?? [], total: json.total ?? 0 };
  };
  /** The same, or the report's own rows when there are no saved ones to read. */
  const someRows = async (max: number): Promise<{ rows: MergedPrompt[]; total: number }> => (server ? readRows(max) : { rows: rows.slice(0, max), total: rows.length });

  // The checks' finds could not be read: say so, never pass off the sample as the answer.
  const ownProblem = own.loading ? (
    <p className={`flex items-center gap-1.5 ${NOTE}`} role="status">
      <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" /> Looking for mentions in your keyword checks…
    </p>
  ) : own.error ? (
    <p className={`flex flex-wrap items-center gap-2 ${NOTE} text-danger!`} role="alert">
      Your keyword checks&apos; mentions could not be loaded: {own.error}
      <button type="button" onClick={own.retry} className={`inline-flex cursor-pointer items-center gap-1 ${linkCls}`}>
        <RotateCw aria-hidden className="size-3" /> Try again
      </button>
    </p>
  ) : own.catchingUp ? (
    <p className={`flex items-center gap-1.5 ${NOTE}`} role="status">
      <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" /> Bringing your earlier checks in… More mentions may appear.
    </p>
  ) : null;

  if (!server && !rows.length)
    return (
      <>
        {ownProblem && <div className="overflow-hidden rounded-lg border border-line bg-panel [&>p]:border-b-0">{ownProblem}</div>}
        <Empty icon={<MessageSquareQuote />} title={`No AI prompts found for “${report.brand}”`}>
          <p>Try a broader brand/topic term, or switch the platform.</p>
          <p className="mt-2">
            Get every mention above fetches them from the AI mentions database (it asks first, with the price). Prompts where your own keyword checks find you cited or named appear here too, free.
          </p>
        </Empty>
      </>
    );

  const pick = (p: MergedPrompt) => onPick(promptPick(p, report.brand));
  const empty = !rows.length && !(server && (loading || !data));

  return (
    <section aria-labelledby="aivis-prompts" className="min-w-0 rounded-lg border border-line bg-panel">
      <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-4 py-1.5 text-xs">
        <div className="min-w-0 flex-[1_1_260px]">
          <h2 id="aivis-prompts" className="font-semibold text-ink [overflow-wrap:anywhere]">
            Prompts mentioning {report.brand}
          </h2>
          {/* Flex with an 8px gap: the marks keep their distance from the words, and a line they wrap onto starts flush. */}
          <p className="flex flex-wrap items-center gap-x-2 text-[11px] leading-4 text-ink2">
            <span>
              {counts ? `${fmtN(counts.cited)} of ${fmtN(counts.rows)}` : `${fmtN(rows.filter((p) => p.cited).length)} of ${fmtN(rows.length)}`} cite you
              {counts && counts.total > 0 && ` · ${fmtN(counts.total)} found by your checks and searches`}
            </span>
            {counts && counts.total > 0 && <FoundSplit total={counts.total} cited={counts.totalCited ?? 0} />}
            {counts && counts.total > 0 && counts.fresh ? <span>{`· ${fmtN(counts.fresh)} new`}</span> : null}
          </p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {layout === "feed" && server && (
            <label className="flex items-center gap-2 text-ink2">
              Sort by
              <select
                value={ORDERS.some((o) => o.value === `${sort.key ?? ""}:${sort.dir}`) ? `${sort.key ?? ""}:${sort.dir}` : ":desc"}
                onChange={(e) => {
                  const [k, d] = e.target.value.split(":");
                  setSort({ key: k || null, dir: d === "asc" ? "asc" : "desc" });
                }}
                className="rn-in w-48"
              >
                {ORDERS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <LlmPromptButton
            siteUrl={demo ? null : property || null}
            disabled={demo && !server}
            disabledReason="Sample data"
            hint="A Markdown prompt that turns these mentions into citations — for ChatGPT, Claude, a coding agent or a writer"
            build={async () => {
              const all = await someRows(PROMPT_ROWS);
              return buildMentionsPrompt({
                site: report.domain,
                brand: report.brand,
                property: property || null,
                at: new Date().toISOString(),
                order: server ? (sort.key ? ORDER_WORDS[sort.key]?.[sort.dir === "asc" ? 0 : 1] : undefined) : local.key ? ORDER_WORDS[local.key]?.[local.dir === "asc" ? 0 : 1] : "in the report's own order",
                ...(all.total > all.rows.length ? { partial: `This file holds the first ${all.rows.length.toLocaleString("en-US")} of ${all.total.toLocaleString("en-US")} prompts; the rest are left out.` } : {}),
                rows: all.rows.map((p) => ({
                  question: p.question,
                  platform: p.platform,
                  state: p.cited ? "Cited" : p.named ? "Named" : "Neither",
                  position: p.position,
                  citedUrl: p.citedUrl,
                  volume: p.found === "check" ? null : p.volume,
                  source: foundLabel(p),
                  excerpt: p.excerpt,
                })),
              });
            }}
          />
          <ExportMenu
            name="ai-visibility-prompts"
            csvHref={server ? exportUrl({ format: "csv" }) : undefined}
            sheetsLabel={server && (counts?.rows ?? 0) > SHEETS_ROWS ? `Google Sheets (first ${SHEETS_ROWS.toLocaleString("en-US")} rows)` : undefined}
            getData={async () => {
              const all = await someRows(SHEETS_ROWS);
              return { headers: MENTION_CSV_HEADERS, rows: all.rows.map(mentionCsvRow) };
            }}
          />
        </div>
      </div>
      {!demo && (
        <div className={`flex flex-wrap items-center gap-2 ${NOTE}`}>
          <span>{onlyThis && !query ? `Only the report of ${olderReport}: its own prompts.` : "Everything saved here: all your reports and searches."}</span>
          {olderReport && !query && (
            <Segmented
              label="Which rows to show"
              size="sm"
              className="ml-auto"
              options={[
                { value: "all", label: "Everything saved here" },
                { value: "this", label: "Only this report" },
              ]}
              value={onlyThis ? "this" : "all"}
              onChange={(v) => setOnlyThis(v === "this")}
            />
          )}
        </div>
      )}
      {ownProblem}
      {query && data && data.q === query && (
        <p className={`${NOTE} text-ink!`} role="status">
          <b>
            {data.total.toLocaleString("en-US")} found for “{query}” in what is saved on this computer. Nothing was spent.
          </b>
          {!data.total && " Clear the search to look further with Get every mention; it asks first, with the price."}
        </p>
      )}
      {server && demo && <p className={NOTE}>These are your real rows: what your checks and searches found and what you fetched. The sample report is left out of them.</p>}
      {error && (
        <p className={`${NOTE} text-danger!`} role="alert">
          {error}
        </p>
      )}
      {server && loading && !data && (
        <p className="flex items-center justify-center gap-1.5 px-4 py-10 text-xs text-ink2" role="status">
          <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" /> Loading…
        </p>
      )}

      {layout === "timeline" && (
        <Timeline
          read={(most) => (server ? readRows(most, { sort: "first", dir: "desc" }) : someRows(most))}
          version={`${server}:${version}:${mentionsUrl(property, report.domain, { family, q: query || undefined, report: reportId ?? undefined })}:${own.counts?.rows ?? 0}:${report.platform}`}
          picked={picked}
          rowId={promptId}
          onPick={pick}
        />
      )}

      {empty ? (
        query ? null : (
          <p className="px-4 py-10 text-center text-xs text-ink2">No prompts here. Try another platform.</p>
        )
      ) : layout === "feed" ? (
        <ul aria-label="Mentions" className="[&>li+li]:border-t [&>li+li]:border-line">
          {rows.map((p, i) => (
            <FeedRow key={`${i}:${promptId(p)}`} p={p} brand={report.brand} on={picked === promptId(p)} onPick={() => pick(p)} onOpen={onOpen} />
          ))}
        </ul>
      ) : rows.length > 0 ? (
        <div className="overflow-x-auto">
          <table className={`rn-tbl min-w-[1180px] ${tight}`}>
            <thead>
              <tr>
                <SortableTh sort={sorter} col="prompt">Prompt</SortableTh>
                <SortableTh sort={sorter} col="platform">Platform</SortableTh>
                <SortableTh sort={sorter} col="volume" align="right" className="text-right">AI volume</SortableTh>
                <SortableTh sort={sorter} col="cited">Cites you</SortableTh>
                <SortableTh sort={sorter} col="position" align="right" className="text-right">Position</SortableTh>
                <SortableTh sort={sorter} col="page">Cited page</SortableTh>
                <SortableTh sort={sorter} col="first">First seen</SortableTh>
                <SortableTh sort={sorter} col="last">Last seen</SortableTh>
                <SortableTh sort={sorter} col="found">Source</SortableTh>
                <RowActionsHeader />
              </tr>
            </thead>
            <tbody>
              {rows.map((p, i) => {
                const on = picked === promptId(p);
                return (
                  <tr key={`${i}:${promptId(p)}`} className={`group ${on ? rowOn : ""}`}>
                    <td className="min-w-[270px] py-1.5!">
                      <Question p={p} on={on} onPick={() => pick(p)} onOpen={onOpen} />
                      {p.isNew && <NewBadge />}
                      {p.excerpt && (
                        <span className="mt-0.5 line-clamp-2 block text-[11px] leading-4 text-ink2">
                          “<SiteText untrusted>{p.excerpt}</SiteText>”
                        </span>
                      )}
                      <Gone p={p} />
                    </td>
                    <td title={checkedOn(p)}>
                      <PlatformLabel label={p.platform} />
                    </td>
                    <td className="text-right tabular-nums">{p.found === "check" ? "—" : compact(p.volume)}</td>
                    <td>
                      <MentionState p={p} />
                    </td>
                    <td className="text-right font-medium tabular-nums">{p.position != null ? `#${p.position}` : "—"}</td>
                    <td>{p.citedUrl ? <PageLink url={p.citedUrl} className="max-w-40" /> : "—"}</td>
                    <td className="whitespace-nowrap tabular-nums">{p.firstFound ? day(p.firstFound) : "—"}</td>
                    <td className="whitespace-nowrap tabular-nums">{p.lastSeen ? day(p.lastSeen) : "—"}</td>
                    <td>
                      <FoundBy p={p} />
                    </td>
                    <RowActionsCell item={() => promptItem(p, report.brand)} />
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
      {server && (data?.pages ?? 1) > 1 && (
        <div className="px-4 pb-4">
          <Pager page={page} pageCount={data?.pages ?? 1} onChange={setPage} />
        </div>
      )}
    </section>
  );
}

const NOTE = "border-b border-line px-4 py-2 text-xs text-ink2";
const fmtN = (n: number) => n.toLocaleString("en-US");
const checkedOn = (p: MergedPrompt) => (p.checkPlatforms.length ? `Checked on ${p.checkPlatforms.map((x) => PLATFORM_LABEL[x] ?? x).join(", ")}` : undefined);

/** The prompt. It opens its detail when "Get every mention" stored one. Either way, it's the one picked. */
function Question({ p, on, onPick, onOpen }: { p: MergedPrompt; on: boolean; onPick: () => void; onOpen: (p: MergedPrompt) => void }) {
  return (
    <button
      type="button"
      aria-pressed={p.hasDetail ? undefined : on}
      aria-haspopup={p.hasDetail ? "dialog" : undefined}
      onClick={() => {
        onPick();
        if (p.hasDetail) onOpen(p);
      }}
      className={`font-medium ${pickCls}`}
      title={p.hasDetail ? "See the answer, its sources and the searches it ran" : undefined}
    >
      <SiteText untrusted>{p.question}</SiteText>
      {p.hasDetail && <PanelRightOpen aria-hidden className="ml-1 inline size-3 align-[-0.1em] text-ink2" />}
    </button>
  );
}

function PageLink({ url, className = "" }: { url: string; className?: string }) {
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" title={url} className={`inline-flex max-w-full items-center gap-1.5 align-middle ${linkCls}`}>
      <SiteIcon site={url} size={14} untrusted />
      <span className={`truncate ${className}`}>{pagePath(url)}</span>
      <ExternalLink aria-hidden className="size-3 shrink-0" />
    </a>
  );
}

function Gone({ p }: { p: MergedPrompt }) {
  return p.gone && p.lastSeen ? <span className="mt-0.5 block text-[11px] leading-4 text-ink2">Not found by the latest check · last seen {day(p.lastSeen)}</span> : null;
}

function FeedRow({ p, brand, on, onPick, onOpen }: { p: MergedPrompt; brand: string; on: boolean; onPick: () => void; onOpen: (p: MergedPrompt) => void }) {
  return (
    <li className={`group flex items-start gap-2 px-4 py-3 text-xs ${on ? "bg-tint" : ""}`}>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-0.5">
          <span className="min-w-0 flex-[1_1_280px] text-[13px] leading-5">
            <Question p={p} on={on} onPick={onPick} onOpen={onOpen} />
            {p.isNew && <NewBadge />}
          </span>
          <span className="inline-flex items-center gap-2">
            <MentionState p={p} />
            {p.position != null && <span className="font-medium tabular-nums">#{p.position}</span>}
          </span>
        </div>
        {p.excerpt && (
          <p className="line-clamp-3 text-[13px] leading-5 text-ink2">
            “<SiteText untrusted>{p.excerpt}</SiteText>”
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink2">
          <PlatformLabel label={p.platform} title={checkedOn(p)} />
          {p.found !== "check" && <span>{compact(p.volume)} AI volume</span>}
          {p.citedUrl && <PageLink url={p.citedUrl} className="max-w-72" />}
          <FoundBy p={p} />
          {(p.firstFound || p.lastSeen) && (
            <span>
              {p.firstFound ? `First seen ${day(p.firstFound)}` : ""}
              {p.firstFound && p.lastSeen ? " · " : ""}
              {p.lastSeen ? `last seen ${day(p.lastSeen)}` : ""}
            </span>
          )}
        </div>
        <Gone p={p} />
      </div>
      <RowActions item={() => promptItem(p, brand)} />
    </li>
  );
}

function NewBadge() {
  return (
    <span className="rn-tag ml-2 border-acc align-middle font-normal text-ink" title="Found by your own checks or searches; the AI mentions database didn't have it">
      New
    </span>
  );
}

function FoundBy({ p }: { p: MergedPrompt }) {
  return (
    <span className="inline-flex flex-wrap items-start gap-1">
      {originsOfRow(p).map((origin) => (
        <span key={origin} className={`rn-tag ${origin === "database" ? "" : "border-acc text-ink"}`}>
          {ORIGIN_LABEL[origin]}
        </span>
      ))}
    </span>
  );
}
