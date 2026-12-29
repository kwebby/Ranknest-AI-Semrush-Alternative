"use client";

import { useEffect, useState, type ComponentProps } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronRight, Download, FileArchive, FileX, RotateCw, Trash2, TriangleAlert } from "lucide-react";
import { useNarrow } from "@/components/dashboard/useNarrow";
import { useProperty } from "@/components/providers/PropertyProvider";
import { Frame } from "@/components/v2/Frame";
import { PageTools, usePageTitle } from "@/components/v2/PageTools";
import { SiteText } from "@/components/v2/SiteIcon";
import { brainScopeOf, scopeLabel } from "@/lib/brain/scope";
import type { LibraryItem } from "@/lib/library/types";
import { DeleteItemDialog } from "./DeleteItemDialog";
import {
  absoluteDate,
  downloadHref,
  excerptOf,
  displayItem,
  extLabel,
  formatSize,
  itemUrl,
  originLabel,
  packOf,
  kindLabel,
  numberLabel,
  pagesLabel,
  pdfPages,
  readableExcerpt,
  sectionByKey,
  sectionForItem,
  tablePreview,
  timeAgo,
} from "./format";
import { KindChip, kindIcon } from "./icons";
import { Rows, Section, fileRows } from "./LibraryDetails";
import { LargeCover, LargeImage, LargeTable, PackFiles } from "./Previews";

const SKELETON_AFTER_MS = 300;

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc";

type State =
  | { status: "loading" }
  | { status: "ready"; item: LibraryItem }
  | { status: "missing" }
  | { status: "error" };

/**
 * /library/item/<#seq or id> — one registered file at reading size: the whole stored CSV
 * preview, a PDF's cover and page count, an image whole, a doc's opening text. Download is the
 * primary action (a PDF is read in the user's own viewer: the file route sandboxes PDFs, so
 * one is never embedded here), Delete the quiet one.
 *
 * Looked up in the Library of the property selected in the header, like the grid: switching
 * property to one that does not hold this file shows "not in this Library", not someone
 * else's file. A link can name the Library instead with ?siteUrl= — a chat's deliverable card
 * does, since the chat filed the file under its own property, which need not be the header's.
 * Like the Brain's ?scope=, the link wins over the header; an empty one (General, which the
 * item route cannot name) falls back to it.
 */
export function LibraryItemView({ id }: { id: string }) {
  const { selected, loading: propertyLoading } = useProperty();
  const linked = useSearchParams().get("siteUrl")?.trim() || null;
  const siteUrl = linked ?? selected?.siteUrl ?? null;
  const brain = scopeLabel(brainScopeOf(siteUrl));
  const router = useRouter();
  // Which Library is unknown until the header's property list loads — unless the link names it.
  const waiting = propertyLoading && !linked;

  const [state, setState] = useState<State>({ status: "loading" });
  const [reload, setReload] = useState(0);
  const [slow, setSlow] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (waiting) return;
    const ctrl = new AbortController();
    void Promise.resolve().then(async () => {
      if (ctrl.signal.aborted) return;
      setState({ status: "loading" });
      try {
        const res = await fetch(itemUrl(id, siteUrl), { cache: "no-store", signal: ctrl.signal });
        if (res.status === 404 || res.status === 400) {
          setState({ status: "missing" });
          return;
        }
        const json = (await res.json().catch(() => null)) as { found?: boolean; item?: LibraryItem } | null;
        if (!res.ok || !json?.item) throw new Error(`item ${res.status}`);
        setState({ status: "ready", item: displayItem(json.item) });
      } catch {
        if (!ctrl.signal.aborted) setState({ status: "error" });
      }
    });
    return () => ctrl.abort();
  }, [id, siteUrl, waiting, reload]);

  const loading = state.status === "loading" || waiting;
  useEffect(() => {
    if (!loading) {
      void Promise.resolve().then(() => setSlow(false));
      return;
    }
    const t = setTimeout(() => setSlow(true), SKELETON_AFTER_MS);
    return () => clearTimeout(t);
  }, [loading]);

  const item = state.status === "ready" ? state.item : null;
  const section = item ? sectionForItem(item) : null;

  const download = item ? downloadHref(item) : null;
  return (
    <>
      <TabName title={item?.title} />
      <PageTools ask={item ? `Summarise “${item.title}”${numberLabel(item) ? ` (Library file ${numberLabel(item)})` : ""} and suggest what to do with it.` : undefined} />
      <FileFrame
        item={item}
        title={item ? <SiteText untrusted>{item.title}</SiteText> : undefined}
        subtitle={
          <nav aria-label="Breadcrumb" className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-ink2">
            <Link href="/library" className={`rounded-sm hover:text-ink ${FOCUS}`}>
              Library
            </Link>
            {section && section.key !== "all" && (
              <>
                <ChevronRight className="size-3 shrink-0 text-ink3" aria-hidden />
                <Link href={section.href} className={`rounded-sm hover:text-ink ${FOCUS}`}>
                  {section.label}
                </Link>
              </>
            )}
            {item && <Facts item={item} />}
          </nav>
        }
        actions={
          item ? (
            <>
              {download && (
                <a href={download} download className="rn-btn rn-btn-pri">
                  <Download aria-hidden /> Download
                </a>
              )}
              <button type="button" aria-haspopup="dialog" onClick={() => setDeleting(true)} className="rn-btn text-danger">
                <Trash2 aria-hidden /> Delete
              </button>
            </>
          ) : undefined
        }
      >
        {state.status === "missing" ? (
          <Missing brain={siteUrl ? brain : null} linked={!!linked} />
        ) : state.status === "error" ? (
          <Failed onRetry={() => setReload((n) => n + 1)} />
        ) : !item ? (
          slow ? <div aria-hidden className="h-80 animate-pulse rounded-lg border border-line bg-raise motion-reduce:animate-none" /> : null
        ) : (
          // Keyed, so another file starts at its top, as big as fits.
          <div key={item.key} className="flex min-h-0 flex-1 flex-col gap-3 px-4 pb-(--tools-room)">
            <Body item={item} />
          </div>
        )}
      </FileFrame>

      {item && deleting && (
        <DeleteItemDialog
          item={item}
          siteUrl={siteUrl}
          onCancel={() => setDeleting(false)}
          onDeleted={() => router.replace((section ?? sectionByKey("all")).href)}
        />
      )}
    </>
  );
}

