/**
 * The Library pages' pure helpers: which tab lists what, how an item is named, opened and
 * downloaded, and how sizes and dates read. No React and no icons, so the unit tests
 * (lib/library/__tests__/view.test.ts) load it as it is, and the tile, the detail page and the
 * header all agree on one answer.
 *
 * Previews arrive as loose JSON (LibraryPreview is a record): a producer writes them, so every
 * reader here checks the shape and answers null rather than trusting it.
 */

import type { LibraryItem, LibraryKind, LibrarySource } from "@/lib/library/types";
import { isAppPath } from "@/lib/http/appPath";
import { savedPicture } from "@/lib/pictures/saved";
import { pictureUrl } from "@/lib/pictures/url";

/* ───────────────────────────── tabs ───────────────────────────── */

export type LibrarySectionKey = "all" | "docs" | "pdfs" | "spreadsheets" | "images" | "carousels";

export interface LibrarySection {
  key: LibrarySectionKey;
  label: string;
  href: string;
  /** Sent as `kind=`; empty = every kind. */
  kinds: LibraryKind[];
  /** Sent as `source=`; empty = every source. */
  sources: LibrarySource[];
  /** Sent as `origin=`; empty = whatever made it. */
  origins: LibraryItem["origin"][];
  /** The noun for the count ("3 PDFs"), singular and plural. */
  noun: [string, string];
}

/**
 * The kind tabs, in tab order. Each is its own route (dedicated pages, not a filter chip), and
 * the API does the filtering. Spreadsheets take ZIPs too: the ZIP the Library holds is an
 * audit's CSV pack. Carousels are everything the carousel maker made, for the user who made
 * forty of them: the decks themselves (a slice of Images) and the LinkedIn PDFs printed from them
 * (also under PDFs) — what has origin "carousel", in the two kinds it makes.
 */
export const LIBRARY_SECTIONS: readonly LibrarySection[] = [
  { key: "all", label: "All", href: "/library", kinds: [], sources: [], origins: [], noun: ["item", "items"] },
  { key: "docs", label: "Docs", href: "/library/docs", kinds: ["doc", "md", "html"], sources: [], origins: [], noun: ["doc", "docs"] },
  { key: "pdfs", label: "PDFs", href: "/library/pdfs", kinds: ["pdf"], sources: [], origins: [], noun: ["PDF", "PDFs"] },
  {
    key: "spreadsheets",
    label: "Spreadsheets",
    href: "/library/spreadsheets",
    kinds: ["csv", "zip"],
    sources: [],
    origins: [],
    noun: ["spreadsheet", "spreadsheets"],
  },
  { key: "images", label: "Images", href: "/library/images", kinds: ["image"], sources: [], origins: [], noun: ["image", "images"] },
  {
    key: "carousels",
    label: "Carousels",
    href: "/library/carousels",
    kinds: ["image", "pdf"],
    sources: [],
    origins: ["carousel"],
    // Decks and their PDFs side by side: "8 carousels" read three decks and five PDFs.
    noun: ["item", "items"],
  },
];

export function sectionByKey(key: string): LibrarySection {
  return LIBRARY_SECTIONS.find((s) => s.key === key) ?? LIBRARY_SECTIONS[0];
}

/** The tab an item is filed under — where its detail page's "back" goes. */
export function sectionForItem(item: Pick<LibraryItem, "kind" | "source">): LibrarySection {
  if (item.source === "carousel") return sectionByKey("carousels");
  switch (item.kind) {
    case "pdf":
      return sectionByKey("pdfs");
    case "csv":
    case "zip":
      return sectionByKey("spreadsheets");
    case "image":
      return sectionByKey("images");
    default:
      return sectionByKey("docs");
  }
}

/* ───────────────────────────── where it came from ───────────────────────────── */

export interface LibraryFrom {
  key: string;
  label: string;
  sources: LibrarySource[];
  origins: LibraryItem["origin"][];
}

