"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ChartNoAxesColumn, Eye, Grid3x3, Image as ImageIcon, LayoutGrid, LoaderCircle, Plus, Search, Trash2, Upload } from "lucide-react";
import { Blank, DOTS, DetailHead, DetailRows, DetailSection, FOCUS, Notice, Picture, ToolLinks, frame, ownPicture, plural } from "@/components/carousels/parts";
import { useNarrow } from "@/components/dashboard/useNarrow";
import { useViewParam } from "@/components/dashboard/useViewParam";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Pager } from "@/components/ui/Pager";
import { Frame } from "@/components/v2/Frame";
import { PageTools } from "@/components/v2/PageTools";
import type { ThumbTemplate } from "@/lib/thumbs/types";
import { DiscoverThumbs } from "./DiscoverThumbs";
import { THUMB_LINKS } from "./links";

/**
 * Thumb AI — the template library.
 *
 * A thumbnail generator is only as good as what you point it at, so the library comes
 * first: seed it from your own files, or from the thumbnails already working on YouTube
 * for your topic. Generation reads from here.
 *
 * Images are mirrored into SEOFY_DATA_DIR and served via /api/thumbs/file — never public/,
 * which Next only serves as it was at build time, so everything a user added would 404.
 *
 * Opening this page, and its other views (a contact sheet, and the most-viewed templates), only
 * reads the library. The paid search runs only from its own Search button (DiscoverThumbs).
 */

const VIEWS = ["library", "sheet", "views"] as const;
const PER_PAGE = 20;
/** How many "Most viewed" shows. */
const TOP = 12;

