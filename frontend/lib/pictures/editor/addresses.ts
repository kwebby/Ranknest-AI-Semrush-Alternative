/**
 * Pictures, sounds and videos in the app's BlockNote editors: only the app's own are ever loaded.
 *
 * What's in an editor can be anyone's text: an AI that read the user's data, or a web page. An address
 * in it could carry private text out, and showing a stand-in isn't enough to stop that:
 *  - To export, copy or drag blocks, BlockNote makes real <img>, <video> and <audio> elements, and the
 *    browser loads them at once, even though they're never on the page.
 *  - To read HTML or Markdown with a list or a <details> in it, BlockNote copies its elements into ones
 *    that belong to the page, with the same result (./html.ts).
 *
 * So an editor never holds an address it may not load. It holds one that loads nothing, with the real
 * one inside it. Four things keep that true, and each editor needs all of them:
 *  1. `pictureExtension` (./extension.ts) hides addresses in HTML and Markdown before they're read, and
 *     in the document in the same update that adds one: a paste, a drop, the Embed box, undo, redo.
 *  2. `file` is its `resolveFileUrl`: the app's own file, or a stand-in.
 *  3. `inMarkdown(editor.blocksToMarkdownLossy(hideBlocks(editor.document)))` for everything saved,
 *     exported or sent to an AI. `copies` goes on the element around the editor, for copy, cut and drag.
 *  4. `PictureToolbar` (./PictureToolbar.tsx) if it has BlockNote's own toolbar.
 *
 * The hidden form has a code made up for this visit, and only addresses with that code are put back. So
 * text that arrives with a hidden address of its own (a trick, or another window's) is like any other.
 * `old` editors also read the two forms used before there was a code. What's in one is made safe to
 * write first, so it can only ever be one address.
 *
 * Pure: no React and no editor here, so cards can use it without loading one, and it's tested without
 * a browser.
 */

import { siteHost } from "@/lib/site-icons/host";

export const here = () => (typeof window === "undefined" ? "http://app.invalid" : window.location.origin);

/* ────────────────────────────── the hidden forms ────────────────────────────── */

const TOKEN = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
/** An empty picture. Nothing after "#" is ever sent anywhere. */
const EMPTY = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==#";
const TEXT = "data:,web-picture-";
/** "%k" isn't a character code, so the old form below can't match this one. */
const FORMS = { picture: `${EMPTY}kept-${TOKEN}-`, text: `${TEXT}%k${TOKEN}` } as const;

const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const KEPT = `(?:${literal(FORMS.picture)}|${literal(FORMS.text)})((?:[0-9a-f]{4})+)`;
const OLD = `(${literal(EMPTY)}web:[A-Za-z0-9%]+|${literal(TEXT)}(?:[A-Za-z0-9]|%[0-9A-F]{2})+)`;
const KEPT_ONLY = new RegExp(`^${KEPT}$`);
const OLD_ONLY = new RegExp(`^${OLD}$`);

/** Four hex digits for each character: they mean nothing in Markdown or HTML, and always decode to exactly what went in. */
const encode = (address: string): string => Array.from({ length: address.length }, (_, i) => address.charCodeAt(i).toString(16).padStart(4, "0")).join("");
const decode = (hex: string): string => hex.replace(/[0-9a-f]{4}/g, (c) => String.fromCharCode(parseInt(c, 16)));

/* ────────────────────────────── writing addresses ────────────────────────────── */

export const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const percent = (c: string) => (c < "\u0080" ? `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}` : encodeURIComponent(c));
// eslint-disable-next-line no-control-regex
const BREAKS_OUT = /[\s<>\\\u0000-\u001f\u007f]/;
const each = (test: RegExp) => new RegExp(test.source, "g");

/** Brackets that each have a partner don't end a Markdown address, or a name, early. */
export function balanced(text: string, opens = "(", closes = ")"): boolean {
  let open = 0;
  for (const c of text) {
    if (c === opens) open += 1;
    else if (c === closes && --open < 0) return false;
  }
  return open === 0;
}

/**
 * An address as a Markdown link's target. Almost always it's exactly as it was. One with a space goes in
 * <…>, which Markdown also reads unchanged. Any other that would end the link early has those characters
 * encoded: an address must never turn into more of the text. BlockNote counts brackets inside <…> too,
 * so that can't hold one with no partner.
 */
