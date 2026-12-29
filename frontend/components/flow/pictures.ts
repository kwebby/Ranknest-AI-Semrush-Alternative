import { editorPictures, here } from "@/lib/pictures/editor/addresses";
import { savedPicture } from "@/lib/pictures/saved";
import { pictureUrl } from "@/lib/pictures/url";

/**
 * Which pictures AI Flow may load: only the app's own files at its own address (an upload, a post's
 * image, a carousel or a thumbnail: lib/pictures/saved), and pictures held in the address itself.
 *
 * A document can be written by an AI that read the user's data and other people's web pages. A picture's
 * address could then carry private text out, so pictures on the web aren't shown (`untrusted`).
 *
 * What's saved never changes: the document, its Markdown and its exports keep the address they had.
 */
export function flowPicture(src: string | null | undefined, origin: string = here()): string | null {
  const raw = (src ?? "").trim();
  if (/^(?:data|blob):/i.test(raw)) return pictureUrl(raw, { untrusted: true });
  const saved = savedPicture(raw, origin);
  return saved && new URL(raw, origin).origin === origin ? saved : null;
}

/** Shown in a document instead of a picture from the web. Its colours work in both themes. */
export const PICTURE_NOT_SHOWN = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="72" viewBox="0 0 420 72"><rect width="420" height="72" rx="6" fill="#474d55"/><text x="210" y="41" text-anchor="middle" font-family="Inter, system-ui, sans-serif" font-size="13" fill="#ffffff">A picture from another website, not shown here</text></svg>`,
)}`;

/**
 * An AI's Markdown to show (not edit), with each picture AI Flow mustn't load written as a plain link.
 * This comes before components/ui/Markdown's own "local" check, which reads the address as it's written
 * and so misses ones the browser tidies into another route ("/./api/picture?u=…").
 */
export const picturesAsLinks = (markdown: string, origin?: string): string =>
  markdown.replace(/!\[([^\]]*)\]\(([^)\s]+)([^)]*)\)/g, (whole, alt: string, src: string, rest: string) =>
    flowPicture(src, origin) ? whole : `[${alt.trim() || "Picture"}](${src}${rest})`,
  );

/* ───────────────────────────── documents ───────────────────────────── */

const percent = (c: string) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`;

/**
 * The document editor's pictures. A space or a bracket in an address is written as its code, so it can't
 * end the address early. So is a quote, where a caption makes the editor write HTML.
 */
export const flowPictures = editorPictures({
  form: "text",
  own: flowPicture,
  standIn: PICTURE_NOT_SHOWN,
  write: (address, after) => address.replace(after === '="' ? /[\s()<>\\"]/g : /[\s()<>\\]/g, percent),
  old: true,
});

/** The same blocks, with every picture, sound and video AI Flow mustn't load hidden. */
export const hideAddresses = flowPictures.hideBlocks;

/** Markdown with the real addresses back. */
export const realAddresses = flowPictures.inMarkdown;
