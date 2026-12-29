"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { GalleryHorizontalEnd, Images, LoaderCircle, Plus, Rows3, Search, Trash2 } from "lucide-react";
import { useNarrow } from "@/components/dashboard/useNarrow";
import { useViewParam } from "@/components/dashboard/useViewParam";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Pager } from "@/components/ui/Pager";
import { Frame } from "@/components/v2/Frame";
import { PageTools } from "@/components/v2/PageTools";
import { docStyle } from "@/lib/carousels/preset-style";
import type { CarouselRatio } from "@/lib/carousels/types";
import type { CarouselListItem, EditorDoc } from "@/lib/carousels/useCarousels";
import { Cover } from "./Cover";
import { RATIO } from "./EditorViews";
import { Blank, CAROUSEL_LINKS, DetailHead, DetailRows, DetailSection, FOCUS, Meter, ToolLinks, frame, ownPicture, plural, shortDate } from "./parts";
import { stopPainting } from "./painting";
import { SlideFrame } from "./SlideFrame";

/**
 * Every saved carousel (/ai/carousels/recent): their covers, or every slide of each one with a details
 * panel beside them. Opening this page or changing its view only reads what's saved on this computer.
 */

const VIEWS = ["covers", "slides"] as const;
const PER_PAGE = 20;
const SIZES: { value: CarouselRatio; label: string }[] = [
  { value: "4:5", label: "Portrait 4:5" },
  { value: "1:1", label: "Square 1:1" },
  { value: "9:16", label: "Story 9:16" },
];

const nameOf = (c: Pick<CarouselListItem, "title">) => c.title || "Untitled carousel";
/** Changes when the carousel does, so its slides are read again. */
const stamp = (c: CarouselListItem) => `${c.id} ${c.updatedAt ?? ""}`;

/** Reads each carousel's slides, one carousel at a time. `null` means it couldn't be read. */
function useSlidesOf(list: readonly CarouselListItem[], on: boolean): Map<string, EditorDoc | null> {
  const [docs, setDocs] = useState<Map<string, EditorDoc | null>>(() => new Map());
  const next = on ? list.find((c) => !docs.has(stamp(c))) : undefined;
  const key = next ? stamp(next) : "";
  const id = next?.id;
  useEffect(() => {
    if (!id) return;
    let live = true;
    void fetch(`/api/carousels/${id}`, { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ doc?: EditorDoc }>) : null))
      .catch(() => null)
      .then((json) => {
        if (live) setDocs((now) => new Map(now).set(key, json?.doc ?? null));
      });
    return () => {
      live = false;
    };
  }, [id, key]);
  return docs;
}