export function markdownTarget(address: string): string {
  if (balanced(address)) {
    if (!BREAKS_OUT.test(address)) return address;
    // eslint-disable-next-line no-control-regex
    if (!/[<>\\\u0000-\u001f\u007f]/.test(address)) return `<${address}>`;
  }
  return address.replace(new RegExp(`${BREAKS_OUT.source}|[()[\\]]`, "g"), percent);
}

/**
 * The same, for text that only the app's own editors read: "<", ">" and a backslash stay too wherever
 * BlockNote reads them back unchanged. It ignores a bracket after a backslash, even the one that ends
 * the link.
 */
export function ownTarget(address: string): string {
  // eslint-disable-next-line no-control-regex
  return balanced(address) && !/[\s\u0000-\u001f\u007f]|^<|\\[()]|\\$/.test(address) ? address : markdownTarget(address);
}

/**
 * The real address in one of the old forms, or null. Anyone could have written one, so it's made safe to
 * write anywhere an address goes. A real address almost never changes. One could be hidden twice, by two
 * editors that didn't know each other's form.
 */
function oldAddress(address: string): string | null {
  let now = address;
  for (let i = 0; i < 8 && OLD_ONLY.test(now); i++) {
    try {
      now = decodeURIComponent(now.startsWith(TEXT) ? now.slice(TEXT.length) : now.slice(EMPTY.length + "web:".length));
    } catch {
      break;
    }
  }
  if (now === address) return null;
  const safe = now.replace(each(BREAKS_OUT), percent);
  return balanced(safe) ? safe : safe.replace(/[()]/g, percent);
}

/* ────────────────────────────── one editor's pictures ────────────────────────────── */

const MEDIA = new Set(["image", "video", "audio"]);

export interface PictureRules {
  /** Which hidden form this editor uses. Every editor reads both. */
  form: keyof typeof FORMS;
  /** Where an address loads from when it's the app's own, or a picture held in the address itself. null for any other. */
  own: (address: string, origin: string) => string | null;
  /** What shows instead of anything else. */
  standIn: string;
  /** A real address in this editor's Markdown, after `="` (in HTML's quotes), `](` (a link's target) or anything else (""). */
  write: (address: string, after: '="' | "](" | "") => string;
  /** Reads the forms used before there was a code, which this editor could have saved or copied. */
  old: boolean;
}

/** The parts of a ProseMirror transaction used here. */
export interface DocumentChange {
  doc: { descendants(visit: (node: { type: { name: string }; attrs: Record<string, unknown> }, pos: number) => boolean | void): void };
  setNodeAttribute(pos: number, name: string, value: unknown): unknown;
  setMeta(name: string, value: unknown): unknown;
}

/** The parts of a DataTransfer used here. */
export interface Copied {
  types: readonly string[];
  getData(type: string): string;
  setData(type: string, text: string): void;
}

export type EditorPictures = ReturnType<typeof editorPictures>;

