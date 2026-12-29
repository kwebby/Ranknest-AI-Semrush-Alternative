// A carousel slide is never paid for twice (lib/carousels/render.ts, POST /api/carousels/image), on
// a REAL PGlite in the run's scratch data folder, through the real route and the real image clients.
// Only the provider is made up (./provider): it counts paid calls and each one stays open until the
// test answers it by hand.
//  - the same slide asked for twice at once (by id, by short number, by the route and by AI chat's
//    own copy of the module) makes one paid call; the other is refused with 409 already_generating;
//  - another slide, and another carousel, are not held up;
//  - regenerating once it is done pays again, and so does trying again after it failed;
//  - the slide stays claimed for exactly as long as its paid call runs, whatever ends it;
//  - with onlyIfMissing, a slide whose image was saved meanwhile is never paid for, however the
//    reads and saves overlap;
//  - two slides finishing together both keep their image, and an image only goes to its own slide.
// `node lib/carousels/__tests__/run.mjs paint-once`.
import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { NextRequest } from "next/server";
import { ALREADY_GENERATING, RenderSlideError, renderCarouselSlide } from "../render";
import { createCarousel, deleteCarousel, getCarousel, updateCarousel, type CreateCarouselInput } from "../store";
import type { CarouselDoc, CarouselSlide } from "../types";
import { holdReads, imageProvider, useProvider } from "./provider";

const route = await import("../../../app/api/carousels/image/route");
// The user said yes to the price question (lib/carousels/price), unless a test says otherwise.
const { imageApprovalFor } = await import("../price");
const approvedFor = async (body: Record<string, unknown>) => ({ approved: await imageApprovalFor(String(body.id ?? "")).catch(() => null), ...body });

const HOST = "127.0.0.1:7085";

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

async function seed(slides: CarouselSlide[] = [1, 2, 3].map((n) => slide(n)), extra: Partial<CreateCarouselInput> = {}): Promise<CarouselDoc> {
  const doc = await createCarousel({
    property: null,
    title: "Painted once",
    presetId: "bold-editorial",
    ratio: "4:5",
    quality: "low",
    source: { kind: "topic", topic: "audits" },
    brand: { source: "none", colors: [] },
    credit: { handle: "", website: "", showOnAll: true },
    slides,
    ...extra,
  });
  assert.ok(doc, "the database opens in the scratch folder");
  return doc;
}

interface Answer {
  status: number;
  json: { url?: string; error?: string; message?: string; token?: string; slide?: CarouselSlide; doc?: CarouselDoc | null; already?: boolean };
}

async function post(body: Record<string, unknown>): Promise<Answer> {
  const res = await route.POST(
    new NextRequest(`http://${HOST}/api/carousels/image`, {
      method: "POST",
      headers: { host: HOST, "content-type": "application/json" },
      body: JSON.stringify(await approvedFor(body)),
    }),
  );
  return { status: res.status, json: (await res.json()) as Answer["json"] };
}

const images = async (doc: CarouselDoc): Promise<(string | null)[]> => (await getCarousel(doc.id))!.slides.map((s) => s.imageUrl);
const isCode = (code: RenderSlideError["code"]) => (err: unknown) => err instanceof RenderSlideError && err.code === code;

