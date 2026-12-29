"use client";

/**
 * The brain: what the generator can draw on, and what is still waiting.
 *
 * Accounts, posts and uploads share one screen because from the user's side they are the same
 * question — "what does this thing know about me?" — however each one got here. Status is computed from the brain rather than from a flag, so the list cannot
 * claim something is available that retrieval would not actually find.
 *
 * Index and Re-index are only here with live X data (lib/x/data-provider). Without it, the
 * account's posts come from "Your own posts".
 *
 * WHAT COSTS MONEY: Index and Re-index read X, and anything added may be embedded, with pictures
 * described by your AI model. Each starts only from its own button, from Enter in "Add a URL", or
 * from choosing files to upload. Opening the page, searching, sorting and the calendar
 * (./IndexCalendar) only read what's stored.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CalendarDays, FileText, Globe, ImageIcon, List, Music, Plus, RefreshCw, Search, Trash2, Video,
} from "lucide-react";
import { RowActions, RowActionsCell, RowActionsHeader } from "@/components/actions/RowActions";
import { SiteInput } from "@/components/settings/primitives";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { SortableTh, useServerSort, useTableSort, type SortColumns, type SortDir } from "@/components/ui/SortableTh";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Segmented } from "@/components/v2/Segmented";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { ownPostsBody } from "@/lib/x/own-posts";
import { postsUsd, upToUsd, usdWords } from "@/lib/x/shapes";
import type { IndexationItem } from "@/lib/x/types";
import { useXData } from "@/lib/x/useXData";
import { useIndexCalendar } from "./IndexCalendar";
import { NO_OWN_POSTS, ownPostsIn, OwnPostsField, type OwnDraft } from "./OwnPosts";
import { pageOf, reused, take, usePaid, type PaidView, type Result, type WithPaid } from "./paid";
import { PaidWork } from "./PaidWork";
import { read, remove, send } from "./send";
import { useDelete } from "./useDelete";
import { readySources } from "./logic";
import { accountItem, brainItem, sourceItem } from "./rowItems";
import {
  Busy, Button, Card, ConfirmDialog, Empty, fileClass, IconButton, inputClass, Notice, Pagination, SectionHead, Spinner, timeAgo,
} from "./ui";
import { useChoice } from "./useChoice";
import { useXProfile } from "./useXProfile";
import { XShell, XWaiting } from "./XShell";

const VIEWS: PageView<"index" | "calendar">[] = [
  { value: "index", label: "Index", icon: List },
  { value: "calendar", label: "Calendar", icon: CalendarDays },
];

interface KbSource {
  url: string;
  title: string | null;
  sourceKind: string;
  chunkCount: number;
  wordCount: number;
  tokenCount: number;
  fetchedAt: string;
  usedAt: string | null;
  useCount: number;
  /** How it got in; a post carries its author's handle, which says whose words it is. */
  derivation?: Record<string, unknown> | null;
}

const SOURCE_PAGE = 15;

interface Asset {
  id: string; seq: number; kind: string; label: string | null;
  sourceUrl: string | null; status: "pending" | "indexing" | "ready" | "failed";
  error: string | null; bytes: number | null; createdAt: string;
}

const KIND_ICON: Record<string, typeof FileText> = {
  image: ImageIcon, video: Video, audio: Music, pdf: FileText,
  doc: FileText, url: Globe, text: FileText,
};

const PAGE_SIZE = 10;

const ASSET_SORT: SortColumns<Asset> = {
  seq: (a) => a.seq,
  source: (a) => a.label,
  kind: (a) => a.kind,
  status: (a) => a.status,
  added: (a) => a.createdAt,
};

// The brain list is sorted by the server (lib/kb/store.ts KB_SOURCE_ORDER), each column's first
// click as the other tables: A→Z for text, biggest/newest first for counts and dates. "Used" is
// empty until a draft has drawn on the source, so never-used ones sink to the bottom.
const SOURCE_SORT: Record<string, SortDir> = {
  source: "asc",
  kind: "asc",
  chunks: "desc",
  words: "desc",
  indexed: "desc",
  used: "desc",
};

