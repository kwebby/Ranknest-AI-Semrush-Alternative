// X's own API (../providers/x-api), against a small server on this computer that answers in its shapes, with
// made-up accounts and posts. Real requests leave the provider and arrive here, so these tests see exactly
// what X would: the address, the parameters and the token. X itself is never contacted.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-x-api-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
for (const key of ["RANKNEST_X_PROVIDER", "X_BEARER_TOKEN", "RANKNEST_X_API_TEST_URL", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "AI_PROVIDER", "AI_MODEL"]) delete process.env[key];

const { pg } = await import("../../db/pg");
const data = await import("../data-provider");
const { apiQuery, xApi } = await import("../providers/x-api");
const { accountPosts } = await import("../people");
const { postsUsd, priceList, searchUsd } = await import("../shapes");
const profiles = await import("../profiles");

type Handler = (req: NextRequest) => Promise<Response>;
const route = async (name: string) => (await import(`../../../app/api/${name}/route`)) as Record<string, Handler>;
const R = {
  provider: await route("x/provider"), status: await route("x/provider-status"), index: await route("x/index"), accounts: await route("x/accounts"), preview: await route("x/preview"),
  posts: await route("trends/x"), topics: await route("trends/x/trends"),
};

const TOKEN = "test-x-token";
const P = "x:@kelmio";

interface Asked { path: string; params: Record<string, string>; auth: string | undefined; method: string | undefined }
const asked: Asked[] = [];
type Answer = { status?: number; body?: unknown; headers?: Record<string, string> };
/** What the server says instead of its usual answer. */
let instead: ((asked: Asked) => Answer | null) | null = null;

const problem = (kind: string, over: object = {}) => ({ type: `https://api.x.com/2/problems/${kind}`, title: "Problem", detail: "A made-up problem.", ...over });

const ACCOUNTS: Record<string, string> = { kelmio: "1001", trailhead: "1002", quiet: "1003" };
const userOf = (username: string, id = ACCOUNTS[username] ?? "1009") => ({
  id, username, name: `Name of ${username}`, description: "Boots &amp; maps", profile_image_url: `https://pictures.example/${username}.jpg`, verified: true,
  public_metrics: { followers_count: 30_000, following_count: 80, post_count: 400 },
});
const postOf = (n: number, over: object = {}) => ({
  id: String(5000 + n), text: `Post ${n} about boots`, created_at: "2026-12-01T10:20:30.000Z", conversation_id: String(5000 + n), lang: "en",
  public_metrics: { like_count: 10 + n, repost_count: n, reply_count: 1, quote_count: 0, bookmark_count: 2, impression_count: 900 }, ...over,
});

function usual({ path: p, params }: Asked): Answer {
  const profile = /^\/2\/users\/by\/username\/(\w+)$/.exec(p);
  if (profile) return ACCOUNTS[profile[1].toLowerCase()] ? { body: { data: userOf(profile[1].toLowerCase()) } } : { body: { errors: [problem("resource-not-found", { title: "Not Found Error" })] } };
  if (/^\/2\/users\/\d+\/tweets$/.test(p)) {
    // 230 posts, however many are asked for at a time.
    const from = Number(params.pagination_token ?? 0);
    const to = Math.min(from + Number(params.max_results), 230);
    return { body: { data: Array.from({ length: to - from }, (_, i) => postOf(from + i)), meta: to < 230 ? { next_token: String(to) } : {} } };
  }
  if (p === "/2/tweets/search/recent") {
    const n = Number(params.max_results);
    return { body: {
      data: Array.from({ length: n }, (_, i) => postOf(i, { author_id: i % 2 ? "1001" : "1002" })), includes: { users: [userOf("kelmio"), userOf("trailhead")] },
      meta: { next_token: "more" },
    } };
  }
  if (p.startsWith("/2/trends/by/woeid/")) return { body: { data: Array.from({ length: Number(params.max_trends) }, (_, i) => ({ trend_name: `#Boots${i + 1}`, tweet_count: 42_100 })) } };
  return { status: 404, body: problem("resource-not-found") };
}

