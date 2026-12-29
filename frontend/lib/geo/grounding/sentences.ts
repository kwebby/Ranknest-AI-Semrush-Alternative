/**
 * Which sentence of an answer each source backs — the passage level of grounding.
 *
 * The APIs place a citation three ways, and all three end up as a span here:
 *   - OpenAI (ChatGPT LLM Responses) points `start_index/end_index` at the "([site](url))" marker
 *     that FOLLOWS the sentence it backs: the backed sentence is the one before the marker;
 *   - Gemini points them at the supported text itself;
 *   - Claude cites a whole section (lib/dataforseo/llm.ts turns the section into the span);
 *   - an answer whose citations carry no place at all (the ChatGPT scraper's markdown, Perplexity)
 *     is searched for a markdown link to each cited URL: a link found is a marker, as above.
 * A source that still has no place backs the answer as a whole and is listed as such, never
 * pinned to a guessed sentence.
 *
 * Pure; safe on client and server. The text is DATA from a model: it is only ever rendered as text.
 */

import type { FanoutCitation } from "@/lib/geo/fanout/types";
import { cleanUrl, hostKey } from "@/lib/geo/visibility/parse";
import { ownsHost } from "@/lib/geo/owns";
import type { Segment, SourceRef } from "./types";
import { isHost, webUrl } from "./url";

const hostOf = (url: string): string => {
  try {
    return hostKey(new URL(url).hostname);
  } catch {
    return "";
  }
};

/** A whole citation marker: "([site](url))", "[site](url)", "[[1]](url)" or "[3]". */
const MARKER = /^\(?\[[^\]\n]{0,200}\]\]?\([^)\s]{1,2000}\)\)?$|^\[\d{1,3}\]$/;
/** Markdown links anywhere in the text, optionally wrapped in parentheses, for answers without indexes. */
const LINK = /\(?\[(?:\[[^\]\n]{0,40}\]|[^\]\n]{0,200})\]\((https?:\/\/[^)\s]{1,2000})\)\)?/g;
/** How far back a sentence may reach: a paragraph with no full stop is not one sentence. */
const SENTENCE_MAX = 600;

/** Trimmed first, so no pattern ever has two runs of whitespace to split between (a 600-space span was quadratic). */
export const isMarker = (span: string): boolean => span.length <= 2_400 && MARKER.test(span.trim());

/** The answer is a model's text: a FanoutAnswer keeps ≤ 8,000 characters; this is the backstop for any longer one. */
const TEXT_MAX = 20_000;
/** Links searched for one source without an index: a hostile answer repeating a link 1,000 times places it at most this often. */
const LINKS_PER_SOURCE = 20;

/**
 * Where the sentence ending at `end` starts: after the previous full stop + space, newline (or a
 * literal "\n" pair, which DataForSEO's markdown sometimes carries), or citation marker — at most
 * SENTENCE_MAX characters back, cut at a space.
 */
