"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Download, ExternalLink, FolderOpen, LoaderCircle, RotateCw, X } from "lucide-react";
import { formatSize } from "@/components/library/format";
import { useProperty } from "@/components/providers/PropertyProvider";
import { BrandIcon } from "@/components/ui/BrandIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import type { CarouselPdfResult, SkippedSlide } from "@/lib/carousels/pdf";
import type { EditorDoc } from "@/lib/carousels/useCarousels";

/**
 * "LinkedIn PDF" in the editor's toolbar, next to Export ZIP: the painted slides as a PDF, one
 * slide per page at the carousel's size (POST /api/carousels/<id>/pdf), filed in the Library.
 *
 *   idle      the button; disabled, with the reason as its tooltip, while no slide is painted or
 *             slides are still painting
 *   working   a spinner and "Making PDF…"
 *   done      a line under the toolbar: pages and size, "Open in Library" and "Download"
 *   print     no Chrome, Edge, Brave or Chromium to print with: "Open print view" opens the
 *             document once in a new tab for the browser's own Save as PDF; once used, the line
 *             offers a fresh one (each link works once, for ten minutes)
 *   error     the reason in plain words under the toolbar, and the button reads "Retry PDF"
 *
 * It saves the editor first (`onBeforeExport`): the server prints the stored carousel, and the
 * autosave runs 800 ms behind the last edit. A save that fails is an error, not a PDF of the
 * older stored carousel.
 *
 * Exporting an unchanged carousel again hands back the PDF already in the Library (`reused`),
 * and the line says so rather than "saved".
 *
 * Renders the button and, when there is something to say, a full-width line: the toolbar is a
 * wrapping flex row, so `basis-full` puts the line on a row of its own under the buttons.
 */

type Done = Extract<CarouselPdfResult, { ok: true }>;

type State =
  | { status: "idle" }
  | { status: "working" }
  | { status: "done"; result: Done }
  | { status: "print"; message: string; renderUrl: string; opened: boolean }
  | { status: "error"; message: string };

const ACTION = "rn-btn rn-btn-sm";
const LINE = "flex basis-full flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-line2 bg-raise px-3 py-1.5 text-xs text-ink";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "2 unpainted slides left out", and the slides whose image could not be printed, if any. */
function skippedNote(skipped: SkippedSlide[]): string {
  const unpainted = skipped.filter((s) => s.reason === "unpainted").length;
  const broken = skipped.length - unpainted;
  const parts: string[] = [];
  if (unpainted) parts.push(`${plural(unpainted, "unpainted slide", "unpainted slides")} left out`);
  if (broken) parts.push(`${plural(broken, "slide", "slides")} whose image could not be printed left out`);
  return parts.join(", ");
}