/** The "Where it came from" choices. The API does the filtering, so each one covers every page, not just the loaded ones. */
export const LIBRARY_FROM: readonly LibraryFrom[] = [
  { key: "audit", label: "Site Audits", sources: ["library"], origins: ["audit"] },
  { key: "chat", label: "AI chat", sources: ["library"], origins: ["chat"] },
  { key: "report", label: "Reports", sources: ["library"], origins: ["export"] },
  { key: "flow", label: "AI Flow", sources: [], origins: ["flow"] },
  { key: "carousel", label: "Carousels", sources: [], origins: ["carousel"] },
  { key: "thumbnail", label: "Thumb AI", sources: [], origins: ["thumbnail"] },
  // X Master files are stored as uploads, so only their source tells them apart.
  { key: "x", label: "X Master", sources: ["x-asset"], origins: [] },
  { key: "brand", label: "Brand Voice", sources: [], origins: ["brand"] },
  { key: "upload", label: "Uploads", sources: ["library"], origins: ["upload"] },
];

export const fromByKey = (key: string | null | undefined): LibraryFrom | null => LIBRARY_FROM.find((f) => f.key === key) ?? null;

/** A tab's link, carrying the search along so switching tabs keeps it. */
export function sectionHref(section: LibrarySection, q: string): string {
  const query = q.trim();
  return query ? `${section.href}?q=${encodeURIComponent(query)}` : section.href;
}

/** "12 PDFs", "1 PDF", "24+ items" while more pages are left to load. */
export function countLabel(section: LibrarySection, count: number, more: boolean): string {
  const [one, many] = section.noun;
  return `${count.toLocaleString("en")}${more ? "+" : ""} ${count === 1 && !more ? one : many}`;
}

/** One page of a tab: GET /api/library with the tab's filters, the search and the cursor. */
export function listUrl(
  section: LibrarySection,
  opts: { q?: string | null; cursor?: string | null; siteUrl?: string | null; limit?: number; from?: LibraryFrom | null } = {},
): string {
  const p = new URLSearchParams();
  if (opts.siteUrl) p.set("siteUrl", opts.siteUrl);
  if (section.kinds.length) p.set("kind", section.kinds.join(","));
  // Carousels already is one origin, so it takes no second one (LibraryView doesn't offer it there).
  const from = section.sources.length || section.origins.length ? null : opts.from;
  const sources = from?.sources ?? section.sources;
  const origins = from?.origins ?? section.origins;
  if (sources.length) p.set("source", sources.join(","));
  if (origins.length) p.set("origin", origins.join(","));
  const q = (opts.q ?? "").trim();
  if (q) p.set("q", q.slice(0, 200));
  if (opts.cursor) p.set("cursor", opts.cursor);
  if (opts.limit) p.set("limit", String(opts.limit));
  const qs = p.toString();
  return qs ? `/api/library?${qs}` : "/api/library";
}

/** GET or DELETE one registered file, in the selected property's Library. */
export function itemUrl(id: string, siteUrl?: string | null): string {
  return `/api/library/${encodeURIComponent(id)}${siteUrl ? `?siteUrl=${encodeURIComponent(siteUrl)}` : ""}`;
}

/* ───────────────────────────── naming ───────────────────────────── */

const KIND_LABEL: Record<LibraryKind, string> = {
  pdf: "PDF",
  csv: "CSV",
  zip: "ZIP",
  image: "Image",
  doc: "Doc",
  md: "Markdown",
  html: "HTML",
};

/**
 * The chip on a tile: what the thing IS. Where it came from is the origin next to it, so a
 * carousel reads "Slides · Carousel", not "Carousel · Carousel"; a Flow canvas is a doc to the
 * API, but it reads as what it is.
 */
export function kindLabel(item: Pick<LibraryItem, "kind" | "source">): string {
  if (item.source === "flow") return "Canvas";
  if (item.source === "carousel") return "Slides";
  return KIND_LABEL[item.kind] ?? "File";
}

