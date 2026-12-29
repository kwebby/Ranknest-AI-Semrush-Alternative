"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  FileSearch,
  FileSpreadsheet,
  Images,
  LoaderCircle,
  MessageSquare,
  MonitorPlay,
  RotateCw,
  Search,
  SearchX,
  TriangleAlert,
  Workflow,
  X,
  type LucideIcon,
} from "lucide-react";
import { useNarrow } from "@/components/dashboard/useNarrow";
import { useViewParam } from "@/components/dashboard/useViewParam";
import { useProperty } from "@/components/providers/PropertyProvider";
import { Frame } from "@/components/v2/Frame";
import { PageTools } from "@/components/v2/PageTools";
import { Site } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { brainScopeOf, scopeLabel } from "@/lib/brain/scope";
import type { LibraryItem } from "@/lib/library/types";
import { DeleteItemDialog, type DeletedResult } from "./DeleteItemDialog";
import {
  LIBRARY_FROM,
  LIBRARY_SECTIONS,
  countLabel,
  displayItem,
  fromByKey,
  listUrl,
  sectionByKey,
  sectionHref,
  type LibrarySection,
  type LibrarySectionKey,
} from "./format";
import { SECTION_ICON } from "./icons";
import { LibraryDetails } from "./LibraryDetails";
import { LibraryTile, TileSkeleton } from "./LibraryTile";
import { FILLS, LIBRARY_VIEWS, LibraryViewBody, SECTION_VIEWS } from "./LibraryViews";

/** A page of tiles: 2, 3 and 4 columns all fill whole rows. */
const PAGE = 24;
/** Nothing is drawn for a fast answer; past this the skeleton holds the grid's place. */
const SKELETON_AFTER_MS = 300;
const SEARCH_DEBOUNCE_MS = 250;

interface ListState {
  status: "loading" | "ready" | "error";
  items: LibraryItem[];
  nextCursor: string | null;
  database: boolean;
  /** Which request the items answer (tab | property | where from | search): items of another are not shown as this one's. */
  forKey: string | null;
}

interface FillAction {
  label: string;
  href: string;
  icon: LucideIcon;
}

const REPORT: FillAction = { label: "Make a client report from a Site Audit", href: "/seo/audit", icon: FileSearch };
const CSV_PACK: FillAction = { label: "Export a CSV pack from any audit", href: "/seo/audit", icon: FileSpreadsheet };
const CAROUSEL: FillAction = { label: "Create a carousel", href: "/ai/carousels", icon: Images };
const THUMBNAIL: FillAction = { label: "Make a YouTube thumbnail", href: "/ai/thumbnails", icon: MonitorPlay };
const FLOW: FillAction = { label: "Write in AI Flow", href: "/flow", icon: Workflow };
const CHAT: FillAction = { label: "Ask AI chat for a brief", href: "/ai/chat", icon: MessageSquare };

/**
 * What an empty tab says, and the actions that would fill it — the first one is the primary.
 * `made` is "for kelmio.example", or "with no property selected" in the General Library.
 */
const EMPTY: Record<LibrarySectionKey, { title: string; body: (made: string) => string; actions: FillAction[] }> = {
  all: {
    title: "Nothing in this Library yet",
    body: (m) => `Client reports, CSV exports, carousels, thumbnails and Flow docs made ${m} collect here.`,
    actions: [REPORT, CSV_PACK, CAROUSEL, THUMBNAIL, FLOW],
  },
  docs: {
    title: "No docs yet",
    body: (m) => `AI Flow canvases and the documents AI chat writes ${m} land here.`,
    actions: [FLOW, CHAT],
  },
  pdfs: {
    title: "No PDFs yet",
    body: (m) => `Client reports made from a Site Audit ${m} are kept here as PDFs, ready to send.`,
    actions: [REPORT],
  },
  spreadsheets: {
    title: "No spreadsheets yet",
    body: (m) => `CSV packs exported from an audit, and report tables saved ${m}, land here.`,
    actions: [CSV_PACK],
  },
  images: {
    title: "No images yet",
    body: (m) => `Carousel slides and YouTube thumbnails made ${m} show up here.`,
    actions: [CAROUSEL, THUMBNAIL],
  },
  carousels: {
    title: "No carousels yet",
    body: (m) => `Carousels made ${m} show up here once their slides are painted.`,
    actions: [CAROUSEL],
  },
};

