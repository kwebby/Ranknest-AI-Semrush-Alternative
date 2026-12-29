// Removing one post, or one person, from everything this copy keeps (../removal), through the real route on a
// real PGlite in a scratch folder. Every table that can hold a post gets one first. Afterwards the whole
// database and every kept file are searched, so a place that's forgotten here, or added later, fails.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { fakePost, turnOffFakeX, turnOnFakeX } from "./fakeProvider";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-x-removal-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");
for (const key of ["RANKNEST_X_PROVIDER", "X_BEARER_TOKEN", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "AI_PROVIDER", "AI_MODEL"]) delete process.env[key];

const { pg } = await import("../../db/pg");
const profiles = await import("../profiles");
const { targetOf } = await import("../removal");
type Handler = (req: NextRequest) => Promise<Response>;
const route = async (name: string) => (await import(`../../../app/api/${name}/route`)) as Record<string, Handler>;
const R = { removed: await route("x/removed"), index: await route("x/index"), accounts: await route("x/accounts"), preview: await route("x/preview"), trackers: await route("x/trackers"), posts: await route("trends/x") };

const P = "x:@kelmio";
const ID = "1840000000000000777";
const OTHER = "1840000000000000888";
const TEXT = "Never dry leather boots beside an open fire, the glue lets go.";
const KEPT = "Two pairs of thin socks beat one thick pair on a long day out.";
const URL_ = `https://x.com/trailhead/status/${ID}`;
const OTHER_URL = `https://x.com/samrivera/status/${OTHER}`;

const send = (body: unknown, method = "POST", headers: Record<string, string> = {}) =>
  new NextRequest("http://localhost:7171/api/x", { method, body: JSON.stringify(body), headers: { "content-type": "application/json", host: "localhost:7171", ...headers } });
const get = (query = "") => new NextRequest(`http://localhost:7171/api/x?${query}`, { headers: { host: "localhost:7171" } });
const read = async (res: Promise<Response>) => { const r = await res; return { status: r.status, body: (await r.json()) as Record<string, any> }; };
const sql = async (text: string, args: unknown[] = []) => (await (await pg())!.query(text, args)).rows as Record<string, any>[];
const remove = (kind: string, what: string) => read(R.removed.POST(send({ kind, what })));

/** Everything that's kept, a line for each row and file, except the two lists of what was removed (this one and the Brain's own). */
async function everything(): Promise<string[]> {
  const lines: string[] = [];
  const { whenIngestIdle } = await import("../../brain/ingest");
  await whenIngestIdle();
  for (const { t } of await sql("SELECT table_name AS t FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'")) {
    if (t === "x_removed" || t === "brain_tombstones") continue;
    for (const { row } of await sql(`SELECT row_to_json(r)::text AS row FROM "${t}" r`)) lines.push(`${t}: ${row}`);
  }
  for (const file of readdirSync(scratch, { recursive: true, withFileTypes: true })) {
    const at = path.join(file.parentPath, file.name);
    if (file.isFile() && !/[\\/](?:brain|pgdata|pglite|pg)[\\/]/.test(at) && /\.(json|txt|md)$/.test(file.name)) lines.push(`${path.relative(scratch, at)}: ${readFileSync(at, "utf8")}`);
  }
  return lines;
}
const having = (lines: string[], ...words: string[]) => lines.filter((l) => words.some((w) => l.toLowerCase().includes(w.toLowerCase()))).map((l) => l.slice(0, 260));

const theirs = { id: ID, source: "x", title: TEXT, snippet: TEXT, url: URL_, subtitle: "@trailhead", authorName: "Trail Head", authorId: "1002" };
const others = { id: OTHER, source: "x", title: KEPT, snippet: KEPT, url: OTHER_URL, subtitle: "@samrivera", authorName: "Sam Rivera", authorId: "1003" };
const DRAFT = "11111111-1111-4111-8111-111111111111";

