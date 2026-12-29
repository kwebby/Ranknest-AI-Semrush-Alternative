/**
 * Live data from X, behind one interface.
 *
 * X has no free way to read profiles and posts. This copy can read them through X's own API, with a token
 * its user pays X for (./providers/x-api). Until that's set, everything that needs live data is off. Off
 * means it isn't shown, and isn't offered to the AI. Writing, drafts, the calendar, templates, scoring and
 * a voice learned from pasted posts don't use this file.
 *
 * To add another service, see lib/x/providers/README.md. Everything in the app that reads X goes through
 * here, so what someone has removed from this copy (./removed) never comes back in an answer.
 *
 * Server-only.
 */

import { envValue } from "@/lib/env-file";
import type { TrendItem } from "@/lib/trends/types";
import { X_PROVIDERS } from "./providers";
import { refuseRemoved, withoutRemoved } from "./removed";
import { roundUsd, type XPage, type XPost, type XReading, type XTrend, type XUser } from "./shapes";

export * from "./shapes";

export interface XSearch {
  /** May carry the search words people type on X, such as `-filter:replies`, `filter:media` or `min_faves:100`. */
  query: string;
  type: "Top" | "Latest";
  /** How many posts to ask for. Never more: each one can cost money. */
  limit: number;
  cursor?: string;
}

export interface XSearchPage {
  /** `source: "x"`, with the post's text in `snippet`, `@handle` in `subtitle`, and its counts in `stats`. */
  items: TrendItem[];
  /** How many posts were sent and charged for. */
  read: number;
  /** What this answer cost, in US dollars. */
  usd: number;
  nextCursor: string | null;
  hasNext: boolean;
}

/** A profile, or in words why there's none to show. */
export type XProfileRead = { user: XUser; why?: undefined; usd: number } | { user: null; why: string; usd: number };

export interface XTrendsRead {
  trends: XTrend[];
  usd: number;
}

/**
 * One X data service. Each method makes one request, says what it cost, and throws when it fails:
 * XOutOfCreditError when the account has no credit, XReadError for what X said about the request, any other
 * error with a message people can read. Don't retry inside a method, as the app keeps every answer it has
 * paid for and decides itself whether to ask again.
 */
export interface XDataProvider extends XReading {
  /** What RANKNEST_X_PROVIDER can be set to. */
  id: string;
  /** The name people know it by. */
  label: string;
  /** Where its account and prices are, for a link. */
  site: string;
  /** The environment values it needs, such as an API key. It's on once all of them are set. */
  envKeys: readonly string[];
  /** How far back a search looks, in days, when that's not everything. The pages say so. */
  searchDays?: number;

  /** A public account's profile. `handle` has no @. */
  getUser(handle: string): Promise<XProfileRead>;
  /** One page of an account's posts, newest first, without reposts if the service can leave them out. `user` is there when `needsUser` is true. */
  getUserPosts(o: { handle: string; user?: XUser | null; limit: number; cursor?: string; includeReplies?: boolean }): Promise<XPage>;
  /** One post by its id, or null when it's gone. Nothing asks for this yet, so it can be left out. */
  getPost?(id: string): Promise<XPost | null>;
  search(o: XSearch): Promise<XSearchPage>;
  /** What's trending in a place, by its WOEID (lib/trends/countries.ts). */
  getTrends(woeid: number, limit: number): Promise<XTrendsRead>;
}

export const X_PROVIDER_ENV = "RANKNEST_X_PROVIDER";
export const X_DATA_GUIDE = "lib/x/providers/README.md";
/** What RANKNEST_X_PROVIDER is set to for no live X data at all, whatever keys there are. */
export const X_PROVIDER_OFF = "off";
export const X_DATA_OFF = "Live X data is optional, and off in this copy. It needs an X API token of your own, which goes in Settings → API keys.";

/** Live X data is off: no provider is chosen, or it's missing a key. Nothing was asked for or charged. */
export class XNotConfiguredError extends Error {
  readonly code = "x_not_configured";
  constructor(message = X_DATA_OFF) {
    super(message);
    this.name = "XNotConfiguredError";
  }
}

/** The provider's account works but has no credit. People can fix that, so it isn't a plain failure. */
export class XOutOfCreditError extends Error {
  readonly code = "x_out_of_credit";
  constructor(message = "Your X data account is out of credit.") {
    super(message);
    this.name = "XOutOfCreditError";
  }
}