const listen = (answer: (req: IncomingMessage, res: ServerResponse) => void): Promise<Server> =>
  new Promise((done) => { const s = createServer(answer); s.listen(0, "127.0.0.1", () => done(s)); });
const urlOf = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;

let server: Server;
const on = () => Object.assign(process.env, { X_BEARER_TOKEN: TOKEN, RANKNEST_X_API_TEST_URL: urlOf(server) });
const off = () => { for (const key of ["X_BEARER_TOKEN", "RANKNEST_X_API_TEST_URL", "RANKNEST_X_PROVIDER"]) delete process.env[key]; };
const forgetWaits = () => (globalThis as { __rnXApiWaits?: Map<string, number> }).__rnXApiWaits?.clear();

const get = (query = "") => new NextRequest(`http://localhost:7171/api/x?${query}`, { headers: { host: "localhost:7171" } });
const post = (body: unknown) => new NextRequest("http://localhost:7171/api/x", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", host: "localhost:7171" } });
const read = async (res: Promise<Response>) => { const r = await res; return { status: r.status, body: (await r.json()) as Record<string, any> }; };
const kelmio = async () => (await xApi.getUser("kelmio")).user!;

before(async () => {
  server = await listen((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    const one: Asked = { path: url.pathname, params: Object.fromEntries(url.searchParams), auth: req.headers.authorization, method: req.method };
    asked.push(one);
    const { status = 200, body, headers = {} } = instead?.(one) ?? usual(one);
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(typeof body === "string" ? body : JSON.stringify(body ?? {}));
  });
  await profiles.saveProfile(P, { name: "Kelmio", handle: "kelmio", niche: "Boots" } as never);
});
beforeEach(() => {
  on();
  forgetWaits();
  asked.length = 0;
  instead = null;
});
after(async () => {
  off();
  server.close();
  const { whenIngestIdle } = await import("../../brain/ingest");
  await whenIngestIdle().catch(() => undefined);
  await ((await pg().catch(() => null)) as { end(): Promise<void> } | null)?.end().catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true });
});

describe("turning it on and off", () => {
  it("is on once its token is set, and off without one or when it's turned off", async () => {
    assert.equal((await data.xData())?.label, "X's API");
    delete process.env.X_BEARER_TOKEN;
    assert.deepEqual(await data.xDataState(), { provider: null, why: data.X_DATA_OFF });
    process.env.RANKNEST_X_PROVIDER = "x-api";
    assert.equal((await data.xDataState()).why, "Live X data is off until X_BEARER_TOKEN is set for X's API.");
    process.env.X_BEARER_TOKEN = TOKEN;
    assert.equal((await data.xData())?.id, "x-api");
    process.env.RANKNEST_X_PROVIDER = "off";
    assert.match((await data.xDataState()).why!, /^Live X data is turned off in this copy/);
    delete process.env.RANKNEST_X_PROVIDER;
    assert.deepEqual(asked, [], "asking whether it's on is free");
  });

  it("the pages get its prices and never the token", async () => {
    const { body } = await read(R.provider.GET(get()));
    assert.deepEqual(body, {
      on: true, label: "X's API", site: "https://console.x.com", searchDays: 7, needsUser: true,
      prices: { profile: 0.01, post: 0.005, author: 0.01, trends: 0.01, request: 0 }, pages: { minPosts: 5, minSearch: 10, max: 100 },
    });
    assert.equal(priceList(xApi), "$0.005 a post, $0.01 for its author in a search, $0.01 a profile, $0.01 for what's trending");
    const { body: check } = await read(R.status.GET(get("again=1")));
    assert.ok(!JSON.stringify([body, check]).includes(TOKEN));
  });
});