describe("one paid image at a time per slide", () => {
  useProvider();

  it("the same slide asked for twice at once: one paid call, and the other gets 409 with a clear message", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const both = [post({ id: doc.id, slideIndex: 0 }), post({ id: doc.id, slideIndex: 0 })];
    await paid.call(1);
    await paid.only(1, Promise.race(both), "one slide is being paid for once");
    paid.calls[0].finish();

    const answers = (await Promise.all(both)).sort((a, b) => a.status - b.status);
    assert.deepEqual(answers.map((a) => a.status), [200, 409]);
    assert.deepEqual(answers[1].json, { error: "already_generating", message: ALREADY_GENERATING });
    assert.match(ALREADY_GENERATING, /already being made.*wasn't started or charged/);
    assert.equal(paid.calls.length, 1);
    assert.deepEqual(await images(doc), [answers[0].json.url!, null, null]);
  });

  it("the id, the id in capitals and the short number are the same carousel", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const started = post({ id: doc.id, slideIndex: 1 });
    const call = await paid.call(1);
    for (const id of [String(doc.seq), doc.id.toUpperCase(), doc.seq]) {
      assert.equal((await paid.only(1, post({ id, slideIndex: 1 }), `asking by ${id}`)).status, 409);
    }
    call.finish();
    assert.equal((await started).status, 200);

    // And the other way round: claimed by the number, refused by the id.
    const bySeq = post({ id: String(doc.seq), slideIndex: 2 });
    await paid.call(2, bySeq);
    assert.equal((await paid.only(2, post({ id: doc.id, slideIndex: 2 }))).status, 409);
    paid.calls[1].finish();
    assert.equal((await bySeq).status, 200);
  });

  it("the page's route and AI chat's own copy of the module share the claim, both ways", async () => {
    // Next builds each route with its own copy of render.ts. A fresh module graph is one.
    const here = path.dirname(fileURLToPath(import.meta.url));
    const frontend = path.resolve(here, "../../..");
    const jiti = createJiti(import.meta.url, { alias: { "@": frontend }, moduleCache: false });
    const chat = await jiti.import<typeof import("../render")>(path.join(here, "../render.ts"));
    assert.notEqual(chat.renderCarouselSlide, renderCarouselSlide, "it really is another copy");

    const doc = await seed();
    const paid = imageProvider();
    const page = post({ id: doc.id, slideIndex: 0 });
    await paid.call(1);
    const refused = await paid.only(
      1,
      chat.renderCarouselSlide(doc.id, 0).then(
        () => null,
        (err: RenderSlideError) => err,
      ),
      "AI chat pays for nothing",
    );
    assert.deepEqual([refused?.code, refused?.status, refused?.message], ["already_generating", 409, ALREADY_GENERATING]);
    paid.calls[0].finish();
    assert.equal((await page).status, 200);

    const byChat = chat.renderCarouselSlide(String(doc.seq), 1);
    await paid.call(2, byChat);
    assert.equal((await paid.only(2, post({ id: doc.id, slideIndex: 1 }), "nor does the page")).status, 409);
    paid.calls[1].finish();
    assert.equal((await byChat).slide.id, "s2");
  });

  it("an OpenRouter carousel is claimed the same way", async () => {
    const doc = await seed(undefined, { provider: "openrouter", modelId: "made-up/painter" });
    const paid = imageProvider();
    const started = post({ id: doc.id, slideIndex: 0 });
    assert.equal((await paid.call(1)).url, "https://openrouter.ai/api/v1/images");
    assert.equal((await paid.only(1, post({ id: String(doc.seq), slideIndex: 0 }))).status, 409);
    paid.calls[0].finish();
    assert.equal((await started).status, 200);
  });

  it("another slide of the carousel, and the same slide of another carousel, are not held up", async () => {
    const [a, b] = [await seed(), await seed()];
    const paid = imageProvider();
    const all = [post({ id: a.id, slideIndex: 0 }), post({ id: a.id, slideIndex: 1 }), post({ id: b.id, slideIndex: 0 })];
    await paid.call(3, Promise.all(all));
    for (const call of paid.calls) call.finish();
    assert.deepEqual((await paid.only(3, Promise.all(all))).map((r) => r.status), [200, 200, 200]);
  });

  it("a slide that moved while it was being painted is still the same slide, and gets its own image", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const started = post({ id: doc.id, slideIndex: 1 });
    await paid.call(1);
    // The user adds a slide before it: s2 is now third, and the new one is where s2 was.
    const now = (await getCarousel(doc.id))!;
    await updateCarousel(doc.id, { slides: [now.slides[0], slide(9), now.slides[1], now.slides[2]].map((s, i) => ({ ...s, index: i })) });

    assert.equal((await paid.only(1, post({ id: doc.id, slideIndex: 2 }), "s2 is not paid for again in its new place")).status, 409);
    paid.calls[0].finish();
    const answer = await started;
    assert.equal(answer.json.slide?.id, "s2");
    assert.deepEqual(await images(doc), [null, null, answer.json.url!, null], "and the new slide did not get its image");
  });

  it("a slide deleted while it was being painted gives its image to no other slide, and it says so; the same for a deleted carousel", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const started = post({ id: doc.id, slideIndex: 1 });
    await paid.call(1);
    const now = (await getCarousel(doc.id))!;
    await updateCarousel(doc.id, { slides: [now.slides[0], now.slides[2]] });
    paid.calls[0].finish();
    const answer = await started;
    // It isn't called a success, because the image was paid for and isn't on any slide.
    assert.deepEqual([answer.status, answer.json.error, answer.json.doc], [409, "not_added", undefined]);
    assert.deepEqual(await images(doc), [null, null]);

    const gone = post({ id: doc.id, slideIndex: 0 });
    await paid.call(2);
    await deleteCarousel(doc.id);
    paid.calls[1].finish();
    assert.deepEqual([(await gone).status, (await gone).json.error], [409, "not_added"]);
  });

  it("slideId says which slide is meant: it wins over an out-of-date position, and an unsaved slide is not painted", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const moved = post({ id: doc.id, slideIndex: 0, slideId: "s3" });
    assert.equal((await paid.call(1)).headline, "Headline 3");
    paid.calls[0].finish();
    assert.equal((await moved).json.slide?.id, "s3");

    for (const body of [{ slideIndex: 1, slideId: "not-saved-yet" }, { slideIndex: 3 }, { slideIndex: -1 }, { slideIndex: "x" }]) {
      const answer = await paid.only(1, post({ id: doc.id, ...body }), JSON.stringify(body));
      // A slide that's named but isn't there has its own answer, so the page can say what happened.
      assert.deepEqual([answer.status, answer.json.error], "slideId" in body ? [409, "slide_changed"] : [400, "bad_slide"], JSON.stringify(body));
    }
  });
});

