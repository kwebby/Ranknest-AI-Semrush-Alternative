// What happens to a slide's paid image when something goes wrong, and what its image was made from
// (lib/ai/paid-images, lib/ai/image-charge, ./render, ./made-from, and the image and kept routes), on a
// REAL PGlite and real files in the run's scratch data folder. Only the provider is made up
// (./provider), and every paid call is counted.
//
// "Restarting" forgets everything that's only in memory (forgetPaidMemory). Disk problems are real ones:
// a folder that can't be read or written, or a disk that's full for one image.
// `node lib/carousels/__tests__/run.mjs kept`.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { chargeOf, chargeOfFetchError } from "../../ai/image-charge";
import { MAX_IN_MEMORY, MAX_RECORDS, forgetGone, forgetPaidImages, forgetPaidMemory, paidImagesDir, startPaid } from "../../ai/paid-images";
import { pg } from "../../db/pg";
import { isOutdated } from "../made-from";
import { SLIDE_WAIT, RenderSlideError, renderCarouselSlide, waitForSlide } from "../render";
import { createCarousel, deleteCarousel, getCarousel, updateCarousel, type CreateCarouselInput } from "../store";
import type { CarouselDoc, CarouselSlide } from "../types";
import { answerLinks, imageProvider, useProvider } from "./provider";

const imageRoute = await import("../../../app/api/carousels/image/route");
// The user said yes to the price question (lib/carousels/price), unless a test says otherwise.
const { imageApprovalFor } = await import("../price");
const approvedFor = async (body: Record<string, unknown>) => ({ approved: await imageApprovalFor(String(body.id ?? "")).catch(() => null), ...body });
const keptRoute = await import("../../../app/api/carousels/kept/route");

const HOST = "127.0.0.1:7085";
const data = process.env.SEOFY_DATA_DIR!;
const SECRET = "https://files.example-provider.com/out.png?token=very-private";

const slide = (n: number, extra: Partial<CarouselSlide> = {}): CarouselSlide => ({
  id: `s${n}`,
  index: n - 1,
  role: "body",
  headline: `Headline ${n}`,
  body: `Body ${n}`,
  visual: `visual ${n}`,
  imagePrompt: "",
  imageUrl: null,
  status: "draft",
  error: null,
  ...extra,
});

async function seed(extra: Partial<CreateCarouselInput> = {}): Promise<CarouselDoc> {
  const doc = await createCarousel({
    property: "sc-domain:example.com",
    title: "Kept",
    presetId: "bold-editorial",
    ratio: "4:5",
    quality: "low",
    source: { kind: "topic", topic: "audits" },
    brand: { source: "none", colors: [] },
    credit: { handle: "", website: "", showOnAll: true },
    slides: [1, 2, 3].map((n) => slide(n)),
    ...extra,
  });
  assert.ok(doc, "the database opens in the scratch folder");
  return doc;
}

const read = async (id: string): Promise<CarouselDoc> => (await getCarousel(id))!;
const edit = async (id: string, slideId: string, text: Partial<CarouselSlide>) => {
  const doc = await read(id);
  await updateCarousel(id, { slides: doc.slides.map((s) => (s.id === slideId ? { ...s, ...text } : s)) }, { ifUpdatedAt: doc.updatedAt });
};

interface Answer {
  status: number;
  json: { url?: string; error?: string; message?: string; token?: string; current?: string; already?: boolean; kept?: boolean; slide?: CarouselSlide; doc?: CarouselDoc };
}
async function post(route: { POST: (req: NextRequest) => Promise<Response> }, body: Record<string, unknown>): Promise<Answer> {
  const res = await route.POST(
    new NextRequest(`http://${HOST}/api/carousels/x`, { method: "POST", headers: { host: HOST, "content-type": "application/json" }, body: JSON.stringify(route === imageRoute ? await approvedFor(body) : body) }),
  );
  return { status: res.status, json: (await res.json()) as Answer["json"] };
}
const paint = (doc: CarouselDoc, more: Record<string, unknown> = {}) => post(imageRoute, { id: doc.id, slideIndex: 0, slideId: "s1", ...more });
const save = (doc: CarouselDoc, token: string, more: Record<string, unknown> = {}) => post(keptRoute, { id: doc.id, slideId: "s1", token, action: "save", ...more });

interface Waiting {
  token: string;
  slide: string;
  state: string;
  message: string;
}
async function waiting(id: string): Promise<Waiting[]> {
  const res = await imageRoute.GET(new NextRequest(`http://${HOST}/api/carousels/image?id=${id}`));
  const json = (await res.json()) as { waiting: Waiting[] | null };
  assert.ok(json.waiting, "it could be read");
  return json.waiting;
}

/** Every file a folder has, at any depth. */
function filesIn(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? filesIn(path.join(dir, f.name)) : [path.join(dir, f.name)]));
}
const keptFiles = (doc: CarouselDoc) => filesIn(path.join(paidImagesDir(), `carousel-${doc.id}`));
const savedFiles = (token: string) => [...filesIn(path.join(data, "carousel-images")), ...filesIn(path.join(data, "thumb-files"))].filter((f) => f.includes(token));
const restart = forgetPaidMemory;

/* ───────────────────────────── making things go wrong ───────────────────────────── */

const undo: (() => void)[] = [];
const putBack = () => {
  for (const fix of undo.splice(0).reverse()) fix();
};

/** Changes what a folder allows, until putBack. It's made first if it isn't there. */
function allow(dir: string, mode: number): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.chmodSync(dir, mode);
  undo.push(() => fs.chmodSync(dir, 0o700));
}

/** The disk is full for an image, but a small record still fits. */
function fullForImages(): void {
  const real = fs.writeFileSync;
  fs.writeFileSync = ((file: number, content: unknown, ...rest: unknown[]) => {
    if (Buffer.isBuffer(content)) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    return (real as (...args: unknown[]) => void)(file, content, ...rest);
  }) as typeof fs.writeFileSync;
  undo.push(() => {
    fs.writeFileSync = real;
  });
}

