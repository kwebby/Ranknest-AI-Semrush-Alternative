// Live X data (../data-provider), off and on, through the real routes on a real PGlite in a scratch folder.
// Off, as in every new copy: each route says so in words, nothing is asked for or paid, and everything
// that works without it does. On, with the tests' provider (./fakeProvider): profile, posts, index, ideas,
// trackers and trends.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import type { XReading } from "../shapes";
import { answerFakeX, FAKE_X_HOST, fakePost, fakeProvider, turnOffFakeX, turnOnFakeX } from "./fakeProvider";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-x-provider-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
for (const key of ["RANKNEST_X_PROVIDER", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "AI_PROVIDER", "AI_MODEL"]) delete process.env[key];

const { pg } = await import("../../db/pg");
const data = await import("../data-provider");
const { X_PROVIDERS } = await import("../providers");
const profiles = await import("../profiles");
const { getOwner, listAccounts } = await import("../store");
type Handler = (req: NextRequest) => Promise<Response>;
const route = async (name: string) => (await import(`../../../app/api/${name}/route`)) as Record<string, Handler>;
const R = {
  provider: await route("x/provider"), status: await route("x/provider-status"), index: await route("x/index"), preview: await route("x/preview"), trackers: await route("x/trackers"),
  accounts: await route("x/accounts"), samples: await route("x/samples"), ideas: await route("x/ideas/generate"), indexation: await route("x/indexation"), context: await route("x/agent-context"),
  posts: await route("trends/x"), topics: await route("trends/x/trends"), paid: await route("x/paid"),
};

const P = "x:@kelmio";
/** Every request that left, as host and path. Each is answered by a stand-in, or refused. */
const left: string[] = [];
let fail: ((url: URL) => Response | null) | null = null;
let ideasPrompt = "";

const send = (body: unknown, method = "POST") =>
  new NextRequest("http://localhost:7171/api/x", { method, body: JSON.stringify(body), headers: { "content-type": "application/json", host: "localhost:7171" } });
const get = (query = "", method = "GET") => new NextRequest(`http://localhost:7171/api/x?${query}`, { method, headers: { host: "localhost:7171" } });
const read = async (res: Response | Promise<Response>) => {
  const r = await res;
  return { status: r.status, body: (await r.json()) as Record<string, any> };
};
const sql = async (text: string, args: unknown[] = []) => (await (await pg())!.query(text, args)).rows as Record<string, any>[];

before(async () => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    left.push(url.host + url.pathname);
    if (url.hostname === FAKE_X_HOST) {
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-x-key");
      return fail?.(url) ?? answerFakeX(url);
    }
    if (url.hostname === "api.openai.com") {
      const body = JSON.parse(String(init?.body)) as { input?: string[]; messages?: unknown };
      if (body.input) return Response.json({ data: body.input.map((_, index) => ({ index, embedding: new Array(1536).fill(0.01) })) });
      ideasPrompt = JSON.stringify(body.messages);
      return Response.json({ choices: [{ message: { content: JSON.stringify({ ideas: [{ kind: "post", title: "Wax first", angle: "why", body: "Wax your boots before the rain." }] }) } }] });
    }
    throw new Error(`nothing may reach ${url.host}`);
  }) as typeof fetch;
  await profiles.saveProfile(P, { name: "Kelmio", handle: "kelmio", niche: "Boots" } as never);
});
beforeEach(() => {
  left.length = 0;
  fail = null;
});
after(async () => {
  turnOffFakeX();
  const { whenIngestIdle } = await import("../../brain/ingest");
  await whenIngestIdle().catch(() => undefined);
  await ((await pg().catch(() => null)) as { end(): Promise<void> } | null)?.end().catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true });
});

const OFF = "Live X data is optional, and off in this copy. It needs an X API token of your own, which goes in Settings → API keys.";
const GUIDE = "lib/x/providers/README.md";

