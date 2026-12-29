/**
 * Splicing the auto-linker's links into a BlockNote paragraph, and reading paragraphs back out.
 * Pure (no React, no BlockNote import — only the inline-content shapes), so
 * components/internal-links/__tests__ can check it without a browser.
 */

import { matchAnchor } from "@/lib/internal-links/autolink";

export type Styles = Record<string, unknown>;
export type TextNode = { type: "text"; text: string; styles: Styles };
export type LinkNode = { type: "link"; href: string; content: TextNode[] };
export type InlineNode = TextNode | LinkNode;

export interface AutoLink {
  anchor: string;
  url: string;
  /** Where the server found the anchor in the paragraph: that occurrence is the one spliced. */
  start?: number;
}

/** The paragraph's own links: [start, end) of their words in inlineText(nodes), and where they point. */
export function existingLinksOf(nodes: readonly InlineNode[]): { start: number; end: number; url: string }[] {
  const out: { start: number; end: number; url: string }[] = [];
  let pos = 0;
  for (const n of nodes) {
    const len = n?.type === "text" ? n.text.length : n?.type === "link" ? (n.content || []).reduce((sum, c) => sum + c.text.length, 0) : 0;
    if (n?.type === "link") out.push({ start: pos, end: pos + len, url: n.href });
    pos += len;
  }
  return out;
}

/** A paragraph's text as a reader sees it (links included). */
export const inlineText = (nodes: readonly InlineNode[]): string =>
  nodes.map((n) => (n?.type === "text" ? n.text : n?.type === "link" ? (n.content || []).map((c) => c.text).join("") : "")).join("");

export const hasLinkNode = (nodes: readonly InlineNode[]): boolean => nodes.some((n) => n?.type === "link");

/**
 * Where each link goes in `text`: the occurrence the server checked (its `start`, when the paragraph
 * still reads the same there), else the first whole-word one matchAnchor finds — positions always in
 * the paragraph's own characters (lower-casing "İ" makes two, which shifted a link by one before).
 * Never overlapping each other or the spans already `taken` (the paragraph's own links).
 */
export function linkRanges(
  text: string,
  links: readonly AutoLink[],
  taken: readonly { start: number; end: number }[] = [],
): { start: number; end: number; url: string }[] {
  const hits: { start: number; end: number; url: string }[] = [...taken.map((t) => ({ ...t, url: "" }))];
  const free = (start: number, end: number) => !hits.some((h) => start < h.end && end > h.start);
  for (const l of links) {
    if (!l.anchor) continue;
    const s = l.start;
    const there = Number.isInteger(s) && text.slice(s, (s as number) + l.anchor.length).toLowerCase() === l.anchor.toLowerCase();
    const span = there ? { start: s as number, end: (s as number) + l.anchor.length } : matchAnchor(text, l.anchor, free);
    if (!span || !free(span.start, span.end)) continue;
    hits.push({ start: span.start, end: span.end, url: l.url });
  }
  return hits.filter((h) => h.url).sort((a, b) => a.start - b.start);
}

/**
 * The paragraph's inline content with the links spliced in. Bold, italic and the rest stay on every
 * piece of text, inside a new link or out of it: rebuilding the paragraph as plain
 * text would quietly drop its formatting. The paragraph's own links are kept
 * as they are, and nothing is spliced over them. Null when no link could be placed, or the
 * paragraph holds something other than text and links (it is left alone).
 */
export function linkifyNodes(nodes: readonly InlineNode[], links: readonly AutoLink[]): InlineNode[] | null {
  if (nodes.some((n) => n?.type !== "text" && n?.type !== "link")) return null;
  const ranges = linkRanges(inlineText(nodes), links, existingLinksOf(nodes));
  if (!ranges.length) return null;

  const out: InlineNode[] = [];
  const opened = new Map<number, LinkNode>();
  let pos = 0;
  let r = 0;
  for (const node of nodes) {
    if (node.type === "link") {
      out.push(node);
      pos += inlineText([node]).length;
      continue;
    }
    let i = 0;
    while (i < node.text.length) {
      const g = pos + i;
      while (r < ranges.length && ranges[r].end <= g) r++;
      const range = ranges[r];
      if (range && g >= range.start) {
        const take = Math.min(node.text.length - i, range.end - g);
        let link = opened.get(r);
        if (!link) {
          link = { type: "link", href: range.url, content: [] };
          opened.set(r, link);
          out.push(link);
        }
        link.content.push({ type: "text", text: node.text.slice(i, i + take), styles: { ...node.styles } });
        i += take;
      } else {
        const until = range ? Math.min(node.text.length, range.start - pos) : node.text.length;
        out.push({ type: "text", text: node.text.slice(i, until), styles: { ...node.styles } });
        i = until;
      }
    }
    pos += node.text.length;
  }
  return out;
}

/** The address, when the whole document is one pasted link ("https://…" and nothing else). */
export function loneUrl(blockTexts: readonly string[]): string | null {
  const text = blockTexts.map((t) => t.trim()).filter(Boolean);
  return text.length === 1 && /^https?:\/\/\S+$/i.test(text[0]) ? text[0] : null;
}
