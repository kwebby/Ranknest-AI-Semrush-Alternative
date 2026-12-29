"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { FileArchive, FileSpreadsheet, ImageOff, Maximize2, Workflow, ZoomIn, ZoomOut } from "lucide-react";
import type { LibraryItem } from "@/lib/library/types";
import {
  collectionLabel,
  collectionOf,
  compactCell,
  excerptOf,
  extLabel,
  formatSize,
  imageFit,
  libraryPicture,
  packLabel,
  packOf,
  pagesLabel,
  pdfPages,
  readableExcerpt,
  tablePreview,
  tableSize,
  type TablePreview,
} from "./format";
import { kindIcon } from "./icons";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { SiteIcon, SiteText } from "@/components/v2/SiteIcon";
import { siteHost } from "@/lib/site-icons/host";

/**
 * What a file looks like without opening it, from the small preview its row carries (never
 * the file itself — a list must not read files). Two sizes: TilePreview fills a tile's fixed
 * 4:3 well, the Large* pieces are the detail page's.
 *
 * Every image is one of the app's own saved files (libraryPicture checks, and nothing else is
 * loaded), lazy-loaded, and falls back to a glyph when it fails — a cover removed by cleanup must not leave a broken
 * image icon in the grid. PDFs are never embedded: they are served with `CSP: sandbox`, which
 * the PDF viewer refuses, so a PDF shows its cover image (when its maker stored one) and is
 * downloaded to be read.
 */

/** An app image that turns into a glyph when it cannot load. */
export function SafeImg({ src, className, fallbackLabel = "Preview unavailable" }: { src: string; className: string; fallbackLabel?: string }) {
  const [failed, setFailed] = useState(false);
  const safe = libraryPicture(src);
  if (failed || !safe) return <Glyph icon={ImageOff} label={fallbackLabel} />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={safe} alt="" loading="lazy" decoding="async" className={className} onError={() => setFailed(true)} />;
}

/**
 * An image filling the well, fitted by its own shape (imageFit): cropped, or whole on the
 * well's colour when cropping would cut it. Hidden until its size is known, so it never jumps
 * from one fit to the other in view; the ref catches one that loaded before React attached.
 */
function FittedImg({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  const [fit, setFit] = useState<ReturnType<typeof imageFit> | null>(null);
  const measure = (img: HTMLImageElement | null) => {
    if (img && img.complete && img.naturalWidth && !fit) setFit(imageFit(img.naturalWidth, img.naturalHeight));
  };
  const safe = libraryPicture(src);
  if (failed || !safe) return <Glyph icon={ImageOff} label="Preview unavailable" />;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={measure}
      src={safe}
      alt=""
      loading="lazy"
      decoding="async"
      onLoad={(e) => setFit(imageFit(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight))}
      onError={() => setFailed(true)}
      className={`absolute inset-0 h-full w-full ${fit ? "" : "opacity-0"} ${fit?.fit === "contain" ? "object-contain" : "object-cover"} ${
        fit?.top ? "object-top" : ""
      }`}
    />
  );
}

export function Glyph({ icon: Icon, label, sub }: { icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>; label: string; sub?: string }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 px-3 text-center">
      <Icon className="mb-1 size-7 text-ink3" aria-hidden />
      <span className="text-xs font-medium text-ink">{label}</span>
      {sub && <span className="text-[11px] text-ink2">{sub}</span>}
    </div>
  );
}

/** Columns past the third show as the tile gets wider (container query on the well). */
const TILE_COL = ["", "", "", "hidden @[15rem]:table-cell", "hidden @[19rem]:table-cell"];

/**
 * The first five rows of a table, in the tile's well. A CSV pack names the file the rows come
 * from ("issues.csv") before the size, and how many files it holds on the right.
 */
