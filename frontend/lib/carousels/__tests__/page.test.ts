// The Carousels page's painting (lib/carousels/useCarousels.ts over components/carousels/painting.ts), end to end in one
// process: the page's real hook, the real routes, renderCarouselSlide and a REAL PGlite. Only the
// image provider is made up (./provider); every paid call is counted and answered by hand.
//  - leaving does not stop "Generate missing"; the page that opens the carousel next (by its id or
//    its short number) shows the progress, its Stop works, and nothing can start a second run;
//  - an image that lands while that page is still reading the carousel is not missed;
//  - a finished image, and the rest of the loop, never go into another carousel;
//  - the saved carousel decides what is missing: a slide that got its image elsewhere shows it, free;
//  - a slide AI chat is painting is not paid for and not a failure: the loop waits for it, and stops
//    there and says so if it takes too long;
//  - a failed slide can be tried again, and only that one is paid for.
// The page's checks on a busy slide don't wait here (`clock`).
// `node lib/carousels/__tests__/run.mjs page`.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { MAX_CHECKS, clock, paintingOf } from "../../../components/carousels/painting";
import { mount } from "../../../components/dashboard/__tests__/hookRunner";
import { pg } from "../../db/pg";
import { renderCarouselSlide } from "../render";
import { createCarousel, getCarousel, updateCarousel } from "../store";
import type { CarouselDoc, CarouselSlide } from "../types";
import { useCarousels } from "../useCarousels";
import { imageProvider, useProvider } from "./provider";

const imageRoute = await import("../../../app/api/carousels/image/route");
const { imageApprovalFor } = await import("../price");
const docRoute = await import("../../../app/api/carousels/[id]/route");

const HOST = "127.0.0.1:7085";

/* ───────────────────────────── the app's routes, as the page reaches them ───────────────────────────── */

const requests: { method: string; path: string }[] = [];
/** Set to hold back the next read's answer: what it read stays as it was then. */
let holdRead: { got: () => void; until: Promise<void> } | null = null;

const app = (path: string, init: RequestInit): Promise<Response> | null => {
  const method = init.method ?? "GET";
  requests.push({ method, path });
  const req = new NextRequest(`http://${HOST}${path}`, {
    method,
    headers: { host: HOST, "content-type": "application/json" },
    ...(typeof init.body === "string" ? { body: init.body } : {}),
  });
  // The user said yes to the price question first (lib/carousels/price), unless a test says otherwise.
  if (path === "/api/carousels/image" && typeof init.body === "string") {
    const body = JSON.parse(init.body) as Record<string, unknown>;
    return imageApprovalFor(String(body.id ?? ""))
      .catch(() => null)
      .then((approved) => imageRoute.POST(new NextRequest(`http://${HOST}${path}`, { method, headers: { host: HOST, "content-type": "application/json" }, body: JSON.stringify({ approved, ...body }) })));
  }
  if (path === "/api/carousels/image") return imageRoute.POST(req);
  if (path.startsWith("/api/carousels/image?")) return imageRoute.GET(req);
  const id = path.match(/^\/api\/carousels\/([^/?]+)$/)?.[1];
  if (!id) return null;
  const params = Promise.resolve({ id });
  if (method === "PUT") return docRoute.PUT(req, { params });
  const answer = docRoute.GET(req, { params });
  const hold = holdRead;
  if (!hold) return answer;
  holdRead = null;
  return answer.then(async (res) => {
    hold.got();
    await hold.until;
    return res;
  });
};

const asked = (method: string, path: RegExp) => requests.filter((r) => r.method === method && path.test(r.path)).length;

/* ───────────────────────────── a page ───────────────────────────── */

type Page = ReturnType<typeof useCarousels>;

/** The page's hook, mounted. `until` waits for a render that passes, so nothing waits on a clock. */
function openPage() {
  const waiting = new Set<{ test: (p: Page) => boolean; done: () => void }>();
  const view = mount(() => {
    const page = useCarousels();
    for (const w of [...waiting]) {
      if (!w.test(page)) continue;
      waiting.delete(w);
      w.done();
    }
    return page;
  }, undefined);
  return {
    get page() {
      return view.result;
    },
    until: (test: (p: Page) => boolean) =>
      test(view.result) ? Promise.resolve() : new Promise<void>((done) => void waiting.add({ test, done })),
    async open(id: string) {
      assert.equal(await view.result.loadDoc(id), true);
      await this.until((p) => !!p.doc);
    },
    leave: () => view.unmount(),
  };
}

