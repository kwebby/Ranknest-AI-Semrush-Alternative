import { STAND_IN } from "@/components/planner/pictures";
import { editorPictures, escapeHtml, here, markdownTarget } from "@/lib/pictures/editor/addresses";
import { picturePlugin } from "@/lib/pictures/editor/plugin";
import { savedPicture } from "@/lib/pictures/saved";

export type { Copied, DocumentChange } from "@/lib/pictures/editor/addresses";

/**
 * Pictures in AI Auto-Link's article: only the app's own saved ones are ever loaded.
 *
 * An article can be anyone's text: a web page the user imports, or something an AI that read their
 * data wrote and they pasted in. An address in it could carry private text out, so none is trusted. The
 * shared editor rules (lib/pictures/editor/addresses.ts) keep any address it may not load out of the
 * editor, and put the real one back in everything that leaves it, so the article comes out with the
 * addresses it came in with. It never reads the older hidden forms: no article was ever saved with one.
 *
 * Pure: no React and no editor here, so it's tested without a browser.
 */

const DATA_PICTURE = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=]+$/i;

/** One of the app's own pictures, or one held in the address itself, as the address to load. null for anything else. */
export function articlePicture(address: string, origin: string = here()): string | null {
  const raw = address.trim();
  return DATA_PICTURE.test(raw) ? raw : savedPicture(raw, origin);
}

export const articlePictures = editorPictures({
  form: "picture",
  own: articlePicture,
  standIn: STAND_IN,
  // An address must never turn into more of the article.
  write: (address, after) => (after === "](" ? markdownTarget(address) : escapeHtml(address)),
  old: false,
});

/** Where the editor shows a picture, sound or video from. */
export const editorFile = articlePictures.file;

/** The address to put in the document in place of this one, or null when it can stay as it is. */
export const keptAddress = articlePictures.keptAddress;

/** The same blocks, with every address the editor may not load kept as above. Use it before they go in. */
export const hideAddresses = articlePictures.hideBlocks;

/** The same for the document as it is now, without adding a step the user can undo. */
export const hideInDocument = articlePictures.hideInDocument;

/** Hides every address as it arrives, in the same update. */
export const keptAddressesPlugin = (origin?: string) => picturePlugin(articlePictures, origin);

/** The editor's Markdown with the real addresses back (a picture with a caption is written as HTML). */
export const realInMarkdown = articlePictures.inMarkdown;

/** The editor's HTML with the real addresses back. */
export const realInHtml = articlePictures.inHtml;

/** Puts the real addresses back in what's being copied or dragged. Not in a drag's own blocks. */
export const restoreCopied = articlePictures.restoreCopied;