export function CarouselsRecent() {
  // null means it's still loading, which isn't the same as having none.
  const [carousels, setCarousels] = useState<CarouselListItem[] | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [asking, setAsking] = useState<CarouselListItem | null>(null);
  const [page, setPage] = useState(0);
  const [query, setQuery] = useState("");
  const [size, setSize] = useState<CarouselRatio | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [view, setView] = useViewParam(VIEWS, "covers");
  const narrow = useNarrow();

  const load = useCallback(async () => {
    const json = (await fetch("/api/carousels/job", { cache: "no-store" })
      .then((r) => r.json())
      .catch(() => null)) as { carousels?: CarouselListItem[] } | null;
    setCarousels(json?.carousels ?? []);
  }, []);

  useEffect(() => {
    void Promise.resolve().then(() => load());
  }, [load]);

  const all = useMemo(() => carousels ?? [], [carousels]);
  const matched = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter((c) => (!size || c.ratio === size) && (!q || (c.title ?? "").toLowerCase().includes(q)));
  }, [all, query, size]);
  const pageCount = Math.max(1, Math.ceil(matched.length / PER_PAGE));
  // The last one on a page may have just been deleted.
  const at = Math.min(page, pageCount - 1);
  const shown = useMemo(() => matched.slice(at * PER_PAGE, (at + 1) * PER_PAGE), [matched, at]);
  useEffect(() => setPage(0), [query, size]);

  const slides = view === "slides";
  const docs = useSlidesOf(shown, slides);
  const sel = all.find((c) => c.id === picked) ?? (narrow ? undefined : shown[0]);

  /** Asked first, in the dialog below. */
  const remove = useCallback(
    async (id: string) => {
      setAsking(null);
      setDeleting(id);
      // Or a run that's still going could start, and pay for, another image for it.
      stopPainting(id);
      try {
        await fetch(`/api/carousels/${id}`, { method: "DELETE" });
        await load();
      } finally {
        setDeleting(null);
      }
    },
    [load],
  );

  return (
    <>
      <PageTools
        views={
          all.length
            ? [
                { value: "covers", label: "Covers", icon: GalleryHorizontalEnd },
                { value: "slides", label: "All slides", icon: Rows3 },
              ]
            : undefined
        }
        view={view}
        onView={setView}
        ask="Which of my carousels should I finish or reuse next?"
      />
      <Frame
        title="Recent carousels"
        subtitle="Every carousel you've created is saved here. Open one to pick up where you left off."
        tabs={<ToolLinks label="Carousels pages" links={CAROUSEL_LINKS} current="/ai/carousels/recent" />}
        inspector={
          slides && all.length > 0 && (sel || !narrow) ? (
            sel ? (
              <Details
                carousel={sel}
                doc={docs.get(stamp(sel))}
                busy={deleting === sel.id}
                onDelete={() => setAsking(sel)}
                onClose={narrow ? () => setPicked(null) : undefined}
              />
            ) : (
              <DetailHead kind="Carousel" name="Nothing selected" />
            )
          ) : null
        }
        inspectorLabel="Selected carousel"
        className="text-xs"
      >
        {carousels === null ? (
          <Blank icon={LoaderCircle} role="status">
            <p>Loading your carousels…</p>
          </Blank>
        ) : all.length === 0 ? (
          <Blank icon={Images}>
            <p>No carousels yet.</p>
            <Link href="/ai/carousels" className="rn-btn rn-btn-pri">
              <Plus aria-hidden /> Create your first
            </Link>
          </Blank>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <label className="relative block min-w-56 flex-1">
                <span className="sr-only">Search by title</span>
                <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink3" />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by title" className="rn-in pl-8" />
              </label>
              <span aria-live="polite" className="text-ink2 tabular-nums">
                {plural(matched.length, "carousel")}
                {pageCount > 1 && ` · page ${at + 1} of ${pageCount}`}
              </span>
              <Link href="/ai/carousels" className="rn-btn rn-btn-pri">
                <Plus aria-hidden /> New carousel
              </Link>
            </div>

            <div role="group" aria-label="Size" className="flex flex-wrap gap-1.5">
              <button type="button" aria-pressed={!size} onClick={() => setSize(null)} className={`rn-chip ${FOCUS}`}>
                All sizes <span className="text-ink3 tabular-nums">{all.length}</span>
              </button>
              {SIZES.map((s) => (
                <button key={s.value} type="button" aria-pressed={size === s.value} onClick={() => setSize(s.value)} className={`rn-chip ${FOCUS}`}>
                  {s.label} <span className="text-ink3 tabular-nums">{all.filter((c) => c.ratio === s.value).length}</span>
                </button>
              ))}
            </div>

            {shown.length === 0 ? (
              <Blank>
                <p>No carousels match. Try another title or size.</p>
              </Blank>
            ) : slides ? (
              <>
                <ul className="flex flex-col gap-2">
                  {shown.map((c) => (
                    <li key={c.id}>
                      <Strip carousel={c} doc={docs.get(stamp(c))} on={c.id === sel?.id} onPick={() => setPicked(c.id)} />
                    </li>
                  ))}
                </ul>
                <p className="text-[11px] text-ink2">Dashed slides have no image yet.</p>
              </>
            ) : (
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-x-4 gap-y-[18px]">
                {shown.map((c) => (
                  <li key={c.id} className="relative">
                    <Link href={`/ai/carousels/${c.id}`} className={`group flex flex-col gap-2 rounded-sm ${FOCUS}`}>
                      <Cover carousel={c} className="rounded-md border border-line2 group-hover:border-acc" />
                      <span className="flex flex-col gap-0.5">
                        <span title={nameOf(c)} className="truncate font-medium text-ink">
                          {nameOf(c)}
                        </span>
                        <span className="truncate text-[11px] text-ink2">
                          {[`${c.slideCount} slides`, c.ratio, shortDate(c.updatedAt)].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                    </Link>
                    <button
                      type="button"
                      onClick={() => setAsking(c)}
                      disabled={deleting === c.id}
                      aria-haspopup="dialog"
                      aria-label={`Delete ${nameOf(c)}`}
                      title="Delete"
                      className="rn-btn rn-btn-icon rn-btn-sm absolute top-1.5 right-1.5 bg-panel"
                    >
                      {deleting === c.id ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Trash2 aria-hidden />}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <Pager page={at} pageCount={pageCount} onChange={setPage} />
          </>
        )}
      </Frame>

      {asking && (
        <ConfirmDialog
          title="Delete this carousel? This can't be undone."
          detail={nameOf(asking)}
          onCancel={() => setAsking(null)}
          onConfirm={() => void remove(asking.id)}
        />
      )}
    </>
  );
}

/** How many slides have an image, once they've been read. */
const madeOf = (doc: EditorDoc | null | undefined) => (doc ? doc.slides.filter((s) => ownPicture(s.imageUrl)).length : null);

function Strip({ carousel: c, doc, on, onPick }: { carousel: CarouselListItem; doc: EditorDoc | null | undefined; on: boolean; onPick: () => void }) {
  const made = madeOf(doc);
  const images = made === null ? (doc === null ? "Couldn't be read" : "Reading its slides…") : `${made}/${doc!.slides.length} images`;
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onPick}
      aria-label={`${nameOf(c)}, ${c.slideCount} slides, ${c.ratio}, ${images}`}
      className={`flex w-full cursor-pointer items-start gap-3 overflow-hidden rounded-lg border bg-panel px-4 py-2.5 text-left hover:bg-raise ${FOCUS} ${on ? "border-acc !bg-tint" : "border-line"}`}
    >
      <span className="flex w-[168px] shrink-0 flex-col gap-0.5">
        <span className="font-medium text-ink [overflow-wrap:anywhere]">{nameOf(c)}</span>
        <span className="text-[11px] text-ink2">
          {c.slideCount} slides · {c.ratio}
        </span>
        <span className="text-[11px] text-ink2 tabular-nums">{images}</span>
      </span>
      <span className="flex min-w-0 flex-1 gap-1.5 overflow-hidden">
        {doc
          ? doc.slides.map((s) => (
              <span key={s.id} className={`block h-[72px] shrink-0 ${ownPicture(s.imageUrl) ? frame(false) : "border border-dashed border-ink3"}`} style={{ aspectRatio: RATIO[doc.ratio] }}>
                <SlideFrame slide={s} style={docStyle(doc)} ratio={doc.ratio} className="h-full w-full" />
              </span>
            ))
          : Array.from({ length: Math.min(12, c.slideCount) }, (_, i) => (
              <span key={i} className="block h-[72px] shrink-0 border border-dashed border-line2 bg-raise" style={{ aspectRatio: RATIO[c.ratio] }} />
            ))}
      </span>
    </button>
  );
}

function Details({ carousel: c, doc, busy, onDelete, onClose }: { carousel: CarouselListItem; doc: EditorDoc | null | undefined; busy: boolean; onDelete: () => void; onClose?: () => void }) {
  const made = madeOf(doc);
  const total = doc?.slides.length ?? c.slideCount;
  return (
    <>
      <DetailHead kind="Carousel" name={nameOf(c)} onClose={onClose} />
      <DetailSection title="Details">
        <DetailRows
          rows={[
            ["Slides", total],
            ["Size", c.ratio],
            ["Images", made === null ? "" : `${made} of ${total}`],
            ["Updated", shortDate(c.updatedAt)],
          ]}
        />
        {made !== null && total > 0 && <Meter value={(made / total) * 100} label={`${made} of ${total} images made`} />}
      </DetailSection>
      <DetailSection title="Actions">
        <Link href={`/ai/carousels/${c.id}`} className="rn-btn rn-btn-pri w-full">
          {made !== null && made < total ? "Finish this carousel" : "Open"}
        </Link>
        <button type="button" onClick={onDelete} disabled={busy} aria-haspopup="dialog" className="rn-btn w-full text-danger">
          {busy ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Trash2 aria-hidden />} Delete…
        </button>
      </DetailSection>
    </>
  );
}
