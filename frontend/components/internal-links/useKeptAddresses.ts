"use client";

import { useEffect } from "react";
import { createExtension, type BlockNoteEditor } from "@blocknote/core";
import { readSafely } from "@/lib/pictures/editor/extension";
import { articlePictures, hideInDocument, keptAddressesPlugin, restoreCopied } from "./pictures";

/**
 * Keeps addresses the editor may not load out of it (lib/pictures/editor): in HTML and Markdown before
 * they're read, and in the document in the same update that would add one. Give it to the editor when
 * it's made, and call `useKeptAddresses` too. Each editor that's made gets its own plugin.
 */
export const keptAddressesExtension = () =>
  createExtension(({ editor }: { editor: BlockNoteEditor }) => {
    readSafely(editor, articlePictures);
    return { key: "kept-addresses", prosemirrorPlugins: [keptAddressesPlugin()] };
  })();

/**
 * Puts the real addresses back in what's copied, cut or dragged out of the editor.
 *
 * The extension above has already hidden every address by then. The document is still checked when the
 * editor opens, which isn't an update, and just before each copy, cut and drag.
 *
 * On the document, not the editor: a block's drag handle isn't inside it. The first listener runs
 * before BlockNote's own, and the second one after.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- it works with any blocks
export function useKeptAddresses(editor: BlockNoteEditor<any, any, any>): void {
  useEffect(() => {
    const hide = () => editor.transact((tr) => hideInDocument(tr));
    const restore = (e: ClipboardEvent | DragEvent) => {
      const data = "clipboardData" in e ? e.clipboardData : e.dataTransfer;
      if (data) restoreCopied(data, !("clipboardData" in e));
    };
    hide();
    for (const type of ["copy", "cut", "dragstart"] as const) {
      document.addEventListener(type, hide, true);
      document.addEventListener(type, restore);
    }
    return () => {
      for (const type of ["copy", "cut", "dragstart"] as const) {
        document.removeEventListener(type, hide, true);
        document.removeEventListener(type, restore);
      }
    };
  }, [editor]);
}
