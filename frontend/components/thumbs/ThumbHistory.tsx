"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Grid3x3, ImageOff, LoaderCircle, Plus, Rows3, Search, Trash2 } from "lucide-react";
import { Blank, DOTS, DetailHead, DetailRows, DetailSection, FOCUS, Picture, ToolLinks, frame, ownPicture, plural } from "@/components/carousels/parts";
import { useNarrow } from "@/components/dashboard/useNarrow";
import { useViewParam } from "@/components/dashboard/useViewParam";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Pager } from "@/components/ui/Pager";
import { Frame } from "@/components/v2/Frame";
import { PageTools } from "@/components/v2/PageTools";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark, type StatusTone } from "@/components/v2/StatusMark";
import type { ThumbProject } from "@/lib/thumbs/types";
import { THUMB_LINKS } from "./links";

/**
 * Every thumbnail generation, newest first.
 *
 * Paginated in SQL rather than by slicing a full read: each project carries its variants,
 * so fetching them all would grow without bound as the history does.
 */

const PER_PAGE = 12;
const VIEWS = ["runs", "sheet"] as const;

/** A ready one needs no mark. */
const STATUS: Partial<Record<ThumbProject["status"], { tone: StatusTone; word: string }>> = {
  draft: { tone: "off", word: "Draft" },
  generating: { tone: "mid", word: "Generating" },
  error: { tone: "bad", word: "Error" },
};

const nameOf = (p: ThumbProject) => p.title || "Untitled";
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