/** Where it came from, in words: the source table first, then what made a registered file. */
export function originLabel(item: Pick<LibraryItem, "source" | "origin">): string {
  switch (item.source) {
    case "carousel":
      return "Carousel";
    case "thumbnail":
      return "Thumb AI";
    case "flow":
      return "AI Flow";
    case "x-asset":
      return "X Master";
  }
  switch (item.origin) {
    case "audit":
      return "From a Site Audit";
    case "chat":
      return "From AI chat";
    case "export":
      return "Saved from a report";
    case "flow":
      return "From AI Flow";
    case "brand":
      return "From Brand Voice";
    case "carousel":
      return "From a carousel";
    case "thumbnail":
      return "From Thumb AI";
    default:
      return "Uploaded";
  }
}

/**
 * Where the rest of an item is looked after, for entries the Library only shows. They are
 * read from their own tables on every visit, so the Library cannot delete them — saying where
 * to is the useful part.
 */
export function managedNote(item: Pick<LibraryItem, "source">): string | null {
  switch (item.source) {
    case "carousel":
      return "Carousels are edited and deleted on their own page.";
    case "thumbnail":
      return "Thumbnails are edited and deleted in Thumb AI.";
    case "flow":
      return "Flow canvases are edited and deleted in AI Flow.";
    case "x-asset":
      return "X Master files are managed in X Master, under Media.";
    default:
      return null;
  }
}

/**
 * Characters that draw nothing but can change what a title shows: the bidi embeddings, overrides
 * and isolates (U+202A–U+202E, U+2066–U+2069), which can make "\u202egnp.exe" read as "exe.png", and
 * the other invisible format marks (zero-width space, LRM/RLM, the word joiner and invisible
 * operators, the BOM, soft hyphens). Zero-width joiners stay: emoji sequences and Indic and
 * Persian spelling need them. The same set lib/library/store.ts drops when a title is saved.
 */
const INVISIBLE = /[\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]/g;

/**
 * An item's title as the Library shows it. Titles are cleaned when they are saved, but rows from
 * before that, and the live views' titles (a carousel's, a Flow canvas's), never went through it.
 */
export function displayTitle(title: string | null | undefined): string {
  return (title ?? "").replace(INVISIBLE, "").replace(/\s+/g, " ").trim() || "Untitled file";
}

/** An item as the Library shows it: its title made safe to print (see displayTitle). */
export function displayItem<T extends Pick<LibraryItem, "title">>(item: T): T {
  const title = displayTitle(item.title);
  return title === item.title ? item : { ...item, title };
}

/**
 * A path on this app. "//host/x", "/\host/x" and "/<TAB>/host/x" are links to another site:
 * browsers read a backslash as a slash and drop tabs and newlines. One rule for the whole app,
 * in lib/http/appPath.
 */
export { isAppPath };

/* ───────────────────────────── actions ───────────────────────────── */

export type OpenTarget =
  /** The Library's own page for a registered file. */
  | { type: "detail"; href: string }
  /** The page that owns it: a carousel, a thumbnail project, a Flow canvas. */
  | { type: "page"; href: string }
  /** The file itself, in a new window — an X Master image, which has no page of its own here. */
  | { type: "file"; href: string };

/**
 * Where "Open" goes, or null when there is nothing to open (an X Master PDF: Download it).
 * A registered file opens by its #seq — /library/item/12 is the "#12" a chat deliverable
 * quotes — and by its uuid while it is pending and has no number yet.
 */
export function openTarget(item: Pick<LibraryItem, "source" | "id" | "seq" | "href" | "url" | "kind">): OpenTarget | null {
  if (item.source === "library") return { type: "detail", href: `/library/item/${encodeURIComponent(item.seq ? String(item.seq) : item.id)}` };
  if (isAppPath(item.href)) return { type: "page", href: item.href };
  if (item.source === "x-asset" && item.kind === "image" && isAppPath(item.url)) return { type: "file", href: item.url };
  return null;
}