export function editorPictures(rules: PictureRules) {
  const old = (address: string) => (rules.old ? oldAddress(address) : null);

  /** The real address behind one the editor holds. */
  const real = (address: string): string => {
    const hex = KEPT_ONLY.exec(address)?.[1];
    return hex ? decode(hex) : (old(address) ?? address);
  };

  const ownFile = (address: string, origin: string) => (address === address.trim() ? rules.own(address, origin) : null);

  /** Where the editor shows a picture, sound or video from: the app's own file, or the stand-in. */
  const file = (address: string, origin: string = here()): string => ownFile(real(address), origin) ?? rules.standIn;

  /**
   * What the user opens with the toolbar's button, or null for nothing: the app's own file, or the
   * real address on a public website. Never anything else in the app or on this computer or its
   * network, where just opening an address can do something.
   */
  const opens = (address: string, origin: string = here()): string | null => {
    const it = real(address);
    const own = ownFile(it, origin);
    if (own) return /^(?:data|blob):/i.test(own) ? null : own;
    try {
      const url = new URL(it.startsWith("//") ? `https:${it}` : it);
      return !url.username && !url.password && url.origin !== origin && siteHost(url.origin) ? url.href : null;
    } catch {
      return null;
    }
  };

  /**
   * Whether the editor may hold an address exactly as it's written, because loading it as written is
   * safe. An upload saved with another port's full address isn't: it's shown from its path here, but
   * BlockNote would contact that port.
   */
  const mayStay = (address: string, origin: string): boolean =>
    ownFile(address, origin) !== null && (/^(?:data|blob):/i.test(address) || new URL(address, origin).origin === origin);

  /**
   * What the editor must hold instead of this address, or null when it can stay as it is. BlockNote
   * writes one that stays itself, so it must also be one that can be read back.
   */
  const keptAddress = (type: string, address: unknown, origin: string = here()): string | null => {
    if (!MEDIA.has(type) || typeof address !== "string" || !address || KEPT_ONLY.test(address)) return null;
    const was = old(address);
    const now = was ?? address;
    return mayStay(now, origin) && ownTarget(now) === now ? was : FORMS[rules.form] + encode(now);
  };

  /** The same blocks, with every address the editor may not load hidden. The blocks given to it don't change. */
  function hideBlocks<B>(blocks: readonly B[], origin?: string): B[] {
    return blocks.map((b) => {
      const block = b as { type?: unknown; props?: { url?: unknown }; children?: unknown };
      const url = keptAddress(String(block.type), block.props?.url, origin);
      const children = Array.isArray(block.children) && block.children.length ? hideBlocks(block.children, origin) : null;
      return url === null && !children ? b : ({ ...block, ...(url === null ? {} : { props: { ...block.props, url } }), ...(children ? { children } : {}) } as B);
    });
  }

  /**
   * The same for the open document, however an address got into it. It isn't a step the user can undo:
   * undoing what brought the address in still takes it out again.
   */
  function hideInDocument(change: DocumentChange, origin?: string): void {
    const found: [pos: number, url: string][] = [];
    change.doc.descendants((node, pos) => {
      const url = keptAddress(node.type.name, node.attrs.url, origin);
      if (url !== null) found.push([pos, url]);
    });
    if (!found.length) return;
    for (const [pos, url] of found) change.setNodeAttribute(pos, "url", url);
    change.setMeta("addToHistory", false);
  }

  // One pass for every form, so nothing is looked for inside an address that has just been put back.
  const anywhere = (before: string) => new RegExp(`${before}(?:${KEPT}${rules.old ? `|${OLD}` : ""})`, "g");

  /** The editor's Markdown with the real addresses back (a picture with a caption is written as HTML). */
  const inMarkdown = (markdown: string): string =>
    markdown.replace(anywhere('(="|\\]\\()?'), (all, before: '="' | "](" | undefined, hex: string | undefined, hidden?: string) => {
      const after = before ?? "";
      if (hex) return after + rules.write(decode(hex), after);
      const address = oldAddress(hidden as string);
      // On its own in the text, brackets could make it a link or a picture.
      return address === null ? all : after + rules.write(after ? address : address.replace(/[[\]()]/g, percent), after);
    });

  /** The editor's HTML with the real addresses back. */
  const inHtml = (html: string): string =>
    html.replace(anywhere(""), (all, hex: string | undefined, hidden?: string) => {
      const address = hex ? decode(hex) : oldAddress(hidden as string);
      return address === null ? all : escapeHtml(address);
    });

  /**
   * Puts the real addresses back in what's being copied, cut or dragged.
   *
   * Not in a drag's own blocks: as a drag starts, BlockNote reads those back on the page itself, which
   * would load them. A paste reads them where nothing loads, and then hides them again, so a copy has
   * them too. Another of the app's editors then gets addresses it understands.
   */
  function restoreCopied(data: Copied, dragging: boolean): void {
    const put = (type: string, back: (text: string) => string) => {
      if (!data.types.includes(type)) return;
      const before = data.getData(type);
      const after = back(before);
      if (after !== before) data.setData(type, after);
    };
    if (!dragging) put("blocknote/html", inHtml);
    put("text/html", inHtml);
    put("text/plain", inMarkdown);
  }

  /**
   * For the element around the editor. React calls these after BlockNote has filled the clipboard, and
   * for its drag handle too, wherever on the page that's drawn. BlockNote reads a drag's blocks back later.
   */
  const copies = {
    onCopy: (e: { clipboardData: Copied }) => restoreCopied(e.clipboardData, false),
    onCut: (e: { clipboardData: Copied }) => restoreCopied(e.clipboardData, false),
    onDragStart: (e: { dataTransfer: Copied }) => restoreCopied(e.dataTransfer, true),
  };

  return { real, file, opens, keptAddress, hideBlocks, hideInDocument, inMarkdown, inHtml, restoreCopied, copies };
}
