/**
 * Persistence for X Master (tables `x_accounts`, `x_posts`, `x_drafts`).
 *
 * Every read degrades to null/[] when the embedded Postgres did not start, matching the rest
 * of the app — a store that throws here would take down the whole page instead of showing an
 * empty state.
 *
 * `property` is the namespace: `x:@ownerhandle`. It scopes accounts, posts, drafts AND the
 * kb_pages/kb_chunks rows the brain retrieves from, so one owner's data never leaks into
 * another's retrieval.
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import { withoutRemoved } from "./removed";
import { tierFor, type XPost, type XTier, type XUser } from "./shapes";

export type XRole = "owner" | "inspiration";

export interface XAccount {
  id: string;
  property: string;
  handle: string;
  xUserId: string | null;
  role: XRole;
  displayName: string | null;
  avatarUrl: string | null;
  bio: string | null;
  followers: number;
  following: number;
  statuses: number;
  isVerified: boolean;
  tier: XTier | null;
  blurb: string | null;
  lastIndexedAt: string | null;
  postCount?: number;
}

const iso = (v: unknown): string | null =>
  v instanceof Date ? v.toISOString() : typeof v === "string" ? v : null;

interface AccountRow {
  id: string; property: string; handle: string; x_user_id: string | null; role: string;
  display_name: string | null; avatar_url: string | null; bio: string | null;
  followers: number; following: number; statuses: number; is_verified: boolean;
  tier: string | null; blurb: string | null; last_indexed_at: Date | string | null;
}

const mapAccount = (r: AccountRow): XAccount => ({
  id: r.id,
  property: r.property,
  handle: r.handle,
  xUserId: r.x_user_id,
  role: (r.role as XRole) ?? "inspiration",
  displayName: r.display_name,
  avatarUrl: r.avatar_url,
  bio: r.bio,
  followers: Number(r.followers ?? 0),
  following: Number(r.following ?? 0),
  statuses: Number(r.statuses ?? 0),
  isVerified: !!r.is_verified,
  tier: (r.tier as XTier) ?? null,
  blurb: r.blurb,
  lastIndexedAt: iso(r.last_indexed_at),
});

/** The namespace for one owner. Lower-cased so `@Handle` and `@handle` never split the index. */
export function propertyFor(ownerHandle: string): string {
  return `x:@${ownerHandle.replace(/^@/, "").toLowerCase()}`;
}

export async function listAccounts(property: string): Promise<XAccount[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = await db.query<AccountRow & { post_count: string | number }>(
    `SELECT a.*, (SELECT count(*) FROM x_posts p
                   WHERE p.property = a.property AND lower(p.handle) = lower(a.handle)) AS post_count
       FROM x_accounts a
      WHERE a.property = $1
      ORDER BY (a.role = 'owner') DESC, a.followers DESC`,
    [property],
  );
  return rows.map((r) => ({ ...mapAccount(r), postCount: Number(r.post_count ?? 0) }));
}

export async function getOwner(property: string): Promise<XAccount | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db.query<AccountRow>(
    "SELECT * FROM x_accounts WHERE property=$1 AND role='owner' LIMIT 1",
    [property],
  );
  return rows[0] ? mapAccount(rows[0]) : null;
}

/** Every owner namespace that exists, for the account switcher. */
export async function listProperties(): Promise<{ property: string; handle: string }[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = await db.query<{ property: string; handle: string }>(
    "SELECT property, handle FROM x_accounts WHERE role='owner' ORDER BY updated_at DESC",
  );
  return rows;
}

