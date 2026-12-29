/**
 * The user's saved RSS subscriptions (table `rss_feeds`) and everything we have ever read
 * from them (table `rss_items`), both created by lib/db/pg.
 *
 * pg() returns null whenever the embedded Postgres failed to come up, so reads degrade
 * to "no subscriptions" rather than 500-ing the Trends dashboard; writes are the only
 * place we surface the failure, because silently dropping a feed the user just added
 * would be worse than an error.
 *
 * WHY THERE IS AN ARCHIVE
 * -----------------------
 * A publisher's feed is a sliding window — often only the newest 10 entries — so "load
 * more" had nothing to load. Every refresh now upserts what it fetched, and the archive
 * outgrows the window over time. When a user pages past the end of the archive we try
 * ONE older remote page (see fetchFeedPage) and remember, per feed, which page is next and
 * whether the publisher has run out, so a feed with no pagination is asked exactly once.
 *
 * PGlite is a single serialised connection, so everything here is written as one
 * statement per feed (a multi-row upsert, a LATERAL first-page read) — never a loop of
 * single-row queries that would queue behind every other tool in the app.
 *
 * Server-only.
 */

import { pg, type Pg } from "@/lib/db/pg";
import { fetchFeed, fetchFeedPage, type FeedItem, type FeedResult } from "./rss";
import type { RssFeed, RssFeedTotals, RssItemsPage, TrendItem } from "./types";

interface FeedRow {
  id: string;
  url: string;
  title: string | null;
  created_at: Date | null;
  next_page?: number | null;
  exhausted?: boolean | null;
}

interface ItemRow {
  id: string;
  feed_id: string;
  title: string;
  url: string | null;
  snippet: string | null;
  image: string | null;
  author: string | null;
  published_at: Date | string | null;
  first_seen_at: Date | string | null;
}

/** A feed plus its paging bookmark — what the items route needs to decide on a remote fetch. */
export interface FeedState extends RssFeed {
  nextPage: number;
  exhausted: boolean;
}

export const FIRST_PAGE_SIZE = 15;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: string): boolean => UUID_RE.test(value);

// Same expression as idx_rss_items_feed_order, plus tie-breakers so offset paging is stable
// when a batch of entries shares a timestamp (common for undated feeds).
// Qualified by alias because firstPages runs it inside a LATERAL join where rss_feeds.id
// is also in scope and a bare `id` would be ambiguous.
const orderBy = (alias: string) =>
  `COALESCE(${alias}.published_at, ${alias}.first_seen_at) DESC, ${alias}.first_seen_at DESC, ${alias}.id DESC`;

// One remote extension per feed at a time, per process. Two overlapping Load more requests
// (a double-click, two windows) would otherwise both fetch the same next_page; the second
// would find every guid already archived by the first and wrongly mark the feed exhausted.
const extending = new Map<string, Promise<unknown>>();
const withFeedLock = <T>(feedId: string, task: () => Promise<T>): Promise<T> => {
  const previous = extending.get(feedId) ?? Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.catch(() => undefined);
  extending.set(feedId, tail);
  void tail.then(() => {
    if (extending.get(feedId) === tail) extending.delete(feedId);
  });
  return run;
};

const iso = (value: Date | string | null | undefined): string | null => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

function toFeed(row: FeedRow): RssFeed {
  return {
    id: row.id,
    url: row.url,
    title: row.title ?? row.url,
    createdAt: row.created_at ? row.created_at.toISOString() : "",
  };
}

const toItem = (row: ItemRow, feedTitle: string): TrendItem => ({
  id: row.id,
  source: "rss",
  title: row.title,
  subtitle: feedTitle,
  url: row.url ?? undefined,
  image: row.image,
  snippet: row.snippet,
  publishedAt: iso(row.published_at),
  authorName: row.author ?? undefined,
  feedId: row.feed_id,
});

export async function listFeeds(): Promise<RssFeed[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = await db.query<FeedRow>("SELECT * FROM rss_feeds ORDER BY created_at DESC");
  return rows.map(toFeed);
}