interface Indexed {
  indexed: number;
  /** Reposts that a provider sent anyway. They're someone else's words. */
  retweetsExcluded?: number;
  /** What was really read, in US dollars. */
  usd?: number;
  /** Why nothing was read. */
  message?: string;
  note?: string | null;
}
const postsWords = (h: string, j: Indexed): string =>
  [
    j.message ?? `@${h}: ${j.indexed} posts indexed${j.retweetsExcluded ? `, ${j.retweetsExcluded} repost${j.retweetsExcluded === 1 ? "" : "s"} skipped` : ""}.`,
    j.usd ? `Read from X for ${usdWords(j.usd)}.` : "",
    j.note ?? "",
  ].filter(Boolean).join(" ");

/** How many of an account's latest posts one run asks for. */
const COUNTS = ["25", "50", "100"] as const;
/** Stored as "tweet" since before X renamed them. */
const kindName = (kind: string): string => (kind === "tweet" ? "X post" : kind);

interface Added {
  ok?: boolean;
  message?: string;
  chunks?: number;
  note?: string | null;
}
const addedWords = (j: Added): string =>
  j.ok === false ? (j.message ?? "That source could not be read.") : `Indexed into ${j.chunks} chunk${j.chunks === 1 ? "" : "s"}.${j.note ? ` ${j.note}` : ""}`;

const ownWords = (j: Indexed): string => `${j.indexed} of your posts ${j.indexed === 1 ? "is" : "are"} in the brain.${j.note ? ` ${j.note}` : ""}`;

/** For an answer that never came back. */
const UNSURE = " If it was done, it'll be here when RanknestAI answers.";

