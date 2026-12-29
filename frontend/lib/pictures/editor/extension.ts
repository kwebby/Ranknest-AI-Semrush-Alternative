import { createExtension, markdownToHTML, type BlockNoteEditor } from "@blocknote/core";
import type { EditorPictures } from "./addresses";
import { hideInHtml, placeToggles } from "./html";
import { readMarkdown, writeMarkdown } from "./markdown";
import { picturePlugin } from "./plugin";

/**
 * Hides addresses in HTML and Markdown before this editor reads them (./html.ts says why), and keeps
 * what BlockNote would lose or change in its text (./markdown.ts and `placeToggles`). Markdown is still
 * turned into HTML, and back, by BlockNote itself. Its paste and the app's own calls all use these.
 *
 * `keepTags` is for editors that read back what they save. Internal Links never does, so its Markdown
 * has nothing added to it.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- it works with any blocks
export function readSafely(editor: BlockNoteEditor<any, any, any>, pictures: Pick<EditorPictures, "keptAddress">, keepTags = false): void {
  const { tryParseHTMLToBlocks, pasteHTML, blocksToMarkdownLossy, blocksToFullHTML } = editor;
  const hide = (html: string) => hideInHtml(placeToggles(html), pictures.keptAddress);
  editor.tryParseHTMLToBlocks = (html) => tryParseHTMLToBlocks.call(editor, hide(html));
  editor.tryParseMarkdownToBlocks = (markdown) => editor.tryParseHTMLToBlocks(readMarkdown(markdown, markdownToHTML));
  editor.blocksToMarkdownLossy = (blocks = editor.document) => writeMarkdown(blocks, (some) => blocksToMarkdownLossy.call(editor, some), keepTags);
  // To turn a toggle into HTML, BlockNote draws it as if it were in the document, where it starts listening
  // for changes and never stops. Once its block had gone, it threw an error in the middle of a change, so
  // nothing else heard about that change, and it wasn't saved. Pasting one could throw too.
  editor.blocksToFullHTML = (blocks) => {
    const { onChange } = editor;
    editor.onChange = () => () => {};
    try {
      return blocksToFullHTML.call(editor, blocks);
    } finally {
      editor.onChange = onChange;
    }
  };
  // What BlockNote's own does, with the functions above.
  editor.pasteHTML = (html, raw = false) => pasteHTML.call(editor, raw ? hideInHtml(html, pictures.keptAddress) : editor.blocksToFullHTML(editor.tryParseHTMLToBlocks(html)), true);
  editor.pasteMarkdown = (markdown) => editor.pasteHTML(readMarkdown(markdown, markdownToHTML));
}

/** For an editor's `extensions`. Each editor that's made gets its own. */
export const pictureExtension = (pictures: EditorPictures) =>
  createExtension(({ editor }: { editor: BlockNoteEditor }) => {
    readSafely(editor, pictures, true);
    return { key: "app-pictures", prosemirrorPlugins: [picturePlugin(pictures)] };
  })();
