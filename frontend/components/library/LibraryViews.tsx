"use client";

import { useEffect, useMemo, useState } from "react";
import { BookOpen, Film, GalleryHorizontalEnd, Grid3x3, LayoutGrid, ListTree, Rows3, Shapes, Table2, TableProperties } from "lucide-react";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import type { PageView } from "@/components/v2/PageTools";
import { SiteText } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import type { LibraryItem } from "@/lib/library/types";
import {
  TIMELINE_LANES,
  absoluteDate,
  amountLabel,
  collectionOf,
  excerptOf,
  extLabel,
  holdsLabel,
  kindLabel,
  laneOf,
  libraryPicture,
  numberLabel,
  openTarget,
  originLabel,
  packOf,
  pagesLabel,
  pdfPages,
  readableExcerpt,
  shapeOf,
  tablePreview,
  timeAgo,
  timelineOf,
  type LibrarySectionKey,
} from "./format";
import { KindChip, kindIcon } from "./icons";
import { ItemMenu, OpenLink } from "./LibraryTile";
import { Glyph, LargeTable, SafeImg, TilePreview } from "./Previews";

/**
 * The Library's other views, all drawn from the files that are loaded. Tiles is always the usual
 * one. Nothing here opens a file: pictures and text come from the small preview each file carries.
 */

export const LIBRARY_VIEWS = ["tiles", "table", "timeline", "pages", "reading", "sheet", "shapes", "strips", "covers", "grids", "book"] as const;
export type LibraryViewKey = (typeof LIBRARY_VIEWS)[number];

const VIEW: Record<LibraryViewKey, PageView<LibraryViewKey>> = {
  tiles: { value: "tiles", label: "Tiles", icon: LayoutGrid },
  table: { value: "table", label: "Table", icon: Table2 },
  timeline: { value: "timeline", label: "Timeline", icon: ListTree },
  pages: { value: "pages", label: "Pages", icon: Rows3 },
  reading: { value: "reading", label: "Reading", icon: BookOpen },
  sheet: { value: "sheet", label: "Contact sheet", icon: Grid3x3 },
  shapes: { value: "shapes", label: "Shapes", icon: Shapes },
  strips: { value: "strips", label: "Filmstrips", icon: Film },
  covers: { value: "covers", label: "Covers", icon: GalleryHorizontalEnd },
  grids: { value: "grids", label: "Grids", icon: Grid3x3 },
  book: { value: "book", label: "Workbook", icon: TableProperties },
};

/** Each tab's views, in the design's order. */
export const SECTION_VIEWS: Record<LibrarySectionKey, PageView<LibraryViewKey>[]> = {
  all: [VIEW.tiles, VIEW.table, VIEW.timeline],
  docs: [VIEW.tiles, VIEW.pages, VIEW.reading],
  pdfs: [VIEW.tiles, VIEW.covers, VIEW.table],
  spreadsheets: [VIEW.tiles, VIEW.grids, VIEW.book],
  images: [VIEW.tiles, VIEW.sheet, VIEW.shapes],
  carousels: [VIEW.tiles, VIEW.strips, VIEW.covers, VIEW.table],
};

/** Views that fill the window, with areas of their own that scroll. */
export const FILLS: ReadonlySet<LibraryViewKey> = new Set(["reading", "book"]);

interface ViewProps {
  items: LibraryItem[];
  now: number;
  /** The key of the file in the details panel. */
  on: string | null;
  onPick: (item: LibraryItem) => void;
  onDelete: (item: LibraryItem) => void;
}

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";
const DOTS = "bg-[radial-gradient(var(--dots)_1px,transparent_1px)] bg-[size:20px_20px]";
const frame = (on: boolean) => `border ${on ? "border-acc outline outline-acc" : "border-line2"}`;