/** Runs in place of each carousel save. Call `run` to make the real one. */
async function onSave(instead: (run: () => Promise<unknown>) => Promise<unknown>): Promise<void> {
  const db = (await pg()) as unknown as { query: (sql: string, params?: unknown[]) => Promise<unknown> };
  const real = db.query;
  db.query = (sql, params) => (/^\s*UPDATE carousels/.test(sql) ? instead(() => real(sql, params)) : real(sql, params));
  undo.push(() => {
    db.query = real;
  });
}
const saveFails = () => onSave(() => Promise.reject(new Error("the database is busy")));

/** Everything that's logged until putBack, to show that a private link isn't. */
function logged(): string[] {
  const lines: string[] = [];
  for (const level of ["error", "warn", "log", "info"] as const) {
    const real = console[level];
    console[level] = (...args: unknown[]) => void lines.push(args.map((a) => (a instanceof Error ? `${a.stack} ${JSON.stringify(a)}` : JSON.stringify(a))).join(" "));
    undo.push(() => {
      console[level] = real;
    });
  }
  return lines;
}

/** A slide whose image was paid for, but couldn't be saved. Answers with its token. */
async function keptImage(doc: CarouselDoc, paid: ReturnType<typeof imageProvider>, more: Record<string, unknown> = {}): Promise<string> {
  const n = paid.calls.length + 1;
  await saveFails();
  const run = paint(doc, more);
  (await paid.call(n, run)).finish();
  assert.deepEqual([(await run).status, (await run).json.error], [500, "save_failed"]);
  putBack();
  return (await waiting(doc.id)).at(-1)!.token;
}

function suite(name: string, tests: () => void): void {
  describe(name, () => {
    useProvider();
    afterEach(() => {
      putBack();
      restart();
      SLIDE_WAIT.ms = 8 * 60_000;
      answerLinks(null);
      fs.rmSync(path.join(data, "paid-images"), { recursive: true, force: true });
    });
    tests();
  });
}

/* ───────────────────────────── what an image was made from ───────────────────────────── */

suite("what an image was made from", () => {
  it("is the exact text it was asked for with, so it's out of date when the text changed meanwhile, and nothing more is paid", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const run = paint(doc);
    await paid.call(1);
    // The old text is part of the new one, so looking for it in the prompt would find it.
    await edit(doc.id, "s1", { headline: "Headline 1, and more" });
    paid.calls[0].finish();
    const { json } = await run;
    const [now] = (await read(doc.id)).slides;
    assert.deepEqual([now.madeFrom?.headline, now.madeFrom?.body, now.madeFrom?.visual], ["Headline 1", "Body 1", "visual 1"]);
    assert.deepEqual([now.headline, now.imageUrl, isOutdated(now), isOutdated(json.slide!)], ["Headline 1, and more", json.url, true, true]);

    // Nothing is made again by itself.
    const again = await paid.only(1, paint(doc, { onlyIfMissing: true }));
    assert.deepEqual([again.json.url, again.json.already], [json.url, true]);

    await edit(doc.id, "s1", { headline: "Headline 1" });
    assert.equal(isOutdated((await read(doc.id)).slides[0]), false, "its text is what the image was made from again");
    await edit(doc.id, "s1", { visual: "visual" });
    assert.equal(isOutdated((await read(doc.id)).slides[0]), true);
  });

  it("text that's changed and changed back uses the image it has, and pays nothing", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const first = paint(doc);
    (await paid.call(1)).finish();
    const { url } = (await first).json;
    await edit(doc.id, "s1", { headline: "Other words" });
    await edit(doc.id, "s1", { headline: "Headline 1" });
    const again = await paid.only(1, paint(doc, { onlyIfMissing: true, replaceImage: url }));
    assert.deepEqual([again.json.url, again.json.already], [url, true]);

    // Asking for another one on purpose still makes one.
    const next = paint(doc);
    (await paid.call(2, next)).finish();
    assert.notEqual((await next).json.url, url);
  });

  for (const [what, change] of [
    ["the quality", { quality: "high" }],
    ["the size", { ratio: "1:1" }],
    ["the brand's colours", { brand: { source: "custom", colors: ["#112233"] } }],
    ["the credit line", { credit: { handle: "@someone", website: "", showOnAll: true } }],
  ] as const) {
    it(`but not once ${what} changed too`, async () => {
      const doc = await seed();
      const paid = imageProvider();
      const first = paint(doc);
      (await paid.call(1)).finish();
      const { url } = (await first).json;
      await updateCarousel(doc.id, change as never);
      const again = paint(doc, { onlyIfMissing: true, replaceImage: url });
      (await paid.call(2, again)).finish();
      assert.notEqual((await again).json.url, url);
    });
  }

  it("an image from before this was recorded is never called out of date, and counts as old only when it's named", async () => {
    const old = slide(1, { imageUrl: "/api/carousels/img?name=old.png", status: "ready" });
    const doc = await seed({ slides: [old, slide(2), slide(3)] });
    const paid = imageProvider();
    assert.equal(isOutdated(doc.slides[0]), false);
    await paid.only(0, paint(doc, { onlyIfMissing: true }));
    const run = paint(doc, { onlyIfMissing: true, replaceImage: old.imageUrl });
    (await paid.call(1, run)).finish();
    await run;
    assert.ok((await read(doc.id)).slides[0].madeFrom);
  });

  it("stays with its image when an older copy of the slides is saved", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const run = paint(doc);
    (await paid.call(1)).finish();
    const { url } = (await run).json;
    await updateCarousel(doc.id, { slides: doc.slides });
    const [now] = (await read(doc.id)).slides;
    assert.deepEqual([now.imageUrl, now.madeFrom?.headline], [url, "Headline 1"]);
  });
});

/* ───────────────────────────── waiting for a slide ───────────────────────────── */

