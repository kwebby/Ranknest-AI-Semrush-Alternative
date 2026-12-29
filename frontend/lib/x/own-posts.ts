/**
 * Reading someone's own X posts from what they paste or upload, for when nothing can look the account up:
 * - Pasted text, or a .txt or .md file: one post per blank line, or per line of "---" when posts have blank
 *   lines of their own.
 * - A .csv, such as the one X Analytics exports. Columns are found by their names.
 * - tweets.js from the archive X sends its users.
 *
 * It runs in the browser, because an archive can be hundreds of MB and only the newest posts are kept.
 * Client-safe and pure. What isn't known stays null: see XPost.
 */

import { parseCsv } from "@/lib/csv";
import { isRepostText, offPlatformLinks, type XPost } from "./shapes";

/** Kept from one paste or file. The newest win. */
export const MAX_OWN_POSTS = 500;
/** X's longest post is 25,000 characters. */
const MAX_POST_CHARS = 25_000;

export interface OwnPost {
  text: string;
  /** An ISO time, or "YYYY-MM-DD" when only the day is known. Null without a date. */
  at: string | null;
  /** X's own number for the post, when the file has it. */
  id: string | null;
  isReply: boolean;
  mediaKind: XPost["mediaKind"];
  extLinks: string[];
  likes: number | null;
  reposts: number | null;
  replies: number | null;
  quotes: number | null;
  views: number | null;
  bookmarks: number | null;
}

export interface OwnPosts {
  posts: OwnPost[];
  /** Reposts are someone else's words, so they're left out. */
  reposts: number;
  /** Older ones, over MAX_OWN_POSTS. */
  over: number;
  /** Why there's nothing to add, in words. */
  problem: string | null;
}

const none: Omit<OwnPost, "text"> = {
  at: null, id: null, isReply: false, mediaKind: "text", extLinks: [],
  likes: null, reposts: null, replies: null, quotes: null, views: null, bookmarks: null,
};

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const two = (n: number): string => String(n).padStart(2, "0");
const day = (y: number, m: number, d: number): string | null =>
  m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 2006 && y <= 2100 ? `${y}-${two(m)}-${two(d)}` : null;

/** A date as X writes it, in Analytics or in an archive. A day without a time stays a day. */
export function readDate(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  const only = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (only) return day(Number(only[1]), Number(only[2]), Number(only[3]));
  // "Tue, Oct 8, 2024"
  const words = /^(?:[a-z]{3,9},?\s+)?([a-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/i.exec(s);
  if (words) return day(Number(words[3]), MONTHS.indexOf(words[1].slice(0, 3).toLowerCase()) + 1, Number(words[2]));
  // "8 Oct 2024"
  const dayFirst = /^(\d{1,2})\s+([a-z]{3,9})\.?,?\s+(\d{4})$/i.exec(s);
  if (dayFirst) return day(Number(dayFirst[3]), MONTHS.indexOf(dayFirst[2].slice(0, 3).toLowerCase()) + 1, Number(dayFirst[1]));
  // Anything else needs a time. 10/8/2024 alone could be either month, so it isn't guessed.
  if (!/\d:\d\d/.test(s)) return null;
  // "2024-10-08 14:22 +0000" isn't a form every browser reads.
  const at = new Date(s.replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d(?::\d\d)?) ?([+-]\d\d):?(\d\d)$/, "$1T$2$3:$4"));
  return Number.isFinite(at.getTime()) && at.getUTCFullYear() >= 2006 ? at.toISOString() : null;
}

/** "1,204" and "1204" are the same count. Anything else isn't one. */
function readCount(raw: unknown): number | null {
  const s = String(raw ?? "").trim().replace(/,/g, "");
  return /^\d{1,12}(\.0+)?$/.test(s) ? Number(s) : null;
}

