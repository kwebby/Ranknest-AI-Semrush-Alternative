/**
 * X's own API (v2), read only: a profile by its name, an account's posts, a search of the last 7 days, and
 * what's trending. It's on once X_BEARER_TOKEN is set. That token belongs to an app, not to a person, so it
 * can't post, like, follow, or read anything private, and nothing here asks for more.
 *
 * X charges for what it sends, so each request asks for exactly the posts that will be shown, without
 * reposts, and for no quoted or replied-to posts (each one would cost like a post).
 *
 * X has given several things new names: posts were "tweets", and reposts "retweets". Requests use the new
 * ones. Answers are read with either.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { envValue } from "@/lib/env-file";
import type { TrendItem } from "@/lib/trends/types";
import { XNotConfiguredError, XOutOfCreditError, type XDataProvider, type XSearch } from "../data-provider";
import { bareHandle, isRepostText, isXId, offPlatformLinks, roundUsd, tierFor, X_HANDLE_RE, XReadError, type XPost, type XTrend, type XUser } from "../shapes";
import { X_API_READING } from "./x-api-prices";

const { prices: USD, pages: PAGES } = X_API_READING;

export const X_TOKEN_ENV = "X_BEARER_TOKEN";
const X_API = "https://api.x.com";
/** For tests only. Nothing but this computer itself is accepted, so no setting can send the token elsewhere. */
export const X_API_TEST_ENV = "RANKNEST_X_API_TEST_URL";
const TIMEOUT_MS = 30_000;
const MAX_QUERY = 512;

/* ------------------------------------------------------------------ asking */

function baseUrl(): string {
  const test = process.env[X_API_TEST_ENV]?.trim();
  if (!test) return X_API;
  const url = URL.canParse(test) ? new URL(test) : null;
  if (url?.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(url.hostname) || url.username || url.password) {
    throw new XNotConfiguredError(`${X_API_TEST_ENV} can only be an address on this computer, such as http://127.0.0.1:9000. Nothing was sent.`);
  }
  return url.origin;
}

async function bearer(): Promise<string> {
  const token = (await envValue(X_TOKEN_ENV))?.trim().replace(/^Bearer\s+/i, "") ?? "";
  if (!token) throw new XNotConfiguredError();
  // Checked here, because the error a browser-style request gives for a bad header repeats the header.
  if (!/^[\x21-\x7e]+$/.test(token)) throw new XReadError("refused", "The X API token has a space or another character a token can't have. Copy it again from X's developer console.");
  return token;
}

type Call = "profiles" | "posts" | "searches" | "trends";
const WHAT: Record<Call, string> = { profiles: "look up accounts", posts: "read accounts' posts", searches: "search", trends: "read what's trending" };

const g = globalThis as typeof globalThis & { __rnXApiWaits?: Map<string, number> };
/** When each kind of request can be made again, after X said it was asked too often. */
const waits = (): Map<string, number> => (g.__rnXApiWaits ??= new Map());

function tooOften(call: Call, until: number): XReadError {
  const minutes = Math.max(1, Math.ceil((until - Date.now()) / 60_000));
  return new XReadError("wait", `X limits how often an app can ${WHAT[call]}. Try again in ${minutes === 1 ? "a minute" : `${minutes} minutes`}. Nothing was charged.`);
}

/** X says when in one of two headers: a time (in seconds), or how many seconds from now. */
function waitUntil(headers: Headers): number {
  const reset = Number(headers.get("x-rate-limit-reset")) * 1000;
  const after = Number(headers.get("retry-after")) * 1000;
  const until = reset > Date.now() ? reset : after > 0 ? Date.now() + after : Date.now() + 60_000;
  // Never longer than X's longest limit, whatever a header says.
  return Math.min(until, Date.now() + 86_400_000);
}