export function sentenceStart(text: string, end: number, markerEnds: ReadonlySet<number> = new Set()): number {
  let i = end - 1;
  // The sentence's own closing punctuation and the space before its marker are part of it.
  while (i > 0 && /[\s.!?"'”’)\]]/.test(text[i])) i--;
  const floor = Math.max(0, end - SENTENCE_MAX);
  for (; i > floor; i--) {
    const c = text[i];
    if (c === "\n" || markerEnds.has(i + 1)) return skipSpace(text, i + 1);
    if (c === "n" && text[i - 1] === "\\") return skipSpace(text, i + 1);
    if (/[.!?]/.test(c) && /\s/.test(text[i + 1] ?? "")) return skipSpace(text, i + 1);
  }
  if (floor === 0) return skipSpace(text, 0);
  const space = text.indexOf(" ", floor);
  return skipSpace(text, space >= 0 && space < end ? space + 1 : floor);
}

const skipSpace = (text: string, at: number): number => {
  let i = at;
  while (i < text.length && /\s/.test(text[i])) i++;
  return i;
};

interface Placed {
  n: number;
  start: number;
  end: number;
  marker: boolean;
}

/**
 * A run of answer text as the user reads it: the Markdown marks gone, its words untouched. For display
 * only: `groundedText` cuts the raw text, because the citation indexes point into it. Real Gemini and
 * ChatGPT answers are Markdown, and the drawer showed their ** and \\$ as they came.
 */
export function runText(text: string): string {
  return String(text ?? "")
    .replace(/^#{1,6}[ \t]+/gm, "")
    .replace(/^([ \t]*)\*[ \t]+/gm, "$1• ")
    .replace(/\*\*|__|`/g, "")
    .replace(/\*([^\s*](?:[^*\n]*[^\s*])?)\*/g, "$1")
    .replace(/\\([$*_#.\-`\[\]()])/g, "$1");
}

/**
 * The answer's text cut into runs — plain, cited (with the source numbers backing it) and markers
 * — plus the numbered sources (yours flagged) and the sources with no place in the text.
 */
export function groundedText(text: string, citations: readonly FanoutCitation[], target: string): { segments: Segment[]; sources: SourceRef[]; unplaced: number[] } {
  const body = String(text ?? "").slice(0, TEXT_MAX);
  const sources: SourceRef[] = [];
  const byUrl = new Map<string, number>();
  const numberOf = (c: FanoutCitation): number => {
    const url = webUrl(c.url);
    const key = url || String(c.domain ?? "");
    const known = byUrl.get(key);
    if (known) return known;
    const domain = hostKey(String(c.domain || hostOf(url)));
    const n = sources.length + 1;
    sources.push({ n, url, domain, title: c.title ?? null, you: !!target && !!domain && ownsHost(target, domain) });
    byUrl.set(key, n);
    return n;
  };

  const placed: Placed[] = [];
  const unplacedSet = new Set<number>();
  for (const c of citations ?? []) {
    // Not a web page ("javascript:…"), or no host name: not a source to number or link.
    if (!c || (c.url && !webUrl(c.url)) || !isHost(hostKey(String(c.domain || hostOf(webUrl(c.url)))))) continue;
    const n = numberOf(c);
    const s = c.start;
    const e = c.end;
    if (typeof s === "number" && typeof e === "number" && s >= 0 && e > s && e <= body.length) {
      placed.push({ n, start: s, end: e, marker: isMarker(body.slice(s, e)) });
    } else {
      unplacedSet.add(n);
    }
  }

  // No place from the API: look for a markdown link to the cited page in the text itself.
  if (unplacedSet.size) {
    const found = new Map<number, number>();
    for (const m of body.matchAll(LINK)) {
      const href = cleanUrl(m[1]);
      const n = byUrl.get(href);
      if (!n || !unplacedSet.has(n) || (found.get(n) ?? 0) >= LINKS_PER_SOURCE) continue;
      found.set(n, (found.get(n) ?? 0) + 1);
      const start = m.index ?? 0;
      placed.push({ n, start, end: start + m[0].length, marker: true });
    }
    for (const p of placed) if (p.marker) unplacedSet.delete(p.n);
  }

  const markerEnds = new Set(placed.filter((p) => p.marker).map((p) => p.end));
  const markerStartAt = new Map(placed.filter((p) => p.marker).map((p) => [p.end, p.start] as const));
  // Each placed citation's backed range: the sentence before a marker, else the span itself.
  const backed: { n: number; start: number; end: number }[] = [];
  const markers: { n: number; start: number; end: number }[] = [];
  for (const p of placed) {
    if (p.marker) {
      markers.push(p);
      // "…sentence. ([a](x)) ([b](y))": b backs the same sentence as a, not a's marker.
      let end = trimEnd(body, p.start);
      for (let hops = 0; markerStartAt.has(end) && hops < 20; hops++) end = trimEnd(body, markerStartAt.get(end)!);
      const start = sentenceStart(body, end, markerEnds);
      if (end > start) backed.push({ n: p.n, start, end });
    } else {
      backed.push(p);
    }
  }

  // Cut the text at every boundary and give each run the sources covering it.
  const cuts = new Set<number>([0, body.length]);
  for (const r of [...backed, ...markers]) {
    cuts.add(r.start);
    cuts.add(r.end);
  }
  const points = [...cuts].filter((x) => x >= 0 && x <= body.length).sort((a, b) => a - b);
  const segments: Segment[] = [];
  for (let k = 0; k < points.length - 1; k++) {
    const a = points[k];
    const b = points[k + 1];
    if (b <= a) continue;
    const inMarker = markers.filter((m) => m.start <= a && m.end >= b);
    const run = body.slice(a, b);
    if (inMarker.length) {
      const ns = [...new Set(inMarker.map((m) => m.n))].sort((x, y) => x - y);
      const last = segments[segments.length - 1];
      // One marker split by an overlapping range stays one chip.
      if (last?.marker && last.cited.join() === ns.join()) last.text += run;
      else segments.push({ text: run, cited: ns, marker: true });
      continue;
    }
    const ns = [...new Set(backed.filter((r) => r.start <= a && r.end >= b).map((r) => r.n))].sort((x, y) => x - y);
    const last = segments[segments.length - 1];
    if (last && !last.marker && last.cited.join() === ns.join()) last.text += run;
    else segments.push({ text: run, cited: ns });
  }
  return { segments, sources, unplaced: [...unplacedSet].sort((a, b) => a - b) };
}

const trimEnd = (text: string, at: number): number => {
  let i = at;
  while (i > 0 && /\s/.test(text[i - 1])) i--;
  return i;
};
