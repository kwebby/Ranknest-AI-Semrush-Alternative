"use client";

import { useCallback, useId, useRef, useState, type DragEvent } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  AppWindow,
  ChevronDown,
  FileJson,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  LoaderCircle,
  Paperclip,
  RotateCcw,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  ATTACHMENT_ACCEPT,
  ATTACHMENT_TYPES_TEXT,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  MAX_IMAGE_BYTES,
  attachmentLabel,
  attachmentTypeOf,
  formatBytes,
  type ChatAttachment,
} from "@/lib/ai/attachments/types";
import { pageContextLabel, pageContextSummary, pageContextText, type PageContext, type PageContextSummary } from "@/lib/ai/attachments/pageContext";
import { dragHasFiles, trayStatus, type AttachmentsApi, type PendingAttachment } from "./attachments";

/**
 * The composer's attachment parts, shared by the AI chat page and the Dock (`compact`):
 * the paperclip, the tray of file chips (uploading with progress, failed with the reason and Try
 * again, ready), the "Include this page" chip with a preview of exactly what goes, the drop target,
 * and the chips a sent message keeps. Logic lives in ./attachments.ts.
 *
 * Every control is a real button with a name a screen reader reads ("Remove keywords.csv"); the
 * tray's status line is a polite live region; progress bars stop animating under reduced motion.
 */

/** What the paperclip's tooltip and the tray's hint say about the caps. */
export const ATTACH_HINT = `Attach up to ${MAX_ATTACHMENTS} files: ${ATTACHMENT_TYPES_TEXT}. Up to ${formatBytes(MAX_ATTACHMENT_BYTES)} each, pictures ${formatBytes(MAX_IMAGE_BYTES)}.`;

/** Said whenever a picture is attached: reading it is the user's AI model at work. */
export const PICTURE_HINT = "Pictures are read by your AI model, so they count toward this chat's AI usage like its replies.";

function iconFor(name: string, mime: string): LucideIcon {
  switch (attachmentTypeOf(name, mime)?.kind) {
    case "image":
      return ImageIcon;
    case "csv":
      return FileSpreadsheet;
    case "json":
      return FileJson;
    default:
      return FileText;
  }
}

/* ───────────────────────────── the paperclip ───────────────────────────── */

export function AttachButton({
  onFiles,
  disabled = false,
  compact = false,
}: {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  /** The Dock: the size of its toggles. */
  compact?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        accept={ATTACHMENT_ACCEPT}
        tabIndex={-1}
        aria-hidden
        className="sr-only"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          // Picking the same file again after removing it must fire again.
          e.target.value = "";
          if (files.length) onFiles(files);
        }}
      />
      <button
        type="button"
        onClick={() => input.current?.click()}
        disabled={disabled}
        aria-label="Attach files"
        title={ATTACH_HINT}
        className={`rn-btn rn-btn-quiet rn-btn-icon ${compact ? "rn-btn-sm" : ""}`}
      >
        <Paperclip aria-hidden />
      </button>
    </>
  );
}

/* ───────────────────────────── dropping files ───────────────────────────── */

/**
 * Drag-and-drop onto the composer. Only drags that carry files count (text dragged out of the
 * transcript is left to the textarea), and nested enter/leave pairs don't flicker the highlight.
 */