const shown = (page: Page) => page.doc!.slides.map((s) => s.imageUrl ?? null);

const slide = (n: number, name = "Headline"): CarouselSlide => ({
  id: `s${n}`,
  index: n - 1,
  role: "body",
  headline: `${name} ${n}`,
  body: `Body ${n}`,
  visual: `visual ${n}`,
  imagePrompt: "",
  imageUrl: null,
  status: "draft",
  error: null,
});

/** Every carousel here has slides s1-s3, so only the carousel's own id can keep them apart. */
async function seed(name = "Headline"): Promise<CarouselDoc> {
  const doc = await createCarousel({
    property: null,
    title: name,
    presetId: "bold-editorial",
    ratio: "4:5",
    quality: "low",
    source: { kind: "topic", topic: "audits" },
    brand: { source: "none", colors: [] },
    credit: { handle: "", website: "", showOnAll: true },
    slides: [1, 2, 3].map((n) => slide(n, name)),
  });
  assert.ok(doc, "the database opens in the scratch folder");
  return doc;
}

/** Its run is over, so no page shows it as being painted and its buttons work again. */
const assertIdle = (doc: CarouselDoc) => assert.deepEqual([paintingOf(doc.id).all, paintingOf(doc.id).slide], [false, null], "its run is over");

const images = async (doc: CarouselDoc) => (await getCarousel(doc.id))!.slides.map((s) => s.imageUrl);

const realWait = clock.wait;

/** The made-up provider and the `window` the hook listens on, for one group of tests (see useProvider). */
function usePage(): void {
  useProvider();
  before(async () => {
    // The database first: PGlite takes a process with a `window` for a browser, and does not open.
    assert.ok(await pg(), "the database opens in the scratch folder");
    Object.assign(globalThis, { window: new EventTarget() });
    clock.wait = () => new Promise((go) => setImmediate(go));
  });
  after(() => {
    delete (globalThis as { window?: unknown }).window;
    clock.wait = realWait;
  });
}

/* ───────────────────────────── leaving and coming back ───────────────────────────── */