suite("waiting for a slide that's being painted", () => {
  it("ends when its lock goes, at its time limit, or at Stop, and pays nothing", async () => {
    const doc = await seed();
    const paid = imageProvider();
    assert.equal(await waitForSlide(doc.id, "s1"), true, "it isn't being painted");
    const run = paint(doc);
    await paid.call(1);

    SLIDE_WAIT.ms = 1;
    assert.equal(await waitForSlide(doc.id, "s1"), false, "it took too long");
    assert.equal(await waitForSlide(doc.id, "s2"), true, "another slide isn't held up");
    SLIDE_WAIT.ms = 60_000;
    const stop = new AbortController();
    const stopped = waitForSlide(doc.id, "s1", stop.signal);
    stop.abort();
    assert.equal(await stopped, false);
    assert.equal(await waitForSlide(doc.id, "s1", stop.signal), false, "or before it began");

    const free = waitForSlide(doc.id, "s1");
    paid.calls[0].finish();
    assert.equal(await free, true);
    assert.ok((await read(doc.id)).slides[0].imageUrl, "and its image had been saved by then");
    await run;
    assert.equal(paid.calls.length, 1);
  });
});

/* ───────────────────────────── was it charged for? ───────────────────────────── */

suite("when nobody can tell whether it was charged for", () => {
  it("a timeout says exactly that, and nothing is paid again until somebody says yes", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const run = paint(doc);
    (await paid.call(1)).drop(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    const { status, json } = await run;
    assert.deepEqual([status, json.error], [502, "maybe_charged"]);
    assert.match(json.message!, /^The image request timed out\. RanknestAI can't tell whether the provider charged for it, so it won't try again by itself\. If you try again, you could be charged twice\.$/);
    assert.ok(json.token);

    for (const body of [{}, { onlyIfMissing: true }, { prompt: "Something else" }, { tryAgain: "another-token" }, { tryAgain: true }]) {
      const refused = await paid.only(1, paint(doc, body), JSON.stringify(body));
      assert.deepEqual([refused.status, refused.json.error, refused.json.token], [409, "maybe_charged", json.token]);
      assert.match(refused.json.message!, /can't tell whether the provider charged for it\. Nothing new was started\. If you try again, you could be charged twice\./);
    }
    await edit(doc.id, "s1", { headline: "New words" });
    assert.equal((await paid.only(1, paint(doc))).json.error, "maybe_charged", "new text doesn't change that");
    assert.equal((await waiting(doc.id))[0].state, "unsure");

    const yes = paint(doc, { tryAgain: json.token });
    (await paid.call(2, yes)).finish();
    assert.equal((await yes).status, 200);
    assert.deepEqual([await waiting(doc.id), keptFiles(doc)], [[], []]);
  });

  it("the same after a restart in the middle of a request", async () => {
    const doc = await seed();
    const paid = imageProvider();
    void paint(doc);
    await paid.call(1);
    assert.equal(keptFiles(doc).length, 1, "its record was there before the request was sent");
    // The app closes here: the lock and the request go with it, but not the record.
    restart();
    const g = globalThis as { __ranknestCarouselPaints?: { busy: Set<string> } };
    g.__ranknestCarouselPaints!.busy.clear();

    const [unsure] = await waiting(doc.id);
    assert.equal(unsure.state, "unsure");
    assert.match(unsure.message, /^RanknestAI closed before the answer came back\. RanknestAI can't tell whether/);
    const refused = await paid.only(1, paint(doc, { onlyIfMissing: true }));
    assert.deepEqual([refused.status, refused.json.error, refused.json.token], [409, "maybe_charged", unsure.token]);
    const yes = paint(doc, { tryAgain: unsure.token });
    (await paid.call(2, yes)).finish();
    assert.equal((await yes).status, 200);
  });

  it("a yes covers one request: if that one is certainly free, it asks again before the next", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const run = paint(doc);
    (await paid.call(1)).refuse(500, "broken");
    const { token } = (await run).json;
    const yes = paint(doc, { tryAgain: token });
    (await paid.call(2, yes)).refuse(401, "wrong key");
    assert.equal((await yes).json.error?.includes("HTTP 401"), true);
    const after = await paid.only(2, paint(doc));
    assert.deepEqual([after.json.error, after.json.token], ["maybe_charged", token]);

    // One that may have been charged for takes its place, with a new token.
    const again = paint(doc, { tryAgain: token });
    (await paid.call(3, again)).refuse(500, "broken");
    const next = (await again).json.token;
    assert.notEqual(next, token);
    assert.equal((await paid.only(3, paint(doc, { tryAgain: token }))).json.token, next, "the old yes doesn't count");
    assert.equal((await waiting(doc.id)).length, 1);
  });

  it("two people saying yes at once make one image", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const run = paint(doc);
    (await paid.call(1)).refuse(500, "broken");
    const { token } = (await run).json;
    const both = [paint(doc, { tryAgain: token }), paint(doc, { tryAgain: token })];
    await paid.call(2);
    assert.equal((await paid.only(2, Promise.race(both))).json.error, "already_generating");
    paid.calls[1].finish();
    assert.deepEqual((await Promise.all(both)).map((a) => a.status).sort(), [200, 409]);
    assert.equal(paid.calls.length, 2);
  });

  it("only a certain refusal is free to try again", async () => {
    const paid = imageProvider();
    const cases: [string, Partial<CreateCarouselInput>, number[], number[]][] = [
      ["OpenAI", {}, [401, 429], [400, 403, 404, 408, 409, 500, 503]],
      ["OpenRouter", { provider: "openrouter", modelId: "made-up/painter" }, [401, 402], [400, 403, 404, 408, 429, 500, 503]],
    ];
    for (const [who, extra, free, unknown] of cases) {
      for (const status of [...free, ...unknown]) {
        const doc = await seed(extra);
        const n = paid.calls.length + 1;
        const run = paint(doc);
        (await paid.call(n, run)).refuse(status, "the provider's own words");
        const { json } = await run;
        assert.equal(json.error === "maybe_charged", unknown.includes(status), `${who} ${status}`);
        assert.match(`${json.error} ${json.message}`, /the provider's own words/);
        assert.equal((await waiting(doc.id)).length, unknown.includes(status) ? 1 : 0, `${who} ${status}`);
      }
    }
  });

  it("an answer with no image in it may have been charged for", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const run = paint(doc);
    (await paid.call(1)).finish("");
    assert.equal((await run).json.error, "maybe_charged");
    assert.equal((await paid.only(1, paint(doc))).json.error, "maybe_charged");
  });

  it("a connection that never opened is free, and one that dropped may not be", () => {
    const error = (cause: unknown) => Object.assign(new TypeError("fetch failed"), { cause });
    const host = "api.openai.com";
    const certain = [
      { code: "ENOTFOUND", syscall: "getaddrinfo", hostname: host },
      { code: "ECONNREFUSED", syscall: "connect" },
      { code: "ENETUNREACH", syscall: "connect" },
      { code: "UND_ERR_CONNECT_TIMEOUT" },
      { code: "ECONNREFUSED", errors: [{ code: "ECONNREFUSED", syscall: "connect" }, { code: "ENETUNREACH", syscall: "connect" }] },
    ];
    const uncertain = [
      undefined,
      null,
      { code: "ECONNRESET", syscall: "read" },
      { code: "ENETUNREACH", syscall: "write" },
      { code: "EHOSTUNREACH", syscall: "read" },
      { code: "ETIMEDOUT", syscall: "read" },
      { code: "UND_ERR_SOCKET" },
      { code: "UND_ERR_HEADERS_TIMEOUT" },
      { code: "ENOTFOUND", syscall: "getaddrinfo", hostname: "somewhere-else.example.com" },
      { errors: [{ code: "ECONNREFUSED", syscall: "connect" }, { code: "ECONNRESET", syscall: "read" }] },
      { errors: [] },
    ];
    for (const cause of certain) assert.equal(chargeOfFetchError(error(cause), host), "no", JSON.stringify(cause));
    for (const cause of uncertain) assert.equal(chargeOfFetchError(error(cause), host), "unknown", JSON.stringify(cause));
    assert.equal(chargeOfFetchError(new DOMException("timed out", "TimeoutError"), host), "unknown");
    assert.deepEqual([chargeOf(new Error("not noted")), chargeOf("text"), chargeOf(null)], ["unknown", "unknown", "unknown"]);
  });

  it("another slide of the carousel can still be painted", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const run = paint(doc);
    (await paid.call(1)).refuse(500, "broken");
    await run;
    const other = post(imageRoute, { id: doc.id, slideIndex: 1, slideId: "s2" });
    (await paid.call(2, other)).finish();
    assert.equal((await other).status, 200);
  });
});