/** One feed with its paging bookmark, or null when it doesn't exist. Throws when the DB is down. */
export async function getFeedState(id: string): Promise<FeedState | null> {
  const db = await pg();
  if (!db) throw new Error("db_unavailable");
  const { rows } = await db.query<FeedRow>("SELECT * FROM rss_feeds WHERE id=$1", [id]);
  const row = rows[0];
  if (!row) return null;
  return { ...toFeed(row), nextPage: Math.max(2, row.next_page ?? 2), exhausted: Boolean(row.exhausted) };
}

/**
 * Add (or re-title) a subscription. The feed is fetched first purely as validation —
 * a URL that doesn't parse never reaches the table, and its <title> becomes the label.
 * The entries from that validation fetch seed the archive, so the first Load more has
 * something to page through even before the first refresh.
 *
 * `fetched` is a validation fetch the caller already made (AI chat reads the feed through the
 * public-only fetcher before the user approves the subscription); it is not fetched again.
 */
export async function addFeed(url: string, fetched?: FeedResult): Promise<RssFeed> {
  const db = await pg();
  if (!db) throw new Error("db_unavailable");

  let title = url;
  let entries: FeedItem[] = [];
  try {
    const result = fetched ?? (await fetchFeed(url));
    title = result.title || url;
    entries = result.items;
  } catch {
    throw new Error("invalid_feed");
  }

  const { rows } = await db.query<FeedRow>(
    `INSERT INTO rss_feeds (url, title) VALUES ($1,$2)
     ON CONFLICT (url) DO UPDATE SET title=EXCLUDED.title RETURNING *`,
    [url, title],
  );
  const feed = toFeed(rows[0]);
  await archiveEntries(feed.id, entries).catch(() => 0);
  return feed;
}

/** Accepts either the row id or the feed URL, so the UI can delete by whichever it has. */
export async function removeFeed(idOrUrl: string): Promise<void> {
  const db = await pg();
  if (!db) return;
  // rss_items rows go with it via ON DELETE CASCADE.
  await db.query("DELETE FROM rss_feeds WHERE id::text=$1 OR url=$1", [idOrUrl]);
}

/**
 * Delete archived items by id, keeping their feeds. The archive otherwise only shrinks when a
 * whole feed is removed. A feed's paging state (next_page, exhausted) is left alone, so "Load
 * more" does not re-fetch what was deleted. Returns rows removed. Used by Storage & cleanup.
 */
export async function deleteItems(ids: string[]): Promise<number> {
  const db = await pg();
  if (!db || !ids.length) return 0;
  const res = await db.query("DELETE FROM rss_items WHERE id::text = ANY($1::text[])", [ids]);
  return res.rowCount;
}

/**
 * Upsert a batch of fetched entries into the archive in ONE statement. Returns how many
 * rows were genuinely new (Postgres sets xmax=0 only on a fresh insert).
 *
 * `undatedBefore`, when given, is the timestamp undated entries should sort just below.
 * An older remote page with no dates would otherwise get first_seen_at=now() and jump to
 * the TOP of the feed — the opposite of where "older posts" belong, and it would shift
 * every offset the panel is already holding.
 */