export function IndexPage({ handle }: { handle: string }) {
  const { profile, owner, property, loading } = useXProfile(handle);
  const x = useXData();
  const [view, setView] = useChoice("view", ["index", "calendar"] as const, "index");
  const [items, setItems] = useState<IndexationItem[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [stats, setStats] = useState<{ pages: number; chunks: number; tokens: number } | null>(null);
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const [own, setOwn] = useState<OwnDraft>(NO_OWN_POSTS);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [howMany, setHowMany] = useState<(typeof COUNTS)[number]>("50");
  const fileInput = useRef<HTMLInputElement>(null);
  // What actually landed in the brain, which is a different question from what was added.
  const [sources, setSources] = useState<KbSource[]>([]);
  const [sourceTotal, setSourceTotal] = useState(0);
  const [sourceKinds, setSourceKinds] = useState<{ kind: string; n: number }[]>([]);
  const [sourceQ, setSourceQ] = useState("");
  const [sourceKind, setSourceKind] = useState<string>("");
  const [sourcePage, setSourcePage] = useState(0);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  // Every added source is loaded, so it sorts as a whole before paging. The brain list comes a
  // page at a time from /api/x/sources, so its order goes to the server and a new order starts
  // again at page 1 — page 3 is then page 3 of the whole sorted brain, not page 3 re-sorted.
  const assetSort = useTableSort(assets, ASSET_SORT, { onSort: () => setPage(0) });
  const sourceSort = useServerSort(SOURCE_SORT, { onSort: () => setSourcePage(0) });

  const load = useCallback(async () => {
    const [idx, a] = await Promise.all([
      read<{ items?: IndexationItem[]; stats?: { pages: number; chunks: number; tokens: number } | null }>(`/api/x/indexation?property=${encodeURIComponent(property)}`),
      read<{ assets?: Asset[] }>(`/api/x/assets?property=${encodeURIComponent(property)}`),
    ]);
    if (idx) {
      setItems(idx.items ?? []);
      setStats(idx.stats ?? null);
    }
    if (a) setAssets(a.assets ?? []);
  }, [property]);

  useEffect(() => { void load(); }, [load]);

  // Removing a source also deletes its chunks from the brain, so it asks first.
  const deletion = useDelete<Asset>(async (a) => {
    const reason = await remove(`/api/x/assets?id=${a.id}`);
    if (reason) return reason;
    setAssets((all) => all.filter((x) => x.id !== a.id));
    void load();
    // What it added to the brain goes too.
    void loadSources();
    return null;
  });

  const loadSources = useCallback(async () => {
    if (!property) return;
    setSourcesLoading(true);
    try {
      const qs = new URLSearchParams({
        property,
        limit: String(SOURCE_PAGE),
        offset: String(sourcePage * SOURCE_PAGE),
      });
      if (sourceQ.trim()) qs.set("q", sourceQ.trim());
      if (sourceKind) qs.set("kind", sourceKind);
      if (sourceSort.key) {
        qs.set("sort", sourceSort.key);
        qs.set("dir", sourceSort.dir);
      }
      const j = await read<{ rows?: KbSource[]; total?: number; kinds?: { kind: string; n: number }[] }>(`/api/x/sources?${qs}`);
      if (!j) return;
      setSources(j.rows ?? []);
      setSourceTotal(j.total ?? 0);
      setSourceKinds(j.kinds ?? []);
    } finally {
      setSourcesLoading(false);
    }
  }, [property, sourceQ, sourceKind, sourcePage, sourceSort.key, sourceSort.dir]);

  // Debounced so typing in the search box does not fire a query per keystroke.
  useEffect(() => {
    const t = setTimeout(() => void loadSources(), 250);
    return () => clearTimeout(t);
  }, [loadSources]);

  // Everything these jobs make is already saved in the brain, so there's nothing to put anywhere: only to show.
  const paid = usePaid(property, (job) => pageOf(job) === "index", (job: PaidView, r: Result) => {
    const said = job.kind === "posts" ? postsWords(job.label.replace(/^@|'s latest posts$/g, ""), r as unknown as Indexed)
      : job.kind === "source" ? addedWords(r as Added) : job.kind === "samples" ? ownWords(r as unknown as Indexed) : "It's saved.";
    setNote(`${job.kind === "posts" ? "" : `${job.label}: `}${said} You asked for this ${timeAgo(new Date(job.startedAt).toISOString())}. Nothing more was paid for.`);
    void load();
    void loadSources();
    void take(property, job.id);
  });
  const reading = (h: string) => paid.jobs.some((job) => job.state === "running" && job.place === `posts ${h.toLowerCase()}`);

  async function indexAccount(h: string) {
    if (busy || reading(h)) return;
    setBusy(`acct:${h}`); setNote(null);
    const r = await send<WithPaid<Indexed>>("POST", "/api/x/index", { property, handle: h, limit: Number(howMany) }, `posts ${h.toLowerCase()}`);
    setNote(r.ok ? [postsWords(h, r.data), reused(r.data.paid) ?? ""].filter(Boolean).join(" ") : `${r.reason}${r.status === 0 ? UNSURE : ""}`);
    if (r.ok && r.data.paid) void take(property, r.data.paid.id);
    await Promise.all([load(), loadSources()]);
    setBusy(null);
    paid.check();
  }

  async function addOwn() {
    const { posts } = ownPostsIn(own);
    if (busy || !posts.length) return;
    setBusy("own"); setNote(null);
    const r = await send<WithPaid<Indexed>>("POST", "/api/x/samples", { property, ...ownPostsBody(posts) }, "samples");
    setNote(r.ok ? [ownWords(r.data), reused(r.data.paid) ?? ""].filter(Boolean).join(" ") : `${r.reason}${r.status === 0 ? UNSURE : ""}`);
    if (r.ok) {
      // Only what was added is cleared, unless it has been changed since.
      setOwn((now) => (now === own ? NO_OWN_POSTS : now));
      if (r.data.paid) void take(property, r.data.paid.id);
    }
    await Promise.all([load(), loadSources()]);
    calendar.reload();
    setBusy(null);
    paid.check();
  }

  async function addSource(payload: Record<string, unknown>, key: string) {
    if (busy) return;
    setBusy(key); setNote(null);
    const r = await send<WithPaid<Added>>("POST", "/api/x/assets", { property, ...payload }, "source");
    setNote(r.ok ? [addedWords(r.data), reused(r.data.paid) ?? ""].filter(Boolean).join(" ") : `${r.reason}${r.status === 0 ? UNSURE : ""}`);
    if (r.ok && r.data.ok !== false) {
      // Only what was added is cleared, unless it has been changed since.
      setUrl((now) => (now.trim() === payload.url ? "" : now));
      setText((now) => (now.trim() === payload.text ? "" : now));
    }
    if (r.ok && r.data.paid) void take(property, r.data.paid.id);
    await Promise.all([load(), loadSources()]);
    setBusy(null);
    paid.check();
  }

  async function upload(files: FileList | null) {
    if (!files?.length || busy) return;
    setBusy("upload"); setNote(null);
    const problems: string[] = [];
    for (const file of Array.from(files)) {
      const fd = new FormData();
      fd.append("property", property);
      fd.append("file", file);
      const r = await send<WithPaid<Added>>("POST", "/api/x/assets", fd, "source");
      if (!r.ok) problems.push(`${file.name}: ${r.reason}${r.status === 0 ? UNSURE : ""}`);
      else if (r.data.ok === false) problems.push(`${file.name}: ${addedWords(r.data)}`);
      if (r.ok && r.data.paid) void take(property, r.data.paid.id);
    }
    if (problems.length) setNote(problems.join(" "));
    await Promise.all([load(), loadSources()]);
    setBusy(null);
    if (fileInput.current) fileInput.current.value = "";
    paid.check();
  }

  const accounts = items.filter((i) => i.kind === "account");
  const calendar = useIndexCalendar({ property, handles: accounts.map((a) => a.label), shown: view === "calendar", live: !!x?.on });

  if (!profile) return <XWaiting handle={handle} loading={loading} />;

  // Which sources have already fed a draft, so the table can say why they stopped appearing.
  const usedUrls = new Set(items.filter((i) => i.used).map((i) => i.id));
  const usedCount = usedUrls.size;
  const shownAssets = assetSort.rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const readyCount = readySources(items);
  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ block: "start" });

  const index = (
    <>
      <nav aria-label="On this page" className="flex flex-wrap gap-1.5">
        {([
          ["x-accounts", "Accounts", accounts.length],
          ["x-own", "Your own posts", null],
          ["x-add", "Add a source", null],
          ["x-sources", "Sources", assets.length],
          ["x-brain", "In the brain", sourceTotal],
        ] as const).map(([id, label, n]) => (
          <button key={id} type="button" onClick={() => jump(id)} className="rn-chip">
            {label}
            {n !== null && <span className="text-ink3 tabular-nums">{n.toLocaleString()}</span>}
          </button>
        ))}
      </nav>

      <section id="x-accounts" aria-label="Accounts" className="flex scroll-mt-3 flex-col gap-2 text-xs">
        <SectionHead
          title="Accounts"
          aside={
            x?.on && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <Segmented label="Posts to read" size="sm" options={COUNTS.map((n) => ({ value: n, label: n }))} value={howMany} onChange={setHowMany} />
                <p className="text-[11px] leading-4 text-ink2">
                  Each run reads an account&apos;s latest {howMany} posts through <SiteIcon site={x.site} size={14} className="mr-1" />
                  {x.label}, for {upToUsd(postsUsd(x, Number(howMany)))}.
                </p>
              </div>
            )
          }
        />
        {accounts.length === 0 ? (
          <Empty title="No accounts tracked">{x?.on ? "Add them from the setup wizard." : "Your account shows here once you add posts with dates, below."}</Empty>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(440px,100%),1fr))] gap-2">
            {accounts.map((a) => {
              const name = a.label.replace(/^@/, "");
              const working = busy === `acct:${name}` || reading(name);
              return (
                <Card key={a.id} padded={false} className="flex items-center gap-2 py-2 pr-2 pl-4">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-ink3 tabular-nums">#{a.seq}</span>
                      <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
                        <BrandIcon name="x" size={16} showTitle={false} />
                        <span className="min-w-0 [overflow-wrap:anywhere]">{a.label}</span>
                      </span>
                      <StatusMark tone={a.indexed ? "ok" : "off"} className="text-[11px]">{a.indexed ? "Indexed" : x?.on ? "Not indexed" : "No posts with a date"}</StatusMark>
                    </div>
                    <p className="text-[11px] leading-4 text-ink2 tabular-nums">
                      {a.detail}{a.count > 0 && ` · ${a.count} posts`}
                    </p>
                  </div>
                  <RowActions item={() => accountItem(a)} alwaysVisible />
                  {x?.on && (
                    <Button size="sm" onClick={() => void indexAccount(name)} disabled={!!busy || working} aria-busy={working || undefined}>
                      {working ? <Spinner /> : <RefreshCw aria-hidden />}
                      {a.indexed ? "Re-index" : "Index"}
                    </Button>
                  )}
                </Card>
              );
            })}
          </div>
        )}
      </section>

      <section id="x-own" aria-label="Your own posts" className="flex scroll-mt-3 flex-col gap-2 text-xs">
        <SectionHead title="Your own posts" />
        <Card className="flex flex-col gap-2.5">
          <OwnPostsField value={own} onChange={setOwn} rows={4} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 flex-[1_1_220px] text-[11px] leading-4 text-ink2">They teach the voice. Posts with a date are on the calendar and in What works too.</p>
            <Button variant="primary" onClick={() => void addOwn()} disabled={!!busy || !ownPostsIn(own).posts.length} aria-busy={busy === "own" || undefined}>
              {busy === "own" ? <Spinner /> : <Plus aria-hidden />} Add posts
            </Button>
          </div>
        </Card>
      </section>

      <section id="x-add" aria-label="Add a source" className="grid scroll-mt-3 grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-3">
        <Card className="flex flex-col gap-2">
          <label htmlFor="xn-url" className="font-medium">Add a URL</label>
          <div className="flex gap-2">
            <div className="min-w-0 flex-1">
              <SiteInput
                id="xn-url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && url.trim() && void addSource({ url }, "url")}
                placeholder="https://…"
              />
            </div>
            <Button variant="primary" aria-label="Add URL" title="Add URL" className="rn-btn-icon" onClick={() => void addSource({ url }, "url")} disabled={!url.trim() || !!busy}>
              {busy === "url" ? <Spinner /> : <Plus aria-hidden />}
            </Button>
          </div>
          <p className="text-[11px] leading-4 text-ink2">Crawled locally with the bundled browser.</p>
        </Card>

        <Card className="flex flex-col gap-2">
          <label htmlFor="xn-text" className="font-medium">Paste text</label>
          <textarea
            id="xn-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={2}
            placeholder="Paste here…"
            className={inputClass}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 flex-[1_1_120px] text-[11px] leading-4 text-ink2">Notes, transcripts, anything you want it to know.</p>
            <Button onClick={() => void addSource({ text }, "text")} disabled={!text.trim() || !!busy}>
              {busy === "text" ? <Spinner /> : <Plus aria-hidden />} Add text
            </Button>
          </div>
        </Card>

        <Card className="flex flex-col gap-2">
          <label htmlFor="xn-file" className="font-medium">Upload files</label>
          <input
            id="xn-file"
            ref={fileInput}
            type="file"
            multiple
            accept="image/*,application/pdf,.txt,.md,.csv,.json"
            onChange={(e) => void upload(e.target.files)}
            className={fileClass}
          />
          {busy === "upload" && (
            <p role="status" className="flex items-center gap-1.5 text-[11px] text-ink2">
              <Spinner className="size-3" /> Reading and indexing…
            </p>
          )}
          <p className="text-[11px] leading-4 text-ink2">
            Images, PDFs, text. 25 MB each. Images are described and transcribed so they are
            findable by their contents. Audio and video are not supported yet.
          </p>
        </Card>
      </section>

      <section id="x-sources" aria-label="Sources" className="flex scroll-mt-3 flex-col gap-2 text-xs">
        <SectionHead title="Sources" aside={<span className="text-[11px] text-ink2 tabular-nums">{assets.length} added</span>} />

        {assets.length === 0 ? (
          <Empty title="Nothing added yet">
            Drop in a URL, some text or a file above and it becomes searchable immediately.
          </Empty>
        ) : (
          <>
            <Card padded={false} className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="rn-tbl min-w-[620px]">
                  <thead>
                    <tr>
                      <SortableTh sort={assetSort} col="seq">
                        <span aria-hidden>#</span>
                        <span className="sr-only">Number</span>
                      </SortableTh>
                      <SortableTh sort={assetSort} col="source">Source</SortableTh>
                      <SortableTh sort={assetSort} col="kind">Kind</SortableTh>
                      <SortableTh sort={assetSort} col="status">Status</SortableTh>
                      <SortableTh sort={assetSort} col="added">Added</SortableTh>
                      <th scope="col" className="text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shownAssets.map((a) => {
                      const Icon = KIND_ICON[a.kind] ?? FileText;
                      return (
                        <tr key={a.id} className="group">
                          <td className="text-ink3 tabular-nums">{a.seq}</td>
                          <td className="max-w-[300px]">
                            <p className="flex min-w-0 items-center gap-1.5 font-medium" title={a.label ?? undefined}>
                              {a.kind === "url" && <SiteIcon site={a.sourceUrl} size={16} />}
                              <span className="min-w-0 truncate">{a.label}</span>
                            </p>
                            {a.error && <p className="text-[11px] leading-4 text-ink2 [overflow-wrap:anywhere]">{a.error}</p>}
                          </td>
                          <td>
                            <span className="flex items-center gap-1.5 text-ink2">
                              <Icon className="size-3.5 shrink-0" aria-hidden /> {a.kind}
                            </span>
                          </td>
                          <td>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <StatusMark tone={a.status === "ready" ? "ok" : a.status === "failed" ? "bad" : "mid"}>{a.status}</StatusMark>
                              {usedUrls.has(a.id) && <span className="rn-tag">used</span>}
                            </div>
                          </td>
                          <td className="whitespace-nowrap text-ink2">{timeAgo(a.createdAt)}</td>
                          <td>
                            <div className="flex items-center justify-end gap-0.5">
                              <RowActions item={() => sourceItem(a, usedUrls.has(a.id))} />
                              <IconButton label={`Remove ${a.label}`} onClick={() => deletion.ask(a)}>
                                <Trash2 aria-hidden />
                              </IconButton>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
            <Pagination page={page} pageSize={PAGE_SIZE} total={assets.length} onPage={setPage} />
          </>
        )}
      </section>

      <section id="x-brain" aria-label="In the brain" className="flex scroll-mt-3 flex-col gap-2.5 text-xs">
        <SectionHead
          title="In the brain"
          aside={
            <span className="text-[11px] text-ink2 tabular-nums">
              {sourceTotal.toLocaleString()} indexed source{sourceTotal === 1 ? "" : "s"}
            </span>
          }
        />
        <p className="text-[11px] leading-4 text-ink2">
          What retrieval can actually reach. An account can be tracked with nothing indexed, and
          one PDF can become many chunks, so this is the list that answers &ldquo;why can it not
          find that?&rdquo;
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-56 flex-1">
            <Search className="pointer-events-none absolute top-[9px] left-2.5 size-3.5 text-ink3" aria-hidden />
            <input
              value={sourceQ}
              onChange={(e) => { setSourceQ(e.target.value); setSourcePage(0); }}
              aria-label="Search by title or source"
              placeholder="Search by title or source"
              className={`${inputClass} pl-8`}
            />
          </div>
          <div role="group" aria-label="Kind" className="flex flex-wrap gap-1.5">
            <button type="button" aria-pressed={sourceKind === ""} onClick={() => { setSourceKind(""); setSourcePage(0); }} className="rn-chip">
              All
            </button>
            {sourceKinds.map((k) => (
              <button
                key={k.kind}
                type="button"
                aria-pressed={sourceKind === k.kind}
                onClick={() => { setSourceKind(k.kind); setSourcePage(0); }}
                className="rn-chip"
              >
                {k.kind === "tweet" && <BrandIcon name="x" size={16} showTitle={false} />}
                {kindName(k.kind)} <span className="text-ink3 tabular-nums">{k.n}</span>
              </button>
            ))}
          </div>
        </div>

        <Mix kinds={sourceKinds} />

        {sourcesLoading && sources.length === 0 ? (
          <Busy>Loading…</Busy>
        ) : sources.length === 0 ? (
          <Empty title={sourceQ || sourceKind ? "Nothing matches" : "Nothing indexed yet"}>
            {sourceQ || sourceKind
              ? "Try a different search, or clear the filter."
              : `${x?.on ? "Index an account, or add posts" : "Add posts"} or a source above, and it appears here.`}
          </Empty>
        ) : (
          <>
            <Card padded={false} className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="rn-tbl min-w-[720px]">
                  <thead>
                    <tr>
                      <SortableTh sort={sourceSort} col="source">Source</SortableTh>
                      <SortableTh sort={sourceSort} col="kind">Kind</SortableTh>
                      <SortableTh sort={sourceSort} col="chunks" align="right" className="text-right">Chunks</SortableTh>
                      <SortableTh sort={sourceSort} col="words" align="right" className="text-right">Words</SortableTh>
                      <SortableTh sort={sourceSort} col="indexed">Indexed</SortableTh>
                      <SortableTh sort={sourceSort} col="used">Used</SortableTh>
                      <RowActionsHeader />
                    </tr>
                  </thead>
                  <tbody>
                    {sources.map((r) => (
                      <tr key={r.url} className="group">
                        <td className="max-w-[320px]">
                          <p className="truncate font-medium" title={r.title || r.url}>
                            {r.title || r.url}
                          </p>
                          <p className="flex min-w-0 items-center gap-1.5 text-[11px] text-ink3" title={r.url}>
                            <SiteIcon site={r.url} size={14} />
                            <span className="min-w-0 truncate font-mono">{r.url}</span>
                          </p>
                        </td>
                        <td><span className="rn-tag">{kindName(r.sourceKind)}</span></td>
                        <td className="text-right tabular-nums">{r.chunkCount}</td>
                        <td className="text-right tabular-nums">{r.wordCount.toLocaleString()}</td>
                        <td className="whitespace-nowrap text-ink2">{timeAgo(r.fetchedAt)}</td>
                        <td className="whitespace-nowrap text-ink2">
                          {r.usedAt ? `${timeAgo(r.usedAt)}${r.useCount > 1 ? ` · ${r.useCount}×` : ""}` : "not yet"}
                        </td>
                        <RowActionsCell item={() => brainItem(r, profile.handle)} />
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
            <Pagination
              page={sourcePage}
              pageSize={SOURCE_PAGE}
              total={sourceTotal}
              onPage={setSourcePage}
            />
          </>
        )}
      </section>
    </>
  );

  return (
    <>
      <PageTools views={VIEWS} view={view} onView={setView} ask={`What's missing from the X index for @${profile.handle}?`} />
      <XShell
        profile={profile}
        owner={owner}
        title="Index"
        subtitle={
          stats
            ? `${readyCount} sources ready · ${stats.chunks.toLocaleString()} chunks · ${stats.tokens.toLocaleString()} tokens`
            : "Everything the generator can draw on."
        }
        inspector={calendar.inspector}
        inspectorLabel="Selected day"
        actions={
          <>
            {usedCount > 0 && (
              <Button
                onClick={async () => {
                  const r = await send("POST", "/api/x/assets/reuse", { property });
                  setNote(r.reason ?? "All sources are available for generation again.");
                  await load();
                }}
                title="Let the generator draw on already-used sources again"
              >
                <RefreshCw aria-hidden /> Reuse all ({usedCount})
              </Button>
            )}
            <Button onClick={() => { void load(); calendar.reload(); }}><RefreshCw aria-hidden /> Refresh</Button>
          </>
        }
      >
        {/* While this page waits for one itself, its own button says so. */}
        <PaidWork work={paid} jobs={busy ? paid.jobs.filter((job) => job.state !== "running") : paid.jobs} />
        {note && <Notice>{note}</Notice>}
        {view === "calendar" ? calendar.body : index}
      </XShell>

      {deletion.item && (
        <ConfirmDialog
          title={`Remove ${deletion.item.label ?? "this source"}?`}
          detail={
            deletion.item.status === "ready"
              ? "It is deleted from your brain as well, so the generator stops drawing on it. You can add it again later."
              : "It has not been indexed, so nothing is removed from your brain."
          }
          confirmLabel="Remove source"
          busy={deletion.busy}
          onCancel={deletion.cancel}
          onConfirm={() => void deletion.confirm()}
        >
          {deletion.problem && <Notice tone="bad">{deletion.problem}</Notice>}
        </ConfirmDialog>
      )}
    </>
  );
}

/** What kinds of source are in the brain: one bar, five kinds at most, then "other". */
function Mix({ kinds }: { kinds: readonly { kind: string; n: number }[] }) {
  const sorted = [...kinds].filter((k) => k.n > 0).sort((a, b) => b.n - a.n);
  if (sorted.length < 2) return null;
  const top = sorted.slice(0, sorted.length > 5 ? 4 : 5).map((k, i) => ({ ...k, colour: `var(--s${i + 1})` }));
  const rest = sorted.slice(top.length).reduce((n, k) => n + k.n, 0);
  const parts = rest ? [...top, { kind: "other", n: rest, colour: "var(--ref)" }] : top;
  const words = (p: { kind: string; n: number }) => `${p.kind}, ${p.n.toLocaleString()} ${p.n === 1 ? "source" : "sources"}`;
  return (
    <div className="flex flex-col gap-1.5">
      <div role="img" aria-label={`Sources by kind: ${parts.map(words).join("; ")}`} className="flex h-2.5 gap-0.5">
        {parts.map((p) => (
          <span key={p.kind} title={words(p)} className="min-w-1 rounded-[3px]" style={{ flex: `${p.n} 1 0%`, background: p.colour }} />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink2 tabular-nums">
        {parts.map((p) => (
          <span key={p.kind} className="inline-flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-[2px]" style={{ background: p.colour }} />
            {words(p)}
          </span>
        ))}
      </div>
    </div>
  );
}
