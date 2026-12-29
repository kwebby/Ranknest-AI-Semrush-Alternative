"use client";

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Edit3, FileText, Globe, Loader2, Maximize, Minimize, Search, Send, Sparkles, Wand2, X } from "lucide-react";
import "@blocknote/core/fonts/inter.css";
import { filterSuggestionItems } from "@blocknote/core";
import {
  BasicTextStyleButton,
  BlockTypeSelect,
  ColorStyleButton,
  CreateLinkButton,
  FileCaptionButton,
  FileReplaceButton,
  FormattingToolbar,
  FormattingToolbarController,
  NestBlockButton,
  SuggestionMenuController,
  TextAlignButton,
  UnnestBlockButton,
  getDefaultReactSlashMenuItems,
  useComponentsContext,
  useCreateBlockNote,
} from "@blocknote/react";
import { BlockNoteView } from "@blocknote/mantine";
import "@blocknote/mantine/style.css";
import "./flow.css";
import { StatusMark } from "@/components/v2/StatusMark";
import { pictureExtension } from "@/lib/pictures/editor/extension";
import { HAND_OVER, type HandOver } from "./leaving";
import { flowPictures, hideAddresses, realAddresses } from "./pictures";
import { useDark } from "./useDark";
import { useModal } from "./useModal";
import type { ResearchDigest } from "./types";
import { FlowWriteError, readWriteStream } from "@/lib/flow/writeStream";

/**
 * The BlockNote editor used both inline on a node and full-screen.
 *
 * AI actions stream straight into the document: a placeholder paragraph is
 * inserted, tokens are appended inline as they arrive, then the accumulated
 * markdown replaces that block so headings/lists render properly.
 *
 * Edits are flushed upward on a 600ms debounce, and never while an AI write is
 * running (`busyRef`) — otherwise a half-streamed document would be persisted.
 */

export interface EditorApi {
  undo: () => void;
  redo: () => void;
}

interface WritePayload {
  mode: "rewrite" | "expand" | "shorten" | "continue" | "custom";
  text?: string;
  instruction?: string;
  context?: string;
  property?: string | null;
  digest?: ResearchDigest;
  formatName?: string;
  useWeb?: boolean;
  useResearch?: boolean;
  usePrev?: boolean;
}

/**
 * The toolbars and menus are drawn at page level (`default`; flow.css sets their layer). Inside the editor,
 * its own scrolling box would cut them off, and in a card the canvas's zoom would shrink them.
 *
 * The block handles and a table's strips for adding rows and columns must stay inside the editor. At page
 * level they show OUTSIDE a card when the pointer is near it, so a click meant for the canvas would
 * change the document (a click beside a card added a column to its table).
 */
const menuPlaces = (editorBox: HTMLElement) => ({ default: null, sideMenu: editorBox, tableHandles: editorBox });

async function uploadFile(file: File): Promise<string> {
  const form = new FormData();
  form.append("file", file);
  const json = (await fetch("/api/flow/upload", { method: "POST", body: form })
    .then((r) => r.json())
    .catch(() => null)) as { url?: string } | null;
  if (!json?.url) throw new Error("upload failed");
  return new URL(json.url, window.location.origin).href;
}

/** What the editor loads for a picture, sound or video in a document (lib/pictures/editor). What's saved keeps its own address. */
const resolveFileUrl = async (url: string): Promise<string> => flowPictures.file(url);
const extensions = [pictureExtension(flowPictures)];

/**
 * Plain text stream — /api/flow/write emits raw markdown, not SSE frames. Throws FlowWriteError
 * with the route's own words when it refused or a plan stopped part-way (lib/flow/writeStream).
 */
async function streamWrite(payload: WritePayload, onChunk: (chunk: string) => void) {
  const res = await fetch("/api/flow/write", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  await readWriteStream(res, onChunk);
}

function AiToolbarButton({ label, icon, onClick }: { label: string; icon: ReactNode; onClick: () => void }) {
  const Components = useComponentsContext()!;
  return (
    <Components.FormattingToolbar.Button mainTooltip={label} label={label} onClick={onClick}>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
        {icon}
        <span style={{ fontSize: 12 }}>{label}</span>
      </span>
    </Components.FormattingToolbar.Button>
  );
}

function ContextToggle({
  on,
  onClick,
  icon,
  label,
}: {
  on: boolean;
  onClick: () => void;
  icon: ReactNode;
  label: string;
}) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className="rn-chip">
      {icon} {label}
    </button>
  );
}