export function useFileDrop(onFiles: (files: File[]) => void, enabled = true) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const reset = useCallback(() => {
    depth.current = 0;
    setDragging(false);
  }, []);
  const handlers = {
    onDragEnter: (e: DragEvent) => {
      if (!enabled || !dragHasFiles(e.dataTransfer)) return;
      e.preventDefault();
      depth.current++;
      setDragging(true);
    },
    onDragOver: (e: DragEvent) => {
      if (!enabled || !dragHasFiles(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    },
    onDragLeave: (e: DragEvent) => {
      if (!enabled || !dragHasFiles(e.dataTransfer)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (!depth.current) setDragging(false);
    },
    onDrop: (e: DragEvent) => {
      if (!enabled || !dragHasFiles(e.dataTransfer)) return;
      e.preventDefault();
      reset();
      const files = Array.from(e.dataTransfer.files ?? []);
      if (files.length) onFiles(files);
    },
  };
  return { dragging, handlers };
}

/** The highlight over the composer while files are dragged onto it. */
export function DropOverlay({ compact = false }: { compact?: boolean }) {
  return (
    <div
      aria-hidden
      className={`pointer-events-none absolute -inset-px z-20 flex items-center justify-center rounded-[inherit] border-2 border-dashed border-acc bg-tint font-medium text-acc-ink ${
        compact ? "text-xs" : "text-[14px]"
      }`}
    >
      <Paperclip className="mr-1.5 size-4" aria-hidden /> Drop files to attach them
    </div>
  );
}

/* ───────────────────────────── the tray ───────────────────────────── */

function AttachmentChip({ item, onRemove, onRetry, compact }: { item: PendingAttachment; onRemove: () => void; onRetry: () => void; compact: boolean }) {
  const Icon = iconFor(item.name, item.mime);
  const failed = item.state === "error";
  const uploading = item.state === "uploading";
  const pct = Math.round(item.progress * 100);
  const line = failed
    ? item.error
    : uploading
      ? `Uploading ${pct}%`
      : item.attachment
        ? attachmentLabel(item.attachment)
        : formatBytes(item.size);
  return (
    <li
      className={`relative flex min-h-12 min-w-0 items-center gap-2 overflow-hidden rounded-[10px] border bg-panel py-1.5 pr-1 pl-2 ${
        failed ? "border-bad" : "border-line2"
      } ${compact ? "max-w-full" : "w-[230px] max-w-full"}`}
    >
      <span className={`flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-[7px] bg-raise ${failed ? "text-danger" : "text-ink2"}`}>
        {item.previewUrl && !failed ? (
          // A local object URL of the user's own picture: nothing is fetched from anywhere.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.previewUrl} alt="" className="h-full w-full object-cover" />
        ) : failed ? (
          <AlertTriangle className="size-4" aria-hidden />
        ) : (
          <Icon className="size-4" aria-hidden />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-medium text-ink" title={item.name}>
          {item.name}
        </span>
        <span className={`block text-[11px] leading-4 ${failed ? "text-danger" : "truncate text-ink2"}`}>{line}</span>
      </span>
      {uploading && <LoaderCircle className="size-3.5 shrink-0 animate-spin text-primary motion-reduce:animate-none" aria-hidden />}
      {failed && item.file && item.retryable !== false && (
        <button type="button" onClick={onRetry} aria-label={`Try ${item.name} again`} title="Try again" className="rn-btn rn-btn-quiet rn-btn-sm rn-btn-icon">
          <RotateCcw aria-hidden />
        </button>
      )}
      <button type="button" onClick={onRemove} aria-label={`Remove ${item.name}`} title="Remove" className="rn-btn rn-btn-quiet rn-btn-sm rn-btn-icon">
        <X aria-hidden />
      </button>
      {uploading && (
        <span aria-hidden className="absolute inset-x-0 bottom-0 h-[3px] bg-line">
          <span className="block h-full bg-acc transition-[width] duration-200 motion-reduce:transition-none" style={{ width: `${Math.max(4, pct)}%` }} />
        </span>
      )}
    </li>
  );
}

/**
 * "Include this page": off, a button that offers it; on, the page's chip with "What's sent" (the
 * exact text the model gets) and a remove button.
 */
export function PageContextChip({
  context,
  on,
  onChange,
  compact = false,
}: {
  context: PageContext;
  on: boolean;
  onChange: (on: boolean) => void;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const previewId = useId();
  if (!on) {
    return (
      <button
        type="button"
        onClick={() => onChange(true)}
        aria-pressed={false}
        title={`Send what this page shows (${context.title}) with your message. You'll see exactly what goes before you send.`}
        className="rn-chip max-w-full self-start border-dashed"
      >
        <AppWindow aria-hidden />
        <span className="truncate">Include this page</span>
      </button>
    );
  }
  const summary = pageContextSummary(context);
  return (
    <div className="w-full min-w-0">
      <div className="flex min-w-0 items-center gap-0.5 rounded-lg border border-acc bg-tint py-px pr-px pl-2.5 text-ink">
        <AppWindow className="mr-1.5 size-3.5 shrink-0 text-acc-ink" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-xs font-medium" title={context.title}>
          This page: {pageContextLabel(summary)}
        </span>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          aria-controls={previewId}
          className="rn-btn rn-btn-quiet rn-btn-sm text-ink"
        >
          What&apos;s sent
          <ChevronDown className={`transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`} aria-hidden />
        </button>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            onChange(false);
          }}
          aria-label="Don't include this page"
          title="Don't include this page"
          className="rn-btn rn-btn-quiet rn-btn-sm rn-btn-icon text-ink"
        >
          <X aria-hidden />
        </button>
      </div>
      {open && (
        <div
          id={previewId}
          role="region"
          tabIndex={0}
          aria-label="What is sent about this page"
          className={`mt-1.5 overflow-auto rounded-lg border border-line bg-panel px-2.5 py-2 focus-visible:outline-2 focus-visible:outline-acc ${compact ? "max-h-36" : "max-h-48"}`}
        >
          <p className="mb-1.5 text-[11px] leading-4 text-ink2">
            Sent as data with your message, from <span className="font-mono text-ink">{context.href}</span>. Nothing else on the page is read.
          </p>
          <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-4 text-ink">{pageContextText(context)}</pre>
        </div>
      )}
    </div>
  );
}

/** The tray above the composer's text box: the page chip, the file chips, and one status line. */
export function AttachmentTray({
  api,
  page,
  compact = false,
}: {
  api: AttachmentsApi;
  /** The page's context when the surface offers "Include this page". */
  page?: { context: PageContext; on: boolean; onChange: (on: boolean) => void } | null;
  compact?: boolean;
}) {
  const status = trayStatus(api.items);
  const pictures = api.items.some((i) => attachmentTypeOf(i.name, i.mime)?.kind === "image" && i.state !== "error");
  const empty = !api.items.length && !page && !api.notice;
  return (
    <div className={empty ? "hidden" : `flex flex-col gap-2 ${compact ? "max-h-[230px] overflow-y-auto px-2 pt-2" : "px-3 pt-3"}`}>
      {page && <PageContextChip context={page.context} on={page.on} onChange={page.onChange} compact={compact} />}
      {api.items.length > 0 && (
        <ul aria-label="Attached files" className={compact ? "grid grid-cols-2 gap-1" : "flex flex-wrap gap-2"}>
          {api.items.map((item) => (
            <AttachmentChip key={item.key} item={item} compact={compact} onRemove={() => api.remove(item.key)} onRetry={() => api.retry(item.key)} />
          ))}
        </ul>
      )}
      {/* Always mounted, so a screen reader hears the status arrive. */}
      <p role="status" aria-live="polite" className={status.text || pictures ? "text-[11px] leading-4 text-ink2" : "sr-only"}>
        {status.text ?? (pictures ? PICTURE_HINT : "")}
      </p>
      {api.notice && (
        <p role="alert" className="flex items-start gap-2 text-xs leading-[18px] text-ink">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-mid" aria-hidden />
          <span className="flex-1">{api.notice}</span>
          <button type="button" onClick={api.dismissNotice} aria-label="Dismiss" className="rn-btn rn-btn-quiet rn-btn-sm rn-btn-icon -my-1">
            <X aria-hidden />
          </button>
        </p>
      )}
    </div>
  );
}

/** Why Send is held, for its title: uploads still going, or failed files left in the tray. */
export function sendHeldReason(api: Pick<AttachmentsApi, "busy" | "failed">): string | null {
  if (api.busy) return "Wait for the files to finish uploading";
  if (api.failed) return "Remove the files that couldn't be attached, or try them again";
  return null;
}

/* ───────────────────────────── a sent message's chips ───────────────────────────── */

/** The files and page a user's message carried, above its bubble (from the saved turn after a reload). */
export function MessageAttachments({
  attachments,
  pageContext,
}: {
  attachments?: readonly ChatAttachment[];
  pageContext?: PageContextSummary | null;
  /** The mini chat passes it. The chips are the same there. */
  compact?: boolean;
}) {
  if (!attachments?.length && !pageContext) return null;
  return (
    <ul aria-label="Sent with this message" className="mb-1 flex max-w-[85%] flex-wrap justify-end gap-1.5">
      {pageContext && (
        <li>
          <Link
            href={pageContext.href}
            title={`Sent the page: ${pageContext.title}`}
            className="inline-flex h-7 max-w-[260px] items-center gap-1.5 rounded-lg border border-line2 px-2.5 text-xs text-acc-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc"
          >
            <AppWindow className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">{pageContextLabel(pageContext)}</span>
          </Link>
        </li>
      )}
      {attachments?.map((a, i) => {
        const Icon = iconFor(a.name, a.mime);
        return (
          <li
            key={`${a.id}-${i}`}
            title={`${a.name} · ${attachmentLabel(a)}`}
            className="inline-flex h-7 max-w-[250px] items-center gap-1.5 rounded-lg border border-line2 px-2.5 text-xs text-ink"
          >
            <Icon className="size-3.5 shrink-0 text-ink2" aria-hidden />
            <span className="truncate">{a.name}</span>
            <span className="shrink-0 text-ink3">{formatBytes(a.bytes)}</span>
          </li>
        );
      })}
    </ul>
  );
}
