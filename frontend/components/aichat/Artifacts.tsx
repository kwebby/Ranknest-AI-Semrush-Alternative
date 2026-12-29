"use client";

import { useState, type MouseEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  Download,
  ExternalLink,
  FileArchive,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  GalleryHorizontal,
  Link2,
  LoaderCircle,
  Printer,
  RotateCw,
  ScanSearch,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import type { ArtifactKind, RunArtifact } from "@/lib/ai/agent/protocol";
import { besideSource } from "./beside";
import { SiteText } from "@/components/v2/SiteIcon";
import { pictureUrl } from "@/lib/pictures/url";
import { downloadHrefOf, inAppPageHref, libraryScopedHref, openHrefOf } from "./runState";
import { CHAT_CARD, QUIET } from "./tone";

/**
 * A card per deliverable a run made (protocol `artifact`), under the answer: what it is, a small
 * preview, and where it opens.
 *
 * Opening never leaves the window or opens a second one: an in-app page (a Flow doc, an audit, a
 * carousel) is navigated to in place with the router, and a file opens on its Library page — the
 * raw /api/library/file URL would replace the app with the file. Files also offer a Download:
 * straight from the file URL when the artifact carries one, else the Library item is looked up
 * for it on click (tools point `href` at the item's page, which is what Open wants).
 * A plain web link (kind "link" to another site) is the one thing that opens outside.
 *
 * Library lookups name the conversation's property (`scope`): the run filed its files there, and
 * the Library otherwise looks in the header's property — which is someone else's Library when an
 * older chat from another property is open ("All properties").
 *
 * A carousel's LinkedIn PDF that could not be printed where it was made (`printCarouselId`: no
 * browser to print with) offers "Print view" instead, as the carousel editor's LinkedIn PDF button does:
 * each click asks for a fresh one-time link (POST /api/carousels/<id>/pdf), then "Open print view"
 * opens it in a new tab for the browser's Save as PDF. Where the app can print now, the
 * same click files the PDF and the card says so, with the way to the Library. An AI Flow
 * document's PDF from flow_export (`printFlow`) does the same through POST /api/flow/pdf.
 *
 * Words and addresses here come from a run, so pictures are only the app's own saved files and site
 * icons only ones it already has (`untrusted`).
 */

/** Kinds that are one file in the Library, so they can be downloaded. */
const FILE_KINDS = new Set<ArtifactKind>(["pdf", "csv", "zip", "doc", "image", "llms"]);

const KIND: Record<ArtifactKind, { icon: LucideIcon; label: string }> = {
  pdf: { icon: FileText, label: "PDF" },
  csv: { icon: FileSpreadsheet, label: "Spreadsheet" },
  // An audit's CSV pack or a carousel's slide images (carousel_zip): the card names which in its title.
  zip: { icon: FileArchive, label: "ZIP" },
  doc: { icon: FileText, label: "Document" },
  flow: { icon: Workflow, label: "AI Flow doc" },
  carousel: { icon: GalleryHorizontal, label: "Carousel" },
  audit: { icon: ScanSearch, label: "Site audit" },
  image: { icon: FileImage, label: "Image" },
  llms: { icon: FileCode, label: "llms.txt" },
  link: { icon: Link2, label: "Link" },
};

/** What a deliverable is, in words. */
export const kindWord = (a: Pick<RunArtifact, "kind">): string => (KIND[a.kind] ?? KIND.doc).label;

/** Cards sit in the answer's column, so they have a border and no fill. */
const CARD = `${CHAT_CARD} overflow-hidden text-ink`;
const ACTION = "rn-btn rn-btn-quiet rn-btn-sm";

/** Plain clicks go through the router; modifier clicks and middle clicks keep the browser's meaning. */
function useInPlace(href: string | null) {
  const router = useRouter();
  return (e: MouseEvent<HTMLAnchorElement>) => {
    if (!href || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    router.push(href);
  };
}

/** Look the Library item up for its file URL, then download it in place (no window, no page change). */
function LibraryDownload({ id, scope }: { id: string; scope?: string | null }) {
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const download = async () => {
    setState("busy");
    try {
      const res = await fetch(libraryScopedHref(`/api/library/${encodeURIComponent(id)}`, scope), { cache: "no-store" });
      const json = res.ok ? ((await res.json()) as { item?: { url?: string | null } }) : null;
      const url = json?.item?.url ? downloadHrefOf(json.item.url) : null;
      if (!url) throw new Error("no file");
      const a = document.createElement("a");
      a.href = url;
      a.download = "";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setState("idle");
    } catch {
      setState("failed");
    }
  };
  return (
    <>
      <button
        type="button"
        onClick={() => void download()}
        disabled={state === "busy"}
        className={ACTION}
      >
        <Download aria-hidden /> Download
      </button>
      {state === "failed" && (
        <span role="alert" className="basis-full text-xs text-danger">
          Couldn&apos;t find that file in the Library. It may have been deleted.
        </span>
      )}
    </>
  );
}

type PrintState =
  | { status: "idle" }
  | { status: "working" }
  | { status: "ready"; url: string; opened: boolean }
  | { status: "filed"; viewHref: string }
  | { status: "failed"; message: string };

/**
 * The print view of a PDF the run could not print — a carousel's LinkedIn PDF, an AI Flow
 * document's (`endpoint` + `body` name which) — made fresh on each click (a link works once).
 */
function PrintView({ endpoint, body, scope }: { endpoint: string; body?: Record<string, string>; scope?: string | null }) {
  const [state, setState] = useState<PrintState>({ status: "idle" });
  const make = async () => {
    setState({ status: "working" });
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, ...(scope ? { siteUrl: scope } : {}) }),
      });
      const json = (await res.json().catch(() => null)) as
        | { ok: true; viewHref: string }
        | { ok: false; reason?: string; message?: string; renderUrl?: string }
        | null;
      // Filed (the app printed it): its Library page, in the Library the chat files into.
      if (json?.ok === true && inAppPageHref(json.viewHref)) setState({ status: "filed", viewHref: libraryScopedHref(json.viewHref, scope) });
      else if (json?.ok === false && json.reason === "pdf_unavailable" && json.renderUrl && json.renderUrl.startsWith("/api/")) {
        setState({ status: "ready", url: json.renderUrl, opened: false });
      } else setState({ status: "failed", message: (json?.ok === false && json.message) || "The print view could not be made. Try again." });
    } catch {
      setState({ status: "failed", message: "The app did not answer. Try again." });
    }
  };
  const go = useInPlace(state.status === "filed" ? state.viewHref : null);
  if (state.status === "ready" && !state.opened) {
    return (
      <a
        href={state.url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => setState({ ...state, opened: true })}
        className={ACTION}
      >
        <ExternalLink aria-hidden /> Open print view
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    );
  }
  if (state.status === "filed") {
    return (
      <a href={state.viewHref} onClick={go} className={ACTION}>
        PDF saved — open in Library
      </a>
    );
  }
  return (
    <>
      <button type="button" onClick={() => void make()} disabled={state.status === "working"} aria-busy={state.status === "working" || undefined} className={ACTION}>
        {state.status === "working" ? (
          <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden />
        ) : state.status === "ready" ? (
          <RotateCw aria-hidden />
        ) : (
          <Printer aria-hidden />
        )}
        {state.status === "working" ? "Making print view…" : state.status === "ready" ? "New print view" : "Print view"}
      </button>
      {state.status === "failed" && (
        <span role="alert" className="basis-full text-xs text-danger">
          {state.message}
        </span>
      )}
    </>
  );
}

