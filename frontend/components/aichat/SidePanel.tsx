"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { FileText, ImageOff, Maximize2, Minimize2, X } from "lucide-react";
import { excerptOf, packOf, pagesLabel, pdfPages, tablePreview } from "@/components/library/format";
import { LargeTable, PackFiles } from "@/components/library/Previews";
import { SiteText } from "@/components/v2/SiteIcon";
import type { RunArtifact } from "@/lib/ai/agent/protocol";
import type { CarouselDoc } from "@/lib/carousels/types";
import type { FlowRecord } from "@/lib/flow/types";
import type { LibraryItem } from "@/lib/library/types";
import { pictureUrl } from "@/lib/pictures/url";
import { besideSource, textFileUrl } from "./beside";
import { ChatAnswer } from "./ChatAnswer";
import { libraryScopedHref, openHrefOf } from "./runState";

/**
 * Something a reply made, beside the conversation: a table, a document, slides, a picture or a PDF's
 * first page, as the Library, Carousels or AI Flow has it now. It only reads (./beside).
 *
 * An AI wrote most of this, so words are drawn by the app's own Markdown and never as HTML, pictures
 * are only the app's own saved files, and site icons are only ones it already has.
 */

type Content =
  | { state: "loading" }
  | { state: "missing" | "failed" }
  | { state: "file"; item: LibraryItem; text: string | null }
  | { state: "carousel"; doc: CarouselDoc }
  | { state: "words"; text: string };

/** Long enough for any report. A bigger file opens on its own page. */
const MAX_TEXT = 400_000;

async function read(artifact: RunArtifact, scope: string | null | undefined, signal: AbortSignal): Promise<Content> {
  const source = besideSource(artifact, scope);
  if (!source) return { state: "missing" };
  const res = await fetch(source.url, { cache: "no-store", signal });
  if (res.status === 404 || res.status === 400) return { state: "missing" };
  if (!res.ok) return { state: "failed" };
  const json = (await res.json()) as { item?: LibraryItem; doc?: CarouselDoc; flow?: FlowRecord };
  if (source.from === "carousel") return json.doc?.slides ? { state: "carousel", doc: json.doc } : { state: "missing" };
  if (source.from === "flow") {
    const text = json.flow ? flowText(json.flow, artifact.flow?.nodeIds) : "";
    return text ? { state: "words", text } : { state: "missing" };
  }
  if (!json.item) return { state: "missing" };
  const file = textFileUrl(json.item.url);
  let text: string | null = null;
  if (file && (json.item.bytes ?? 0) <= MAX_TEXT) {
    const body = await fetch(file, { signal });
    if (body.ok) text = await body.text();
  }
  return { state: "file", item: json.item, text };
}

/** An AI Flow document's words: the card this reply changed, or else the longest one. */
function flowText(flow: FlowRecord, changed?: string[]): string {
  const cards = flow.nodes.flatMap((n) => {
    const markdown = (n.data as { markdown?: unknown } | undefined)?.markdown;
    return typeof markdown === "string" && markdown.trim() ? [{ id: String(n.id), markdown }] : [];
  });
  const mine = cards.filter((c) => changed?.includes(c.id));
  return (mine.length ? mine : cards).sort((a, b) => b.markdown.length - a.markdown.length)[0]?.markdown ?? "";
}

function Picture({ address, alt, className }: { address: string | null | undefined; alt: string; className: string }) {
  const [failed, setFailed] = useState(false);
  const safe = pictureUrl(address, { untrusted: true });
  if (!safe || failed) return <ImageOff className="size-6 text-ink3" aria-label={alt} />;
  // eslint-disable-next-line @next/next/no-img-element -- a saved file of unknown size, shown as it is
  return <img src={safe} alt={alt} loading="lazy" onError={() => setFailed(true)} className={className} />;
}

function Words({ text }: { text: string }) {
  return (
    <article className="mx-auto max-w-[700px] px-7 pt-7 pb-12">
      <ChatAnswer text={text} />
    </article>
  );
}

