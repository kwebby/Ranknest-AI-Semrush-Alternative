"use client";

import { useEffect, useState } from "react";
import { ArrowRight, ExternalLink, LoaderCircle } from "lucide-react";
import { RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import { promptId, promptPick, useOwnMentions } from "@/components/aivis/PromptsTable";
import { Panel, dateOf, linkCls, pickCls, rowOn, tight } from "@/components/aivis/track/ui";
import { useProperty } from "@/components/providers/PropertyProvider";
import { ExportMenu } from "@/components/ui/ExportMenu";
import { Pager } from "@/components/ui/Pager";
import { SortableTh } from "@/components/ui/SortableTh";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { MENTION_CSV_HEADERS, mentionCsvRow, originsOfRow } from "@/lib/geo/mentions/csv";
import { ORIGIN_LABEL } from "@/lib/geo/mentions/types";
import type { MergedPrompt } from "@/lib/geo/visibility/mentions";
import { PLATFORM_LABEL } from "@/lib/geo/visibility/types";
import { FoundSplit, foundSplit } from "./FoundSplit";
import { PlatformLabel, type Picking } from "./parts";

/**
 * What the user's own keyword checks and searches found, on the Mentions tab's report tabs. Those tabs
 * show the AI mentions database's report; a keyword whose check cites the site is a mention too (whether
 * or not the answer names the brand), saved here as it is found, so it shows beside the report:
 *
 *  - CheckFindsLine: under the report's numbers, how many more the checks found, cited and named.
 *  - CheckCitedKeywords: under the report's "Keywords where … is cited", the keywords the checks still find
 *    citing the site (lib/geo/visibility/findings.ts, `cited=own`), paged and sorted on the server.
 *
 * Free: they only read what is saved. Questions, pages and excerpts came from AI answers: `untrusted`.
 */

type Family = "all" | "google" | "chatgpt";

const n = (v: number) => v.toLocaleString("en-US");

/** "N more found by your keyword checks and searches: X cited, Y named" under the report's numbers. */
export function CheckFindsLine({ domain, family, onOpen }: { domain: string; family: Family; onOpen: () => void }) {
  const own = useOwnMentions(domain, family);
  const split = foundSplit(own.counts);
  if (!split.total) return null;
  return (
    <section aria-label="Found by your keyword checks and searches" className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-line bg-panel px-4 py-2 text-xs">
      <span className="text-ink">
        <b className="tabular-nums">{n(split.total)}</b> {own.counts?.database ? "more" : `mention${split.total === 1 ? "" : "s"}`} found by your keyword checks and searches
      </span>
      <FoundSplit {...split} className="text-ink2" />
      <button type="button" onClick={onOpen} className={`ml-auto inline-flex cursor-pointer items-center gap-1 ${linkCls}`}>
        See them in Prompts <ArrowRight aria-hidden className="size-3.5" />
      </button>
    </section>
  );
}

const pagePath = (url: string) => (url ? url.replace(/^https?:\/\/[^/]+/, "") || "/" : "");
const COLS = ["prompt", "platform", "position", "page", "last"];
const FIRST_ASC = new Set(["prompt", "platform", "position", "page"]);
const checkedOn = (p: MergedPrompt) => (p.checkPlatforms.length ? `Checked on ${p.checkPlatforms.map((x) => PLATFORM_LABEL[x] ?? x).join(", ")}` : undefined);

/**
 * The keywords the checks and searches still find citing the site, under the report's own. Nothing shows
 * when there are none. `onCount` hears how many there are (null while loading), so the report's empty
 * state can say the database had none instead of "none at all".
 */
export function CheckCitedKeywords({
  domain,
  family,
  brand,
  version,
  picked,
  onPick,
  onCount,
}: {
  domain: string;
  family: Family;
  brand: string;
  /** Changes when a new report is loaded or rows were fetched: read again. */
  version: string;
  onCount?: (count: number | null) => void;
} & Picking) {
  const { selected, loading: propertyLoading } = useProperty();
  const property = selected?.siteUrl ?? "";
  const [sort, setSort] = useState<{ key: string | null; dir: "asc" | "desc" }>({ key: "last", dir: "desc" });
  const [page, setPage] = useState(0);
  const [data, setData] = useState<{ rows: MergedPrompt[]; pages: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const url = (path: string, extra: Record<string, string | number | undefined>) => {
    const sp = new URLSearchParams({ target: domain, cited: "own" });
    if (property) sp.set("property", property);
    if (family !== "all") sp.set("family", family);
    for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== "") sp.set(k, String(v));
    return `/api/geo/ai-visibility/track/mentions${path}?${sp}`;
  };
  const order = { sort: sort.key ?? undefined, dir: sort.dir };

  useEffect(() => setPage(0), [sort, family, domain]);
  useEffect(() => {
    if (propertyLoading || !domain) return;
    let live = true;
    fetch(url("", { ...order, page: page + 1, size: 50 }), { cache: "no-store" })
      .then(async (res) => {
        const json = (await res.json().catch(() => ({}))) as { rows?: MergedPrompt[]; pages?: number; total?: number; message?: string };
        if (!live) return;
        if (!res.ok) {
          setError(json.message ?? "Your checks' cited keywords could not be loaded.");
          return;
        }
        setError(null);
        setData({ rows: json.rows ?? [], pages: json.pages ?? 1, total: json.total ?? 0 });
      })
      .catch(() => live && setError("Could not reach the app's server."));
    return () => {
      live = false;
    };
  }, [domain, family, property, propertyLoading, sort, page, version]); // eslint-disable-line react-hooks/exhaustive-deps

  const total = data?.total ?? null;
  useEffect(() => onCount?.(total), [total, onCount]);

  if (error)
    return (
      <p className="rounded-lg border border-bad bg-panel px-4 py-2 text-xs text-danger" role="alert">
        {error}
      </p>
    );
  if (!data)
    return (
      <p className="flex items-center gap-1.5 px-1 text-xs text-ink2" role="status">
        <LoaderCircle aria-hidden className="size-3.5 motion-safe:animate-spin" /> Looking for keywords your checks found you cited in…
      </p>
    );
  if (!data.total) return null;

  const sorter = {
    key: sort.key,
    dir: sort.dir,
    can: (k: string) => COLS.includes(k),
    toggle: (k: string) => setSort((s) => (s.key === k ? { key: k, dir: s.dir === "asc" ? "desc" : "asc" } : { key: k, dir: FIRST_ASC.has(k) ? "asc" : "desc" })),
  };
  const readAll = async () => {
    const res = await fetch(url("/export", { ...order, format: "json", limit: 10_000 }), { cache: "no-store" });
    const json = (await res.json().catch(() => ({}))) as { rows?: MergedPrompt[]; message?: string };
    if (!res.ok) throw new Error(json.message ?? "The rows could not be loaded.");
    return { headers: MENTION_CSV_HEADERS, rows: (json.rows ?? []).map(mentionCsvRow) };
  };

  return (
    <Panel
      title={`Cited in your keyword checks and searches (${n(data.total)})`}
      action={
        <>
          <span className="text-[11px] text-ink2">your pages are a source, whether or not the answer names you</span>
          <ExportMenu
            name="ai-visibility-cited-by-checks"
            csvHref={url("/export", { ...order, format: "csv" })}
            sheetsLabel={data.total > 10_000 ? "Google Sheets (first 10,000 rows)" : undefined}
            getData={readAll}
          />
        </>
      }
    >
      <div className="overflow-x-auto">
        <table className={`rn-tbl min-w-[760px] ${tight}`}>
          <thead>
            <tr>
              <SortableTh sort={sorter} col="prompt">Keyword / prompt</SortableTh>
              <SortableTh sort={sorter} col="platform">Platform</SortableTh>
              <SortableTh sort={sorter} col="position" align="right" className="text-right">Position</SortableTh>
              <SortableTh sort={sorter} col="page">Cited page</SortableTh>
              <SortableTh sort={sorter} col="last">Last seen</SortableTh>
              <RowActionsHeader />
            </tr>
          </thead>
          <tbody>
            {data.rows.map((p, i) => {
              const id = promptId(p);
              const on = picked === id;
              const pick = promptPick(p, brand);
              return (
                <tr key={`${i}:${id}`} className={`group ${on ? rowOn : ""}`}>
                  <td className="min-w-[200px] py-1.5!">
                    <button type="button" aria-pressed={on} onClick={() => onPick(pick)} className={`font-medium ${pickCls}`}>
                      <SiteText untrusted>{p.question}</SiteText>
                    </button>
                    {/* Where it was found, under the question: the column would push the table past the panel. */}
                    <span className="mt-1 flex flex-wrap items-start gap-1">
                      {originsOfRow(p).map((origin) => (
                        <span key={origin} className={`rn-tag ${origin === "database" ? "" : "border-acc text-ink"}`}>
                          {ORIGIN_LABEL[origin]}
                        </span>
                      ))}
                    </span>
                  </td>
                  <td title={checkedOn(p)}>
                    <PlatformLabel label={p.platform} />
                  </td>
                  <td className="text-right font-medium tabular-nums">{p.position != null ? `#${p.position}` : "—"}</td>
                  <td className="max-w-[200px]">
                    {p.citedUrl ? (
                      <a href={p.citedUrl} target="_blank" rel="noopener noreferrer" title={p.citedUrl} className={`inline-flex max-w-full items-center gap-1.5 align-middle ${linkCls}`}>
                        <SiteIcon site={p.citedUrl} size={14} untrusted />
                        <span className="truncate">{pagePath(p.citedUrl)}</span>
                        <ExternalLink aria-hidden className="size-3 shrink-0" />
                      </a>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="whitespace-nowrap tabular-nums">{p.lastSeen ? dateOf(p.lastSeen) : "—"}</td>
                  <RowActionsCell item={() => pick.item} />
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {data.pages > 1 && (
        <div className="px-4 pb-4">
          <Pager page={page} pageCount={data.pages} onChange={setPage} />
        </div>
      )}
    </Panel>
  );
}