function Actions({ artifact, scope, onBeside }: CardProps) {
  const opens = openHrefOf(artifact);
  const open = opens ? libraryScopedHref(opens, scope) : null;
  const download = downloadHrefOf(artifact.href);
  const lookup =
    !download && FILE_KINDS.has(artifact.kind) && (artifact.librarySeq != null || artifact.libraryId)
      ? String(artifact.librarySeq ?? artifact.libraryId)
      : null;
  const external = !open && /^https?:\/\//i.test(artifact.href) ? artifact.href : null;
  const go = useInPlace(open);
  return (
    <div className="flex flex-wrap items-center gap-0.5">
      {onBeside && besideSource(artifact, scope) && (
        <button type="button" onClick={() => onBeside(artifact)} className="rn-btn rn-btn-sm mr-1">
          Open beside
        </button>
      )}
      {open && (
        <a href={open} onClick={go} className={onBeside ? ACTION : "rn-btn rn-btn-sm"}>
          Open
        </a>
      )}
      {download && (
        <a
          href={download}
          download
          className={ACTION}
        >
          <Download aria-hidden /> Download
        </a>
      )}
      {lookup && <LibraryDownload id={lookup} scope={scope} />}
      {artifact.printCarouselId && <PrintView endpoint={`/api/carousels/${encodeURIComponent(artifact.printCarouselId)}/pdf`} scope={scope} />}
      {artifact.printFlow && (
        <PrintView endpoint="/api/flow/pdf" body={{ flowId: artifact.printFlow.flowId, nodeId: artifact.printFlow.nodeId }} scope={scope} />
      )}
      {external && (
        <a
          href={external}
          target="_blank"
          rel="noopener noreferrer"
          className={ACTION}
        >
          Open <ExternalLink aria-hidden />
        </a>
      )}
    </div>
  );
}

interface CardProps {
  artifact: RunArtifact;
  scope?: string | null;
  /** Show it beside the conversation, where there's room for that. */
  onBeside?: (artifact: RunArtifact) => void;
}

