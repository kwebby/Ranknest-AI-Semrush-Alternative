import { editorPictures, escapeHtml, here, ownTarget, percent } from "@/lib/pictures/editor/addresses";
import { savedPicture } from "@/lib/pictures/saved";

/**
 * Pictures in notes: the app's own files show, and pictures on other sites are never loaded.
 *
 * A note doesn't say who wrote it, and AI chat can write one, so no address in a note is trusted: a
 * hidden instruction could put private text in a picture's address, and just opening the note would
 * send it out (lib/pictures/url.ts). The card shows such a picture as a link, and the editor shows a
 * stand-in. The note keeps the address. AI Flow's documents work the same way (components/flow/pictures.ts).
 *
 * Pure: no React and no editor here, so it's tested without a browser.
 */

const DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=]+$/i;

/**
 * One of the app's own pictures as a path in this app, or one held in the address itself. null for
 * anything else. The editor saves an upload with its full address ("http://localhost:7171/api/…"), and
 * the path still works when the app's port changes.
 */
export function savedFile(address: string, origin: string = here()): string | null {
  const raw = address.trim();
  return DATA_IMAGE.test(raw) ? raw : savedPicture(raw, origin);
}

/**
 * Markdown for the card, where only a saved picture is still a picture. Any other is a link to it, or
 * just its name if it isn't on the web. Draw it with `images="local"`, and change nothing in between.
 * The renderer ends an address at its first bracket or space, so those are encoded.
 *
 * The shared renderer removes two phrases that Google adds to shopping links. Left alone, the text on
 * either side of one could join up into a picture that wasn't there when this looked. A non-breaking
 * space stops that, and keeps the words in the note.
 */
export function cardText(markdown: string, origin?: string): string {
  const target = (address: string) => address.replace(/[\s()<>[\]]/g, percent);
  return markdown
    .replace(/(Go to product viewer dialog for this|Opens in a new) (?=item|tab)/gi, "$1 ")
    .replace(/!*!\[([^\]]*)\]\((?:<([^<>\n]+)>|((?:[^()\s]|\([^()\s]*\))+|[^)\s]+))\)|!+(?=\[)/g, (_, alt: string | undefined, spaced: string | undefined, plain: string | undefined) => {
      const address = spaced ?? plain;
      if (address === undefined) return "";
      const name = (alt ?? "").replace(/[![\]]/g, "").trim();
      const saved = savedFile(address, origin);
      if (saved) return `![${name}](${target(saved)})`;
      return /^https?:\/\//i.test(address) ? `[${name || "Picture from another site"}](${target(address)})` : name;
    });
}

/** What the editor shows for a picture it doesn't load. It has its own background, so its words are readable on every note colour. */
export const STAND_IN = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="280" height="88" viewBox="0 0 280 88"><rect x="1" y="1" width="278" height="86" rx="8" fill="#f0f1f3" stroke="#8d949c" stroke-dasharray="5 4"/><text x="140" y="49" font-family="Inter,system-ui,sans-serif" font-size="13" fill="#474d55" text-anchor="middle">Picture from another site</text></svg>',
)}`;

/**
 * The editor's pictures, for notes on the board and the quick note. A note's addresses are saved exactly
 * as they are whenever they can be read back that way (escaped where a caption makes the editor write
 * HTML).
 */
export const notePictures = editorPictures({
  form: "picture",
  own: savedFile,
  standIn: STAND_IN,
  write: (address, after) => (after === '="' ? escapeHtml(address) : after === "](" ? ownTarget(address) : address),
  old: true,
});

/** Where the editor loads a picture, sound or video from: only this app's saved files. */
export const editorFile = notePictures.file;

/** The editor's blocks, with the address hidden on every picture, sound and video it may not load. */
export const hideAddresses = notePictures.hideBlocks;

/** The editor's Markdown with the real addresses back. */
export const showAddresses = notePictures.inMarkdown;
