/**
 * Generic RSS/Atom reader — one arbitrary feed URL in, TrendItems out.
 *
 * Used both for the ad-hoc "paste a feed URL" tab (GET /api/trends?source=rss) and for
 * every saved subscription (GET /api/trends/rss/posts). A throwing parseURL is how
 * lib/trends/rss-store.ts validates a URL before storing it.
 *
 * WHY EVERY ITEM CARRIES ITS GUID AND AUTHOR
 * ------------------------------------------
 * Saved feeds are archived into `rss_items`, keyed by (feed_id, guid), because most
 * publishers only ship their newest 10-20 entries — without history, "load more" has
 * nothing to page through. The guid has to be the publisher's own identity for the entry
 * (guid, then Atom id, then link, then title) so a re-fetched or re-titled post updates in
 * place instead of duplicating. The index-based `id` is only for the ad-hoc tab, which never
 * touches the archive.
 *
 * WHY OLDER PAGES ARE A GUESS
 * ---------------------------
 * RSS has no standard pagination. WordPress honours `?paged=N` on its feeds and a lot of
 * other CMSes honour `?page=N`; everyone else silently ignores both and serves page 1 again.
 * So fetchFeedPage never trusts that a page "worked" because it parsed — it asks the caller
 * which guids are already archived, and a page with nothing new counts as a miss. That same
 * signal is what lets the store mark a feed exhausted instead of re-fetching page 1 forever.
 *
 * Capped at 200 entries per fetch — some publishers ship thousands, and the archive upsert
 * is a single statement whose parameter list grows with every row.
 *
 * Server-only.
 */

import Parser from "rss-parser";
import { keptOutBy, OUR_AGENT } from "@/lib/http/agent";
import { privateHostOf } from "@/lib/http/publicUrl";
import { fetchSite, keepsUsOut } from "@/lib/http/robots";
import type { TrendItem } from "./types";

const MAX_ENTRIES = 200;
/** A feed body past this is not one anyone reads from a chat; rss-parser would hold all of it. */
const PUBLIC_FEED_MAX_BYTES = 5 * 1024 * 1024;
const NO_ANSWER = "The feed didn't answer. Check its address, or try again later.";

const parser = new Parser();

/** A parsed entry: what the UI renders plus what the archive keys and credits it by. */
export interface FeedItem extends TrendItem {
  guid: string;
  author: string | null;
}

export interface FeedResult {
  title: string;
  items: FeedItem[];
}

export interface FeedPageResult {
  /** The URL that produced `items` (or the last one tried, on a miss). */
  url: string;
  items: FeedItem[];
  /** True when at least one entry is not in the archive yet. */
  anyNew: boolean;
  /** True when every candidate URL failed to fetch or parse. */
  failed: boolean;
  /** True when some attempt failed on the network, not the publisher — worth retrying later. */
  transient: boolean;
}

type RawEntry = Parser.Item & { id?: string };

const clean = (value: unknown): string => String(value ?? "").trim();

const toIso = (value: unknown): string | null => {
  const text = clean(value);
  if (!text) return null;
  const time = Date.parse(text);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
};

const mapEntries = (entries: RawEntry[], feedTitle: string | undefined): FeedItem[] => {
  const items: FeedItem[] = [];
  for (const [index, entry] of entries.slice(0, MAX_ENTRIES).entries()) {
    const title = clean(entry.title);
    const link = clean(entry.link);
    const guid = clean(entry.guid) || clean(entry.id) || link || title;
    // An entry with no identity at all can't be archived or de-duplicated; it is noise.
    if (!guid) continue;
    const author = clean(entry.creator) || null;
    items.push({
      id: `rss-${index}`,
      source: "rss",
      title: title || link || "Untitled",
      subtitle: author || feedTitle || undefined,
      url: link || undefined,
      image: entry.enclosure?.url ?? null,
      publishedAt: toIso(entry.isoDate) ?? toIso(entry.pubDate),
      snippet: clean(entry.contentSnippet).slice(0, 240) || null,
      guid,
      author,
    });
  }
  return items;
};

/** The feed at an address the user added themselves: one on their own network is read too, that host alone. */
export async function fetchFeed(url: string): Promise<FeedResult> {
  const trustHost = await privateHostOf(url);
  return fetchFeedPublic(url, { trustHost }).catch(async (err: Error) => {
    if (err.message !== "feed_unreachable") throw err;
    throw new Error((await keepsUsOut(url, trustHost)) ? `${keptOutBy(new URL(url).hostname)}, so its feed can't be read.` : NO_ANSWER);
  });
}