/** Tiles, as in the design: 200 px or wider, as many as fit. */
const GRID = "grid grid-cols-[repeat(auto-fill,minmax(min(200px,100%),1fr))] gap-4";
const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";

/**
 * The Library: every file made for the selected property, one tab per kind.
 *
 * Each tab is its own route (/library, /library/pdfs, …) rendering this view with its section;
 * the API does the filtering, the paging (an opaque cursor, "Load more") and the search (titles,
 * server-side). It follows the header's property picker — there is no picker here — and sends
 * that selection as `siteUrl`, the same Brain scope every write files under.
 *
 * States: nothing for the first 300 ms, then skeleton tiles of the final size; an error with
 * Try again; an empty tab with the actions that would fill it; a search with no match. A search
 * keeps the current tiles (dimmed) until its answer lands, rather than flashing the skeleton.
 * A tab is only called empty when the server has nothing more: no tiles left on the loaded pages
 * (every one deleted) while a next page exists loads that page, under the skeleton.
 *
 * Tiles is the usual view; the others (LibraryViews) draw the same loaded files. The view and
 * "Where it came from" are in the address, so the page's tab opens them again.
 */
export function LibraryView({ section: key }: { section: LibrarySectionKey }) {
  const section = sectionByKey(key);
  const { selected, loading: propertyLoading } = useProperty();
  const siteUrl = selected?.siteUrl ?? null;
  const brain = scopeLabel(brainScopeOf(siteUrl));

  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const urlQ = (params.get("q") ?? "").trim();
  // Carousels is already one place files come from.
  const from = section.origins.length ? null : fromByKey(params.get("from"));
  const [wantedView, setView] = useViewParam(LIBRARY_VIEWS, "tiles");
  const views = SECTION_VIEWS[section.key];
  const view = views.some((v) => v.value === wantedView) ? wantedView : "tiles";
  const narrow = useNarrow();
  /** The file in the details panel. */
  const [picked, setPicked] = useState<string | null>(null);
  const [draft, setDraft] = useState(urlQ);
  const [q, setQ] = useState(urlQ);

  const [list, setList] = useState<ListState>({ status: "loading", items: [], nextCursor: null, database: true, forKey: null });
  const [more, setMore] = useState<"idle" | "loading" | "error">("idle");
  const [reload, setReload] = useState(0);
  const [slow, setSlow] = useState(false);
  const [deleting, setDeleting] = useState<LibraryItem | null>(null);
  const [announce, setAnnounce] = useState("");
  const [kept, setKept] = useState<string | null>(null);
  /** After a delete, where focus goes: the tile that took the deleted one's place. */
  const [refocus, setRefocus] = useState<number | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [now, setNow] = useState(() => Date.now());

  // Typing waits a beat before asking; the address bar follows, so Back and a reload keep it.
  useEffect(() => {
    const t = setTimeout(() => setQ(draft.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [draft]);
  /** Searches this view put in the URL itself, so their arrival there is not mistaken for a new one. */
  const ownWrites = useRef(new Set<string>());
  useEffect(() => {
    if (q === urlQ) return;
    ownWrites.current.add(q);
    // Only the search changes: the view and "Where it came from" stay in the address.
    const next = new URLSearchParams(window.location.search);
    if (q) next.set("q", q);
    else next.delete("q");
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
    // Only a new search writes the URL; the URL changing under it is handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  // Arriving on this same tab with another search (a link, the command palette) keeps the view
  // mounted: that search wins over the box. The URL catching up with typing is not one.
  useEffect(() => {
    if (ownWrites.current.delete(urlQ) || urlQ === q) return;
    void Promise.resolve().then(() => {
      setDraft(urlQ);
      setQ(urlQ);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlQ]);

  // What the tiles belong to: a property switch must never show the last site's files as this one's.
  const siteKey = `${section.key}|${siteUrl ?? ""}|${from?.key ?? ""}`;
  const requestKey = `${siteKey}|${q}`;
  const latest = useRef(requestKey);
  latest.current = requestKey;

  useEffect(() => {
    if (propertyLoading) return;
    const ctrl = new AbortController();
    // A microtask, so PropertyProvider's cookie effect in this same commit has run first.
    void Promise.resolve().then(async () => {
      if (ctrl.signal.aborted) return;
      setList((s) => ({ ...s, status: "loading" }));
      setMore("idle");
      try {
        const res = await fetch(listUrl(section, { q, siteUrl, from, limit: PAGE }), { cache: "no-store", signal: ctrl.signal });
        const json = (await res.json().catch(() => null)) as { items?: LibraryItem[]; nextCursor?: string | null; database?: boolean } | null;
        if (!res.ok || !json || !Array.isArray(json.items)) throw new Error(`list ${res.status}`);
        setList({
          status: "ready",
          items: json.items.map(displayItem),
          nextCursor: json.nextCursor ?? null,
          database: json.database !== false,
          forKey: requestKey,
        });
        setNow(Date.now());
      } catch {
        if (ctrl.signal.aborted) return;
        setList((s) => ({ ...s, status: "error" }));
      }
    });
    return () => ctrl.abort();
    // section, siteUrl and from are part of requestKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey, propertyLoading, reload]);

  useEffect(() => {
    if (list.status !== "loading" && !propertyLoading) {
      void Promise.resolve().then(() => setSlow(false));
      return;
    }
    const t = setTimeout(() => setSlow(true), SKELETON_AFTER_MS);
    return () => clearTimeout(t);
  }, [list.status, propertyLoading, requestKey]);

  /** The next page. `refill`: asked for by the view itself (the loaded pages ran out), so not announced. */
  const loadMore = useCallback(async ({ refill = false }: { refill?: boolean } = {}) => {
    const cursor = list.nextCursor;
    if (!cursor || more === "loading") return;
    const asked = requestKey;
    setMore("loading");
    try {
      const res = await fetch(listUrl(section, { q, siteUrl, from, cursor, limit: PAGE }), { cache: "no-store" });
      const json = (await res.json().catch(() => null)) as { items?: LibraryItem[]; nextCursor?: string | null } | null;
      if (!res.ok || !json || !Array.isArray(json.items)) throw new Error(`list ${res.status}`);
      if (latest.current !== asked) return;
      const page = json.items.map(displayItem);
      // A cursor that does not move is the end: asking with it again would only loop.
      const next = json.nextCursor && json.nextCursor !== cursor ? json.nextCursor : null;
      setList((s) => {
        const seen = new Set(s.items.map((i) => i.key));
        return { ...s, items: [...s.items, ...page.filter((i) => !seen.has(i.key))], nextCursor: next };
      });
      setMore("idle");
      if (!refill) setAnnounce(`${page.length} more loaded.`);
    } catch {
      if (latest.current === asked) setMore("error");
    }
  }, [list.nextCursor, more, requestKey, section, q, siteUrl, from]);

  const shownItems = useRef<LibraryItem[]>([]);
  shownItems.current = list.items;
  const onDeleted = useCallback((item: LibraryItem, result: DeletedResult) => {
    setDeleting(null);
    setRefocus(Math.max(0, shownItems.current.findIndex((i) => i.key === item.key)));
    setList((s) => ({ ...s, items: s.items.filter((i) => i.key !== item.key) }));
    setAnnounce(result.gone ? `“${item.title}” was already deleted.` : `Deleted “${item.title}”.`);
    // The dialog promised the file leaves this computer; when another item shares the bytes it
    // does not, and saying so beats a silent half-truth.
    setKept(!result.gone && !result.fileRemoved ? item.title : null);
  }, []);

  // The deleted tile's button went with it: focus the tile now in its place (or the last one,
  // or the search box when the tab is empty), never <body>.
  useEffect(() => {
    if (refocus === null) return;
    const links = document.querySelectorAll<HTMLElement>("[data-library-files] [data-tile-title]");
    (links[Math.min(refocus, links.length - 1)] ?? searchRef.current)?.focus();
    void Promise.resolve().then(() => setRefocus(null));
  }, [refocus]);

  // Items shown: this tab and property's. A new search keeps the last answer up, dimmed.
  const sameSite = list.forKey !== null && list.forKey.startsWith(`${siteKey}|`);
  const items = sameSite ? list.items : [];
  const settled = list.status === "ready" && list.forKey === requestKey;
  // Nothing left of the loaded pages (each tile deleted, or a page that came back empty) while the
  // server holds more: that is not an empty tab. Load the next page instead of saying it is.
  const refill = settled && !list.items.length && list.nextCursor !== null;
  useEffect(() => {
    if (!refill || more !== "idle") return;
    let live = true;
    void Promise.resolve().then(() => {
      if (live) void loadMore({ refill: true });
    });
    return () => {
      live = false;
    };
  }, [refill, more, loadMore]);
  const searching = list.status === "loading" && sameSite && list.forKey !== requestKey;
  // Not "0 PDFs" over an empty tab: the empty state says it.
  const count = settled && list.items.length ? countLabel(section, list.items.length, list.nextCursor !== null) : null;
  const empty = EMPTY[section.key];

  const tabs = useMemo(
    () =>
      LIBRARY_SECTIONS.map((s: LibrarySection) => ({ s, Icon: SECTION_ICON[s.key], href: sectionHref(s, q), active: s.key === section.key })),
    [q, section.key],
  );

  const setFrom = (key: string) => {
    const url = new URL(window.location.href);
    if (key) url.searchParams.set("from", key);
    else url.searchParams.delete("from");
    window.history.replaceState(null, "", url.pathname + url.search);
  };

  // Beside the page there's always a file to show; below it, only once one is picked.
  const shown = items.find((i) => i.key === picked) ?? (narrow ? null : (items[0] ?? null));
  const pick = (item: LibraryItem) => setPicked(item.key);
  const fills = FILLS.has(view) && items.length > 0;
  const name = section.key === "all" ? "Everything in the Library" : section.label;

  return (
    <>
      <PageTools views={views} view={view} onView={setView} ask={`What's in my Library${siteUrl ? ` for ${brain}` : ""}, and what should I use next?`} />
      <Frame
        title="Library"
        subtitle={
          siteUrl ? (
            <span className="inline-flex flex-wrap items-center gap-x-1">
              Reports, exports, images and docs made for <Site site={brain} className="font-medium text-ink" />
            </span>
          ) : (
            "Files made while no property was selected."
          )
        }
        meta={
          <span aria-live="polite" className="tabular-nums">
            {count}
          </span>
        }
        actions={
          <label className="relative block w-60">
            <span className="sr-only">Search {section.key === "all" ? "the Library" : section.label} by title</span>
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink3" aria-hidden />
            <input
              ref={searchRef}
              type="search"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && draft) {
                  e.preventDefault();
                  setDraft("");
                }
              }}
              placeholder={section.key === "all" ? "Search the Library" : `Search ${section.label}`}
              maxLength={200}
              className="rn-in pr-8 pl-8 [&::-webkit-search-cancel-button]:appearance-none"
            />
            {searching ? (
              <LoaderCircle className="absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 animate-spin text-ink3 motion-reduce:animate-none" aria-label="Searching" />
            ) : (
              draft && (
                <button
                  type="button"
                  onClick={() => setDraft("")}
                  aria-label="Clear search"
                  title="Clear search"
                  className={`absolute top-1/2 right-1 flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-sm text-ink2 hover:bg-line hover:text-ink ${FOCUS}`}
                >
                  <X className="size-3.5" aria-hidden />
                </button>
              )
            )}
          </label>
        }
        tabs={
          <div className="flex flex-wrap items-center justify-between gap-2">
            <nav aria-label="Library sections" className="-mx-1 flex min-w-0 gap-1 overflow-x-auto px-1 py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {tabs.map(({ s, Icon, href, active }) => (
                <Link
                  key={s.key}
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={`flex shrink-0 items-center gap-1.5 rounded-md px-3 py-[7px] text-xs ${FOCUS} ${active ? "bg-line font-medium text-ink" : "text-ink2 hover:text-ink"}`}
                >
                  <Icon className="size-3.5 shrink-0" aria-hidden />
                  {s.label}
                </Link>
              ))}
            </nav>
            {!section.origins.length && (
              <label className="relative flex items-center gap-2 text-xs text-ink2" title="Where it came from">
                {/* Small windows have no room for it beside the tabs. */}
                <span className="max-[1060px]:sr-only">Where it came from</span>
                <select value={from?.key ?? ""} onChange={(e) => setFrom(e.target.value)} className="rn-in w-32">
                  <option value="">Everything</option>
                  {LIBRARY_FROM.map((f) => (
                    <option key={f.key} value={f.key}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        }
        inspector={!narrow || shown ? <LibraryDetails item={shown} onDelete={setDeleting} onClose={narrow ? () => setPicked(null) : undefined} /> : null}
        inspectorLabel="Selected file"
        flush={fills}
      >
        {/* Boxes of their own only in a view that fills the window. */}
        {((settled && !list.database) || kept) && (
          <div className={`flex flex-col gap-2 ${fills ? "px-4 pb-3" : ""}`}>
            {settled && !list.database && (
              <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line2 bg-raise px-3 py-2.5 text-xs">
                <StatusMark tone="mid">Database not available</StatusMark>
                <span className="min-w-60 flex-1 text-ink2">
                  The app&rsquo;s database is not available right now, so only files saved since then are listed. The rest are still on this
                  computer and come back when it is.
                </span>
              </div>
            )}
            {kept && (
              <div role="status" className="flex items-start gap-3 rounded-lg border border-line2 bg-raise px-3 py-2 text-xs text-ink">
                <span className="min-w-0 flex-1 py-1 [overflow-wrap:anywhere]">
                  Deleted “{kept}” from the Library. Another item uses the same file, so the file itself stays on this computer until that one goes too.
                </span>
                <button type="button" onClick={() => setKept(null)} aria-label="Dismiss" title="Dismiss" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
                  <X aria-hidden />
                </button>
              </div>
            )}
          </div>
        )}

        <section
          data-library-files
          aria-label={name}
          aria-busy={list.status === "loading"}
          className={fills ? "flex min-h-0 flex-1 flex-col gap-3 px-4 pb-(--tools-room)" : "flex flex-col gap-3"}
        >
          {list.status === "error" && !items.length ? (
            <ErrorState onRetry={() => setReload((n) => n + 1)} />
          ) : refill && more === "error" ? (
            <ErrorState onRetry={() => void loadMore({ refill: true })} />
          ) : !items.length && (list.status === "loading" || propertyLoading || !settled || refill) ? (
            // A refill shows the skeleton at once: the grid had tiles a moment ago.
            slow || refill ? (
              <ul className={GRID}>
                {Array.from({ length: 8 }, (_, i) => (
                  <li key={i}>
                    <TileSkeleton />
                  </li>
                ))}
              </ul>
            ) : null
          ) : !items.length && q ? (
            <NoMatch q={q} section={section} onClear={() => setDraft("")} />
          ) : !items.length && from ? (
            <NothingFrom label={from.label} onClear={() => setFrom("")} />
          ) : !items.length ? (
            <EmptyTab icon={SECTION_ICON[section.key]} title={empty.title} body={empty.body(siteUrl ? `for ${brain}` : "with no property selected")} actions={empty.actions} />
          ) : (
            <>
              {list.status === "error" && (
                <p role="alert" className="flex items-center gap-2 text-xs">
                  <StatusMark tone="bad">That search did not load.</StatusMark>
                  <button type="button" onClick={() => setReload((n) => n + 1)} className="rn-btn rn-btn-sm">
                    Try again
                  </button>
                </p>
              )}
              <div className={`transition-opacity motion-reduce:transition-none ${searching && slow ? "opacity-60" : ""} ${fills ? "flex min-h-0 flex-1 flex-col" : "flex flex-col gap-3"}`}>
                {view === "tiles" ? (
                  <ul className={GRID}>
                    {items.map((item) => (
                      <li key={item.key}>
                        <LibraryTile item={item} now={now} on={item.key === shown?.key} onPick={pick} onDelete={setDeleting} />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <LibraryViewBody view={view} items={items} now={now} on={shown?.key ?? null} onPick={pick} onDelete={setDeleting} />
                )}
              </div>
              {settled && list.nextCursor && (
                <div className="flex shrink-0 flex-wrap items-center justify-center gap-2">
                  <button type="button" onClick={() => void loadMore()} disabled={more === "loading"} className="rn-btn">
                    {more === "loading" && <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden />}
                    {more === "loading" ? "Loading…" : "Load more"}
                  </button>
                  {more === "error" && (
                    <span role="alert" className="text-xs">
                      <StatusMark tone="bad">The next page did not load. Press Load more to try again.</StatusMark>
                    </span>
                  )}
                </div>
              )}
            </>
          )}
        </section>

        <p className="sr-only" aria-live="polite">
          {announce}
        </p>
      </Frame>

      {deleting && <DeleteItemDialog item={deleting} siteUrl={siteUrl} onCancel={() => setDeleting(null)} onDeleted={onDeleted} />}
    </>
  );
}

/** One message in the middle of the page, with what to do about it. */
function Message({ icon: Icon, title, children, alert }: { icon: LucideIcon; title: string; children: React.ReactNode; alert?: boolean }) {
  return (
    <div role={alert ? "alert" : undefined} className="flex flex-col items-center gap-3 rounded-lg border border-line bg-panel px-5 py-10 text-center text-xs text-ink2">
      <Icon className="size-6 text-ink3" aria-hidden />
      <h2 className="text-[13px] font-semibold text-ink [overflow-wrap:anywhere]">{title}</h2>
      {children}
    </div>
  );
}

function ErrorState({ onRetry }: { onRetry: () => void }) {
  return (
    <Message icon={TriangleAlert} title="The Library did not load" alert>
      <p>Something went wrong reading the list. Your files are untouched.</p>
      <button type="button" onClick={onRetry} className="rn-btn rn-btn-pri">
        <RotateCw aria-hidden /> Try again
      </button>
    </Message>
  );
}

function NoMatch({ q, section, onClear }: { q: string; section: LibrarySection; onClear: () => void }) {
  return (
    <Message icon={SearchX} title={`Nothing matches “${q}”`}>
      <p>
        Search looks at titles{section.key === "all" ? "" : ` in ${section.label}`}.{" "}
        {section.key !== "all" && (
          <Link href={sectionHref(sectionByKey("all"), q)} className={`rounded-sm font-medium text-acc-ink hover:underline ${FOCUS}`}>
            Search everything
          </Link>
        )}
      </p>
      <button type="button" onClick={onClear} className="rn-btn">
        <X aria-hidden /> Clear search
      </button>
    </Message>
  );
}

function NothingFrom({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <Message icon={SearchX} title={`Nothing from ${label} here`}>
      <p>The rest of the Library is still here.</p>
      <button type="button" onClick={onClear} className="rn-btn">
        Show everything
      </button>
    </Message>
  );
}

function EmptyTab({ icon, title, body, actions }: { icon: LucideIcon; title: string; body: string; actions: FillAction[] }) {
  return (
    <Message icon={icon} title={title}>
      <p className="max-w-[60ch]">{body}</p>
      <div className="flex max-w-2xl flex-wrap justify-center gap-2">
        {actions.map((a, i) => (
          <Link key={a.label} href={a.href} className={`rn-btn ${i === 0 ? "rn-btn-pri" : ""}`}>
            <a.icon aria-hidden /> {a.label}
          </Link>
        ))}
      </div>
    </Message>
  );
}