export async function archiveEntries(
  feedId: string,
  entries: FeedItem[],
  undatedBefore?: Date | null,
  db?: Pg | null,
): Promise<number> {
  const conn = db ?? (await pg());
  if (!conn || !entries.length) return 0;

  // ON CONFLICT DO UPDATE refuses to touch the same row twice in one statement, and some
  // feeds really do repeat a guid, so keep only the first (newest) occurrence.
  const unique = new Map<string, FeedItem>();
  for (const entry of entries) if (!unique.has(entry.guid)) unique.set(entry.guid, entry);

  const params: unknown[] = [feedId];
  const tuples: string[] = [];
  let slot = 0;
  for (const entry of unique.values()) {
    const seenAt =
      !entry.publishedAt && undatedBefore ? new Date(undatedBefore.getTime() - 1000 * ++slot).toISOString() : null;
    const base = params.length;
    params.push(
      entry.guid,
      entry.title,
      entry.url ?? null,
      entry.snippet ?? null,
      entry.image ?? null,
      entry.author,
      entry.publishedAt ?? null,
      seenAt,
    );
    const p = (n: number) => `$${base + n}`;
    tuples.push(
      `($1, ${p(1)}, ${p(2)}, ${p(3)}, ${p(4)}, ${p(5)}, ${p(6)}, ${p(7)}::timestamptz, COALESCE(${p(8)}::timestamptz, now()))`,
    );
  }

  // first_seen_at is deliberately NOT updated: it is the sort key of undated entries, and
  // rewriting it on every refresh would reshuffle the whole feed each time.
  const { rows } = await conn.query<{ inserted: boolean }>(
    `INSERT INTO rss_items (feed_id, guid, title, url, snippet, image, author, published_at, first_seen_at)
     VALUES ${tuples.join(", ")}
     ON CONFLICT (feed_id, guid) DO UPDATE SET
       title = EXCLUDED.title,
       url = COALESCE(EXCLUDED.url, rss_items.url),
       snippet = COALESCE(EXCLUDED.snippet, rss_items.snippet),
       image = COALESCE(EXCLUDED.image, rss_items.image),
       author = COALESCE(EXCLUDED.author, rss_items.author),
       published_at = COALESCE(EXCLUDED.published_at, rss_items.published_at)
     RETURNING (xmax = 0) AS inserted`,
    params,
  );
  return rows.filter((row) => row.inserted).length;
}

/** Which of `guids` this feed has already archived. */
async function knownGuids(db: Pg, feedId: string, guids: string[]): Promise<Set<string>> {
  if (!guids.length) return new Set();
  const { rows } = await db.query<{ guid: string }>(
    "SELECT guid FROM rss_items WHERE feed_id=$1 AND guid = ANY($2::text[])",
    [feedId, guids],
  );
  return new Set(rows.map((row) => row.guid));
}

async function readArchive(db: Pg, feed: FeedState, offset: number, limit: number) {
  const { rows } = await db.query<ItemRow & { total: number }>(
    `SELECT i.*, (SELECT count(*)::int FROM rss_items WHERE feed_id=$1) AS total
       FROM rss_items i WHERE i.feed_id=$1
      ORDER BY ${orderBy("i")} OFFSET $2 LIMIT $3`,
    [feed.id, offset, limit],
  );
  let total = rows[0]?.total;
  if (total === undefined) {
    // Past the end, so the page is empty and carried no count — ask for it directly.
    const count = await db.query<{ total: number }>(
      "SELECT count(*)::int AS total FROM rss_items WHERE feed_id=$1",
      [feed.id],
    );
    total = count.rows[0]?.total ?? 0;
  }
  return { items: rows.map((row) => toItem(row, feed.title)), total };
}

/**
 * Pull one more page into the archive. Returns false only when the remote attempt failed
 * for a reason worth retrying (so the route can report it instead of claiming "no more").
 */