describe("the slide is claimed for exactly as long as its paid call runs", () => {
  useProvider();

  it("regenerating after the first image is done pays again and replaces it", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const one = post({ id: doc.id, slideIndex: 0 });
    (await paid.call(1)).finish();
    const url = (await one).json.url!;

    const two = post({ id: doc.id, slideIndex: 0 });
    (await paid.call(2, two)).finish();
    const answer = await paid.only(2, two);
    assert.equal(answer.status, 200);
    assert.notEqual(answer.json.url, url);
    assert.deepEqual(await images(doc), [answer.json.url!, null, null]);
  });

  it("every kind of failure gives the slide back, and trying again works: with a yes first, if it may have been charged for", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const failures: [string, (n: number) => void, RegExp][] = [
      ["the provider refuses", (n) => paid.calls[n].refuse(429, "slow down"), /slow down/],
      ["the connection fails", (n) => paid.calls[n].drop(new TypeError("fetch failed")), /fetch failed/],
      ["its time limit passes", (n) => paid.calls[n].drop(new DOMException("timed out", "TimeoutError")), /timed out/],
    ];
    let tryAgain: string | undefined;
    for (const [i, [what, fail, message]] of failures.entries()) {
      const tried = post({ id: doc.id, slideIndex: 0, tryAgain });
      await paid.call(i + 1, tried); // the slide is free again after the try before
      assert.equal((await paid.only(i + 1, post({ id: doc.id, slideIndex: 0 }), `claimed until it ends: ${what}`)).status, 409);
      fail(i);
      const answer = await tried;
      assert.equal(answer.status, 502, what);
      assert.match(`${answer.json.error} ${answer.json.message}`, message);
      assert.deepEqual(await images(doc), [null, null, null]);
      tryAgain = answer.json.token;
      // Only the refusal was certainly free. After the others, nothing is paid for until there's a yes.
      assert.equal(!!tryAgain, i > 0, what);
      if (tryAgain) assert.equal((await paid.only(i + 1, post({ id: doc.id, slideIndex: 0 }), what)).json.error, "maybe_charged");
    }
    const retry = post({ id: doc.id, slideIndex: 0, tryAgain });
    (await paid.call(4, retry)).finish();
    assert.equal((await paid.only(4, retry, "each try was one paid call")).status, 200);
  });

  it("a Stop before the paid call makes none and gives the slide back", async () => {
    const doc = await seed();
    const paid = imageProvider();
    await assert.rejects(renderCarouselSlide(doc.id, 0, { signal: AbortSignal.abort() }), isCode("canceled"));

    // Pressed after the slide was claimed, while the carousel is being read again.
    const stop = new AbortController();
    const reads = await holdReads(2);
    const started = renderCarouselSlide(doc.id, 0, { signal: stop.signal });
    reads.release();
    await reads.reached;
    stop.abort();
    await assert.rejects(paid.only(0, started), isCode("canceled"));

    const next = post({ id: doc.id, slideIndex: 0 });
    (await paid.call(1, next)).finish(); // the slide is free
    assert.equal((await next).status, 200);
  });

  it("a Stop during the paid call does not free the slide: that call runs to its end, and its image is kept", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const stop = new AbortController();
    const started = renderCarouselSlide(doc.id, 0, { signal: stop.signal });
    await paid.call(1);
    stop.abort();
    assert.equal((await paid.only(1, post({ id: doc.id, slideIndex: 0 }), "still claimed after the Stop")).status, 409);
    paid.calls[0].finish();
    const { url } = await started;
    assert.deepEqual(await images(doc), [url, null, null]);
  });

  it("the slide stays claimed until the image is saved, not just until the provider answers", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const started = post({ id: doc.id, slideIndex: 0 });
    await paid.call(1);
    const saving = await holdReads(1); // saveImage's own read
    paid.calls[0].finish();
    await saving.reached;
    assert.equal((await paid.only(1, post({ id: doc.id, slideIndex: 0, onlyIfMissing: true }))).status, 409);
    saving.release();
    assert.equal((await started).status, 200);
  });
});

