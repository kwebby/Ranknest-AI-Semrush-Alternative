"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import "@blocknote/core/fonts/inter.css";
import { useCreateBlockNote } from "@blocknote/react";
import { BlockNoteView } from "@blocknote/mantine";
import "@blocknote/mantine/style.css";
import { focusUnclaimed } from "./interaction";
import { pictureExtension } from "@/lib/pictures/editor/extension";
import { PictureToolbar } from "@/lib/pictures/editor/PictureToolbar";
import { editorFile, hideAddresses, notePictures, showAddresses } from "./pictures";

/**
 * The rich-text editor for planner notes and the dock's quick note — BlockNote, stored as
 * markdown like AI Flow's documents (components/flow/FlowEditor.tsx), so a note reads the same
 * everywhere and nothing depends on BlockNote's block JSON.
 *
 * BlockNote's own slash menu ("/" for headings, lists, checklists, images…) and formatting
 * toolbar are kept; notes do not need AI Flow's writing actions.
 *
 * Mount it only while a note is being edited — one live ProseMirror per visible note is what
 * makes a canvas with dozens of them slow. It flushes the latest text when it unmounts, so
 * "click away" never loses the last keystrokes.
 *
 * Text reaches `onChange` 400 ms after the last change (converting to markdown on every keystroke
 * would be wasted work). A host that is about to save and go away cannot wait for that, so every
 * mounted editor also answers NOTE_FLUSH_EVENT on its root element by reporting its text at once,
 * before `dispatchEvent` returns — `flushNoteEditors(within)` sends it to each editor inside an
 * element. The planner board relies on it when it changes page, hides or closes; it sends the
 * event itself rather than importing this file, which would pull BlockNote into its first load.
 *
 * Pictures on other sites are never loaded: the text may be AI chat's (lib/pictures/editor).
 *
 * Client-only: import it with next/dynamic({ ssr: false }) or from a client-only tree.
 */

/** Sent to an editor's root (`.planner-note-editor`) to make it report its text synchronously. */
export const NOTE_FLUSH_EVENT = "planner:flush-note";

/** Make every note editor inside `within` hand its latest text to its `onChange` now. */
export function flushNoteEditors(within: ParentNode | null): void {
  within?.querySelectorAll(".planner-note-editor").forEach((el) => el.dispatchEvent(new Event(NOTE_FLUSH_EVENT)));
}

const resolveFileUrl = async (url: string) => editorFile(url);
const extensions = [pictureExtension(notePictures)];

async function uploadFile(file: File): Promise<string> {
  const form = new FormData();
  form.append("file", file);
  const json = (await fetch("/api/flow/upload", { method: "POST", body: form })
    .then((r) => r.json())
    .catch(() => null)) as { url?: string } | null;
  if (!json?.url) throw new Error("upload failed");
  return new URL(json.url, window.location.origin).href;
}

/**
 * BlockNote's menus and toolbars in the app's colours, as AI Flow's editor has them (flow.css). The
 * class is written twice so that it wins over BlockNote's own dark theme, set on the same element.
 * The "/" menu's rows grow with their text: BlockNote fixes their height, and in a narrow note their
 * words ran into each other.
 */
const EDITOR_CSS = `
.bn-root.note-bn.note-bn{
--bn-colors-editor-text:var(--ink);--bn-colors-editor-background:transparent;
--bn-colors-menu-text:var(--ink);--bn-colors-menu-background:var(--panel);
--bn-colors-tooltip-text:var(--ink);--bn-colors-tooltip-background:var(--raise);
--bn-colors-hovered-text:var(--ink);--bn-colors-hovered-background:var(--raise);
--bn-colors-selected-text:var(--acc-ink);--bn-colors-selected-background:var(--tint);
--bn-colors-disabled-text:var(--ink3);--bn-colors-disabled-background:var(--raise);
--bn-colors-border:var(--line2);--bn-colors-side-menu:var(--ink3);--bn-colors-shadow:transparent;
--bn-shadow-medium:var(--shadow);--bn-shadow-light:var(--shadow);
--bn-font-family:var(--font-body);--bn-border-radius:6px}
.note-bn .bn-suggestion-menu .bn-suggestion-menu-item{height:auto;min-height:44px;padding-block:5px}
`;

