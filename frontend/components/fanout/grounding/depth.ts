import type { Comparison, PageRead } from "@/lib/geo/grounding/compare";

/** How soon each compared page answers the keyword. Pure, so it's tested (__tests__/depth.test.ts). */

export interface ComparedPage extends PageRead {
  /** Its place in the comparison. */
  i: number;
  /** "Page 1" is the first cited page. 0 is yours. */
  n: number;
}

export function numberPages(pages: Comparison["pages"]): ComparedPage[] {
  let n = 0;
  return pages.map((p, i) => ({ ...p, i, n: p.ours ? 0 : (n += 1) }));
}

export const pageLabel = (p: Pick<ComparedPage, "ours" | "n">): string => (p.ours ? "Yours" : `Page ${p.n}`);

export interface Depth {
  page: ComparedPage;
  words: number;
  /** Words before the first passage that answers the keyword. Null when none does. */
  at: number | null;
  /** Shares of the longest page, so every page is on one scale. */
  length: number;
  mark: number | null;
}

export function depthsOf(pages: readonly ComparedPage[]): Depth[] {
  const read = pages.filter((p) => p.ok && p.facts);
  const longest = Math.max(1, ...read.map((p) => p.facts!.words));
  return read.map((page) => {
    const { words, answerAt } = page.facts!;
    return { page, words, at: answerAt, length: words / longest, mark: answerAt === null ? null : Math.min(words, answerAt) / longest };
  });
}

const num = (n: number): string => n.toLocaleString("en-US");
export const wordsText = (n: number): string => `${num(n)} ${n === 1 ? "word" : "words"}`;

/** "Answers after 45 of 1,880 words", or that it starts with its answer, or never answers. */
export const depthText = (d: Pick<Depth, "words" | "at">): string =>
  d.at === null ? `Never answers directly, ${wordsText(d.words)}` : d.at === 0 ? `Starts with its answer, ${wordsText(d.words)}` : `Answers after ${num(d.at)} of ${wordsText(d.words)}`;

/** What the chart shows, in words. It only says what was measured. */
export function depthTitle(depths: readonly Depth[]): string {
  const mine = depths.find((d) => d.page.ours);
  const cited = depths.filter((d) => !d.page.ours);
  if (!cited.length) return "None of the cited pages could be read";
  const answers = cited.flatMap((d) => (d.at === null ? [] : [d.at]));
  const slowest = Math.max(0, ...answers);
  const one = cited.length === 1;
  const within = slowest ? `within ${wordsText(slowest)}` : "";
  const theirs =
    !answers.length ? `${one ? "The cited page never answers" : "No cited page answers"} directly`
    : answers.length < cited.length ? `${answers.length} of the ${cited.length} cited pages ${answers.length === 1 ? "answers" : "answer"} directly, ${within || "at the start"}`
    : within ? `${one ? "The cited page answers" : "The cited pages answer"} ${within}`
    : `${one ? "The cited page starts with its answer" : "Every cited page starts with its answer"}`;
  if (!mine) return theirs;
  return `${mine.at === null ? "Your page never answers directly" : mine.at === 0 ? "Your page starts with its answer" : `Your answer starts ${wordsText(mine.at)} in`}. ${theirs}.`;
}
