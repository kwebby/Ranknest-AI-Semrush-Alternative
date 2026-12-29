"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Clock, History, LoaderCircle, Sparkles, Trash2, X } from "lucide-react";
import { useFocusTrap } from "@/components/planner/useFocusTrap";
import { Figure, Figures } from "@/components/reports/kit";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { PAGE_SIZE, SerpResults } from "@/components/serp/SerpResults";
import { SerpAnalysis } from "@/components/serp/SerpAnalysis";
import { besideCount, longSections, resultsHeight } from "@/components/serp/split";
import { RowActions, RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import type { RowActionItem } from "@/components/actions/actionItems";
import { Site, SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { scopeHost, scopeLabel } from "@/lib/brain/scope";
import { timeAgo } from "@/lib/gsc/hooks";
import { formatNumber } from "@/lib/reports/meta";
import type { BrandKey } from "@/lib/brand-icons";
import type { HistoryTool } from "@/lib/history/types";
import type { SerpAnalysis as SerpAnalysisData, SerpReport } from "@/lib/serp/types";

/**
 * The saved-runs drawer every tool opens from its "History" button, plus the preview
 * overlay for a single saved run.
 *
 * Two behaviours to know about:
 *  - Tools whose results are too rich to preview inline (backlinks, domain, prompt
 *    research, AI responses) hand the record back through `onOpenReport` and close the
 *    drawer — the page re-renders the record in its own UI instead.
 *  - Escape closes the preview first, then the drawer. While a question is open (deleting a run,
 *    or emptying the bin), it only cancels that.
 *
 * Opening a saved run never runs it again, so it's free. Deleting one asks first, because it can't be undone.
 *
 * Layers: the drawer is at 80 and the preview at 90. They sit under the quick note and mini chat (95),
 * which the preview's row actions open, and under the questions (98).
 */

export interface HistoryItem {
  id: string;
  tool: string;
  query: string;
  engine?: string | null;
  location?: string | null;
  language?: string | null;
  title?: string | null;
  subtitle?: string | null;
  createdAt: string;
  /** The site it was saved for (lib/brain/scope; "" = General, nothing selected). Absent from older callers. */
  scope?: string;
}

export interface HistoryRecord extends HistoryItem {
  // Each tool stores its own payload shape; the preview narrows on `tool`.
  data?: unknown;
  error?: string;
}

/** Search engines that have a logo in the brand-icon set. */
const ENGINE_ICON: Record<string, BrandKey> = {
  google: "google",
  bing: "bing",
  amazon: "amazon",
  youtube: "youtube",
  yahoo: "yahoo",
  baidu: "baidu",
};

const ENGINE_NAME: Record<string, string> = { youtube: "YouTube" };

const TOOL_LABEL: Record<HistoryTool, string> = {
  keyword: "Keyword Research",
  serp: "SERP Analyzer",
  backlinks: "Backlink Analyzer",
  domain: "Competitor Analysis",
  audit: "Site Audit",
  aivis: "AI Visibility",
  brandperf: "Brand Performance",
  promptresearch: "Prompt Research",
  airesponses: "AI Responses",
  llms: "llms.txt",
  chat: "AI Chat",
};

/** Tools whose saved runs are named after the website they looked at. */
const SITE_TOOLS = new Set(["backlinks", "domain", "audit", "aivis"]);

/**
 * Which site a run was saved for: its icon and name, or "General" when nothing was selected. The list
 * holds every site's runs, so each one says. Nothing for a row that doesn't know.
 */
function SavedFor({ scope }: { scope?: string }) {
  if (scope === undefined) return null;
  const host = scopeHost(scope);
  return (
    <span className="inline-flex min-w-0 max-w-[45%] shrink-0 items-center">
      <span className="sr-only">For </span>
      {host ? <Site site={host} size={12}>{scopeLabel(scope)}</Site> : <span className="truncate">{scopeLabel(scope)}</span>}
    </span>
  );
}

/** " for example.com", or nothing when it isn't known. */
const forSite = (scope?: string) => (scope === undefined ? "" : ` for ${scopeLabel(scope)}`);

/** "domain" as "Domain": some runs save a mode or a source here, not a search engine. */
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function EngineBadge({ engine }: { engine?: string | null }) {
  if (!engine) return null;
  if (engine === "ai")
    return (
      <span className="rn-tag shrink-0">
        <Sparkles aria-hidden className="size-3" /> AI
      </span>
    );
  if (engine === "ai_mode")
    return (
      <span className="rn-tag shrink-0 pl-0.5">
        <BrandIcon name="googleai" size={16} showTitle={false} /> Google AI Mode
      </span>
    );
  if (ENGINE_ICON[engine])
    return (
      <span className="rn-tag shrink-0 pl-0.5">
        <BrandIcon name={ENGINE_ICON[engine]} size={16} showTitle={false} /> {ENGINE_NAME[engine] ?? capital(engine)}
      </span>
    );
  return <span className="rn-tag shrink-0">{capital(engine)}</span>;
}

interface SavedKeywordRow {
  keyword: string;
  isSeed?: boolean;
  searchVolume?: number | null;
  aiSearchVolume?: number | null;
  difficulty?: number | null;
}

interface SavedKeywordData {
  source?: string;
  totals: { count: number; totalVolume: number; avgDifficulty?: number | null };
  rows: SavedKeywordRow[];
}

function KeywordPreview({ data, seed }: { data: SavedKeywordData; seed: string }) {
  const isAi = data.source === "ai";
  const platform = isAi ? "AI" : data.source ? data.source.charAt(0).toUpperCase() + data.source.slice(1) : null;
  // A missing volume prints as 0, so it sorts as 0; a missing KD prints "—" and sorts last.
  const sortColumns = useMemo<SortColumns<SavedKeywordRow>>(
    () => ({
      keyword: (r) => r.keyword,
      volume: (r) => (isAi ? r.aiSearchVolume : r.searchVolume) ?? 0,
      kd: (r) => r.difficulty,
    }),
    [isAi],
  );
  // Sorted before the 60-row cut, so the preview shows the true top of the saved list.
  const sort = useTableSort(data.rows, sortColumns);
  return (
    <div className="flex flex-col gap-3">
      <Figures label="Totals">
        <Figure label="Keywords">{String(data.totals.count)}</Figure>
        <Figure label={isAi ? "Total AI vol" : "Total volume"}>{formatNumber(data.totals.totalVolume)}</Figure>
        <Figure label={isAi ? "Source" : "Avg KD"}>{isAi ? "AI" : String(data.totals.avgDifficulty ?? "—")}</Figure>
      </Figures>
      <div className="overflow-x-auto rounded-lg border border-line bg-panel">
        <table className="rn-tbl min-w-[420px]">
          <thead>
            <tr>
              <SortableTh sort={sort} col="keyword">
                Keyword
              </SortableTh>
              <SortableTh sort={sort} col="volume" align="right" className="text-right">
                Volume
              </SortableTh>
              {!isAi && (
                <SortableTh sort={sort} col="kd" align="right" className="text-right">
                  KD
                </SortableTh>
              )}
              <RowActionsHeader />
            </tr>
          </thead>
          <tbody>
            {sort.rows.slice(0, 60).map((row) => (
              <tr key={row.keyword} className="group">
                <td>
                  {row.keyword}
                  {row.isSeed && <span className="rn-tag ml-2">Seed</span>}
                </td>
                <td className="text-right">{formatNumber((isAi ? row.aiSearchVolume : row.searchVolume) ?? 0)}</td>
                {!isAi && <td className="text-right">{row.difficulty ?? "—"}</td>}
                <RowActionsCell
                  item={() => ({
                    source: "Keyword research",
                    title: row.keyword,
                    fields: [
                      [isAi ? "AI search volume" : "Volume", (isAi ? row.aiSearchVolume : row.searchVolume) ?? null],
                      ["KD", isAi ? null : row.difficulty],
                      ["Seed keyword", row.isSeed ? null : seed],
                      ["Platform", platform],
                    ],
                  })}
                />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface SavedBacklinksData {
  overview: {
    rank?: number | null;
    referringDomains: number;
    backlinks: number;
    spamScore?: number | null;
  };
  analysis?: { verdict?: string; opportunities?: string[] } | null;
}

function BacklinksPreview({ data }: { data: SavedBacklinksData }) {
  const { overview, analysis } = data;
  return (
    <div className="flex flex-col gap-3 text-xs leading-[18px] text-ink">
      <Figures label="Totals">
        <Figure label="Domain rank">{String(overview.rank ?? "—")}</Figure>
        <Figure label="Referring domains">{formatNumber(overview.referringDomains)}</Figure>
        <Figure label="Backlinks">{formatNumber(overview.backlinks)}</Figure>
        <Figure label="Spam score">{String(overview.spamScore ?? "—")}</Figure>
      </Figures>
      {analysis?.verdict && (
        <p className="rounded-lg border border-line bg-panel px-4 py-3">
          <SiteText untrusted>{analysis.verdict}</SiteText>
        </p>
      )}
      {!!analysis?.opportunities?.length && (
        <section className="rounded-lg border border-line bg-panel px-4 py-3">
          <h4 className="mb-2 font-semibold">Opportunities</h4>
          <ol className="flex flex-col gap-1.5">
            {analysis.opportunities.slice(0, 8).map((item, i) => (
              <li key={i} className="flex gap-2">
                <span className="w-4 shrink-0 text-ink2">{i + 1}.</span>
                <span className="min-w-0">
                  <SiteText untrusted>{item}</SiteText>
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

interface SavedSerpData {
  report: SerpReport;
  analysis?: SerpAnalysisData | null;
}

/** A whole saved run for the preview's Add to notes · Copy · Ask AI — keyword and backlink runs only. */
function savedRunItem(record: HistoryRecord): RowActionItem | null {
  if (!record.data) return null;
  if (record.tool === "keyword") {
    const data = record.data as SavedKeywordData;
    const isAi = data.source === "ai";
    return {
      source: "Keyword research",
      title: record.query,
      fields: [
        ["Keywords", data.totals.count],
        [isAi ? "Total AI volume" : "Total volume", formatNumber(data.totals.totalVolume)],
        ["Avg KD", isAi ? null : data.totals.avgDifficulty],
        ["Location", record.location],
      ],
      text: data.rows
        .slice(0, 20)
        .map((row) => `${row.keyword} (${formatNumber((isAi ? row.aiSearchVolume : row.searchVolume) ?? 0)})`)
        .join(", "),
    };
  }
  if (record.tool === "backlinks") {
    const { overview, analysis } = record.data as SavedBacklinksData;
    return {
      source: "Backlinks",
      title: record.query,
      fields: [
        ["Domain rank", overview.rank],
        ["Referring domains", formatNumber(overview.referringDomains)],
        ["Backlinks", formatNumber(overview.backlinks)],
        ["Spam score", overview.spamScore],
      ],
      text: [analysis?.verdict, ...(analysis?.opportunities ?? []).slice(0, 8).map((item, i) => `${i + 1}. ${item}`)]
        .filter(Boolean)
        .join(" "),
    };
  }
  return null;
}

/** Tools that render their own saved payload rather than previewing it in the overlay. */
const HANDS_BACK = new Set(["backlinks", "domain", "promptresearch", "airesponses"]);

export function HistoryModal({
  tool,
  open,
  onClose,
  onOpenReport,
}: {
  tool: HistoryTool;
  open: boolean;
  onClose: () => void;
  onOpenReport?: (record: HistoryRecord) => void;
}) {
  // Only while it's open, so it can hold the focus and give it back.
  return open ? <HistoryDrawer tool={tool} onClose={onClose} onOpenReport={onOpenReport} /> : null;
}

function HistoryDrawer({
  tool,
  onClose,
  onOpenReport,
}: {
  tool: HistoryTool;
  onClose: () => void;
  onOpenReport?: (record: HistoryRecord) => void;
}) {
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState<HistoryRecord | null>(null);
  const [opening, setOpening] = useState(false);
  /** The question being asked: which run to delete, or "all" to empty the bin. */
  const [asking, setAsking] = useState<HistoryItem | "all" | null>(null);
  const [deleting, setDeleting] = useState(false);
  /** The question's delete didn't happen: it stays open, says so, and can be tried again. */
  const [failed, setFailed] = useState(false);
  const drawer = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useFocusTrap(drawer);

  /** The list as the server has it now, or null when it can't be read: then what's shown stays, never "No history yet". */
  const load = useCallback(async (): Promise<HistoryItem[] | null> => {
    setLoading(true);
    try {
      const res = await fetch(`/api/history?tool=${tool}`, { cache: "no-store" });
      const json = (await res.json()) as { items?: HistoryItem[] };
      if (!res.ok || !Array.isArray(json.items)) return null;
      setItems(json.items);
      return json.items;
    } catch {
      return null;
    } finally {
      setLoading(false);
    }
  }, [tool]);

  useEffect(() => {
    drawer.current?.focus();
    void load();
  }, [load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A question over these windows takes Escape for itself.
      if (e.key !== "Escape" || asking) return;
      if (preview) setPreview(null);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [asking, preview, onClose]);

  const openItem = async (id: string) => {
    setOpening(true);
    try {
      const res = await fetch(`/api/history/${id}`, { cache: "no-store" });
      const record = (await res.json()) as HistoryRecord;
      if (record.error) return;
      if (onOpenReport && HANDS_BACK.has(record.tool)) {
        onOpenReport(record);
        onClose();
      } else {
        setPreview(record);
      }
    } finally {
      setOpening(false);
    }
  };

  /**
   * Runs only from the question's own button. What the list says afterwards decides whether it worked,
   * not the answer alone: a delete that couldn't be done can still be answered "ok". When anything it
   * was asked to delete is still listed, the question stays open and says so, and Delete tries again.
   */
  const remove = async () => {
    if (!asking) return;
    const target = asking;
    const asked = target === "all" ? items.map((i) => i.id) : [target.id];
    setDeleting(true);
    setFailed(false);
    let answered = false;
    try {
      const res = await fetch(target === "all" ? `/api/history?tool=${tool}` : `/api/history/${target.id}`, { method: "DELETE" });
      const json = (await res.json().catch(() => null)) as { ok?: boolean } | null;
      answered = res.ok && json?.ok !== false;
    } catch {
      answered = false;
    }
    const now = await load();
    setDeleting(false);
    if (now ? now.some((i) => asked.includes(i.id)) : !answered) {
      setFailed(true);
      return;
    }
    setAsking(null);
    // The button that asked may be gone with its row.
    requestAnimationFrame(() => drawer.current?.focus());
  };

  const name = TOOL_LABEL[tool];

  return (
    <>
      <div className="rn-scrim z-[80]" onClick={onClose}>
        <div
          ref={drawer}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          className="absolute right-0 top-0 flex h-full w-full max-w-md flex-col border-l border-line2 bg-bg text-ink focus:outline-none"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex min-h-12 items-center justify-between gap-3 border-b border-line bg-panel py-2 pl-4 pr-2">
            <h3 id={titleId} className="flex min-w-0 items-center gap-2 text-[14px] leading-5 font-semibold">
              <History aria-hidden className="size-4 shrink-0 text-ink2" />
              <span className="truncate">{name} history</span>
            </h3>
            <button type="button" onClick={onClose} aria-label="Close history" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon">
              <X aria-hidden />
            </button>
          </div>

          {items.length > 0 && (
            <div className="flex items-center justify-between gap-3 border-b border-line bg-panel py-1.5 pl-4 pr-2 text-xs text-ink2">
              <span>{items.length} saved</span>
              <button type="button" onClick={() => {
                  setFailed(false);
                  setAsking("all");
                }} className="rn-btn rn-btn-quiet rn-btn-sm">
                <Trash2 aria-hidden /> Empty bin
              </button>
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {loading ? (
              <div role="status" aria-label="Loading history" className="flex flex-col gap-2">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="h-14 animate-pulse rounded-lg bg-raise motion-reduce:animate-none" />
                ))}
              </div>
            ) : items.length === 0 ? (
              <div className="flex flex-col items-center gap-2 py-16 text-center text-xs text-ink2">
                <History aria-hidden className="size-5 text-ink3" />
                <p>No history yet.</p>
              </div>
            ) : (
              <ul className="overflow-hidden rounded-lg border border-line bg-panel">
                {items.map((item, i) => {
                  const title = item.title || item.query;
                  return (
                    <li key={item.id} className="flex items-center gap-1 border-t border-line pr-2 first:border-t-0 hover:bg-sunk">
                      <button
                        type="button"
                        onClick={() => openItem(item.id)}
                        className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 py-2.5 pl-3 text-left text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc"
                      >
                        <span className="w-6 shrink-0 pt-px font-mono text-[11px] text-ink3">/{i + 1}</span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            {SITE_TOOLS.has(item.tool) && <SiteIcon site={item.query} />}
                            <span className="truncate font-medium text-ink">{title}</span>
                            <EngineBadge engine={item.engine} />
                          </span>
                          <span className="mt-1 flex items-center gap-2 text-[11px] leading-4 text-ink2">
                            <SavedFor scope={item.scope} />
                            {item.subtitle && <span className="truncate">{item.subtitle}</span>}
                            <span className="inline-flex shrink-0 items-center gap-1">
                              <Clock aria-hidden className="size-3" /> {timeAgo(item.createdAt)}
                            </span>
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setFailed(false);
                          setAsking(item);
                        }}
                        aria-label={`Delete “${title}”, saved ${timeAgo(item.createdAt)}${forSite(item.scope)}`}
                        title="Delete"
                        className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm"
                      >
                        <Trash2 aria-hidden />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>

      {(preview || opening) && (
        <HistoryPreview preview={preview} opening={opening} onClose={() => setPreview(null)} />
      )}

      {asking && (
        <ConfirmDialog
          title={asking === "all" ? `Empty the ${name} bin?` : `Delete “${(asking.title || asking.query).slice(0, 80)}”?`}
          detail={
            <>
              {asking === "all"
                ? `This deletes ${items.length === 1 ? "the 1 saved run" : `all ${items.length} saved runs`} in this list. This can’t be undone.`
                : `This deletes the run saved ${timeAgo(asking.createdAt)}${forSite(asking.scope)}. This can’t be undone, and running it again may cost money.`}
              {failed && (
                <span role="alert" className="mt-2 block font-medium text-bad">
                  {asking === "all" ? "The bin wasn’t emptied. Please try again." : "It wasn’t deleted. Please try again."}
                </span>
              )}
            </>
          }
          confirmLabel={asking === "all" ? "Empty bin" : "Delete"}
          busy={deleting}
          onConfirm={remove}
          onCancel={() => {
            setAsking(null);
            setFailed(false);
          }}
        />
      )}
    </>
  );
}

/** One saved run, over the drawer. */
function HistoryPreview({ preview, opening, onClose }: { preview: HistoryRecord | null; opening: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useFocusTrap(dialog);
  useEffect(() => dialog.current?.focus(), []);

  const serp = preview?.tool === "serp" ? (preview.data as SavedSerpData | null) : null;
  const beside = serp?.analysis ? besideCount(longSections(serp.analysis), resultsHeight(serp.report, PAGE_SIZE)) : 0;
  const box = (children: ReactNode, size: string) => <div className={`min-w-0 ${size}`}>{children}</div>;

  return (
    <div className="rn-scrim z-[90] flex items-center justify-center p-4 sm:p-6" onClick={onClose}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="rn-dialog flex max-h-full w-full max-w-6xl flex-col overflow-hidden focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-line py-3 pl-4 pr-2">
          <div className="min-w-0">
            <div className="text-[11px] leading-4 text-ink2">
              {preview?.tool === "serp"
                ? "Saved SERP analysis"
                : preview?.tool === "backlinks"
                  ? "Saved backlink profile"
                  : "Saved keyword search"}
            </div>
            <h3 id={titleId} className="text-[14px] leading-5 font-semibold [overflow-wrap:anywhere]">
              {preview ? `“${preview.query}”` : "Loading…"}
            </h3>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {preview && (preview.tool === "keyword" || preview.tool === "backlinks") && !!preview.data && (
              <RowActions alwaysVisible item={() => savedRunItem(preview)} />
            )}
            <button type="button" onClick={onClose} aria-label="Close this saved run" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon">
              <X aria-hidden />
            </button>
          </div>
        </div>

        <div className="min-h-0 overflow-y-auto bg-bg p-4">
          {opening && (
            <div role="status" className="flex items-center gap-2 p-8 text-xs text-ink2">
              <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> Loading…
            </div>
          )}

          {preview?.tool === "keyword" && !!preview.data && (
            <KeywordPreview data={preview.data as SavedKeywordData} seed={preview.query} />
          )}
          {preview?.tool === "backlinks" && !!preview.data && (
            <BacklinksPreview data={preview.data as SavedBacklinksData} />
          )}
          {preview?.tool === "serp" && !!preview.data && serp && (
            <div className="flex flex-wrap items-start gap-3">
              {box(
                <section aria-label="Results" className="overflow-hidden rounded-lg border border-line bg-panel">
                  <SerpResults report={serp.report} />
                </section>,
                "flex-[1.2_1_440px]",
              )}
              {box(
                serp.analysis ? (
                  <SerpAnalysis analysis={serp.analysis} part="beside" beside={beside} />
                ) : (
                  <p className="text-xs text-ink2">No analysis saved.</p>
                ),
                "flex-[1_1_320px]",
              )}
              {serp.analysis && box(<SerpAnalysis analysis={serp.analysis} wide part="below" beside={beside} />, "flex-[1_1_100%]")}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
