/**
 * An AI answer as the row detail shows it: readable text with the user's mentions marked. Pure and
 * client-safe. The answer is a model's words from DataForSEO: it becomes a list of text parts rendered
 * as React text, never HTML or Markdown, so nothing in it can run or restyle the page.
 */

import { withEntityNames, type Who } from "@/lib/geo/visibility/parse";

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Markdown to reading text: images and link targets gone, citation numbers kept as [1], lines kept. */
export function readableAnswer(markdown: string): string {
  return withEntityNames(markdown)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[\]\([^)]*\)\s?/g, "")
    .replace(/\[\[(\d+)\]\]\([^)]*\)/g, "[$1]")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .replace(/^#+\s*/gm, "")
    .replace(/\\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export interface AnswerPart {
  text: string;
  mark: boolean;
}

/** The text cut at every mention of a brand or the domain, each part flagged. A run's brand can differ from the report's: pass both. */
export function markMentions(text: string, who: Pick<Who, "domain" | "re"> | Pick<Who, "domain" | "re">[]): AnswerPart[] {
  const domains = new Set<string>();
  const brands = new Set<string>();
  for (const w of Array.isArray(who) ? who : [who]) {
    if (w.re) brands.add(w.re.source);
    if (w.domain) domains.add(`(?:www\\.)?${escapeRe(w.domain)}`);
  }
  if ((!domains.size && !brands.size) || !text) return text ? [{ text, mark: false }] : [];
  // The domain first, or its first label would match as the brand and leave ".com" unmarked; then the
  // longest brand, so "Kelmio Tools" wins over "Kelmio".
  const re = new RegExp([...domains, ...[...brands].sort((a, b) => b.length - a.length)].join("|"), "giu");
  const parts: AnswerPart[] = [];
  let at = 0;
  for (const hit of text.matchAll(re)) {
    const start = hit.index ?? 0;
    if (!hit[0]) continue;
    if (start > at) parts.push({ text: text.slice(at, start), mark: false });
    parts.push({ text: hit[0], mark: true });
    at = start + hit[0].length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), mark: false });
  return parts;
}