export function LinkedInPdfButton({
  doc,
  painted,
  painting,
  onBeforeExport,
}: {
  doc: EditorDoc;
  /** How many slides have an image. */
  painted: number;
  /** Slides are being painted right now. */
  painting: boolean;
  /** Saves the editor first; false means the save did not land, and no PDF is made. */
  onBeforeExport?: () => Promise<boolean | void> | boolean | void;
}) {
  const { selected } = useProperty();
  const [state, setState] = useState<State>({ status: "idle" });
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  // Another carousel opened in the same editor starts fresh, and an answer still on its way for
  // the one before is dropped.
  const docId = useRef(doc.id);
  useEffect(() => {
    docId.current = doc.id;
    setState({ status: "idle" });
  }, [doc.id]);

  const working = state.status === "working";
  const reason = !painted
    ? "Paint at least one slide to make a PDF"
    : painting
      ? "Wait until the slides finish painting"
      : `One ${doc.ratio} slide per page, saved to the Library, ready to upload to LinkedIn`;
  const disabled = !painted || painting || working;

  async function make() {
    const id = doc.id;
    const current = () => live.current && docId.current === id;
    setState({ status: "working" });
    try {
      // The server prints what is stored: a PDF made after a failed save would quietly lack the
      // latest edit, so it is not made at all.
      if ((await onBeforeExport?.()) === false) {
        if (current()) setState({ status: "error", message: "Your latest changes could not be saved, so no PDF was made. Try again." });
        return;
      }
      const res = await fetch(`/api/carousels/${encodeURIComponent(id)}/pdf`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(selected?.siteUrl ? { siteUrl: selected.siteUrl } : {}),
      });
      const json = (await res.json().catch(() => null)) as CarouselPdfResult | null;
      if (!current()) return;
      if (json && json.ok === true) {
        setState({ status: "done", result: json });
      } else if (json && json.ok === false && json.reason === "pdf_unavailable" && json.renderUrl) {
        setState({ status: "print", message: json.message, renderUrl: json.renderUrl, opened: false });
      } else {
        const message = json && json.ok === false && json.message ? json.message : "The PDF could not be made. Try again.";
        setState({ status: "error", message });
      }
    } catch {
      if (current()) setState({ status: "error", message: "The app did not answer. Try again." });
    }
  }

  const dismiss = (
    <button
      type="button"
      onClick={() => setState({ status: "idle" })}
      className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm ml-auto"
      aria-label="Dismiss"
      title="Dismiss"
    >
      <X aria-hidden />
    </button>
  );

  return (
    <>
      {/* The tooltip sits on a wrapper: a disabled button gets no pointer events in every browser. */}
      <span title={reason} className="inline-flex">
        <button
          type="button"
          onClick={() => void make()}
          disabled={disabled}
          aria-busy={working || undefined}
          aria-describedby={disabled && !working ? `pdf-why-${doc.id}` : undefined}
          className="rn-btn"
        >
          {working ? (
            <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden />
          ) : state.status === "error" ? (
            <RotateCw aria-hidden />
          ) : (
            <span aria-hidden className="flex">
              <BrandIcon name="linkedin" size={16} showTitle={false} />
            </span>
          )}
          {working ? "Making PDF…" : state.status === "error" ? "Retry PDF" : "LinkedIn PDF"}
        </button>
        {disabled && !working && (
          <span id={`pdf-why-${doc.id}`} className="sr-only">
            {reason}
          </span>
        )}
      </span>

      {state.status === "done" && (
        <div role="status" className={LINE}>
          <StatusMark tone="ok" wrap className="font-medium">
              {state.result.reused ? "LinkedIn PDF already in the Library" : "LinkedIn PDF saved to the Library"}
              {state.result.librarySeq ? ` as #${state.result.librarySeq}` : ""}
              <span className="font-normal text-ink2">
                {" · "}
                {state.result.reused ? "nothing changed since it was made · " : ""}
                {plural(state.result.pages, "page", "pages")}
                {state.result.bytes ? ` · ${formatSize(state.result.bytes)}` : ""}
                {state.result.skipped.length ? ` · ${skippedNote(state.result.skipped)}` : ""}
              </span>
          </StatusMark>
          <span className="flex flex-wrap items-center gap-2">
            <Link href={state.result.viewHref} className={ACTION}>
              <FolderOpen aria-hidden /> Open in Library
            </Link>
            <a href={state.result.downloadHref} download={state.result.fileName} className={ACTION}>
              <Download aria-hidden /> Download
            </a>
          </span>
          {dismiss}
        </div>
      )}

      {state.status === "print" && (
        <div role="status" className={LINE}>
          <span className="min-w-60 flex-1">{state.message}</span>
          {state.opened ? (
            <button type="button" onClick={() => void make()} className={ACTION}>
              <RotateCw aria-hidden /> New print view
            </button>
          ) : (
            <a
              href={state.renderUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setState({ ...state, opened: true })}
              className={ACTION}
            >
              <ExternalLink aria-hidden /> Open print view
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          )}
          {dismiss}
        </div>
      )}

      {state.status === "error" && (
        <div role="alert" className={LINE}>
          <StatusMark tone="bad" wrap className="flex-1">
            {state.message}
          </StatusMark>
          {dismiss}
        </div>
      )}
    </>
  );
}