async function extendArchive(db: Pg, feed: FeedState, archived: number): Promise<{ ok: boolean }> {
  // An empty archive (a feed saved before the archive existed, never refreshed since) is
  // seeded from page 1 — paging to page 2 first would leave a hole at the top.
  if (archived === 0) {
    try {
      const result = await fetchFeed(feed.url);
      const inserted = await archiveEntries(feed.id, result.items, null, db);
      if (!inserted) await db.query("UPDATE rss_feeds SET exhausted=true WHERE id=$1", [feed.id]);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  const page = await fetchFeedPage(feed.url, feed.nextPage, (guids) => knownGuids(db, feed.id, guids));
  if (page.anyNew) {
    const floor = await db.query<{ oldest: Date | string | null }>(
      "SELECT min(COALESCE(published_at, first_seen_at)) AS oldest FROM rss_items WHERE feed_id=$1",
      [feed.id],
    );
    const oldest = floor.rows[0]?.oldest;
    await archiveEntries(feed.id, page.items, oldest ? new Date(oldest) : null, db);
    await db.query("UPDATE rss_feeds SET next_page=$2 WHERE id=$1", [feed.id, feed.nextPage + 1]);
    return { ok: true };
  }
  if (page.transient) return { ok: false };
  // Parsed but nothing new, or the publisher rejected both URL conventions: stop asking.
  await db.query("UPDATE rss_feeds SET exhausted=true WHERE id=$1", [feed.id]);
  return { ok: true };
}

/**
 * One newest-first page of a feed's archive, reaching out to the publisher for ONE older
 * page only when the request runs past what we hold. Throws "db_unavailable" and
 * "remote_unavailable" (the archive had nothing and the publisher couldn't be reached).
 */
export async function loadArchivePage(feed: FeedState, offset: number, limit: number): Promise<RssItemsPage> {
  const db = await pg();
  if (!db) throw new Error("db_unavailable");

  let { items, total } = await readArchive(db, feed, offset, limit);
  let exhausted = feed.exhausted;
  let source: RssItemsPage["source"] = "archive";

  if (offset + limit > total && !exhausted) {
    const outcome = await withFeedLock(feed.id, async () => {
      // Re-read inside the lock: a request that just finished may have advanced next_page,
      // marked the feed exhausted, or already filled the range this one needs.
      const fresh = await getFeedState(feed.id);
      if (!fresh) return { ok: true, exhausted: true };
      const count = await db.query<{ total: number }>(
        "SELECT count(*)::int AS total FROM rss_items WHERE feed_id=$1",
        [feed.id],
      );
      const archived = count.rows[0]?.total ?? 0;
      if (fresh.exhausted || offset + limit <= archived) return { ok: true, exhausted: fresh.exhausted };
      const result = await extendArchive(db, fresh, archived);
      const after = await getFeedState(feed.id);
      return { ok: result.ok, exhausted: after?.exhausted ?? fresh.exhausted };
    });
    exhausted = outcome.exhausted;
    ({ items, total } = await readArchive(db, feed, offset, limit));
    source = "remote";
    if (!outcome.ok && !items.length) throw new Error("remote_unavailable");
  }

  return { items, total, hasMore: offset + items.length < total || !exhausted, source };
}

/**
 * The first `perFeed` archived posts of every feed in ONE query, plus per-feed totals.
 * A LATERAL join does the per-feed limit, so eight feeds cost one round-trip, not eight.
 */
export async function firstPages(
  feeds: RssFeed[],
  perFeed = FIRST_PAGE_SIZE,
): Promise<{ items: TrendItem[]; totals: Record<string, RssFeedTotals> } | null> {
  const db = await pg();
  if (!db) return null;

  // LATERAL + LIMIT walks idx_rss_items_feed_order per feed instead of window-sorting the
  // whole archive, which only ever grows. The count is a plain grouped scan, no sort.
  const pageRes = await db.query<ItemRow & { total: number }>(
    `SELECT p.*, COALESCE(c.total, 0) AS total
       FROM rss_feeds f
       CROSS JOIN LATERAL (
         SELECT i.* FROM rss_items i WHERE i.feed_id = f.id ORDER BY ${orderBy("i")} LIMIT $1
       ) p
       LEFT JOIN (SELECT feed_id, count(*)::int AS total FROM rss_items GROUP BY feed_id) c
         ON c.feed_id = f.id
      ORDER BY f.id, ${orderBy("p")}`,
    [perFeed],
  );
  const feedRes = await db.query<{ id: string; exhausted: boolean | null }>("SELECT id, exhausted FROM rss_feeds");

  const titles = new Map(feeds.map((feed) => [feed.id, feed.title]));
  const exhausted = new Map(feedRes.rows.map((row) => [row.id, Boolean(row.exhausted)]));
  const totals: Record<string, RssFeedTotals> = {};
  for (const feed of feeds) totals[feed.id] = { total: 0, hasMore: !exhausted.get(feed.id) };

  const items: TrendItem[] = [];
  for (const row of pageRes.rows) {
    const title = titles.get(row.feed_id);
    if (title === undefined) continue; // a feed deleted between the two reads
    items.push(toItem(row, title));
    const shown = Math.min(perFeed, row.total);
    totals[row.feed_id] = { total: row.total, hasMore: shown < row.total || !exhausted.get(row.feed_id) };
  }
  return { items, totals };
}