/** One of everything, with both posts in it. */
async function fill(): Promise<void> {
  // Answers that were paid for in the test before would be given again, without storing anything.
  delete (globalThis as { __rnXPaid?: unknown }).__rnXPaid;
  rmSync(path.join(scratch, "x-master", "paid"), { recursive: true, force: true });
  for (const t of ["x_removed", "x_posts", "x_people", "x_ideas", "x_drafts", "x_samples", "x_assets", "x_trackers", "x_chats", "trend_runs", "history", "chat_runs", "chat_memories", "notifications", "planner_items", "carousels", "flows", "library_items", "kb_pages", "brain_edges", "brain_nodes"]) await sql(`DELETE FROM ${t}`);
  await sql("DELETE FROM x_accounts WHERE role <> 'owner'");
  await profiles.saveProfile(P, { name: "Kelmio", handle: "kelmio", niche: "Boots" } as never);
  await R.accounts.POST(send({ property: P, handle: "kelmio", role: "owner", followers: 900 }));
  // Read, indexed and paid for, as the page does it.
  for (const handle of ["trailhead", "samrivera"]) {
    assert.equal((await read(R.accounts.POST(send({ property: P, handle, role: "inspiration" })))).status, 200);
    assert.equal((await read(R.index.POST(send({ property: P, handle })))).status, 200);
    assert.equal((await read(R.preview.GET(get(`property=${encodeURIComponent(P)}&handle=${handle}`)))).status, 200);
    assert.equal((await read(R.trackers.POST(send({ property: P, kind: "profile", target: handle })))).status, 200);
  }
  const two = JSON.stringify([theirs, others]);
  const said = `@trailhead wrote "${TEXT}" (${URL_}). @samrivera wrote "${KEPT}" (${OTHER_URL}).`;
  const chat = JSON.stringify([
    { role: "user", text: "What does @trailhead say about fires?" },
    { role: "assistant", text: said, tools: [{ name: "x_search", result: JSON.stringify({ posts: [theirs, others] }) }] },
  ]);
  await sql("INSERT INTO trend_runs (tab, query, items, meta) VALUES ('x', 'from:trailhead boots', $1::jsonb, '{}')", [two]);
  await sql("INSERT INTO history (id, tool, query, title, subtitle, data) VALUES ('h1','chat','','Fires','About @trailhead',$1::jsonb)", [JSON.stringify({ messages: JSON.parse(chat) })]);
  await sql("INSERT INTO chat_runs (id, conversation_id, status, events) VALUES ('r1','h1','done',$1::jsonb)", [JSON.stringify([{ type: "tool_result", result: { posts: [theirs, others] } }, { type: "text", text: said }])]);
  await sql("INSERT INTO chat_memories (content) VALUES ($1), ('Writes about boots')", [said]);
  await sql("INSERT INTO x_chats (property, title, messages) VALUES ($1,'About @trailhead',$2::jsonb)", [P, chat]);
  await sql("UPDATE x_trackers SET last_result=$1::jsonb", [JSON.stringify({ posts: [theirs, others] })]);
  await sql("UPDATE x_profiles SET voice=$1::jsonb WHERE property=$2", [JSON.stringify({ summary: "Short and dry.", examples: [TEXT, KEPT] }), P]);
  await sql("INSERT INTO x_drafts (id, property, title, tweets, prompt) VALUES ($1,$2,'My draft',$3::jsonb,$4)", [DRAFT, P, JSON.stringify([{ text: "I learned a lot from @trailhead." }]), `Answer this post: ${TEXT} ${URL_}`]);
  await sql("INSERT INTO x_draft_sources (draft_id, kb_url, snapshot) VALUES ($1,$2,$3), ($1,$4,$5)", [DRAFT, `x:tweet/${ID}`, TEXT, `x:tweet/${OTHER}`, KEPT]);
  const idea = (title: string, evidence: object[], body = "Wax your boots.") => sql("INSERT INTO x_ideas (property, source, dedupe_hash, title, body, evidence) VALUES ($1,'trend',$2,$2,$3,$4::jsonb)", [P, title, body, JSON.stringify(evidence)]);
  await idea("From theirs only", [{ label: "@trailhead", url: URL_ }]);
  await idea("From both", [{ label: "@trailhead", url: URL_ }, { label: "@samrivera", url: OTHER_URL }]);
  await idea("From the other", [{ label: "@samrivera", url: OTHER_URL }]);
  await idea("Quotes it", [{ label: "@samrivera", url: OTHER_URL }], `As someone said: ${TEXT}`);
  await sql("INSERT INTO x_samples (property, text, source_url) VALUES ($1,$2,$3), ($1,$4,$5)", [P, TEXT, URL_, KEPT, OTHER_URL]);
  await sql("INSERT INTO x_assets (property, kind, label, source_url, sha256) VALUES ($1,'link','A post',$2,'a'), ($1,'link','Another',$3,'b')", [P, URL_, OTHER_URL]);
  await sql("INSERT INTO notifications (dedupe_key, kind, title, body) VALUES ('n1','x','New posts',$1)", [said]);
  await sql("INSERT INTO planner_items (id, page, kind, data) VALUES ('p1','planner','note',$1::jsonb)", [JSON.stringify({ note: `Thank @trailhead for ${URL_}`, posts: [theirs, others] })]);
  await sql("INSERT INTO carousels (title, source) VALUES ('Boots',$1::jsonb)", [JSON.stringify({ text: `${TEXT}\n${KEPT}`, url: URL_ })]);
  await sql("INSERT INTO flows (name, nodes) VALUES ('Flow',$1::jsonb)", [JSON.stringify([{ id: "n1", data: { text: `${TEXT} ${KEPT}` } }])]);
  await sql("INSERT INTO library_items (kind, title, file_name, rel_path, sha256, meta) VALUES ('doc','Doc','d.md','d.md','c',$1::jsonb)", [JSON.stringify({ from: [theirs, others] })]);
  await sql("INSERT INTO brain_nodes (id, kind, label, summary, meta) VALUES ('g::note:1','note','Boots',$1,$2::jsonb)", [said, JSON.stringify({ posts: [theirs, others] })]);
}

