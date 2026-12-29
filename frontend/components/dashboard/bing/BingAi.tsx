"use client";

import { useId, useMemo, useRef, useState, type DragEvent } from "react";
import { FileUp, Info, Loader2, Trash2 } from "lucide-react";
import { AreaChart } from "@/components/charts/Viz";
import { Waffle } from "@/components/charts/engines";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { StatusMark } from "@/components/v2/StatusMark";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { timeAgo } from "@/lib/gsc/hooks";
import { AI_KIND_LABEL, AI_KINDS, type AiFileResult, type AiKind, type AiPerformance, type AiQueryRow } from "@/lib/bing/types";
import { pagePath } from "../home";
import { BING_SERIES, ChartCard, Panel, Tile, Tiles } from "./parts";
import { chartDays, citedPages, intentItems, percent, plural, rangeWords, whole } from "./bing";

/**
 * AI Performance (Copilot citations). Bing has no API for it, so the user imports the CSV files Bing
 * Webmaster Tools exports (one per panel: citations by day, cited pages, grounding queries); the data
 * layer recognises each by its header row. The page shows what was imported, how to export it, and
 * that it's a sampled preview with no clicks.
 */

export type AiUpload = { ok: true; aiPerformance: AiPerformance | null; files: AiFileResult[] } | { ok: false; message: string; files: AiFileResult[] };

export async function uploadAi(property: string, files: readonly File[], range: { from: string; to: string } | null): Promise<AiUpload> {
  const form = new FormData();
  form.set("property", property);
  for (const f of files) form.append("file", f);
  if (range) {
    form.set("from", range.from);
    form.set("to", range.to);
  }
  try {
    const res = await fetch("/api/bing/ai-performance", { method: "POST", body: form });
    const json = (await res.json().catch(() => null)) as { aiPerformance?: AiPerformance | null; files?: AiFileResult[]; message?: string } | null;
    if (res.ok && json) return { ok: true, aiPerformance: json.aiPerformance ?? null, files: json.files ?? [] };
    return { ok: false, message: json?.message || "The files couldn't be imported.", files: json?.files ?? [] };
  } catch {
    return { ok: false, message: "The app didn't answer. Check that it's still running, then try again.", files: [] };
  }
}

export async function removeAi(property: string, kind: AiKind): Promise<{ ok: true; aiPerformance: AiPerformance | null } | { ok: false; message: string }> {
  try {
    const res = await fetch("/api/bing/ai-performance", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ property, kind }) });
    const json = (await res.json().catch(() => null)) as { aiPerformance?: AiPerformance | null; message?: string } | null;
    if (res.ok && json) return { ok: true, aiPerformance: json.aiPerformance ?? null };
    return { ok: false, message: json?.message || "The import couldn't be removed. Try again." };
  } catch {
    return { ok: false, message: "The app didn't answer. Check that it's still running, then try again." };
  }
}

export const AI_NOTE =
  "AI Performance is a preview in Bing Webmaster Tools: how often Copilot and Bing's AI answers cite your pages. Bing samples it, it has no clicks, and there's no API for it yet, so these numbers come from the CSV files you export.";

export const AI_STEPS = [
  "In Bing Webmaster Tools, open AI Performance for this site.",
  "On each panel (citations by day, cited pages, grounding queries), choose Export, then CSV.",
  "Drop the files here, several at once if you like. Each is recognised by its columns.",
];

const QUERY_SORT: SortColumns<AiQueryRow> = {
  query: (r) => r.query,
  intent: (r) => r.intent,
  topic: (r) => r.topic,
  citations: (r) => r.citations,
  share: (r) => r.share ?? -1,
};