/**
 * The feed at an address AI chat reads or subscribes to. rss-parser's parseURL follows any
 * redirect to any host, so a public feed URL could bounce the server onto this machine or the
 * user's network; here the body comes through lib/http/robots' fetchSite instead, which checks
 * every hop (its robots.txt, and where each name resolves), and only the text is handed to
 * the parser. `trustHost` lets exactly one local host through: the chat's own property.
 *
 * Throws "feed_unreachable" when the address is not public, redirects somewhere that is not, or
 * does not answer in time; "Status code N" (rss-parser's own wording) for a non-2xx answer; and
 * the parser's error for a body that is not RSS or Atom.
 */
export async function fetchFeedPublic(url: string, opts: { signal?: AbortSignal; trustHost?: string } = {}): Promise<FeedResult> {
  const res = await fetchSite(url, {
    maxBytes: PUBLIC_FEED_MAX_BYTES,
    timeoutMs: 15_000,
    signal: opts.signal,
    accept: "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.5",
    userAgent: OUR_AGENT,
    trustHost: opts.trustHost,
  });
  if (!res) throw new Error("feed_unreachable");
  if (res.status < 200 || res.status >= 300) throw new Error(`Status code ${res.status}`);
  const feed = await parser.parseString(res.buf.toString("utf8"));
  return { title: feed.title ?? "Feed", items: mapEntries((feed.items ?? []) as RawEntry[], feed.title) };
}

/** `url` with one query parameter set, whether or not it already had a query string. */
export const withPageParam = (url: string, key: string, page: number): string => {
  try {
    const parsed = new URL(url);
    parsed.searchParams.set(key, String(page));
    return parsed.toString();
  } catch {
    // Not absolute (shouldn't happen for a stored feed) — fall back to string surgery.
    const [base, hash = ""] = url.split("#");
    const joined = `${base}${base.includes("?") ? "&" : "?"}${key}=${page}`;
    return hash ? `${joined}#${hash}` : joined;
  }
};

// rss-parser reports HTTP failures as "Status code 404" and XML failures as parser errors;
// both mean the publisher answered and said no. Anything carrying a socket error code or a
// timeout means we never got an answer, and must not permanently exhaust the feed.
const isTransient = (err: unknown): boolean => {
  const code = (err as { code?: unknown })?.code;
  // Socket codes look like ECONNRESET; Node's own ERR_* codes (bad URL, etc.) are not transient.
  if (typeof code === "string" && /^E[A-Z]+$/.test(code)) return true;
  const message = String((err as Error)?.message ?? "");
  return message === NO_ANSWER || /timed out|timeout|socket hang up|ECONN|ENOTFOUND|EAI_AGAIN|Status code 5\d\d|Status code 429/i.test(message);
};

/**
 * Fetch remote page `page` of a feed, trying `?paged=N` then `?page=N`.
 *
 * `known` receives every guid on a candidate page and returns the ones already archived.
 * The first candidate with at least one unknown guid wins; if none has any, the result is a
 * miss (anyNew=false) and the caller should stop paging this feed. Exactly one remote page
 * is requested per call, though that page may take two URL attempts to find.
 */
export async function fetchFeedPage(
  url: string,
  page: number,
  known: (guids: string[]) => Promise<Set<string>>,
): Promise<FeedPageResult> {
  const candidates = [withPageParam(url, "paged", page), withPageParam(url, "page", page)];
  let lastUrl = candidates[0];
  let parsedAny = false;
  let transient = false;

  for (const candidate of candidates) {
    lastUrl = candidate;
    let items: FeedItem[];
    try {
      items = (await fetchFeed(candidate)).items;
      parsedAny = true;
    } catch (err) {
      if (isTransient(err)) transient = true;
      continue;
    }
    if (!items.length) continue;
    const seen = await known(items.map((item) => item.guid));
    if (items.some((item) => !seen.has(item.guid))) {
      return { url: candidate, items, anyNew: true, failed: false, transient: false };
    }
  }

  // A timeout on `?paged` followed by `?page` echoing page 1 is NOT proof the feed has no
  // history, so any transient failure keeps the result retryable.
  return { url: lastUrl, items: [], anyNew: false, failed: !parsedAny, transient };
}