const empty = (markdown: string) => markdown.replace(/[#\s\\*_-]/g, "").length === 0;

/** Follows the app's .dark class live, so toggling the theme restyles an open editor. */
function useDarkClass(): boolean {
  const [dark, setDark] = useState(
    () => typeof document !== "undefined" && document.documentElement.classList.contains("dark"),
  );
  useEffect(() => {
    const el = document.documentElement;
    const observer = new MutationObserver(() => setDark(el.classList.contains("dark")));
    observer.observe(el, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

export function NoteEditor({
  markdown,
  onChange,
  autoFocus = true,
  onDone,
  placeholder,
  className = "",
}: {
  markdown: string;
  onChange: (markdown: string) => void;
  autoFocus?: boolean;
  /** Escape (with no BlockNote menu open) — the host usually leaves edit mode. */
  onDone?: () => void;
  placeholder?: string;
  className?: string;
}) {
  const editor = useCreateBlockNote({
    uploadFile,
    resolveFileUrl,
    extensions,
    ...(placeholder ? { placeholders: { default: placeholder, emptyDocument: placeholder } } : {}),
  });
  const dark = useDarkClass();
  const [ready, setReady] = useState(false);
  // Before the note's markdown is parsed in, the editor holds an empty document: reporting that
  // would blank the note, so nothing is flushed until then.
  const readyRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const initial = useRef(markdown);
  const last = useRef(markdown);

  useEffect(() => {
    let cancelled = false;
    let frame = 0;
    // A note placed on the board mounts its editor in the same commit as the note, and xyflow
    // keeps a new node hidden (visibility: hidden) until it has measured it, a frame later. A
    // hidden editor cannot take focus, so the user's first keys went to the board's tool
    // shortcuts instead. Focus is tried again on the next frames until it takes (about half a
    // second at most), unless the user has put it somewhere else meanwhile.
    const focusEnd = (tries: number) => {
      if (cancelled) return;
      try {
        const blocks = editor.document;
        editor.setTextCursorPosition(blocks[blocks.length - 1], "end");
        editor.focus();
      } catch {
        /* focus is a nicety */
      }
      if (tries > 0 && !editor.isFocused() && focusUnclaimed(rootRef.current, document.activeElement)) frame = requestAnimationFrame(() => focusEnd(tries - 1));
    };
    void (async () => {
      try {
        if (!empty(initial.current)) {
          const blocks = hideAddresses(await editor.tryParseMarkdownToBlocks(initial.current));
          if (!cancelled && blocks.length) editor.replaceBlocks(editor.document, blocks);
        }
      } catch {
        /* malformed markdown — start from an empty note rather than fail */
      }
      if (cancelled) return;
      readyRef.current = true;
      setReady(true);
      if (autoFocus) focusEnd(30);
    })();
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  /** Report the text now if it changed since the last report. Synchronous: BlockNote 0.51's export is. */
  const flush = () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (!readyRef.current) return;
    try {
      const next = showAddresses(editor.blocksToMarkdownLossy(hideAddresses(editor.document))).trimEnd();
      if (next === last.current) return;
      last.current = next;
      onChangeRef.current(next);
    } catch {
      /* the next edit flushes again */
    }
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const onFlush = () => flushRef.current();
    el.addEventListener(NOTE_FLUSH_EVENT, onFlush);
    return () => el.removeEventListener(NOTE_FLUSH_EVENT, onFlush);
  }, []);

  // The last keystrokes before the editor goes away (click outside, Escape, closing a popover).
  // A layout cleanup, so it runs while BlockNote is still mounted (its view is torn down right
  // after, as React detaches refs) and the host hears the text in the same commit.
  useLayoutEffect(() => () => flushRef.current(), []);

  return (
    <div
      ref={rootRef}
      className={`planner-note-editor nodrag nowheel ${className}`}
      {...notePictures.copies}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented && onDone) {
          e.stopPropagation();
          flush();
          onDone();
        }
      }}
    >
      <style href="planner-note-editor-css" precedence="planner">
        {EDITOR_CSS}
      </style>
      <BlockNoteView
        editor={editor}
        className="note-bn"
        theme={dark ? "dark" : "light"}
        formattingToolbar={false}
        onChange={() => {
          if (!ready) return;
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(flush, 400);
        }}
      >
        <PictureToolbar pictures={notePictures} />
      </BlockNoteView>
    </div>
  );
}

export default NoteEditor;
