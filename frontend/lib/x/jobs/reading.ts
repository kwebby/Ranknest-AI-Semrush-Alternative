/**
 * Reading X through the data provider (lib/x/data-provider). Each is a paid job (lib/x/paid), and it only ever reads. Every page is
 * kept as soon as it's paid for, so a run that stops part-way goes on from there. Each asks for exactly the
 * posts it's going to use, and its answer says what was really read (`usd`).
 * - An account's latest posts, for the index (POST /api/x/index)
 * - A tracker's preview (GET /api/x/preview)
 * - An account's details (POST /api/x/accounts)
 *
 * Server-only.
 */

import { recordXAccounts, recordXIndexRun } from "@/lib/brain/x-activity";
import { searchNote } from "@/lib/kb/copy";
import { needXData, XNotConfiguredError, XOutOfCreditError, XReadError, type XProfileRead, type XReading } from "@/lib/x/data-provider";
import { indexPosts } from "@/lib/x/ingest";
import { PaidError, type Answer, type Pay } from "@/lib/x/paid";
import { accountPosts, FREE_READING, keepUser, type AskX } from "@/lib/x/people";
import { getProfile } from "@/lib/x/profiles";
import { refuseRemoved, withoutRemoved } from "@/lib/x/removed";
import { upsertAccount, upsertPosts } from "@/lib/x/store";

/** These two are states the user can act on, not failures — say which one it is. */
function problem(err: unknown): PaidError {
  if (err instanceof XNotConfiguredError) return new PaidError(400, "not_configured", err.message);
  if (err instanceof XOutOfCreditError) return new PaidError(402, "out_of_credit", err.message);
  if (err instanceof XReadError) return new PaidError(err.code === "wait" ? 429 : 400, err.code, err.message);
  // A dropped connection or a time limit can come after X has been asked, and charged.
  const name = (err as { name?: unknown } | null)?.name;
  const unknown = err instanceof TypeError || name === "AbortError" || name === "TimeoutError";
  return new PaidError(502, "provider", (err as Error).message, unknown ? "unknown" : "no");
}

/** Buys one answer from the provider, and says what went wrong in words. */
const buying = (pay: Pay): AskX => (step, run) => pay.buy(step, () => needXData().then(run).catch((err: unknown) => {
  // Without its own code, an account that's gone would look like any other failure to accountPosts.
  throw err instanceof XReadError && err.code === "gone" ? err : problem(err);
}));

export interface PostsInput {
  handle: string;
  limit: number;
  /** The provider's prices and limits when it started, so it can be finished without the provider. */
  reading?: XReading;
}

export async function postsWork(property: string, { handle, limit, reading = FREE_READING }: PostsInput, pay: Pay): Promise<Answer> {
  if (!(await getProfile(property))) {
    return { status: 404, body: { error: "profile not found", message: "This profile isn't here any more, so nothing was read." } };
  }
  const got = await accountPosts(reading, { handle, limit }, buying(pay)).catch((err: unknown) => {
    throw err instanceof XReadError ? problem(err) : err;
  });
  // Something can be removed from this copy while a run is going, or before a stopped one is finished.
  const posts = await withoutRemoved(got.posts);
  if (!posts.length) {
    return { status: 200, body: { fetched: 0, stored: 0, indexed: 0, message: got.why ?? `No public posts found for @${handle}.`, usd: got.usd } };
  }

  const stored = await upsertPosts(property, posts);
  const brain = await indexPosts(property, posts, pay.embed);
  recordXIndexRun({
    property, handle, fetched: posts.length, stored,
    indexed: brain.indexed, retweetsExcluded: brain.retweetsExcluded ?? 0,
  });

  return {
    status: 200,
    body: {
      handle,
      fetched: posts.length,
      stored,
      indexed: brain.indexed,
      skipped: brain.skipped,
      retweetsExcluded: brain.retweetsExcluded ?? 0,
      // "keyword": indexed without vectors (no embeddings key, or it was refused) — found by words.
      search: brain.search ?? null,
      note: brain.reason ?? (brain.indexed ? searchNote(brain.search === "hybrid", brain.embedError) : null),
      // Shown, so the cost is never a surprise.
      usd: got.usd,
    },
  };
}

export interface PreviewInput {
  handle?: string;
  topic?: string;
  limit: number;
  reading?: XReading;
}

export async function previewWork({ handle, topic, limit, reading = FREE_READING }: PreviewInput, pay: Pay): Promise<Answer> {
  if (handle) {
    const got = await accountPosts(reading, { handle, limit }, buying(pay)).catch((err: unknown) => {
      throw err instanceof XReadError ? problem(err) : err;
    });
    // Reposts are someone else's words — noise in a "what are they posting" preview.
    const posts = (await withoutRemoved(got.posts)).filter((p) => !p.isRetweet).map((p) => ({
      ...p, authorName: got.user?.displayName ?? null, avatarUrl: got.user?.avatarUrl ?? null, verified: !!got.user?.isVerified,
    }));
    return { status: 200, body: { posts, usd: got.usd, ...(got.why ? { message: got.why } : {}) } };
  }

  const res = await buying(pay)("search", (x) => x.search({ query: `${topic} -filter:replies`, type: "Top", limit }));
  const posts = (await withoutRemoved(res.items)).slice(0, limit).map((t) => ({
    id: t.id,
    handle: (t.subtitle ?? "").replace(/^@/, ""),
    authorId: t.authorId ?? null,
    text: t.snippet ?? t.title,
    url: t.url ?? "",
    createdAt: t.publishedAt ?? new Date().toISOString(),
    likeCount: t.stats?.likes ?? null,
    retweetCount: t.stats?.retweets ?? null,
    replyCount: t.stats?.replies ?? null,
    viewCount: t.stats?.views ?? null,
    authorName: t.authorName ?? null,
    avatarUrl: t.avatar ?? null,
    verified: !!t.verified,
  }));
  return { status: 200, body: { posts, usd: res.usd } };
}

export interface AccountInput {
  handle: string;
  role: "owner" | "inspiration";
  blurb: string | null;
}

export async function accountWork(property: string, { handle, role, blurb }: AccountInput, pay: Pay): Promise<Answer> {
  let note: string | null = null;
  // Without its details, the account is still added. Only X's own problem counts as that.
  const read = await buying(pay)<XProfileRead>("profile", (x) => x.getUser(handle)).catch((caught: unknown): XProfileRead => {
    const err = caught instanceof XReadError ? problem(caught) : caught;
    // An account someone removed from this copy isn't added again.
    if (!(err instanceof PaidError) || err.code === "removed") throw err;
    note = err.code === "provider" ? `Couldn't reach X: ${err.message.slice(0, 120)}` : err.message;
    return { user: null, why: err.message, usd: 0 };
  });
  if (read.user) {
    // It may have been removed from this copy since it was read.
    await refuseRemoved(handle, read.user.id).catch((err: unknown) => {
      throw problem(err);
    });
    await keepUser(read.user);
  } else note ??= read.why;

  const account = await upsertAccount({ property, handle, role, blurb, profile: read.user });
  if (!account) throw new Error("the account couldn't be saved");
  recordXAccounts(property);
  return { status: 200, body: { account, property, note, usd: read.usd } };
}