describe("without an X data provider, as in every new copy", () => {
  it("the one that comes with the app needs a token first, and the guide it points to is there", async () => {
    assert.deepEqual(Object.keys(X_PROVIDERS), ["x-api"]);
    assert.deepEqual([data.X_DATA_OFF, data.X_DATA_GUIDE], [OFF, GUIDE]);
    assert.ok(existsSync(path.resolve(import.meta.dirname, "../../..", GUIDE)));
    assert.equal(await data.xData(), null);
    await assert.rejects(data.needXData(), (e: unknown) => e instanceof data.XNotConfiguredError && e.message === OFF);
  });

  it("the pages are told it's off, for free", async () => {
    assert.deepEqual((await read(R.provider.GET(get()))).body, { on: false, why: OFF, guide: GUIDE });
    assert.deepEqual((await read(R.status.GET(get()))).body, { configured: false, working: false, state: "off", message: OFF, guide: GUIDE });
    assert.deepEqual(left, []);
  });

  it("everything that would read X says so calmly: no error page, no job, no request", async () => {
    const q = `property=${encodeURIComponent(P)}`;
    for (const [what, ask] of [
      ["indexing by handle", () => R.index.POST(send({ property: P, handle: "kelmio" }))],
      ["a preview of an account", () => R.preview.GET(get(`${q}&handle=kelmio`))],
      ["a preview of a topic", () => R.preview.GET(get(`${q}&topic=boots`))],
      ["a new tracker", () => R.trackers.POST(send({ property: P, kind: "topic", target: "boots" }))],
      ["an account to learn from", () => R.accounts.POST(send({ property: P, handle: "trailhead", role: "inspiration" }))],
    ] as const) {
      const { status, body } = await read(ask());
      assert.deepEqual([status, body.error, body.message, body.guide], [400, "not_configured", OFF, GUIDE], what);
    }
    assert.deepEqual((await read(R.paid.GET(get(q)))).body.jobs, [], "nothing was started");
    assert.deepEqual((await sql("SELECT count(*)::int AS n FROM x_trackers"))[0].n, 0);
    assert.deepEqual(left, []);
  });

  it("Trends' X parts are empty with a note, not an error", async () => {
    assert.deepEqual(await read(R.posts.GET(get("q=boots"))), { status: 200, body: { items: [], nextCursor: null, hasNext: false, note: OFF } });
    assert.deepEqual(await read(R.topics.GET(get("country=United%20States"))), { status: 200, body: { trends: [], note: OFF } });
    assert.deepEqual(left, []);
  });

  it("a name this copy doesn't have, or a missing key, says which", async () => {
    try {
      process.env.RANKNEST_X_PROVIDER = "elsewhere";
      assert.equal((await data.xDataState()).why, 'RANKNEST_X_PROVIDER is set to "elsewhere", and this copy has no X data provider by that name.');
      process.env.RANKNEST_X_PROVIDER = "constructor";
      assert.match((await data.xDataState()).why!, /no X data provider by that name/);
      turnOnFakeX();
      delete process.env.FAKE_X_KEY;
      assert.equal((await data.xDataState()).why, "Live X data is off until FAKE_X_KEY is set for Test X data.");
      assert.equal((await read(R.provider.GET(get()))).body.on, false);
    } finally {
      turnOffFakeX();
    }
  });

  it("the profile's own account can be added with the follower count its owner types", async () => {
    const { status, body } = await read(R.accounts.POST(send({ property: P, handle: "@kelmio", role: "owner", followers: 30_000 })));
    assert.deepEqual([status, body.account.followers, body.account.tier], [200, 30_000, "25K-100K (mid)"]);
    // Without a count, what's already known stays.
    await R.accounts.POST(send({ property: P, handle: "kelmio", role: "owner" }));
    assert.equal((await getOwner(P))!.followers, 30_000);
    await R.accounts.POST(send({ property: P, handle: "kelmio", role: "owner", followers: 0 }));
    assert.deepEqual([(await getOwner(P))!.followers, (await getOwner(P))!.tier], [0, "0-1K (brand new)"], "and it can be corrected");
    assert.deepEqual(left, []);
  });

  it("someone's own posts teach the voice, and dated ones are on the calendar with only the counts they came with", async () => {
    const own = { id: null, isReply: false, mediaKind: "text", extLinks: [], likes: null, reposts: null, replies: null, quotes: null, views: null, bookmarks: null };
    const body = {
      property: P, texts: ["Never dry boots by a fire."],
      posts: [{ ...own, text: "Wax them twice a year.", at: "2026-10-06", likes: 9 }, { ...own, text: "Laces first.", at: "2026-10-07T14:22:00.000Z", id: "1840000000000000001" }],
    };
    const first = await read(R.samples.POST(send(body)));
    assert.deepEqual([first.status, first.body.posts, first.body.indexed], [200, 2, 3], JSON.stringify(first.body));
    const rows = await sql("SELECT text, hour_utc, like_count, view_count, url, handle FROM x_posts WHERE property=$1 ORDER BY created_at", [P]);
    assert.deepEqual(rows.map((r) => [r.text, r.hour_utc, r.like_count, r.view_count, r.url, r.handle]), [
      ["Wax them twice a year.", null, 9, null, "", "kelmio"],
      ["Laces first.", 14, null, null, "https://x.com/kelmio/status/1840000000000000001", "kelmio"],
    ]);
    // The same ones again are still there once.
    await R.samples.POST(send(body));
    assert.equal((await sql("SELECT count(*)::int AS n FROM x_posts WHERE property=$1", [P]))[0].n, 2);
    const { items, summary } = (await read(R.indexation.GET(get(`property=${encodeURIComponent(P)}`)))).body;
    assert.ok(items.some((i: { kind: string; indexed: boolean }) => i.kind === "account" && i.indexed));
    assert.equal(summary.pending, 0);
    const { searchKnowledgeBase } = await import("../../kb/retrieve");
    assert.match((await searchKnowledgeBase(P, "wax twice a year", { k: 1 }))[0].content, /Wax them twice a year\.\n\nEngagement: 9 likes · — reposts/);
    assert.deepEqual(left, []);
  });

  it("the route checks what a browser says it read, and takes only so many", async () => {
    const odd = await read(R.samples.POST(send({ property: P, posts: [{ text: "Odd counts", at: "2026-10-08", likes: -4, views: "many", extLinks: ["javascript:alert(1)", "https://kelmio.example"], mediaKind: "hologram", id: "../../x" }, { text: "" }, null] })));
    assert.equal(odd.status, 200, JSON.stringify(odd.body));
    const [row] = await sql("SELECT like_count, view_count, media_kind, id FROM x_posts WHERE text='Odd counts'");
    assert.deepEqual([row.like_count, row.view_count, row.media_kind], [null, null, "text"]);
    assert.match(row.id, /^own-[0-9a-f]{24}$/);
    assert.equal((await read(R.samples.POST(send({ property: P, texts: [] })))).body.message, "There are no posts here.");
    assert.equal((await read(R.samples.POST(send({ property: P, texts: Array.from({ length: 501 }, (_, i) => `Post ${i}`) })))).body.error, "too_many");
  });

  it("the chat's context never says X can be read", async () => {
    const { body } = await read(R.context.GET(get(`property=${encodeURIComponent(P)}`)));
    const said = JSON.stringify(body);
    assert.ok(said.length > 200);
    assert.doesNotMatch(said, /x_search|x_account_posts/);
    assert.deepEqual([body.live, body.stats.indexedPosts], [false, 3]);
    turnOnFakeX();
    try {
      const on = (await read(R.context.GET(get(`property=${encodeURIComponent(P)}`)))).body;
      assert.equal(on.live, true);
      assert.match(JSON.stringify(on), /x_search/);
    } finally {
      turnOffFakeX();
    }
  });

  it("ideas are written from the niche and the index, and no tracker is read or priced", async () => {
    await sql("INSERT INTO x_trackers (property, kind, target, enabled) VALUES ($1,'topic','left over',true)", [P]);
    Object.assign(process.env, { OPENAI_API_KEY: "test-openai-key", AI_PROVIDER: "openai", AI_MODEL: "gpt-made-up" });
    try {
      const asked = await read(R.ideas.POST(send({ property: P, kinds: ["post"], count: 1 })));
      assert.deepEqual([asked.status, asked.body.error], [409, "approve"]);
      assert.doesNotMatch(asked.body.price, /tracker/);
      const { status, body } = await read(R.ideas.POST(send({ property: P, kinds: ["post"], count: 1, approval: asked.body.approval })));
      assert.deepEqual([status, body.generated, body.signalsUsed, body.usd], [200, 1, 0, 0], JSON.stringify(body));
      assert.ok(left.every((l) => l.startsWith("api.openai.com/")), left.join());
    } finally {
      for (const key of ["OPENAI_API_KEY", "AI_PROVIDER", "AI_MODEL"]) delete process.env[key];
      await sql("DELETE FROM x_trackers");
    }
  });
});