export function ThumbsView() {
  const [templates, setTemplates] = useState<ThumbTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [topic, setTopic] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [asking, setAsking] = useState<ThumbTemplate | null>(null);
  const [view, setView] = useViewParam(VIEWS, "library");
  const narrow = useNarrow();
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const json = await fetch("/api/thumbs/templates", { cache: "no-store" }).then((r) => r.json());
      setTemplates(json?.templates ?? []);
    } catch {
      setNote("Couldn't load your library.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // A new search must not leave you stranded on a page that no longer exists.
  useEffect(() => setPage(0), [filter, topic]);

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    setNote(null);
    const form = new FormData();
    // Many files in one submit: seeding a library means a folder, not one image.
    for (const file of Array.from(files)) form.append("file", file);
    try {
      const json = await fetch("/api/thumbs/upload", { method: "POST", body: form }).then((r) => r.json());
      if (json?.failed?.length) setNote(`Added ${json.savedCount}. Skipped ${json.failed.length} (not an image, or too large).`);
      await load();
    } catch {
      setNote("Upload failed.");
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  /** Asked first, in the dialog below. */
  const remove = async (t: ThumbTemplate) => {
    setAsking(null);
    setTemplates((current) => current.filter((x) => x.id !== t.id));
    try {
      await fetch(`/api/thumbs/templates/${encodeURIComponent(t.id)}`, { method: "DELETE" });
    } catch {
      /* the row is already gone from the UI */
    }
  };

  const topics = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of templates) if (t.topic?.trim()) counts.set(t.topic.trim(), (counts.get(t.topic.trim()) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]);
  }, [templates]);
  // The last template on a topic may have just been removed.
  const on = topics.some(([name]) => name === topic) ? topic : null;

  const q = filter.trim();
  const matched = templates.filter(
    (t) => (!on || t.topic?.trim() === on) && (!q || `${t.name} ${t.channel ?? ""} ${t.topic ?? ""}`.toLowerCase().includes(q.toLowerCase())),
  );
  const pageCount = Math.max(1, Math.ceil(matched.length / PER_PAGE));
  const at = Math.min(page, pageCount - 1);
  const shown = matched.slice(at * PER_PAGE, (at + 1) * PER_PAGE);
  const ranked = matched.filter((t) => typeof t.views === "number" && t.views > 0).sort((a, b) => (b.views ?? 0) - (a.views ?? 0));
  const top = ranked.slice(0, TOP);

  const inspecting = view !== "library" && templates.length > 0;
  const listed = view === "views" ? top : shown;
  const sel = templates.find((t) => t.id === picked) ?? (narrow ? undefined : listed[0]);

  return (
    <>
      <PageTools
        views={
          templates.length
            ? [
                { value: "library", label: "Library", icon: LayoutGrid },
                { value: "sheet", label: "Contact sheet", icon: Grid3x3 },
                { value: "views", label: "Most viewed", icon: ChartNoAxesColumn },
              ]
            : undefined
        }
        view={view}
        onView={setView}
        ask="Which of my thumbnail templates should I use for my next video, and why?"
      />
      <Frame
        title="Thumb AI"
        subtitle="Build a library of thumbnails that work, then generate your own from them. Upload your own, or pull the most-viewed thumbnails for any topic."
        tabs={<ToolLinks label="Thumb AI pages" links={THUMB_LINKS} current="/ai/thumbnails" />}
        inspector={
          inspecting && (sel || !narrow) ? (
            sel ? (
              <Details template={sel} onRemove={() => setAsking(sel)} onClose={narrow ? () => setPicked(null) : undefined} />
            ) : (
              <>
                <DetailHead kind="Template" name="Nothing selected" />
                <DetailSection>
                  <p className="text-ink2">Choose a template to see where it came from.</p>
                </DetailSection>
              </>
            )
          ) : null
        }
        inspectorLabel="Selected template"
        className="text-xs"
      >
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" aria-haspopup="dialog" onClick={() => setDiscovering(true)} className="rn-btn">
            <span aria-hidden className="flex">
              <BrandIcon name="youtube" size={16} showTitle={false} />
            </span>
            Fetch from top videos
          </button>
          <button type="button" onClick={() => fileInput.current?.click()} disabled={uploading} className="rn-btn">
            {uploading ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Upload aria-hidden />}
            {uploading ? "Uploading…" : "Upload your own"}
          </button>
          <input ref={fileInput} type="file" accept="image/*" multiple onChange={(e) => void upload(e.target.files)} className="hidden" />

          {templates.length > 0 && (
            <label className="relative ml-auto block w-60">
              <span className="sr-only">Filter your library</span>
              <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink3" />
              <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter your library" className="rn-in pl-8" />
            </label>
          )}
          <Link href="/ai/thumbnails/new" className={`rn-btn rn-btn-pri ${templates.length ? "" : "ml-auto"}`}>
            <Plus aria-hidden /> New thumbnail
          </Link>
        </div>

        {topics.length > 1 && (
          <div role="group" aria-label="Topic" className="flex flex-wrap gap-1.5">
            <button type="button" aria-pressed={!on} onClick={() => setTopic(null)} className={`rn-chip ${FOCUS}`}>
              All topics <span className="text-ink3 tabular-nums">{templates.length}</span>
            </button>
            {topics.map(([name, count]) => (
              <button key={name} type="button" aria-pressed={on === name} onClick={() => setTopic(name)} className={`rn-chip max-w-64 ${FOCUS}`}>
                <span className="truncate">{name}</span> <span className="text-ink3 tabular-nums">{count}</span>
              </button>
            ))}
          </div>
        )}

        {note && <Notice onDismiss={() => setNote(null)}>{note}</Notice>}

        {loading ? (
          <Blank icon={LoaderCircle} role="status">
            <p>Loading your library…</p>
          </Blank>
        ) : templates.length === 0 ? (
          <Blank icon={ImageIcon} title="Your template library is empty">
            <p className="max-w-[52ch]">
              Pull the most-viewed thumbnails for a topic, or upload thumbnails you already like. These become the reference designs your generated
              thumbnails are built from.
            </p>
          </Blank>
        ) : matched.length === 0 ? (
          <Blank>
            <p>No templates match. Try another word or topic.</p>
          </Blank>
        ) : view === "views" ? (
          <MostViewed top={top} total={ranked.length} uploads={matched.length - ranked.length} sel={sel?.id} onPick={setPicked} />
        ) : (
          <>
            <p aria-live="polite" className="text-ink2 tabular-nums">
              {plural(matched.length, "template")}
              {q && ` matching “${q}”`}
              {pageCount > 1 && ` · page ${at + 1} of ${pageCount}`}
            </p>
            {view === "sheet" ? (
              <div className={`rounded-lg border border-line p-5 ${DOTS}`}>
                <ul className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-5">
                  {shown.map((t) => (
                    <li key={t.id}>
                      <button
                        type="button"
                        aria-pressed={t.id === sel?.id}
                        onClick={() => setPicked(t.id)}
                        className={`flex w-full cursor-pointer flex-col gap-2 rounded-sm text-left ${FOCUS}`}
                      >
                        <Picture src={ownPicture(t.cover)} className={`block aspect-video w-full object-cover ${frame(t.id === sel?.id)}`} />
                        <span className="flex min-w-0 flex-col gap-0.5">
                          <span className="line-clamp-2 text-ink">{t.name}</span>
                          <Origin t={t} />
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-4">
                {shown.map((t) => (
                  <li key={t.id} className="flex flex-col overflow-hidden rounded-lg border border-line bg-panel">
                    <div className="relative">
                      <Picture src={ownPicture(t.cover)} className="block aspect-video w-full object-cover" />
                      <span className="absolute top-2 left-2 flex items-center gap-1.5 rounded-[5px] bg-panel px-1.5 text-[11px] leading-5 text-ink">
                        {t.origin === "youtube" && (
                          <span aria-hidden className="flex">
                            <BrandIcon name="youtube" size={14} showTitle={false} />
                          </span>
                        )}
                        {t.origin === "youtube" ? "YouTube" : "Upload"}
                      </span>
                      <button
                        type="button"
                        onClick={() => setAsking(t)}
                        aria-haspopup="dialog"
                        aria-label={`Remove ${t.name} from your library`}
                        title="Remove from library"
                        className="rn-btn rn-btn-icon rn-btn-sm absolute top-2 right-2 bg-panel"
                      >
                        <Trash2 aria-hidden />
                      </button>
                    </div>
                    <div className="flex flex-1 flex-col gap-2 px-3 pt-2.5 pb-3">
                      <p title={t.name} className="line-clamp-2 font-medium text-ink">
                        {t.name}
                      </p>
                      <p className="flex min-h-4 items-center justify-between gap-2 text-[11px] text-ink2">
                        <span className="truncate">{t.channel}</span>
                        {typeof t.views === "number" && (
                          <span className="flex shrink-0 items-center gap-1 tabular-nums">
                            <Eye aria-hidden className="size-3" /> {t.views.toLocaleString("en-US")} views
                          </span>
                        )}
                      </p>
                      <Link href={`/ai/thumbnails/new?template=${encodeURIComponent(t.id)}`} aria-label={`Use this template: ${t.name}`} className="rn-btn mt-auto">
                        Use this template
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <Pager page={at} pageCount={pageCount} onChange={setPage} />
          </>
        )}
      </Frame>

      <DiscoverThumbs open={discovering} onClose={() => setDiscovering(false)} onAdded={() => void load()} />
      {asking && (
        <ConfirmDialog
          title={`Remove “${asking.name}” from your library?`}
          confirmLabel="Remove"
          onCancel={() => setAsking(null)}
          onConfirm={() => void remove(asking)}
        />
      )}
    </>
  );
}

const short = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

function Origin({ t }: { t: ThumbTemplate }) {
  if (t.origin !== "youtube") return <span className="text-[11px] text-ink2">Upload</span>;
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-ink2">
      <span aria-hidden className="flex shrink-0">
        <BrandIcon name="youtube" size={14} showTitle={false} />
      </span>
      <span className="truncate">{[t.channel, typeof t.views === "number" && `${short.format(t.views)} views`].filter(Boolean).join(" · ") || "YouTube"}</span>
    </span>
  );
}

/** YouTube templates by views, on one scale. Uploads have no view count. */
function MostViewed({ top, total, uploads, sel, onPick }: { top: ThumbTemplate[]; total: number; uploads: number; sel: string | undefined; onPick: (id: string) => void }) {
  if (!top.length) {
    return (
      <Blank icon={ChartNoAxesColumn} title="No view counts yet">
        <p className="max-w-[52ch]">Only thumbnails fetched from YouTube have a view count. Uploads don’t.</p>
      </Blank>
    );
  }
  const most = top[0].views ?? 1;
  return (
    <section aria-labelledby="most-viewed" className="overflow-hidden rounded-lg border border-line bg-panel">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
        <h2 id="most-viewed" className="font-semibold text-ink">
          {total > top.length ? `The ${top.length} most-viewed templates` : "Templates by views"}
        </h2>
        {uploads > 0 && <span className="text-[11px] text-ink2">Uploads have no view count, so they are left out</span>}
      </div>
      <ol>
        {top.map((t) => (
          <li key={t.id} className="border-t border-line first:border-t-0">
            <button
              type="button"
              aria-pressed={t.id === sel}
              aria-label={`${t.name}, ${(t.views ?? 0).toLocaleString("en-US")} views`}
              title={`${t.name}: ${(t.views ?? 0).toLocaleString("en-US")} views`}
              onClick={() => onPick(t.id)}
              className={`flex w-full cursor-pointer items-center gap-3 px-4 py-2 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${t.id === sel ? "bg-tint" : "hover:bg-raise"}`}
            >
              <Picture src={ownPicture(t.cover)} className="block aspect-video w-24 shrink-0 object-cover" />
              <span className="flex min-w-0 flex-1 flex-col gap-2">
                <span className="flex items-baseline justify-between gap-3">
                  <span className="truncate font-medium text-ink">{t.name}</span>
                  <span className="shrink-0 text-ink tabular-nums">{(t.views ?? 0).toLocaleString("en-US")}</span>
                </span>
                <span aria-hidden className="block h-1.5 w-full overflow-hidden rounded-full bg-line">
                  <span className="block h-full rounded-r-full bg-s1" style={{ width: `${((t.views ?? 0) / most) * 100}%` }} />
                </span>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Details({ template: t, onRemove, onClose }: { template: ThumbTemplate; onRemove: () => void; onClose?: () => void }) {
  return (
    <>
      <DetailHead kind={t.origin === "youtube" ? "YouTube" : "Upload"} name={t.name} onClose={onClose} />
      <DetailSection>
        <Picture src={ownPicture(t.cover)} alt={`The thumbnail “${t.name}”`} className="block aspect-video w-full object-cover" eager />
        <DetailRows
          rows={[
            ["Topic", t.topic],
            ["Channel", t.channel],
            ["Views", typeof t.views === "number" ? t.views.toLocaleString("en-US") : ""],
          ]}
        />
      </DetailSection>
      <DetailSection title="Actions">
        <Link href={`/ai/thumbnails/new?template=${encodeURIComponent(t.id)}`} className="rn-btn rn-btn-pri w-full">
          Use this template
        </Link>
        <button type="button" onClick={onRemove} aria-haspopup="dialog" className="rn-btn w-full text-danger">
          <Trash2 aria-hidden /> Remove from library…
        </button>
      </DetailSection>
    </>
  );
}
