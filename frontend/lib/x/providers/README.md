# Live X data

Reading profiles, posts and trends from X is optional, and off until you turn it on. Without it, those parts stay
hidden: looking up a profile, indexing posts by handle, trackers, the X tab in Trends, and the AI chat tools that
read X. Writing, drafts, the calendar, templates, scoring and a voice learned from pasted or uploaded posts all work
without it.

This copy can read X through X's own API (`x-api.ts`). It only reads: nothing here posts, likes, follows or sends
anything on X, and nobody signs in with X.

## Turning it on

1. Make a developer account and an app at [console.x.com](https://console.x.com). X asks what you'll use it for.
2. Buy credits there, and set a spending limit while you're at it. X charges for what it sends.
3. Copy the app's Bearer Token into **Settings → API keys & models → X API (optional)**, or into `.env.local`:

   ```
   X_BEARER_TOKEN=your token
   ```

The hidden pages, tabs and chat tools appear the next time a page is opened. The first step of a new X Master
profile has a button that looks up your account, to see whether the token works. It costs one profile.

To turn it off, set `RANKNEST_X_PROVIDER=off`, or take the token out of `.env.local`. What was read before stays in your
copy until you delete it.

## What it costs

| What X sends | Price |
| --- | --- |
| A post | $0.005 |
| A profile, or the author of a post a search found | $0.010 |
| A list of what's trending | $0.010 |

So reading 50 of an account's posts costs up to $0.26 the first time, and $0.25 after that, because the account's
profile is kept. A search for 10 posts costs up to $0.15. "Not found" and errors cost nothing.

These were X's prices when this was written ([X's pricing page](https://docs.x.com/x-api/getting-started/pricing) has today's),
and X can change them. In the app they're all in `x-api-prices.ts`, so change them there if they do. The most a run can cost is shown
before it starts, and what was really read afterwards.

A search covers the last 7 days, because that's what this part of X's API covers. The pages say so.

## X's rules are yours to follow

The token is yours, so X's [developer agreement and policy](https://developer.x.com/en/developer-terms/agreement-and-policy.html)
is between you and X. Read it. The parts that matter most here:

- **One app for each use.** Make an app for this, and don't share one with something else you run.
- **What's deleted on X is deleted here.** That goes for posts, and for accounts that are closed, suspended or made
  private. **X Master → Settings → Remove a post or person** takes one out of everything your copy keeps.
- **No training.** Don't use what comes from X to train or fine-tune an AI model. The app sends posts to the AI you
  chose, to write for you, and asks it not to keep them where that can be asked. Check your own AI account's settings too.
- **Nothing sensitive.** Don't use posts to work out someone's health, politics, religion, ethnicity, sexuality, money
  trouble, union membership or crimes. The app tells the AI the same.
- **Don't pass posts on.** They're for you. Don't publish or resell what you read, and don't put it in reports for
  others.
- **Small use only.** Paying as you go is meant for small use. Something with a large audience, or for a government, needs
  a different plan from X.

## Adding another service

A provider is one file. Two things change in it if you copy `x-api.ts`: where it asks, and how it reads the answer.

1. **Write the file.** Make `lib/x/providers/example.ts` and export an `XDataProvider` (the type is in
   `lib/x/data-provider.ts`, with a comment on every field):

   ```ts
   import { envValue } from "@/lib/env-file";
   import { XOutOfCreditError, type XDataProvider } from "../data-provider";

   async function ask<T>(path: string): Promise<T> {
     const res = await fetch(`https://api.example.com${path}`, {
       headers: { authorization: `Bearer ${await envValue("EXAMPLE_X_KEY")}` },
       signal: AbortSignal.timeout(30_000),
     });
     if (res.status === 402) throw new XOutOfCreditError("Your Example account is out of credit.");
     if (!res.ok) throw new Error(`Example answered with error ${res.status}.`);
     return (await res.json()) as T;
   }

   export const example: XDataProvider = {
     id: "example",
     label: "Example",
     site: "https://example.com",
     envKeys: ["EXAMPLE_X_KEY"],
     // In US dollars: for a profile, a post, a post's author, a list of trends, and any request at all.
     prices: { profile: 0.001, post: 0.0002, author: 0, trends: 0.001, request: 0 },
     // The fewest posts one request can ask for (an account's, and a search's), and the most.
     pages: { minPosts: 1, minSearch: 1, max: 100 },
     // Whether an account's posts can only be asked for by its id, so its profile has to be read first.
     needsUser: false,
     getUser: async (handle) => { /* return { user, usd }, or { user: null, why, usd } */ },
     getUserPosts: async ({ handle, limit, cursor, includeReplies }) => { /* return { posts, read, usd, nextCursor, hasNext } */ },
     search: async ({ query, type, limit, cursor }) => { /* return { items, read, usd, nextCursor, hasNext } */ },
     getTrends: async (woeid, limit) => { /* return { trends, usd } */ },
   };
   ```

2. **Register it** in `lib/x/providers/index.ts`:

   ```ts
   example: () => import("./example").then((m) => m.example),
   ```

3. **Turn it on.** Put its key in `.env.local`. If there's more than one provider with a key, choose with
   `RANKNEST_X_PROVIDER=example`. Then restart the app.

What the app expects of it:

- **One request for each call, with no retries.** The app asks before it spends, keeps every answer it has paid for, and
  decides itself whether to ask again. A retry inside a method could charge twice.
- **No more than `limit` posts**, and real prices. The app shows the most a run can cost from `prices` and `pages`, and
  adds up the `usd` of every answer.
- **`null` for a count you don't get**, never 0. The same goes for `hourUtc` when only the day is known.
- **Errors people can read.** Throw `XOutOfCreditError` when the account has no credit, and `XReadError` for what the
  service said about the request. Any other error's message is shown as it is, so keep keys and addresses out of it.
- **Expanded links only.** X adds a `t.co` link to every photo and video. Pass links through `offPlatformLinks`, so a
  photo doesn't count as a link. `isRepostText` finds reposts that aren't marked as such, and `tierFor` gives the
  follower band.
- **Terms.** Check that the service, and what you do with it, follow X's terms and the law where you are.

## Testing

`lib/x/__tests__/x-api.test.ts` runs `x-api.ts` against a small server on this computer, and
`lib/x/__tests__/fakeProvider.ts` is a complete provider with made-up data that the app's other tests use. No test
contacts X or needs a token. Test your own mapping the same way, with an answer you made up.