/**
 * The page's frame. In a small window the details panel would go below the file and take over a third
 * of the window to repeat the heading, so the file gets that room instead.
 */
function FileFrame({ item, ...frame }: { item: LibraryItem | null } & Pick<ComponentProps<typeof Frame>, "title" | "subtitle" | "actions" | "children">) {
  const narrow = useNarrow();
  return <Frame {...frame} inspector={item && !narrow ? <FileDetails item={item} /> : null} inspectorLabel="This file" flush={!!item} />;
}

/** A PDF's length and size, and how to read all of it. */
function PdfNote({ item }: { item: LibraryItem }) {
  const pages = pdfPages(item.preview);
  return (
    <>
      <span className="block font-semibold text-ink">{[pages ? pagesLabel(pages) : null, formatSize(item.bytes) || null].filter(Boolean).join(" · ") || "PDF"}</span>
      <span className="mt-1 block leading-[18px] text-ink2">
        {item.cover ? "The first page is shown here. " : ""}Download the PDF to read every page in your PDF viewer, or to send it on.
      </span>
    </>
  );
}

/** Names the page's tab after the file. */
function TabName({ title }: { title: string | undefined }) {
  usePageTitle(title);
  return null;
}

/** What it is, where it came from, when, how big and its number, after the breadcrumb. */
function Facts({ item }: { item: LibraryItem }) {
  const created = timeAgo(item.createdAt);
  const size = formatSize(item.bytes);
  return (
    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 pl-2 text-[11px] tabular-nums">
      <KindChip item={item} />
      <span>{originLabel(item)}</span>
      {created && (
        <time dateTime={item.createdAt} title={absoluteDate(item.createdAt)} className="before:mr-1.5 before:content-['·']">
          {created}
        </time>
      )}
      {size && <span className="before:mr-1.5 before:content-['·']">{size}</span>}
      {numberLabel(item) && (
        <span title="Its number in the Library — AI chat links to it as this" className="before:mr-1.5 before:content-['·']">
          {numberLabel(item)}
        </span>
      )}
    </span>
  );
}

function FileDetails({ item }: { item: LibraryItem }) {
  return (
    <div className="text-xs">
      <Section>
        <div>
          <p className="text-[11px] text-ink2">{kindLabel(item)}</p>
          <p className="text-[13px] leading-5 font-semibold text-ink [overflow-wrap:anywhere]">
            <SiteText untrusted>{item.title}</SiteText>
          </p>
        </div>
      </Section>
      {item.kind === "pdf" && (
        <Section>
          <p>
            <PdfNote item={item} />
          </p>
        </Section>
      )}
      <Section title="Details">
        <Rows rows={fileRows(item)} />
        {numberLabel(item) && <p className="text-[11px] text-ink2">AI chat links to this file by its number in the Library.</p>}
      </Section>
    </div>
  );
}