const unescape = (s: string): string => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const tidy = (s: string): string => s.replace(/\r\n?/g, "\n").trim().slice(0, MAX_POST_CHARS);
const idIn = (s: string | undefined): string | null => /(?:^|\/status(?:es)?\/)(\d{5,25})(?:$|[/?#])/.exec((s ?? "").trim())?.[1] ?? null;

function readText(text: string): OwnPost[] {
  const src = text.replace(/\r\n?/g, "\n");
  const parts = /^\s*-{3,}\s*$/m.test(src) ? src.split(/^\s*-{3,}\s*$/m) : src.split(/\n[ \t]*\n+/);
  return parts.map(tidy).filter(Boolean).map((t) => ({ ...none, text: t }));
}

/** Column names, as X Analytics has written them over the years. Lower case. */
const COLUMNS = {
  text: ["post text", "tweet text", "text", "post", "tweet", "content", "full_text"],
  at: ["date", "time", "created at", "created_at", "posted at", "timestamp"],
  id: ["post id", "tweet id", "id", "post link", "tweet permalink", "permalink", "url", "link"],
  likes: ["likes", "like count", "favorites"],
  reposts: ["reposts", "retweets"],
  replies: ["replies"],
  quotes: ["quotes", "quote posts"],
  views: ["impressions", "views"],
  bookmarks: ["bookmarks"],
} as const;

function readTable(text: string): { posts: OwnPost[]; problem: string | null } {
  const { headers, rows } = parseCsv(text);
  const names = headers.map((h) => h.trim().toLowerCase());
  const column = (key: keyof typeof COLUMNS): number => COLUMNS[key].map((n) => names.indexOf(n)).find((i) => i >= 0) ?? -1;
  const at = Object.fromEntries(Object.keys(COLUMNS).map((k) => [k, column(k as keyof typeof COLUMNS)])) as Record<keyof typeof COLUMNS, number>;
  if (at.text < 0) return { posts: [], problem: "This CSV has no column with the posts. Name it “Post text”, or use the file X Analytics exports." };
  const cell = (row: string[], key: keyof typeof COLUMNS): string | undefined => (at[key] < 0 ? undefined : row[at[key]]);
  return {
    problem: null,
    posts: rows.map((row) => {
      const words = tidy(cell(row, "text") ?? "");
      return {
        ...none, text: words, at: readDate(cell(row, "at")), id: idIn(cell(row, "id")),
        likes: readCount(cell(row, "likes")), reposts: readCount(cell(row, "reposts")), replies: readCount(cell(row, "replies")),
        quotes: readCount(cell(row, "quotes")), views: readCount(cell(row, "views")), bookmarks: readCount(cell(row, "bookmarks")),
      };
    }).filter((p) => p.text),
  };
}

interface ArchiveTweet {
  id_str?: string; id?: string; full_text?: string; text?: string; created_at?: string;
  favorite_count?: string | number; retweet_count?: string | number; in_reply_to_status_id_str?: string;
  entities?: { urls?: { url?: string; expanded_url?: string }[]; media?: { url?: string }[] };
  extended_entities?: { media?: { type?: string }[] };
}

function readArchive(text: string): { posts: OwnPost[]; problem: string | null } {
  let list: unknown;
  try {
    list = JSON.parse(text.slice(text.indexOf("[")).trim().replace(/;$/, ""));
  } catch {
    list = null;
  }
  if (!Array.isArray(list)) return { posts: [], problem: "This file couldn’t be read. In X’s archive, use data/tweets.js." };
  const posts = list.flatMap((item: { tweet?: ArchiveTweet } & ArchiveTweet): OwnPost[] => {
    const t = item?.tweet ?? item;
    let words = t?.full_text ?? t?.text;
    if (typeof words !== "string") return [];
    const urls = (t.entities?.urls ?? []).filter((u) => u.url && u.expanded_url);
    for (const u of urls) words = words.split(u.url!).join(u.expanded_url!);
    // X adds a link to its own photos and videos at the end.
    for (const m of t.entities?.media ?? []) if (m.url) words = words.split(m.url).join("");
    const media = t.extended_entities?.media ?? [];
    const kind = media[0]?.type;
    return [{
      ...none, text: tidy(unescape(words)), at: readDate(t.created_at), id: idIn(t.id_str ?? t.id),
      isReply: !!t.in_reply_to_status_id_str, extLinks: offPlatformLinks(urls.map((u) => u.expanded_url)),
      mediaKind: !kind ? "text" : kind === "video" ? "video" : kind === "animated_gif" ? "gif" : media.length > 1 ? "carousel" : "image",
      likes: readCount(t.favorite_count), reposts: readCount(t.retweet_count),
    }];
  }).filter((p) => p.text);
  return { posts, problem: null };
}

/** `name` is the file's, when it is one. The newest posts come first when they have dates. */
export function readOwnPosts(text: string, name = ""): OwnPosts {
  const src = text.replace(/^\uFEFF/, "");
  const archive = /^\s*window\.YTD\.tweets?\.part\d+\s*=/.test(src) || /\.js(on)?$/i.test(name);
  const { posts: all, problem } = archive ? readArchive(src) : /\.csv$/i.test(name) ? readTable(src) : { posts: readText(src), problem: null };

  const seen = new Set<string>();
  const own = all.filter((p) => !isRepostText(p.text));
  const posts = own.filter((p) => {
    const key = p.id ?? `${p.at ?? ""} ${p.text}`;
    return !seen.has(key) && !!seen.add(key);
  });
  if (posts.some((p) => p.at)) posts.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  return {
    posts: posts.slice(0, MAX_OWN_POSTS),
    reposts: all.length - own.length,
    over: Math.max(0, posts.length - MAX_OWN_POSTS),
    problem: problem ?? (posts.length ? null : all.length ? "There are only reposts here, and those are someone else’s words." : "There are no posts here."),
  };
}

/** A file's posts and pasted ones together. One that's in both is kept once. */
export function joinOwnPosts(a: OwnPosts, b: OwnPosts): OwnPosts {
  const words = new Set(a.posts.map((p) => p.text));
  const posts = [...a.posts, ...b.posts.filter((p) => !words.has(p.text))];
  return {
    posts: posts.slice(0, MAX_OWN_POSTS), reposts: a.reposts + b.reposts, over: a.over + b.over + Math.max(0, posts.length - MAX_OWN_POSTS),
    problem: posts.length ? null : (a.problem ?? b.problem),
  };
}

/** What POST /api/x/samples takes. Posts without a date are samples of the voice, and nothing else. */
export function ownPostsBody(posts: readonly OwnPost[]): { texts: string[]; posts?: OwnPost[] } {
  const dated = posts.filter((p) => p.at);
  return { texts: posts.filter((p) => !p.at).map((p) => p.text), ...(dated.length ? { posts: dated } : {}) };
}

const plural = (n: number, one: string): string => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

/** What was found, and what's missing from it, in one or two sentences. */
export function describeOwnPosts({ posts, reposts, over }: OwnPosts): string {
  if (!posts.length) return "";
  const has = (key: "at" | "likes" | "views"): number => posts.filter((p) => p[key] !== null).length;
  const missing = [!has("at") && "dates", !has("likes") && "likes", !has("views") && "views"].filter(Boolean) as string[];
  const list = missing.length > 1 ? `${missing.slice(0, -1).join(", ")} or ${missing.at(-1)}` : missing[0];
  return [
    `${plural(posts.length, "post")}${over ? `, the newest of ${(posts.length + over).toLocaleString("en-US")}` : ""}.`,
    reposts ? `${plural(reposts, "repost")} left out.` : "",
    list ? `There are no ${list} here${missing.includes("dates") ? ", so they teach the voice but aren’t on the calendar" : ""}.` : "",
  ].filter(Boolean).join(" ");
}
