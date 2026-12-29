/**
 * Small helpers AI Flow's parts share. In a file of their own so that Planner, which opens the
 * full-screen editor, doesn't also load the canvas's chat and cards.
 */

/**
 * A content format's type in words: "blog" is "Blog". Every "social_…" type is just "Social", because
 * the format's name and logo already say which platform.
 */
export const formatKind = (type: string): string => {
  const words = /^social[_-]/i.test(type ?? "") ? "social" : (type ?? "").replace(/[_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** The colour of a score's ring. The number in it says the same. */
export const scoreTone = (v: number): string => (v >= 75 ? "var(--acc)" : v >= 50 ? "var(--mid)" : "var(--bad)");

/** An address an AI or a web page gave, as a link only when it's an ordinary web page. */
export const webLink = (url: string | null | undefined): string | undefined =>
  url && /^https?:\/\//i.test(url.trim()) ? url.trim() : undefined;

/** A web address without "https://", "www." or a slash at the end. */
export const shortUrl = (url: string): string => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");

/** "1 source", "10 sources". */
export const many = (n: number, word: string, words = `${word}s`): string => `${n.toLocaleString()} ${n === 1 ? word : words}`;