export type XDataState =
  | { provider: XDataProvider; why: null }
  /** `why` is what to say about it. */
  | { provider: null; why: string };

async function missingKeys(provider: XDataProvider): Promise<string[]> {
  const missing: string[] = [];
  for (const key of provider.envKeys) if (!(await envValue(key))?.trim()) missing.push(key);
  return missing;
}

/** What someone removed from this copy is never asked for again, and never comes back among other posts. */
function guarded(p: XDataProvider): XDataProvider {
  return {
    ...p,
    async getUser(handle) {
      await refuseRemoved(handle);
      const read = await p.getUser(handle);
      if (read.user) await refuseRemoved(read.user.handle, read.user.id);
      return read;
    },
    async getUserPosts(o) {
      await refuseRemoved(o.handle, o.user?.id);
      const page = await p.getUserPosts(o);
      return { ...page, posts: await withoutRemoved(page.posts) };
    },
    async search(o) {
      const page = await p.search(o);
      return { ...page, items: await withoutRemoved(page.items) };
    },
    getTrends: (woeid, limit) => p.getTrends(woeid, limit),
    ...(p.getPost
      ? {
          async getPost(id: string) {
            const [asked] = await withoutRemoved([{ id }]);
            const post = asked ? await p.getPost!(id) : null;
            return post && ((await withoutRemoved([post]))[0] ?? null);
          },
        }
      : {}),
  };
}

/**
 * The provider that's on, or why there's none. Asking is free: it only reads settings. A provider is on once
 * its keys are set. RANKNEST_X_PROVIDER picks one when there are several, or turns them all "off".
 */
export async function xDataState(): Promise<XDataState> {
  const id = (await envValue(X_PROVIDER_ENV))?.trim();
  if (id?.toLowerCase() === X_PROVIDER_OFF) return { provider: null, why: `Live X data is turned off in this copy (${X_PROVIDER_ENV} is set to "${X_PROVIDER_OFF}").` };
  if (!id) {
    for (const load of Object.values(X_PROVIDERS)) {
      const provider = await load();
      if (provider.envKeys.length && !(await missingKeys(provider)).length) return { provider: guarded(provider), why: null };
    }
    return { provider: null, why: X_DATA_OFF };
  }
  const load = Object.hasOwn(X_PROVIDERS, id) ? X_PROVIDERS[id] : null;
  if (!load) return { provider: null, why: `${X_PROVIDER_ENV} is set to "${id.slice(0, 60)}", and this copy has no X data provider by that name.` };
  const provider = await load();
  const missing = await missingKeys(provider);
  if (missing.length) return { provider: null, why: `Live X data is off until ${missing.join(" and ")} ${missing.length === 1 ? "is" : "are"} set for ${provider.label}.` };
  return { provider: guarded(provider), why: null };
}

/** The provider that's on, or null. */
export const xData = async (): Promise<XDataProvider | null> => (await xDataState()).provider;

/** The provider that's on. Throws XNotConfiguredError without one, before anything is asked for. */
export async function needXData(): Promise<XDataProvider> {
  const { provider, why } = await xDataState();
  if (!provider) throw new XNotConfiguredError(why);
  return provider;
}

/**
 * An account's latest posts, a page at a time, until `limit` have been sent or there are no more. It never
 * asks for more than `limit` in all, so it can't cost more than postsUsd() says.
 */
export async function recentPosts(x: XReading, limit: number, readPage: (o: { limit: number; cursor?: string }) => Promise<XPage>): Promise<{ posts: XPost[]; pages: number; usd: number }> {
  const posts: XPost[] = [];
  let cursor: string | undefined;
  let [pages, read, usd] = [0, 0, 0];
  // A page can come back short, or empty, with more after it. But a cursor that never ends must not run on.
  const most = x.prices.request ? Math.ceil(limit / x.pages.max) : 10;
  // The last few are left out when a request can't ask for so few.
  while (pages < most && limit - read >= x.pages.minPosts) {
    const page = await readPage({ limit: Math.min(limit - read, x.pages.max), cursor });
    pages += 1;
    read += page.read;
    usd += page.usd;
    posts.push(...page.posts);
    if (!page.hasNext || !page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return { posts: posts.slice(0, limit), pages, usd: roundUsd(usd) };
}
