import { buildLlmsFullTxt, buildLlmsTxt } from "./llms-txt";
import type { LlmsPage, LlmsResult } from "./types";

/**
 * Reads what the other views need from a file. Nothing here changes a file: the text is always exactly
 * what Copy and Download give (lib/llms/text).
 */

export interface Shelf {
  name: string;
  optional: boolean;
  pages: LlmsPage[];
}

/** The file's "##" sections, in order, with only the pages it includes. Pages marked optional come last, together. */
export function shelves(doc: Pick<LlmsResult, "pages" | "sectionOrder">): Shelf[] {
  const included = doc.pages.filter((p) => p.include);
  const main = included.filter((p) => !p.optional);
  const names = [...doc.sectionOrder, ...[...new Set(main.map((p) => p.section))].filter((s) => !doc.sectionOrder.includes(s))];
  const out: Shelf[] = names.map((name) => ({ name, optional: false, pages: main.filter((p) => p.section === name) }));
  out.push({ name: "Optional", optional: true, pages: included.filter((p) => p.optional) });
  return out.filter((s) => s.pages.length);
}

/** What a card says about its file: its first lines, and how many pages each section has. */
export interface Outline {
  siteName: string;
  summary: string;
  sections: { name: string; optional: boolean; count: number }[];
}

export const outlineOf = (doc: LlmsResult): Outline => ({
  siteName: doc.siteName.trim() || doc.domain,
  summary: doc.summary.trim(),
  sections: shelves(doc).map((s) => ({ name: s.name, optional: s.optional, count: s.pages.length })),
});

export type FileKind = "txt" | "full";
export const FILE_NAME: Record<FileKind, string> = { txt: "llms.txt", full: "llms-full.txt" };
export const buildFile = (doc: LlmsResult, kind: FileKind): string => (kind === "txt" ? buildLlmsTxt(doc) : buildLlmsFullTxt(doc));

/**
 * The lines a page takes up, counting from 0, or null when it isn't in the file. llms.txt has one line for
 * each page. llms-full.txt has a block for each, from "---" to just before the next one.
 */
export function linesOf(lines: readonly string[], kind: FileKind, url: string): [first: number, last: number] | null {
  if (kind === "txt") {
    const at = lines.findIndex((l) => l.startsWith("- [") && l.includes(`](${url})`));
    return at < 0 ? null : [at, at];
  }
  const source = lines.indexOf(`Source: ${url}`);
  if (source < 0) return null;
  let first = source;
  while (first > 0 && lines[first] !== "---") first -= 1;
  // A page's own text may have a "---" in it, so the next block is only one that names its page.
  let last = source;
  while (last + 1 < lines.length && !(lines[last + 1] === "---" && lines[last + 2] === "" && lines[last + 3]?.startsWith("# ") && lines[last + 4]?.startsWith("Source: "))) last += 1;
  while (last > source && !lines[last].trim()) last -= 1;
  return [first, last];
}

/** The line a section's heading is on, or -1. llms-full.txt has no sections. */
export const headingLine = (lines: readonly string[], name: string): number => lines.indexOf(`## ${name}`);

export const SOURCE_NAME: Record<string, string> = { crawl: "Crawl", sitemap: "Sitemap", gsc: "Search Console" };
/** "a sitemap", for "Made Nov 22, 2026 from a sitemap". */
export const FROM: Record<string, string> = { crawl: "a live crawl", sitemap: "a sitemap", gsc: "Search Console sitemaps" };

export function download(text: string, filename: string): void {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