/** The download link: the file route's own URL with download=1, which sends it as an attachment. */
export function downloadHref(item: Pick<LibraryItem, "url">): string | null {
  if (!item.url) return null;
  return `${item.url}${item.url.includes("?") ? "&" : "?"}download=1`;
}

/** Only registered files can be deleted here; the live views go on their own pages. */
export function canDelete(item: Pick<LibraryItem, "source">): boolean {
  return item.source === "library";
}

/* ───────────────────────────── sizes and dates ───────────────────────────── */

/** "812 B", "4.2 KB", "96 KB", "1.4 MB"; "" when there is no size (a carousel, a flow). */
export function formatSize(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  // One decimal while it says something (4.2 KB), none once it doesn't (96 KB, not 96.4 KB).
  const shown = v < 10 ? Math.round(v * 10) / 10 : Math.round(v);
  // 9.96 rounds to 10.0: print it as 10, not "10.0".
  return `${Number.isInteger(shown) ? String(shown) : shown.toFixed(1)} ${units[i]}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * "just now", "5 min ago", "3 hr ago", "yesterday", "4 days ago", then the date: "12 Aug", or
 * "12 Aug 2025" from another year. The exact time is the absolute title next to it. A date in
 * the future (a clock set wrong) reads "just now" rather than "-3 min ago".
 */
export function timeAgo(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return "";
  const at = new Date(iso);
  const ms = at.getTime();
  if (!Number.isFinite(ms)) return "";
  const minutes = Math.floor(Math.max(0, now - ms) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  const sameYear = at.getFullYear() === new Date(now).getFullYear();
  return `${at.getDate()} ${MONTHS[at.getMonth()]}${sameYear ? "" : ` ${at.getFullYear()}`}`;
}

/** "6 Oct 2026, 14:05" in the user's own clock — the title on every relative date. */
export function absoluteDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return "";
  const hh = String(at.getHours()).padStart(2, "0");
  const mm = String(at.getMinutes()).padStart(2, "0");
  return `${at.getDate()} ${MONTHS[at.getMonth()]} ${at.getFullYear()}, ${hh}:${mm}`;
}

/* ───────────────────────────── previews ───────────────────────────── */

export interface TablePreview {
  headers: string[];
  rows: string[][];
  /** The whole table's size, which the preview only samples. */
  rowCount: number;
  columnCount: number;
}

const cell = (v: unknown): string => (v === null || v === undefined ? "" : typeof v === "object" ? "" : String(v));
const count = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : fallback;

/** A CSV (or CSV pack) preview: headers, the first rows, and the table's real size. */
export function tablePreview(preview: Record<string, unknown> | null | undefined): TablePreview | null {
  if (!preview || !Array.isArray(preview.headers) || !preview.headers.length) return null;
  const headers = preview.headers.map(cell);
  const rows = (Array.isArray(preview.rows) ? preview.rows : [])
    .filter((r): r is unknown[] => Array.isArray(r))
    .map((r) => headers.map((_, i) => cell(r[i])));
  return {
    headers,
    rows,
    rowCount: count(preview.rowCount, rows.length),
    columnCount: Math.max(count(preview.columnCount, headers.length), headers.length),
  };
}

/**
 * What a CSV pack (a ZIP) holds: the file its table preview samples ("issues.csv") and every file
 * in it, as the audit's pack writer records them. Null for a ZIP that says neither.
 */
export function packOf(preview: Record<string, unknown> | null | undefined): { file: string | null; files: string[] } | null {
  if (!preview) return null;
  const name = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 200;
  const files = Array.isArray(preview.files) ? [...new Set(preview.files.filter(name).map((f) => f.trim()))] : [];
  const file = name(preview.file) ? preview.file.trim() : null;
  if (!file && !files.length) return null;
  return { file, files };
}

/** "8 CSV files" / "1 file": what a pack holds, by what its files are when they all agree. */
export function packLabel(files: string[]): string {
  const n = files.length;
  const allCsv = n > 0 && files.every((f) => /\.csv$/i.test(f));
  return `${n.toLocaleString("en")} ${allCsv ? "CSV " : ""}file${n === 1 ? "" : "s"}`;
}

/** "1,240 rows · 15 columns". */
export function tableSize(t: Pick<TablePreview, "rowCount" | "columnCount">): string {
  const rows = `${t.rowCount.toLocaleString("en")} row${t.rowCount === 1 ? "" : "s"}`;
  const cols = `${t.columnCount.toLocaleString("en")} column${t.columnCount === 1 ? "" : "s"}`;
  return `${rows} · ${cols}`;
}

/** A PDF's page count, when its maker recorded one. */
export function pdfPages(preview: Record<string, unknown> | null | undefined): number | null {
  const n = preview?.pages;
  return typeof n === "number" && Number.isFinite(n) && n >= 1 ? Math.floor(n) : null;
}

export function pagesLabel(pages: number): string {
  return `${pages.toLocaleString("en")} page${pages === 1 ? "" : "s"}`;
}

/** A doc's opening text, when there is any to show. */
export function excerptOf(preview: Record<string, unknown> | null | undefined): string | null {
  const e = preview?.excerpt;
  return typeof e === "string" && e.trim() ? e.trim() : null;
}

/**
 * "**strong**" and "__strong__" around a word or phrase: the marks open and close at a word's
 * edge, with no other pair of the same marks inside, so "window.__xss", "2**10" and a lone "**"
 * stay as they are. Bounded, so a long excerpt full of marks is still read in one quick pass.
 */
const EMPHASIS = /(^|[^\w*])(\*\*|__)(\S(?:(?:(?!\2)[^\n]){0,300}?\S)??)\2(?![\w*])/g;
/** A code span: a run of backticks, its text, and a run of the same length. A lone "don`t" stays. */
const CODE_SPAN = /(?<!`)(`+)([^`\n]|[^`\n][^\n]{0,300}?[^`\n])\1(?!`)/g;

/**
 * An excerpt as prose, for reading: Markdown's marks dropped (headings, emphasis around words,
 * code ticks around code, links keep their text), and the title taken off the front when the
 * text opens with it — an HTML page's <title> and <h1>, a Markdown "# Title" — since the title
 * is printed right above. A "__init__" is a Python name, not emphasis, and keeps its underscores.
 *
 * Excerpts arrive whitespace-collapsed, so a "## " is mid-line by the time it gets here. Two
 * pieces of layout are still readable from the marks and are put back as line breaks (shown by
 * the detail page; a tile's small paragraph folds them into spaces): a blank line before each
 * heading, and a numbered list that counts up from 1 back on its own lines.
 */
export function readableExcerpt(excerpt: string, title?: string | null): string {
  let text = numberedLines(
    excerpt
      .replace(/\[([^\]\n]{1,200})\]\([^)\s]{1,500}\)/g, "$1")
      .replace(EMPHASIS, (whole: string, before: string, mark: string, words: string) =>
        mark === "__" && /^\w+$/.test(words) ? whole : `${before}${words}`,
      )
      .replace(CODE_SPAN, "$2")
      .replace(/(^|\s)>\s+/g, "$1")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/(^|\s)#{1,6}\s+/g, (_mark: string, _space: string, at: number) => (at === 0 ? "" : "\n\n")),
  );
  const t = (title ?? "").trim().toLowerCase();
  if (t.length >= 4) {
    // Repeated twice in a row (<title> then <h1>) is the common case: drop every copy at the front.
    for (let guard = 0; guard < 3; guard++) {
      const at = text.toLowerCase().indexOf(t);
      if (at < 0 || at > 40) break;
      text = text.slice(at + t.length).replace(/^[\s:.\-–—|]+/, "");
    }
  }
  return text || excerpt.trim();
}