interface Problem {
  type?: string;
  title?: string;
  detail?: string;
  message?: string;
  reason?: string;
}
const GONE: ReadonlySet<string> = new Set(["resource-not-found", "user-suspended", "user-deactivated", "not-authorized-for-resource"]);
/** The last part of a problem's address, such as "usage-capped". */
const kindOf = (p: Problem | undefined): string => (p?.type ?? "").split("/").pop() ?? "";

async function ask<T extends { data?: unknown; errors?: Problem[] }>(call: Call, path: string, params: Record<string, string | undefined>): Promise<T> {
  const token = await bearer();
  const url = new URL(baseUrl() + path);
  for (const [name, value] of Object.entries(params)) if (value) url.searchParams.set(name, value);
  const limit = `${call} ${createHash("sha256").update(token).digest("hex")}`;
  const until = waits().get(limit) ?? 0;
  if (until > Date.now()) throw tooOften(call, until);
  const res = await fetch(url, {
    headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    // The token goes to X and nowhere else, so a redirect isn't followed.
    redirect: "manual",
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.ok) {
    // It was sent, and charged for, so this isn't a plain failure (lib/x/paid mayHaveCharged).
    return (await res.json().catch(() => {
      throw new TypeError("X's answer was cut off.");
    })) as T;
  }
  const said = (await res.json().catch(() => ({}))) as Problem & { errors?: Problem[] };
  // About an account that can't be shown, X may also use an error code. The caller says why in words.
  if ((call === "profiles" || call === "posts") && (res.status === 404 || GONE.has(kindOf(said)))) return { errors: said.errors?.length ? said.errors : [said] } as T;
  throw failure(call, limit, res, said, token);
}

function failure(call: Call, limit: string, res: Response, said: Problem & { errors?: Problem[] }, token: string): Error {
  const problem = said.type || said.detail ? said : (said.errors?.[0] ?? said);
  const kind = kindOf(problem);
  if (res.status === 402 || kind === "credits-depleted") return new XOutOfCreditError("Your X API account is out of credit. Nothing was charged. You can add some in X's developer console.");
  if (kind === "usage-capped" || kind === "spend-cap-reached") {
    return new XOutOfCreditError("Your X API account has reached its spending or usage limit. Nothing was charged. You can change the limit in X's developer console.");
  }
  if (res.status === 429) {
    const until = waitUntil(res.headers);
    waits().set(limit, until);
    return tooOften(call, until);
  }
  if (res.status === 401) return new XReadError("refused", "X didn't accept the API token. Check it in Settings → API keys. Nothing was charged.");
  if (res.status === 403) {
    return new XReadError("refused", kind === "client-forbidden"
      ? "X says this token's app can't use the API. Check in X's developer console that the app is in a project with credit. Nothing was charged."
      : "X didn't allow this request. Nothing was charged.");
  }
  if (res.status === 400) {
    const detail = (said.errors?.[0]?.message ?? problem.detail ?? "").replaceAll(token, "…").replace(/\s+/g, " ").trim().slice(0, 200).replace(/[.\s]*$/, "");
    return new XReadError("refused", `X couldn't read this request${detail ? `: ${detail}` : ""}. Nothing was charged.`);
  }
  return new Error(res.status >= 500 ? `X is having a problem (error ${res.status}). Nothing was charged. Try again later.` : `X answered with error ${res.status}. Nothing was charged.`);
}

/** X answers "not found" and "suspended" with a normal answer that has no data in it. */
function whyNothing(handle: string, errors: Problem[] | undefined): string {
  const kind = kindOf(errors?.[0]);
  const text = `${errors?.[0]?.title ?? ""} ${errors?.[0]?.detail ?? ""}`;
  if (kind === "user-suspended" || /suspended/i.test(text)) return `@${handle} is suspended on X.`;
  if (kind === "user-deactivated" || /deactivated/i.test(text)) return `@${handle} has been closed on X.`;
  if (kind === "not-authorized-for-resource") return `@${handle} is protected on X, so its posts can't be read.`;
  return `X has no account named @${handle}.`;
}

/* ------------------------------------------------------------------ reading X's answers */

interface ApiUser {
  id: string;
  username?: string;
  name?: string;
  description?: string;
  profile_image_url?: string;
  protected?: boolean;
  verified?: boolean;
  public_metrics?: { followers_count?: number; following_count?: number; post_count?: number; tweet_count?: number };
}

interface ApiText {
  text?: string;
  entities?: { urls?: { expanded_url?: string; unwound_url?: string }[] };
}

interface ApiPost extends ApiText {
  id: string;
  created_at?: string;
  author_id?: string;
  conversation_id?: string;
  lang?: string;
  source?: string;
  attachments?: { media_keys?: string[] };
  /** The whole text of a long post. `text` then has only its start. */
  note_post?: ApiText;
  note_tweet?: ApiText;
  public_metrics?: {
    like_count?: number; reply_count?: number; quote_count?: number; bookmark_count?: number; impression_count?: number;
    repost_count?: number; retweet_count?: number;
  };
  referenced_posts?: { type?: string; id?: string }[];
  referenced_tweets?: { type?: string; id?: string }[];
}

interface ApiMedia {
  media_key: string;
  type?: string;
  url?: string;
  preview_image_url?: string;
}

interface ApiPage {
  data?: ApiPost[];
  includes?: { users?: ApiUser[]; media?: ApiMedia[] };
  meta?: { next_token?: string };
  errors?: Problem[];
}

/** X sends these three characters of a post's text as HTML. Shown as they are, they'd change the text. */
const plain = (text: string): string => text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

const toUser = (u: ApiUser, handle: string): XUser => {
  const m = u.public_metrics ?? {};
  const followers = m.followers_count ?? 0;
  return {
    id: String(u.id), handle: u.username ?? handle, displayName: u.name ?? null, avatarUrl: u.profile_image_url ?? null, bio: u.description ? plain(u.description) : null,
    followers, following: m.following_count ?? 0, statuses: m.post_count ?? m.tweet_count ?? 0, isVerified: !!u.verified, tier: tierFor(followers),
  };
};

const pictures = (p: ApiPost, media: ApiMedia[] = []): ApiMedia[] =>
  (p.attachments?.media_keys ?? []).map((key) => media.find((m) => m.media_key === key)).filter((m): m is ApiMedia => !!m);

const urlsOf = (media: ApiMedia[]): string[] => media.map((m) => m.url ?? m.preview_image_url).filter((u): u is string => !!u && u.startsWith("https://"));

function toPost(p: ApiPost, author: Pick<XUser, "id" | "handle" | "followers">, media: ApiMedia[] | undefined): XPost {
  const long = p.note_post ?? p.note_tweet;
  const text = plain(long?.text ?? p.text ?? "");
  const seen = pictures(p, media);
  const m = p.public_metrics ?? {};
  const about = p.referenced_posts ?? p.referenced_tweets ?? [];
  const repliedTo = about.find((r) => r.type === "replied_to")?.id ?? null;
  const kind = seen[0]?.type;
  const links = [...(long?.entities?.urls ?? []), ...(p.entities?.urls ?? [])].map((u) => u.unwound_url ?? u.expanded_url);
  return {
    id: String(p.id), handle: author.handle, authorId: author.id, authorFollowers: author.followers, tier: tierFor(author.followers),
    conversationId: p.conversation_id ?? null, inReplyToId: repliedTo,
    isReply: !!repliedTo || (!!p.conversation_id && p.conversation_id !== p.id),
    isRetweet: about.some((r) => r.type === "retweeted" || r.type === "reposted") || isRepostText(text),
    text, lang: p.lang ?? null, sourceApp: p.source ?? null, url: `https://x.com/${author.handle}/status/${p.id}`,
    createdAt: p.created_at ?? new Date().toISOString(), hourUtc: p.created_at ? new Date(p.created_at).getUTCHours() : null,
    likeCount: m.like_count ?? null, retweetCount: m.repost_count ?? m.retweet_count ?? null, replyCount: m.reply_count ?? null,
    quoteCount: m.quote_count ?? null, viewCount: m.impression_count ?? null, bookmarkCount: m.bookmark_count ?? null,
    mediaKind: kind === "video" ? "video" : kind === "animated_gif" ? "gif" : seen.length > 1 ? "carousel" : seen.length ? "image" : "text",
    media: urlsOf(seen), extLinks: [...new Set(offPlatformLinks(links))],
  };
}

function toItem(p: ApiPost, users: ApiUser[] | undefined, media: ApiMedia[] | undefined): TrendItem {
  const found = users?.find((u) => u.id === p.author_id);
  const author = found?.username ? toUser(found, found.username) : null;
  // x.com/i/status/… opens a post whose author isn't known.
  const post = toPost(p, { id: p.author_id ?? "", handle: author?.handle ?? "i", followers: author?.followers ?? 0 }, media);
  return {
    id: post.id, source: "x", title: post.text.replace(/\s+/g, " ").slice(0, 120), snippet: post.text, url: post.url, publishedAt: post.createdAt,
    ...(author ? { subtitle: `@${author.handle}`, authorName: author.displayName ?? author.handle, avatar: author.avatarUrl, verified: author.isVerified } : {}),
    ...(p.author_id ? { authorId: p.author_id } : {}),
    media: post.media,
    stats: {
      likes: post.likeCount ?? undefined, retweets: post.retweetCount ?? undefined, replies: post.replyCount ?? undefined,
      quotes: post.quoteCount ?? undefined, views: post.viewCount ?? undefined,
    },
  };
}

/* ------------------------------------------------------------------ search words */

const FILTERS: Record<string, string> = {
  replies: "is:reply", retweets: "is:retweet", nativeretweets: "is:retweet", quote: "is:quote", verified: "is:verified", blue_verified: "is:verified",
  media: "has:media", images: "has:images", twimg: "has:images", videos: "has:videos", native_video: "has:videos", links: "has:links",
};
const COUNTS: Record<string, string> = { min_faves: "min_likes", min_retweets: "min_reposts" };

/**
 * People's search words, in the API's own. Text in quotes is left alone. The words come first, in brackets if
 * they have an OR in them: the API would otherwise read "a OR b -is:reply" as "a, or b that isn't a reply".
 */
export function apiQuery(query: string): string {
  const words: string[] = [];
  const filters: string[] = [];
  for (const word of query.match(/-?\(|\)|-?"[^"]*"?|[^\s()"]+/g) ?? []) {
    const [, not, name, value] = /^(-?)([a-z_]+):(\S+)$/i.exec(word) ?? [];
    const filter = name?.toLowerCase() === "filter" ? FILTERS[value.toLowerCase()] : undefined;
    const count = name && /^\d+$/.test(value) ? COUNTS[name.toLowerCase()] : undefined;
    if (filter) filters.push(`${not}${filter}`);
    else if (count) filters.push(`${not}${count}:${value}`);
    else words.push(word);
  }
  const said = words.join(" ").replace(/\( /g, "(").replace(/ \)/g, ")");
  // Reposts are someone else's words again, and cost the same.
  if (!/(^|[\s(-])is:retweet\b/.test(said) && !filters.some((f) => f.endsWith("is:retweet"))) filters.push("-is:retweet");
  return [words.includes("OR") ? `(${said})` : said, ...new Set(filters)].filter(Boolean).join(" ");
}