export function LibraryViewBody({ view, ...props }: ViewProps & { view: LibraryViewKey }) {
  switch (view) {
    case "table":
      return <TableOfFiles {...props} />;
    case "timeline":
      return <Timeline {...props} />;
    case "pages":
      return <Pages {...props} />;
    case "reading":
      return <Reading {...props} />;
    case "sheet":
      return <ContactSheet {...props} />;
    case "shapes":
      return <ByShape {...props} />;
    case "strips":
      return <Filmstrips {...props} />;
    case "covers":
      return <Covers {...props} />;
    case "grids":
      return <Grids {...props} />;
    case "book":
      return <Workbook {...props} />;
    default:
      return null;
  }
}

/** "Markdown, saved from a report". */
const what = (item: LibraryItem): string => {
  const from = originLabel(item);
  return `${kindLabel(item)}, ${/^(From|Saved|Uploaded)/.test(from) ? from.charAt(0).toLowerCase() + from.slice(1) : from}`;
};

const line = (item: LibraryItem, now: number): string =>
  [kindLabel(item), timeAgo(item.createdAt, now), amountLabel(item), numberLabel(item)].filter(Boolean).join(" · ");

/* ───────────────────────────── All ───────────────────────────── */

const COLUMNS: SortColumns<LibraryItem> = {
  title: (i) => i.title,
  type: (i) => kindLabel(i),
  from: (i) => originLabel(i),
  made: { value: (i) => i.createdAt || null, first: "desc" },
  size: (i) => i.bytes,
  number: (i) => (i.source === "library" ? i.seq : null),
};