/** Words that a number after them belongs to ("Step 1. Do this"): never a list item's start. */
const COUNTED_WORD = /(?:^|[^a-z])(?:step|part|chapter|phase|stage|day|week|month|year|no|page|fig|figure|table|section|version|level|round|tip|rule|lesson|module|option|method|question|item)$/i;

/**
 * "Outline 1. Who it is for 2. The five we tested" — a numbered list the whitespace collapse ran
 * together — with each item starting a line again. Only a run counting up from 1 with two items
 * or more is a list, so a number ending a sentence ("we tested 5. Then") stays where it is, and
 * so does one that belongs to the word before it ("Step 1. … Step 2.").
 */
function numberedLines(text: string): string {
  const starts: number[] = [];
  let run: number[] = [];
  const close = () => {
    if (run.length >= 2) starts.push(...run);
    run = [];
  };
  for (const m of text.matchAll(/(^|\s)(\d{1,2})[.)](?=\s)/g)) {
    const n = Number(m[2]);
    const at = (m.index ?? 0) + m[1].length;
    if (COUNTED_WORD.test(text.slice(Math.max(0, at - 24), at).trimEnd())) continue;
    if (n === run.length + 1) run.push(at);
    else if (n === 1) {
      close();
      run.push(at);
    }
  }
  close();
  let out = "";
  let from = 0;
  for (const at of starts) {
    // The space before the number turns into the break; a heading's blank line is kept as it is.
    if (at === 0 || text[at - 1] !== " ") continue;
    out += `${text.slice(from, at - 1)}\n`;
    from = at;
  }
  return out + text.slice(from);
}

