// X Master never pays twice for the same thing, and never loses what it paid for. The real routes run on a
// REAL PGlite in a scratch data folder. Every outside request goes to a stand-in that counts it, and can
// hold its answer until the test says, so two requests really overlap. X is read through the
// tests' own data provider (./fakeProvider).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { answerFakeX, FAKE_X_HOST, turnOffFakeX, turnOnFakeX } from "./fakeProvider";

const scratch = mkdtempSync(path.join(tmpdir(), "ranknest-x-paid-"));
process.env.SEOFY_DATA_DIR = scratch;
process.env.SEOFY_CONFIG_PATH = path.join(scratch, "no-config.env.local");

const { pg } = await import("../../db/pg");
const profiles = await import("../profiles");
const { generateIdeas } = await import("../ideas");
/** On the code before this fix, these aren't there. The tests that need them then fail, one by one. */
const paid = (await import("../paid").catch(() => null)) as typeof import("../paid");
const route = async (name: string) => (await import(`../../../app/api/x/${name}/route`).catch(() => ({}))) as Record<string, (req: Request) => Promise<Response>>;
const R = {
  accounts: await route("accounts"), assets: await route("assets"), chats: await route("chats"), compose: await route("compose"), extract: await route("extract"),
  ideas: await route("ideas/generate"), image: await route("image"), index: await route("index"), paid: await route("paid"), preview: await route("preview"),
  profiles: await route("profiles"), status: await route("provider-status"), publish: await route("publish"), samples: await route("samples"), triage: await route("triage"),
};

const P = "x:@payer";
const OTHER = "x:@someoneelse";
/** Only set while these tests run. */
const KEYS = { OPENAI_API_KEY: "test-openai-key", AI_PROVIDER: "openai", AI_MODEL: "gpt-made-up" };
const calls: string[] = [];
/** Every text X Master had embedded. One request can hold many. */
const embedded: string[] = [];
/** Made-up answers wait here until a test lets them go. */
let hold: { kind: string; until: Promise<void> } | null = null;
let fail: ((what: string) => Response | null) | null = null;
let words = 0;

const IMAGE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

function answer(url: URL, body: Record<string, any>): Response {
  if (url.pathname.endsWith("/embeddings")) return Response.json({ data: (body.input as string[]).map((_, index) => ({ index, embedding: new Array(1536).fill(0).map((__, i) => (i === index % 1536 ? 0.25 : 0)) })) });
  // OpenRouter answers with a link, whose token must never be shown. The link itself is free to fetch.
  if (url.hostname === "openrouter.ai") return Response.json({ data: [{ url: "https://cdn.picture.test/made.png?token=secret-token" }] });
  if (url.hostname === "cdn.picture.test") return new Response(new Uint8Array(IMAGE), { headers: { "content-type": "image/png" } });
  if (url.pathname.endsWith("/images/generations")) return Response.json({ data: [{ b64_json: IMAGE.toString("base64") }] });
  if (url.hostname === FAKE_X_HOST) return answerFakeX(url);
  const said = JSON.stringify(body.messages ?? "");
  words += 1;
  const content = said.includes("Classify whether") ? "SIMPLE"
    : said.includes("You generate post ideas") ? JSON.stringify({ ideas: [{ kind: "post", title: `Idea ${words}`, angle: "why", body: "Words" }] })
    : said.includes("Return STRICT JSON") ? JSON.stringify({ title: "T", text: `Written ${words}`, parts: ["1", "2"] })
    : `A picture of boots ${words}`;
  return Response.json({ choices: [{ message: { content } }] });
}

/**
 * The Brain also embeds what it records, once for each thing (lib/brain/ingest). That isn't X Master's
 * spending, so it's counted on its own. Its text and each of its passages all start with the same label.
 */
const byBrain = (input: string[]) => input.length > 1 && new Set(input.map((t) => t.split("\n\n")[0])).size === 1;
const kindOf = (url: URL, body: Record<string, any>): string =>
  url.hostname === "cdn.picture.test" ? "download" : url.hostname === "openrouter.ai" ? "image" : url.hostname === FAKE_X_HOST ? "x"
    : url.pathname.endsWith("/embeddings") ? (byBrain(body.input) ? "brain" : "embed")
      : url.pathname.includes("/images/") ? "image" : "ai";
const spent = (kind?: string) => calls.filter((c) => (kind ? c === kind : c !== "brain")).length;

const json = (body: unknown, o: { method?: string; signal?: AbortSignal; place?: string } = {}) =>
  new Request("http://localhost:7171/api/x", {
    method: o.method ?? "POST", signal: o.signal, body: JSON.stringify(body),
    headers: { "content-type": "application/json", host: "localhost:7171", ...(o.place ? { "x-rn-place": o.place } : {}) },
  });
const at = (query: string, method = "GET") => new Request(`http://localhost:7171/api/x?${query}`, { method, headers: { host: "localhost:7171" } });
const file = (property: string, name: string, bytes: Buffer, type: string) => {
  const form = new FormData();
  form.append("property", property);
  form.append("file", new File([new Uint8Array(bytes)], name, { type }));
  return new Request("http://localhost:7171/api/x", { method: "POST", body: form });
};
/** One that waits for something a test is holding fails, instead of leaving the tests after it unrun. */
const read = async (res: Response | Promise<Response>) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stuck = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error("no answer after 8 seconds")), 8000)));
  const r = await Promise.race([res, stuck]).finally(() => clearTimeout(timer));
  return { status: r.status, body: (await r.json()) as Record<string, any> };
};
const sql = async (text: string, args: unknown[] = []) => (await pg())!.query(text, args);
const count = async (table: string, where = "property=$1", args: unknown[] = [P]) => Number((await sql(`SELECT count(*) AS n FROM ${table} WHERE ${where}`, args)).rows[0].n);
const soon = async (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (test: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 400; i += 1) {
    if (await test()) return;
    await soon(5);
  }
  assert.fail("it never happened");
};
const jobs = async (property = P) => (await read(R.paid.GET(at(`property=${encodeURIComponent(property)}`)))).body.jobs as Record<string, any>[];
const act = (id: string, action: string, property = P) => read(R.paid.POST(json({ property, id, action })));

/**
 * Writing asks the price question first (409 "approve"). This says yes to it, once, for that same request,
 * as the pages do. The tests of the question itself send their requests by hand.
 */
