// A complete X data provider with made-up data, for tests only (see lib/x/providers/README.md). Each method
// makes one request, as a real one does, to an address that doesn't exist. A test answers it by giving
// `answerFakeX` to its own stand-in for fetch, so it can count, hold and fail these requests as well.
import type { TrendItem } from "../../trends/types";
import { tierFor, XOutOfCreditError, type XDataProvider, type XPage, type XPost, type XTrend, type XUser } from "../data-provider";
import { X_PROVIDERS } from "../providers";

export const FAKE_X_HOST = "x-data.example";

async function ask<T>(path: string, params: Record<string, string | undefined>): Promise<T> {
  const url = new URL(`https://${FAKE_X_HOST}${path}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { authorization: `Bearer ${process.env.FAKE_X_KEY}` } });
  if (res.status === 402) throw new XOutOfCreditError("Your Test X data account is out of credit.");
  if (!res.ok) throw new Error(`Test X data answered with error ${res.status}.`);
  return (await res.json()) as T;
}

// It charges for each request, whatever comes back. X's own API charges for each post: x-api.test.ts has that.
const PRICES = { profile: 0.00018, post: 0, author: 0, trends: 0.00045, request: 0.003 };

export const fakeProvider: XDataProvider = {
  id: "fake",
  label: "Test X data",
  site: `https://${FAKE_X_HOST}`,
  envKeys: ["FAKE_X_KEY"],
  prices: PRICES,
  pages: { minPosts: 1, minSearch: 1, max: 20 },
  needsUser: false,
  async getUser(handle) {
    const user = await ask<XUser | null>("/user", { handle });
    return user ? { user, usd: PRICES.profile } : { user: null, why: `There's no account named @${handle}.`, usd: PRICES.profile };
  },
  async getUserPosts({ handle, cursor, includeReplies }) {
    const page = await ask<Omit<XPage, "read" | "usd">>("/posts", { handle, cursor, replies: includeReplies ? "1" : undefined });
    return { ...page, read: page.posts.length, usd: PRICES.request };
  },
  async search({ query, type, cursor }) {
    const page = await ask<{ items: TrendItem[]; nextCursor: string | null; hasNext: boolean }>("/search", { query, type, cursor });
    return { ...page, read: page.items.length, usd: PRICES.request };
  },
  getTrends: async (woeid) => ({ trends: await ask<XTrend[]>("/trends", { woeid: String(woeid) }), usd: PRICES.trends }),
};

/** Turns it on, as registering a provider and setting RANKNEST_X_PROVIDER does. `over` answers some calls without a request. */
export function turnOnFakeX(over: Partial<XDataProvider> = {}): void {
  X_PROVIDERS.fake = async () => ({ ...fakeProvider, ...over });
  process.env.RANKNEST_X_PROVIDER = "fake";
  process.env.FAKE_X_KEY = "test-x-key";
}

/** Off again, for the tests after these: files in a folder can share one process. */
export function turnOffFakeX(): void {
  delete X_PROVIDERS.fake;
  delete process.env.RANKNEST_X_PROVIDER;
  delete process.env.FAKE_X_KEY;
}

export const fakePost = (id: string, handle: string, over: Partial<XPost> = {}): XPost => ({
  id, handle, authorFollowers: 900, tier: tierFor(900), conversationId: null, inReplyToId: null, isReply: false, isRetweet: false,
  text: `Post ${id} about boots`, lang: "en", sourceApp: null, url: `https://x.com/${handle}/status/${id}`, createdAt: "2026-11-28T10:00:00.000Z", hourUtc: 10,
  likeCount: 3, retweetCount: 1, replyCount: 0, quoteCount: 0, viewCount: 120, bookmarkCount: 0, mediaKind: "text", media: [], extLinks: [], ...over,
});

/**
 * What it answers when a test has nothing else to say. The same account always has the same two posts, and
 * one whose name starts with "twopages" has a third on a second page.
 */
export function answerFakeX(url: URL): Response {
  const get = (name: string) => url.searchParams.get(name);
  const handle = get("handle") ?? "";
  if (url.pathname === "/user") {
    if (handle === "nobody_here") return Response.json(null);
    return Response.json({ id: `u-${handle}`, handle, displayName: "Alex Morgan", avatarUrl: null, bio: "Boots and maps.", followers: 900, following: 80, statuses: 400, isVerified: false, tier: tierFor(900) } satisfies XUser);
  }
  if (url.pathname === "/posts") {
    const n = [...handle].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 100_000, 7);
    if (get("cursor") === "two") return Response.json({ posts: [fakePost(`${n}3`, handle)], nextCursor: null, hasNext: false } satisfies Omit<XPage, "read" | "usd">);
    const more = handle.startsWith("twopages");
    return Response.json({ posts: [fakePost(`${n}1`, handle), fakePost(`${n}2`, handle)], nextCursor: more ? "two" : null, hasNext: more } satisfies Omit<XPage, "read" | "usd">);
  }
  if (url.pathname === "/search") {
    const words = (get("query") ?? "").replace(/\s*-?(?:filter|min_faves):\S+/g, "").trim();
    const item = (n: number): TrendItem => ({
      id: `s${n}`, source: "x", title: `Post ${n} about ${words}`, snippet: `Post ${n} about ${words}`, subtitle: "@trailhead", authorName: "Trailhead",
      url: `https://x.com/trailhead/status/${n}`, publishedAt: "2026-11-28T10:00:00.000Z", stats: { likes: 40 + n, retweets: 4, replies: 2, views: 900 },
    });
    return Response.json({ items: [item(1), item(2)], nextCursor: null, hasNext: false });
  }
  if (url.pathname === "/trends") return Response.json([{ name: "#Boots", query: "#Boots", rank: 1, volume: "42.1K posts", volumeValue: 42_100 }] satisfies XTrend[]);
  return new Response("not found", { status: 404 });
}