/* ───────────────────────────── before anything is sent ───────────────────────────── */

suite("nothing is sent unless it's safe", () => {
  it("when its record can't be written", async () => {
    const doc = await seed();
    const paid = imageProvider();
    allow(paidImagesDir(), 0o500);
    const { status, json } = await paid.only(0, paint(doc));
    assert.deepEqual([status, json.error], [500, "cannot_keep"]);
    assert.match(json.message!, /Nothing was started or paid for\. Check that this computer has free space/);
    putBack();
    const next = paint(doc);
    (await paid.call(1, next)).finish();
    assert.equal((await next).status, 200, "and the slide isn't stuck");
  });

  it("when what's kept can't be read, which never means there's nothing", async () => {
    const doc = await seed();
    const paid = imageProvider();
    allow(paidImagesDir(), 0o000);
    const { status, json } = await paid.only(0, paint(doc));
    assert.deepEqual([status, json.error], [500, "cannot_check"]);
    assert.match(json.message!, /couldn't check whether this image has already been paid for, so nothing was started or paid for/);
    const res = await imageRoute.GET(new NextRequest(`http://${HOST}/api/carousels/image?id=${doc.id}`));
    assert.equal(((await res.json()) as { waiting: unknown }).waiting, null, "and the page isn't told there's nothing");
  });

  it("when one record can't be understood: only its own carousel is held up", async () => {
    const [doc, other] = [await seed(), await seed()];
    const paid = imageProvider();
    const dir = path.join(paidImagesDir(), `carousel-${doc.id}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "00000000-0000-4000-8000-000000000001.json"), "{ half of a rec");
    assert.equal((await paid.only(0, paint(doc))).json.error, "cannot_check");
    const run = paint(other);
    (await paid.call(1, run)).finish();
    assert.equal((await run).status, 200);
    assert.equal(keptFiles(doc).length, 1, "and the record was left alone");
  });

  it("when as many as it can keep are waiting. None is dropped, and it says where they are", async () => {
    const [doc, full] = [await seed(), await seed()];
    const paid = imageProvider();
    const first = await keptImage(full, paid);
    const dir = path.join(paidImagesDir(), `carousel-${full.id}`);
    const record = JSON.parse(fs.readFileSync(path.join(dir, `${first}.json`), "utf8")) as Record<string, unknown>;
    for (let i = 1; i < MAX_RECORDS; i++) {
      const token = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
      fs.writeFileSync(path.join(dir, `${token}.json`), JSON.stringify({ ...record, token }));
      fs.writeFileSync(path.join(dir, `${token}.image.png`), "image");
    }
    const before = keptFiles(full).length;
    const { status, json } = await paid.only(1, paint(doc));
    assert.deepEqual([status, json.error], [409, "paid_images_full"]);
    assert.match(json.message!, new RegExp(`as many unsaved images as it can, so nothing new was started or paid for\\. Save or delete some of them first: they're in carousel #${full.seq}\\.`));
    assert.equal(keptFiles(full).length, before);

    // Saving one makes room.
    assert.equal((await save(full, first)).status, 200);
    const run = paint(doc);
    (await paid.call(2, run)).finish();
    assert.equal((await run).status, 200);
  });

  it("when a Stop comes while the model list is being read", async () => {
    const doc = await seed({ provider: "openrouter", modelId: "made-up/painter" });
    const paid = imageProvider();
    const stop = new AbortController();
    const run = renderCarouselSlide(doc.id, 0, { signal: stop.signal });
    const db = (await pg()) as unknown as { query: (sql: string, params?: unknown[]) => Promise<unknown> };
    const real = db.query;
    let reads = 0;
    db.query = async (sql, params) => {
      const answer = await real(sql, params);
      // The second read is the one it paints from. Everything after that is getting ready.
      if (/^SELECT \* FROM carousels/.test(sql) && ++reads === 2) setImmediate(() => stop.abort());
      return answer;
    };
    undo.push(() => {
      db.query = real;
    });
    await assert.rejects(paid.only(0, run), (err: RenderSlideError) => err.code === "canceled");
    assert.deepEqual(keptFiles(doc), []);
  });
});

/* ───────────────────────────── kept, and saved for free ───────────────────────────── */

suite("a paid image that couldn't be saved", () => {
  it("is still there after a restart, and is saved once, for free", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const token = await keptImage(doc, paid);
    restart();
    const [kept] = await waiting(doc.id);
    assert.deepEqual([kept.token, kept.slide, kept.state, kept.message], [token, "s1", "kept", "This image is paid for but isn't saved. Saving it is free."]);

    const both = await paid.only(1, Promise.all([save(doc, token), save(doc, token)]));
    assert.deepEqual(both.map((a) => a.status), [200, 200]);
    assert.equal(both[0].json.url, both[1].json.url);
    const [now] = (await read(doc.id)).slides;
    assert.deepEqual([now.imageUrl, now.status, now.madeFrom?.headline], [both[0].json.url, "ready", "Headline 1"]);
    assert.deepEqual([await waiting(doc.id), keptFiles(doc), savedFiles(token).length], [[], [], 1]);

    const again = await save(doc, token);
    assert.deepEqual([again.status, again.json.error], [404, "not_kept"]);
    assert.equal(paid.calls.length, 1);
  });

  it("is used for the same request again, even after a restart, and nothing is paid", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const token = await keptImage(doc, paid);
    restart();
    const { status, json } = await paid.only(1, paint(doc));
    assert.deepEqual([status, json.already, json.kept, json.url?.includes(token)], [200, true, true, true]);
    assert.deepEqual(await waiting(doc.id), []);
  });

  it("stays kept when its slide is made again with other words, and then only replaces that image if it's named", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const token = await keptImage(doc, paid);
    await edit(doc.id, "s1", { headline: "New words" });
    const run = paint(doc);
    (await paid.call(2, run)).finish();
    const newer = (await run).json.url!;
    assert.deepEqual((await waiting(doc.id)).map((w) => w.token), [token], "paying for another one didn't drop it");

    for (const replace of [undefined, "/api/carousels/img?name=something-else.png"]) {
      const refused = await save(doc, token, { replace });
      assert.deepEqual([refused.status, refused.json.error, refused.json.current], [409, "newer_image", newer]);
      assert.equal((await read(doc.id)).slides[0].imageUrl, newer);
      assert.equal((await waiting(doc.id)).length, 1, "it's still kept");
    }
    const saved = await save(doc, token, { replace: newer });
    assert.equal(saved.status, 200);
    const [now] = (await read(doc.id)).slides;
    assert.deepEqual([now.imageUrl, isOutdated(now)], [saved.json.url, true], "and it says that it's from older text");
    assert.equal(paid.calls.length, 2);
  });

  it("takes the place of the image it was asked to replace", async () => {
    const doc = await seed({ slides: [slide(1, { imageUrl: "/api/carousels/img?name=old.png", status: "ready" }), slide(2), slide(3)] });
    const paid = imageProvider();
    const token = await keptImage(doc, paid);
    assert.equal((await save(doc, token)).status, 200);
    assert.ok((await read(doc.id)).slides[0].imageUrl?.includes(token));
  });

  it("is saved once when nobody knows whether an earlier save worked", async () => {
    const doc = await seed();
    const paid = imageProvider();
    await onSave(async (run) => {
      await run();
      throw new Error("the answer was lost");
    });
    const run = paint(doc);
    (await paid.call(1)).finish();
    assert.equal((await run).json.error, "save_failed");
    const url = (await read(doc.id)).slides[0].imageUrl!;
    assert.ok(url, "it really was saved");
    putBack();
    restart();

    const [{ token }] = await waiting(doc.id);
    const { status, json } = await paid.only(1, save(doc, token));
    assert.deepEqual([status, json.url, savedFiles(token).length], [200, url, 1], "the same image, at the same address");
    assert.deepEqual(await waiting(doc.id), []);
  });

  it("can't be saved or deleted by another slide, carousel or site", async () => {
    const [doc, other] = [await seed(), await seed()];
    const paid = imageProvider();
    const token = await keptImage(doc, paid);
    for (const action of ["save", "delete"]) {
      for (const [body, code] of [
        [{ id: doc.id, slideId: "s2" }, "not_kept"],
        [{ id: other.id, slideId: "s1" }, "not_kept"],
        [{ id: doc.id, slideId: "gone" }, "slide_changed"],
        [{ id: "../../etc", slideId: "s1" }, "not_found"],
        [{ id: String(doc.seq), slideId: "s1" }, "not_found"],
      ] as const) {
        assert.equal((await post(keptRoute, { ...body, token, action })).json.error, code, `${action} ${JSON.stringify(body)}`);
      }
    }
    const db = await pg();
    await db!.query("UPDATE carousels SET property = 'sc-domain:another-client.com' WHERE id = $1", [doc.id]);
    assert.deepEqual([(await save(doc, token)).json.error, (await post(keptRoute, { id: doc.id, slideId: "s1", token, action: "delete" })).json.error], ["wrong_site", "wrong_site"]);
    assert.equal((await waiting(doc.id)).length, 1);
    assert.equal((await read(other.id)).slides[0].imageUrl, null);
    assert.equal(paid.calls.length, 1);
  });

  it("is deleted only when somebody asks, and the same goes for a warning", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const token = await keptImage(doc, paid);
    assert.deepEqual(await post(keptRoute, { id: doc.id, slideId: "s1", token, action: "delete" }), { status: 200, json: { ok: true } as never });
    assert.deepEqual([await waiting(doc.id), keptFiles(doc)], [[], []]);

    const run = paint(doc);
    (await paid.call(2, run)).refuse(500, "broken");
    const warning = (await run).json.token!;
    assert.equal((await save(doc, warning)).json.error, "maybe_charged", "there's no image to save");
    assert.equal((await post(keptRoute, { id: doc.id, slideId: "s1", token: warning, action: "delete" })).status, 200);
    const next = paint(doc);
    (await paid.call(3, next)).finish();
    assert.equal((await next).status, 200);
  });

  it("isn't dropped when the database can't say whether its carousel is still there", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const run = paint(doc);
    await paid.call(1);
    // Reading the carousel finds nothing, and so does asking if it's gone, because neither gets an answer.
    const db = (await pg()) as unknown as { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };
    const real = db.query;
    db.query = async (sql, params) => {
      if (/^SELECT \* FROM carousels/.test(sql)) return { rows: [] };
      if (/^SELECT id::text AS id FROM carousels/.test(sql)) throw new Error("the database isn't available");
      return real(sql, params);
    };
    undo.push(() => {
      db.query = real;
    });
    paid.calls[0].finish();
    assert.equal((await run).json.error, "save_failed");
    putBack();
    const [kept] = await waiting(doc.id);
    assert.equal((await save(doc, kept.token)).status, 200);
    assert.equal(paid.calls.length, 1);
  });

  it("a save refuses while the slide is being painted, and painting refuses during a save", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const token = await keptImage(doc, paid);
    await edit(doc.id, "s1", { headline: "New words" });
    const run = paint(doc);
    await paid.call(2);
    assert.deepEqual([(await save(doc, token)).status, (await save(doc, token)).json.error], [409, "busy"]);
    paid.calls[1].finish();
    const { url } = (await run).json;

    const saving = save(doc, token, { replace: url });
    const during = paint(doc);
    assert.equal((await paid.only(2, during)).json.error, "already_generating");
    assert.equal((await saving).status, 200);
  });

  it("the routes are for this app's own pages only, and need every field", async () => {
    const doc = await seed();
    const req = new NextRequest(`http://${HOST}/api/carousels/kept`, {
      method: "POST",
      headers: { host: HOST, "content-type": "text/plain" },
      body: JSON.stringify({ id: doc.id, slideId: "s1", token: "x", action: "delete" }),
    });
    assert.ok((await keptRoute.POST(req)).status >= 400);
    for (const body of [{}, { id: doc.id }, { id: doc.id, slideId: "s1", token: "x" }, { id: doc.id, slideId: "s1", token: "x", action: "pay" }, { id: 1, slideId: "s1", token: "x", action: "save" }]) {
      assert.equal((await post(keptRoute, body)).json.error, "missing_fields");
    }
  });
});

