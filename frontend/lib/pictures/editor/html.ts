/**
 * Hides the addresses in HTML before BlockNote reads it.
 *
 * BlockNote reads HTML in a separate document, where nothing loads. But for lists and <details>, it
 * copies what's inside into elements that belong to the page, and the browser then loads these at once:
 * <img> (its `src` and `srcset`, lazy ones too), <video> and <audio> (with their `poster`, <source> and
 * <track>), and <image> in an SVG. Markdown becomes HTML first, so it's the same for both.
 *
 * Not these, which only load once they're on the page: styles, links, scripts, frames, <embed>, <object>
 * and everything inside a <template>.
 */

type Keep = (type: string, address: unknown) => string | null;

const TYPES: Record<string, string> = { img: "image", video: "video", audio: "audio" };
/** Addresses that can load something, and that BlockNote never reads: taking them out changes nothing in the document. */
const LOADS: Record<string, readonly string[]> = { source: ["src"], track: ["src"], input: ["src"], image: ["href", "xlink:href"], feImage: ["href", "xlink:href"], use: ["href", "xlink:href"] };
const ALWAYS = ["srcset", "imagesrcset", "poster"] as const;

/** The only tags any of this can be on. HTML can't spell a tag's name any other way. */
const MAY_LOAD = /<(?:img|image|video|audio|source|track|input|svg)/i;

interface Read {
  root: ParentNode;
  write: () => string;
}

/** The two ways HTML can be read: as it goes into an element, and as it goes into one that's anywhere, such as in a table. */
function readings(html: string): (() => Read)[] {
  const separate = document.implementation.createHTMLDocument("");
  return [
    () => {
      const box = separate.createElement("template");
      box.innerHTML = html;
      return { root: box.content, write: () => box.innerHTML };
    },
    () => {
      const box = separate.createElement("div");
      box.innerHTML = html;
      return { root: box, write: () => box.innerHTML };
    },
  ];
}

/** Reading drops a line break that comes first in one of these, and writing doesn't put it back. Call this just before writing. */
function keepFirstLines(root: ParentNode): void {
  for (const el of root.querySelectorAll("pre, textarea, listing")) {
    if (el.firstChild?.nodeType === 3 && el.firstChild.nodeValue?.startsWith("\n")) el.firstChild.nodeValue = `\n${el.firstChild.nodeValue}`;
  }
}

function hideIn(root: ParentNode, keep: Keep): boolean {
  let changed = false;
  for (const el of root.querySelectorAll("*")) {
    for (const name of [...ALWAYS, ...(LOADS[el.localName] ?? [])]) {
      if (!el.hasAttribute(name)) continue;
      el.removeAttribute(name);
      changed = true;
    }
    const type = TYPES[el.localName];
    // `src`, not the attribute: the browser has tidied it, and that's what BlockNote reads and saves.
    const hidden = type ? keep(type, (el as HTMLImageElement).src) : null;
    if (hidden === null) continue;
    el.setAttribute("src", hidden);
    changed = true;
  }
  if (changed) keepFirstLines(root);
  return changed;
}

/**
 * The same HTML, with every address that isn't the app's own hidden (`keep` is an editor's `keptAddress`).
 * HTML with nothing to hide comes back exactly as it was.
 *
 * Hostile HTML can read differently once it's been written out and read again, so it's checked until
 * both readings have nothing left to hide. If that never happens, only its words are kept.
 */
export function hideInHtml(html: string, keep: Keep): string {
  // No page, so there's nothing to load.
  if (typeof document === "undefined" || !MAY_LOAD.test(html)) return html;
  let now = html;
  for (let pass = 0; pass < 6; pass++) {
    let changed = false;
    for (const i of [0, 1]) {
      const { root, write } = readings(now)[i]();
      if (!hideIn(root, keep)) continue;
      now = write();
      changed = true;
    }
    if (!changed) return now;
  }
  const words = document.implementation.createHTMLDocument("").createElement("div");
  words.innerHTML = now;
  words.textContent = words.textContent ?? "";
  return words.innerHTML;
}