/** Two accounts with a post each, and a search that finds both. */
const usual = () =>
  turnOnFakeX({
    getUser: async (handle) => ({ user: { id: handle === "trailhead" ? "1002" : "1003", handle, displayName: handle === "trailhead" ? "Trail Head" : "Sam Rivera", avatarUrl: null, bio: null, followers: 900, following: 1, statuses: 1, isVerified: false, tier: "0-1K (brand new)" }, usd: 0 }),
    getUserPosts: async ({ handle }) => ({ posts: handle === "trailhead" ? [fakePost(ID, handle, { text: TEXT, authorId: "1002" })] : [fakePost(OTHER, handle, { text: KEPT, authorId: "1003" })], read: 1, usd: 0, nextCursor: null, hasNext: false }),
    search: async () => ({ items: [theirs, others] as never, read: 2, usd: 0, nextCursor: null, hasNext: false }),
  });

before(() => {
  globalThis.fetch = (async (input: RequestInfo | URL) => { throw new Error(`nothing may reach ${String(input)}`); }) as typeof fetch;
});
beforeEach(async () => {
  usual();
  await fill();
});
after(async () => {
  turnOffFakeX();
  const { whenIngestIdle } = await import("../../brain/ingest");
  await whenIngestIdle().catch(() => undefined);
  await ((await pg().catch(() => null)) as { end(): Promise<void> } | null)?.end().catch(() => undefined);
  rmSync(scratch, { recursive: true, force: true });
});

