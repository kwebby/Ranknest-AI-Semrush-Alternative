import type { KeywordRow } from "@/lib/keywords/types";

/** The maths behind Keyword Research's two extra views, with no React, so it can be tested. */

/* -------------------------------------------------------------- easy wins */

/** An easy win is at most this hard, and searched at least this often each month. */
export const WIN_KD = 30;
export const WIN_VOLUME = 1000;

export const isWin = (difficulty: number | null, volume: number): boolean => difficulty !== null && difficulty <= WIN_KD && volume >= WIN_VOLUME;

/* ----------------------------------------------------------------- topics */

export interface Topic {
  /** The word its keywords add, "" for the seed itself, or "other". */
  key: string;
  label: string;
  rows: KeywordRow[];
  volume: number;
}

export const SEED_TOPIC = "";
/** Not a word, so it can't be mistaken for one. */
export const OTHER_TOPIC = "\u0000other";
const MOST = 8;

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * The first word a keyword adds to the seed: "best" in "best tent", "for" in "tent for rain", and ""
 * when it adds none. A plural counts as the same word, so "tents" adds nothing to "tent".
 */
export function addedWord(keyword: string, seedWords: ReadonlySet<string>): string {
  const inSeed = (word: string) => seedWords.has(word) || seedWords.has(`${word}s`) || (word.endsWith("s") && seedWords.has(word.slice(0, -1)));
  return wordsOf(keyword).find((word) => !inSeed(word)) ?? SEED_TOPIC;
}

/**
 * Keywords grouped by the first word they add to the seed, most searched first. The report has no
 * topics of its own, and this works in any language. Words that only one keyword adds, and any after
 * the biggest groups, go under "Other". Keywords with no volume have no size to draw, so they're left out.
 */
export function topicsOf(rows: readonly KeywordRow[], seed: string, volumeOf: (row: KeywordRow) => number): Topic[] {
  const seedWords = new Set(wordsOf(seed));
  const groups = new Map<string, KeywordRow[]>();
  for (const row of rows) {
    if (volumeOf(row) <= 0) continue;
    const key = addedWord(row.keyword, seedWords);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }

  const make = (key: string, label: string, found: KeywordRow[]): Topic => ({
    key,
    label,
    rows: [...found].sort((a, b) => volumeOf(b) - volumeOf(a) || (a.keyword < b.keyword ? -1 : 1)),
    volume: found.reduce((sum, row) => sum + volumeOf(row), 0),
  });
  const bySize = (a: Topic, b: Topic) => b.volume - a.volume || (a.key < b.key ? -1 : 1);

  const own = groups.get(SEED_TOPIC);
  groups.delete(SEED_TOPIC);
  const all = [...groups].map(([key, found]) => make(key, `“${key}”`, found)).sort(bySize);
  const room = MOST - (own ? 2 : 1);
  const shown = all.filter((t) => t.rows.length > 1).slice(0, room);
  const rest = all.filter((t) => !shown.includes(t)).flatMap((t) => t.rows);

  const out = [...(own ? [make(SEED_TOPIC, "Seed keyword", own)] : []), ...shown].sort(bySize);
  // "Other" is last, however big it is.
  if (rest.length) out.push(make(OTHER_TOPIC, "Other", rest));
  return out;
}

/** Which topic a keyword is in, for filtering the table. */
export function topicKeyOf(row: KeywordRow, topics: readonly Topic[]): string | null {
  return topics.find((t) => t.rows.includes(row))?.key ?? null;
}

/** A keyword without its seed, for a small tile: "for rain" from "tent for rain". */
export function shortName(keyword: string, seed: string): string {
  const at = seed ? keyword.toLowerCase().indexOf(seed.toLowerCase()) : -1;
  if (at < 0) return keyword;
  const before = keyword.slice(0, at).trim();
  const after = keyword.slice(at + seed.length).trim();
  if (!before && !after) return keyword;
  return before && after ? `${before} … ${after}` : before || after;
}

/** The heatmap step for a difficulty: 4 is the easiest, and 0 the hardest. Null when it's unknown. */
export function easeLevel(difficulty: number | null): 0 | 1 | 2 | 3 | 4 | null {
  if (difficulty === null) return null;
  return difficulty < 15 ? 4 : difficulty < 30 ? 3 : difficulty < 45 ? 2 : difficulty < 60 ? 1 : 0;
}
