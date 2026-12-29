// Nobody pays twice for the same slide, and a paid image always goes on its own slide
// (lib/carousels/render.ts, store.ts, and the image and prompt routes), on a REAL PGlite in the run's
// scratch data folder.
//
// The paid call is made up: it waits until the test finishes it, and every one is counted. Nothing can
// reach the internet, in these tests or after them (`localOnly`). Any other request fails its group of
// tests. Nothing here uses a timer: where the order matters, the test holds the database's answer
// instead (`onQuery`).
// `node lib/carousels/__tests__/run.mjs paidonce`.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { NextRequest } from "next/server";
import { embedBacklog, whenIngestIdle } from "@/lib/brain/ingest";
import { pg } from "@/lib/db/pg";
import { ALREADY_GENERATING, RenderSlideError, renderCarouselSlide, slidesBeingPainted } from "../render";
import { SAVE_TRIES, createCarousel, deleteCarousel, getCarousel, updateCarousel, withOwnIds } from "../store";
import type { CarouselDoc, CarouselSlide } from "../types";

const imageRoute = await import("../../../app/api/carousels/image/route");
// The user said yes to the price question (lib/carousels/price), unless a test says otherwise.
const { imageApprovalFor } = await import("../price");
const approvedFor = async (body: object) => ({ approved: await imageApprovalFor(String((body as { id?: unknown }).id ?? "")).catch(() => null), ...body });
const promptRoute = await import("../../../app/api/carousels/prompt/route");

/* ───────────────────────────── the made-up paid call ───────────────────────────── */

interface PaidCall {
  prompt: string;
  finish(): void;
  fail(error: Error): void;
}

/** Any request that isn't the paid call. Background code hides its errors, so they're also checked at the end. */
const strays: string[] = [];
const calls: PaidCall[] = [];
let waiting: (() => void)[] = [];
const PNG = Buffer.from("not really a picture").toString("base64");

/** Waits for the nth paid call since the test began. */
async function call(n: number): Promise<PaidCall> {
  while (calls.length < n) await new Promise<void>((go) => waiting.push(go));
  return calls[n - 1];
}

/**
 * SAFETY: from each group's end, this is the only real `fetch`, and it only reaches this Mac. These
 * groups set a made-up OpenAI key, and the Brain reads it in the background a moment before it makes a
 * request. If that request came after the group had put `fetch` back, it could reach OpenAI. Nothing
 * puts the original back. (The PDF tests only use their own server, on this Mac.) It isn't set as this
 * file loads, because another file's first group can already be running then, with its own.
 */
const originalFetch = globalThis.fetch;
const localOnly: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw new Error(`tests don't use the internet: ${url.host}`);
  return originalFetch(input, init);
};
const realKey = process.env.OPENAI_API_KEY;

function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  // The Brain makes saved text searchable with the same key. This is a refused key's answer, so it uses keywords.
  if (url === "https://api.openai.com/v1/embeddings") return Promise.resolve(Response.json({ error: { message: "made up" } }, { status: 401 }));
  if (!/^https:\/\/api\.openai\.com\/v1\/images\/(generations|edits)$/.test(url)) {
    strays.push(url);
    throw new Error(`the test asked for ${url}`);
  }
  const prompt = init?.body instanceof FormData ? String(init.body.get("prompt")) : (JSON.parse(String(init?.body)) as { prompt: string }).prompt;
  return new Promise<Response>((resolve, reject) => {
    calls.push({ prompt, finish: () => resolve(Response.json({ data: [{ b64_json: PNG }] })), fail: reject });
    for (const go of waiting.splice(0)) go();
  });
}

/* ───────────────────────────── the database, held where a test needs it ───────────────────────────── */

type Answer = { rows: unknown[] };
type Query = (sql: string, params?: unknown[]) => Promise<Answer>;
const db = (await pg()) as unknown as { query: Query };
assert.ok(db, "the database opens in the scratch folder");
const realQuery = db.query.bind(db);
/** Runs in place of each query. Call `run` to make the real one. */
let onQuery: ((sql: string, run: () => Promise<Answer>) => Promise<Answer>) | null = null;

const isRead = (sql: string) => /^\s*SELECT \* FROM carousels WHERE/.test(sql);
const isSave = (sql: string) => /^\s*UPDATE carousels/.test(sql);

/**
 * Makes the next matching query as usual, but holds back its answer. `reached` resolves once the
 * query has been made, and `release` lets its answer through.
 */
