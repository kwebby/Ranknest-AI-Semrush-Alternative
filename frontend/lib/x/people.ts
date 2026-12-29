/**
 * Reading an account's posts, with as few paid look-ups as possible.
 *
 * X gives an account's posts by the account's id, and an id costs a profile. So the profile is kept the
 * first time, and never read again just for that. It also has the follower count, name and picture that
 * go with the account's posts.
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import { needXData, recentPosts, XReadError, type XDataProvider } from "./data-provider";
import { withoutRemoved } from "./removed";
import { bareHandle, roundUsd, tierFor, type XPost, type XReading, type XUser } from "./shapes";

/** The kept profile behind a handle, or null. */
export async function knownUser(handle: string): Promise<XUser | null> {
  const db = await pg();
  if (!db) return null;
  const name = bareHandle(handle).toLowerCase();
  const { rows } = await db.query<{ profile: XUser }>("SELECT profile FROM x_people WHERE handle=$1", [name]);
  const user = rows[0]?.profile;
  if (user?.id) return { ...user, tier: tierFor(user.followers) };
  // An account on a profile's list was looked up when it was added.
  const { rows: listed } = await db.query<Listed>(
    `SELECT x_user_id, handle, display_name, avatar_url, bio, followers, following, statuses, is_verified
       FROM x_accounts WHERE lower(handle)=$1 AND x_user_id ~ '^[0-9]+$' ORDER BY updated_at DESC LIMIT 1`, [name]);
  const a = listed[0];
  if (!a) return null;
  const followers = Number(a.followers ?? 0);
  return {
    id: a.x_user_id, handle: a.handle, displayName: a.display_name, avatarUrl: a.avatar_url, bio: a.bio, followers,
    following: Number(a.following ?? 0), statuses: Number(a.statuses ?? 0), isVerified: !!a.is_verified, tier: tierFor(followers),
  };
}

interface Listed {
  x_user_id: string; handle: string; display_name: string | null; avatar_url: string | null; bio: string | null;
  followers: number | null; following: number | null; statuses: number | null; is_verified: boolean | null;
}

export async function keepUser(user: XUser): Promise<void> {
  const db = await pg();
  // Someone may have been removed from this copy while their profile was being read.
  const [here] = await withoutRemoved([{ id: "", handle: user.handle, authorId: user.id }]);
  if (!db || !here) return;
  await db.query(
    `INSERT INTO x_people (handle, user_id, profile) VALUES ($1,$2,$3::jsonb)
     ON CONFLICT (handle) DO UPDATE SET user_id=EXCLUDED.user_id, profile=EXCLUDED.profile, read_at=now()`,
    [user.handle.toLowerCase(), user.id, JSON.stringify(user)],
  );
}

async function dropUser(handle: string): Promise<void> {
  const db = await pg();
  const name = bareHandle(handle).toLowerCase();
  await db?.query("DELETE FROM x_people WHERE handle=$1", [name]);
  await db?.query("UPDATE x_accounts SET x_user_id=NULL WHERE lower(handle)=$1", [name]);
}

/** What a run needs to know about the provider, kept with it so it can be finished after that's turned off. */
export const readingOf = ({ prices, pages, needsUser }: XReading): XReading => ({ prices, pages, needsUser });
/** For finishing a run from before that was kept. */
export const FREE_READING: XReading = { prices: { profile: 0, post: 0, author: 0, trends: 0, request: 0 }, pages: { minPosts: 1, minSearch: 1, max: 100 }, needsUser: false };

/** How one request is made: a paid job keeps each answer under its step's name. */
export type AskX = <T>(step: string, run: (x: XDataProvider) => Promise<T>) => Promise<T>;
const straight: AskX = async (_step, run) => run(await needXData());

export interface AccountPosts {
  posts: XPost[];
  user: XUser | null;
  /** What was really read, in US dollars. */
  usd: number;
  /** Why there are no posts, when X says so itself. */
  why: string | null;
}

/** An account's latest posts, and its profile first if that isn't kept yet. Never more than postsUsd() says. */
export async function accountPosts(x: XReading, o: { handle: string; limit: number; includeReplies?: boolean }, ask: AskX = straight): Promise<AccountPosts> {
  let user = x.needsUser ? await knownUser(o.handle) : null;
  let usd = 0;
  if (x.needsUser && !user) {
    const read = await ask("profile", (p) => p.getUser(o.handle));
    usd += read.usd;
    if (!read.user) return { posts: [], user: null, usd, why: read.why };
    user = read.user;
    await keepUser(user);
  }
  try {
    const got = await recentPosts(x, o.limit, (page) =>
      ask(`page ${page.cursor ?? "1"}`, (p) => p.getUserPosts({ handle: o.handle, user, includeReplies: o.includeReplies, ...page })));
    return { posts: got.posts, user, usd: roundUsd(usd + got.usd), why: null };
  } catch (err) {
    // Its id may belong to nobody now, or to a new name. The next try looks it up again.
    if (err instanceof XReadError && err.code === "gone") await dropUser(o.handle);
    throw err;
  }
}