describe("onlyIfMissing: a slide that got its image elsewhere is not paid for", () => {
  useProvider();

  it("answers with the saved image; without onlyIfMissing it is a deliberate new one", async () => {
    const doc = await seed([slide(1, { imageUrl: "/api/carousels/img?name=elsewhere.png", status: "ready", imagePrompt: "theirs" }), slide(2)]);
    const paid = imageProvider();
    const { status, json } = await paid.only(0, post({ id: doc.id, slideIndex: 0, slideId: "s1", onlyIfMissing: true }));
    assert.deepEqual([status, json.url, json.already, json.slide?.imagePrompt], [200, "/api/carousels/img?name=elsewhere.png", true, "theirs"]);
    assert.equal(json.doc?.id, doc.id, "with the saved carousel, for the page to take in");
    assert.equal((await getCarousel(doc.id))!.updatedAt, doc.updatedAt, "nothing was written");

    for (const body of [{ slideIndex: 1, onlyIfMissing: true }, { slideIndex: 0 }]) {
      const n = paid.calls.length + 1;
      const painted = post({ id: doc.id, ...body });
      (await paid.call(n, painted)).finish();
      assert.deepEqual([(await painted).status, (await painted).json.already], [200, undefined]);
    }
    assert.deepEqual(paid.painted(), ["Headline 2", "Headline 1"]);
  });

  it("the check is made while the slide is claimed: a read from before the image was saved does not count", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const one = post({ id: doc.id, slideIndex: 0, onlyIfMissing: true });
    await paid.call(1);

    // The second request reads the carousel while the slide is blank, and its answer is slow: by
    // the time it can claim the slide, the first is done and the slide is free again.
    const slow = await holdReads(1);
    const two = post({ id: doc.id, slideIndex: 0, onlyIfMissing: true });
    await slow.reached;
    paid.calls[0].finish();
    const { url } = (await one).json;
    slow.release();

    const answer = await paid.only(1, two, "it reads the carousel again before paying");
    assert.deepEqual([answer.status, answer.json.url, answer.json.already], [200, url, true]);
  });

  it("after a failed try the slide is still blank, so onlyIfMissing paints it, once someone has said yes", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const one = post({ id: doc.id, slideIndex: 0, onlyIfMissing: true });
    (await paid.call(1)).refuse(500, "broken");
    assert.equal((await one).status, 502);
    assert.equal((await paid.only(1, post({ id: doc.id, slideIndex: 0, onlyIfMissing: true }))).json.error, "maybe_charged", "a 500 may have been charged for");
    const two = post({ id: doc.id, slideIndex: 0, onlyIfMissing: true, tryAgain: (await one).json.token });
    (await paid.call(2, two)).finish();
    assert.equal((await paid.only(2, two)).status, 200);
  });
});

describe("a paid image is not lost", () => {
  useProvider();

  it("two slides of one carousel finishing at the same moment both keep their image", async () => {
    const doc = await seed();
    const paid = imageProvider();
    const both = [post({ id: doc.id, slideIndex: 0 }), post({ id: doc.id, slideIndex: 1 })];
    await paid.call(2);
    // Both read the carousel before either saves: the second save must not put back the first's copy.
    const reads = await holdReads(2);
    for (const call of paid.calls) call.finish();
    await reads.reached;
    reads.release();
    const urls = (await Promise.all(both)).map((r) => r.json.url!);
    assert.deepEqual(await images(doc), [...urls, null], "or the next Generate missing pays for one of them again");
  });
});