function holdAnswer(match: (sql: string) => boolean): { reached: Promise<void>; release: () => void } {
  let release!: () => void;
  let reach!: () => void;
  const reached = new Promise<void>((go) => (reach = go));
  const gate = new Promise<void>((go) => (release = go));
  let used = false;
  onQuery = async (sql, run) => {
    if (used || !match(sql)) return run();
    used = true;
    const answer = await run();
    reach();
    await gate;
    return answer;
  };
  return { reached, release };
}

/**
 * Every carousel that's saved also updates the Brain in the background. This waits for those saves. One
 * adds its search text just after it finishes, so it looks again before it ends.
 */
async function brainIdle(): Promise<void> {
  for (let quiet = 0; quiet < 3; quiet += embedBacklog() ? 0 : 1) {
    await whenIngestIdle();
    await new Promise((go) => setImmediate(go));
  }
}

// At the end of the whole run the PDF tests close the database, and closing it during one of those
// saves never ends. Cleanup runs in the order it was added and this file comes first, so this waits for
// the other files' saves too, just before the database closes.
after(brainIdle);

/**
 * A group of tests with the made-up paid call and the held database. They're on only while the group
 * runs: every test file here shares one process, and the PDF tests need the real ones.
 */
function suite(name: string, tests: () => void): void {
  describe(name, () => {
    before(() => {
      process.env.OPENAI_API_KEY = "made-up-for-this-test";
      globalThis.fetch = fakeFetch as typeof fetch;
      db.query = (sql, params) => (onQuery ? onQuery(sql, () => realQuery(sql, params)) : realQuery(sql, params));
    });
    afterEach(() => {
      onQuery = null;
      calls.length = 0;
      waiting = [];
    });
    after(async () => {
      await brainIdle();
      db.query = realQuery;
      globalThis.fetch = localOnly;
      if (realKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = realKey;
      assert.deepEqual(strays.splice(0), [], "nothing else was asked for, not even in the background");
    });
    tests();
  });
}

/* ───────────────────────────── carousels ───────────────────────────── */

const slide = (n: number, imageUrl: string | null = null): CarouselSlide => ({
  id: `s${n}`,
  index: n - 1,
  role: n === 1 ? "hook" : n === 5 ? "cta" : "body",
  headline: `Headline ${n}`,
  body: `Body ${n}`,
  visual: `visual ${n}`,
  imagePrompt: "",
  imageUrl,
  status: imageUrl ? "ready" : "draft",
  error: null,
});

async function seed(slides: CarouselSlide[] = [1, 2, 3, 4, 5].map((n) => slide(n))): Promise<CarouselDoc> {
  const doc = await createCarousel({
    property: "sc-domain:example.com",
    title: "Paid once",
    presetId: "bold-editorial",
    ratio: "4:5",
    quality: "medium",
    source: { kind: "topic", topic: "tents" },
    brand: { source: "none", colors: [] },
    credit: { handle: "", website: "", showOnAll: true },
    slides,
  });
  assert.ok(doc, "the carousel is saved");
  return doc;
}

const read = async (id: string): Promise<CarouselDoc> => {
  const doc = await getCarousel(id);
  assert.ok(doc, "the carousel is still there");
  return doc;
};

/** Each slide that has an image, by its headline, so the list shows whose image it is. */
const images = (doc: CarouselDoc) => Object.fromEntries(doc.slides.filter((s) => s.imageUrl).map((s) => [s.headline, s.imageUrl]));

/** A save as AI chat or another window makes it: on the newest copy, changing only what `change` does. */
async function edit(id: string, change: (slides: CarouselSlide[]) => CarouselSlide[]): Promise<CarouselDoc> {
  const doc = await read(id);
  const saved = await updateCarousel(id, { slides: change(doc.slides).map((s, index) => ({ ...s, index })) }, { ifUpdatedAt: doc.updatedAt });
  assert.ok(saved);
  return saved;
}

/** What the request was refused with. */
async function refused(run: Promise<unknown>): Promise<RenderSlideError> {
  const err = await run.then(
    () => assert.fail("it should have been refused"),
    (e: unknown) => e as RenderSlideError,
  );
  assert.equal(err.name, "RenderSlideError", String((err as Error).stack));
  return err;
}

/* ───────────────────────────── paid once ───────────────────────────── */

suite("a slide is never paid for twice", () => {
  it("when it's asked for twice at once, and again before the first is done", async () => {
    const doc = await seed();
    const both = [renderCarouselSlide(doc.id, 0), renderCarouselSlide(doc.id, 0)].map((run) => run.catch((e: RenderSlideError) => e));
    const first = await call(1);
    const late = await refused(renderCarouselSlide(doc.id, 0));
    assert.deepEqual([late.code, late.status, late.made], ["already_generating", 409, undefined]);
    assert.match(late.message, /already being made, so a second one wasn't started or charged/);

    first.finish();
    const ends = await Promise.all(both);
    assert.deepEqual(ends.map((e) => (e instanceof RenderSlideError ? e.code : "painted")).sort(), ["already_generating", "painted"]);
    assert.equal(calls.length, 1);
    assert.deepEqual(Object.keys(images(await read(doc.id))), ["Headline 1"]);
  });

  it("by the carousel's id and by its short number, in any case", async () => {
    const doc = await seed();
    const first = renderCarouselSlide(String(doc.seq), 1);
    const paid = await call(1);
    for (const id of [doc.id, doc.id.toUpperCase(), String(doc.seq)]) {
      assert.equal((await refused(renderCarouselSlide(id, 1))).code, "already_generating", id);
      assert.equal((await refused(renderCarouselSlide(id, 4, { slideId: "s2" }))).code, "already_generating", `${id}, by the slide's id`);
    }
    paid.finish();
    await first;
    assert.equal(calls.length, 1);
  });

  it("when it moves while it's being painted, and is asked for again in its new place", async () => {
    const doc = await seed();
    const first = renderCarouselSlide(doc.id, 1);
    const paid = await call(1);
    await edit(doc.id, ([a, b, c, d, e]) => [a, c, d, b, e]);
    assert.equal((await refused(renderCarouselSlide(doc.id, 3))).code, "already_generating", "Headline 2 is there now");
    // The slide in its old place is a different one, so it can be painted.
    const other = renderCarouselSlide(doc.id, 1);
    (await call(2)).finish();
    paid.finish();
    assert.deepEqual([(await first).slide.headline, (await other).slide.headline], ["Headline 2", "Headline 3"]);
    assert.equal(calls.length, 2);
  });

  it("by another copy of this code, as Next.js can give each route", async () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const jiti = createJiti(import.meta.url, { alias: { "@": path.resolve(here, "../../..") }, moduleCache: false, fsCache: false });
    const other = await jiti.import<typeof import("../render")>(path.resolve(here, "../render.ts"));
    assert.notEqual(other.renderCarouselSlide, renderCarouselSlide, "it's a separate copy");

    const doc = await seed();
    const first = renderCarouselSlide(doc.id, 2);
    const paid = await call(1);
    assert.equal((await refused(other.renderCarouselSlide(doc.id, 2))).code, "already_generating");
    assert.deepEqual(other.slidesBeingPainted(doc.id), ["s3"]);
    paid.finish();
    await first;
    assert.equal(calls.length, 1);
  });

  it("when a request arrives during the paid call, but finds its slide only after the image is saved", async () => {
    const doc = await seed();
    const first = renderCarouselSlide(doc.id, 0);
    const paid = await call(1);
    const held = holdAnswer(isRead);
    const late = renderCarouselSlide(doc.id, 0);
    await held.reached;
    paid.finish();
    await first;
    assert.deepEqual(slidesBeingPainted(doc.id), [], "the lock has gone");
    const end = refused(late);
    held.release();
    assert.equal((await end).code, "already_generating");
    assert.equal(calls.length, 1);
  });

  it("when a missing slide got its image somewhere else after the page loaded", async () => {
    const doc = await seed();
    await edit(doc.id, (slides) => slides.map((s) => (s.id === "s3" ? { ...s, imageUrl: "/api/carousels/img?name=elsewhere.png", status: "ready" } : s)));
    const out = await renderCarouselSlide(doc.id, 2, { onlyIfMissing: true });
    assert.deepEqual([out.url, out.already, out.doc?.slides[2].imageUrl], ["/api/carousels/img?name=elsewhere.png", true, "/api/carousels/img?name=elsewhere.png"]);
    assert.equal(calls.length, 0);
  });

  it("when a missing slide gets its image between the first look and the lock", async () => {
    const doc = await seed();
    const first = renderCarouselSlide(doc.id, 0, { onlyIfMissing: true });
    const paid = await call(1);
    const held = holdAnswer(isRead);
    const late = renderCarouselSlide(doc.id, 0, { onlyIfMissing: true });
    await held.reached;
    paid.finish();
    const made = await first;
    held.release();
    const out = await late;
    assert.deepEqual([out.url, out.already], [made.url, true], "its first look still had no image, so only the second one counts");
    assert.equal(calls.length, 1);
  });

  it("but painting it again on purpose, once it's done, makes a new image", async () => {
    const doc = await seed();
    const urls: string[] = [];
    for (let n = 1; n <= 2; n += 1) {
      const run = renderCarouselSlide(doc.id, 0);
      (await call(n)).finish();
      const out = await run;
      assert.equal(out.already, undefined);
      urls.push(out.url);
    }
    assert.equal(calls.length, 2);
    assert.notEqual(urls[0], urls[1]);
    assert.equal((await read(doc.id)).slides[0].imageUrl, urls[1]);
  });

  it("with an image of the old text: that one is replaced, and any other is kept", async () => {
    const old = "/api/carousels/img?name=old.png";
    const doc = await seed([slide(1, old), slide(2), slide(3)]);
    const run = renderCarouselSlide(doc.id, 0, { onlyIfMissing: true, replaceImage: old });
    (await call(1)).finish();
    const made = await run;
    assert.equal(made.already, undefined);
    // Now its image is a newer one, so the same request pays for nothing.
    const again = await renderCarouselSlide(doc.id, 0, { onlyIfMissing: true, replaceImage: old });
    assert.deepEqual([again.url, again.already], [made.url, true]);
    assert.equal(calls.length, 1);
  });
});

/* ───────────────────────────── when something goes wrong ───────────────────────────── */

suite("the lock always goes, but never while an image is being paid for", () => {
  it("after the image call fails or times out, the slide can be painted, once somebody says yes to a possible second charge", async () => {
    const doc = await seed();
    let tryAgain: string | undefined;
    for (const [n, error] of [
      [1, new Error("refused by the model")],
      [2, new DOMException("The operation was aborted due to timeout", "TimeoutError")],
    ] as const) {
      const run = refused(renderCarouselSlide(doc.id, 0, { tryAgain }));
      (await call(n)).fail(error);
      const err = await run;
      // Neither says whether it was charged for, so it isn't tried again without asking.
      assert.deepEqual([err.code, err.status, err.made], ["maybe_charged", 502, undefined]);
      assert.deepEqual(slidesBeingPainted(doc.id), []);
      const asked = await refused(renderCarouselSlide(doc.id, 0, { tryAgain }));
      assert.deepEqual([asked.code, asked.status, asked.more.token], ["maybe_charged", 409, err.more.token]);
      tryAgain = err.more.token;
    }
    const run = renderCarouselSlide(doc.id, 0, { onlyIfMissing: true, tryAgain });
    (await call(3)).finish();
    assert.ok((await run).url);
    assert.equal(calls.length, 3, "one for each try");
  });

  it("a cancelled request keeps it until its image is saved, and then nobody has to pay again", async () => {
    const doc = await seed();
    const stop = new AbortController();
    const first = renderCarouselSlide(doc.id, 0, { signal: stop.signal });
    const paid = await call(1);
    stop.abort();
    assert.equal((await refused(renderCarouselSlide(doc.id, 0))).code, "already_generating");
    paid.finish();
    const made = await first;
    const again = await renderCarouselSlide(doc.id, 0, { onlyIfMissing: true });
    assert.deepEqual([again.url, again.already], [made.url, true]);
    assert.equal(calls.length, 1);
  });

  it("one cancelled before the image call pays nothing, and frees the slide", async () => {
    const doc = await seed();
    // Cancelled after it takes the lock: its second look at the carousel is the first thing it does then.
    const stop = new AbortController();
    let reads = 0;
    onQuery = async (sql, run) => {
      const answer = await run();
      if (isRead(sql) && ++reads === 2) stop.abort();
      return answer;
    };
    assert.equal((await refused(renderCarouselSlide(doc.id, 0, { signal: stop.signal }))).code, "canceled");
    assert.equal((await refused(renderCarouselSlide(doc.id, 0, { signal: AbortSignal.abort() }))).code, "canceled");
    onQuery = null;
    assert.equal(calls.length, 0);
    const run = renderCarouselSlide(doc.id, 0);
    (await call(1)).finish();
    assert.ok((await run).url);
  });

  it("an image that couldn't be saved is kept, and the next try saves it without paying again", async () => {
    const doc = await seed();
    onQuery = (sql, run) => (isSave(sql) ? Promise.reject(new Error("the disk is full")) : run());
    const run = refused(renderCarouselSlide(doc.id, 0));
    (await call(1)).finish();
    const err = await run;
    assert.deepEqual([err.code, err.status], ["save_failed", 500]);
    assert.match(err.message, /couldn't be saved.*try again, and you won't pay for it again/s);
    assert.ok(err.made, "it says which image it was");
    assert.ok(!err.message.includes("disk"), "the database's own words are for the log");
    assert.deepEqual(slidesBeingPainted(doc.id), []);

    onQuery = null;
    const again = await renderCarouselSlide(doc.id, 0);
    assert.deepEqual([again.url, again.already], [err.made, true]);
    assert.equal((await read(doc.id)).slides[0].imageUrl, err.made);
    assert.equal(calls.length, 1);

    // It's on its slide now, so asking for another one on purpose makes another one.
    const next = renderCarouselSlide(doc.id, 0);
    (await call(2)).finish();
    assert.notEqual((await next).url, err.made);
  });

  it("but a kept image is never used for text that has changed since", async () => {
    const doc = await seed();
    onQuery = (sql, run) => (isSave(sql) ? Promise.reject(new Error("the disk is full")) : run());
    const run = refused(renderCarouselSlide(doc.id, 0));
    (await call(1)).finish();
    const kept = (await run).made;
    onQuery = null;
    await edit(doc.id, (slides) => slides.map((s) => (s.id === "s1" ? { ...s, headline: "New words" } : s)));
    const next = renderCarouselSlide(doc.id, 0, { onlyIfMissing: true });
    const paid = await call(2);
    assert.match(paid.prompt, /New words/);
    paid.finish();
    assert.notEqual((await next).url, kept);
  });
});

/* ───────────────────────────── saving ───────────────────────────── */

suite("saving an image undoes nothing else", () => {
  it("two different slides, finished together, both keep their images", async () => {
    const doc = await seed();
    const one = renderCarouselSlide(doc.id, 0);
    const first = await call(1);
    const two = renderCarouselSlide(doc.id, 3);
    const second = await call(2);

    // The first reads the carousel to save its image. Before it saves, the second saves its own.
    const held = holdAnswer(isRead);
    first.finish();
    await held.reached;
    second.finish();
    const b = await two;
    held.release();
    const a = await one;
    assert.deepEqual(images(await read(doc.id)), { "Headline 1": a.url, "Headline 4": b.url });
    assert.equal(calls.length, 2);
  });

  it("text that's edited between reading and saving is kept", async () => {
    const doc = await seed();
    const run = renderCarouselSlide(doc.id, 1);
    const paid = await call(1);
    const held = holdAnswer(isRead);
    paid.finish();
    await held.reached;
    await edit(doc.id, (slides) => slides.map((s) => (s.id === "s2" || s.id === "s4" ? { ...s, body: `Edited ${s.id}` } : s)));
    held.release();
    const out = await run;
    const saved = await read(doc.id);
    assert.deepEqual(saved.slides.map((s) => s.body), ["Body 1", "Edited s2", "Body 3", "Edited s4", "Body 5"]);
    assert.deepEqual(images(saved), { "Headline 2": out.url });
    assert.equal(out.doc?.slides[3].body, "Edited s4", "and the page is told");
    assert.equal(calls.length, 1, "saving again doesn't make another image");
  });

  it("gives up after a few tries, keeps the image, and says so", async () => {
    const doc = await seed();
    const run = refused(renderCarouselSlide(doc.id, 0));
    const paid = await call(1);
    let saves = 0;
    onQuery = async (sql, go) => {
      // Another save always gets in first.
      if (isSave(sql)) {
        saves += 1;
        await realQuery("UPDATE carousels SET updated_at = updated_at + interval '1 second' WHERE id=$1", [doc.id]);
      }
      return go();
    };
    paid.finish();
    const err = await run;
    assert.equal(err.code, "save_failed");
    assert.equal(saves, SAVE_TRIES);
    onQuery = null;
    const again = await renderCarouselSlide(doc.id, 0);
    assert.deepEqual([again.url, again.already], [err.made, true]);
    assert.equal(calls.length, 1);
  });
});

/* ───────────────────────────── the right slide ───────────────────────────── */

suite("an image always goes on the slide it was made for", () => {
  const between = async (change: (slides: CarouselSlide[]) => CarouselSlide[], opts: { slideId?: string } = {}) => {
    const doc = await seed();
    const run = renderCarouselSlide(doc.id, 2, opts).catch((e: RenderSlideError) => e);
    const paid = await call(1);
    await edit(doc.id, change);
    paid.finish();
    return { doc, out: await run, saved: await read(doc.id) };
  };

  it("when it's moved while its image is being made", async () => {
    for (const opts of [{}, { slideId: "s3" }]) {
      const { out, saved } = await between(([a, b, c, d, e]) => [a, c, d, b, e], opts);
      assert.ok(!(out instanceof RenderSlideError));
      assert.deepEqual(saved.slides.map((s) => s.id), ["s1", "s3", "s4", "s2", "s5"], "and it stays where it was moved");
      assert.deepEqual(images(saved), { "Headline 3": out.url });
      assert.deepEqual([out.slide.id, out.slide.imageUrl], ["s3", out.url], "the answer is about that slide too");
      calls.length = 0;
    }
  });

  it("when another slide is added or removed before it", async () => {
    const added = await between(([a, ...rest]) => [a, { ...slide(9), id: "new" }, ...rest]);
    assert.ok(!(added.out instanceof RenderSlideError));
    assert.deepEqual(images(added.saved), { "Headline 3": added.out.url });
    calls.length = 0;
    const removed = await between((slides) => slides.filter((s) => s.id !== "s2"));
    assert.ok(!(removed.out instanceof RenderSlideError));
    assert.deepEqual(images(removed.saved), { "Headline 3": removed.out.url });
  });

  it("when its own slide is removed: the image goes nowhere else, its file is kept, and it says so", async () => {
    const { doc, out, saved } = await between((slides) => slides.filter((s) => s.id !== "s3"));
    assert.ok(out instanceof RenderSlideError);
    assert.deepEqual([out.code, out.status], ["not_added", 409]);
    assert.match(out.message, /image was made, but its slide was removed.*wasn't added\. The image file has been kept/);
    assert.ok(out.made, "the paid image is reported, so it's still counted");
    const file = path.join(process.env.SEOFY_DATA_DIR as string, "carousel-images", new URL(out.made, "http://app.invalid").searchParams.get("name") ?? "");
    assert.ok(existsSync(file), "its file is there");
    assert.deepEqual(images(saved), {});
    assert.deepEqual(slidesBeingPainted(doc.id), []);
  });

  it("when its carousel is deleted: nothing is written, and no other carousel gets it", async () => {
    const other = await seed();
    const doc = await seed();
    const run = refused(renderCarouselSlide(doc.id, 0));
    const paid = await call(1);
    await deleteCarousel(doc.id);
    paid.finish();
    const err = await run;
    assert.equal(err.code, "not_added");
    assert.match(err.message, /its carousel was deleted/);
    assert.ok(err.made);
    assert.equal(await getCarousel(doc.id), null, "it isn't brought back");
    assert.deepEqual(images(await read(other.id)), {});
    assert.equal((await refused(renderCarouselSlide(doc.id, 0))).code, "not_found");
    assert.equal(calls.length, 1);
  });

  it("wherever that slide is now, whatever place was asked for", async () => {
    const doc = await seed();
    const run = renderCarouselSlide(doc.id, 0, { slideId: "s4" });
    const paid = await call(1);
    assert.match(paid.prompt, /Headline 4/);
    paid.finish();
    const out = await run;
    assert.deepEqual(images(await read(doc.id)), { "Headline 4": out.url });
  });

  it("and nothing is paid when that slide has already gone, even after it was looked up", async () => {
    const doc = await seed();
    await edit(doc.id, (slides) => slides.filter((s) => s.id !== "s3"));
    const gone = await refused(renderCarouselSlide(doc.id, 2, { slideId: "s3" }));
    assert.deepEqual([gone.code, gone.status], ["slide_changed", 409]);
    assert.match(gone.message, /nothing was made or paid for/);

    // By place: the slide is fixed when the request arrives. It's removed before the second look.
    const held = holdAnswer(isRead);
    const late = refused(renderCarouselSlide(doc.id, 2));
    await held.reached;
    await edit(doc.id, (slides) => slides.filter((s) => s.id !== "s4"));
    held.release();
    assert.equal((await late).code, "slide_changed", "not the slide that's in its place now");
    assert.equal((await refused(renderCarouselSlide(doc.id, 99))).code, "bad_slide");
    assert.equal(calls.length, 0);
  });
});

/* ───────────────────────────── ids ───────────────────────────── */

suite("slides with no id, or the same one", () => {
  const bare = (n: number): CarouselSlide => ({ ...slide(n), id: undefined as unknown as string });

  it("each have an id of their own when they're read, the same one every time", async () => {
    const doc = await seed([bare(1), slide(2), { ...slide(3), id: "s2" }, bare(4), { ...slide(5), id: "slide-1" }]);
    const ids = doc.slides.map((s) => s.id);
    assert.equal(new Set(ids).size, 5, ids.join(", "));
    assert.ok(!ids.includes("s2"), "the shared id finds neither slide, not just the first one");
    assert.equal(ids[4], "slide-1", "an id of its own is never changed");
    assert.deepEqual((await read(doc.id)).slides.map((s) => s.id), ids);
    assert.deepEqual(withOwnIds(doc.slides), doc.slides);
    const moved = await edit(doc.id, ([a, b, c, d, e]) => [a, c, b, d, e]);
    assert.deepEqual(moved.slides.map((s) => s.id), [ids[0], ids[2], ids[1], ids[3], ids[4]], "a save keeps them, so they move with their slides");
    assert.deepEqual((await read(doc.id)).slides.map((s) => s.headline), ["Headline 1", "Headline 3", "Headline 2", "Headline 4", "Headline 5"]);
  });

  it("are painted one by one, each on its own slide, and the shared id is refused", async () => {
    const doc = await seed([slide(1), { ...slide(2), id: "same" }, { ...slide(3), id: "same" }, bare(4), slide(5)]);
    assert.equal((await refused(renderCarouselSlide(doc.id, 2, { slideId: "same" }))).code, "slide_changed");
    assert.equal(calls.length, 0);
    const runs = [1, 2, 3].map((at) => renderCarouselSlide(doc.id, at));
    (await call(3)).finish();
    calls[0].finish();
    calls[1].finish();
    const [two, three, four] = await Promise.all(runs);
    assert.deepEqual(images(await read(doc.id)), { "Headline 2": two.url, "Headline 3": three.url, "Headline 4": four.url });
    assert.equal(calls.length, 3);
  });
});

/* ───────────────────────────── a save from an older copy ───────────────────────────── */

suite("a save without ifUpdatedAt", () => {
  const url = "/api/carousels/img?name=paid.png";

  it("can't take away an image, which stays with its slide and not its place", async () => {
    const doc = await seed();
    await edit(doc.id, (slides) => slides.map((s) => (s.id === "s3" ? { ...s, imageUrl: url, status: "ready" } : s)));
    // An older copy, with new text and a new order.
    const [a, b, c, d, e] = doc.slides;
    const saved = await updateCarousel(doc.id, { slides: [a, { ...c, body: "New words" }, b, d, e] });
    assert.deepEqual(saved?.slides.map((s) => [s.id, s.body, s.imageUrl]), [
      ["s1", "Body 1", null],
      ["s3", "New words", url],
      ["s2", "Body 2", null],
      ["s4", "Body 4", null],
      ["s5", "Body 5", null],
    ]);
    assert.equal(saved?.slides[1].status, "ready");
    const out = await renderCarouselSlide(doc.id, 1, { onlyIfMissing: true });
    assert.deepEqual([out.url, out.already], [url, true]);
    assert.equal(calls.length, 0);
  });

  it("keeps an image that's saved while it's being made ready", async () => {
    const doc = await seed();
    const held = holdAnswer(isRead);
    const save = updateCarousel(doc.id, { slides: doc.slides.map((s) => ({ ...s, body: "Older copy" })) });
    await held.reached;
    await edit(doc.id, (slides) => slides.map((s) => (s.id === "s2" ? { ...s, imageUrl: url, status: "ready" } : s)));
    held.release();
    const saved = await save;
    assert.deepEqual(saved?.slides.map((s) => [s.body, s.imageUrl]), [1, 2, 3, 4, 5].map((n) => ["Older copy", n === 2 ? url : null]));
  });

  it("gives an image to no slide when two in the save share its id", async () => {
    const doc = await seed([slide(1, url), slide(2), slide(3)]);
    const saved = await updateCarousel(doc.id, { slides: [{ ...slide(1), headline: "A" }, { ...slide(2), id: "s1", headline: "B" }, slide(3)] });
    assert.deepEqual(images(saved as CarouselDoc), {});
  });

  it("can still replace an image, and with ifUpdatedAt an image can be removed", async () => {
    const doc = await seed([slide(1, url), slide(2), slide(3)]);
    const newer = "/api/carousels/img?name=newer.png";
    assert.equal((await updateCarousel(doc.id, { slides: doc.slides.map((s) => (s.id === "s1" ? { ...s, imageUrl: newer } : s)) }))?.slides[0].imageUrl, newer);
    const removed = await edit(doc.id, (slides) => slides.map((s) => ({ ...s, imageUrl: null, status: "draft" as const })));
    assert.deepEqual(images(removed), {});
  });
});

/* ───────────────────────────── the routes ───────────────────────────── */

suite("the carousel routes", () => {
  const ORIGIN = "http://127.0.0.1:7171";
  const headers = { host: "127.0.0.1:7171", "content-type": "application/json", origin: ORIGIN, "sec-fetch-site": "same-origin" };
  const post = async (route: { POST: (req: NextRequest) => Promise<Response> }, body: object, signal?: AbortSignal) => {
    const res = await route.POST(new NextRequest(`${ORIGIN}/api/carousels/x`, { method: "POST", headers, body: JSON.stringify(route === imageRoute ? await approvedFor(body) : body), signal }));
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };
  const painting = async (id: string) => ((await (await imageRoute.GET(new NextRequest(`${ORIGIN}/api/carousels/image?id=${id}`))).json()) as { painting: string[] }).painting;

  it("say what's being painted, and refuse a second request with a sentence", async () => {
    const doc = await seed();
    const first = post(imageRoute, { id: doc.seq, slideIndex: 1 });
    const paid = await call(1);
    assert.deepEqual(await painting(doc.id), ["s2"]);
    assert.deepEqual(await painting("nothing-like-this"), []);
    assert.deepEqual(await painting(""), []);
    const second = await post(imageRoute, { id: doc.id, slideIndex: 0, slideId: "s2", onlyIfMissing: true });
    assert.deepEqual(second, {
      status: 409,
      json: { error: "already_generating", message: ALREADY_GENERATING },
    });
    paid.finish();
    const done = await first;
    assert.equal(done.status, 200);
    assert.ok(!("already" in done.json));
    assert.deepEqual(await painting(doc.id), []);

    const third = await post(imageRoute, { id: doc.id, slideIndex: 0, slideId: "s2", onlyIfMissing: true });
    assert.deepEqual([third.status, third.json.url, third.json.already], [200, done.json.url, true]);
    assert.equal(calls.length, 1);
  });

  it("finish the image when the page goes away", async () => {
    const doc = await seed();
    const gone = new AbortController();
    const first = post(imageRoute, { id: doc.id, slideIndex: 0 }, gone.signal);
    const paid = await call(1);
    gone.abort();
    assert.deepEqual(await painting(doc.id), ["s1"]);
    paid.finish();
    await first;
    assert.ok((await read(doc.id)).slides[0].imageUrl);
    assert.equal(calls.length, 1);
  });

  it("take only real values: anything else is ignored", async () => {
    const doc = await seed([slide(1, "/api/carousels/img?name=had.png"), slide(2), slide(3)]);
    const run = post(imageRoute, { id: doc.id, slideIndex: 0, slideId: 7, onlyIfMissing: "true", replaceImage: {} });
    (await call(1)).finish();
    assert.equal((await run).status, 200, "a plain request, so it paints the slide again");
  });

  it("write a prompt for the slide that's named, wherever it is", async () => {
    const doc = await seed();
    await edit(doc.id, ([a, b, c, d, e]) => [a, d, b, c, e]);
    const named = await post(promptRoute, { id: doc.id, slideIndex: 1, slideId: "s2" });
    assert.match(String(named.json.prompt), /Headline 2/);
    assert.match(String(named.json.prompt), /3\/5/, "with the number it has now");
    const place = await post(promptRoute, { id: doc.id, slideIndex: 1 });
    assert.match(String(place.json.prompt), /Headline 4/);
    const gone = await post(promptRoute, { id: doc.id, slideIndex: 1, slideId: "gone" });
    assert.deepEqual([gone.status, gone.json.error], [409, "slide_changed"]);
    assert.equal(calls.length, 0);
  });
});
