"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Anchor, ChevronDown, Columns3, Grid3x3, ListPlus, PenLine, Scale, ScanSearch, Search, Table2, TriangleAlert } from "lucide-react";
import { useProperty } from "@/components/providers/PropertyProvider";
import { Empty, Panel, PlatformIcon, PlatformName, btnGhost, btnPrimary, fmt, linkCls, pickCls, plural, rowOn, tight } from "@/components/aivis/track/ui";
import { useViewParam } from "@/components/dashboard/useViewParam";
import { Facts, InspectorHead, InspectorSection, useTopOnChange, useWide } from "@/components/reports/kit";
import { LlmPromptButton } from "@/components/ui/LlmPromptButton";
import { Pager } from "@/components/ui/Pager";
import { SortableTh } from "@/components/ui/SortableTh";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Site } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { buildGroundingFixPrompt } from "@/lib/llm-prompt/grounding";
import { writePrompt } from "@/lib/geo/grounding/write";
import { GROUNDING_HELP, GROUNDING_LABEL, GROUNDING_STATES, type GroundingRow, type GroundingState, type PlatformGrounding } from "@/lib/geo/grounding/types";
import { PLATFORM_LABEL, PLATFORM_SHORT, isPlatform, type VisPlatform } from "@/lib/geo/visibility/types";
import { hrefOf } from "@/lib/geo/grounding/url";
import { FanoutPage } from "./FanoutPage";
import { GroundingBoard, GroundingMatrix } from "./grounding/GroundingViews";
import { GroundingDrawer } from "./grounding/GroundingDrawer";
import { GroundingNav, STATE_TONE, StateBadge, compareHref, groundingFetch, openInChat, shortDate, stateHelp } from "./grounding/ui";
import { keepsTogether, matrixOf } from "./grounding/views";
import { Loading, OwnPage, PageRef, Problem, SearchText } from "./ui";
import { useVisit } from "./useVisit";

/**
 * GEO → Query Fan-Out → Grounding: for every keyword on every AI platform, which pages the AI read
 * (the pool — ChatGPT reports it), which it cited, and where the user's site stands. The summary
 * per platform counts each state and filters the table; the table is the server's (50,000 keywords ×
 * 6 platforms do not go to the browser), sorted and paged there; a row opens its detail. The Matrix
 * and Board views come above the same table.
 *
 * The page follows the sidebar's property picker (the only property selector).
 *
 * SPENDING: this page only reads, so nothing here buys anything. "Write" hands a prompt to AI chat,
 * which answers it at once, so only the Write buttons call `write`.
 */

interface RowsResponse {
  property: string | null;
  scope: string;
  target: string;
  hasSet: boolean;
  checks: number;
  answers: number;
  chatgptPool: boolean;
  summary: PlatformGrounding[];
  totalAll: number;
  fixable: number;
  kbPages: number;
  rows: GroundingRow[];
  page: number;
  pages: number;
  total: number;
}

interface FixesResponse {
  target: string;
  property: string | null;
  fixes: GroundingRow[];
  total: number;
  bestPages: Record<string, string | null>;
}

const STATE_FILTERS: { key: string; label: string }[] = [
  { key: "", label: "All" },
  { key: "fixable", label: "To fix" },
  ...GROUNDING_STATES.map((s) => ({ key: s, label: GROUNDING_LABEL[s] })),
];

const SORTS: Record<string, "asc" | "desc"> = { keyword: "asc", platform: "asc", state: "desc", impressions: "desc", cited: "desc", pool: "desc", at: "desc" };

const LAYOUTS = ["table", "matrix", "board"] as const;
type Layout = (typeof LAYOUTS)[number];
const VIEWS: PageView<Layout>[] = [
  { value: "table", label: "Table", icon: Table2 },
  { value: "matrix", label: "Matrix", icon: Grid3x3 },
  { value: "board", label: "Board", icon: Columns3 },
];

const isFixable = (r: GroundingRow) => r.state === "retrieved" || r.state === "not_retrieved";

/** Everything on the page that's about one property. */
interface Held {
  data: RowsResponse | null;
  loading: boolean;
  error: string | null;
  /** The row itself: one picked on the board may not be on this page of the table. */
  chosen: GroundingRow | null;
  open: string | null;
  tooLong: "table" | "details" | null;
}
const START: Held = { data: null, loading: true, error: null, chosen: null, open: null, tooLong: null };