export function ThumbHistory() {
  const [projects, setProjects] = useState<ThumbProject[]>([]);
  const [page, setPage] = useState(0);
  const [pageCount, setPageCount] = useState(1);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [asking, setAsking] = useState<ThumbProject | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [view, setView] = useViewParam(VIEWS, "runs");
  const narrow = useNarrow();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), perPage: String(PER_PAGE) });
      if (search.trim()) params.set("q", search.trim());
      const json = await fetch(`/api/thumbs/projects?${params}`, { cache: "no-store" }).then((r) => r.json());
      setProjects(json?.projects ?? []);
      setPageCount(json?.pageCount ?? 1);
      setTotal(json?.total ?? 0);
    } catch {
      /* an empty history is the honest fallback */
    } finally {
      setLoading(false);
    }
  }, [page, search]);

  useEffect(() => {
    void load();
  }, [load]);

  // A new search must not leave you on a page that no longer exists.
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(query);
      setPage(0);
    }, 300);
    return () => clearTimeout(t);
  }, [query]);

  /** Asked first, in the dialog below. */
  const remove = async (p: ThumbProject) => {
    setAsking(null);
    setDeleting(p.id);
    try {
      await fetch(`/api/thumbs/projects/${p.id}`, { method: "DELETE" });
      await load();
    } catch {
      /* the row stays until the next reload */
    } finally {
      setDeleting(null);
    }
  };

  const sheet = view === "sheet";
  const sel = projects.find((p) => p.id === picked) ?? (narrow ? undefined : projects[0]);

  return (
    <>
      <PageTools
        views={
          projects.length
            ? [
                { value: "runs", label: "Generations", icon: Rows3 },
                { value: "sheet", label: "Contact sheet", icon: Grid3x3 },
              ]
            : undefined
        }
        view={view}
        onView={setView}
        ask="Which of my generated thumbnails should I use, and what would you improve?"
      />
      <Frame
        title="Thumbnail history"
        subtitle="Every generation you've run, with all of its variations. Open one to customise or generate more."
        tabs={<ToolLinks label="Thumb AI pages" links={THUMB_LINKS} current="/ai/thumbnails/history" />}
        inspector={
          sheet && projects.length > 0 && (sel || !narrow) ? (
            sel ? (
              <Details project={sel} busy={deleting === sel.id} onDelete={() => setAsking(sel)} onClose={narrow ? () => setPicked(null) : undefined} />
            ) : (
              <DetailHead kind="Generation" name="Nothing selected" />
            )
          ) : null
        }
        inspectorLabel="Selected generation"
        className="text-xs"
      >
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative block min-w-56 flex-1">
            <span className="sr-only">Search by headline</span>
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink3" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by headline" className="rn-in pl-8" />
          </label>
          {/* Nothing until the list has loaded: "0 generations" would be wrong. */}
          <span aria-live="polite" className="text-ink2 tabular-nums">
            {!(loading && !projects.length) && `${plural(total, "generation")}${pageCount > 1 ? ` · page ${page + 1} of ${pageCount}` : ""}`}
          </span>
          <Link href="/ai/thumbnails/new" className="rn-btn rn-btn-pri">
            <Plus aria-hidden /> New
          </Link>
        </div>

        {loading && projects.length === 0 ? (
          <Blank icon={LoaderCircle} role="status">
            <p>Loading your generations…</p>
          </Blank>
        ) : projects.length === 0 ? (
          <Blank icon={ImageOff} title={search ? "Nothing matches that search" : "No thumbnails generated yet"}>
            {!search && (
              <Link href="/ai/thumbnails/new" className="rn-btn">
                Make your first one
              </Link>
            )}
          </Blank>
        ) : (
          <>
            {sheet ? (
              <div className={`rounded-lg border border-line p-5 ${DOTS}`}>
                <ul className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-5">
                  {projects.flatMap((p) =>
                    (p.variants.length ? p.variants : [null]).map((v, i) => {
                      const on = p.id === sel?.id;
                      const label = v ? `${nameOf(p)}, ${i + 1}` : nameOf(p);
                      return (
                        <li key={v?.id ?? p.id}>
                          <span title={label} className={`mb-1.5 block truncate text-[11px] leading-4 ${on ? "text-acc-ink" : "text-ink3"}`}>
                            {label}
                          </span>
                          <button
                            type="button"
                            aria-pressed={on}
                            aria-label={v ? `${nameOf(p)}, variation ${i + 1}` : `${nameOf(p)}, no images`}
                            onClick={() => setPicked(p.id)}
                            className={`block w-full cursor-pointer ${FOCUS} ${frame(on)}`}
                          >
                            <Picture src={ownPicture(v?.imageUrl)} className="block aspect-video w-full object-cover" stand={<NoImages className="aspect-video w-full" />} />
                          </button>
                        </li>
                      );
                    }),
                  )}
                </ul>
              </div>
            ) : (
              <ul className="flex flex-col gap-2">
                {projects.map((p) => {
                  const status = STATUS[p.status];
                  return (
                    <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border border-line bg-panel px-3.5 py-2.5">
                      <div className="flex shrink-0 gap-1.5">
                        {p.variants.slice(0, 4).map((v) => (
                          <Picture key={v.id} src={ownPicture(v.imageUrl)} className="block h-14 w-[100px] object-cover max-[1060px]:w-20" />
                        ))}
                        {p.variants.length === 0 && <NoImages className="h-14 w-[100px]" />}
                        {p.variants.length > 4 && <span className="flex h-14 w-[42px] items-center justify-center bg-raise font-medium text-ink">+{p.variants.length - 4}</span>}
                      </div>

                      <div className="min-w-56 flex-1">
                        <Link href={`/ai/thumbnails/${p.id}`} title={nameOf(p)} className={`block max-w-fit truncate rounded-sm text-[13px] leading-5 font-semibold text-ink hover:text-acc-ink ${FOCUS}`}>
                          {nameOf(p)}
                        </Link>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-4 text-ink2">
                          <span>{[when(p.updatedAt), plural(p.variants.length, "variation"), p.spec.aspectRatio].join(" · ")} ·</span>
                          <Model project={p} />
                          {status && <StatusMark tone={status.tone}>{status.word}</StatusMark>}
                        </div>
                        {p.status === "error" && p.error && (
                          <p title={p.error} className="mt-1 truncate text-[11px] text-ink2">
                            {p.error}
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <Link href={`/ai/thumbnails/${p.id}`} aria-label={`Open ${nameOf(p)}`} className="rn-btn">
                          Open
                        </Link>
                        <button
                          type="button"
                          onClick={() => setAsking(p)}
                          disabled={deleting === p.id}
                          aria-haspopup="dialog"
                          aria-label={`Delete ${nameOf(p)}`}
                          title="Delete"
                          className="rn-btn rn-btn-quiet rn-btn-icon"
                        >
                          {deleting === p.id ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Trash2 aria-hidden />}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            <Pager page={page} pageCount={pageCount} onChange={setPage} />
          </>
        )}
      </Frame>

      {asking && (
        <ConfirmDialog
          title={`Delete “${nameOf(asking)}” and its ${asking.variants.length} image(s)?`}
          onCancel={() => setAsking(null)}
          onConfirm={() => void remove(asking)}
        />
      )}
    </>
  );
}

function Model({ project }: { project: ThumbProject }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <SiteIcon site={project.spec.provider === "openrouter" ? "openrouter.ai" : "openai.com"} size={14} />
      <span className="truncate">{project.spec.modelId}</span>
    </span>
  );
}

function NoImages({ className }: { className: string }) {
  return <span className={`flex items-center justify-center border border-dashed border-line2 bg-raise text-[11px] text-ink2 ${className}`}>No images</span>;
}

function Details({ project: p, busy, onDelete, onClose }: { project: ThumbProject; busy: boolean; onDelete: () => void; onClose?: () => void }) {
  const status = STATUS[p.status];
  return (
    <>
      <DetailHead kind="Generation" name={nameOf(p)} onClose={onClose} />
      <DetailSection title="Details">
        <DetailRows
          rows={[
            ["Variations", p.variants.length],
            ["Aspect ratio", p.spec.aspectRatio],
            ["Model", <Model key="model" project={p} />],
            ["Updated", when(p.updatedAt)],
            ["Status", status && <StatusMark tone={status.tone}>{status.word}</StatusMark>],
          ]}
        />
        {p.status === "error" && p.error && <p className="text-ink2 [overflow-wrap:anywhere]">{p.error}</p>}
      </DetailSection>
      <DetailSection title="Actions">
        <Link href={`/ai/thumbnails/${p.id}`} className="rn-btn rn-btn-pri w-full">
          Open
        </Link>
        <button type="button" onClick={onDelete} disabled={busy} aria-haspopup="dialog" className="rn-btn w-full text-danger">
          {busy ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Trash2 aria-hidden />} Delete…
        </button>
      </DetailSection>
    </>
  );
}