/** Create or update one tracked account. Idempotent on (property, handle). */
export async function upsertAccount(input: {
  property: string;
  handle: string;
  role: XRole;
  blurb?: string | null;
  /** From the X data provider. */
  profile?: XUser | null;
  /** What the user says they have, when nothing can look it up. */
  followers?: number | null;
}): Promise<XAccount | null> {
  const db = await pg();
  if (!db) return null;
  const p = input.profile;
  const handle = input.handle.replace(/^@/, "");
  const followers = p?.followers ?? input.followers ?? null;
  const { rows } = await db.query<AccountRow>(
    `INSERT INTO x_accounts
       (property, handle, x_user_id, role, display_name, avatar_url, bio,
        followers, following, statuses, is_verified, tier, blurb)
     VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8::int,0),COALESCE($9::int,0),COALESCE($10::int,0),COALESCE($11::boolean,false),$12,$13)
     ON CONFLICT (property, handle) DO UPDATE SET
       role         = EXCLUDED.role,
       -- Profile fields only overwrite when a fresh profile was actually fetched, so a
       -- cheap upsert without one cannot blank out what indexing already learned.
       x_user_id    = COALESCE(EXCLUDED.x_user_id,    x_accounts.x_user_id),
       display_name = COALESCE(EXCLUDED.display_name, x_accounts.display_name),
       avatar_url   = COALESCE(EXCLUDED.avatar_url,   x_accounts.avatar_url),
       bio          = COALESCE(EXCLUDED.bio,          x_accounts.bio),
       followers    = COALESCE($8::int,      x_accounts.followers),
       following    = COALESCE($9::int,      x_accounts.following),
       statuses     = COALESCE($10::int,     x_accounts.statuses),
       is_verified  = COALESCE($11::boolean, x_accounts.is_verified),
       tier         = COALESCE(EXCLUDED.tier,  x_accounts.tier),
       blurb        = COALESCE(EXCLUDED.blurb, x_accounts.blurb),
       updated_at   = now()
     RETURNING *`,
    [
      input.property, handle, p?.id ?? null, input.role,
      p?.displayName ?? null, p?.avatarUrl ?? null, p?.bio ?? null,
      followers, p?.following ?? null, p?.statuses ?? null,
      p?.isVerified ?? null, p?.tier ?? (followers === null ? null : tierFor(followers)), input.blurb ?? null,
    ],
  );
  return rows[0] ? mapAccount(rows[0]) : null;
}

export async function deleteAccount(property: string, handle: string): Promise<void> {
  const db = await pg();
  if (!db) return;
  await db.query("DELETE FROM x_posts WHERE property=$1 AND lower(handle)=lower($2)", [property, handle]);
  await db.query("DELETE FROM x_accounts WHERE property=$1 AND lower(handle)=lower($2)", [property, handle]);
}

/**
 * Delete indexed posts by id together with their engagement snapshots. x_post_metrics has no
 * FK to x_posts (on purpose — see deleteProfile), so the snapshots go explicitly or they are
 * orphaned forever. Returns the posts removed. Used by Storage & cleanup.
 */
export async function deletePosts(ids: string[]): Promise<number> {
  const db = await pg();
  if (!db || !ids.length) return 0;
  await db.query("DELETE FROM x_post_metrics WHERE post_id = ANY($1::text[])", [ids]);
  const res = await db.query("DELETE FROM x_posts WHERE id = ANY($1::text[])", [ids]);
  return res.rowCount;
}

/**
 * Engagement snapshots of posts that are no longer indexed. deleteAccount and deleteProfile
 * remove x_posts rows but never their snapshots, so these pile up with every removed account.
 * Only ids with no x_posts row are touched, whatever the caller passes. Returns rows removed.
 */
export async function deleteOrphanPostMetrics(postIds: string[]): Promise<number> {
  const db = await pg();
  if (!db || !postIds.length) return 0;
  const res = await db.query(
    `DELETE FROM x_post_metrics m WHERE m.post_id = ANY($1::text[])
       AND NOT EXISTS (SELECT 1 FROM x_posts p WHERE p.id = m.post_id)`,
    [postIds],
  );
  return res.rowCount;
}

/**
 * Write a batch of indexed posts. ON CONFLICT updates the METRICS only — the text of a post
 * never changes, but its counts do, and re-indexing must refresh them rather than skip the row.
 * A count nobody gave (null: a pasted post) keeps the one that's known.
 */