/** Something in a list item that isn't a toggle or a list: its own words, or a picture, a box to tick, and so on. */
const isOwn = (node: Node) =>
  node.nodeType === 3
    ? /\S/.test(node.nodeValue ?? "")
    : node.nodeType === 1 && !/^(?:details|ul|ol)$/.test((node as Element).localName) && (/\S/.test(node.textContent ?? "") || (node as Element).matches(THINGS) || !!(node as Element).querySelector(THINGS));
const THINGS = "img, video, audio, input, hr, table, svg";

/** Puts a list item with nothing in it but these after another. */
function newItem(after: Element, nodes: readonly Node[]): void {
  const item = after.ownerDocument.createElement("li");
  item.append(...nodes);
  after.after(item);
}

/**
 * The same HTML, with every toggle (<details>) where BlockNote can read all of it. HTML without one comes
 * back exactly as it was.
 *
 * BlockNote takes a list item with a toggle in it to be only that toggle, so the item's own words were
 * lost, and any other toggle in it. Now each one goes in a list inside the item.
 * A quote and a table cell can only hold words, so they lost everything but a toggle's title, or ran its
 * words together. Now a toggle comes out of its quote whole, and in a cell it's just its words.
 *
 * This only moves things, in a document where nothing loads. `hideInHtml` must still check the result.
 */
export function placeToggles(html: string): string {
  if (typeof document === "undefined" || !/<details/i.test(html)) return html;
  const separate = document.implementation.createHTMLDocument("");
  const box = separate.createElement("div");
  box.innerHTML = html;
  let changed = false;
  for (const toggle of box.querySelectorAll("details")) {
    if (toggle.closest("td, th")) {
      // A space just before a paragraph would be dropped.
      toggle.replaceWith(...[...toggle.childNodes].flatMap((part) => [" ", ...(/^(?:summary|p|div)$/.test((part as Element).localName) ? part.childNodes : [part])]), " ");
      changed = true;
      continue;
    }
    for (let quote = toggle.closest("blockquote"); quote; quote = toggle.closest("blockquote")) {
      const rest = separate.createRange();
      rest.setStartAfter(toggle);
      rest.setEndAfter(quote);
      const after = rest.extractContents();
      quote.after(toggle, after);
      for (const part of [quote, toggle.nextElementSibling]) if (part?.localName === "blockquote" && !isOwn(part)) part.remove();
      changed = true;
    }
  }
  // An item made below is looked at in its turn.
  const items = [...box.querySelectorAll("li")];
  for (const item of items) {
    const parts = [...item.childNodes];
    const isToggle = (node: Node) => (node as Element).localName === "details";
    const first = parts.findIndex(isToggle);
    if (first < 0) continue;
    // An empty <p> after it would become an empty item.
    for (const part of parts.slice(first)) if (/^(?:p|div|span|br)$/.test((part as Element).localName) && !isOwn(part)) (part as Element).remove();
    const own = parts.findIndex(isOwn);
    if (item.parentElement?.localName === "ol" || (own >= 0 && own < first)) {
      for (const toggle of parts.filter(isToggle)) {
        // With no <li>, which would make a toggle heading a toggle list.
        const list = separate.createElement("ul");
        (toggle as Element).replaceWith(list);
        list.append(toggle);
        changed = true;
      }
      continue;
    }
    // The item is the first toggle. Anything after it, but for the lists that belong to it, is the next item.
    const next = parts.findIndex((node, i) => i > first && (isToggle(node) || isOwn(node)));
    if (next < 0) continue;
    newItem(item, parts.slice(next));
    items.push(item.nextElementSibling as HTMLLIElement);
    changed = true;
  }
  if (!changed) return html;
  keepFirstLines(box);
  return box.innerHTML;
}
