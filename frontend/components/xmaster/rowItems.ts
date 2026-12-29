/**
 * Row-action items (Add to notes, Copy, Ask AI) for X Master's lists: posts, drafts, ideas,
 * trackers, templates, accounts and indexed sources.
 *
 * One builder per kind of row, so a draft reads the same in Saved as in the calendar popup, and
 * the "whose words are these" call (`thirdParty`, see components/actions/rowActions.ts) is made
 * in one place: other accounts' posts and material pulled into the index are somebody else's;
 * the user's drafts, ideas, trackers, templates and own posts are theirs.
 *
 * Dates are absolute rather than "3h ago": a note or a pasted snippet outlives the moment it was
 * made, and a relative time is wrong by the next morning.
 */

import type { RowActionItem } from "@/components/actions/actionItems";
import type { IndexationItem, XDraft, XIdea, XTemplate, XTracker } from "@/lib/x/types";

/** A post's first non-empty line, as a headline. */
export function headline(text: string, max = 100): string {
  const line = text.split("\n").map((s) => s.trim()).find(Boolean) ?? "";
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

const when = (iso: string | null | undefined): string | null => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};

const https = (url: string | null | undefined): string | null => (url && /^https:\/\//i.test(url) ? url : null);

const bare = (handle: string) => handle.trim().replace(/^@/, "");

const xProfileUrl = (handle: string) => `https://x.com/${encodeURIComponent(bare(handle))}`;

/* ------------------------------------------------------------------ posts */

export interface PostRow {
  handle: string;
  text: string;
  url?: string | null;
  createdAt: string;
  /** Null when it isn't known, as with a pasted post. */
  likeCount: number | null;
  retweetCount: number | null;
  replyCount: number | null;
  viewCount: number | null;
}

/** A post on X. `own` when it is the profile's own account, which makes it the user's words. */
export function postItem(p: PostRow, own: boolean): RowActionItem {
  return {
    source: "X post",
    title: headline(p.text) || `Post by @${bare(p.handle)}`,
    fields: [
      ["Author", `@${bare(p.handle)}`],
      ["Posted", when(p.createdAt)],
      ["Replies", p.replyCount],
      ["Reposts", p.retweetCount],
      ["Likes", p.likeCount],
      ["Views", p.viewCount],
    ],
    url: https(p.url),
    text: p.text,
    thirdParty: !own,
  };
}

/* ------------------------------------------------------------------ drafts and ideas */

export const draftText = (d: XDraft): string => d.tweets.map((t) => t.text).filter(Boolean).join("\n\n");

export function draftItem(d: XDraft): RowActionItem {
  const text = draftText(d);
  return {
    source: "X draft",
    title: d.title || headline(text) || "Untitled draft",
    fields: [
      ["Kind", d.kind],
      ["Status", d.status === "posted" ? "published" : d.status],
      ["Planned for", d.status === "posted" ? null : when(d.scheduledAt)],
      ["Published", d.status === "posted" ? when(d.postedAt ?? d.scheduledAt) : null],
      ["Posts", d.tweets.length > 1 ? d.tweets.length : null],
    ],
    text,
    thirdParty: false,
  };
}

/** `text` is what the card shows right now (the Ideas board edits in place). */
export function ideaItem(i: XIdea, text?: string): RowActionItem {
  const body = (text ?? i.body ?? "").trim();
  return {
    source: "X idea",
    title: i.title,
    fields: [
      ["Angle", i.angle],
      ["Format", i.shape ?? "post"],
      ["Saved", i.saved ? "Yes" : null],
      ["Created", when(i.createdAt)],
    ],
    text: body && body !== i.title.trim() ? body : null,
    thirdParty: false,
  };
}

/* ------------------------------------------------------------------ trackers and templates */

export function trackerItem(t: XTracker, refresh: string): RowActionItem {
  const profile = t.kind === "profile";
  return {
    source: "X tracker",
    title: profile ? `@${bare(t.target)}` : t.target,
    fields: [
      ["Kind", t.kind],
      ["Refresh", refresh],
      ["Last run", when(t.lastRunAt) ?? "never"],
    ],
    url: profile ? xProfileUrl(t.target) : `https://x.com/search?q=${encodeURIComponent(t.target)}`,
    thirdParty: false,
  };
}

const lift = (n: number | null) => (n == null ? null : `${n > 0 ? "+" : ""}${n.toFixed(0)}%`);

export function templateItem(t: XTemplate): RowActionItem {
  return {
    source: "X template",
    title: t.name,
    fields: [
      ["Evidence", t.significant ? "FDR-backed" : "directional"],
      ["Reach", lift(t.reachLift)],
      ["Saves", lift(t.savesLift)],
      ["Sample size", t.sampleN],
      ["Best as", t.bestFormat],
    ],
    text: [t.description, t.skeleton].filter(Boolean).join("\n\n"),
    thirdParty: false,
  };
}

/* ------------------------------------------------------------------ the index */

/** A tracked account on the Index page: facts about it, none of its words. */
export function accountItem(a: IndexationItem): RowActionItem {
  return {
    source: "X account",
    title: a.label,
    fields: [
      ["Account", a.detail],
      ["Posts", a.count || null],
      ["Indexed", a.indexed ? "Yes" : "No"],
    ],
    url: xProfileUrl(a.label),
    thirdParty: false,
  };
}

export interface SourceRow {
  kind: string;
  label: string | null;
  sourceUrl: string | null;
  status: string;
  error?: string | null;
  createdAt: string;
}

/**
 * Something the user added to the index. Its contents are usually somebody else's (a page, a
 * PDF, a transcript) and the row cannot tell which ones are not, so it is always third party.
 */
export function sourceItem(a: SourceRow, used: boolean): RowActionItem {
  return {
    source: "X Master source",
    title: a.label || a.kind,
    fields: [
      ["Kind", a.kind],
      ["Status", used ? `${a.status}, used` : a.status],
      ["Added", when(a.createdAt)],
      ["Error", a.error],
    ],
    url: https(a.sourceUrl),
    thirdParty: true,
  };
}

export interface BrainRow {
  url: string;
  title: string | null;
  sourceKind: string;
  chunkCount: number;
  wordCount: number;
  fetchedAt: string;
  usedAt: string | null;
  useCount: number;
  derivation?: Record<string, unknown> | null;
}

/**
 * A row of "In the brain". The user's own material is recognisable by where it came from: a
 * published draft, a voice sample, their chat turns, or a post by the profile's own account.
 * Everything else — other accounts' posts, pages, uploads — is treated as somebody else's.
 */
export function brainItem(r: BrainRow, ownerHandle: string): RowActionItem {
  const tweetId = r.sourceKind === "tweet" ? /^x:tweet\/(\d+)$/.exec(r.url)?.[1] ?? null : null;
  const author = typeof r.derivation?.handle === "string" ? bare(r.derivation.handle) : null;
  const own =
    r.sourceKind === "generated" ||
    /^x:(sample|chat)\//.test(r.url) ||
    (r.sourceKind === "tweet" && !!author && author.toLowerCase() === bare(ownerHandle).toLowerCase());
  return {
    source: r.sourceKind === "tweet" ? "X post" : "X Master source",
    title: r.title || r.url,
    fields: [
      ["Author", author ? `@${author}` : null],
      ["Kind", r.sourceKind],
      ["Chunks", r.chunkCount],
      ["Words", r.wordCount],
      ["Indexed", when(r.fetchedAt)],
      ["Used", r.usedAt ? `${when(r.usedAt)}${r.useCount > 1 ? ` (${r.useCount}×)` : ""}` : "not yet"],
    ],
    url: tweetId ? `https://x.com/${author ? encodeURIComponent(author) : "i"}/status/${tweetId}` : https(r.url),
    thirdParty: !own,
  };
}