function Body({ item }: { item: LibraryItem }) {
  if (item.kind === "csv" || item.kind === "zip") {
    const table = tablePreview(item.preview);
    const pack = item.kind === "zip" ? packOf(item.preview) : null;
    const files = pack?.files.length ? <PackFiles files={pack.files} sampled={pack.file} /> : null;
    if (table) {
      return (
        <>
          {files}
          <LargeTable
            table={table}
            file={pack?.file}
            fill
            footer={<p className="shrink-0 border-t border-line px-4 py-2 text-[11px] text-ink2">Sorting moves the preview rows only. Each row keeps its number from the file.</p>}
          />
        </>
      );
    }
    if (files) return files;
    return (
      <Panel icon={item.kind === "zip" ? FileArchive : kindIcon(item)} title={item.kind === "zip" ? "A ZIP archive" : "A CSV file"}>
        There is no preview of what is inside. Download it to open it in your spreadsheet app.
      </Panel>
    );
  }

  if (item.kind === "pdf") {
    if (item.cover) {
      return (
        <>
          <LargeCover src={item.cover} title={item.title} />
          {/* Where the details panel isn't shown, this is the only place that says it. */}
          <p className="hidden shrink-0 text-xs max-[1060px]:block">
            <PdfNote item={item} />
          </p>
        </>
      );
    }
    return (
      <Panel icon={kindIcon(item)} title="No cover image">
        Download the PDF to read every page in your PDF viewer, or to send it on.
      </Panel>
    );
  }

  if (item.kind === "image") {
    const src = item.cover ?? item.url;
    if (src) return <LargeImage src={src} title={item.title} />;
    return (
      <Panel icon={kindIcon(item)} title="No preview">
        Download the image to view it.
      </Panel>
    );
  }

  const excerpt = excerptOf(item.preview);
  if (excerpt) {
    return (
      <div tabIndex={0} role="region" aria-label="Opening text" className={`min-h-0 flex-1 overflow-y-auto rounded-lg border border-line ${DOTS} px-5 py-7 ${FOCUS}`}>
        <article className="mx-auto w-full max-w-[680px] border border-line2 bg-panel px-[clamp(20px,7%,52px)] py-10">
          <h2 className="text-[20px] leading-[27px] font-semibold text-ink [overflow-wrap:anywhere]">
            <SiteText untrusted>{item.title}</SiteText>
          </h2>
          <p className="mt-5 text-[11px] text-ink3">Opening text</p>
          <p className="mt-1.5 max-w-[68ch] text-[13px] leading-[21px] whitespace-pre-line text-ink [overflow-wrap:anywhere]">
            <SiteText untrusted>{readableExcerpt(excerpt, item.title)}</SiteText>
          </p>
          <p className="mt-5 border-t border-line pt-3 text-[11px] text-ink2">
            The Library keeps the first lines as a preview. Download the {extLabel(item.fileName) || "file"} for the whole document.
          </p>
        </article>
      </div>
    );
  }
  return (
    <Panel icon={kindIcon(item)} title={extLabel(item.fileName) ? `A ${extLabel(item.fileName)} file` : "A document"}>
      There is no preview of this file. Download it to open it.
    </Panel>
  );
}

const DOTS = "bg-[radial-gradient(var(--dots)_1px,transparent_1px)] bg-[size:20px_20px]";

/** A file with nothing to show: what it is, and how to see it. */
function Panel({ icon: Icon, title, children }: { icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>; title: string; children: React.ReactNode }) {
  return (
    <div className={`flex min-h-0 flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-line px-6 py-12 text-center ${DOTS}`}>
      <Icon className="size-8 text-ink3" aria-hidden />
      <h2 className="text-[13px] font-semibold text-ink">{title}</h2>
      <p className="max-w-[52ch] text-xs text-ink2">{children}</p>
    </div>
  );
}

function Missing({ brain, linked }: { brain: string | null; linked: boolean }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-line bg-panel px-6 py-12 text-center">
      <FileX className="size-6 text-ink3" aria-hidden />
      <div>
        <h1 className="text-[13px] font-semibold text-ink [overflow-wrap:anywhere]">
          {brain ? `This file is not in the ${brain} Library` : "This file is not in the General Library"}
        </h1>
        <p className="mx-auto mt-1 max-w-[60ch] text-xs leading-[18px] text-ink2">
          {/* The link chose the Library, so the header's property would not change where it looks. */}
          {linked
            ? "It may have been deleted since the link was made."
            : "It may have been deleted, or it belongs to another property. Switch property in the header to look there."}
        </p>
      </div>
      <Link href="/library" className="rn-btn rn-btn-pri">
        Back to the Library
      </Link>
    </div>
  );
}

function Failed({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-3 rounded-lg border border-line bg-panel px-6 py-12 text-center">
      <TriangleAlert className="size-6 text-bad" aria-hidden />
      <div>
        <h1 className="text-[13px] font-semibold text-ink">This file did not load</h1>
        <p className="mt-1 text-xs text-ink2">Something went wrong reading it. The file itself is untouched.</p>
      </div>
      <button type="button" onClick={onRetry} className="rn-btn rn-btn-pri">
        <RotateCw aria-hidden /> Try again
      </button>
    </div>
  );
}