async function yes(route: Record<string, (req: Request) => Promise<Response>>, body: Record<string, unknown>, o: { signal?: AbortSignal; place?: string } = {}): Promise<Response> {
  const first = await route.POST(json(body, o));
  if (first.status !== 409) return first;
  const asked = (await first.clone().json()) as { error?: string; approval?: string };
  return asked.error === "approve" ? route.POST(json({ ...body, approval: asked.approval }, o)) : first;
}

/** Holds every made-up answer of one kind until the function it returns is called. */
function gate(kind: string): () => void {
  let open!: () => void;
  hold = { kind, until: new Promise<void>((resolve) => (open = resolve)) };
  return (release = () => {
    hold = null;
    open();
  });
}
let release: () => void = () => undefined;
/** Forgets everything in memory, as a restart does. The files stay. */
const restart = () => {
  const g = globalThis as Record<string, unknown>;
  delete g.__rnXPaid;
  delete g.__rnXShared;
};
/** A result that was answered a while ago, so a page that comes back can have it. */
const later = () => {
  for (const job of ((globalThis as Record<string, any>).__rnXPaid?.jobs ?? new Map()).values()) job.answeredAt = 0;
};

async function withBroken(table: string, when: "INSERT" | "UPDATE", run: () => Promise<void>) {
  await sql("CREATE OR REPLACE FUNCTION no_write() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'the disk is full'; END; $$ LANGUAGE plpgsql");
  await sql(`CREATE TRIGGER broken BEFORE ${when} ON ${table} FOR EACH ROW EXECUTE FUNCTION no_write()`);
  try {
    await run();
  } finally {
    await sql(`DROP TRIGGER broken ON ${table}`);
  }
}