function MiniTable({ table, file, aside }: { table: TablePreview; file?: string | null; aside?: string | null }) {
  const headers = table.headers.slice(0, TILE_COL.length);
  const rows = table.rows.slice(0, 5);
  return (
    <div className="absolute inset-0 flex flex-col p-2.5">
      <div className="min-h-0 shrink overflow-hidden rounded-[4px] border border-line bg-panel">
        <table className="w-full table-fixed border-collapse text-left text-[11px] leading-4 tabular-nums @[18rem]:leading-5">
          <thead data-sticky="off">
            <tr className="bg-raise">
              {headers.map((h, i) => (
                <th key={i} scope="col" className={`truncate px-1.5 py-0.5 font-medium text-ink ${TILE_COL[i]}`}>
                  {h || "\u00a0"}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, ri) => (
              <tr key={ri} className="border-t border-line">
                {headers.map((_, ci) => (
                  <td key={ci} className={`truncate px-1.5 py-0.5 text-ink2 ${TILE_COL[ci]}`}>
                    <CellText value={r[ci] ?? ""} size={12}>
                      {compactCell(r[ci] ?? "") || "\u00a0"}
                    </CellText>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-1.5 flex min-w-0 items-baseline gap-2 text-[11px] text-ink2 tabular-nums">
        <span className="min-w-0 flex-1 truncate">
          {file ? <span className="text-ink">{file} · </span> : null}
          {tableSize(table)}
        </span>
        {aside && <span className="shrink-0">{aside}</span>}
      </p>
    </div>
  );
}

/**
 * A cell, with its website's icon when the whole cell is an address. Always `untrusted`: an AI can
 * write a file, so the app never contacts a website because a file names it.
 */
function CellText({ value, size = 14, children }: { value: string; size?: number; children?: React.ReactNode }) {
  const site = /\s/.test(value.trim()) ? null : siteHost(value);
  return (
    <>
      {site && <SiteIcon site={site} size={size} untrusted className="mr-1" />}
      {children ?? value}
    </>
  );
}

function Badge({ children }: { children: React.ReactNode }) {
  return (
    <span className="rn-tag absolute right-2 bottom-2 bg-panel tabular-nums">{children}</span>
  );
}

/** A tile's preview: a fixed 4:3 well, the same height for every kind so the grid stays even. */
export function TilePreview({ item }: { item: LibraryItem }) {
  return (
    <div className="@container relative aspect-[4/3] w-full overflow-hidden bg-sunk">
      <TileBody item={item} />
    </div>
  );
}

function TileBody({ item }: { item: LibraryItem }) {
  const Icon = kindIcon(item);

  if (item.kind === "csv" || item.kind === "zip") {
    const table = tablePreview(item.preview);
    const pack = item.kind === "zip" ? packOf(item.preview) : null;
    if (table) return <MiniTable table={table} file={pack?.file} aside={pack && pack.files.length > 1 ? packLabel(pack.files) : null} />;
    if (pack?.files.length) return <Glyph icon={FileArchive} label={packLabel(pack.files)} sub={formatSize(item.bytes)} />;
    return <Glyph icon={item.kind === "zip" ? FileArchive : Icon} label={item.kind === "zip" ? "ZIP archive" : "CSV"} sub={formatSize(item.bytes)} />;
  }

  if (item.kind === "pdf") {
    const pages = pdfPages(item.preview);
    if (!item.cover) return <Glyph icon={Icon} label={pages ? pagesLabel(pages) : "PDF"} sub={formatSize(item.bytes)} />;
    return (
      <>
        {/* The first page, peeking out of the well like a sheet on a desk: its top half is what
            tells one report from another. */}
        <SafeImg
          src={item.cover}
          className="absolute top-3 left-1/2 w-[58%] -translate-x-1/2 rounded-[3px] bg-white ring-1 ring-line2"
        />
        {pages && <Badge>{pagesLabel(pages)}</Badge>}
      </>
    );
  }

  if (item.kind === "image") {
    const collection = collectionOf(item.preview);
    const src = item.cover ?? collection?.images[0] ?? null;
    if (!src) return <Glyph icon={Icon} label="No preview" />;
    return (
      <>
        <FittedImg src={src} />
        {collection && collection.count > 1 && <Badge>{collectionLabel(item, collection.count)}</Badge>}
      </>
    );
  }

  // Docs, Markdown, HTML and Flow canvases.
  const excerpt = excerptOf(item.preview);
  if (excerpt) {
    return (
      <div className="absolute inset-x-3 top-3 bottom-0 overflow-hidden rounded-t-[4px] border border-b-0 border-line bg-panel px-3 pt-2">
        <p className="truncate pb-0.5 text-[11px] font-semibold text-ink">{item.title}</p>
        <p className="text-[11px] leading-[17px] text-ink2">
          <SiteText untrusted size={12}>{readableExcerpt(excerpt, item.title)}</SiteText>
        </p>
      </div>
    );
  }
  if (item.source === "flow") return <Glyph icon={Workflow} label="AI Flow canvas" sub="Opens in AI Flow" />;
  return <Glyph icon={Icon} label={extLabel(item.fileName) || "Document"} sub={formatSize(item.bytes)} />;
}

/* ───────────────────────────── detail page ───────────────────────────── */

type PreviewRow = { cells: string[]; n: number };

/**
 * The whole stored preview, up to 20 rows and 20 columns, with row numbers and real counts.
 * Sorting reorders the preview rows only (the file is never read here); each row keeps its
 * number from the file, and sorting by "#" puts them back in file order.
 *
 * `fill`: takes the height it's given and scrolls inside it. `bare`: no border, for a table that's
 * already in a card. `footer` goes under the rows.
 */
export function LargeTable({ table, file, fill = false, bare = false, footer }: { table: TablePreview; file?: string | null; fill?: boolean; bare?: boolean; footer?: React.ReactNode }) {
  const shownCols = table.headers.length;
  const shownRows = table.rows.length;
  const rows = useMemo<PreviewRow[]>(() => table.rows.map((cells, i) => ({ cells, n: i + 1 })), [table.rows]);
  const sortColumns = useMemo(() => {
    const out: SortColumns<PreviewRow> = { n: { value: (r) => r.n, first: "asc" } };
    table.headers.forEach((_, i) => (out[`c${i}`] = (r) => r.cells[i]));
    return out;
  }, [table.headers]);
  const sort = useTableSort(rows, sortColumns);
  const notes = [
    shownRows < table.rowCount ? `First ${shownRows.toLocaleString("en")} of ${table.rowCount.toLocaleString("en")} rows` : null,
    shownCols < table.columnCount ? `first ${shownCols} of ${table.columnCount.toLocaleString("en")} columns` : null,
  ].filter(Boolean);
  // Numbers line up on the right, when every value in the column is one.
  const numeric = useMemo(
    () => table.headers.map((_, i) => table.rows.some((r) => r[i]?.trim()) && table.rows.every((r) => !r[i]?.trim() || /^[-+$€£]?\d[\d,. ]*%?$/.test(r[i].trim()))),
    [table],
  );
  return (
    <figure className={`bg-panel text-xs ${bare ? "" : "rounded-lg border border-line"} ${fill ? "flex min-h-0 flex-1 flex-col overflow-hidden" : ""}`}>
      <figcaption className="flex shrink-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-line px-4 py-2.5">
        <span className="font-semibold text-ink">
          {file ? `${file} · ` : ""}
          {tableSize(table)}
        </span>
        <span className="text-[11px] text-ink2">
          {notes.length ? `Preview: ${notes.join(", ")}. Download for the whole table.` : "The whole table."}
        </span>
      </figcaption>
      {/* Scrolls sideways inside the card, never the page: a 20-column export is wider than any window. */}
      <SideScroll fill={fill}>
        <table className="rn-tbl min-w-full tabular-nums">
          <thead>
            <tr>
              <SortableTh sort={sort} col="n" align="right" className="w-10 text-right">
                <span className="sr-only">Row</span>
                <span aria-hidden>#</span>
              </SortableTh>
              {table.headers.map((h, i) => (
                <SortableTh key={i} sort={sort} col={`c${i}`} align={numeric[i] ? "right" : undefined} className={`max-w-[18rem] truncate ${numeric[i] ? "text-right" : ""}`} title={h}>
                  {/* The cell's own truncate cannot reach text inside the sort button. A blank
                      header still names its button for a screen reader. */}
                  {h.trim() ? (
                    <span className="block max-w-[15rem] truncate">{h}</span>
                  ) : (
                    <span className="sr-only">Column {i + 1}</span>
                  )}
                </SortableTh>
              ))}
            </tr>
          </thead>
          <tbody>
            {sort.rows.map(({ cells: r, n }) => (
              <tr key={n}>
                <td className="text-right text-ink3">{n}</td>
                {r.map((c, ci) => (
                  <td key={ci} className={`max-w-[18rem] truncate ${numeric[ci] ? "text-right" : ""}`} title={c.length > 30 ? c : undefined}>
                    {c ? <CellText value={c} /> : "\u00a0"}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!table.rows.length && <p className="px-4 py-6 text-center text-ink2">The table has a header and no rows.</p>}
      </SideScroll>
      {footer}
    </figure>
  );
}

/**
 * A box that scrolls sideways, with a line on each side that still has content out of view: macOS
 * hides the scrollbar, and a last column cut off at the card's edge would read as clipped rather
 * than as "there is more". The ResizeObserver's first call measures it on mount.
 */
function SideScroll({ fill, children }: { fill: boolean; children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
    };
    el.addEventListener("scroll", measure, { passive: true });
    const resized = new ResizeObserver(measure);
    resized.observe(el);
    if (el.firstElementChild) resized.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", measure);
      resized.disconnect();
    };
  }, []);
  const edge = "pointer-events-none absolute inset-y-0 z-[6] w-0.5 bg-line2 transition-opacity duration-150 motion-reduce:transition-none";
  return (
    <div className={`relative ${fill ? "flex min-h-0 flex-1 flex-col" : ""}`}>
      <div ref={box} tabIndex={0} role="region" aria-label="Table" className={`overflow-x-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${fill ? "min-h-0 flex-1 overflow-y-auto" : ""}`}>
        {children}
      </div>
      <div aria-hidden className={`${edge} left-0 ${more.left ? "opacity-100" : "opacity-0"}`} />
      <div aria-hidden className={`${edge} right-0 ${more.right ? "opacity-100" : "opacity-0"}`} />
    </div>
  );
}

/** The files in a CSV pack, the one previewed below marked as such. */
export function PackFiles({ files, sampled }: { files: string[]; sampled: string | null }) {
  return (
    <section aria-labelledby="pack-files" className="rounded-lg border border-line bg-panel px-4 py-3">
      <h2 id="pack-files" className="text-xs font-semibold text-ink">
        This ZIP holds {packLabel(files)}
      </h2>
      <ul className="mt-2 flex flex-wrap gap-1.5">
        {files.map((f) => (
          <li key={f} className={`rn-tag max-w-full whitespace-normal [overflow-wrap:anywhere] ${f === sampled ? "border-acc bg-tint text-ink" : ""}`}>
            <FileSpreadsheet className="size-3 shrink-0" aria-hidden />
            <span>
              {f}
              {f === sampled && <span className="text-ink2">, previewed below</span>}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const ZOOMS = [25, 50, 75, 100, 150, 200, 300, 400];

/**
 * A picture on the dotted canvas: whole at first, then zoomed in steps. Zoomed in, the box scrolls
 * and can be dragged. `sheet` is for a PDF's first page, which gets a page's white background.
 */
function Canvas({ src, alt, sheet, failed }: { src: string; alt: string; sheet: boolean; failed: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [failedToLoad, setFailedToLoad] = useState(false);
  const safe = libraryPicture(src);
  const broken = failedToLoad || !safe;
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  /** Percent of the picture's real size; null: as big as fits. */
  const [zoom, setZoom] = useState<number | null>(null);

  const fitted = () => {
    const el = box.current;
    if (!el || !size) return 100;
    return Math.min(100, ((el.clientWidth - 48) / size.w) * 100, ((el.clientHeight - 48) / size.h) * 100);
  };
  const step = (by: 1 | -1) => {
    const now = zoom ?? fitted();
    const next = by > 0 ? ZOOMS.find((z) => z > now + 1) : ZOOMS.findLast((z) => z < now - 1);
    if (next) setZoom(next);
  };

  return (
    <div className="relative flex min-h-[240px] flex-1 flex-col overflow-hidden rounded-lg border border-line">
      <div
        ref={box}
        tabIndex={0}
        role="region"
        aria-label={alt}
        onPointerDown={(e) => {
          const el = box.current;
          if (!el || zoom === null || e.button !== 0) return;
          drag.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const el = box.current;
          if (!el || !drag.current) return;
          el.scrollLeft = drag.current.left - (e.clientX - drag.current.x);
          el.scrollTop = drag.current.top - (e.clientY - drag.current.y);
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
        className={`grid min-h-0 flex-1 bg-[radial-gradient(var(--dots)_1px,transparent_1px)] bg-[size:20px_20px] p-6 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc ${zoom === null ? "overflow-hidden" : "cursor-grab overflow-auto active:cursor-grabbing"}`}
      >
        {failedToLoad || !safe ? (
          <div className="relative">{failed}</div>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- the app's own file route
          <img
            src={safe}
            alt={alt}
            decoding="async"
            draggable={false}
            ref={(img) => {
              if (img?.complete && img.naturalWidth && !size) setSize({ w: img.naturalWidth, h: img.naturalHeight });
            }}
            onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            onError={() => setFailedToLoad(true)}
            style={zoom !== null && size ? { width: (size.w * zoom) / 100, height: (size.h * zoom) / 100 } : undefined}
            className={`m-auto block select-none border border-line2 ${sheet ? "bg-white" : ""} ${zoom === null ? "max-h-full min-h-0 max-w-full min-w-0 object-contain" : "max-w-none"}`}
          />
        )}
      </div>
      {!broken && (
        <div className="absolute top-2.5 right-2.5 flex items-center gap-0.5 rounded-lg border border-line2 bg-panel p-[3px]">
          <button type="button" onClick={() => step(-1)} aria-label="Zoom out" title="Zoom out" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
            <ZoomOut aria-hidden />
          </button>
          <span role="status" className="min-w-10 text-center text-[11px] text-ink2 tabular-nums">
            {zoom === null ? "Fit" : `${zoom}%`}
          </span>
          <button type="button" onClick={() => step(1)} aria-label="Zoom in" title="Zoom in" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
            <ZoomIn aria-hidden />
          </button>
          <button type="button" onClick={() => setZoom(null)} disabled={zoom === null} aria-label="Fit to the window" title="Fit to the window" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm">
            <Maximize2 aria-hidden />
          </button>
        </div>
      )}
    </div>
  );
}

/** A PDF's first page as its maker rendered it, at reading size. */
export function LargeCover({ src, title }: { src: string; title: string }) {
  return (
    <Canvas src={src} alt={`First page of ${title}`} sheet failed={<Glyph icon={ImageOff} label="The cover image is missing" sub="The PDF itself is unaffected." />} />
  );
}

/** An image at the size it reads best: whole, never cropped, and zoomed in on request. */
export function LargeImage({ src, title }: { src: string; title: string }) {
  return <Canvas src={src} alt={title} sheet={false} failed={<Glyph icon={ImageOff} label="This image could not be loaded" />} />;
}