function FileResults({ files }: { files: AiFileResult[] }) {
  if (!files.length) return null;
  return (
    <ul aria-label="What each file was read as" className="flex flex-col gap-1">
      {files.map((f, i) => (
        <li key={`${f.fileName}-${i}`} className="text-xs">
          {f.ok ? (
            <StatusMark tone="ok" wrap>
              {f.fileName}: {AI_KIND_LABEL[f.kind]} · {plural(f.rows, "row")} · {rangeWords(f.range)}
              {f.note ? ` · ${f.note}` : ""}
            </StatusMark>
          ) : f.replacedBy ? (
            <StatusMark tone="mid" wrap>
              {f.fileName}: {f.message}
            </StatusMark>
          ) : (
            <StatusMark tone="bad" wrap>
              {f.fileName}: {f.message}
            </StatusMark>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The import area: a drop zone with a file picker, the dates for files that carry none, and the result per file. */
export function AiImportArea({
  ai,
  onUpload,
  onRemove,
  compact = false,
}: {
  ai: AiPerformance | null;
  onUpload: (files: File[], range: { from: string; to: string } | null) => Promise<AiUpload>;
  onRemove: (kind: AiKind) => Promise<{ ok: boolean; message?: string }>;
  compact?: boolean;
}) {
  const inputId = useId();
  const fromId = useId();
  const toId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [results, setResults] = useState<AiFileResult[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [removing, setRemoving] = useState<AiKind | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const imports = AI_KINDS.map((k) => ai?.[k] ?? null).filter((x): x is NonNullable<typeof x> => !!x);
  const range = from && to && from <= to ? { from, to } : null;
  const badRange = !!(from || to) && !range;

  const send = async (list: File[]) => {
    if (!list.length || busy) return;
    if (badRange) {
      setMessage("Give both dates, the first on or before the second, or leave both empty.");
      return;
    }
    setBusy(true);
    setMessage(null);
    const out = await onUpload(list, range);
    setResults(out.files);
    if (!out.ok) setMessage(out.message);
    setBusy(false);
    if (input.current) input.current.value = "";
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setOver(false);
    void send(Array.from(e.dataTransfer.files));
  };
  const target = removing ? ai?.[removing] : null;

  return (
    <Panel title={<><FileUp aria-hidden className="size-3.5 text-ink2" /> Import from Bing</>} note={imports.length ? plural(imports.length, "file") + " imported" : "Nothing imported yet"}>
      <div className={`grid gap-3 px-4 py-3 text-xs ${compact ? "" : "min-[1000px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"}`}>
        <div className="flex min-w-0 flex-col gap-2.5">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={onDrop}
            data-drop-zone
            className={`flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed px-4 py-5 text-center ${over ? "border-acc bg-tint" : "border-line2 bg-sunk"}`}
          >
            {busy ? <Loader2 aria-hidden className="size-5 animate-spin text-ink2 motion-reduce:animate-none" /> : <FileUp aria-hidden className="size-5 text-ink2" />}
            <p className="text-ink">{busy ? "Reading the files…" : "Drop Bing's AI Performance CSV files here"}</p>
            <p className="text-[11px] text-ink2">Citations by day, cited pages and grounding queries, one file each</p>
            <label htmlFor={inputId} className={`rn-btn rn-btn-sm mt-1 ${busy ? "pointer-events-none opacity-60" : "cursor-pointer"}`}>
              Choose files
            </label>
            <input
              ref={input}
              id={inputId}
              type="file"
              multiple
              accept=".csv,.tsv,.txt,text/csv,.xlsx,.xls"
              disabled={busy}
              className="sr-only"
              onChange={(e) => void send(Array.from(e.currentTarget.files ?? []))}
            />
          </div>
          <fieldset className="flex flex-wrap items-end gap-2">
            <legend className="mb-1 text-[11px] text-ink2">Cited pages and grounding queries files carry no dates. The period they cover (optional):</legend>
            <span className="flex flex-col gap-1">
              <label htmlFor={fromId} className="rn-label">From</label>
              <input id={fromId} type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="rn-in w-36" />
            </span>
            <span className="flex flex-col gap-1">
              <label htmlFor={toId} className="rn-label">To</label>
              <input id={toId} type="date" value={to} onChange={(e) => setTo(e.target.value)} className="rn-in w-36" />
            </span>
          </fieldset>
          {badRange && <p className="text-ink2">Give both dates, the first on or before the second.</p>}
          <div aria-live="polite" className="flex flex-col gap-1">
            {message && (
              <StatusMark tone="bad" wrap>
                {message}
              </StatusMark>
            )}
            <FileResults files={results} />
          </div>
        </div>
        <div className="flex min-w-0 flex-col gap-2.5">
          <div>
            <h3 className="font-semibold text-ink">How to export</h3>
            <ol className="mt-1 flex list-decimal flex-col gap-0.5 pl-4 text-ink2">
              {AI_STEPS.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
          </div>
          {imports.length > 0 && (
            <div>
              <h3 className="font-semibold text-ink">Imported</h3>
              <ul className="mt-1 flex flex-col divide-y divide-line rounded-md border border-line">
                {imports.map((imp) => (
                  <li key={imp.kind} className="flex items-center gap-2 px-2.5 py-1.5">
                    <div className="min-w-0 flex-1">
                      <p className="text-ink">{AI_KIND_LABEL[imp.kind]}</p>
                      <p className="truncate text-[11px] text-ink2" title={imp.fileName}>
                        {imp.fileName} · {plural(imp.rowCount, "row")} · {rangeWords(imp.range)} · imported {timeAgo(imp.importedAt)}
                      </p>
                    </div>
                    <button type="button" onClick={() => setRemoving(imp.kind)} aria-label={`Remove the ${AI_KIND_LABEL[imp.kind].toLowerCase()} import`} title="Remove" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
                      <Trash2 aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
      {removing && target && (
        <ConfirmDialog
          title={`Remove the ${AI_KIND_LABEL[removing].toLowerCase()} import?`}
          detail={`${target.fileName} (${plural(target.rowCount, "row")}) goes from this property. Import the file again to bring it back.`}
          confirmLabel="Remove"
          busy={removeBusy}
          onCancel={() => setRemoving(null)}
          onConfirm={async () => {
            setRemoveBusy(true);
            const out = await onRemove(removing);
            setRemoveBusy(false);
            setRemoving(null);
            if (!out.ok) setMessage(out.message ?? "The import couldn't be removed.");
          }}
        />
      )}
    </Panel>
  );
}

export function BingAi({
  ai,
  loading,
  problem,
  onUpload,
  onRemove,
}: {
  ai: AiPerformance | null;
  loading: boolean;
  problem: string | null;
  onUpload: (files: File[], range: { from: string; to: string } | null) => Promise<AiUpload>;
  onRemove: (kind: AiKind) => Promise<{ ok: boolean; message?: string }>;
}) {
  const pages = useMemo(() => citedPages(ai), [ai]);
  const intents = useMemo(() => intentItems(ai), [ai]);
  const queries = useTableSort(ai?.queries?.rows ?? [], QUERY_SORT);
  const overview = ai?.overview?.rows ?? [];
  const has = !!(ai && (ai.overview || ai.pages || ai.queries));
  const peak = Math.max(1, ...pages.map((p) => p.citations));

  const note = (
    <p className="flex items-start gap-2 rounded-lg border border-line bg-panel px-4 py-2.5 text-xs text-ink2">
      <Info aria-hidden className="mt-0.5 size-3.5 shrink-0 text-ink3" />
      <span>{AI_NOTE}</span>
    </p>
  );

  if (loading && !ai) {
    return (
      <div role="status" aria-label="Loading AI Performance" className="flex flex-col gap-3">
        <div className="h-16 animate-pulse rounded-lg bg-raise motion-reduce:animate-none" />
        <div className="h-56 animate-pulse rounded-lg bg-raise motion-reduce:animate-none" />
      </div>
    );
  }

  if (!has) {
    return (
      <>
        <section aria-label="No AI Performance imported" data-ai-empty className="rounded-lg border border-line bg-panel px-5 py-4 text-xs">
          <div className="flex items-start gap-3">
            <span aria-hidden className="mt-0.5 inline-flex shrink-0">
              <BrandIcon name="bing" size={28} showTitle={false} />
            </span>
            <div className="min-w-0">
              <h2 className="text-[13px] font-semibold text-ink">Import your Copilot citations</h2>
              <p className="mt-1 text-ink2">{AI_NOTE}</p>
              {problem && (
                <p className="mt-2">
                  <StatusMark tone="bad" wrap>
                    {problem}
                  </StatusMark>
                </p>
              )}
            </div>
          </div>
        </section>
        <AiImportArea ai={ai} onUpload={onUpload} onRemove={onRemove} />
      </>
    );
  }

  const s = ai!.summary;
  return (
    <>
      {note}
      <Tiles label="AI Performance totals">
        <Tile label="Citations" mark={<BrandIcon name="bing" size={14} showTitle={false} />} value={s.citations === null ? "—" : whole(s.citations)} under={ai!.overview ? rangeWords(ai!.overview.range) : "From the cited pages file"} />
        <Tile label="Cited pages a day" value={s.avgCitedPages === null ? "—" : s.avgCitedPages.toFixed(1)} under="Average, from citations by day" />
        <Tile label="Days covered" value={whole(s.days)} under={ai!.overview ? "Citations by day" : "Import citations by day"} />
        <Tile label="Pages cited" value={whole(s.pages)} under={ai!.pages ? rangeWords(ai!.pages.range) : "Import cited pages"} />
        <Tile label="Grounding queries" value={whole(s.queries)} under={ai!.queries ? `Sampled by Bing · ${rangeWords(ai!.queries.range)}` : "Import grounding queries"} />
      </Tiles>

      {overview.length > 1 ? (
        <div className="flex flex-wrap gap-3">
          <ChartCard id="ai-citations" className="flex-[1_1_320px]" title="Citations per day" note={rangeWords(ai!.overview!.range)}>
            <AreaChart points={chartDays(overview)} series={[{ key: "citations", label: "Citations", color: BING_SERIES.color }]} height={160} />
          </ChartCard>
          <ChartCard id="ai-cited-pages" className="flex-[1_1_320px]" title="Pages cited per day" note={rangeWords(ai!.overview!.range)}>
            <AreaChart points={chartDays(overview)} series={[{ key: "citedPages", label: "Cited pages", color: BING_SERIES.color }]} height={160} />
          </ChartCard>
        </div>
      ) : (
        <p className="text-xs text-ink2">Import the citations-by-day file to see the trend.</p>
      )}

      <div className="flex flex-wrap items-stretch gap-3">
        <Panel title="Cited pages" note={pages.length ? plural(pages.length, "page") : "Not imported"} className="flex-[1_1_420px]" bodyClassName="max-h-[320px] overflow-y-auto">
          {pages.length ? (
            <div className="overflow-x-auto">
              <table className="rn-tbl min-w-[420px]">
                <thead>
                  <tr>
                    <th scope="col">Page</th>
                    <th scope="col" className="w-[38%]">
                      Citations
                    </th>
                    <th scope="col" className="text-right">Share</th>
                  </tr>
                </thead>
                <tbody>
                  {pages.map((p) => (
                    <tr key={p.page}>
                      <td className="max-w-[240px]">
                        <a href={p.page} target="_blank" rel="noreferrer" title={p.page} className="flex max-w-full items-center gap-1.5 text-ink hover:text-acc-ink">
                          <SiteIcon site={p.page} size={14} untrusted />
                          <span className="truncate">{pagePath(p.page)}</span>
                        </a>
                      </td>
                      <td>
                        <span className="flex items-center gap-2">
                          <span aria-hidden className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-sm bg-sunk">
                            <span className="block h-full rounded-sm" style={{ width: `${Math.max(2, (p.citations / peak) * 100)}%`, backgroundColor: BING_SERIES.color }} />
                          </span>
                          <span className="w-12 shrink-0 text-right tabular-nums">{whole(p.citations)}</span>
                        </span>
                      </td>
                      <td className="text-right tabular-nums text-ink2">{percent(p.share, 1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="px-4 py-8 text-center text-xs text-ink2">Import the cited pages file to see which pages Copilot cites.</p>
          )}
        </Panel>
        <ChartCard id="ai-intents" className="flex-[1_1_320px]" title="Citations by intent" note={ai!.queries ? "From the grounding queries file" : "Import grounding queries"}>
          {intents.length ? <Waffle items={intents} label="Citations by search intent" unit="citations" size={150} /> : <p className="py-6 text-center text-xs text-ink2">No intents to show.</p>}
        </ChartCard>
      </div>

      <Panel title="Grounding queries" note={ai!.queries ? `${plural(ai!.queries.rows.length, "query", "queries")}, sampled by Bing` : "Not imported"} bodyClassName="max-h-[360px] overflow-y-auto">
        {ai!.queries ? (
          <div className="overflow-x-auto">
            <table className="rn-tbl min-w-[620px]">
              <thead>
                <tr>
                  <SortableTh sort={queries} col="query">Grounding query</SortableTh>
                  <SortableTh sort={queries} col="intent">Intent</SortableTh>
                  <SortableTh sort={queries} col="topic">Topic</SortableTh>
                  <SortableTh sort={queries} col="citations" align="right" className="text-right">Citations</SortableTh>
                  <SortableTh sort={queries} col="share" align="right" className="text-right" title="Your share of every citation shown for the query, across all sites">Citation share</SortableTh>
                </tr>
              </thead>
              <tbody>
                {queries.rows.map((q) => (
                  <tr key={q.query}>
                    <td className="min-w-[200px]">
                      <SiteText untrusted>{q.query}</SiteText>
                    </td>
                    <td className="text-ink2">{q.intent || "—"}</td>
                    <td className="text-ink2">{q.topic || "—"}</td>
                    <td className="text-right tabular-nums">{whole(q.citations)}</td>
                    <td className="text-right tabular-nums">{q.share === null ? "—" : percent(q.share, 1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="px-4 py-8 text-center text-xs text-ink2">Import the grounding queries file to see the searches behind the citations.</p>
        )}
      </Panel>

      <AiImportArea ai={ai} onUpload={onUpload} onRemove={onRemove} />
    </>
  );
}