/* ───────────────────────────── the disk ───────────────────────────── */

suite("when the disk is the problem", () => {
  it("the image is kept in memory, it says plainly that closing the app loses it, and it's written as soon as there's room", async () => {
    const doc = await seed();
    const paid = imageProvider();
    await saveFails();
    fullForImages();
    const run = paint(doc);
    (await paid.call(1)).finish();
    const { status, json } = await run;
    assert.deepEqual([status, json.error], [500, "save_failed"]);
    assert.match(json.message!, /It's only in memory, because it couldn't be written to disk, so it'll be lost when RanknestAI closes\. Try again before then, and you won't pay for it again\./);
    const [kept] = await waiting(doc.id);
    assert.match(kept.message, /only in memory.*it'll be lost when RanknestAI closes\. Saving it is free\./);
    assert.ok(!keptFiles(doc).some((f) => f.includes(".image.")));

    putBack();
    assert.equal((await waiting(doc.id))[0].message, "This image is paid for but isn't saved. Saving it is free.");
    restart();
    assert.equal((await save(doc, kept.token)).status, 200);
    assert.equal(paid.calls.length, 1);
  });

  it("one that was only in memory can be saved while the disk is still full for it elsewhere", async () => {
    const doc = await seed();
    const paid = imageProvider();
    fullForImages();
    // Its own file can be written: only the kept copy couldn't.
    const run = paint(doc);
    (await paid.call(1)).finish();
    assert.equal((await run).status, 200);
    putBack();
    assert.deepEqual([await waiting(doc.id), keptFiles(doc)], [[], []]);
  });

  it("if the app closes first, it says the image was paid for and can't be recovered, and asks before another charge", async () => {
    const doc = await seed();
    const paid = imageProvider();
    await saveFails();
    fullForImages();
    const run = paint(doc);
    (await paid.call(1)).finish();
    await run;
    putBack();
    restart();
    const [lost] = await waiting(doc.id);
    assert.equal(lost.state, "lost");
    assert.match(lost.message, /^This image was made and paid for, but it was only in memory when RanknestAI closed, so it can't be recovered\.$/);
    const refused = await paid.only(1, paint(doc, { onlyIfMissing: true }));
    assert.deepEqual([refused.status, refused.json.error, refused.json.token], [409, "image_lost", lost.token]);
    assert.match(refused.json.message!, /Nothing new was started\. Making it again is another charge\./);
    assert.equal((await save(doc, lost.token)).json.error, "image_lost");
    const yes = paint(doc, { tryAgain: lost.token });
    (await paid.call(2, yes)).finish();
    assert.equal((await yes).status, 200);
  });

  it("there's a limit on how many are only in memory too, and none is dropped", async () => {
    const paid = imageProvider();
    await saveFails();
    fullForImages();
    const docs: CarouselDoc[] = [];
    for (let i = 1; i <= MAX_IN_MEMORY; i++) {
      docs.push(await seed());
      const run = paint(docs.at(-1)!);
      (await paid.call(i, run)).finish();
      await run;
    }
    const next = await seed();
    assert.equal((await paid.only(MAX_IN_MEMORY, paint(next))).json.error, "paid_images_full");
    putBack();
    for (const doc of docs) assert.equal((await save(doc, (await waiting(doc.id))[0].token)).status, 200);
    assert.equal(paid.calls.length, MAX_IN_MEMORY);
  });

  it("an image whose own file can't be written is kept, and saved later for free", async () => {
    const doc = await seed();
    const paid = imageProvider();
    allow(path.join(data, "carousel-images"), 0o500);
    const run = paint(doc);
    (await paid.call(1)).finish();
    assert.deepEqual([(await run).status, (await run).json.error], [500, "save_failed"]);
    putBack();
    restart();
    const [{ token }] = await waiting(doc.id);
    assert.equal((await save(doc, token)).status, 200);
    assert.equal(paid.calls.length, 1);
  });

  it("an image written just before the app closed counts, even though its record doesn't say so yet", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const token = await keptImage(doc, paid);
    const file = path.join(paidImagesDir(), `carousel-${doc.id}`, `${token}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), state: "sent" }));
    restart();
    assert.equal((await waiting(doc.id))[0].state, "kept");
    assert.equal((await save(doc, token)).status, 200);
  });

  it("records and images are private to this computer's user", async () => {
    const doc = await seed();
    const paid = imageProvider();
    await keptImage(doc, paid);
    assert.equal(keptFiles(doc).length, 2);
    for (const file of keptFiles(doc)) assert.equal(fs.statSync(file).mode & 0o777, 0o600, file);
    assert.equal(fs.statSync(path.join(paidImagesDir(), `carousel-${doc.id}`)).mode & 0o777, 0o700);
  });
});

/* ───────────────────────────── links ───────────────────────────── */

suite("an image that comes as a link", () => {
  const OPENROUTER: Partial<CreateCarouselInput> = { provider: "openrouter", modelId: "made-up/painter" };
  /** Answers the private link. Nothing else is one, such as the Brain's own requests. */
  const onLink = (answer: () => Promise<Response>) => answerLinks((url) => (url === SECRET ? answer() : null));
  const linkOnDisk = (doc: CarouselDoc) => keptFiles(doc).some((f) => fs.readFileSync(f, "utf8").includes(SECRET));

  it("is downloaded and saved, with its link kept on disk until then", async () => {
    const doc = await seed(OPENROUTER);
    const paid = imageProvider();
    let keptFirst = false;
    onLink(() => {
      keptFirst = linkOnDisk(doc);
      return Promise.resolve(new Response("the image", { headers: { "content-type": "image/webp; charset=binary" } }));
    });
    const run = paint(doc);
    (await paid.call(1)).finishWithLink(SECRET);
    const { status, json } = await run;
    assert.equal(status, 200);
    assert.match(json.url!, /^\/api\/thumbs\/file\?name=generated%2F[0-9a-f-]{36}\.webp$/);
    assert.equal(keptFirst, true, "the link was safe before the download");
    assert.deepEqual(keptFiles(doc), []);
  });

  it("if the download fails, it's kept and downloaded again later for free, and its link never leaves its record", async () => {
    const doc = await seed(OPENROUTER);
    const paid = imageProvider();
    const log = logged();
    const shown: unknown[] = [];
    let downloads = 0;
    for (const [i, fail] of [() => Promise.reject(new TypeError(`Failed to parse URL from ${SECRET}`)), () => Promise.resolve(new Response("busy", { status: 503 })), () => Promise.resolve(new Response("slow down", { status: 429 }))].entries()) {
      onLink(() => (downloads++, fail()));
      if (i === 0) {
        const run = paint(doc);
        (await paid.call(1)).finishWithLink(SECRET);
        shown.push(await run);
      } else shown.push(await save(doc, (await waiting(doc.id))[0].token));
      const last = shown.at(-1) as Answer;
      assert.deepEqual([last.status, last.json.error], [502, "image_not_downloaded"]);
      assert.match(last.json.message!, /made and paid for, but it couldn't be downloaded\. It's been kept, so you can save it again for free\./);
      shown.push(await waiting(doc.id));
      assert.equal(linkOnDisk(doc), true);
      restart();
    }
    onLink(() => (downloads++, Promise.resolve(new Response("the image", { headers: { "content-type": "image/png" } }))));
    const saved = await save(doc, (await waiting(doc.id))[0].token);
    shown.push(saved, await read(doc.id));
    assert.equal(saved.status, 200);
    assert.deepEqual([paid.calls.length, downloads, keptFiles(doc)], [1, 4, []]);
    const everything = JSON.stringify(shown) + log.join("\n");
    assert.ok(!everything.includes("very-private") && !everything.includes("example-provider"), "no answer, saved carousel or log has the link");
  });

  it("an expired link says the image was paid for but can't be recovered, and asks before another charge", async () => {
    for (const status of [403, 404, 410]) {
      const doc = await seed(OPENROUTER);
      const paid = imageProvider();
      onLink(() => Promise.resolve(new Response("expired", { status })));
      const run = paint(doc);
      (await paid.call(1)).finishWithLink(SECRET);
      const { json } = await run;
      assert.deepEqual([(await run).status, json.error], [502, "image_lost"], String(status));
      assert.match(json.message!, /made and paid for, but the provider's link to it has expired, so it can't be recovered/);
      assert.equal(linkOnDisk(doc), false, "its link is no use now, so it's gone");
      restart();
      const refused = await paid.only(1, paint(doc));
      assert.deepEqual([refused.json.error, refused.json.token], ["image_lost", json.token]);
      const yes = paint(doc, { tryAgain: json.token });
      (await paid.call(2, yes)).finish();
      assert.equal((await yes).status, 200);
    }
  });
});

/* ───────────────────────────── deleting ───────────────────────────── */

suite("what's kept goes when its slide or carousel does", () => {
  it("a removed slide's goes, and the other slides' stay", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const token = await keptImage(doc, paid);
    const other = await keptImage(doc, paid, { slideIndex: 1, slideId: "s2" });
    assert.deepEqual((await waiting(doc.id)).map((w) => w.token).sort(), [token, other].sort());
    const now = await read(doc.id);
    await updateCarousel(doc.id, { title: "A new title" });
    assert.equal((await waiting(doc.id)).length, 2, "other changes don't touch them");
    await updateCarousel(doc.id, { slides: now.slides.filter((s) => s.id !== "s1") }, { ifUpdatedAt: (await read(doc.id)).updatedAt });
    assert.deepEqual((await waiting(doc.id)).map((w) => w.token), [other]);
    assert.ok(!keptFiles(doc).some((f) => f.includes(token)));
  });

  it("a save that didn't go through removes nothing", async () => {
    const doc = await seed();
    const paid = imageProvider();
    await keptImage(doc, paid);
    await saveFails();
    await assert.rejects(updateCarousel(doc.id, { slides: doc.slides.slice(1) }, { ifUpdatedAt: doc.updatedAt }));
    await assert.rejects(updateCarousel(doc.id, { slides: doc.slides.slice(1) }));
    putBack();
    assert.equal((await waiting(doc.id)).length, 1);
  });

  it("a deleted carousel's go, on disk and in memory, and another carousel's stay", async () => {
    const [doc, other] = [await seed(), await seed()];
    const paid = imageProvider();
    await keptImage(doc, paid);
    await keptImage(other, paid);
    await deleteCarousel(doc.id.toUpperCase());
    assert.deepEqual([keptFiles(doc), (await waiting(other.id)).length], [[], 1]);

    await saveFails();
    fullForImages();
    const run = paint(other, { prompt: "Another one" });
    (await paid.call(3, run)).finish();
    await run;
    putBack();
    await deleteCarousel(other.id);
    assert.deepEqual([keptFiles(other), await waiting(other.id)], [[], []]);
  });

  it("so do the ones a carousel or slide was having made when it was deleted, whatever came of them", async () => {
    const [doc, unsure] = [await seed(), await seed()];
    const paid = imageProvider();
    const run = paint(doc);
    await paid.call(1);
    const failing = paint(unsure);
    await paid.call(2);
    await deleteCarousel(doc.id);
    await deleteCarousel(unsure.id);
    paid.calls[0].finish();
    paid.calls[1].refuse(500, "broken");
    const { json } = await run;
    assert.equal(json.error, "not_added");
    await failing;
    assert.deepEqual([keptFiles(doc), keptFiles(unsure)], [[], []]);
  });

  it("what a restored backup leaves behind goes after a week, but never when the database can't be asked", async () => {
    const doc = await seed();
    const paid = imageProvider();
    await keptImage(doc, paid);
    const gone = { tool: "thumb" as const, id: "00000000-0000-4000-8000-00000000aaaa" };
    startPaid({ owner: gone, site: null, label: "thumbnail #1", request: "x", save: null });
    restart();
    const left = () => filesIn(path.join(paidImagesDir(), `thumb-${gone.id}`)).length;
    const day = 24 * 60 * 60_000;

    await forgetGone(Date.now() + 6 * day);
    assert.equal(left(), 1, "there's still time to undo the restore");
    const db = (await pg()) as unknown as { query: (sql: string, params?: unknown[]) => Promise<unknown> };
    const real = db.query;
    db.query = () => Promise.reject(new Error("the database isn't available"));
    undo.push(() => {
      db.query = real;
    });
    await forgetGone(Date.now() + 8 * day);
    assert.equal(left(), 1);
    putBack();
    await forgetGone(Date.now() + 9 * day);
    assert.deepEqual([left(), (await waiting(doc.id)).length], [0, 1], "and a carousel that's still there keeps its own");
  });

  it("a saved image's file that a crash left behind goes too, but never one that's waiting or being saved", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const token = await keptImage(doc, paid);
    const leftover = path.join(paidImagesDir(), `carousel-${doc.id}`, "00000000-0000-4000-8000-00000000bbbb.image.png");
    fs.writeFileSync(leftover, "saved already");
    const run = post(imageRoute, { id: doc.id, slideIndex: 1, slideId: "s2" });
    await paid.call(2, run);
    const before = keptFiles(doc).length;
    await forgetGone(Date.now() + 2 * 60 * 60_000); // it looks at most once an hour
    assert.deepEqual([fs.existsSync(leftover), keptFiles(doc).length], [false, before - 1]);
    paid.calls[1].finish();
    assert.equal((await run).status, 200);
    assert.equal((await save(doc, token)).status, 200);
  });

  it("a record that's missing what it needs isn't used, and leaves nothing stuck", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const token = await keptImage(doc, paid);
    const file = path.join(paidImagesDir(), `carousel-${doc.id}`, `${token}.json`);
    const whole = fs.readFileSync(file, "utf8");
    const { save: _, ...rest } = JSON.parse(whole) as Record<string, unknown>;
    fs.writeFileSync(file, JSON.stringify(rest));
    assert.equal((await save(doc, token)).json.error, "cannot_check");
    fs.writeFileSync(file, JSON.stringify({ ...rest, save: null }));
    assert.equal((await save(doc, token)).json.error, "save_failed");
    fs.writeFileSync(file, whole);
    assert.equal((await save(doc, token)).status, 200, "it's fine again as soon as its record is");
    assert.equal(paid.calls.length, 1);
  });

  it("an id that isn't one can't reach any other folder", () => {
    const outside = path.join(data, "keep-me.json");
    fs.writeFileSync(outside, "{}");
    for (const id of ["..", "../..", "", "x/../../y"]) forgetPaidImages({ tool: "carousel", id });
    assert.ok(fs.existsSync(outside));
    assert.throws(() => startPaid({ owner: { tool: "carousel", id: ".." }, site: null, label: "x", request: "x", save: null }), /nothing was started|Nothing was started/);
  });
});