describe("leaving the page and coming back", () => {
  usePage();

  it("shows the progress and a working Stop, and no second run can start", async () => {
    const doc = await seed();
    const paid = imageProvider(app);
    const one = openPage();
    await one.open(doc.id);
    const run = one.page.generateAllImages();
    await paid.call(1);
    await one.until((p) => p.genAll && p.genIdx === 0);
    one.leave();

    const back = openPage();
    await back.open(String(doc.seq)); // /ai/carousels/<number>
    assert.deepEqual([back.page.genAll, back.page.genIdx], [true, 0], "its progress");

    requests.length = 0;
    const presses = [back.page.generateAllImages(), back.page.generateAllImages(true), back.page.generateOne(0), back.page.generateOne(1)];
    await paid.only(1, Promise.all(presses), "no second run pays for anything");
    assert.equal(asked("POST", /image$/), 0, "or asked for anything");

    paid.calls[0].finish();
    await paid.call(2, run);
    await back.until((p) => p.genIdx === 1);
    assert.deepEqual(shown(back.page), [...(await images(doc)).slice(0, 1), null, null], "the first image shows here");
    assert.ok(back.page.doc!.slides[0].imageUrl);

    back.page.stopAll();
    paid.calls[1].finish();
    await paid.only(2, run, "the slide being painted finishes, and after Stop no other starts");
    assertIdle(doc);
    await back.until((p) => !p.genAll && p.genIdx === null);
    assert.deepEqual(shown(back.page), await images(doc));
    assert.equal(back.page.doc!.slides[2].imageUrl, null);

    // Once it has stopped, it can be started again for what is left.
    const rest = back.page.generateAllImages();
    assert.equal((await paid.call(3, rest)).headline, "Headline 3");
    paid.calls[2].finish();
    await paid.only(3, rest);
    back.leave();
  });

  it("leaving does not cancel: with no page open every image is still made once, saved, and there later", async () => {
    const doc = await seed();
    const paid = imageProvider(app);
    const one = openPage();
    await one.open(doc.id);
    const run = one.page.generateAllImages();
    await paid.call(1);
    one.leave();
    for (const n of [1, 2, 3]) (await paid.call(n, run)).finish();
    await paid.only(3, run);
    assert.deepEqual(paid.painted(), ["Headline 1", "Headline 2", "Headline 3"]);

    const later = openPage();
    await later.open(doc.id);
    assert.deepEqual([later.page.genAll, later.page.genIdx], [false, null]);
    assert.ok(shown(later.page).every(Boolean));
    later.leave();
  });

  it("a slide painted on its own is remembered too", async () => {
    const doc = await seed();
    const paid = imageProvider(app);
    const one = openPage();
    await one.open(doc.id);
    const run = one.page.generateOne(1);
    await paid.call(1);
    one.leave();

    const back = openPage();
    await back.open(doc.id);
    assert.deepEqual([back.page.genAll, back.page.genIdx], [false, 1]);
    await paid.only(1, Promise.all([back.page.generateOne(1), back.page.generateAllImages()]));
    paid.calls[0].finish();
    assert.equal(await run, true);
    assertIdle(doc);
    await back.until((p) => p.genIdx === null);
    assert.deepEqual(shown(back.page), await images(doc));
    assert.ok(shown(back.page)[1]);
    back.leave();
  });

  it("an image that lands while the page is still reading the carousel is not missed", async () => {
    const doc = await seed();
    const paid = imageProvider(app);
    const one = openPage();
    await one.open(doc.id);
    const run = one.page.generateOne(0);
    await paid.call(1);
    one.leave();

    let release!: () => void;
    let got!: () => void;
    const read = new Promise<void>((resolve) => (got = resolve));
    holdRead = { got, until: new Promise<void>((resolve) => (release = resolve)) };
    const back = openPage();
    const opening = back.open(doc.id);
    await read; // it has read the carousel: no image yet
    paid.calls[0].finish();
    await run;
    release();
    await opening;
    // It opens with what it read, then reads the carousel again by itself.
    await back.until((p) => !!shown(p)[0]);
    assert.deepEqual(shown(back.page), await images(doc));
    back.leave();
  });

  it("two presses at once start one run, and a slide added or removed meanwhile is followed", async () => {
    const doc = await seed();
    const paid = imageProvider(app);
    const one = openPage();
    await one.open(doc.id);
    const runs = [one.page.generateAllImages(), one.page.generateAllImages()];
    await paid.call(1);
    const [s1, , s3] = one.page.doc!.slides;
    one.page.patchDoc({ slides: [s1, slide(9), s3].map((s, i) => ({ ...s, index: i })) });
    assert.equal(await one.page.flushSave(), true);
    // It fails, so no answer brings the saved slides: the loop can only know them from the editor.
    // With a 500, it may have been charged for, so the run would stop. This one is certainly free.
    paid.calls[0].refuse(429, "slow down");
    for (const [n, headline] of [[2, "Headline 9"], [3, "Headline 3"]] as const) {
      const call = await paid.call(n, Promise.all(runs));
      assert.equal(call.headline, headline);
      call.finish();
    }
    await paid.only(3, Promise.all(runs));
    assert.deepEqual((await images(doc)).map(Boolean), [false, true, true]);
    one.leave();
  });
});

/* ───────────────────────────── another carousel ───────────────────────────── */