/* ------------------------------------------------------------------ the provider */

const POST_FIELDS = "attachments,conversation_id,created_at,entities,id,lang,note_post,public_metrics,source,text";
const USER_FIELDS = "description,id,name,profile_image_url,protected,public_metrics,username,verified";
const MEDIA_FIELDS = "media_key,preview_image_url,type,url";
const between = (n: number, min: number, max: number): string => String(Math.min(Math.max(Math.round(n), min), max));

const compact = (n: number): string => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);

export const xApi: XDataProvider = {
  id: "x-api",
  label: "X's API",
  site: "https://console.x.com",
  envKeys: [X_TOKEN_ENV],
  ...X_API_READING,
  searchDays: 7,

  async getUser(name) {
    const handle = bareHandle(name);
    if (!X_HANDLE_RE.test(handle)) return { user: null, why: `"${handle.slice(0, 40)}" isn't an X handle.`, usd: 0 };
    const res = await ask<{ data?: ApiUser; errors?: Problem[] }>("profiles", `/2/users/by/username/${handle}`, { "user.fields": USER_FIELDS });
    if (!res.data) return { user: null, why: whyNothing(handle, res.errors), usd: 0 };
    // It was sent, so it was charged. But a protected account's posts are only for its followers.
    if (res.data.protected) return { user: null, why: `@${handle} is protected on X, so its posts can't be read.`, usd: USD.profile };
    return { user: toUser(res.data, handle), usd: USD.profile };
  },

  async getUserPosts({ handle, user, limit, cursor, includeReplies }) {
    if (!isXId(user?.id)) throw new Error(`The account behind @${handle} isn't known yet.`);
    const res = await ask<ApiPage>("posts", `/2/users/${user.id}/tweets`, {
      max_results: between(limit, PAGES.minPosts, PAGES.max), exclude: includeReplies ? "retweets" : "retweets,replies",
      pagination_token: cursor, "post.fields": POST_FIELDS, expansions: "attachments.media_keys", "media.fields": MEDIA_FIELDS,
    });
    if (!res.data && res.errors?.length) throw new XReadError("gone", `${whyNothing(handle, res.errors)} What was read from it before is still kept here. You can remove it in X Master → Settings.`);
    const data = res.data ?? [];
    const next = res.meta?.next_token ?? null;
    return { posts: data.map((p) => toPost(p, user, res.includes?.media)), read: data.length, usd: roundUsd(data.length * USD.post), nextCursor: next, hasNext: !!next };
  },

  async search({ query, type, limit, cursor }: XSearch) {
    const words = apiQuery(query);
    if (words.length > MAX_QUERY) throw new XReadError("refused", `X takes searches of up to ${MAX_QUERY} characters, and this one has ${words.length}. Nothing was charged.`);
    const res = await ask<ApiPage>("searches", "/2/tweets/search/recent", {
      query: words, max_results: between(limit, PAGES.minSearch, PAGES.max), sort_order: type === "Latest" ? "recency" : "relevancy", next_token: cursor,
      "post.fields": POST_FIELDS, expansions: "author_id,attachments.media_keys", "user.fields": USER_FIELDS, "media.fields": MEDIA_FIELDS,
    });
    const data = res.data ?? [];
    const users = res.includes?.users ?? [];
    const next = res.meta?.next_token ?? null;
    return {
      items: data.map((p) => toItem(p, users, res.includes?.media)), read: data.length,
      usd: roundUsd(data.length * USD.post + users.length * USD.author), nextCursor: next, hasNext: !!next,
    };
  },

  async getTrends(woeid, limit) {
    const res = await ask<{ data?: { trend_name?: string; post_count?: number; tweet_count?: number }[] }>("trends", `/2/trends/by/woeid/${Math.round(woeid)}`, {
      max_trends: between(limit, 1, 50), "trend.fields": "trend_name,tweet_count",
    });
    const trends = (res.data ?? []).filter((t) => t.trend_name).map((t, i): XTrend => {
      const n = t.post_count ?? t.tweet_count ?? null;
      return { name: t.trend_name!, query: t.trend_name!, rank: i + 1, volume: n ? `${compact(n)} posts` : null, volumeValue: n };
    });
    return { trends, usd: USD.trends };
  },
};