function File({ item, text }: { item: LibraryItem; text: string | null }) {
  if (text !== null) {
    if (!item.url?.includes(".txt")) return <Words text={text} />;
    // A plain text file (llms.txt) as it is, not as Markdown: its exact lines are what matter.
    return (
      <pre tabIndex={0} aria-label={item.title} className="p-[18px] font-mono text-xs leading-5 whitespace-pre-wrap text-ink [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-acc">
        {text}
      </pre>
    );
  }
  const table = tablePreview(item.preview);
  const pack = packOf(item.preview);
  const pages = pdfPages(item.preview);
  const excerpt = excerptOf(item.preview);
  return (
    <div className="flex flex-col gap-3 p-[18px] pb-10">
      {pack && pack.files.length > 0 && <PackFiles files={pack.files} sampled={pack.file} />}
      {table && <LargeTable table={table} file={pack?.file} />}
      {item.cover && (
        <figure className="m-0 flex flex-col gap-2 text-xs text-ink2">
          <div className="flex min-h-40 items-center justify-center overflow-hidden rounded-md border border-line2 bg-panel">
            <Picture address={item.cover} alt={item.kind === "pdf" ? `First page of ${item.title}` : item.title} className="max-h-[70vh] w-full object-contain" />
          </div>
          {item.kind === "pdf" && <figcaption>{pages ? `First of ${pagesLabel(pages)}. ` : ""}Open it in the Library to download the whole PDF.</figcaption>}
        </figure>
      )}
      {!table && !item.cover && !pack && (
        <p className="text-[13px] leading-5 text-ink2">{excerpt ? <SiteText untrusted>{excerpt}</SiteText> : "This file can't be shown here. Open it to see it."}</p>
      )}
    </div>
  );
}

function Slides({ doc }: { doc: CarouselDoc }) {
  return (
    <ol className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-x-4 gap-y-5 p-6">
      {doc.slides.map((slide, i) => (
        <li key={slide.id} className="flex min-w-0 flex-col gap-2">
          <div className="flex aspect-[4/5] items-center justify-center overflow-hidden rounded-md border border-line2 bg-panel">
            {slide.imageUrl ? (
              <Picture address={slide.imageUrl} alt={slide.headline || `Slide ${i + 1}`} className="h-full w-full object-contain" />
            ) : (
              <span className="flex h-full w-full flex-col justify-end gap-2 p-4">
                <span className="text-[16px] leading-[22px] font-semibold [overflow-wrap:anywhere]">{slide.headline}</span>
                <span className="text-xs text-ink2 [overflow-wrap:anywhere]">{slide.body}</span>
              </span>
            )}
          </div>
          <span className="text-[11px] text-ink3">
            Slide {i + 1} of {doc.slides.length}
            {slide.imageUrl ? "" : ", not painted yet"}
          </span>
        </li>
      ))}
    </ol>
  );
}

function Note({ children, onRetry }: { children: ReactNode; onRetry?: () => void }) {
  return (
    <div role="status" className="flex flex-col items-center gap-3 px-6 py-14 text-center text-[13px] leading-5 text-ink2">
      <FileText className="size-6 text-ink3" aria-hidden />
      {children}
      {onRetry && (
        <button type="button" onClick={onRetry} className="rn-btn">
          Try again
        </button>
      )}
    </div>
  );
}