/** A table cell as a tile shows it: a URL without its scheme, so the part that differs fits. */
export function compactCell(value: string): string {
  return value.replace(/^https?:\/\/(?:www\.)?/i, "");
}

/** An image collection (a carousel's slides, a thumbnail's variants): up to 6 URLs and the total. */
export function collectionOf(preview: Record<string, unknown> | null | undefined): { images: string[]; count: number } | null {
  if (!preview || !Array.isArray(preview.images)) return null;
  const images = preview.images.flatMap((src) => (typeof src === "string" ? (savedPicture(src) ?? []) : []));
  if (!images.length) return null;
  return { images, count: Math.max(count(preview.count, images.length), images.length) };
}

/**
 * Where to load one of a file's pictures from, or null. Use it for every `src` in the Library: these
 * addresses are saved data, and some of them were chosen by an AI or came from a web page. Only the app's
 * own saved files, and pictures inside the address itself, are ever loaded.
 */
export const libraryPicture = (src: string | null | undefined): string | null => pictureUrl(src, { untrusted: true });

/**
 * How an image sits in a tile's 4:3 well, from its natural size. Cropping is right for most
 * (a 4:5 slide, a photo); a 16:9 thumbnail or a wide screenshot would lose its edges, and the
 * words on them, so it is shown whole instead. A very tall image (a full-page capture) is
 * cropped to its top, where it starts, rather than to a slice of its middle.
 */
export function imageFit(width: number, height: number): { fit: "cover" | "contain"; top: boolean } {
  if (!(width > 0) || !(height > 0)) return { fit: "cover", top: false };
  const ratio = width / height;
  if (ratio > 1.45) return { fit: "contain", top: false };
  return { fit: "cover", top: ratio < 0.6 };
}

