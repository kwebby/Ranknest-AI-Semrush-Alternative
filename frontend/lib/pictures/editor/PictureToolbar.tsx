"use client";

import { useCallback } from "react";
import { Download } from "lucide-react";
import { FormattingToolbar, FormattingToolbarController, getFormattingToolbarItems, useBlockNoteEditor, useComponentsContext, useDictionary, useEditorState } from "@blocknote/react";
import type { EditorPictures } from "./addresses";

/**
 * BlockNote's own button opens whatever `resolveFileUrl` gives it. For a picture on a website that's the
 * stand-in, so this one opens the real address. It only does so when the user presses it, and it isn't
 * there when there's nothing safe to open (`opens`).
 */
function OpenFileButton({ pictures }: { pictures: EditorPictures }) {
  const Components = useComponentsContext()!;
  const words = useDictionary().formatting_toolbar.file_download.tooltip as Record<string, string>;
  const editor = useBlockNoteEditor();
  const block = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const blocks = e.getSelection()?.blocks ?? [e.getTextCursorPosition().block];
      const url = (blocks[0]?.props as { url?: unknown } | undefined)?.url;
      return blocks.length === 1 && typeof url === "string" && url ? { type: blocks[0].type as string, url } : undefined;
    },
  });
  if (!block) return null;
  // A file block is a link, and its address was never hidden.
  const to = pictures.opens(block.url);
  if (!to) return null;
  const label = words[block.type] ?? words.file;
  return (
    <Components.FormattingToolbar.Button
      className="bn-button"
      label={label}
      mainTooltip={label}
      icon={<Download size={16} />}
      onClick={() => {
        editor.focus();
        window.open(to, "_blank", "noopener,noreferrer");
      }}
    />
  );
}

/** BlockNote's own toolbar, with that button. Give the editor's view `formattingToolbar={false}`, and put this inside it. */
export function PictureToolbar({ pictures }: { pictures: EditorPictures }) {
  // The same one each time, so its buttons aren't made again whenever the page redraws.
  const Toolbar = useCallback(
    () => (
      <FormattingToolbar>
        {getFormattingToolbarItems().map((item) => (item.key === "fileDownloadButton" ? <OpenFileButton key={item.key} pictures={pictures} /> : item))}
      </FormattingToolbar>
    ),
    [pictures],
  );
  return <FormattingToolbarController formattingToolbar={Toolbar} />;
}
