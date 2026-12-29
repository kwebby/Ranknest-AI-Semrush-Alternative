/**
 * Working on an answer's text before it's drawn: its code blocks, the sources it links to, and how
 * much of it shows while it's still arriving. Pure, so it's tested without React.
 */

import { siteHost } from "@/lib/site-icons/host";

/* ───────────────────────────── blocks ───────────────────────────── */

export type AnswerBlock = { kind: "text"; text: string } | { kind: "code"; text: string; lang: string };

/** The same fences components/ui/Markdown reads, so nothing is taken for code here that it would draw as text. */
const FENCE = /^\s*```(\w*)\s*$/;
const FENCE_END = /^\s*```\s*$/;

/**
 * An answer as its code blocks and the Markdown between them, split again at blank lines. Every
 * Markdown block ends at a blank line, so each part draws the same on its own, and while an answer
 * arrives only its last part changes. A code block that isn't closed yet runs to the end.
 */
export function answerBlocks(answer: string): AnswerBlock[] {
  const out: AnswerBlock[] = [];
  let text: string[] = [];
  const endText = () => {
    if (text.some((l) => l.trim())) out.push({ kind: "text", text: text.join("\n") });
    text = [];
  };
  const lines = answer.replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const open = FENCE.exec(lines[i]);
    if (open) {
      endText();
      const code: string[] = [];
      for (i++; i < lines.length && !FENCE_END.test(lines[i]); i++) code.push(lines[i]);
      out.push({ kind: "code", text: code.join("\n"), lang: open[1] });
    } else if (lines[i].trim()) text.push(lines[i]);
    else endText();
  }
  endText();
  return out;
}

/* ───────────────────────────── sources ───────────────────────────── */

export interface AnswerSource {
  /** The address as the answer wrote it: a web page, always http or https. */
  href: string;
  host: string;
  title: string;
}

const LINK = /\[\[(\d+)\]\]\(([^)\s]+)\)|(!?)\[([^\]]*)\]\(([^)\s]+)\)|(https?:\/\/[^\s)\]]+)/g;
const plain = (s: string) => s.replace(/[*_`~]+/g, "").trim();

/**
 * The web pages an answer links to, in order, each once. Only what the answer says: no page is asked
 * for its title. Links inside code, pictures and the app's own pages aren't sources.
 */
export function answerSources(answer: string): AnswerSource[] {
  const found = new Map<string, AnswerSource>();
  const prose = answerBlocks(answer)
    .filter((b) => b.kind === "text")
    .map((b) => b.text.replace(/`[^`]*`/g, ""))
    .join("\n\n");
  for (const m of prose.matchAll(LINK)) {
    if (m[3]) continue;
    const href = (m[2] ?? m[5] ?? m[6]).replace(m[6] ? /[.,;:!?]+$/ : /$^/, "");
    if (!/^https?:\/\//i.test(href)) continue;
    const host = siteHost(href);
    if (!host) continue;
    const key = href.replace(/#.*$/, "").replace(/\/+$/, "").toLowerCase();
    const title = plain(m[4] ?? "");
    const named = title && !/^https?:\/\//i.test(title) ? title : "";
    const before = found.get(key);
    if (!before) found.set(key, { href, host, title: named || host });
    // Cited again with a better name than its site's.
    else if (named && before.title === before.host) before.title = named;
  }
  return [...found.values()];
}

/* ───────────────────────────── while it arrives ───────────────────────────── */

/** How answers appear. Only a display choice: the work takes the same time and costs the same. */
export const TEXT_SPEEDS = ["calm", "normal", "fast", "instant"] as const;
export type TextSpeed = (typeof TEXT_SPEEDS)[number];

export const SPEED_WORDS: Record<TextSpeed, { label: string; note: string }> = {
  calm: { label: "Calm", note: "Half speed" },
  normal: { label: "Normal", note: "" },
  fast: { label: "Fast", note: "Over twice as fast" },
  instant: { label: "Instant", note: "All at once" },
};

export const isTextSpeed = (v: unknown): v is TextSpeed => TEXT_SPEEDS.includes(v as TextSpeed);

/** Characters a second, and the longest text may trail behind what has arrived, in seconds. */
const PACE: Record<Exclude<TextSpeed, "instant">, { rate: number; trail: number }> = {
  calm: { rate: 110, trail: 6 },
  normal: { rate: 220, trail: 1.5 },
  fast: { rate: 570, trail: 0.5 },
};

/** How much of the text shows after `ms` more. It speeds up when text arrives faster than its pace, so it never falls far behind. */
export function revealed(shown: number, total: number, ms: number, speed: TextSpeed): number {
  if (speed === "instant" || shown >= total) return total;
  const { rate, trail } = PACE[speed];
  return Math.min(total, shown + Math.max(1, (Math.max(rate, (total - shown) / trail) * ms) / 1000));
}

/**
 * The first `shown` characters as they can be drawn: whole words, never half of a link or a picture,
 * and with bold and code closed. Otherwise their marks would flash up as text.
 */
export function partOf(text: string, shown: number): string {
  if (shown >= text.length) return text;
  let end = Math.max(0, Math.floor(shown));
  // Back to the end of the last whole word. One very long word shows as it is.
  while (end > 0 && shown - end < 60 && !/\s/.test(text[end])) end--;
  let part = text.slice(0, end);
  const line = part.slice(part.lastIndexOf("\n") + 1);
  const link = /!?\[[^\]\n]*(?:\](?:\([^)\n]*)?)?$/.exec(line);
  if (link && link[0].length < 600) part = part.slice(0, part.length - link[0].length);
  const inCode = (part.match(/^\s*```/gm) ?? []).length % 2 === 1;
  if (inCode) return part;
  const last = part.slice(part.lastIndexOf("\n") + 1);
  if ((last.match(/`/g) ?? []).length % 2) return `${part.trimEnd()}\``;
  if ((last.match(/\*\*/g) ?? []).length % 2) return /\*\*\s*$/.test(last) ? part.replace(/\*\*\s*$/, "") : `${part.trimEnd()}**`;
  return part;
}

/** The first `max` characters, but never half an emoji at the end, which would be saved as "�". */
export const cutText = (text: string, max: number): string => (text.length > max ? text.slice(0, max).replace(/[\ud800-\udbff]$/, "") : text);