export function GroundingPage() {
  const router = useRouter();
  const params = useSearchParams();
  const { selected, loading: propertyLoading } = useProperty();
  const property = selected?.siteUrl ?? "";
  const [layout, setLayout] = useViewParam(LAYOUTS, "table");
  useTopOnChange(layout);
  const wide = useWide();
  const [platform, setPlatform] = useState<VisPlatform | "">(() => {
    const p = params.get("platform") ?? "";
    return isPlatform(p) ? p : "";
  });
  const [state, setState] = useState(params.get("state") ?? "");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<{ key: string | null; dir: "asc" | "desc" }>({ key: null, dir: "desc" });
  const [page, setPage] = useState(0);
  // Cleared as soon as the property changes: one site's rows, and their fixes, can't be used under another.
  const { state: held, update } = useVisit(property, START);
  const { data, loading, error, chosen, open, tooLong } = held;
  const setChosen = useCallback((next: GroundingRow | null) => update({ chosen: next }), [update]);
  const setOpen = useCallback((next: string | null) => update({ open: next }), [update]);
  const setTooLong = (next: Held["tooLong"]) => update({ tooLong: next });
  const [reloadTick, setReloadTick] = useState(0);

  const qs = useMemo(() => (property ? `property=${encodeURIComponent(property)}` : ""), [property]);

  useEffect(() => setPage(0), [platform, state, search, sort, property]);
  useEffect(() => {
    if (propertyLoading) return;
    let live = true;
    update({ loading: true });
    const sp = new URLSearchParams(qs);
    if (platform) sp.set("platform", platform);
    if (state) sp.set("state", state);
    if (search.trim()) sp.set("search", search.trim());
    if (sort.key) {
      sp.set("sort", sort.key);
      sp.set("dir", sort.dir);
    }
    sp.set("page", String(page + 1));
    sp.set("size", "100");
    const timer = setTimeout(() => {
      groundingFetch<RowsResponse>(`/api/geo/query-fan-out/grounding?${sp}`)
        .then((json) => {
          if (live) update({ data: json, error: null, loading: false });
        })
        .catch((err) => live && update({ error: (err as Error).message, loading: false }));
    }, 150);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [update, qs, platform, state, search, sort, page, propertyLoading, reloadTick]);

  const sorter = {
    key: sort.key,
    dir: sort.dir,
    can: (k: string) => k in SORTS,
    toggle: (k: string) => setSort((s) => (s.key === k ? { key: k, dir: s.dir === "asc" ? "desc" : "asc" } : { key: k, dir: SORTS[k] ?? "desc" })),
  };

  const closeDrawer = useCallback(() => setOpen(null), [setOpen]);

  const matrix = useMemo(
    () =>
      data
        ? matrixOf(data.rows, { all: data.total === data.totalAll, grouped: keepsTogether(sort.key), more: { before: data.page > 1, after: data.page < data.pages } })
        : [],
    [data, sort.key],
  );

  const write = (r: GroundingRow, from: "table" | "details") => {
    const prompt = writePrompt({ keyword: r.keyword, platform: r.platform, state: r.state, url: r.yourUrl, citedInstead: r.citedInstead });
    setTooLong(prompt && openInChat(prompt, router.push) ? null : from);
  };

  const buildPrompt = async () => {
    const json = await groundingFetch<FixesResponse>(`/api/geo/query-fan-out/grounding?${qs}&view=fixes`);
    if (!json.fixes.length) return null;
    return buildGroundingFixPrompt({
      target: json.target,
      property: json.property,
      builtAt: new Date().toISOString(),
      fixes: json.fixes.map((f) => ({ key: f.key, keyword: f.keyword, platform: PLATFORM_LABEL[f.platform], state: f.state as "retrieved" | "not_retrieved", yourUrl: f.yourUrl, impressions: f.impressions, citedInstead: f.citedInstead })),
      bestPages: json.bestPages,
    });
  };

  if (!propertyLoading && !property) {
    return (
      <FanoutPage ownNotice>
        <Head />
        <Empty icon={<Anchor />} title="Pick a property first">
          Grounding shows where your site stands in AI answers. Choose your site with the property picker at the top.
        </Empty>
      </FanoutPage>
    );
  }

  const empty = data && data.totalAll === 0;
  const oldChatgpt = data && !empty && !data.chatgptPool && data.summary.some((s) => s.platform === "chatgpt");
  const ready = !!data && !empty;
  const row = ready ? (chosen ?? (wide ? data.rows[0] : undefined)) : undefined;
  const platforms = data?.summary.map((s) => s.platform) ?? [];
  const pick = (r: GroundingRow) => {
    setChosen(r);
    if (tooLong === "details") setTooLong(null);
  };
  const clear = () => {
    setState("");
    setPlatform("");
    setSearch("");
  };

  return (
    <>
      {ready && <PageTools views={VIEWS} view={layout} onView={setLayout} ask={`For which keywords did AI read ${data.target || "my site"}'s pages but cite others, and what should I fix first?`} />}
      <FanoutPage
        ownNotice
        meta={ready ? `${plural(data.totalAll, "answer")} on ${plural(platforms.length, "platform")}` : undefined}
        inspectorLabel="Selected answer"
        inspector={
          row ? (
            <RowDetails
              row={row}
              tooLong={tooLong === "details"}
              onOpen={() => {
                setChosen(row);
                setOpen(row.id);
              }}
              onWrite={() => write(row, "details")}
              onClose={wide ? undefined : () => setChosen(null)}
            />
          ) : null
        }
      >
        <Head />

        {error && <Problem onRetry={() => setReloadTick((t) => t + 1)}>{error}</Problem>}

        {!data && loading && <Loading>Loading…</Loading>}

        {empty && (
          <Empty icon={<Anchor />} title="No AI answers to ground yet">
            <p>
              Grounding reads the answers your keyword checks bring back. Run AI Visibility on <strong>ChatGPT</strong>: it is the platform that says which pages it read, so it shows whether your page was read and not cited, or never found.
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <Link href="/geo/ai-visibility/keywords" className={btnPrimary}>
                <ListPlus aria-hidden /> Choose keywords to check
              </Link>
              <Link href="/geo/query-fan-out" className={btnGhost}>
                Get fan-out for one keyword
              </Link>
            </div>
          </Empty>
        )}

        {ready && (
          <>
            {oldChatgpt && (
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line bg-panel px-4 py-2 text-xs text-ink">
                <TriangleAlert aria-hidden className="size-3.5 shrink-0 text-mid" />
                <span className="min-w-0 flex-[1_1_24rem]">
                  Your ChatGPT checks were made before this version kept the pages ChatGPT reads, so they show as Not known. Re-check them on ChatGPT to see which were read and not cited.
                </span>
                <Link href="/geo/ai-visibility/keywords" className={linkCls}>
                  Re-check on ChatGPT
                </Link>
              </p>
            )}

            {layout === "table" && (
              <Summary
                summary={data.summary}
                platform={platform}
                state={state}
                onPick={(p, s) => {
                  setPlatform(p);
                  setState(s);
                }}
              />
            )}

            <Panel
              title={
                <>
                  Every keyword on every platform{" "}
                  <span className="font-normal text-ink2" aria-live="polite">
                    {fmt(data.total)} of {fmt(data.totalAll)}
                  </span>
                </>
              }
              action={
                <>
                  <label className="relative">
                    <span className="sr-only">Search keywords or cited sites</span>
                    <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink3" />
                    <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Keyword or site" className="rn-in w-44 pl-8" />
                  </label>
                  <LlmPromptButton
                    build={buildPrompt}
                    siteUrl={property}
                    disabled={!data.fixable}
                    disabledReason={data.fixable ? undefined : "Nothing to fix"}
                    hint="“Make these pages citable”: every keyword where AI read your page and cited others, or never found it — as a Markdown prompt for ChatGPT, Claude or a writer"
                  />
                </>
              }
            >
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-line px-4 py-2">
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Which states to show">
                  {STATE_FILTERS.map((s) => (
                    <button key={s.key || "all"} type="button" aria-pressed={state === s.key} onClick={() => setState(s.key)} className="rn-chip">
                      {s.label}
                      {s.key === "fixable" && data.fixable > 0 && <span className="tabular-nums">{fmt(data.fixable)}</span>}
                    </button>
                  ))}
                </div>
                <label className="flex items-center gap-2 text-xs text-ink2">
                  Platform
                  <select value={platform} onChange={(e) => setPlatform(isPlatform(e.target.value) ? e.target.value : "")} className="rn-in w-44">
                    <option value="">All</option>
                    {data.summary.map((s) => (
                      <option key={s.platform} value={s.platform}>
                        {PLATFORM_LABEL[s.platform]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {tooLong === "table" && (
                <p role="alert" className="border-b border-line px-4 py-2 text-xs font-medium text-danger">
                  {TOO_LONG}
                </p>
              )}
              {layout === "matrix" && data.rows.length > 0 && <GroundingMatrix rows={matrix} platforms={platforms} picked={row?.id ?? null} onPick={pick} />}
              {layout === "board" && data.rows.length > 0 && <GroundingBoard qs={qs} platform={platform} state={state} search={search.trim()} version={reloadTick} picked={row?.id ?? null} onPick={pick} />}
              <div className={`overflow-x-auto transition-opacity motion-reduce:transition-none ${loading ? "opacity-60" : ""}`} aria-busy={loading}>
                <table className={`rn-tbl table-fixed ${tight}`} style={{ minWidth: 876 }}>
                  <caption className="sr-only">Each keyword on each AI platform: cited, read and not cited, not retrieved, or not known; your page and the pages cited instead</caption>
                  <thead>
                    <tr>
                      <SortableTh sort={sorter} col="keyword">
                        Keyword
                      </SortableTh>
                      <SortableTh sort={sorter} col="platform" className="w-[106px]">
                        Platform
                      </SortableTh>
                      <SortableTh sort={sorter} col="state" className="w-[124px]">
                        Where you stand
                      </SortableTh>
                      <th scope="col" className="w-[124px]">
                        Your page
                      </th>
                      <SortableTh sort={sorter} col="cited" className="w-[152px]">
                        Cited instead
                      </SortableTh>
                      <SortableTh sort={sorter} col="impressions" align="right" className="w-[70px] text-right">
                        Impr.
                      </SortableTh>
                      <SortableTh sort={sorter} col="pool" align="right" className="w-[62px] text-right">
                        Read
                      </SortableTh>
                      <th scope="col" className="w-[112px]">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {!data.rows.length ? (
                      <tr>
                        <td colSpan={8} className="py-10! text-center text-ink2">
                          Nothing matches.{" "}
                          <button type="button" onClick={clear} className={`cursor-pointer ${linkCls}`}>
                            Show everything
                          </button>
                        </td>
                      </tr>
                    ) : (
                      data.rows.map((r) => (
                        <TableRow
                          key={r.id}
                          row={r}
                          on={row?.id === r.id}
                          onOpen={() => {
                            pick(r);
                            setOpen(r.id);
                          }}
                          onWrite={() => write(r, "table")}
                        />
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              <div className="px-4 pb-4 empty:hidden">
                <Pager page={page} pageCount={data.pages} onChange={setPage} />
              </div>
            </Panel>
          </>
        )}
      </FanoutPage>

      {open && <GroundingDrawer id={open} qs={qs} onClose={closeDrawer} />}
    </>
  );
}

const TOO_LONG = "That prompt is too long to hand to AI chat. Use the LLM prompt export instead.";

/** The two Grounding pages, and what each state means. */
function Head() {
  const [legend, setLegend] = useState(false);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <GroundingNav />
        <button type="button" aria-expanded={legend} aria-controls="grounding-legend" onClick={() => setLegend((v) => !v)} className="rn-btn rn-btn-quiet">
          What the four states mean <ChevronDown aria-hidden className={`transition-transform motion-reduce:transition-none ${legend ? "rotate-180" : ""}`} />
        </button>
      </div>
      {legend && (
        <dl id="grounding-legend" className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,360px),1fr))] gap-x-5 gap-y-3 rounded-lg border border-line bg-panel px-4 py-3 text-xs">
          {GROUNDING_STATES.map((s) => (
            <div key={s} className="flex items-start gap-3">
              <dt className="w-36 shrink-0 font-medium text-ink">
                <StatusMark wrap tone={STATE_TONE[s]}>
                  {GROUNDING_LABEL[s]}
                </StatusMark>
              </dt>
              <dd className="leading-[18px] text-ink2">{GROUNDING_HELP[s]}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}

function TableRow({ row: r, on, onOpen, onWrite }: { row: GroundingRow; on: boolean; onOpen: () => void; onWrite: () => void }) {
  const others = r.cited - (r.state === "cited" ? 1 : 0);
  return (
    <tr className={on ? rowOn : undefined}>
      <td>
        <button type="button" aria-haspopup="dialog" onClick={onOpen} className={`${pickCls} font-medium`}>
          <SearchText>{r.keyword}</SearchText>
          <span className="sr-only"> on {PLATFORM_LABEL[r.platform]}: open details</span>
        </button>
        {r.source === "answer" && (
          <span className="mt-0.5 block">
            <span className="rn-tag" title="This answer was fetched on the Queries tab">
              Fetched
            </span>
          </span>
        )}
      </td>
      <td>
        <PlatformName platform={r.platform} short={PLATFORM_SHORT[r.platform]} />
      </td>
      <td>
        <StateBadge state={r.state} why={r.why} position={r.position} />
      </td>
      <td>
        {r.yourUrl ? (
          <OwnPage url={r.yourUrl} />
        ) : (
          <span className="text-ink3">—</span>
        )}
      </td>
      <td>
        {r.citedInstead.length ? (
          <span className="flex min-w-0 flex-col gap-1 py-0.5" title={r.citedInstead.map((c) => `#${c.p} ${c.d}`).join(", ")}>
            {r.citedInstead.slice(0, 3).map((c) => (
              <Site key={`${c.p} ${c.d}`} site={c.d} size={14} />
            ))}
            {others > 3 && <span className="text-[11px] text-ink2">+{fmt(others - 3)} more</span>}
          </span>
        ) : (
          <span className="text-ink3">—</span>
        )}
      </td>
      <td className="text-right tabular-nums">{fmt(r.impressions)}</td>
      <td className="text-right tabular-nums" title={r.pool == null ? "Not reported by this platform" : `${r.pool} pages read`}>
        {r.pool == null ? <span className="text-ink3">—</span> : fmt(r.pool)}
      </td>
      <td>
        <span className="flex flex-col items-start">
          {isFixable(r) && (
            <button type="button" onClick={onWrite} title="Hand this fix to AI chat" className="rn-btn rn-btn-quiet rn-btn-sm px-2!">
              <PenLine aria-hidden /> Write
            </button>
          )}
          <Link href={compareHref(r.keyword)} title="Read the cited pages next to yours" className="rn-btn rn-btn-quiet rn-btn-sm px-2!">
            <Scale aria-hidden /> Compare
          </Link>
        </span>
      </td>
    </tr>
  );
}

// The longest label goes in the wider column.
const SUMMARY_STATES: { state: GroundingState; key: keyof Pick<PlatformGrounding, "cited" | "retrieved" | "notRetrieved" | "unknown"> }[] = [
  { state: "retrieved", key: "retrieved" },
  { state: "cited", key: "cited" },
  { state: "not_retrieved", key: "notRetrieved" },
  { state: "unknown", key: "unknown" },
];

/** One card per platform; each count filters the table to that platform and state. */
function Summary({ summary, platform, state, onPick }: { summary: PlatformGrounding[]; platform: string; state: string; onPick: (p: VisPlatform | "", s: string) => void }) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,275px),1fr))] gap-2.5" aria-label="Where you stand, per platform">
      {summary.map((s) => (
        <li key={s.platform} className={`flex flex-col gap-2 rounded-lg border bg-panel px-3 pt-2 pb-2.5 text-xs ${platform === s.platform ? "border-acc" : "border-line"}`}>
          <div className="flex items-center justify-between gap-2">
            <button type="button" aria-pressed={platform === s.platform && !state} onClick={() => onPick(s.platform, "")} className={`inline-flex min-h-6 items-center gap-1.5 font-medium ${pickCls}`}>
              <PlatformIcon platform={s.platform} />
              {PLATFORM_LABEL[s.platform]}
            </button>
            <span className="text-[11px] text-ink2">{plural(s.total, "keyword")}</span>
          </div>
          <div className="grid grid-cols-[minmax(0,1.42fr)_minmax(0,1fr)] gap-1">
            {SUMMARY_STATES.map(({ state: st, key }) => {
              const n = s[key];
              const active = platform === s.platform && state === st;
              return (
                <button
                  key={st}
                  type="button"
                  disabled={!n}
                  aria-pressed={active}
                  title={GROUNDING_LABEL[st]}
                  onClick={() => onPick(s.platform, st)}
                  className={`flex h-[26px] min-w-0 cursor-pointer items-center justify-between gap-1 rounded-md border px-1 text-[11px] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc disabled:cursor-default disabled:opacity-60 ${
                    active ? "border-acc bg-tint text-ink" : "border-transparent bg-raise text-ink2 enabled:hover:border-line2 enabled:hover:text-ink"
                  }`}
                >
                  <StatusMark tone={STATE_TONE[st]}>{GROUNDING_LABEL[st]}</StatusMark>
                  <span className="font-semibold text-ink tabular-nums">{fmt(n)}</span>
                </button>
              );
            })}
          </div>
          {s.platform !== "chatgpt" && <p className="text-[11px] leading-4 text-ink2">{"Doesn't say which pages it read: only cited or not known."}</p>}
        </li>
      ))}
    </ul>
  );
}

/* ───────────────────────────── what's selected ───────────────────────────── */

function RowDetails({ row: r, tooLong, onOpen, onWrite, onClose }: { row: GroundingRow; tooLong: boolean; onOpen: () => void; onWrite: () => void; onClose?: () => void }) {
  // The row keeps the first few sites, and where you are. The details have every page.
  const cited = [
    ...r.citedInstead.map((c) => ({ place: c.p, url: c.u, domain: c.d, you: false })),
    ...(r.state === "cited" && r.position != null ? [{ place: r.position, url: r.yourUrl ?? "", domain: "", you: true }] : []),
  ].sort((a, b) => a.place - b.place);
  return (
    <>
      <InspectorHead kind={<PlatformName platform={r.platform} />} onClose={onClose}>
        <SearchText>{r.keyword}</SearchText>
      </InspectorHead>
      <InspectorSection title="Where you stand">
        <StateBadge state={r.state} why={r.why} position={r.position} />
        <p className="leading-[18px] text-ink2">{stateHelp(r.state, r.why)}</p>
        <Facts
          rows={[
            ["Impressions", fmt(r.impressions)],
            ["Pages read", r.pool == null ? "Not known" : fmt(r.pool)],
            ["From", r.source === "answer" ? "Queries tab" : "AI Visibility check"],
            ["Date", shortDate(r.at)],
          ]}
        />
      </InspectorSection>
      <InspectorSection title="Actions">
        <button type="button" onClick={onOpen} className="rn-btn rn-btn-pri w-full">
          <ScanSearch aria-hidden /> Open details
        </button>
        {isFixable(r) && (
          <button type="button" onClick={onWrite} className="rn-btn w-full">
            <PenLine aria-hidden /> Write the fix in AI chat
          </button>
        )}
        <Link href={compareHref(r.keyword)} className="rn-btn w-full">
          <Scale aria-hidden /> Compare with the cited pages
        </Link>
        {tooLong && (
          <p role="alert" className="font-medium text-danger">
            {TOO_LONG}
          </p>
        )}
      </InspectorSection>
      {r.yourUrl && (
        <InspectorSection title="Your page">
          <PageRef url={r.yourUrl} />
        </InspectorSection>
      )}
      <InspectorSection title="Sites it cited">
        {cited.length ? (
          <ol className="flex flex-col gap-2">
            {cited.map((c) => (
              <li key={`${c.place} ${c.domain}`} className={`flex items-start gap-2 rounded-md px-2.5 py-2 ${c.you ? "bg-tint" : "bg-raise"}`}>
                <span className="shrink-0 font-semibold text-acc-ink tabular-nums">#{c.place}</span>
                {c.you && !c.url ? <span>Your site</span> : <PageRef url={c.url} domain={c.domain} />}
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-ink2">The answer cited no page.</p>
        )}
        {r.cited > cited.length && <p className="text-[11px] text-ink2">And {plural(r.cited - cited.length, "more site")}. Open the details for every page.</p>}
      </InspectorSection>
    </>
  );
}