describe("X Master's paid work", () => {
  before(async () => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const method = init?.method ?? "GET";
      if (url.hostname === FAKE_X_HOST) {
        assert.equal(method, "GET", "X may only be read");
        assert.match(url.pathname, /^\/(?:user|posts|search)$/, "and only by these three");
      } else assert.ok(["api.openai.com", "openrouter.ai", "cdn.picture.test"].includes(url.hostname), `nothing else may be reached: ${url.hostname}`);
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      const kind = kindOf(url, body);
      calls.push(kind);
      if (kind === "embed") embedded.push(...(body.input as string[]));
      if (hold?.kind === kind) await hold.until;
      return (kind === "brain" ? null : fail?.(kind)) ?? answer(url, body);
    }) as typeof fetch;
    Object.assign(process.env, KEYS);
    turnOnFakeX();
    await profiles.saveProfile(P, { name: "Payer", handle: "payer", niche: "Boots" } as never);
    await profiles.saveProfile(OTHER, { name: "Other", handle: "someoneelse" } as never);
    await soon(50);
  });
  beforeEach(async () => {
    // The Brain remembers what was saved, and may be embedding it. That isn't what these tests count.
    await until(async () => {
      const n = calls.length;
      await soon(40);
      return calls.length === n;
    });
    calls.length = 0;
    embedded.length = 0;
    hold = null;
    fail = null;
  });
  afterEach(async () => {
    // One that failed half way mustn't leave its requests waiting, or its jobs behind.
    release();
    hold = null;
    fail = null;
    for (const property of [P, OTHER]) if (paid) await until(async () => !(await paid.paidJobs(property).catch(() => [])).some((j) => j.state === "running")).catch(() => undefined);
    for (const property of [P, OTHER]) for (const j of paid ? await paid.paidJobs(property).catch(() => []) : []) if (j.state !== "running") await paid.dropPaid(property, j.id);
  });
  after(async () => {
    await soon(100);
    for (const name of Object.keys(KEYS)) delete process.env[name];
    turnOffFakeX();
    const db = (await pg().catch(() => null)) as { end(): Promise<void> } | null;
    await db?.end().catch(() => undefined);
    rmSync(scratch, { recursive: true, force: true });
  });

  /** Everything in X Master that costs money: what it buys, and how many of each it must buy. */
  const post = { property: P, text: "Dry your boots", aspect: "1:1", quality: "low", source: "composer" };
  const write = { property: P, mode: "post", source: "document", text: "Notes about boots", webSearch: false };
  type Case = [what: string, buys: string, times: number, ask: () => Promise<{ status: number; body: Record<string, any> }>];
  const CASES: Case[] = [
    ["a picture", "image", 1, () => read(R.image.POST(json(post)))],
    ["a post written from notes", "ai", 1, () => read(yes(R.compose, write))],
    ["a thread", "ai", 1, () => read(yes(R.compose, { ...write, mode: "thread", parts: 4 }))],
    ["a video script", "ai", 1, () => read(yes(R.compose, { ...write, mode: "video", videoMode: "showcase" }))],
    ["ideas", "ai", 1, () => read(yes(R.ideas, { property: P, kinds: ["post"], count: 3 }))],
    ["an account's latest posts", "x", 1, () => read(R.index.POST(json({ property: P, handle: "payer", limit: 100 })))],
    ["an account's latest posts, over two pages", "x", 2, () => read(R.index.POST(json({ property: P, handle: "twopages", limit: 100 })))],
    ["a preview of an account", "x", 1, () => read(R.preview.GET(at(`property=${encodeURIComponent(P)}&handle=payer`)))],
    ["a preview of a topic", "x", 1, () => read(R.preview.GET(at(`property=${encodeURIComponent(P)}&topic=boots`)))],
    ["an account's details", "x", 1, () => read(R.accounts.POST(json({ property: P, handle: "details", role: "inspiration" })))],
    ["a picture's words", "ai", 1, () => read(R.extract.POST(file(P, "a.png", IMAGE, "image/png")))],
    ["a picture added to the brain", "ai", 1, () => read(R.assets.POST(file(P, "b.png", Buffer.concat([IMAGE, Buffer.from("b")]), "image/png")))],
    ["pasted text added to the brain", "embed", 1, () => read(R.assets.POST(json({ property: P, text: "Wax leather boots twice a year." })))],
    ["sample posts", "embed", 1, () => read(R.samples.POST(json({ property: P, texts: ["Sample one", "Sample two"] })))],
    ["the check of the X key", "x", 1, () => read(R.status.GET(at("again=1")))],
    ["whether a question needs tools", "ai", 1, () => read(R.triage.POST(json({ text: "Is wax good for my boots or not" })))],
  ];

  describe("the same thing asked for twice at once", () => {
    for (const [what, buys, times, ask] of CASES) {
      it(`is paid for once: ${what}`, async () => {
        restart();
        const open = gate(buys);
        const both = [ask(), ask()];
        await until(() => spent(buys) >= 1);
        // Time for the second to reach the same point, if it's going to.
        await soon(60);
        open();
        const [a, b] = await Promise.all(both);
        assert.equal(spent(buys), times, `${buys} was paid for ${spent(buys)} times`);
        assert.deepEqual([a.status, b.status], [200, 200], JSON.stringify([a.body, b.body]).slice(0, 300));
        const strip = ({ paid: _, ...rest }: Record<string, unknown>) => rest;
        assert.deepEqual(strip(a.body), strip(b.body), "both get the same result");
        if (a.body.paid) assert.deepEqual([a.body.paid.how, b.body.paid.how].sort(), ["joined", "new"], "and the second one says it joined");
      });
    }

    it("is paid for once when it's one page and AI chat: ideas", async () => {
      const open = gate("ai");
      const page = read(yes(R.ideas, { property: P, kinds: ["thread"], count: 6 }));
      const chat = generateIdeas({ property: P, kinds: ["thread"] });
      await until(() => spent("ai") >= 1);
      await soon(60);
      open();
      const [a, b] = await Promise.all([page, chat]);
      assert.equal(spent("ai"), 1);
      assert.deepEqual(b.ideas.map((i) => i.id), a.body.ideas.map((i: { id: string }) => i.id));
      assert.equal((b as { shared?: boolean }).shared !== (a.body.paid.how === "joined"), true, "one of them says it was shared");
    });

    it("is paid for once for each draft, when two windows publish some of the same ones", async () => {
      const [one, two, three] = await Promise.all(["One", "Two", "Three"].map((t) => profiles.saveDraft({ property: P, tweets: [{ text: `${t} to publish ${randomUUID()}` }] })));
      const open = gate("embed");
      const both = [read(R.publish.POST(json({ property: P, ids: [one!.id, two!.id] }))), read(R.publish.POST(json({ property: P, ids: [one!.id, two!.id, three!.id] })))];
      await until(() => spent("embed") >= 1);
      await soon(60);
      open();
      const [a, b] = await Promise.all(both);
      assert.equal(embedded.length, 3, `${embedded.length} texts were paid for, for three drafts`);
      assert.deepEqual([a.body.published, b.body.published], [2, 3]);
      assert.equal(await count("kb_pages", "property=$1 AND url LIKE 'x:published/%'"), 3);
      calls.length = 0;
      const again = await read(R.publish.POST(json({ property: P, ids: [one!.id] })));
      assert.deepEqual([again.body.published, spent("embed")], [1, 0], "one that's already published isn't paid for again");
    });

    it("is paid for once for a conversation, and not again until something new is asked", async () => {
      const chat = (await profiles.saveChat({ property: P, messages: [{ role: "user", content: `How do I wax boots? ${randomUUID()}` }] }))!;
      const ask = () => read(R.chats.PATCH(json({ property: P, id: chat.id }, { method: "PATCH" })));
      const open = gate("embed");
      const both = [ask(), ask()];
      await until(() => spent("embed") >= 1);
      await soon(60);
      open();
      assert.deepEqual((await Promise.all(both)).map((r) => r.body.indexed), [1, 1]);
      assert.equal(spent("embed"), 1);
      assert.deepEqual([(await ask()).body.indexed, spent("embed")], [1, 1]);
      await profiles.saveChat({ id: chat.id, property: P, messages: [{ role: "user", content: "Something new" }] });
      assert.deepEqual([(await ask()).body.indexed, spent("embed")], [1, 2]);
    });

    it("different requests, and different profiles, are different jobs", async () => {
      const open = gate("image");
      const all = [
        read(R.image.POST(json(post))), read(R.image.POST(json({ ...post, text: "Pitch a tent" }))), read(R.image.POST(json({ ...post, aspect: "16:9" }))),
        read(R.image.POST(json({ ...post, property: OTHER }))),
      ];
      await until(() => spent("image") === 4);
      open();
      const urls = (await Promise.all(all)).map((r) => r.body.url);
      assert.equal(new Set(urls).size, 4);
    });
  });

  describe("something already added isn't paid for again", () => {
    it("the same text, file or page, once all of it is in the brain", async () => {
      const text = `Grease the zip. ${randomUUID()}`;
      const picture = Buffer.concat([IMAGE, Buffer.from(randomUUID())]);
      await read(R.assets.POST(json({ property: P, text })));
      await read(R.assets.POST(file(P, "c.png", picture, "image/png")));
      later();
      for (const j of await jobs()) await act(j.id, "taken");
      calls.length = 0;
      const again = [await read(R.assets.POST(json({ property: P, text }))), await read(R.assets.POST(file(P, "renamed.png", picture, "image/png")))];
      assert.deepEqual([again.map((r) => [r.body.ok, /nothing was paid for/.test(r.body.note)]), calls], [[[true, true], [true, true]], []]);
    });

    it("but text that was only indexed by its words can get its vectors", async () => {
      const text = `Only words so far. ${randomUUID()}`;
      delete process.env.OPENAI_API_KEY;
      await read(R.assets.POST(json({ property: P, text })));
      process.env.OPENAI_API_KEY = KEYS.OPENAI_API_KEY;
      later();
      for (const j of await jobs()) await act(j.id, "taken");
      calls.length = 0;
      await read(R.assets.POST(json({ property: P, text })));
      assert.ok(spent("embed") >= 1);
    });

    it("and if it can't tell, it doesn't pay", async () => {
      const text = `Cannot tell. ${randomUUID()}`;
      await read(R.assets.POST(json({ property: P, text })));
      later();
      for (const j of await jobs()) await act(j.id, "taken");
      calls.length = 0;
      await sql("ALTER TABLE kb_chunks RENAME COLUMN embedding TO embedding_away");
      try {
        const res = await read(R.assets.POST(json({ property: P, text })));
        assert.equal(res.status, 500);
        assert.equal(spent(), 0);
      } finally {
        await sql("ALTER TABLE kb_chunks RENAME COLUMN embedding_away TO embedding");
      }
    });
  });

  describe("the price question", () => {
    const asked = (r: { status: number; body: Record<string, any> }) => [r.status, r.body.error];
    const send = (route: Record<string, (req: Request) => Promise<Response>>, body: Record<string, unknown>, o: { signal?: AbortSignal } = {}) => read(route.POST(json(body, o)));
    const note = { ...write, text: "Asked first" };

    it("comes before anything is paid for, with the price, for writing and for ideas", async () => {
      const w = await send(R.compose, note);
      assert.deepEqual([...asked(w), spent()], [409, "approve", 0]);
      assert.match(w.body.price, /^One request to gpt-made-up on your OpenAI key, using up to about 4,000 tokens in and 2,400 out\. OpenAI bills it at that model's rate\. Before that, one search of your brain, a small embeddings request on your OpenAI key\.$/);
      assert.match(w.body.message, /needs your yes first\. Nothing has been started or spent\./);
      const i = await send(R.ideas, { property: P, kinds: ["thread"], count: 2 });
      assert.deepEqual([...asked(i), spent()], [409, "approve", 0]);
      assert.match(i.body.price, /^One request to gpt-made-up/);
      assert.deepEqual(await jobs(), [], "nothing was started");
    });

    it("is answered once: the yes is for that one request, at that price, for that profile", async () => {
      const first = await send(R.compose, note);
      const approval = first.body.approval;
      for (const [what, body] of [
        ["other words", { ...note, text: "Something else" }], ["another kind", { ...note, mode: "thread" }], ["another profile", { ...note, property: OTHER }], ["a made-up yes", { ...note, approval: randomUUID() }],
      ] as const) {
        const res = await send(R.compose, { ...body, ...(what === "a made-up yes" ? {} : { approval }) });
        assert.deepEqual([...asked(res), spent()], [409, "approve", 0], what);
      }
      const paid = await send(R.compose, { ...note, approval });
      assert.deepEqual([paid.status, paid.body.paid.how, spent("ai")], [200, "new", 1]);
      await act(paid.body.paid.id, "taken");
      const again = await send(R.compose, { ...note, approval });
      assert.deepEqual([...asked(again), spent("ai")], [409, "approve", 1], "a yes is never used twice");
    });

    it("is asked again if the price changes before the yes is used", async () => {
      const first = await send(R.compose, note);
      process.env.AI_MODEL = "gpt-pricier";
      try {
        const res = await send(R.compose, { ...note, approval: first.body.approval });
        assert.deepEqual([...asked(res), spent()], [409, "approve", 0]);
        assert.match(res.body.message, /The price has changed since you said yes, so nothing was started/);
        assert.match(res.body.price, /gpt-pricier/);
      } finally {
        process.env.AI_MODEL = KEYS.AI_MODEL;
      }
    });

    it("isn't asked when it joins writing that's running, or gets what was already written", async () => {
      const open = gate("ai");
      const mine = yes(R.compose, note);
      await until(() => spent("ai") === 1);
      const joined = send(R.compose, note);
      await soon(60);
      open();
      const [a, b] = [await read(mine), await joined];
      assert.deepEqual([a.status, b.status, b.body.paid.how, b.body.text === a.body.text, spent("ai")], [200, 200, "joined", true, 1]);
      later();
      const earlier = await send(R.compose, note);
      assert.deepEqual([earlier.status, earlier.body.paid.how, spent("ai")], [200, "earlier", 1]);
      await act(a.body.paid.id, "taken");
    });

    it("comes after what can be said for free, and is forgotten by a restart", async () => {
      assert.deepEqual(asked(await send(R.compose, { ...note, property: "x:@nobody" })), [404, "profile not found"]);
      delete process.env.OPENAI_API_KEY;
      try {
        assert.deepEqual(asked(await send(R.compose, note)), [400, "no_ai"]);
        assert.deepEqual(asked(await send(R.ideas, { property: P })), [400, "no_ai"]);
      } finally {
        process.env.OPENAI_API_KEY = KEYS.OPENAI_API_KEY;
      }
      const first = await send(R.compose, note);
      delete (globalThis as Record<string, unknown>).__rnXApprovals;
      assert.deepEqual([...asked(await send(R.compose, { ...note, approval: first.body.approval })), spent()], [409, "approve", 0]);
    });

    it("says what ideas read first, and that a plan bills nothing extra", async () => {
      await sql("INSERT INTO x_trackers (property, kind, target, enabled) VALUES ($1,'topic','priced',true)", [P]);
      try {
        const i = await send(R.ideas, { property: P, kinds: ["video"], count: 3 });
        assert.match(i.body.price, /First it reads 1 tracker through Test X data, 10 posts, for up to \$0\.003\./);
      } finally {
        await sql("DELETE FROM x_trackers WHERE property=$1 AND target='priced'", [P]);
      }
      process.env.AI_PROVIDER = "chatgpt";
      try {
        const w = await send(R.compose, note);
        assert.match(w.body.price, /^It runs on your ChatGPT plan, so nothing extra is billed\. It counts toward your plan's limits\./);
        assert.equal(spent(), 0);
      } finally {
        process.env.AI_PROVIDER = KEYS.AI_PROVIDER;
      }
    });
  });

  describe("an answer lost after the charge", () => {
    const lost = () => { throw new TypeError("network connection lost"); };
    it("isn't paid for again without saying so: a picture", async () => {
      fail = (kind) => (kind === "image" ? lost() : null);
      const ask = () => read(R.image.POST(json({ ...post, text: "Lost on the way" })));
      const first = await ask();
      assert.deepEqual([first.status, first.body.error, spent("image")], [502, "generation_failed", 1]);
      assert.match(first.body.message, /It may already have been charged, so it won't be tried again without saying so\./);
      const [job] = (await jobs()).filter((j) => j.kind === "picture");
      assert.deepEqual([job.state, job.unsure, job.kept], ["stopped", true, false]);
      fail = null;
      const second = await ask();
      assert.deepEqual([second.status, second.body.error, spent("image")], [409, "interrupted", 1]);
      assert.match(second.body.message, /^The last try ended without an answer after it was sent, so it may already have been charged\. Nothing new was started\./);
      const third = await ask();
      assert.deepEqual([third.status, spent("image")], [200, 2], "asked again, it goes on");
    });

    it("isn't paid for again without saying so: writing, which also asks the price again", async () => {
      fail = (kind) => (kind === "ai" ? lost() : null);
      const first = await read(yes(R.compose, { ...write, text: "Lost words" }));
      assert.deepEqual([first.status, spent("ai")], [500, 1]);
      fail = null;
      const second = await read(yes(R.compose, { ...write, text: "Lost words" }));
      assert.deepEqual([second.status, second.body.error, spent("ai")], [409, "interrupted", 1]);
      const third = await read(R.compose.POST(json({ ...write, text: "Lost words" })));
      assert.deepEqual([third.status, third.body.error, spent("ai")], [409, "approve", 1]);
    });

    it("but one that was certainly refused is just tried again", async () => {
      fail = (kind) => (kind === "image" ? Response.json({ error: { message: "Incorrect API key" } }, { status: 401 }) : null);
      const ask = () => read(R.image.POST(json({ ...post, text: "Refused" })));
      assert.deepEqual([(await ask()).status, spent("image")], [502, 1]);
      fail = null;
      assert.deepEqual([(await ask()).status, spent("image")], [200, 2]);
    });

    it("a picture that came as a link that couldn't be fetched is kept, and fetched again for free", async () => {
      process.env.OPENROUTER_API_KEY = "made-up";
      try {
        const { thumbFilesDir } = await import("../../thumbs/files");
        let down = true;
        fail = (kind) => (kind === "download" && down ? new Response("busy", { status: 503 }) : null);
        const first = await read(R.image.POST(json({ ...post, text: "Came as a link", provider: "openrouter", model: "sample/painter" })));
        assert.deepEqual([first.status, first.body.error, spent("image"), spent("download")], [502, "download_failed", 1, 1], JSON.stringify(first.body));
        assert.match(first.body.message, /couldn't be downloaded yet\. Finish it for free to try again\. What was already paid for is kept/);
        const [job] = (await jobs()).filter((j) => j.kind === "picture");
        assert.deepEqual([job.state, job.kept], ["stopped", true]);
        const shown = JSON.stringify([first.body, await jobs()]);
        assert.equal(shown.includes("secret-token") || shown.includes("cdn.picture.test"), false, "the link is never shown");
        assert.deepEqual([(await read(R.image.POST(json({ ...post, text: "Came as a link", provider: "openrouter", model: "sample/painter" })))).status, spent("image")], [502, 1], "trying again while it's down is free");
        down = false;
        const done = await act(job.id, "finish");
        assert.deepEqual([done.status, spent("image")], [200, 1]);
        const name = decodeURIComponent(done.body.url).split("name=")[1];
        assert.ok(readFileSync(path.join(thumbFilesDir(), name)).equals(IMAGE));
        await act(job.id, "taken");
        const kept = readdirSync(paid.paidDir()).map((f) => readFileSync(path.join(paid.paidDir(), f), "utf8")).join("");
        assert.equal(kept.includes("secret-token"), false, "and once it's done, the link isn't kept");
      } finally {
        delete process.env.OPENROUTER_API_KEY;
      }
    });
  });

  describe("leaving the page", () => {
    it("doesn't stop the job. Coming back shows it running, then its result, and asking again is free", async () => {
      for (const [what, buys, ask] of [
        ["a picture", "image", (o: object) => R.image.POST(json({ ...post, text: "Left early" }, o))],
        ["writing", "ai", (o: object) => yes(R.compose, { ...write, text: "Left early" }, o)],
        ["ideas", "ai", (o: object) => yes(R.ideas, { property: P, kinds: ["video"] }, o)],
      ] as const) {
        calls.length = 0;
        const page = new AbortController();
        const open = gate(buys);
        const first = ask({ signal: page.signal, place: "somewhere" });
        await until(() => spent(buys) === 1);
        page.abort();
        let [job] = await jobs();
        assert.deepEqual([job.state, job.place, job.ready], ["running", "somewhere", false], what);
        assert.deepEqual(
          [(await act(job.id, "open")).status, (await act(job.id, "taken")).status, (await act(job.id, "dismiss")).status], [409, 404, 404],
          "a running one can't be opened, taken or dismissed",
        );
        open();
        const result = await read(first);
        [job] = await jobs();
        assert.deepEqual([job.state, job.ready], ["done", true], what);
        const again = await read(ask({}));
        assert.deepEqual([again.body.paid.how, again.body.paid.id, spent(buys)], ["earlier", job.id, 1], what);
        assert.deepEqual([again.body.url, again.body.text], [result.body.url, result.body.text]);
        // Once a page has it, the same request is a new one.
        assert.equal((await act(job.id, "taken")).status, 200);
        assert.deepEqual(await jobs(), []);
        const fresh = await read(ask({}));
        assert.deepEqual([fresh.body.paid.how, spent(buys)], ["new", 2], what);
        await act(fresh.body.paid.id, "taken");
      }
    });

    it("another page can't take a result from one that's still waiting for it, or has only just had it", async () => {
      const open = gate("image");
      const waiting = read(R.image.POST(json({ ...post, text: "Mine" })));
      await until(() => spent("image") === 1);
      assert.equal((await jobs())[0].ready, false);
      open();
      const made = await waiting;
      const { id } = made.body.paid;
      assert.deepEqual([(await jobs())[0].state, (await jobs())[0].ready, (await act(id, "open")).status], ["done", false, 409]);
      later();
      assert.equal((await jobs())[0].ready, true, "if it never says it has the result, another page can have it");
      const got = await act(id, "open");
      assert.deepEqual([got.status, got.body.url, got.body.paid.how, spent("image")], [200, made.body.url, "earlier", 1]);
    });

    it("only one of two windows can open a result, until it's had time to say it's safe", async () => {
      const page = new AbortController();
      const open = gate("image");
      const left = read(R.image.POST(json({ ...post, text: "Two windows" }, { signal: page.signal })));
      await until(() => spent("image") === 1);
      page.abort();
      open();
      const { id } = (await left).body.paid;
      const both = await Promise.all([act(id, "open"), act(id, "open")]);
      assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
      assert.equal((await act(id, "open", OTHER)).status, 409, "and never another profile's");
      later();
      assert.equal((await act(id, "open")).status, 200);
      await act(id, "taken");
      assert.equal((await act(id, "open")).status, 409);
      assert.equal(spent("image"), 1);
    });

    it("a preview is only shown, so every page can have it until another is asked for", async () => {
      const ask = () => read(R.preview.GET(at(`property=${encodeURIComponent(P)}&handle=shown`)));
      const first = await ask();
      const { id } = first.body.paid;
      assert.equal((await jobs()).find((j) => j.id === id)!.ready, true);
      const both = await Promise.all([act(id, "open"), act(id, "open")]);
      assert.deepEqual(both.map((r) => [r.status, r.body.posts.length]), [[200, first.body.posts.length], [200, first.body.posts.length]]);
      assert.deepEqual([(await ask()).body.paid.how, spent("x")], ["earlier", 1]);
      await act(id, "taken");
      assert.deepEqual([(await ask()).body.paid.how, spent("x")], ["new", 2]);
    });
  });

  describe("after a restart", () => {
    it("a result nobody took is still there, and asking again is free", async () => {
      const first = await read(yes(R.compose, { ...write, text: "Before the restart" }));
      restart();
      const [job] = await jobs();
      assert.deepEqual([job.state, job.ready, (await act(job.id, "open")).body.text], ["done", true, first.body.text]);
      const again = await read(yes(R.compose, { ...write, text: "Before the restart" }));
      assert.deepEqual([again.body.paid.how, again.body.text, spent("ai")], ["earlier", first.body.text, 1]);
      await act(job.id, "taken");
      restart();
      assert.deepEqual(await jobs(), [], "once it's taken, nothing is left on disk");
    });

    it("during a paid step: it says it may have been charged, and buys nothing until it's asked again", async () => {
      const open = gate("image");
      const cut = read(R.image.POST(json({ ...post, text: "Cut off" })));
      await until(() => spent("image") === 1);
      restart();
      const [job] = await jobs();
      assert.deepEqual([job.state, job.unsure, job.kept], ["stopped", true, false]);
      const asked = await read(R.image.POST(json({ ...post, text: "Cut off" })));
      assert.deepEqual([asked.status, asked.body.error, spent("image")], [409, "interrupted", 1]);
      assert.match(asked.body.message, /may already have been charged\. Nothing new was started\./);
      open();
      const again = await read(R.image.POST(json({ ...post, text: "Cut off" })));
      assert.deepEqual([again.body.paid.how, spent("image")], ["new", 2]);
      await cut;
    });

    it("after buying something, but before saving it: what it bought is kept, and used", async () => {
      let bought = 0;
      const job = (save: () => Promise<void>) =>
        paid.paidJob({
          kind: "write", property: P, input: "crash", label: "Cut off",
          work: async (pay) => {
            const words = await pay.buy("words", async () => `bought ${(bought += 1)}`);
            await save();
            return { status: 200, body: { words } };
          },
        });
      let saving = false;
      void job(() => {
        saving = true;
        return new Promise(() => undefined);
      });
      await until(() => saving);
      restart();
      const [kept] = await jobs();
      assert.deepEqual([kept.state, kept.kept, kept.unsure, bought], ["stopped", true, false, 1]);
      const again = await job(async () => undefined);
      assert.deepEqual([again.ok && again.answer.body, bought], [{ words: "bought 1" }, 1]);
    });

    it("goes on from what had been paid for: only the second page of posts is bought", async () => {
      let page = 0;
      fail = (kind) => (kind === "x" && (page += 1) === 2 ? new Response("busy", { status: 500 }) : null);
      const cut = await read(R.index.POST(json({ property: P, handle: "twopages", limit: 50 })));
      assert.deepEqual([cut.status, spent("x")], [502, 2]);
      assert.match(cut.body.message, /What was already paid for is kept, and won't be paid for again\./);
      restart();
      fail = null;
      calls.length = 0;
      const again = await read(R.index.POST(json({ property: P, handle: "twopages", limit: 50 })));
      assert.deepEqual([again.status, again.body.fetched, spent("x")], [200, 3, 1]);
    });
  });

  describe("when what was bought can't be saved", () => {
    /** `n` makes each one new. */
    const cases: [what: string, table: string, ask: (n: number) => Promise<{ status: number; body: Record<string, any> }>, saved: () => Promise<number>, want: number][] = [
      ["posts", "kb_pages", (n) => read(R.index.POST(json({ property: OTHER, handle: `saver${n}`, limit: 20 }))), () => count("kb_pages", "property=$1 AND url LIKE 'x:tweet/%'", [OTHER]), 2],
      ["ideas", "x_ideas", (n) => read(yes(R.ideas, { property: OTHER, kinds: ["post"], count: n })), () => count("x_ideas", "property=$1", [OTHER]), 1],
      ["sample posts", "kb_pages", (n) => read(R.samples.POST(json({ property: OTHER, texts: [`Keep me ${n}`, `And me ${n}`] }))), () => count("x_samples", "property=$1", [OTHER]), 2],
      ["a source", "kb_pages", (n) => read(R.assets.POST(json({ property: OTHER, text: `A source to keep ${n}` }))), () => count("x_assets", "property=$1 AND kind='text'", [OTHER]), 1],
    ];
    let turn = 0;
    for (const [what, table, askFor, saved, want] of cases) {
      for (const how of ["by asking again", "by finishing it, even after a restart"] as const) {
        it(`${what} can be saved for free, once, ${how}`, async () => {
          const n = (turn += 1);
          const ask = () => askFor(n);
          const before = await saved();
          let id = "";
          let bought = 0;
          await withBroken(table, "INSERT", async () => {
            const first = await ask();
            assert.deepEqual([first.status, first.body.error], [500, "unsaved"], JSON.stringify(first.body));
            assert.match(first.body.message, /the disk is full\. What was already paid for is kept, and won't be paid for again\./);
            id = first.body.paid.id;
            bought = spent();
            assert.ok(bought > 0);
            assert.deepEqual([(await ask()).status, spent()], [500, bought], "trying while it still can't be saved is free too");
          });
          if (how !== "by asking again") {
            restart();
            // Another profile can't see it, finish it or throw it away.
            assert.deepEqual([(await jobs(P)).length, (await act(id, "finish", P)).status, (await act(id, "dismiss", P)).status], [0, 404, 404]);
            const [job] = await jobs(OTHER);
            assert.deepEqual([job.state, job.kept, job.problem?.includes("the disk is full")], ["stopped", true, true]);
            fail = () => assert.fail("finishing must never pay");
            // Pressed twice at once.
            const both = await Promise.all([act(id, "finish", OTHER), act(id, "finish", OTHER)]);
            assert.deepEqual(both.map((r) => r.status), [200, 200], JSON.stringify(both[0].body));
          } else assert.equal((await ask()).status, 200);
          assert.equal((await saved()) - before, want, "saved once");
          assert.equal(spent(), bought, "and nothing was bought again");
        });
      }
    }

    it("a picture whose file can't be saved can be saved for free, once, even after a restart", async () => {
      const { thumbFilesDir } = await import("../../thumbs/files");
      const ask = () => read(R.image.POST(json({ ...post, text: "No room for the file" })));
      await read(R.image.POST(json({ ...post, text: "This makes the folder" })));
      const dir = path.join(thumbFilesDir(), "generated");
      const before = readdirSync(dir);
      calls.length = 0;
      chmodSync(dir, 0o500);
      let id = "";
      try {
        const [first, again] = [await ask(), await ask()];
        assert.equal(spent("image"), 1, `the picture was paid for ${spent("image")} times`);
        assert.deepEqual([first.status, first.body.error, again.status], [500, "unsaved", 500], JSON.stringify(first.body));
        assert.match(first.body.message, /What was already paid for is kept, and won't be paid for again\./);
        id = first.body.paid.id;
      } finally {
        chmodSync(dir, 0o700);
      }
      restart();
      const job = (await jobs()).find((j) => j.id === id)!;
      assert.deepEqual([job.state, job.kept], ["stopped", true]);
      const both = await Promise.all([act(id, "finish"), act(id, "finish")]);
      assert.deepEqual([both.map((r) => r.status), both[0].body.url === both[1].body.url, spent("image")], [[200, 200], true, 1]);
      const made = readdirSync(dir).filter((name) => !before.includes(name));
      assert.deepEqual([made.length, decodeURIComponent(both[0].body.url).endsWith(made[0]), readFileSync(path.join(dir, made[0])).equals(IMAGE)], [1, true, true], "one file, with the picture in it");
      assert.deepEqual([(await ask()).body.paid.how, spent("image")], ["earlier", 1]);
    });

    it("finishing never pays for something that was never bought", async () => {
      await sql("INSERT INTO x_trackers (property, kind, target, enabled) VALUES ($1,'topic','boots',true)", [P]);
      try {
        fail = (kind) => (kind === "ai" ? new Response("{}", { status: 500 }) : null);
        const first = await read(yes(R.ideas, { property: P, kinds: ["post"], count: 1 }));
        assert.ok(first.status >= 400);
        assert.equal(spent("x"), 1);
        const [job] = await jobs();
        assert.deepEqual([job.state, job.kept], ["stopped", true]);
        fail = null;
        calls.length = 0;
        const done = await act(job.id, "finish");
        assert.ok(done.status >= 400);
        assert.match(done.body.message, /Part of this was never made, so finishing it isn't free/);
        assert.deepEqual([spent("x"), spent("ai")], [0, 0]);
        const again = await read(yes(R.ideas, { property: P, kinds: ["post"], count: 1 }));
        assert.deepEqual([again.status, spent("x"), spent("ai")], [200, 0, 1], "asking again only buys what's missing");
      } finally {
        await sql("DELETE FROM x_trackers WHERE property=$1", [P]);
      }
    });

    it("an AI answer that can't be used isn't kept, so asking again gets a new one", async () => {
      fail = (kind) => (kind === "ai" ? Response.json({ choices: [{ message: { content: "Sorry, no." } }] }) : null);
      const first = await read(yes(R.ideas, { property: P, kinds: ["video"], count: 2 }));
      assert.deepEqual([first.status, first.body.error], [502, "bad_json"]);
      fail = null;
      const again = await read(yes(R.ideas, { property: P, kinds: ["video"], count: 2 }));
      assert.deepEqual([again.status, spent("ai")], [200, 2]);
    });
  });

  describe("if it can't be sure, it doesn't pay", () => {
    it("when the kept jobs can't be read. Once they can be, it works again", async () => {
      restart();
      const dir = paid.paidDir();
      renameSync(dir, `${dir}-away`);
      writeFileSync(dir, "in the way");
      try {
        for (const [what, , , ask] of CASES.slice(0, 14)) {
          const res = await ask();
          assert.deepEqual([res.status, res.body.error, spent()], [503, "unsure", 0], what);
          assert.match(res.body.message, /didn't start anything or spend anything/);
        }
        assert.equal((await R.paid.GET(at(`property=${encodeURIComponent(P)}`))).status, 500, "and the page isn't told there's nothing");
      } finally {
        rmSync(dir);
        renameSync(`${dir}-away`, dir);
      }
      assert.equal((await read(R.image.POST(json({ ...post, text: "Now it works" })))).status, 200);
    });

    it("when the job can't be written down first", async () => {
      await jobs();
      chmodSync(paid.paidDir(), 0o500);
      try {
        const res = await read(R.image.POST(json({ ...post, text: "No room" })));
        assert.deepEqual([res.status, res.body.error, spent()], [507, "cant_keep", 0]);
      } finally {
        chmodSync(paid.paidDir(), 0o700);
      }
      assert.deepEqual(await jobs(), []);
      assert.equal((await read(R.image.POST(json({ ...post, text: "No room" })))).status, 200);
    });

    it("and the user is told that, even when it's something the job could do without", async () => {
      await jobs();
      chmodSync(paid.paidDir(), 0o500);
      try {
        for (const [what, ask] of [
          ["writing from the brain", () => yes(R.compose, { ...write, source: "brain", text: undefined, seed: "boots" })],
          ["writing from notes", () => yes(R.compose, { ...write, text: "No room for this either" })],
          ["ideas", () => yes(R.ideas, { property: P, kinds: ["post"], count: 7 })],
        ] as const) {
          const res = await read(ask());
          assert.deepEqual([res.status, res.body.error, spent()], [507, "cant_keep", 0], what);
        }
      } finally {
        chmodSync(paid.paidDir(), 0o700);
      }
    });

    it("when what it bought can't be written down, it's still given, and still not paid for twice", async () => {
      const open = gate("image");
      const first = read(R.image.POST(json({ ...post, text: "Filled up" })));
      await until(() => spent("image") === 1);
      chmodSync(paid.paidDir(), 0o500);
      try {
        open();
        const a = await first;
        const b = await read(R.image.POST(json({ ...post, text: "Filled up" })));
        assert.deepEqual([a.status, b.body.paid.how, b.body.url, spent("image")], [200, "earlier", a.body.url, 1]);
      } finally {
        chmodSync(paid.paidDir(), 0o700);
      }
    });

    it("when its file was damaged: it says so once, and keeps the file", async () => {
      const made = await read(R.image.POST(json({ ...post, text: "Damaged" })));
      const name = readdirSync(paid.paidDir()).find((f) => f.includes(made.body.paid.id))!;
      writeFileSync(path.join(paid.paidDir(), name), "{not all of it");
      restart();
      const asked = await read(R.image.POST(json({ ...post, text: "Damaged" })));
      assert.deepEqual([asked.status, asked.body.error, spent("image")], [409, "interrupted", 1]);
      assert.equal(readFileSync(path.join(paid.paidDir(), `${name}.damaged`), "utf8"), "{not all of it");
      rmSync(path.join(paid.paidDir(), `${name}.damaged`));
      assert.deepEqual([(await read(R.image.POST(json({ ...post, text: "Damaged" })))).status, spent("image")], [200, 2]);
    });

    it("without a database, or for a profile that isn't there", async () => {
      const held = globalThis as { __seofyPg?: unknown };
      const db = held.__seofyPg;
      held.__seofyPg = null;
      try {
        for (const [what, , , ask] of CASES.filter(([what]) => !/preview|picture's words|key|tools/.test(what))) {
          const res = await ask();
          assert.deepEqual([res.status, res.body.error, spent()], [503, "database unavailable", 0], what);
        }
      } finally {
        held.__seofyPg = db;
      }
      for (const ask of [
        () => R.image.POST(json({ ...post, property: "x:@nobody" })), () => yes(R.compose, { ...write, property: "x:@nobody" }),
        () => R.index.POST(json({ property: "x:@nobody", handle: "payer" })), () => yes(R.ideas, { property: "x:@nobody" }),
      ]) assert.deepEqual([(await ask()).status, spent()], [404, 0]);
    });
  });

  describe("limits", () => {
    it("results nobody has taken are never removed to make room. Nothing new starts instead", async () => {
      await jobs();
      const dir = paid.paidDir();
      const made: string[] = [];
      for (let i = 0; i < paid.MAX_KEPT; i += 1) {
        const id = randomUUID();
        const key = paid.hashOf(`filler ${i}`);
        const name = `${key}.${id}.json`;
        made.push(name);
        // Old, and nobody has taken them.
        writeFileSync(path.join(dir, name), JSON.stringify({ v: 1, id, key, property: P, kind: "write", input: {}, label: "Old", place: null, state: "done", startedAt: 1, endedAt: 2, paying: null, steps: {}, answer: { status: 200, body: { text: "Paid for" } }, problem: null, takenAt: null }));
      }
      restart();
      const res = await read(R.image.POST(json({ ...post, text: "One more" })));
      assert.deepEqual([res.status, res.body.error, spent(), (await jobs()).length], [409, "full", 0, paid.MAX_KEPT]);
      await act(made[0].split(".")[1], "dismiss");
      assert.equal((await read(R.image.POST(json({ ...post, text: "One more" })))).status, 200);
      for (const j of await jobs()) if (j.kind === "write") await act(j.id, "dismiss");
      assert.equal(made.filter((name) => existsSync(path.join(dir, name))).length, 0);
    });

    it("what's saved anyway goes after a day", async () => {
      const made = await read(R.index.POST(json({ property: P, handle: "payer", limit: 10 })));
      const there = () => readdirSync(paid.paidDir()).some((f) => f.includes(made.body.paid.id));
      const job = (globalThis as Record<string, any>).__rnXPaid.jobs.get(made.body.paid.id);
      job.endedAt -= 86_300_000;
      assert.deepEqual([(await jobs()).map((j) => j.id), there()], [[made.body.paid.id], true]);
      job.endedAt -= 200_000;
      assert.deepEqual(await jobs(), []);
      await until(() => !there());
    });

    it("an answer that was shared is only remembered for a while, and never a failure", async () => {
      let made = 0;
      const check = (worth: boolean) => paid.sharedCheck("k", 10_000, async () => (made += 1), () => worth);
      assert.deepEqual([await check(true), await check(true), made], [1, 1, 1]);
      restart();
      assert.deepEqual([await check(false), await check(false), made], [2, 3, 3]);
      await assert.rejects(paid.sharedCheck("bad", 10_000, async () => { throw new Error("no"); }));
      assert.equal(await paid.sharedCheck("bad", 10_000, async () => "yes"), "yes");
    });
  });

  describe("deleting a profile", () => {
    const D = "x:@deleteme";
    it("waits for what's being made, so it isn't lost, and then takes its results with it", async () => {
      await profiles.saveProfile(D, { name: "Gone", handle: "deleteme" } as never);
      const gone = () => read(R.profiles.DELETE(at(`property=${encodeURIComponent(D)}`, "DELETE")));
      const open = gate("image");
      const making = read(R.image.POST(json({ ...post, property: D })));
      await until(() => spent("image") === 1);
      const busy = await gone();
      assert.deepEqual([busy.status, busy.body.error, (await profiles.getProfile(D))?.handle], [409, "busy", "deleteme"]);
      open();
      await making;
      assert.deepEqual(await gone(), { status: 200, body: { ok: true } });
      assert.deepEqual([await jobs(D), await profiles.getProfile(D)], [[], null]);
    });

    it("that fails leaves its results alone, and nothing can start meanwhile", async () => {
      await profiles.saveProfile(D, { name: "Gone", handle: "deleteme" } as never);
      await read(yes(R.compose, { ...write, property: D }));
      const ended = (await paid.closePaid(D))!;
      const during = await read(R.image.POST(json({ ...post, property: D })));
      assert.deepEqual([during.status, during.body.error, spent("image")], [409, "closing", 0]);
      assert.equal(await paid.closePaid(D), null, "and it can't be deleted twice at once");
      await ended(false);
      assert.equal((await jobs(D)).length, 1);
      await (await paid.closePaid(D))!(true);
      assert.deepEqual(await jobs(D), []);
      await profiles.deleteProfile(D);
    });
  });

  it("everything is kept in X Master's own folder, in the data folder", () => {
    assert.equal(path.relative(scratch, paid.paidDir()), path.join("x-master", "paid"));
  });
});