describe("with an X data provider registered and turned on", () => {
  before(() => turnOnFakeX());
  after(turnOffFakeX);
  const xCalls = () => left.filter((l) => l.startsWith(FAKE_X_HOST)).map((l) => l.slice(FAKE_X_HOST.length));

  it("the pages get its name and prices, for free, and the check makes one request", async () => {
    assert.deepEqual((await read(R.provider.GET(get()))).body, { on: true, label: "Test X data", site: "https://x-data.example", searchDays: null, prices: fakeProvider.prices, pages: fakeProvider.pages, needsUser: false });
    assert.deepEqual(left, []);
    const { body } = await read(R.status.GET(get("again=1")));
    assert.deepEqual([body.configured, body.working, body.state], [true, true, "ok"]);
    assert.deepEqual(xCalls(), ["/user"]);
  });

  it("a profile: its details are read, and the follower count picks the band", async () => {
    const { status, body } = await read(R.accounts.POST(send({ property: "x:@harborlane", handle: "harborlane", role: "owner" })));
    assert.deepEqual([status, body.account.followers, body.account.tier, body.account.display_name ?? body.account.displayName], [200, 900, "0-1K (brand new)", "Alex Morgan"]);
    assert.deepEqual(xCalls(), ["/user"]);
  });

  it("posts, over two pages, and into the index", async () => {
    await profiles.saveProfile("x:@harborlane", { name: "Harbor Lane", handle: "harborlane", niche: "Boats" } as never);
    await R.accounts.POST(send({ property: "x:@harborlane", handle: "twopages", role: "inspiration" }));
    left.length = 0;
    const { status, body } = await read(R.index.POST(send({ property: "x:@harborlane", handle: "twopages", limit: 100 })));
    assert.deepEqual([status, body.fetched, body.indexed, body.usd], [200, 3, 3, 0.006], JSON.stringify(body));
    assert.deepEqual(xCalls(), ["/posts", "/posts"]);
    const { items } = (await read(R.indexation.GET(get("property=x%3A%40harborlane")))).body;
    assert.deepEqual(items.filter((i: { kind: string }) => i.kind === "account").map((i: { label: string; indexed: boolean }) => [i.label.replace("@", ""), i.indexed]).sort(), [["harborlane", false], ["twopages", true]]);
    assert.equal((await listAccounts("x:@harborlane")).length, 2);
  });

  it("trackers: saved, and a preview reads one page without indexing it", async () => {
    const saved = await read(R.trackers.POST(send({ property: "x:@harborlane", kind: "topic", target: "knots" })));
    assert.equal(saved.status, 200);
    const n = async () => (await sql("SELECT count(*)::int AS n FROM x_posts WHERE property='x:@harborlane'"))[0].n;
    const was = await n();
    const topic = await read(R.preview.GET(get("property=x%3A%40harborlane&topic=knots")));
    assert.match(topic.body.posts[0].text, /Post 1 about knots/, JSON.stringify(topic.body));
    const account = await read(R.preview.GET(get("property=x%3A%40harborlane&handle=trailhead")));
    assert.equal(account.body.posts.length, 2);
    assert.deepEqual([xCalls(), await n()], [["/search", "/posts"], was]);
  });

  it("ideas read the trackers first, say what that costs, and are written from what was found", async () => {
    Object.assign(process.env, { OPENAI_API_KEY: "test-openai-key", AI_PROVIDER: "openai", AI_MODEL: "gpt-made-up" });
    try {
      const asked = await read(R.ideas.POST(send({ property: "x:@harborlane", kinds: ["post"], count: 1 })));
      assert.match(asked.body.price, /First it reads 1 tracker through Test X data, 10 posts, for up to \$0\.003\./);
      assert.deepEqual(xCalls(), [], "nothing before the yes");
      const { body } = await read(R.ideas.POST(send({ property: "x:@harborlane", kinds: ["post"], count: 1, approval: asked.body.approval })));
      assert.deepEqual([body.generated, body.signalsUsed, body.usd], [1, 1, 0.003], JSON.stringify(body));
      assert.deepEqual(xCalls(), ["/search"]);
      assert.match(ideasPrompt, /about knots/);
    } finally {
      for (const key of ["OPENAI_API_KEY", "AI_PROVIDER", "AI_MODEL"]) delete process.env[key];
    }
  });

  it("Trends: posts for a search with its filters in X's own words, and topics by country", async () => {
    let asked = "";
    fail = (url) => ((asked = url.searchParams.get("query") ?? ""), null);
    const { body } = await read(R.posts.GET(get("q=boots&media=1&noreplies=1&minfaves=50")));
    assert.deepEqual([body.items.length, asked], [2, "boots filter:media -filter:replies min_faves:50"]);
    assert.deepEqual((await read(R.topics.GET(get("country=United%20States")))).body.trends.map((t: { name: string }) => t.name), ["#Boots"]);
    left.length = 0;
    assert.match((await read(R.topics.GET(get("country=Iceland")))).body.note, /aren't available for this country/);
    assert.deepEqual(left, [], "a country X has no trends for isn't asked about");
  });

  it("out of credit, and a failure, are said in words, and neither is an unsure charge", async () => {
    fail = () => new Response(null, { status: 402 });
    const broke = await read(R.index.POST(send({ property: P, handle: "brokeaccount" })));
    assert.deepEqual([broke.status, broke.body.error, broke.body.message], [402, "out_of_credit", "Your Test X data account is out of credit."]);
    assert.equal((await read(R.status.GET(get("again=1")))).body.state, "out_of_credit");
    fail = () => new Response(null, { status: 503 });
    const down = await read(R.index.POST(send({ property: P, handle: "downaccount" })));
    assert.deepEqual([down.status, down.body.error], [502, "provider"]);
    assert.match(down.body.message, /^Test X data answered with error 503\./);
    assert.equal((await read(R.posts.GET(get("q=boots")))).status, 502);
  });

  it("a stopped run that had already bought everything can be finished after the provider is turned off", async () => {
    await sql("CREATE OR REPLACE FUNCTION no_write() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'the disk is full'; END; $$ LANGUAGE plpgsql");
    await sql("CREATE TRIGGER broken BEFORE INSERT ON kb_pages FOR EACH ROW EXECUTE FUNCTION no_write()");
    let id = "";
    try {
      const stopped = await read(R.index.POST(send({ property: "x:@harborlane", handle: "laterfinish" })));
      assert.equal(stopped.status, 500, JSON.stringify(stopped.body));
      id = stopped.body.paid.id;
    } finally {
      await sql("DROP TRIGGER broken ON kb_pages");
    }
    turnOffFakeX();
    left.length = 0;
    try {
      const done = await read(R.paid.POST(send({ property: "x:@harborlane", id, action: "finish" })));
      assert.equal(done.status, 200, JSON.stringify(done.body));
      assert.equal((await sql("SELECT count(*)::int AS n FROM x_posts WHERE property='x:@harborlane' AND handle='laterfinish'"))[0].n, 2);
      assert.deepEqual(left, [], "and nothing was asked for");
    } finally {
      turnOnFakeX();
    }
  });
});

describe("reading an account's latest posts", () => {
  it("stops at the limit, at an empty page, and never goes past ten pages", async () => {
    const each: XReading = { prices: { profile: 0.01, post: 0.005, author: 0.01, trends: 0.01, request: 0 }, pages: { minPosts: 5, minSearch: 10, max: 100 }, needsUser: true };
    const asked: number[] = [];
    /** Sends `n` posts a page, for ever. */
    const pagesOf = (n: number) => async ({ limit, cursor }: { limit: number; cursor?: string }) => {
      asked.push(limit);
      const posts = Array.from({ length: Math.min(n, limit) }, (_, i) => fakePost(`${cursor ?? 0}${i}`, "a"));
      return { posts, read: posts.length, usd: posts.length * 0.005, nextCursor: String(Number(cursor ?? 0) + 1), hasNext: true };
    };
    const run = async (x: XReading, limit: number, n: number) => {
      asked.length = 0;
      const r = await data.recentPosts(x, limit, pagesOf(n));
      return [r.posts.length, r.pages, r.usd, [...asked]];
    };
    assert.deepEqual(await run(each, 250, 100), [250, 3, 1.25, [100, 100, 50]], "never more than was asked for");
    assert.deepEqual(await run(each, 50, 48), [48, 1, 0.24, [50]], "2 more can't be asked for, so they're left out rather than paid for as 5");
    assert.deepEqual(await run(each, 100, 1), [10, 10, 0.05, [100, 99, 98, 97, 96, 95, 94, 93, 92, 91]]);
    // A service that charges for each request gets no more of them than the price said.
    const byRequest = { ...each, prices: { ...each.prices, post: 0, request: 0.003 }, pages: { minPosts: 1, minSearch: 1, max: 20 } };
    assert.deepEqual((await run(byRequest, 40, 5)).slice(0, 2), [10, 2]);
  });
});