describe("another carousel opened while one is painted", () => {
  usePage();

  it("gets none of its images, and the loop stays with the carousel it was started on", async () => {
    const [a, b] = [await seed("A"), await seed("B")];
    const paid = imageProvider(app);
    const one = openPage();
    await one.open(a.id);
    const run = one.page.generateAllImages();
    await paid.call(1);

    one.page.reset(); // "New", then B from the recent list: the same page, never left
    await one.open(b.id);
    await one.until((p) => p.doc?.id === b.id);
    assert.deepEqual([one.page.genAll, one.page.genIdx], [false, null], "B is not being painted");

    paid.calls[0].finish();
    assert.equal((await paid.call(2, run)).headline, "A 2", "it goes on with A, not with B's slides");
    assert.deepEqual([one.page.doc!.id, ...shown(one.page)], [b.id, null, null, null]);

    // B can be painted meanwhile.
    const onB = one.page.generateOne(2);
    assert.equal((await paid.call(3, onB)).headline, "B 3");
    paid.calls[1].finish();
    assert.equal((await paid.call(4, run)).headline, "A 3");
    paid.calls[3].finish();
    await paid.only(4, run);
    paid.calls[2].finish();
    assert.equal(await onB, true);
    assertIdle(a);
    assertIdle(b);
    await one.until((p) => p.genIdx === null && !!p.doc?.slides[2].imageUrl);

    one.page.patchDoc({ title: "B, saved by the page" });
    assert.equal(await one.page.flushSave(), true);
    const saved = { a: await images(a), b: await images(b) };
    assert.equal(new Set([...saved.a, saved.b[2]]).size, 4, "four different images");
    assert.deepEqual([saved.a.every(Boolean), saved.b[0], saved.b[1]], [true, null, null]);
    assert.deepEqual(shown(one.page), saved.b);
    assert.equal(paid.calls.length, 4);

    await one.open(a.id);
    await one.until((p) => p.doc?.id === a.id);
    assert.deepEqual(shown(one.page), saved.a, "A has all three");
    one.leave();
  });
});

/* ───────────────────────────── made elsewhere ───────────────────────────── */

