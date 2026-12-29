import { Plugin } from "prosemirror-state";
import type { EditorPictures } from "./addresses";
import { hideInHtml } from "./html";

/**
 * Hides every address as it arrives, whatever brought it: a paste, a drop, the Embed box, undo or redo.
 * It's part of the same update, so the page, the clipboard and every listener only ever see the result.
 * HTML is done before it's read too (./html.ts says why): a drop, a paste from VS Code, and BlockNote's
 * own format all come this way. ./extension.ts does the rest.
 */
export const picturePlugin = (pictures: Pick<EditorPictures, "hideInDocument" | "keptAddress">, origin?: string) =>
  new Plugin({
    appendTransaction(transactions, _before, state) {
      if (!transactions.some((tr) => tr.docChanged)) return null;
      const change = state.tr;
      pictures.hideInDocument(change, origin);
      return change.docChanged ? change : null;
    },
    props: { transformPastedHTML: (html) => hideInHtml(html, pictures.keptAddress) },
  });