function TableOfFiles({ items, on, onPick, onDelete }: ViewProps) {
  const sort = useTableSort(items, COLUMNS);
  return (
    <div className="rounded-lg border border-line bg-panel">
      <div className="overflow-x-auto">
        <table className="rn-tbl min-w-[760px]">
          <thead>
            <tr>
              <SortableTh sort={sort} col="title">Title</SortableTh>
              <SortableTh sort={sort} col="type">Type</SortableTh>
              <SortableTh sort={sort} col="from">Where it came from</SortableTh>
              <SortableTh sort={sort} col="made">Made</SortableTh>
              <SortableTh sort={sort} col="size" align="right" className="text-right">Size</SortableTh>
              <SortableTh sort={sort} col="number" align="right" className="text-right">Number</SortableTh>
              <th scope="col" className="relative w-px">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {sort.rows.map((item) => {
              const picked = item.key === on;
              const target = openTarget(item);
              return (
                <tr key={item.key} className={picked ? "[&>td]:!bg-tint" : undefined}>
                  <td className="w-2/5">
                    {/* Room for a title on one or two lines. In a small window the table scrolls sideways instead. */}
                    <span className="flex min-w-60 items-center gap-2">
                      <button type="button" aria-pressed={picked} onClick={() => onPick(item)} className={`min-w-0 flex-1 cursor-pointer rounded-sm py-1 text-left [overflow-wrap:anywhere] hover:text-acc-ink ${FOCUS}`}>
                        <SiteText untrusted>{item.title}</SiteText>
                      </button>
                      {target && (
                        <OpenLink to={target} data-tile-title aria-label={`Open ${item.title}`} className={`shrink-0 rounded-sm text-[11px] text-acc-ink hover:underline ${FOCUS}`}>
                          Open
                        </OpenLink>
                      )}
                    </span>
                  </td>
                  <td>
                    <KindChip item={item} />
                  </td>
                  <td className="text-ink2">{originLabel(item)}</td>
                  <td className="whitespace-nowrap text-ink2 tabular-nums">{absoluteDate(item.createdAt)}</td>
                  <td className="text-right whitespace-nowrap tabular-nums">{amountLabel(item)}</td>
                  <td className="text-right text-ink2 tabular-nums">{numberLabel(item)}</td>
                  <td>
                    <ItemMenu item={item} target={target} onDelete={onDelete} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Timeline({ items, on, onPick }: ViewProps) {
  const weeks = useMemo(() => timelineOf(items), [items]);
  return (
    <div className="rounded-lg border border-line bg-panel">
      <div className="overflow-x-auto">
        <table aria-label="What was made, by day and type" className="rn-tbl min-w-[760px] table-fixed">
          <thead>
            <tr>
              <th scope="col" className="w-[104px]">Day</th>
              {TIMELINE_LANES.map((l) => (
                <th key={l.key} scope="col">{l.label}</th>
              ))}
            </tr>
          </thead>
          {weeks.map((week) => (
            <tbody key={week.key}>
              <tr>
                <th scope="rowgroup" colSpan={5} className="border-t border-t-line !bg-sunk !text-xs !font-semibold !text-ink">
                  {week.label} <span className="font-normal text-ink2">{week.count === 1 ? "1 file" : `${week.count} files`}</span>
                </th>
              </tr>
              {week.days.map((day) => (
                <tr key={day.key} className="[&>td]:!bg-transparent">
                  <th scope="row" className="relative border-t border-r border-t-line border-r-line2 !pt-3 align-top !text-ink">
                    {day.label}
                    <span aria-hidden className="absolute top-[15px] -right-[5px] size-[9px] rounded-full border-2 border-ink3 bg-panel" />
                  </th>
                  {TIMELINE_LANES.map((lane) => (
                    <td key={lane.key} className="!py-1.5 !pr-1 align-top">
                      <span className="flex flex-col gap-1.5">
                        {day.items
                          .filter((i) => laneOf(i) === lane.key)
                          .map((item) => (
                            <button
                              key={item.key}
                              type="button"
                              aria-pressed={item.key === on}
                              title={absoluteDate(item.createdAt)}
                              onClick={() => onPick(item)}
                              className={`flex w-full cursor-pointer flex-col gap-0.5 rounded-[5px] border px-2 py-1.5 text-left text-ink ${item.key === on ? "border-acc bg-tint" : "border-line2 bg-raise hover:border-ink3"} ${FOCUS}`}
                            >
                              <span className="[overflow-wrap:anywhere]">
                                <SiteText untrusted>{item.title}</SiteText>
                              </span>
                              <span className="text-[11px] text-ink2">{what(item)}</span>
                            </button>
                          ))}
                      </span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </div>
  );
}

/* ───────────────────────────── Docs ───────────────────────────── */

const glyphOf = (item: LibraryItem): [string, string] =>
  item.source === "flow" ? ["AI Flow canvas", "Opens in AI Flow"] : [extLabel(item.fileName) || "Document", amountLabel(item)];

function Pages({ items, now, on, onPick }: ViewProps) {
  return (
    <section aria-label="Documents as pages" className={`rounded-lg border border-line p-5 ${DOTS}`}>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(220px,100%),1fr))] gap-x-5 gap-y-[22px]">
        {items.map((item) => {
          const excerpt = excerptOf(item.preview);
          const [label, sub] = glyphOf(item);
          return (
            <li key={item.key}>
              <button type="button" aria-pressed={item.key === on} onClick={() => onPick(item)} className={`block w-full cursor-pointer rounded-sm text-left text-xs ${FOCUS}`}>
                <span className={`block truncate pb-1.5 text-[11px] ${item.key === on ? "text-acc-ink" : "text-ink3"}`}>{line(item, now)}</span>
                <span className={`block h-72 overflow-hidden bg-panel px-[18px] py-4 ${frame(item.key === on)}`}>
                  <span className="block pb-2 text-[13px] leading-[18px] font-semibold text-ink [overflow-wrap:anywhere]">
                    <SiteText untrusted>{item.title}</SiteText>
                  </span>
                  {excerpt ? (
                    <span className="block leading-[17px] whitespace-pre-line text-ink2 [overflow-wrap:anywhere]">
                      <SiteText untrusted>{readableExcerpt(excerpt, item.title)}</SiteText>
                    </span>
                  ) : (
                    <span className="relative block h-[190px] border border-dashed border-line2 bg-raise">
                      <Glyph icon={kindIcon(item)} label={label} sub={sub} />
                    </span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Reading({ items, now, on, onPick }: ViewProps) {
  const item = items.find((i) => i.key === on) ?? items[0];
  const excerpt = item ? excerptOf(item.preview) : null;
  const target = item ? openTarget(item) : null;
  return (
    <div className="flex min-h-0 flex-1 gap-3 text-xs">
      <ul aria-label="Documents" className="w-[clamp(180px,30%,270px)] shrink-0 overflow-y-auto rounded-lg border border-line bg-panel">
        {items.map((i) => (
          <li key={i.key} className="border-t border-line first:border-t-0">
            <button
              type="button"
              aria-pressed={i.key === item?.key}
              onClick={() => onPick(i)}
              className={`flex w-full cursor-pointer flex-col gap-1 px-4 py-2.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${i.key === item?.key ? "bg-tint" : "hover:bg-raise"}`}
            >
              <span className="font-medium text-ink [overflow-wrap:anywhere]">
                <SiteText untrusted>{i.title}</SiteText>
              </span>
              <span className="text-[11px] text-ink2">{line(i, now)}</span>
            </button>
          </li>
        ))}
      </ul>
      {item && (
        <article key={item.key} tabIndex={0} aria-label={item.title} className={`min-w-0 flex-1 overflow-y-auto rounded-lg border border-line bg-panel px-[clamp(20px,4%,40px)] pt-8 pb-6 ${FOCUS}`}>
          <h2 className="text-[16px] leading-[22px] font-semibold text-ink [overflow-wrap:anywhere]">
            <SiteText untrusted>{item.title}</SiteText>
          </h2>
          {excerpt ? (
            <>
              <h3 className="mt-5 text-[11px] text-ink3">Opening text</h3>
              <p className="mt-1.5 max-w-[68ch] text-[13px] leading-[21px] whitespace-pre-line text-ink [overflow-wrap:anywhere]">
                <SiteText untrusted>{readableExcerpt(excerpt, item.title)}</SiteText>
              </p>
              <p className="mt-5 border-t border-line pt-3 text-[11px] text-ink2">
                The Library keeps the first lines as a preview. Download the {extLabel(item.fileName) || "file"} for the whole document.
              </p>
            </>
          ) : (
            <p className="mt-4 text-ink2">
              {item.source === "flow" ? "Canvases open in AI Flow." : "There is no preview of this file. Download it to open it."}
            </p>
          )}
          {target && !excerpt && item.source === "flow" && (
            <OpenLink to={target} className="rn-btn mt-3">
              Open in AI Flow
            </OpenLink>
          )}
        </article>
      )}
    </div>
  );
}

/* ───────────────────────────── Images and carousels ───────────────────────────── */

/** Every picture a file has here: a carousel's slides, a thumbnail's variants, or the image itself. */
const picturesOf = (item: LibraryItem): string[] => {
  const all = collectionOf(item.preview)?.images;
  const raw = all?.length ? all : item.cover ? [item.cover] : item.kind === "image" && item.url ? [item.url] : [];
  return raw.flatMap((src) => libraryPicture(src) ?? []);
};

/** Pictures the Library doesn't carry: it keeps the first six of a set. */
const restOf = (item: LibraryItem): number => Math.max(0, (collectionOf(item.preview)?.count ?? 0) - picturesOf(item).length);

function ContactSheet({ items, on, onPick }: ViewProps) {
  return (
    <section aria-label="Contact sheet" className="rounded-lg border border-line bg-sunk p-5">
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-x-2.5 gap-y-3.5">
        {items.flatMap((item) => {
          const pictures = picturesOf(item);
          return (pictures.length ? pictures : [""]).map((src, i, all) => {
            const name = all.length > 1 ? `${item.title}, ${i + 1} of ${all.length + restOf(item)}` : item.title;
            return (
              <li key={`${item.key} ${i}`}>
                <button type="button" aria-pressed={item.key === on} aria-label={name} title={name} onClick={() => onPick(item)} className={`flex w-full cursor-pointer flex-col gap-1 rounded-sm text-left ${FOCUS}`}>
                  <span className={`relative flex h-24 w-full items-center justify-center overflow-hidden bg-panel p-1 ${frame(item.key === on)}`}>
                    {src ? <SafeImg src={src} className="max-h-full max-w-full object-contain" /> : <Glyph icon={kindIcon(item)} label="No preview" />}
                  </span>
                  <span className="w-full truncate text-[11px] text-ink2">{all.length > 1 ? `${i + 1}. ${item.title}` : item.title}</span>
                </button>
              </li>
            );
          });
        })}
      </ul>
    </section>
  );
}

/** Each picture's size in pixels, or 0 by 0 when it can't load. Only give it addresses from picturesOf: this loads them. */
function useSizes(sources: string[]): Record<string, [number, number]> {
  const [sizes, setSizes] = useState<Record<string, [number, number]>>({});
  const list = sources.join("\n");
  useEffect(() => {
    let live = true;
    for (const src of list ? list.split("\n") : []) {
      const img = new Image();
      const done = () => {
        if (live) setSizes((all) => (all[src] ? all : { ...all, [src]: [img.naturalWidth, img.naturalHeight] }));
      };
      img.onload = done;
      img.onerror = done;
      img.src = src;
    }
    return () => {
      live = false;
    };
  }, [list]);
  return sizes;
}

function ByShape({ items, now, on, onPick }: ViewProps) {
  const covers = useMemo(() => items.map((i) => picturesOf(i)[0] ?? ""), [items]);
  const sizes = useSizes(useMemo(() => [...new Set(covers.filter(Boolean))], [covers]));
  const groups = new Map<string, { item: LibraryItem; src: string; ratio: number }[]>();
  items.forEach((item, i) => {
    const src = covers[i];
    const size = sizes[src];
    if (src && !size) return; // still being measured
    const [w, h] = size ?? [0, 0];
    const shape = shapeOf(w, h);
    groups.set(shape, [...(groups.get(shape) ?? []), { item, src: w ? src : "", ratio: w && h ? w / h : 1 }]);
  });
  const ratioOf = (rows: { ratio: number }[]) => rows[0].ratio;
  const shapes = [...groups].sort(([a, x], [b, y]) => Number(a === "No preview") - Number(b === "No preview") || ratioOf(y) - ratioOf(x));
  return (
    <>
      {shapes.map(([shape, rows]) => (
        <section key={shape} aria-label={shape} className={`rounded-lg border border-line px-4 py-3.5 ${DOTS}`}>
          <h2 className="mb-3 text-xs font-semibold text-ink">
            {shape} <span className="font-normal text-ink2">{rows.length === 1 ? "1 file" : `${rows.length} files`}</span>
          </h2>
          <ul className="flex flex-wrap items-end gap-5">
            {rows.map(({ item, src, ratio }) => (
              <li key={item.key} style={{ width: Math.max(110, Math.min(260, Math.round(170 * ratio))) }}>
                <button type="button" aria-pressed={item.key === on} onClick={() => onPick(item)} className={`flex w-full cursor-pointer flex-col gap-2 rounded-sm text-left text-xs ${FOCUS}`}>
                  <span className={`relative block w-full overflow-hidden bg-panel ${frame(item.key === on)}`} style={{ aspectRatio: ratio }}>
                    {src ? <SafeImg src={src} className="h-full w-full object-cover" /> : <Glyph icon={kindIcon(item)} label="No preview" />}
                  </span>
                  <span className="flex flex-col gap-0.5">
                    <span className="font-medium text-ink [overflow-wrap:anywhere]">{item.title}</span>
                    <span className="text-[11px] text-ink2">{line(item, now)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

function Filmstrips({ items, now, on, onPick }: ViewProps) {
  const decks = items.filter((i) => i.kind === "image");
  const pdfs = items.filter((i) => i.kind === "pdf");
  const pdfOf = (deck: LibraryItem) => pdfs.find((p) => p.sourceKind === "carousel" && p.sourceId === deck.id);
  const alone = pdfs.filter((p) => !decks.some((d) => pdfOf(d)?.key === p.key));
  return (
    <>
      {decks.map((deck) => {
        const pdf = pdfOf(deck);
        const rest = restOf(deck);
        const target = openTarget(deck);
        const picked = deck.key === on || (!!pdf && pdf.key === on);
        return (
          <section key={deck.key} aria-label={deck.title} className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs font-semibold text-ink [overflow-wrap:anywhere]">
                {deck.title} <span className="font-normal text-ink2">{line(deck, now)}</span>
              </h2>
              {pdf && <StatusMark tone="ok" className="text-[11px] text-ink2">PDF saved</StatusMark>}
            </div>
            <div className={`overflow-x-auto rounded-sm border bg-sunk ${picked ? "border-acc" : "border-line"}`}>
              <div className="flex w-max min-w-full items-center gap-2.5 border-y-[5px] border-dotted border-line2 px-3.5 py-2.5">
                {picturesOf(deck).map((src, i) => (
                  <button key={src + i} type="button" aria-pressed={deck.key === on} aria-label={`${deck.title}, slide ${i + 1}`} onClick={() => onPick(deck)} className={`flex shrink-0 cursor-pointer flex-col gap-1 rounded-sm text-left ${FOCUS}`}>
                    <span className={`relative block h-[104px] min-w-16 bg-panel ${frame(deck.key === on)}`}>
                      <SafeImg src={src} className="h-full w-auto" />
                    </span>
                    <span className="text-[11px] text-ink3">{i + 1}</span>
                  </button>
                ))}
                {rest > 0 &&
                  (target ? (
                    <OpenLink to={target} className={`mb-5 flex h-[104px] w-16 shrink-0 items-center justify-center border border-dashed border-line2 bg-raise text-center text-[11px] text-ink2 hover:text-ink ${FOCUS}`}>
                      {rest} more
                    </OpenLink>
                  ) : (
                    <span className="mb-5 text-[11px] text-ink2">{rest} more</span>
                  ))}
                {pdf && (
                  <button type="button" aria-pressed={pdf.key === on} onClick={() => onPick(pdf)} className={`ml-2 flex h-[104px] w-24 shrink-0 cursor-pointer flex-col items-center justify-center gap-1 self-start bg-panel text-[11px] text-ink2 ${frame(pdf.key === on)} ${FOCUS}`}>
                    <span className="font-medium text-ink">PDF</span>
                    {pdfPages(pdf.preview) ? pagesLabel(pdfPages(pdf.preview) ?? 0) : amountLabel(pdf)}
                  </button>
                )}
              </div>
            </div>
          </section>
        );
      })}
      {alone.length > 0 && (
        <section aria-label="Other carousel PDFs" className="flex flex-col gap-1.5">
          <h2 className="text-xs font-semibold text-ink">Other carousel PDFs</h2>
          <CoverList items={alone} now={now} on={on} onPick={onPick} />
        </section>
      )}
    </>
  );
}

function CoverList({ items, now, on, onPick }: Pick<ViewProps, "items" | "now" | "on" | "onPick">) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(170px,100%),1fr))] items-end gap-x-5 gap-y-6">
      {items.map((item) => {
        const cover = item.kind === "pdf" ? libraryPicture(item.cover) : (picturesOf(item)[0] ?? null);
        const pages = pdfPages(item.preview);
        return (
          <li key={item.key}>
            <button type="button" aria-pressed={item.key === on} onClick={() => onPick(item)} className={`flex w-full cursor-pointer flex-col gap-2 rounded-sm text-left text-xs ${FOCUS}`}>
              <span className={`relative block w-full overflow-hidden ${cover ? "bg-white" : "aspect-[1/1.414] bg-panel"} ${frame(item.key === on)}`}>
                {cover ? <CoverImg src={cover} /> : <Glyph icon={kindIcon(item)} label={pages ? pagesLabel(pages) : kindLabel(item)} sub={amountLabel(item)} />}
              </span>
              <span className="flex flex-col gap-0.5">
                <span className="font-medium text-ink [overflow-wrap:anywhere]">
                  <SiteText untrusted>{item.title}</SiteText>
                </span>
                <span className="text-[11px] text-ink2">{[kindLabel(item), holdsLabel(item) || amountLabel(item), timeAgo(item.createdAt, now)].filter(Boolean).join(" · ")}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** A cover at its own shape. The stand-in keeps a page's shape, so the box never collapses. */
function CoverImg({ src }: { src: string }) {
  return (
    <span className="relative block min-h-32">
      <SafeImg src={src} className="block w-full" />
    </span>
  );
}

function Covers(props: ViewProps) {
  return (
    <section aria-label="Covers" className={`rounded-lg border border-line p-5 ${DOTS}`}>
      <CoverList {...props} />
    </section>
  );
}

/* ───────────────────────────── Spreadsheets ───────────────────────────── */

function Grids({ items, now, on, onPick }: ViewProps) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(380px,100%),1fr))] gap-3">
      {items.map((item) => {
        const table = tablePreview(item.preview);
        const pack = item.kind === "zip" ? packOf(item.preview) : null;
        const picked = item.key === on;
        return (
          <li key={item.key} className={`flex min-w-0 flex-col overflow-hidden rounded-lg border bg-panel text-xs ${picked ? "border-acc" : "border-line"}`}>
            <button type="button" aria-pressed={picked} onClick={() => onPick(item)} className="flex cursor-pointer flex-col gap-0.5 border-b border-line px-4 py-2.5 text-left hover:bg-raise focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc">
              <span className="font-semibold text-ink [overflow-wrap:anywhere]">
                <SiteText untrusted>{item.title}</SiteText>
              </span>
              <span className="text-[11px] text-ink2">{line(item, now)}</span>
            </button>
            {table ? (
              <LargeTable bare table={{ ...table, rows: table.rows.slice(0, 8) }} file={pack?.file} />
            ) : (
              <div className="flex-1">
                <TilePreview item={item} />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Workbook({ items, on, onPick }: ViewProps) {
  const item = items.find((i) => i.key === on) ?? items[0];
  if (!item) return null;
  const table = tablePreview(item.preview);
  const pack = item.kind === "zip" ? packOf(item.preview) : null;
  const tabs = (
    <div role="group" aria-label="Files" className="flex shrink-0 overflow-x-auto border-t border-line2 bg-sunk text-xs">
      {items.map((i) => {
        const open = i.key === item.key;
        return (
          <button
            key={i.key}
            type="button"
            aria-pressed={open}
            onClick={() => onPick(i)}
            className={`max-w-[220px] shrink-0 cursor-pointer truncate border-t-2 border-r border-r-line px-3.5 py-2 text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${open ? "border-t-acc bg-panel font-medium" : "border-t-transparent hover:bg-raise"}`}
          >
            {i.title}
          </button>
        );
      })}
    </div>
  );
  const note = <p className="shrink-0 border-t border-line px-4 py-2 text-[11px] text-ink2">Sorting moves the preview rows only. Each row keeps its number from the file.</p>;
  if (table) {
    return (
      <LargeTable
        key={item.key}
        table={table}
        file={pack?.file ?? item.title}
        fill
        footer={
          <>
            {note}
            {tabs}
          </>
        }
      />
    );
  }
  return (
    <section aria-label={item.title} className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-line bg-panel">
      <div className="relative min-h-0 flex-1">
        <Glyph
          icon={kindIcon(item)}
          label={item.kind === "zip" ? "A ZIP archive" : "A CSV file"}
          sub="There is no preview of what is inside. Download it to open it in your spreadsheet app."
        />
      </div>
      {tabs}
    </section>
  );
}
