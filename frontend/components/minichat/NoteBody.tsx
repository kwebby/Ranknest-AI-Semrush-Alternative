"use client";

import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type Ref } from "react";
import "@blocknote/core/fonts/inter.css";
import { SuggestionMenu } from "@blocknote/core/extensions";
import { useCreateBlockNote } from "@blocknote/react";
import { BlockNoteView } from "@blocknote/mantine";
import "@blocknote/mantine/style.css";
import { useTheme } from "@/components/providers/ThemeProvider";
import { focusUnclaimed } from "@/components/planner/interaction";
import { hideAddresses, notePictures, showAddresses } from "@/components/planner/pictures";
import { pictureExtension } from "@/lib/pictures/editor/extension";
import { PictureToolbar } from "@/lib/pictures/editor/PictureToolbar";

/**
 * The quick note's editor: BlockNote with Markdown in and out, like the Planner's notes
 * (components/planner/NoteEditor.tsx), so a quick note reads exactly like one written on the board.
 *
 * It takes text from tables, chat and pastes, and none of that may make the app contact another site.
 * No other site's address is ever in the open note, however it arrived (lib/pictures/editor).
 *
 * Text reaches `onChange` 400 ms after the last change. `flush()` reports it at once, for a row that's
 * about to be added, and so does closing the editor, so the last words are never lost.
 */

export interface NoteBodyHandle {
  /** Report the latest text now, before this returns. */
  flush: () => void;
}

async function uploadFile(file: File): Promise<string> {
  const form = new FormData();
  form.append("file", file);
  const json = (await fetch("/api/flow/upload", { method: "POST", body: form })
    .then((r) => r.json())
    .catch(() => null)) as { url?: string } | null;
  if (!json?.url) throw new Error("upload failed");
  return new URL(json.url, window.location.origin).href;
}

const resolveFileUrl = async (url: string) => notePictures.file(url);
const extensions = [pictureExtension(notePictures)];

/** BlockNote's menus in the app's colours. The class is written twice to win over BlockNote's dark theme on the same element. */
const EDITOR_CSS = `
.bn-root.quick-note-bn.quick-note-bn{
--bn-colors-editor-text:var(--ink);--bn-colors-editor-background:transparent;
--bn-colors-menu-text:var(--ink);--bn-colors-menu-background:var(--panel);
--bn-colors-tooltip-text:var(--ink);--bn-colors-tooltip-background:var(--raise);
--bn-colors-hovered-text:var(--ink);--bn-colors-hovered-background:var(--raise);
--bn-colors-selected-text:var(--acc-ink);--bn-colors-selected-background:var(--tint);
--bn-colors-disabled-text:var(--ink3);--bn-colors-disabled-background:var(--raise);
--bn-colors-border:var(--line2);--bn-colors-side-menu:var(--ink3);--bn-colors-shadow:transparent;
--bn-shadow-medium:var(--shadow);--bn-shadow-light:var(--shadow);
--bn-font-family:var(--font-body);--bn-border-radius:6px}
.quick-note-bn .bn-editor{background:transparent;padding:10px 12px 10px 46px;min-height:148px}
.quick-note-bn .bn-container{background:transparent}
.quick-note-bn .bn-suggestion-menu .bn-suggestion-menu-item{height:auto;min-height:44px;padding-block:5px}
`;

const isEmpty = (markdown: string) => markdown.replace(/[#\s\\*_-]/g, "").length === 0;

export function NoteBody({
  ref,
  markdown,
  onChange,
  onDone,
  placeholder,
}: {
  ref?: Ref<NoteBodyHandle>;
  /** Read once, when the editor opens. Give it a new key to fill it again. */
  markdown: string;
  onChange: (markdown: string) => void;
  /** Escape in the text, unless BlockNote's "/" menu is open. */
  onDone?: () => void;
  placeholder: string;
}) {
  const { theme } = useTheme();
  const editor = useCreateBlockNote({
    uploadFile,
    resolveFileUrl,
    extensions,
    placeholders: { default: placeholder, emptyDocument: placeholder },
  });
  const root = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Before its text is in, the editor is empty. Reporting that would blank the note.
  const ready = useRef(false);
  const initial = useRef(markdown);
  const last = useRef(markdown);
  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });

  const flush = useRef(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!ready.current) return;
    try {
      const next = showAddresses(editor.blocksToMarkdownLossy(hideAddresses(editor.document))).trimEnd();
      if (next === last.current) return;
      last.current = next;
      latest.current(next);
    } catch {
      // The next edit reports again.
    }
  });
  useImperativeHandle(ref, () => ({ flush: () => flush.current() }), []);

  useEffect(() => {
    let frame = 0;
    // The panel is still opening, so the caret may not take at first. Tried for half a second, unless the user has put it elsewhere.
    const focusEnd = (tries: number) => {
      try {
        const blocks = editor.document;
        editor.setTextCursorPosition(blocks[blocks.length - 1], "end");
        editor.focus();
      } catch {
        // Focus is a nicety.
      }
      if (tries > 0 && !editor.isFocused() && focusUnclaimed(root.current, document.activeElement)) frame = requestAnimationFrame(() => focusEnd(tries - 1));
    };
    try {
      if (!isEmpty(initial.current)) {
        const blocks = hideAddresses(editor.tryParseMarkdownToBlocks(initial.current));
        if (blocks.length) editor.replaceBlocks(editor.document, blocks);
      }
    } catch {
      // Markdown it can't read: start empty rather than fail.
    }
    ready.current = true;
    focusEnd(30);
    return () => cancelAnimationFrame(frame);
  }, [editor]);

  // A layout cleanup, so the last words are reported while BlockNote is still there.
  useLayoutEffect(() => {
    const report = flush.current;
    return () => report();
  }, []);

  return (
    <div
      ref={root}
      {...notePictures.copies}
      // Before BlockNote, which answers Escape by leaving the editor, so the note never heard it. Escape
      // is still BlockNote's while its "/" menu is open, and in its own fields, such as a picture's address.
      onKeyDownCapture={(e) => {
        if (e.key !== "Escape" || e.nativeEvent.isComposing || !onDone) return;
        if (!(e.target as HTMLElement).closest(".ProseMirror") || editor.getExtension(SuggestionMenu)?.shown()) return;
        e.preventDefault();
        e.stopPropagation();
        flush.current();
        onDone();
      }}
    >
      <style href="quick-note-editor" precedence="minichat">
        {EDITOR_CSS}
      </style>
      <BlockNoteView
        editor={editor}
        className="quick-note-bn"
        theme={theme === "dark" ? "dark" : "light"}
        formattingToolbar={false}
        onChange={() => {
          if (!ready.current) return;
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => flush.current(), 400);
        }}
      >
        <PictureToolbar pictures={notePictures} />
      </BlockNoteView>
    </div>
  );
}