export async function upsertPosts(property: string, given: XPost[]): Promise<number> {
  const db = await pg();
  const posts = await withoutRemoved(given);
  if (!db || !posts.length) return 0;
  let n = 0;
  for (const p of posts) {
    await db.query(
      `INSERT INTO x_posts
         (id, property, handle, author_followers, tier, conversation_id, in_reply_to_id,
          is_reply, is_retweet, text, lang, source_app, url, created_at, hour_utc,
          like_count, retweet_count, reply_count, quote_count, view_count, bookmark_count,
          media_kind, media, ext_links)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23::jsonb,$24::jsonb)
       ON CONFLICT (id) DO UPDATE SET
         like_count=COALESCE(EXCLUDED.like_count, x_posts.like_count),
         retweet_count=COALESCE(EXCLUDED.retweet_count, x_posts.retweet_count),
         reply_count=COALESCE(EXCLUDED.reply_count, x_posts.reply_count),
         quote_count=COALESCE(EXCLUDED.quote_count, x_posts.quote_count),
         view_count=COALESCE(EXCLUDED.view_count, x_posts.view_count),
         bookmark_count=COALESCE(EXCLUDED.bookmark_count, x_posts.bookmark_count),
         author_followers=EXCLUDED.author_followers, tier=COALESCE(EXCLUDED.tier, x_posts.tier),
         indexed_at=now()`,
      [
        p.id, property, p.handle, p.authorFollowers, p.tier, p.conversationId, p.inReplyToId,
        p.isReply, p.isRetweet, p.text, p.lang, p.sourceApp, p.url, p.createdAt, p.hourUtc,
        p.likeCount, p.retweetCount, p.replyCount, p.quoteCount, p.viewCount, p.bookmarkCount,
        p.mediaKind, JSON.stringify(p.media), JSON.stringify(p.extLinks),
      ],
    );
    // A metric snapshot per capture: velocity is a better signal than a single reading, and
    // it is what a per-user refit needs later.
    const counted = [p.likeCount, p.retweetCount, p.replyCount, p.quoteCount, p.viewCount, p.bookmarkCount].some((n) => n != null);
    if (counted) await db.query(
      `INSERT INTO x_post_metrics
         (post_id, like_count, retweet_count, reply_count, quote_count, view_count, bookmark_count)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
      [p.id, p.likeCount, p.retweetCount, p.replyCount, p.quoteCount, p.viewCount, p.bookmarkCount],
    );
    n++;
  }
  await db.query(
    "UPDATE x_accounts SET last_indexed_at=now(), updated_at=now() WHERE property=$1 AND lower(handle)=lower($2)",
    [property, posts[0].handle],
  );
  return n;
}

const count = (v: unknown): number | null => (v == null ? null : Number(v));

export interface StoredPost extends XPost {
  indexedAt: string | null;
}

export async function listPosts(
  property: string,
  opts: { handle?: string; limit?: number; orderBy?: "recent" | "likes" | "views" } = {},
): Promise<StoredPost[]> {
  const db = await pg();
  if (!db) return [];
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  // A count is null when nobody knows it. Those go last rather than first.
  const order =
    opts.orderBy === "likes" ? "like_count DESC NULLS LAST, created_at DESC" : opts.orderBy === "views" ? "view_count DESC NULLS LAST, like_count DESC NULLS LAST" : "created_at DESC";
  const args: unknown[] = [property];
  let where = "property = $1";
  if (opts.handle) { args.push(opts.handle.replace(/^@/, "")); where += ` AND lower(handle) = lower($${args.length})`; }
  args.push(limit);
  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT * FROM x_posts WHERE ${where} ORDER BY ${order} LIMIT $${args.length}`,
    args,
  );
  return rows.map((r) => ({
    id: String(r.id), handle: String(r.handle),
    authorFollowers: Number(r.author_followers ?? 0), tier: (r.tier as XTier) ?? null,
    conversationId: (r.conversation_id as string) ?? null,
    inReplyToId: (r.in_reply_to_id as string) ?? null,
    isReply: !!r.is_reply, isRetweet: !!r.is_retweet, text: String(r.text), lang: (r.lang as string) ?? null,
    sourceApp: (r.source_app as string) ?? null, url: String(r.url),
    createdAt: iso(r.created_at) ?? "", hourUtc: r.hour_utc == null ? null : Number(r.hour_utc),
    likeCount: count(r.like_count), retweetCount: count(r.retweet_count),
    replyCount: count(r.reply_count), quoteCount: count(r.quote_count),
    viewCount: count(r.view_count), bookmarkCount: count(r.bookmark_count),
    mediaKind: (r.media_kind as StoredPost["mediaKind"]) ?? "text",
    media: (r.media as string[]) ?? [], extLinks: (r.ext_links as string[]) ?? [],
    indexedAt: iso(r.indexed_at),
  }));
}