describe("in Settings", () => {
  it("saving the token there turns it on without a restart, and Settings never gives it back", async () => {
    const env = await route("settings/env");
    delete process.env.X_BEARER_TOKEN;
    assert.equal((await read(R.provider.GET(get()))).body.on, false);
    try {
      const saved = await read(env.POST(post({ xApi: ` ${TOKEN} ` })));
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      const shown = await read(env.GET(get()));
      assert.equal(shown.body.present.X_BEARER_TOKEN, true);
      assert.ok(!JSON.stringify([saved.body, shown.body]).includes(TOKEN));
      assert.equal((await read(R.provider.GET(get()))).body.on, true);
      await xApi.getUser("kelmio");
      assert.equal(asked.at(-1)!.auth, `Bearer ${TOKEN}`);
    } finally {
      rmSync(process.env.SEOFY_CONFIG_PATH!, { force: true });
      delete process.env.X_BEARER_TOKEN;
    }
  });

  it("onboarding doesn't ask for it", () => {
    const code = readFileSync(path.resolve(import.meta.dirname, "../../../components/Onboarding.tsx"), "utf8");
    assert.doesNotMatch(code, /X_BEARER_TOKEN|xApi|console\.x\.com/);
  });
});

describe("where the token goes", () => {
  it("to X, as an app's token, and only to read", async () => {
    await xApi.getUser("@kelmio");
    assert.deepEqual([asked[0].auth, asked[0].method, asked[0].path], [`Bearer ${TOKEN}`, "GET", "/2/users/by/username/kelmio"]);
    assert.ok(!JSON.stringify(asked[0].params).includes(TOKEN), "never in the address");
    // Copied with the word in front of it, as X's own examples show it.
    process.env.X_BEARER_TOKEN = `Bearer ${TOKEN}`;
    await xApi.getUser("kelmio");
    assert.equal(asked[1].auth, `Bearer ${TOKEN}`);
  });

  it("a test address that isn't this computer is refused, and nothing is sent", async () => {
    const real = globalThis.fetch;
    let sent = 0;
    globalThis.fetch = (async () => { sent += 1; throw new Error("nothing may leave"); }) as typeof fetch;
    // Built from parts, so a secret scanner doesn't take it for a real one.
    const withLogin = `http://${["user", "word"].join(":")}${"@"}127.0.0.1:9000`;
    try {
      for (const bad of ["https://example.com", "http://example.com", "http://127.0.0.1.example.com", "http://localhost.example.com", "https://127.0.0.1:9000", withLogin, "http://10.0.0.5", "http://0.0.0.0:9000", "file:///etc/hosts", "127.0.0.1:9000", "nonsense"]) {
        process.env.RANKNEST_X_API_TEST_URL = bad;
        await assert.rejects(xApi.getUser("kelmio"), (e: Error) => /can only be an address on this computer/.test(e.message) && !e.message.includes(TOKEN), bad);
      }
      assert.equal(sent, 0);
      // Without a test address it's X's own, and nothing else can change that.
      delete process.env.RANKNEST_X_API_TEST_URL;
      let to = "";
      globalThis.fetch = (async (input: URL) => { to = String(input); return Response.json({ data: userOf("kelmio") }); }) as unknown as typeof fetch;
      await xApi.getUser("kelmio");
      assert.ok(to.startsWith("https://api.x.com/2/users/by/username/kelmio?"), to);
    } finally {
      globalThis.fetch = real;
    }
  });

  it("isn't sent on when an answer points somewhere else", async () => {
    const got: (string | undefined)[] = [];
    const other = await listen((req, res) => { got.push(req.headers.authorization); res.end("{}"); });
    try {
      for (const status of [301, 302, 307, 308]) {
        instead = () => ({ status, headers: { location: `${urlOf(other)}/2/users/by/username/kelmio` } });
        await assert.rejects(xApi.getUser("kelmio"), new RegExp(`X answered with error ${status}\\.`));
      }
      assert.deepEqual(got, []);
    } finally {
      other.close();
    }
  });

  it("isn't in any error, even when X repeats it or it can't be sent", async () => {
    instead = () => ({ status: 400, body: { errors: [{ message: `Bad request with ${TOKEN} in it.` }] } });
    await assert.rejects(xApi.search({ query: "boots", type: "Top", limit: 10 }), (e: Error) => e.message === "X couldn't read this request: Bad request with … in it. Nothing was charged.");
    process.env.X_BEARER_TOKEN = "test x token\nwith a line";
    await assert.rejects(xApi.getUser("kelmio"), (e: Error) => /can't have/.test(e.message) && !/with a line/.test(e.message));
    assert.equal(asked.length, 1);
  });
});

describe("a profile", () => {
  it("is read by its name, for a cent", async () => {
    const { user, usd } = await xApi.getUser("kelmio");
    assert.deepEqual(user, {
      id: "1001", handle: "kelmio", displayName: "Name of kelmio", avatarUrl: "https://pictures.example/kelmio.jpg", bio: "Boots & maps", followers: 30_000, following: 80, statuses: 400,
      isVerified: true, tier: "25K-100K (mid)",
    });
    assert.equal(usd, 0.01);
  });

  it("reads the older name for the number of posts too", async () => {
    instead = () => ({ body: { data: { ...userOf("kelmio"), public_metrics: { followers_count: 5, following_count: 1, tweet_count: 77 } } } });
    assert.equal((await kelmio()).statuses, 77);
  });

  it("says why there's none, and what that cost", async () => {
    for (const [answer, why, usd] of [
      [{ body: { errors: [problem("resource-not-found")] } }, "X has no account named @kelmio.", 0],
      [{ status: 404, body: problem("resource-not-found") }, "X has no account named @kelmio.", 0],
      [{ body: { errors: [problem("user-suspended")] } }, "@kelmio is suspended on X.", 0],
      [{ body: { errors: [problem("resource-not-found", { detail: "User has been suspended: [kelmio]." })] } }, "@kelmio is suspended on X.", 0],
      [{ status: 403, body: problem("user-deactivated") }, "@kelmio has been closed on X.", 0],
      // The profile was sent, so it was charged for.
      [{ body: { data: { ...userOf("kelmio"), protected: true } } }, "@kelmio is protected on X, so its posts can't be read.", 0.01],
    ] as [Answer, string, number][]) {
      instead = () => answer;
      assert.deepEqual(await xApi.getUser("kelmio"), { user: null, why, usd });
    }
    asked.length = 0;
    assert.match((await xApi.getUser("not/a handle")).why!, /isn't an X handle/);
    assert.deepEqual(asked, [], "and a name no account can have isn't asked about");
  });
});

describe("an account's posts", () => {
  it("are asked for by its id, without reposts, and for no quoted posts", async () => {
    const user = await kelmio();
    asked.length = 0;
    const page = await xApi.getUserPosts({ handle: "kelmio", user, limit: 25 });
    assert.equal(asked[0].path, "/2/users/1001/tweets");
    assert.deepEqual([asked[0].params.max_results, asked[0].params.exclude, asked[0].params.expansions], ["25", "retweets,replies", "attachments.media_keys"]);
    assert.ok(asked[0].params["post.fields"].split(",").includes("note_post"));
    assert.doesNotMatch(JSON.stringify(asked[0].params), /referenced/, "each one would cost like a post");
    assert.deepEqual([page.posts.length, page.read, page.usd, page.hasNext, page.nextCursor], [25, 25, 0.125, true, "25"]);
    await xApi.getUserPosts({ handle: "kelmio", user, limit: 25, cursor: "25", includeReplies: true });
    assert.deepEqual([asked[1].params.pagination_token, asked[1].params.exclude], ["25", "retweets"]);
  });

  it("have the same shape whether X uses its new names or the older ones", async () => {
    const user = await kelmio();
    const long = "A long post. ".repeat(40).trim();
    const shared = { text: "A long post…", attachments: { media_keys: ["m1", "m2"] }, conversation_id: "1", entities: { urls: [{ expanded_url: "https://kelmio.example/wax" }, { expanded_url: "https://x.com/kelmio/status/1/photo/1" }] } };
    const counts = { like_count: 9, reply_count: 2, quote_count: 3, bookmark_count: 4, impression_count: 500 };
    const news = postOf(1, { ...shared, note_post: { text: long }, public_metrics: { ...counts, repost_count: 7 }, referenced_posts: [{ type: "replied_to", id: "1" }] });
    const older = postOf(1, { ...shared, note_tweet: { text: long }, public_metrics: { ...counts, retweet_count: 7 }, referenced_tweets: [{ type: "replied_to", id: "1" }] });
    const media = [{ media_key: "m1", type: "photo", url: "https://pictures.example/1.jpg" }, { media_key: "m2", type: "photo", url: "https://pictures.example/2.jpg" }];
    instead = () => ({ body: { data: [news, older], includes: { media } } });
    const { posts: [a, b] } = await xApi.getUserPosts({ handle: "kelmio", user, limit: 10 });
    assert.deepEqual(a, b);
    assert.deepEqual([a.text, a.likeCount, a.retweetCount, a.replyCount, a.quoteCount, a.bookmarkCount, a.viewCount], [long, 9, 7, 2, 3, 4, 500]);
    assert.deepEqual([a.isReply, a.inReplyToId, a.isRetweet, a.mediaKind, a.media.length, a.extLinks, a.hourUtc], [true, "1", false, "carousel", 2, ["https://kelmio.example/wax"], 10]);
    assert.deepEqual([a.url, a.handle, a.authorId, a.authorFollowers], ["https://x.com/kelmio/status/5001", "kelmio", "1001", 30_000]);
  });

  it("keep the author's exact words, and a count X doesn't send stays unknown", async () => {
    const user = await kelmio();
    instead = () => ({ body: { data: [
      postOf(1, { text: "Wax &gt; oil &amp; &amp;lt; water\n\n  twice", public_metrics: undefined }),
      postOf(2, { text: "RT @trailhead: Laces first." }), postOf(3, { referenced_posts: [{ type: "reposted", id: "1" }] }), postOf(4, { referenced_tweets: [{ type: "retweeted", id: "1" }] }),
    ] } });
    const { posts } = await xApi.getUserPosts({ handle: "kelmio", user, limit: 10 });
    assert.equal(posts[0].text, "Wax > oil & &lt; water\n\n  twice");
    assert.deepEqual([posts[0].likeCount, posts[0].viewCount], [null, null]);
    assert.deepEqual(posts.map((p) => p.isRetweet), [false, true, true, true]);
  });

  it("exactly as many as were asked for are bought, and the price shown first is the most it can be", async () => {
    for (const [limit, sizes] of [[25, ["25"]], [50, ["50"]], [100, ["100"]], [230, ["100", "100", "30"]]] as [number, string[]][]) {
      await (await pg())!.query("DELETE FROM x_people");
      asked.length = 0;
      const got = await accountPosts(xApi, { handle: "kelmio", limit });
      assert.deepEqual([got.posts.length, got.usd], [limit, postsUsd(xApi, limit)], String(limit));
      assert.deepEqual(asked.filter((a) => a.path.endsWith("/tweets")).map((a) => a.params.max_results), sizes);
    }
    assert.deepEqual([postsUsd(xApi, 25), postsUsd(xApi, 50), postsUsd(xApi, 100), postsUsd(xApi, 50, true)], [0.135, 0.26, 0.51, 0.25]);
  });

  it("the account's id is kept, so the next time costs no second profile", async () => {
    await (await pg())!.query("DELETE FROM x_people");
    await accountPosts(xApi, { handle: "Kelmio", limit: 10 });
    assert.deepEqual(asked.map((a) => a.path), ["/2/users/by/username/Kelmio", "/2/users/1001/tweets"]);
    asked.length = 0;
    const again = await accountPosts(xApi, { handle: "@kelmio", limit: 10 });
    assert.deepEqual([asked.map((a) => a.path), again.usd], [["/2/users/1001/tweets"], 0.05]);
  });

  it("an account that has gone is said in words, and looked up again the next time", async () => {
    await accountPosts(xApi, { handle: "kelmio", limit: 10 });
    for (const [kind, words] of [["user-suspended", /@kelmio is suspended on X\./], ["not-authorized-for-resource", /@kelmio is protected on X/], ["resource-not-found", /X has no account named @kelmio\./]] as [string, RegExp][]) {
      instead = (a) => (a.path.endsWith("/tweets") ? { body: { errors: [problem(kind)] } } : null);
      await assert.rejects(accountPosts(xApi, { handle: "kelmio", limit: 10 }), (e: InstanceType<typeof data.XReadError>) => e.code === "gone" && words.test(e.message) && /You can remove it in X Master → Settings\./.test(e.message));
      asked.length = 0;
      instead = null;
      await accountPosts(xApi, { handle: "kelmio", limit: 10 });
      assert.equal(asked[0].path, "/2/users/by/username/kelmio", kind);
    }
  });

  it("an account without posts is no error", async () => {
    const user = await kelmio();
    instead = () => ({ body: { meta: { result_count: 0 } } });
    assert.deepEqual(await xApi.getUserPosts({ handle: "kelmio", user, limit: 10 }), { posts: [], read: 0, usd: 0, nextCursor: null, hasNext: false });
  });
});

describe("a search", () => {
  it("asks for what's shown, in the order that was picked, and counts the posts and authors that came", async () => {
    const page = await xApi.search({ query: "boots", type: "Top", limit: 10 });
    assert.deepEqual([asked[0].path, asked[0].params.query, asked[0].params.max_results, asked[0].params.sort_order], ["/2/tweets/search/recent", "boots -is:retweet", "10", "relevancy"]);
    assert.equal(asked[0].params.expansions, "author_id,attachments.media_keys");
    assert.deepEqual([page.items.length, page.read, page.usd, page.nextCursor], [10, 10, 0.07, "more"], "ten posts by two people");
    assert.equal(searchUsd(xApi, 10), 0.15, "the most it could have been: ten posts by ten people");
    await xApi.search({ query: "boots", type: "Latest", limit: 10, cursor: "more" });
    assert.deepEqual([asked[1].params.sort_order, asked[1].params.next_token], ["recency", "more"]);
  });

  it("a card has its author's name, picture and link, and the post's own words", async () => {
    const { items: [a] } = await xApi.search({ query: "boots", type: "Top", limit: 10 });
    assert.deepEqual([a.subtitle, a.authorName, a.avatar, a.authorId, a.verified], ["@trailhead", "Name of trailhead", "https://pictures.example/trailhead.jpg", "1002", true]);
    assert.deepEqual([a.url, a.snippet, a.publishedAt, a.stats!.likes, a.stats!.retweets], ["https://x.com/trailhead/status/5000", "Post 0 about boots", "2026-12-01T10:20:30.000Z", 10, 0]);
    instead = () => ({ body: { data: [postOf(1, { author_id: "1777" })] } });
    const { items: [unknown] } = await xApi.search({ query: "boots", type: "Top", limit: 10 });
    assert.deepEqual([unknown.url, unknown.subtitle, unknown.authorId], ["https://x.com/i/status/5001", undefined, "1777"]);
  });

  it("the words people type are put in the API's own", () => {
    for (const [typed, sent] of [
      ["boots", "boots -is:retweet"],
      ["boots filter:media -filter:replies min_faves:50", "boots has:media -is:reply min_likes:50 -is:retweet"],
      ["boots min_retweets:5 filter:verified", "boots min_reposts:5 is:verified -is:retweet"],
      ["boots OR tents -filter:replies", "(boots OR tents) -is:reply -is:retweet"],
      ['"filter:media OR not" wax', '"filter:media OR not" wax -is:retweet'],
      ["(boots OR tents) from:kelmio", "((boots OR tents) from:kelmio) -is:retweet"],
      ["boots -filter:retweets", "boots -is:retweet"],
      ["boots is:retweet", "boots is:retweet"],
      ["from:kelmio", "from:kelmio -is:retweet"],
    ]) assert.equal(apiQuery(typed), sent, typed);
  });

  it("one that's too long for X isn't sent", async () => {
    await assert.rejects(xApi.search({ query: "boots ".repeat(100), type: "Top", limit: 10 }), /up to 512 characters/);
    assert.deepEqual(asked, []);
  });
});

describe("what's trending", () => {
  it("is one request for a cent, with either name for the count", async () => {
    const { trends, usd } = await xApi.getTrends(23424977, 20);
    assert.deepEqual([asked[0].path, asked[0].params.max_trends, trends.length, usd], ["/2/trends/by/woeid/23424977", "20", 20, 0.01]);
    assert.deepEqual(trends[0], { name: "#Boots1", query: "#Boots1", rank: 1, volume: "42.1K posts", volumeValue: 42_100 });
    instead = () => ({ body: { data: [{ trend_name: "Wax", post_count: 900 }, { trend_name: "Laces" }] } });
    assert.deepEqual((await xApi.getTrends(1, 2)).trends.map((t) => [t.name, t.volumeValue, t.volume]), [["Wax", 900, "900 posts"], ["Laces", null, null]]);
  });
});

describe("when X says no", () => {
  const search = () => xApi.search({ query: "boots", type: "Top", limit: 10 });

  it("too often: says how long to wait, and doesn't ask again before then", async () => {
    const soon = Math.ceil(Date.now() / 1000) + 290;
    for (const [headers, minutes] of [[{ "x-rate-limit-reset": String(soon) }, "5 minutes"], [{ "retry-after": "120" }, "2 minutes"], [{}, "a minute"], [{ "x-rate-limit-reset": "1" }, "a minute"]] as [Record<string, string>, string][]) {
      forgetWaits();
      asked.length = 0;
      instead = () => ({ status: 429, body: { type: "about:blank", title: "Too Many Requests" }, headers });
      const refused = (e: InstanceType<typeof data.XReadError>) => e.code === "wait" && e.message === `X limits how often an app can search. Try again in ${minutes}. Nothing was charged.`;
      await assert.rejects(search(), refused);
      instead = null;
      await assert.rejects(search(), refused);
      assert.equal(asked.length, 1, "the second one never left");
      // Each kind of request has a limit of its own, and so does each token.
      await xApi.getUser("kelmio");
      process.env.X_BEARER_TOKEN = "test-other-token";
      await search();
      process.env.X_BEARER_TOKEN = TOKEN;
    }
  });

  it("no credit, or a limit that was reached: said as that, with nothing charged", async () => {
    for (const [answer, words] of [
      [{ status: 402, body: {} }, /out of credit\. Nothing was charged/], [{ status: 403, body: problem("credits-depleted") }, /out of credit\. Nothing was charged/],
      [{ status: 429, body: problem("usage-capped") }, /reached its spending or usage limit\. Nothing was charged/], [{ status: 403, body: problem("spend-cap-reached") }, /reached its spending or usage limit\. Nothing was charged/],
    ] as [Answer, RegExp][]) {
      instead = () => answer;
      await assert.rejects(search(), (e: Error) => e instanceof data.XOutOfCreditError && words.test(e.message));
    }
    instead = null;
    assert.equal((await search()).items.length, 10, "and a cap isn't mistaken for asking too often");
  });

  it("a wrong token, an app that isn't allowed, and X's own trouble", async () => {
    for (const [answer, words] of [
      [{ status: 401, body: problem("unsupported-authentication") }, /X didn't accept the API token\. Check it in Settings → API keys\./],
      [{ status: 403, body: problem("client-forbidden") }, /this token's app can't use the API/],
      [{ status: 403, body: "<html>no</html>" }, /X didn't allow this request\./],
      [{ status: 503, body: "down" }, /X is having a problem \(error 503\)\. Nothing was charged\. Try again later\./],
    ] as [Answer, RegExp][]) {
      instead = () => answer;
      await assert.rejects(search(), (e: Error) => words.test(e.message) && !e.message.includes(TOKEN));
    }
  });

  it("an answer that was cut off may have been charged for, so it doesn't say it wasn't", async () => {
    instead = () => ({ body: '{"data": [' });
    await assert.rejects(search(), (e: Error) => e instanceof TypeError && !/Nothing was charged/.test(e.message));
  });
});

describe("through the app", () => {
  it("indexing an account: 50 posts unless told otherwise, and what was read is what it says it cost", async () => {
    await (await pg())!.query("DELETE FROM x_people");
    const { status, body } = await read(R.index.POST(post({ property: P, handle: "quiet" })));
    assert.deepEqual([status, body.fetched, body.indexed, body.usd], [200, 50, 50, 0.26], JSON.stringify(body).slice(0, 300));
    assert.deepEqual(asked.map((a) => [a.path, a.params.max_results]), [["/2/users/by/username/quiet", undefined], ["/2/users/1003/tweets", "50"]]);
    asked.length = 0;
    const more = await read(R.index.POST(post({ property: P, handle: "quiet", limit: 100 })));
    assert.deepEqual([more.body.fetched, more.body.usd, asked.length], [100, 0.5, 1]);
  });

  it("an account that doesn't exist: X's reason, no charge, and nothing is indexed", async () => {
    const { status, body } = await read(R.index.POST(post({ property: P, handle: "nobody_here" })));
    assert.deepEqual([status, body.fetched, body.indexed, body.usd, body.message], [200, 0, 0, 0, "X has no account named @nobody_here."]);
    assert.equal(asked.length, 1);
  });

  it("a preview reads ten", async () => {
    const { body } = await read(R.preview.GET(get(`property=${encodeURIComponent(P)}&topic=boots`)));
    assert.deepEqual([body.posts.length, asked.map((a) => a.params.max_results)], [10, ["10"]]);
  });

  it("Trends: ten posts at a time, with X's reason when it says no", async () => {
    const { body } = await read(R.posts.GET(get("q=boots&noreplies=1&minfaves=50&type=Latest")));
    assert.equal(body.items.length, 10);
    assert.deepEqual([asked[0].params.query, asked[0].params.max_results, asked[0].params.sort_order], ["boots -is:reply min_likes:50 -is:retweet", "10", "recency"]);
    instead = () => ({ status: 429, body: {}, headers: { "retry-after": "60" } });
    const no = await read(R.posts.GET(get("q=tents")));
    assert.ok(no.status >= 400);
    assert.match(no.body.message ?? no.body.error, /X limits how often an app can search/);
  });

  it("what's trending is read once for a place, however often it's looked at", async () => {
    const first = await read(R.topics.GET(get("country=United%20States")));
    const second = await read(R.topics.GET(get("country=United%20States")));
    assert.ok(first.body.trends.length > 0, JSON.stringify(first.body));
    assert.deepEqual([second.body.trends.length, asked.length], [first.body.trends.length, 1]);
  });

  it("the check in the first step of a profile says what's wrong with a token", async () => {
    process.env.X_BEARER_TOKEN = "test-wrong-token";
    instead = () => ({ status: 401, body: {} });
    const { body } = await read(R.status.GET(get("again=1")));
    assert.deepEqual([body.configured, body.working, body.state], [true, false, "error"]);
    assert.match(body.message, /X didn't accept the API token/);
  });
});