/**
 * Drawn at page level: inside a card, the canvas's zoom would move and shrink it. Keys and presses in it
 * still go no further than here (React passes them up from where it's written, the canvas included).
 */
function AiWriteDialog({
  onClose,
  onGenerate,
}: {
  onClose: () => void;
  onGenerate: (opts: { instruction: string; useWeb: boolean; useResearch: boolean; usePrev: boolean }) => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [instruction, setInstruction] = useState("");
  const [useWeb, setUseWeb] = useState(true);
  const [useResearch, setUseResearch] = useState(true);
  const [usePrev, setUsePrev] = useState(true);
  useModal(panelRef, onClose);

  const submit = () => {
    if (instruction.trim()) onGenerate({ instruction, useWeb, useResearch, usePrev });
  };

  return createPortal(
    <div
      className="nokey rn-scrim z-[98] flex items-start justify-center p-4 pt-[10vh]"
      onClick={(e) => e.target === e.currentTarget && onClose()}
      onKeyDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="rn-dialog w-full max-w-[560px] p-4 focus:outline-none">
        <div className="mb-3 flex items-center gap-2">
          <Edit3 aria-hidden className="h-4 w-4 text-acc-ink" />
          <h2 id={titleId} className="text-sm font-semibold text-ink">
            AI write
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" title="Close" className="rn-btn rn-btn-quiet rn-btn-icon rn-btn-sm ml-auto">
            <X aria-hidden />
          </button>
        </div>

        <textarea
          data-autofocus
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
          }}
          rows={3}
          aria-label="What to write"
          placeholder="Tell the AI what to write — e.g. “write an FAQ answering the top 5 buyer objections”, or “add a comparison section vs competitors”…"
          className="rn-in resize-none"
        />

        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="mr-0.5 text-[11px] text-ink2">context</span>
          <ContextToggle on={useWeb} onClick={() => setUseWeb((v) => !v)} icon={<Globe aria-hidden />} label="Web search" />
          <ContextToggle
            on={useResearch}
            onClick={() => setUseResearch((v) => !v)}
            icon={<Search aria-hidden />}
            label="SERP + AI research"
          />
          <ContextToggle
            on={usePrev}
            onClick={() => setUsePrev((v) => !v)}
            icon={<FileText aria-hidden />}
            label="Previous content"
          />
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto text-[11px] text-ink3">⌘↵ to generate</span>
          <button type="button" onClick={onClose} className="rn-btn rn-btn-quiet">
            Cancel
          </button>
          <button type="button" onClick={submit} disabled={!instruction.trim()} className="rn-btn rn-btn-pri">
            <Send aria-hidden /> Generate
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function FlowEditor({
  initialMarkdown,
  onChange,
  full,
  fill,
  property,
  digest,
  formatName,
  onApi,
}: {
  initialMarkdown: string;
  onChange: (markdown: string) => void;
  full?: boolean;
  /** Stretch to the node's height instead of capping at 440px. */
  fill?: boolean;
  property?: string | null;
  digest?: ResearchDigest;
  formatName?: string;
  onApi?: (api: EditorApi | null) => void;
}) {
  const editor = useCreateBlockNote({ uploadFile, resolveFileUrl, extensions });
  /** The editor's own box. The handles wait for it, so they're never drawn at page level. */
  const [box, setBox] = useState<HTMLElement | null>(null);
  // Found once it's drawn: BlockNote's Mantine view keeps `ref` for itself.
  const wrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => setBox(wrapRef.current?.querySelector<HTMLElement>(".bn-container") ?? null), []);
  const places = useMemo(() => (box ? menuPlaces(box) : { default: null }), [box]);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  /** Why the last AI action failed (a plan's limit, a sign-out…), shown until dismissed or the next action. */
  const [aiError, setAiError] = useState<string | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const busyRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isDark = useDark();

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        // A new document is an empty heading ("# "), which the parser would turn into the text "#".
        if (!(initialMarkdown ?? "").replace(/[#\s\\]/g, "")) {
          editor.replaceBlocks(editor.document, [{ type: "heading", props: { level: 1 } }]);
        } else {
          const blocks = hideAddresses(await editor.tryParseMarkdownToBlocks(initialMarkdown));
          if (!cancelled && blocks.length) editor.replaceBlocks(editor.document, blocks);
        }
      } catch {
        /* malformed markdown — leave the empty doc */
      }
      if (!cancelled) setReady(true);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  useEffect(() => {
    onApi?.({
      undo: () => {
        editor.undo();
      },
      redo: () => {
        editor.redo();
      },
    });
    return () => onApi?.(null);
  }, [editor, onApi]);

  /** The document as Markdown. Always through these, so saved text has its real addresses (lib/pictures/editor). */
  const toMarkdown = () => realAddresses(editor.blocksToMarkdownLossy(hideAddresses(editor.document)));

  /** Hands over the text now, before it returns: a page that's closing can't wait. */
  const flush = () => {
    try {
      const markdown = toMarkdown();
      // Guard against BlockNote briefly reporting an empty doc mid-remount —
      // that would wipe a node's content on the next save.
      if (markdown.replace(/[#\s\\]/g, "").length === 0 && (initialMarkdown ?? "").replace(/[#\s\\]/g, "").length > 0)
        return;
      onChange(markdown);
    } catch {
      /* ignore — the next edit flushes again */
    }
  };

  // The page is being hidden or closed (./leaving.ts). Text being written by the AI still waits for its end.
  const handOver = useRef<(e: Event) => void>(() => undefined);
  useEffect(() => {
    handOver.current = (e) => {
      if (!timerRef.current || busyRef.current) return;
      clearTimeout(timerRef.current);
      timerRef.current = null;
      flush();
      (e as HandOver).detail.handed = true;
    };
  });
  useEffect(() => {
    const now = (e: Event) => handOver.current(e);
    window.addEventListener(HAND_OVER, now);
    return () => window.removeEventListener(HAND_OVER, now);
  }, []);

  const withBusy = async (fn: () => Promise<void>) => {
    if (busyRef.current) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    busyRef.current = true;
    setBusy(true);
    setAiError(null);
    try {
      await fn();
    } catch (err) {
      // Say why instead of stopping without a word: a plan's own message (its limit and when it
      // resets, a sign-out), the route's, or a plain line when the connection broke.
      setAiError(err instanceof FlowWriteError ? err.message : "The AI couldn't finish writing. Try again.");
    } finally {
      busyRef.current = false;
      setBusy(false);
      flush();
    }
  };

  const streamInto = async (payload: WritePayload, blockId: string, fallback = "") => {
    let acc = "";
    editor.setTextCursorPosition(blockId, "end");
    try {
      await streamWrite(payload, (chunk) => {
        acc += chunk;
        editor.insertInlineContent(chunk);
      });
    } finally {
      // Also when the stream failed: keep what arrived, else put the original text back, else drop
      // the empty placeholder rather than leaving a blank block behind.
      const trimmed = acc.trim();
      const blocks = trimmed ? hideAddresses(editor.tryParseMarkdownToBlocks(trimmed)) : [];
      if (blocks.length) editor.replaceBlocks([blockId], blocks);
      else if (fallback) editor.replaceBlocks([blockId], [{ type: "paragraph", content: fallback }]);
      else if (editor.getBlock(blockId) && editor.document.length > 1) editor.removeBlocks([blockId]);
    }
  };

  const transformSelection = (mode: "rewrite" | "expand" | "shorten") =>
    withBusy(async () => {
      const selectedText = editor.getSelectedText();
      if (!selectedText?.trim()) return;
      const ids = (editor.getSelection()?.blocks ?? []).map((b) => b.id);
      const targets = ids.length ? ids : [editor.getTextCursorPosition().block.id];
      const { insertedBlocks } = editor.replaceBlocks(targets, [{ type: "paragraph" }]);
      await streamInto({ mode, text: selectedText, property, digest, formatName }, insertedBlocks[0].id, selectedText);
    });

  return (
    <div
      ref={wrapRef}
      {...flowPictures.copies}
      className={`flow-editor nodrag nowheel relative ${
        full ? "flow-editor-full min-h-full" : `overflow-y-auto rounded-md border border-line bg-sunk focus-within:border-acc ${fill ? "h-full" : "max-h-[440px]"}`
      }`}
    >
      <BlockNoteView
        // `nokey`: Delete pressed in one of its menus never reaches the canvas's selected card.
        className="flow-bn nokey"
        portalElements={places}
        sideMenu={!!box}
        tableHandles={!!box}
        editor={editor}
        theme={isDark ? "dark" : "light"}
        onChange={() => {
          if (!ready || busyRef.current) return;
          if (timerRef.current) clearTimeout(timerRef.current);
          timerRef.current = setTimeout(() => {
            timerRef.current = null;
            flush();
          }, 600);
        }}
        slashMenu={false}
        formattingToolbar={false}
      >
        <SuggestionMenuController
          triggerCharacter="/"
          getItems={async (query) =>
            filterSuggestionItems(
              [
                {
                  title: "AI write",
                  subtext: "Custom instruction + research context",
                  aliases: ["ai-write", "aiwrite", "ai", "write", "custom"],
                  group: "AI",
                  icon: <Edit3 size={18} />,
                  onItemClick: () => setAskOpen(true),
                },
                {
                  title: "Continue writing",
                  subtext: "AI · the next ~50 words",
                  aliases: ["continue", "more"],
                  group: "AI",
                  icon: <Sparkles size={18} />,
                  onItemClick: () =>
                    void withBusy(async () => {
                      const context = await toMarkdown();
                      const [block] = editor.insertBlocks(
                        [{ type: "paragraph" }],
                        editor.getTextCursorPosition().block,
                        "after",
                      );
                      await streamInto({ mode: "continue", context, property, digest, formatName }, block.id);
                    }),
                },
                ...getDefaultReactSlashMenuItems(editor),
              ],
              query,
            )
          }
        />

        <FormattingToolbarController
          formattingToolbar={() => (
            <FormattingToolbar>
              <AiToolbarButton
                key="ai-rewrite"
                label="Rewrite"
                icon={<Wand2 size={15} />}
                onClick={() => void transformSelection("rewrite")}
              />
              <AiToolbarButton
                key="ai-expand"
                label="Expand"
                icon={<Maximize size={15} />}
                onClick={() => void transformSelection("expand")}
              />
              <AiToolbarButton
                key="ai-shorten"
                label="Shorten"
                icon={<Minimize size={15} />}
                onClick={() => void transformSelection("shorten")}
              />
              <BlockTypeSelect key="blockType" />
              <FileCaptionButton key="fileCaption" />
              <FileReplaceButton key="fileReplace" />
              <BasicTextStyleButton basicTextStyle="bold" key="bold" />
              <BasicTextStyleButton basicTextStyle="italic" key="italic" />
              <BasicTextStyleButton basicTextStyle="underline" key="underline" />
              <BasicTextStyleButton basicTextStyle="strike" key="strike" />
              <BasicTextStyleButton basicTextStyle="code" key="code" />
              <TextAlignButton textAlignment="left" key="alignLeft" />
              <TextAlignButton textAlignment="center" key="alignCenter" />
              <TextAlignButton textAlignment="right" key="alignRight" />
              <ColorStyleButton key="colorStyle" />
              <NestBlockButton key="nestBlock" />
              <UnnestBlockButton key="unnestBlock" />
              <CreateLinkButton key="createLink" />
            </FormattingToolbar>
          )}
        />
      </BlockNoteView>

      {(busy || aiError) && (
        // Stays in view at the bottom of the editor (or of the window, full screen) while the text scrolls.
        <div className={`pointer-events-none sticky z-10 flex justify-end ${full ? "bottom-4" : "bottom-2 -mt-9 px-2"}`}>
          {busy ? (
            <span role="status" className="inline-flex h-7 items-center gap-1.5 rounded-[14px] bg-acc px-3 text-[11px] font-semibold text-on-acc">
              <Loader2 aria-hidden className="h-3 w-3 animate-spin motion-reduce:animate-none" /> AI writing…
            </span>
          ) : (
            <div
              role="alert"
              className="pointer-events-auto flex max-w-[400px] items-start gap-2 rounded-[10px] border border-line2 bg-panel px-2.5 py-2 text-xs leading-[18px] text-ink shadow-[var(--shadow)]"
            >
              <StatusMark tone="bad" wrap className="flex-1">
                {aiError}
              </StatusMark>
              <button
                type="button"
                onClick={() => setAiError(null)}
                aria-label="Dismiss"
                title="Dismiss"
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-ink2 hover:bg-raise hover:text-ink"
              >
                <X aria-hidden className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      )}

      {askOpen && (
        <AiWriteDialog
          onClose={() => setAskOpen(false)}
          onGenerate={(opts) => {
            const instruction = opts.instruction.trim();
            if (!instruction) return;
            setAskOpen(false);
            void withBusy(async () => {
              editor.focus();
              const context = await toMarkdown();
              const [block] = editor.insertBlocks(
                [{ type: "paragraph" }],
                editor.getTextCursorPosition().block,
                "after",
              );
              await streamInto(
                {
                  mode: "custom",
                  instruction,
                  context,
                  digest,
                  property,
                  formatName,
                  useWeb: opts.useWeb,
                  useResearch: opts.useResearch,
                  usePrev: opts.usePrev,
                },
                block.id,
              );
            });
          }}
        />
      )}
    </div>
  );
}