describe("removing a post", () => {
  it("takes it out of everything, says what went, and leaves the rest", async () => {
    const before = await everything();
    const places = (word: string) => new Set(before.filter((l) => l.includes(word)).map((l) => l.split(":")[0]));
    for (const t of ["trend_runs", "history", "chat_runs", "chat_memories", "x_chats", "x_trackers", "x_profiles", "x_drafts", "x_draft_sources", "x_ideas", "x_samples", "x_assets", "x_posts", "kb_pages", "kb_chunks", "notifications", "planner_items", "carousels", "flows", "library_items", "brain_nodes"]) {
      assert.ok(places(ID).has(t) || places(TEXT.slice(0, 30)).has(t), `the test has it in ${t}`);
    }
    assert.ok([...places(TEXT)].some((p) => p.endsWith(".json")), "and in an answer that was paid for");

    const { status, body } = await remove("post", `${URL_}?s=20`);
    assert.equal(status, 200, JSON.stringify(body));
    const now = await everything();
    assert.deepEqual(having(now, ID, TEXT.slice(0, 28)), []);
    for (const words of ["1 indexed post", "3 ideas", "1 source quoted in a draft", "1 sample post", "1 added source", "2 chats it was in"]) assert.ok(body.removed.includes(words), `${words}: ${JSON.stringify(body.removed)}`);
    assert.deepEqual(body.items.map((i: { kind: string; ref: string }) => [i.kind, i.ref]), [["post", ID]]);

    // Everything else is as it was: the other post is in every place it was in.
    const still = (lines: string[]) => new Set(lines.filter((l) => l.includes(OTHER) || l.includes(KEPT)).map((l) => l.split(":")[0].replace(/[\w-]{20,}\.json$/, "")));
    assert.deepEqual([...still(now)].sort(), [...still(before)].sort());
    assert.deepEqual((await sql("SELECT title, evidence FROM x_ideas ORDER BY title")).map((r) => [r.title, r.evidence.length]), [["From both", 1], ["From the other", 1]]);
    assert.deepEqual((await sql("SELECT tweets FROM x_drafts"))[0].tweets, [{ text: "I learned a lot from @trailhead." }], "a draft is the user's own");
    const [{ messages }] = await sql("SELECT messages FROM x_chats");
    assert.equal(messages[0].text, "What does @trailhead say about fires?");
    assert.match(messages[1].text, /^@trailhead wrote "\(removed\)" \(\(removed\)\)\. @samrivera wrote "Two pairs/);
    assert.equal((await sql("SELECT count(*)::int AS n FROM x_accounts WHERE handle='trailhead'"))[0].n, 1, "its author stays");
  });

  it("it doesn't come back: not from a search, a new read, or an answer that was kept", async () => {
    await remove("post", ID);
    assert.deepEqual((await read(R.posts.GET(get("q=boots")))).body.items.map((i: { id: string }) => i.id), [OTHER]);
    const again = await read(R.index.POST(send({ property: P, handle: "trailhead" })));
    assert.equal(again.status, 200, JSON.stringify(again.body));
    const preview = await read(R.preview.GET(get(`property=${encodeURIComponent(P)}&handle=trailhead`)));
    assert.deepEqual(preview.body.posts, []);
    assert.deepEqual(having(await everything(), ID, TEXT.slice(0, 28)), []);
  });

  it("allowed again, it can be read, and what was removed is still gone until then", async () => {
    await remove("post", ID);
    const { body } = await read(R.removed.DELETE(send({ kind: "post", ref: ID }, "DELETE")));
    assert.deepEqual(body.items, []);
    assert.deepEqual(having(await everything(), TEXT.slice(0, 28)), []);
    assert.equal((await read(R.posts.GET(get("q=boots")))).body.items.length, 2);
  });

  it("one that isn't here is still never read, and a second time is no error", async () => {
    const { status, body } = await remove("post", "1840000000000000999");
    assert.deepEqual([status, body.removed], [200, []]);
    await remove("post", ID);
    assert.deepEqual((await remove("post", ID)).body.removed, []);
  });

  it("one of the user's own posts leaves the index, and their other work keeps the words", async () => {
    const own = "Our spring wax guide is out, and it took all winter to write.";
    await sql("INSERT INTO x_posts (id, property, handle, text, url, created_at) VALUES ('1840000000000000555',$1,'kelmio',$2,'https://x.com/kelmio/status/1840000000000000555',now())", [P, own]);
    await sql("UPDATE x_drafts SET prompt=$1", [`Follow up on: ${own}`]);
    await remove("post", "https://x.com/kelmio/status/1840000000000000555");
    assert.equal((await sql("SELECT count(*)::int AS n FROM x_posts WHERE handle='kelmio'"))[0].n, 0);
    assert.equal((await sql("SELECT prompt FROM x_drafts"))[0].prompt, `Follow up on: ${own}`);
  });
});

describe("removing a person", () => {
  it("takes them, their posts and their name out of everything but the user's own words", async () => {
    const { status, body } = await remove("person", "@TrailHead");
    assert.equal(status, 200, JSON.stringify(body));
    const now = await everything();
    assert.deepEqual(having(now, ID, TEXT.slice(0, 28), "1002"), []);
    // What the user wrote about them stays theirs: two questions, a draft, and a note.
    assert.deepEqual([...new Set(having(now, "trailhead").map((l) => l.split(":")[0]))].sort(), ["history", "planner_items", "x_chats", "x_drafts"]);
    assert.doesNotMatch(JSON.stringify((await sql("SELECT messages FROM x_chats"))[0].messages[1]), /trailhead/i);
    for (const words of ["1 indexed post", "1 account on a profile's list", "1 tracker"]) assert.ok(body.removed.includes(words), `${words}: ${JSON.stringify(body.removed)}`);
    assert.deepEqual(body.items.map((i: { kind: string; ref: string; userId: string }) => [i.kind, i.ref, i.userId]), [["person", "trailhead", "1002"]]);
    assert.deepEqual((await sql("SELECT target FROM x_trackers")).map((t) => t.target), ["samrivera"]);
  });

  it("nothing reads them again, also under a new handle, until they're allowed", async () => {
    await remove("person", "https://x.com/trailhead");
    for (const [what, ask] of [
      ["the index", () => R.index.POST(send({ property: P, handle: "trailhead" }))], ["a profile's list", () => R.accounts.POST(send({ property: P, handle: "TrailHead", role: "inspiration" }))],
      ["a preview", () => R.preview.GET(get(`property=${encodeURIComponent(P)}&handle=trailhead`))],
    ] as const) {
      const { body } = await read(ask());
      assert.match(String(body.message), /You removed @trailhead from this copy/i, `${what}: ${JSON.stringify(body)}`);
    }
    assert.deepEqual((await read(R.posts.GET(get("q=boots")))).body.items.map((i: { id: string }) => i.id), [OTHER]);
    const data = await import("../data-provider");
    const x = (await data.xData())!;
    assert.deepEqual((await x.getUserPosts({ handle: "samrivera", limit: 10 })).posts.length, 1);
    turnOnFakeX({ getUser: async () => ({ user: { id: "1002", handle: "new_name", displayName: null, avatarUrl: null, bio: null, followers: 1, following: 1, statuses: 1, isVerified: false, tier: "0-1K (brand new)" }, usd: 0 }) });
    await assert.rejects((await data.xData())!.getUser("new_name"), /You removed @new_name/);
    await read(R.removed.DELETE(send({ kind: "person", ref: "trailhead" }, "DELETE")));
    assert.equal((await (await data.xData())!.getUser("new_name")).user?.id, "1002");
  });

  it("by their account's id, which finds the handle", async () => {
    const { body } = await remove("person", "1002");
    assert.deepEqual(body.items.map((i: { ref: string; userId: string }) => [i.ref, i.userId]), [["trailhead", "1002"]]);
    assert.deepEqual(having(await everything(), ID, "1002"), []);
  });

  it("isn't for one of the user's own profiles", async () => {
    const was = (await everything()).length;
    const { status, body } = await remove("person", "@kelmio");
    assert.deepEqual([status, body.error], [409, "own_profile"]);
    assert.match(body.message, /nothing was removed/);
    assert.deepEqual([(await everything()).length, (await read(R.removed.GET(get()))).body.items], [was, []]);
  });
});

describe("the route", () => {
  it("knows a post from a person, in every way people paste them", () => {
    const post = { kind: "post", id: ID, handle: null };
    for (const typed of [ID, URL_, ` ${URL_}?s=20&t=abc `, `x.com/i/status/${ID}`, `https://twitter.com/trailhead/statuses/${ID}`, `https://mobile.x.com/trailhead/status/${ID}/photo/1`]) assert.deepEqual(targetOf("post", typed), post, typed);
    for (const typed of ["", "@trailhead", "https://x.com/trailhead", `https://example.com/trailhead/status/${ID}`, "12345678901234567890123"]) assert.equal(targetOf("post", typed), null, typed);
    for (const typed of ["trailhead", "@TrailHead", "https://x.com/trailhead", "https://x.com/trailhead/", "twitter.com/trailhead?lang=en"]) assert.deepEqual(targetOf("person", typed), { kind: "person", id: null, handle: "trailhead" }, typed);
    assert.deepEqual(targetOf("person", "1002"), { kind: "person", id: "1002", handle: null });
    // A post's link would take out a whole person.
    for (const typed of [URL_, "https://x.com/i/status/1", "not a handle", "a_name_that_is_too_long", ""]) assert.equal(targetOf("person", typed), null, typed);
  });

  it("another site can't use it, and what isn't a post or a person is said in words", async () => {
    for (const ask of [() => R.removed.POST(send({ kind: "post", what: ID }, "POST", { origin: "https://example.com", "sec-fetch-site": "cross-site" })), () => R.removed.DELETE(send({ kind: "post", ref: ID }, "DELETE", { origin: "https://example.com", "sec-fetch-site": "cross-site" }))]) {
      assert.equal((await ask()).status, 403);
    }
    const bad = await remove("post", "hello");
    assert.deepEqual([bad.status, bad.body.message], [400, "That isn't a post on X. Use the post's link, or the number at the end of it."]);
    assert.equal((await remove("person", URL_)).status, 400);
    assert.equal((await remove("everything", ID)).status, 400);
    assert.deepEqual((await read(R.removed.GET(get()))).body.items, []);
  });

  it("waits for work that has already read it, and removes nothing until then", async () => {
    let open: (() => void) | undefined;
    turnOnFakeX({ getUserPosts: async ({ handle }) => { await new Promise<void>((done) => (open = done)); return { posts: [fakePost(ID, handle, { text: TEXT })], read: 1, usd: 0, nextCursor: null, hasNext: false }; } });
    const running = R.index.POST(send({ property: P, handle: "laterone" }));
    for (let i = 0; i < 200 && !open; i++) await new Promise((r) => setTimeout(r, 10));
    const { status, body } = await remove("post", ID);
    assert.deepEqual([status, body.error], [409, "busy"]);
    assert.deepEqual((await read(R.removed.GET(get()))).body.items, []);
    open!();
    await running;
    assert.equal((await remove("post", ID)).status, 200);
    assert.deepEqual(having(await everything(), ID), []);
  });
});