/** A run chose the address, so it's one of the app's own saved pictures or nothing. */
function Picture({ address, className, children = null }: { address?: string; className: string; children?: ReactNode }) {
  const [failed, setFailed] = useState(false);
  const safe = pictureUrl(address, { untrusted: true });
  if (!safe || failed) return <>{children}</>;
  // eslint-disable-next-line @next/next/no-img-element -- a saved file of unknown size, shown as it is
  return <img src={safe} alt="" loading="lazy" onError={() => setFailed(true)} className={className} />;
}

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** A card's top row: what it is, its name, and where it opens. */
function Row({ artifact, scope, onBeside, meta, picture, children }: CardProps & { meta?: ReactNode; picture?: ReactNode; children?: ReactNode }) {
  const { icon: Icon, label } = KIND[artifact.kind] ?? KIND.doc;
  return (
    <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2.5 py-3 pr-2.5 pl-3.5">
      {picture ?? (
        <span className="flex size-9 shrink-0 items-center justify-center rounded-[9px] bg-raise text-ink2">
          <Icon className="size-[18px]" aria-hidden />
        </span>
      )}
      <div className="min-w-0 flex-[1_1_180px]">
        <p className="text-[14px] leading-5 font-medium [overflow-wrap:anywhere]">
          <SiteText untrusted>{artifact.title}</SiteText>
        </p>
        <p className={`text-xs leading-[18px] ${QUIET}`}>
          {label}
          {meta ? <> · {meta}</> : null}
          {artifact.librarySeq != null ? <> · Library #{artifact.librarySeq}</> : null}
        </p>
        {children}
      </div>
      <div className="ml-auto">
        <Actions artifact={artifact} scope={scope} onBeside={onBeside} />
      </div>
    </div>
  );
}

/** The first rows of a CSV, as the Library shows them — enough to recognise it, never the whole table. */
function CsvCard({ artifact, scope, onBeside }: CardProps) {
  const p = artifact.preview ?? {};
  const headers = p.headers ?? [];
  const rows = (p.rows ?? []).slice(0, 5);
  return (
    <div className={CARD}>
      <Row artifact={artifact} scope={scope} onBeside={onBeside} meta={p.rowCount != null ? count(p.rowCount, "row") : undefined} />
      {headers.length > 0 && (
        <div className="overflow-x-auto border-t border-line">
          <table className="rn-tbl">
            <thead>
              <tr>
                {headers.map((h, i) => (
                  <th key={i} scope="col" className="max-w-[180px] truncate">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri}>
                  {headers.map((_, ci) => (
                    <td key={ci} title={String(row[ci] ?? "")} className="max-w-[180px] truncate text-ink2">
                      <SiteText untrusted>{String(row[ci] ?? "")}</SiteText>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** The cover the PDF maker rendered (page 1), or a plain page shape when there is none. */
function PdfCard({ artifact, scope, onBeside }: CardProps) {
  const p = artifact.preview ?? {};
  return (
    <div className={CARD}>
      <Row
        artifact={artifact}
        scope={scope}
        onBeside={onBeside}
        meta={p.pages ? count(p.pages, "page") : undefined}
        picture={
          <span className="flex h-[68px] w-[50px] shrink-0 items-center justify-center overflow-hidden rounded-[4px] border border-line2 bg-sunk">
            <Picture address={p.imageUrl} className="h-full w-full object-cover object-top">
              <FileText className="size-5 text-ink3" aria-hidden />
            </Picture>
          </span>
        }
      />
    </div>
  );
}

/** Flow docs, audits, carousels, images, llms.txt, ZIPs and links: a title, a line of preview, Open. */
function PlainCard({ artifact, scope, onBeside }: CardProps) {
  const p = artifact.preview ?? {};
  const meta =
    artifact.kind === "zip" && p.rowCount != null
      ? count(p.rowCount, "file")
      : p.pages
        ? count(p.pages, artifact.kind === "carousel" ? "slide" : "page")
        : undefined;
  const { icon: Icon } = KIND[artifact.kind] ?? KIND.doc;
  const pictured = !!p.imageUrl && (artifact.kind === "carousel" || artifact.kind === "image");
  return (
    <div className={CARD}>
      <Row
        artifact={artifact}
        scope={scope}
        onBeside={onBeside}
        meta={meta}
        picture={
          pictured ? (
            <span className="flex h-[68px] w-14 shrink-0 items-center justify-center overflow-hidden rounded-[5px] border border-line2 bg-sunk">
              <Picture address={p.imageUrl} className="h-full w-full object-cover">
                <Icon className="size-5 text-ink3" aria-hidden />
              </Picture>
            </span>
          ) : undefined
        }
      >
        {p.excerpt && (
          <p className={`mt-1 line-clamp-2 text-xs leading-[18px] ${QUIET}`}>
            <SiteText untrusted>{p.excerpt}</SiteText>
          </p>
        )}
      </Row>
    </div>
  );
}

export function ArtifactCard(props: CardProps) {
  const { artifact } = props;
  if (artifact.kind === "csv") return <CsvCard {...props} />;
  if (artifact.kind === "pdf") return <PdfCard {...props} />;
  return <PlainCard {...props} />;
}

export function ArtifactList({ artifacts, ...card }: { artifacts: readonly RunArtifact[] } & Omit<CardProps, "artifact">) {
  if (!artifacts.length) return null;
  return (
    <ul className="grid gap-2.5" aria-label="What I made">
      {artifacts.map((a) => (
        <li key={a.id} className="min-w-0">
          <ArtifactCard artifact={a} {...card} />
        </li>
      ))}
    </ul>
  );
}
