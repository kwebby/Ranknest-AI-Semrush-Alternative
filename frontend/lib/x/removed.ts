/**
 * The posts and people someone has removed from this copy (./removal), so that nothing brings them back:
 * not a new read, not an answer that was already paid for, and not a list a page still had open.
 *
 * Only the post's id, or the person's handle and id, is kept, for as long as it should stay away. Settings
 * lists them, and "Allow again" takes one off.
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import { bareHandle, XReadError } from "./shapes";

export type RemovedKind = "post" | "person";

export interface RemovedItem {
  kind: RemovedKind;
  /** The post's id, or the person's handle in small letters. A person known only by their id has that. */
  ref: string;
  /** The person's id on X, when it's known. It stays the same when their handle changes. */
  userId: string | null;
  at: string;
}

export async function listRemoved(): Promise<RemovedItem[]> {
  const db = await pg();
  if (!db) return [];
  const { rows } = await db.query<{ kind: string; ref: string; user_id: string | null; removed_at: Date | string }>(
    "SELECT kind, ref, user_id, removed_at FROM x_removed ORDER BY removed_at DESC, ref",
  );
  return rows.map((r) => ({ kind: r.kind === "person" ? "person" : "post", ref: r.ref, userId: r.user_id, at: new Date(r.removed_at).toISOString() }));
}

export async function markRemoved(item: Omit<RemovedItem, "at">): Promise<void> {
  const db = await pg();
  if (!db) throw new Error("the database isn't available");
  await db.query(
    `INSERT INTO x_removed (kind, ref, user_id) VALUES ($1,$2,$3)
     ON CONFLICT (kind, ref) DO UPDATE SET user_id=COALESCE(EXCLUDED.user_id, x_removed.user_id), removed_at=now()`,
    [item.kind, item.ref, item.userId],
  );
}

/** It can be read from X again. What was removed stays removed. */
export async function allowAgain(kind: RemovedKind, ref: string): Promise<boolean> {
  const db = await pg();
  if (!db) throw new Error("the database isn't available");
  return (await db.query("DELETE FROM x_removed WHERE kind=$1 AND ref=$2", [kind, ref])).rowCount > 0;
}

/** A post, however a list has it: `subtitle` is where a Trends card keeps the @handle. */
interface PostLike {
  id: string;
  handle?: string | null;
  subtitle?: string | null;
  authorId?: string | null;
}

/** The same list without the posts that were removed, or that a removed person wrote. */
export async function withoutRemoved<T extends PostLike>(posts: T[]): Promise<T[]> {
  if (!posts.length) return posts;
  const removed = await listRemoved();
  if (!removed.length) return posts;
  const gone = new Set(removed.flatMap((r) => (r.userId ? [`${r.kind} ${r.ref}`, `person ${r.userId}`] : [`${r.kind} ${r.ref}`])));
  return posts.filter((p) => {
    const handle = bareHandle(p.handle ?? p.subtitle ?? "").toLowerCase();
    return !gone.has(`post ${p.id}`) && !(handle && gone.has(`person ${handle}`)) && !(p.authorId && gone.has(`person ${p.authorId}`));
  });
}

/** Stops before a removed person's account is asked for, and paid for. */
export async function refuseRemoved(handle: string, userId?: string | null): Promise<void> {
  const [here] = await withoutRemoved([{ id: "", handle, authorId: userId }]);
  if (!here) throw new XReadError("removed", `You removed @${bareHandle(handle)} from this copy, so it isn't read from X. You can allow it again in X Master → Settings.`);
}