/** "8 slides" / "3 variants" — what a collection tile shows where a file shows its size. */
export function collectionLabel(item: Pick<LibraryItem, "source">, n: number): string {
  const [one, many] = item.source === "thumbnail" ? ["variant", "variants"] : ["slide", "slides"];
  return `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
}

/** The extension a file is stored under, upper-cased for a glyph ("DOCX"); "" when unknown. */
export function extLabel(fileName: string | null | undefined): string {
  return /\.([a-z0-9]{1,8})$/i.exec(fileName ?? "")?.[1]?.toUpperCase() ?? "";
}

/* ───────────────────────────── views ───────────────────────────── */

/** "8 slides", "3 variants", "59 KB", or "" when there's nothing to say. */
export function amountLabel(item: Pick<LibraryItem, "source" | "bytes" | "preview">): string {
  const size = formatSize(item.bytes);
  if (size) return size;
  const collection = item.source === "carousel" || item.source === "thumbnail" ? collectionOf(item.preview) : null;
  return collection ? collectionLabel(item, collection.count) : "";
}

/** The number users quote ("#12"). Only registered files have one of the Library's own. */
export const numberLabel = (item: Pick<LibraryItem, "source" | "seq">): string => (item.source === "library" && item.seq ? `#${item.seq}` : "");

/** What a file holds: "11 CSV files", "2,480 rows · 5 columns", "8 pages"; "" when it doesn't say. */
export function holdsLabel(item: Pick<LibraryItem, "kind" | "preview">): string {
  if (item.kind === "pdf") {
    const pages = pdfPages(item.preview);
    return pages ? pagesLabel(pages) : "";
  }
  const pack = item.kind === "zip" ? packOf(item.preview) : null;
  if (pack?.files.length) return packLabel(pack.files);
  const table = item.kind === "csv" || item.kind === "zip" ? tablePreview(item.preview) : null;
  return table ? tableSize(table) : "";
}

export type TimelineLane = "docs" | "pdfs" | "spreadsheets" | "images";

export const TIMELINE_LANES: readonly { key: TimelineLane; label: string }[] = [
  { key: "docs", label: "Documents" },
  { key: "pdfs", label: "PDFs" },
  { key: "spreadsheets", label: "Spreadsheets" },
  { key: "images", label: "Images" },
];

export function laneOf(item: Pick<LibraryItem, "kind">): TimelineLane {
  if (item.kind === "pdf") return "pdfs";
  if (item.kind === "csv" || item.kind === "zip") return "spreadsheets";
  return item.kind === "image" ? "images" : "docs";
}

export interface TimelineWeek {
  key: string;
  label: string;
  count: number;
  days: { key: string; label: string; items: LibraryItem[] }[];
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Files by week (from Sunday) and day, in the order they're listed. A file with a date that can't be read is left out. */
export function timelineOf(items: readonly LibraryItem[]): TimelineWeek[] {
  const weeks: TimelineWeek[] = [];
  for (const item of items) {
    const at = new Date(item.createdAt);
    if (!Number.isFinite(at.getTime())) continue;
    const start = new Date(at.getFullYear(), at.getMonth(), at.getDate() - at.getDay());
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
    const weekKey = `${start.getFullYear()}-${start.getMonth()}-${start.getDate()}`;
    let week = weeks.find((w) => w.key === weekKey);
    if (!week) {
      const from = start.getMonth() === end.getMonth() ? String(start.getDate()) : `${start.getDate()} ${MONTHS[start.getMonth()]}`;
      week = { key: weekKey, label: `${from} to ${end.getDate()} ${MONTHS[end.getMonth()]} ${end.getFullYear()}`, count: 0, days: [] };
      weeks.push(week);
    }
    const dayKey = `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`;
    let day = week.days.find((d) => d.key === dayKey);
    if (!day) {
      day = { key: dayKey, label: `${DAYS[at.getDay()]}, ${at.getDate()} ${MONTHS[at.getMonth()]}`, items: [] };
      week.days.push(day);
    }
    day.items.push(item);
    week.count += 1;
  }
  return weeks;
}

const SHAPES: readonly [string, number][] = [
  ["16:9", 16 / 9],
  ["3:2", 3 / 2],
  ["4:3", 4 / 3],
  ["1:1", 1],
  ["4:5", 4 / 5],
  ["2:3", 2 / 3],
  ["9:16", 9 / 16],
];

/** A picture's shape: the usual ratio it's within 3% of, otherwise "Other, wide" or "Other, tall". */
export function shapeOf(width: number, height: number): string {
  if (!(width > 0) || !(height > 0)) return "No preview";
  const ratio = width / height;
  return SHAPES.find(([, r]) => Math.abs(ratio / r - 1) <= 0.03)?.[0] ?? (ratio >= 1 ? "Other, wide" : "Other, tall");
}