describe("a slide that got its image elsewhere after the page loaded", () => {
  usePage();

  it("Generate missing shows that image and pays only for the others", async () => {
    const doc = await seed();
    const paid = imageProvider(app);
    const one = openPage();
    await one.open(doc.id);
    // Slide 1, the first one the loop asks for: no earlier answer can have told the page about it.
    const chat = renderCarouselSlide(doc.id, 0); // AI chat, with the page open
    (await paid.call(1)).finish();
    const { url } = await chat;
    assert.deepEqual(shown(one.page), [null, null, null], "the page does not know yet");

    requests.length = 0;
    const run = one.page.generateAllImages();
    for (const [n, headline] of [[2, "Headline 2"], [3, "Headline 3"]] as const) {
      const call = await paid.call(n, run);
      assert.equal(call.headline, headline, "never slide 1 again");
      call.finish();
    }
    await paid.only(3, run);
    assert.equal(asked("POST", /image$/), 3, "it asked for slide 1 too: the saved copy answered");
    assert.equal(shown(one.page)[0], url);
    assert.deepEqual(shown(one.page), await images(doc));
    assert.deepEqual([one.page.conflicts, one.page.notes, paintingOf(doc.id).info], [null, [], null]);
    one.leave();
  });

  it("so does Generate image on a slide that looks blank, and it says so; Regenerate then pays", async () => {
    const doc = await seed();
    const paid = imageProvider(app);
    const one = openPage();
    await one.open(doc.id);
    const saved = (await getCarousel(doc.id))!;
    const made = { imageUrl: "/api/carousels/img?name=made-elsewhere.png", imagePrompt: "theirs", status: "ready" as const };
    await updateCarousel(doc.id, { slides: saved.slides.map((s, i) => (i === 0 ? { ...s, ...made } : s)) });

    assert.equal(await paid.only(0, one.page.generateOne(0, { prompt: "my own prompt" })), true);
    assert.deepEqual([shown(one.page)[0], one.page.doc!.slides[0].imagePrompt], [made.imageUrl, "theirs"]);
    assert.match(paintingOf(doc.id).info!, /^Slide 1: This slide already had an image, so nothing new was painted or charged/);

    const again = one.page.generateOne(0);
    (await paid.call(1, again)).finish();
    assert.equal(await paid.only(1, again), true);
    assertIdle(doc);
    await one.until((p) => p.genIdx === null);
    assert.equal(paintingOf(doc.id).info, null);
    assert.notEqual(shown(one.page)[0], made.imageUrl, "a slide shown with its image is a deliberate new one");
    one.leave();
  });

  it("while AI chat is painting it: nothing is paid, it is no failure, and the loop waits, then stops there and says so", async () => {
    const doc = await seed();
    const paid = imageProvider(app);
    const one = openPage();
    await one.open(doc.id);
    const chat = renderCarouselSlide(String(doc.seq), 0);
    await paid.call(1);

    requests.length = 0;
    await paid.only(1, one.page.generateAllImages(), "neither that slide nor the next, which copies its style");
    // It waits first, for longer than any image takes.
    assert.ok(asked("GET", /image\?id=/) >= MAX_CHECKS, `it checked ${asked("GET", /image\?id=/)} times`);
    assertIdle(doc);
    await one.until((p) => !p.genAll && p.notes.length > 0);
    assert.match(one.page.notes[0], /^Slide 1: This slide's image is already being made.*Generate missing stopped there/);
    assert.deepEqual([one.page.doc!.slides[0].status, one.page.doc!.slides[0].error, one.page.genIdx], ["draft", null, null]);

    assert.equal(await paid.only(1, one.page.generateOne(0)), false);
    assertIdle(doc);

    paid.calls[0].finish();
    const { url } = await chat;
    // The page finds out by itself, or asks when it's next pressed. Either way, nothing is paid.
    await one.until((p) => !p.elsewhere.length);
    const rest = one.page.generateAllImages();
    const two = await paid.call(2, rest);
    assert.deepEqual([two.headline, two.references], ["Headline 2", 1], "on to the next one, with that image as its style reference");
    assert.deepEqual([shown(one.page)[0], one.page.notes, one.page.conflicts], [url, [], null], "AI chat's image shows, with no conflict");
    two.finish();
    (await paid.call(3, rest)).finish();
    await paid.only(3, rest);
    assert.deepEqual(paid.painted(), ["Headline 1", "Headline 2", "Headline 3"]);
    one.leave();
  });

  it("v2: if it's done while the loop waits, the loop goes on with its image to copy", async () => {
    const doc = await seed();
    const paid = imageProvider(app);
    const one = openPage();
    await one.open(doc.id);
    const chat = renderCarouselSlide(doc.id, 0);
    await paid.call(1);
    // Each check waits for the test, so the loop can't run out of them.
    const checks: (() => void)[] = [];
    clock.wait = () => new Promise((go) => checks.push(go));
    const run = one.page.generateAllImages();
    await one.until((p) => p.elsewhere.includes("s1"));
    paid.calls[0].finish();
    await chat;
    clock.wait = () => new Promise((go) => setImmediate(go));
    for (const go of checks) go();
    const two = await paid.call(2, run);
    assert.deepEqual([two.headline, two.references], ["Headline 2", 1]);
    two.finish();
    (await paid.call(3, run)).finish();
    await paid.only(3, run);
    assert.deepEqual([shown(one.page), one.page.notes], [await images(doc), []]);
    one.leave();
  });
});

describe("a failed slide", () => {
  usePage();

  it("does not stop the others, and trying again pays only for it", async () => {
    const doc = await seed();
    const paid = imageProvider(app);
    const one = openPage();
    await one.open(doc.id);
    const run = one.page.generateAllImages();
    // A 400 can refuse an image that has already been made, so the run would stop. This one is certainly free.
    (await paid.call(1, run)).refuse(429, "not allowed");
    (await paid.call(2, run)).finish();
    (await paid.call(3, run)).finish();
    await paid.only(3, run);
    assertIdle(doc);
    await one.until((p) => !p.genAll);
    assert.deepEqual(one.page.doc!.slides.map((s) => s.status), ["error", "ready", "ready"]);
    assert.match(one.page.doc!.slides[0].error!, /not allowed/);

    const retry = one.page.generateAllImages();
    assert.equal((await paid.call(4, retry)).headline, "Headline 1");
    paid.calls[3].finish();
    await paid.only(4, retry);
    assert.deepEqual(shown(one.page), await images(doc));
    assert.deepEqual([one.page.doc!.slides[0].status, one.page.conflicts], ["ready", null]);
    one.leave();
  });
});