export function SidePanel({
  artifact,
  kind,
  scope,
  full,
  canFill,
  onFull,
  onClose,
}: {
  artifact: RunArtifact;
  /** "Spreadsheet", "PDF" … */
  kind: string;
  scope?: string | null;
  full: boolean;
  /** False when the panel already takes the whole chat area. */
  canFill: boolean;
  onFull: (full: boolean) => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const close = useRef<HTMLButtonElement>(null);
  const [content, setContent] = useState<Content>({ state: "loading" });
  const [tries, setTries] = useState(0);
  const opens = openHrefOf(artifact);
  const href = opens ? libraryScopedHref(opens, scope) : null;

  useEffect(() => {
    const stop = new AbortController();
    read(artifact, scope, stop.signal).then(
      (next) => !stop.signal.aborted && setContent(next),
      () => !stop.signal.aborted && setContent({ state: "failed" }),
    );
    return () => stop.abort();
  }, [artifact, scope, tries]);

  useEffect(() => {
    close.current?.focus({ preventScroll: true });
  }, []);

  return (
    <aside
      aria-label={artifact.title}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        e.preventDefault();
        if (full && canFill) onFull(false);
        else onClose();
      }}
      className="flex h-full min-h-0 flex-col bg-sunk text-ink"
    >
      <header className="flex h-12 shrink-0 items-center gap-0.5 border-b border-line pr-2 pl-[18px]">
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          <h2 className="truncate text-[14px] leading-5 font-semibold" title={artifact.title}>
            {artifact.title}
          </h2>
          <span className="shrink-0 text-xs text-ink3">{kind}</span>
        </div>
        {href && (
          <a
            href={href}
            onClick={(e) => {
              if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              router.push(href);
            }}
            className="rn-btn rn-btn-quiet"
          >
            Open
          </a>
        )}
        {canFill && (
          <button
            type="button"
            aria-pressed={full}
            aria-label={full ? "Show the chat beside it" : "Fill the chat area"}
            title={full ? "Show the chat beside it" : "Fill the chat area"}
            onClick={() => onFull(!full)}
            className="rn-btn rn-btn-quiet rn-btn-icon"
          >
            {full ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
          </button>
        )}
        <button ref={close} type="button" aria-label="Close the side panel" title="Close (Esc)" onClick={onClose} className="rn-btn rn-btn-quiet rn-btn-icon">
          <X aria-hidden />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {content.state === "loading" ? (
          <div role="status" aria-label="Opening" className="flex flex-col gap-3 p-[18px]">
            {[70, 100, 92, 100, 48].map((w, i) => (
              <div key={i} className="h-4 animate-pulse rounded bg-raise motion-reduce:animate-none" style={{ width: `${w}%` }} />
            ))}
          </div>
        ) : content.state === "file" ? (
          <File item={content.item} text={content.text} />
        ) : content.state === "carousel" ? (
          <Slides doc={content.doc} />
        ) : content.state === "words" ? (
          <Words text={content.text} />
        ) : content.state === "missing" ? (
          <Note>Couldn&apos;t find it. It may have been deleted.</Note>
        ) : (
          <Note
            onRetry={() => {
              setContent({ state: "loading" });
              setTries((n) => n + 1);
            }}
          >
            Couldn&apos;t open it.
          </Note>
        )}
      </div>
    </aside>
  );
}

/** The bar between the conversation and the panel: drag it, or use the arrow keys, Home and End. */
export function PanelGrip({ width, min, max, onWidth }: { width: number; min: number; max: number; onWidth: (width: number) => void }) {
  const from = useRef<{ x: number; width: number } | null>(null);
  const [held, setHeld] = useState(false);
  const set = (w: number) => onWidth(Math.round(Math.max(min, Math.min(max, w))));
  const end = () => {
    from.current = null;
    setHeld(false);
  };
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="Resize the side panel"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      onPointerDown={(e: PointerEvent<HTMLDivElement>) => {
        from.current = { x: e.clientX, width };
        e.currentTarget.setPointerCapture(e.pointerId);
        setHeld(true);
      }}
      onPointerMove={(e) => from.current && set(from.current.width + from.current.x - e.clientX)}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={(e: KeyboardEvent) => {
        const to = { ArrowLeft: width + 24, ArrowRight: width - 24, Home: min, End: max }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        set(to);
      }}
      className="group relative z-[8] -mx-[5px] flex w-[11px] shrink-0 cursor-col-resize touch-none items-center justify-center focus-visible:outline-2 focus-visible:outline-acc"
    >
      <span aria-hidden className={`absolute inset-y-0 left-[5px] w-px ${held ? "bg-acc" : "bg-line2 group-hover:bg-acc"}`} />
      <span aria-hidden className={`relative h-9 w-[5px] rounded-[3px] border bg-raise ${held ? "border-acc" : "border-line2 group-hover:border-acc"}`} />
    </div>
  );
}
