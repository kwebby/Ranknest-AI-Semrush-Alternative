// AI chat and the Carousels page painting one carousel at once: no slide is paid for twice, and no
// paid image is lost. The real tools (create_carousel, carousel_repaint, carousel_edit), the real
// renderCarouselSlide, route and PGlite (./harness), and the page's own loop
// (components/carousels/painting.ts). Only the image provider is made up
// (lib/carousels/__tests__/provider.ts): it counts paid calls and each is answered by hand. The
// script job and the PDF print are stubbed, as in carousel.test.ts.
//  - whoever starts second waits for the slide being painted, and if that takes too long, stops there
//    and says so;
//  - create_carousel does not pay for slides painted while its approval card waited, and its saved
//    edits keep those images (and the page's own edits), even one that lands as it saves;
//  - a slide whose words changed is painted with the new ones; an image that was being made from
//    the old ones is not paid for again, but the user is told;
//  - carousel_repaint goes by the slides it asked about, wherever they are now;
//  - carousel_edit keeps an image that lands as it saves.
// `node lib/ai/tools/__tests__/run.mjs paint-once`.
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { holdReads, imageProvider, useProvider } from "../../../carousels/__tests__/provider";
import { assertWithinBudget, ctxFor, setToolServiceOverrides } from "./harness";
import type { CarouselPdfResult } from "../../../carousels/pdf";
import type { CarouselDoc, CarouselSlide } from "../../../carousels/types";
import type { ImageModel } from "../../image-models";
import type { RunArtifact, RunChoice, RunConfirm } from "../../agent/protocol";
import type { ToolResult } from "../types";

const { runTool } = await import("../registry");
const { SLIDE_WAIT, renderCarouselSlide, slideRequest } = await import("../../../carousels/render");
const { createCarousel, getCarousel, updateCarousel } = await import("../../../carousels/store");
const { clock, openEditor, paintAll, paintingOf } = await import("../../../../components/carousels/painting");
const imageRoute = await import("../../../../app/api/carousels/image/route");
const docRoute = await import("../../../../app/api/carousels/[id]/route");

const HOST = "127.0.0.1:7085";
const KELMIO = "sc-domain:kelmio.example";

/** The page's requests reach the real routes. */
const app = (path: string, init: RequestInit): Promise<Response> | null => {
  const req = new NextRequest(`http://${HOST}${path}`, {
    method: init.method ?? "GET",
    headers: { host: HOST, "content-type": "application/json" },
    ...(typeof init.body === "string" ? { body: init.body } : {}),
  });
  if (path.startsWith("/api/carousels/image")) return init.method === "POST" ? imageRoute.POST(req) : imageRoute.GET(req);
  const id = path.match(/^\/api\/carousels\/([^/?]+)$/)?.[1];
  return id && !init.method ? docRoute.GET(req, { params: Promise.resolve({ id }) }) : null;
};

/** The page's Generate missing, with the carousel open in its editor. */
async function pagePaintsAll(doc: CarouselDoc, approved = { model: "gpt-image-2", quality: "low" }): Promise<void> {
  let { slides } = await saved(doc);
  const close = openEditor(doc.id, {
    slides: () => slides as never,
    save: async () => {},
    change: (id, patch) => void (slides = slides.map((s) => (s.id === id ? ({ ...s, ...patch } as CarouselSlide) : s))),
    merge: (next) => void (slides = next.slides as CarouselSlide[]),
  });
  // After the user's yes to the price the page showed: this carousel's model and quality (lib/carousels/price).
  await paintAll(doc.id, false, approved).finally(close);
}

const slide = (n: number, extra: Partial<CarouselSlide> = {}): CarouselSlide => ({
  id: `s${n}`,
  index: n - 1,
  role: n === 1 ? "hook" : n === 4 ? "cta" : "body",
  headline: `Headline ${n}`,
  body: n === 1 ? "" : `Body ${n}`,
  visual: `visual ${n}`,
  imagePrompt: "",
  imageUrl: null,
  status: "draft",
  error: null,
  ...extra,
});

const ready = (n: number): CarouselSlide => slide(n, { imageUrl: `/api/carousels/img?name=old-${n}.png`, status: "ready" });

async function seed(slides = [1, 2, 3, 4].map((n) => slide(n))): Promise<CarouselDoc> {
  const doc = await createCarousel({
    property: KELMIO,
    title: "Five audit mistakes",
    presetId: "",
    ratio: "4:5",
    quality: "low",
    source: { kind: "topic", topic: "audits" },
    brand: { source: "none", colors: [] },
    credit: { handle: "", website: "", showOnAll: true },
    slides,
  });
  assert.ok(doc, "the carousel is saved in PGlite");
  return doc;
}

const saved = async (doc: CarouselDoc) => (await getCarousel(doc.id))!;
const imagesOf = async (doc: CarouselDoc) => (await saved(doc)).slides.map((s) => s.imageUrl);

const GPT: ImageModel = {
  id: "gpt-image-2",
  provider: "openai",
  name: "GPT Image 2",
  maxReferences: 16,
  maxN: 10,
  wide: true,
  pricePerImage: 0.19,
  priceUnit: "image",
  priceRaw: 0.19,
  qualities: ["auto", "low", "medium", "high"],
  resolutions: [],
};

type Card = Omit<RunChoice, "id" | "tool">;

/** A chat that approves everything. `onApproval` runs while an approval card waits; what it returns is the answer's changes. */
function chat(onApproval: (card: Card) => Promise<Record<string, string> | void> = async () => {}) {
  return {
    status() {},
    artifact(_: Omit<RunArtifact, "id"> & { id?: string }) {},
    confirm: async (c: Omit<RunConfirm, "id" | "tool">) => {
      if (c.spend === "image") await onApproval({ title: c.title, fields: [] } as unknown as Card);
      return true;
    },
    async choose(c: Card) {
      const defaults = Object.fromEntries(c.fields.map((f) => [f.key, f.default]));
      return c.preview ? { ...defaults, ...((await onApproval(c)) ?? {}) } : defaults;
    },
  };
}

/** What create_carousel needs when its script is already written: `doc`, a real row. Each PDF it prints goes into `pdfs`. */
function scriptedOverrides(doc: CarouselDoc, pdfs: string[] = []) {
  const job = { id: "job", status: "running" as "running" | "done", phase: "Writing", done: 1, total: 3, startedAt: 0, doc: undefined as CarouselDoc | undefined };
  return {
    aiConfigured: async () => true,
    listImageModels: async () => ({ models: [GPT], openaiConfigured: true, openrouterConfigured: false, stale: false }),
    pollMs: 0,
    sleep: async () => void Object.assign(job, { status: "done", doc }),
    startCarouselJob: () => "c0ffee00-0000-4000-8000-0000000000bb",
    getCarouselJob: () => job as never,
    exportCarouselPdf: async (id: string) => {
      pdfs.push(id);
      return { ok: false, reason: "pdf_unavailable", message: "no browser" } as CarouselPdfResult;
    },
  };
}

/** The same, put in place. Returns the PDFs it prints. */
function scripted(doc: CarouselDoc): string[] {
  const pdfs: string[] = [];
  setToolServiceOverrides(scriptedOverrides(doc, pdfs));
  return pdfs;
}

const create = (report: ReturnType<typeof chat>): Promise<ToolResult> => runTool("create_carousel", { topic: "audits" }, ctxFor({ report }));
const repaint = (doc: CarouselDoc, slides: string, report: ReturnType<typeof chat>): Promise<ToolResult> =>
  runTool("carousel_repaint", { seq: doc.seq, slides }, ctxFor({ report }));
const noteOf = (res: ToolResult) => res.summary.note ?? "";

/** The made-up provider, and no stubs left behind, for one group of tests (see useProvider). */
function useChat(): void {
  const wait = clock.wait;
  useProvider();
  // The page's checks on a busy slide don't wait here.
  before(() => {
    clock.wait = () => new Promise((go) => setImmediate(go));
  });
  afterEach(() => {
    SLIDE_WAIT.ms = 8 * 60_000;
  });
  after(() => {
    clock.wait = wait;
    setToolServiceOverrides(null);
  });
}

/* ───────────────────────────── both at once ───────────────────────────── */

describe("create_carousel and the page's Generate missing, at once", () => {
  useChat();

  it("chat first: the page waits, then stops, and chat pays for each slide once", async () => {
    const doc = await seed();
    const pdfs = scripted(doc);
    const paid = imageProvider(app);
    const made = create(chat());
    await paid.call(1, made);
    await paid.only(1, pagePaintsAll(doc), "the page pays for nothing");
    assert.match(paintingOf(doc.id).notes[0], /^Slide 1: .*already being made.*Generate missing stopped there/);
    for (const n of [1, 2, 3, 4]) (await paid.call(n, made)).finish();
    const res = await paid.only(4, made);
    assertWithinBudget(res);
    assert.deepEqual(paid.painted(), ["Headline 1", "Headline 2", "Headline 3", "Headline 4"]);
    assert.match(res.summary.headline, /4 of 4 painted$/);
    assert.ok((await imagesOf(doc)).every(Boolean));
    assert.equal(pdfs.length, 1);
  });

  it("the page first: chat waits, then stops there, says so (not as a failure), prints no PDF, and the page pays for each slide once", async () => {
    const doc = await seed();
    const pdfs = scripted(doc);
    const paid = imageProvider(app);
    SLIDE_WAIT.ms = 5; // it waits first, for longer than any image takes
    const page = pagePaintsAll(doc);
    await paid.call(1);
    const res = await paid.only(1, create(chat()), "chat pays for nothing");
    assertWithinBudget(res);
    assert.match(res.summary.headline, /0 of 4 painted$/);
    assert.match(noteOf(res), /Slide 1 is already being painted elsewhere, such as on its page\..*so it was not started or charged again/);
    assert.match(noteOf(res), new RegExp(`carousel_repaint \\{seq: ${doc.seq}, slides: "unpainted"\\}`));
    assert.doesNotMatch(noteOf(res), /Failed/);
    assert.equal(pdfs.length, 0);
    for (const n of [1, 2, 3, 4]) (await paid.call(n, page)).finish();
    await paid.only(4, page);
    assert.deepEqual(paid.painted(), ["Headline 1", "Headline 2", "Headline 3", "Headline 4"]);
    assert.ok((await imagesOf(doc)).every(Boolean));
  });
});

describe("the page's Generate missing with no yes to this price", () => {
  useChat();

  it("paints, waits on and pays for nothing, and stops at the first slide, saying why", async () => {
    const doc = await seed();
    const paid = imageProvider(app);
    // A yes to another quality than the carousel's: the server answers 409 not_approved.
    await paid.only(0, pagePaintsAll(doc, { model: "gpt-image-2", quality: "high" }), "nothing is paid for");
    assert.deepEqual(paintingOf(doc.id).notes, ["Slide 1: Nothing was started or paid for, because the price for this wasn't approved. Press the button again to see the price."]);
    assert.ok((await saved(doc)).slides.every((s) => s.imageUrl === null && s.status !== "error"), "no slide failed: nothing was started");
  });
});

/* ───────────────────────────── while the approval card waits ───────────────────────────── */

describe("create_carousel: painted on its page while the approval card waited", () => {
  useChat();

  /** Paint a slide as the page would, start to finish. */
  async function onPage(paid: ReturnType<typeof imageProvider>, doc: CarouselDoc, index: number): Promise<string> {
    const n = paid.calls.length + 1;
    const painted = renderCarouselSlide(doc.id, index);
    (await paid.call(n)).finish();
    return (await painted).url;
  }

  it("those slides keep their images, only the rest are paid for, and the summary says so", async () => {
    const doc = await seed();
    const pdfs = scripted(doc);
    const paid = imageProvider(app);
    const urls: string[] = [];
    const made = create(chat(async () => void urls.push(await onPage(paid, doc, 0), await onPage(paid, doc, 1))));
    for (const n of [3, 4]) {
      const call = await paid.call(n, made);
      assert.equal(call.headline, `Headline ${n}`, "not slide 1 or 2 again");
      call.finish();
    }
    const res = await paid.only(4, made);
    assertWithinBudget(res);
    assert.deepEqual(paid.painted(), ["Headline 1", "Headline 2", "Headline 3", "Headline 4"]);
    assert.deepEqual((await imagesOf(doc)).slice(0, 2), urls);
    // It says how many were painted, and how many already had their image.
    assert.match(res.summary.headline, /2 painted, 2 already had images$/);
    assert.match(noteOf(res), /2 slides already had an image.*nothing more was painted or charged for them/);
    assert.equal(pdfs.length, 1);
  });

  it("an edit in the card keeps the other images and the page's own edits, and only paints its slide again", async () => {
    const doc = await seed();
    scripted(doc);
    const paid = imageProvider(app);
    const urls: string[] = [];
    let cards = 0;
    const made = create(
      chat(async (card) => {
        if (++cards === 1) {
          urls.push(await onPage(paid, doc, 0), await onPage(paid, doc, 1));
          // The user also rewrites slide 3, and adds a slide after it, on the page.
          const now = await saved(doc);
          const [a, b, c, d] = now.slides;
          await updateCarousel(doc.id, { slides: [a, b, { ...c, headline: "Their own words" }, slide(9), d].map((s, i) => ({ ...s, index: i })) });
        } else {
          // The page changed what this card approves, so nothing is saved or paid for until the
          // user has seen the slides as they are now. That includes the one they added.
          assert.equal(paid.calls.length, 2);
          assert.match(card.preview!.markdown, /Their own words[^]*Headline 9/);
        }
        return { edited: card.preview!.markdown.replace("**Headline 2**", "**New words**") };
      }),
    );
    for (const n of [3, 4, 5, 6]) (await paid.call(n, made)).finish();
    const res = await paid.only(6, made);
    assertWithinBudget(res);
    assert.equal(cards, 2);
    assert.match(res.summary.headline, /4 painted, 1 already had an image$/);
    assert.match(noteOf(res), /Slide 2 already had an image, made before its text changed here, so it was painted \(and charged\) again/);
    assert.doesNotMatch(noteOf(res), /made from other text/);
    assert.deepEqual(
      paid.painted(),
      ["Headline 1", "Headline 2", "New words", "Their own words", "Headline 9", "Headline 4"],
      "slide 1 once; slide 2 again for its new words; and the rest of what the second card showed",
    );
    const now = await saved(doc);
    assert.deepEqual(now.slides.map((s) => s.id), ["s1", "s2", "s3", "s9", "s4"]);
    assert.equal(now.slides[0].imageUrl, urls[0]);
    assert.notEqual(now.slides[1].imageUrl, urls[1]);
    assert.deepEqual([now.slides[1].headline, now.slides[2].headline], ["New words", "Their own words"]);
    assert.ok(now.slides.every((s) => s.imageUrl));
  });

  it("an image the user made from their own prompt is not reported as old text", async () => {
    const doc = await seed();
    scripted(doc);
    const paid = imageProvider(app);
    const made = create(
      chat(async (card) => {
        const page = renderCarouselSlide(doc.id, 0, { prompt: "A red square, no words" });
        (await paid.call(1)).finish();
        await page;
        return { edited: card.preview!.markdown.replace("**Headline 2**", "**New words**") };
      }),
    );
    for (const n of [2, 3, 4]) (await paid.call(n, made)).finish();
    assert.doesNotMatch(noteOf(await paid.only(4, made)), /made from other text/);
  });

  it("a slide whose words changed keeps the image it had until the new one is made, and if that fails the user is told", async () => {
    const doc = await seed();
    scripted(doc);
    const paid = imageProvider(app);
    let url = "";
    const made = create(
      chat(async (card) => {
        url = await onPage(paid, doc, 1);
        // Regenerate prompt, on the page, writes a prompt for other words and paints nothing: what
        // the prompt says does not prove what this image shows.
        const { slides, ...rest } = await saved(doc);
        const reworded = { ...rest, slides: slides.map((s) => (s.id === "s2" ? { ...s, headline: "Headline" } : s)) };
        const { prompt } = slideRequest(reworded, 1);
        await updateCarousel(doc.id, { slides: slides.map((s) => (s.id === "s2" ? { ...s, imagePrompt: prompt } : s)) });
        return { edited: card.preview!.markdown.replace("**Headline 2**", "**Headline**") };
      }),
    );
    (await paid.call(2, made)).finish();
    const call = await paid.call(3, made);
    assert.equal(call.headline, "Headline");
    assert.deepEqual([(await imagesOf(doc))[1], (await saved(doc)).slides[1].headline], [url, "Headline"], "still there while the new one is made");
    // With a 500, it may have been charged for, so the run would stop. This one is certainly free.
    call.refuse(429, "slow down");
    for (const n of [4, 5]) (await paid.call(n, made)).finish();
    const res = await paid.only(5, made);
    assertWithinBudget(res);
    assert.equal((await imagesOf(doc))[1], url, "a paid image is not lost");
    assert.match(noteOf(res), /Tell the user: the image on slide 2 was made from other text than the slide has now/);
    assert.match(noteOf(res), /Failed: slide 2: /);
    assert.doesNotMatch(noteOf(res), /painted \(and charged\) again/);
  });

  it("words changed and then changed back are the words its image was made from: it is not paid for again", async () => {
    const doc = await seed();
    scripted(doc);
    // "Ask for changes" brings every slide back to the words it started with.
    setToolServiceOverrides({
      ...scriptedOverrides(doc),
      reviseCarouselSlides: async () => doc.slides.map(({ headline, body, visual }) => ({ headline, body, visual })),
    });
    const paid = imageProvider(app);
    let url = "";
    let cards = 0;
    const made = create(
      chat(async (card) => {
        if (++cards > 1) return;
        url = await onPage(paid, doc, 1);
        return { edited: card.preview!.markdown.replace("**Headline 2**", "**New words**"), decision: "revise", notes: "As it was" };
      }),
    );
    for (const n of [2, 3, 4]) (await paid.call(n, made)).finish();
    const res = await paid.only(4, made);
    assert.equal(cards, 2, "the words went there and back before the approval");
    assert.deepEqual(paid.painted(), ["Headline 2", "Headline 1", "Headline 3", "Headline 4"]);
    assert.deepEqual([(await imagesOf(doc))[1], (await saved(doc)).slides[1].headline], [url, "Headline 2"]);
    assert.doesNotMatch(noteOf(res), /painted \(and charged\) again|made from other text/);
  });

  it("an image that lands just as the edit is saved is kept, and not paid for again", async () => {
    const doc = await seed();
    scripted(doc);
    const paid = imageProvider(app);
    const page = renderCarouselSlide(doc.id, 0);
    await paid.call(1);
    let reads: Awaited<ReturnType<typeof holdReads>> | null = null;
    let waiting!: () => void;
    const answered = new Promise<void>((resolve) => (waiting = resolve));
    const made = create(
      chat(async (card) => {
        reads = await holdReads(1); // the next read is saveScript's
        waiting();
        return { edited: card.preview!.markdown.replace("**Headline 2**", "**New words**") };
      }),
    );
    await answered;
    await reads!.reached;
    paid.calls[0].finish();
    const { url } = await page;
    reads!.release();
    for (const n of [2, 3, 4]) (await paid.call(n, made)).finish();
    await paid.only(4, made);
    assert.deepEqual(paid.painted(), ["Headline 1", "New words", "Headline 3", "Headline 4"]);
    assert.equal((await imagesOf(doc))[0], url);
    assert.equal((await saved(doc)).slides[1].headline, "New words", "and the edit is saved");
  });

  it("an image being made while its slide's words change is not paid for again, but the user is told", async () => {
    const doc = await seed();
    scripted(doc);
    const paid = imageProvider(app);
    const page = renderCarouselSlide(doc.id, 1);
    assert.equal((await paid.call(1)).headline, "Headline 2");
    const made = create(chat(async (card) => ({ edited: card.preview!.markdown.replace("**Headline 2**", "**Headline**") })));
    await paid.call(2, made); // the edit is saved, and chat is painting slide 1
    paid.calls[0].finish();
    await page;
    for (const n of [2, 3, 4]) (await paid.call(n, made)).finish();
    const res = await paid.only(4, made);
    assertWithinBudget(res);
    assert.deepEqual(paid.painted(), ["Headline 2", "Headline 1", "Headline 3", "Headline 4"]);
    assert.equal((await saved(doc)).slides[1].headline, "Headline");
    assert.match(noteOf(res), /Tell the user: the image on slide 2 was made from other text than the slide has now/);
    assert.match(noteOf(res), new RegExp(`carousel_repaint \\{seq: ${doc.seq}, slides: "2"\\}`));
  });
});

/* ───────────────────────────── carousel_repaint ───────────────────────────── */

describe("carousel_repaint", () => {
  useChat();

  const stubs = () =>
    setToolServiceOverrides({
      listImageModels: async () => ({ models: [GPT], openaiConfigured: true, openrouterConfigured: false, stale: false }),
      creativeCarouselPdfs: async () => 0,
    });

  it("a blank slide that gets its image while the card waits is not paid for; repainting one is", async () => {
    const doc = await seed([ready(1), slide(2), slide(3), ready(4)]);
    stubs();
    const paid = imageProvider(app);
    const res = repaint(
      doc,
      "unpainted",
      chat(async () => {
        const page = renderCarouselSlide(doc.id, 1);
        (await paid.call(1)).finish();
        await page;
      }),
    );
    const call = await paid.call(2, res);
    assert.equal(call.headline, "Headline 3", "not slide 2 again");
    call.finish();
    const done = await paid.only(2, res);
    assert.deepEqual((done.raw as { painted: number[] }).painted, [3]);
    assert.match(noteOf(done), /(Already had an image by then, so not painted or charged|Already given an image somewhere else, so not paid for) again: slide 2\./);

    const again = repaint(doc, "2", chat());
    assert.equal((await paid.call(3, again)).headline, "Headline 2");
    paid.calls[2].finish();
    assert.match((await paid.only(3, again)).summary.headline, /^Repainted 1 slide/);
  });

  it("every slide it was asked for already has its image: nothing is paid, and it says so", async () => {
    const doc = await seed([ready(1), slide(2), ready(3)]);
    stubs();
    const paid = imageProvider(app);
    const res = repaint(
      doc,
      "unpainted",
      chat(async () => {
        const page = renderCarouselSlide(doc.id, 1);
        (await paid.call(1)).finish();
        await page;
      }),
    );
    assert.match((await paid.only(1, res)).summary.headline, /^Nothing (was painted or charged|to paint).*already ha(ve|s)/);
  });

  it("goes by the slides it asked about: one added meanwhile shifts the numbers, not what is paid for", async () => {
    const doc = await seed([1, 2, 3, 4].map(ready));
    stubs();
    const paid = imageProvider(app);
    const addAt = async (at: number, n: number) => {
      const now = await saved(doc);
      const slides = [...now.slides.slice(0, at), ready(n), ...now.slides.slice(at)];
      await updateCarousel(doc.id, { slides: slides.map((s, i) => ({ ...s, index: i })) });
    };
    // One added while the card waits, another while slide 2 is painted, then slide 4 is removed.
    const res = repaint(doc, "2-4", chat(() => addAt(1, 8)));
    assert.equal((await paid.call(1, res)).headline, "Headline 2", "not the one added in its place");
    await addAt(1, 9);
    paid.calls[0].finish();
    assert.equal((await paid.call(2, res)).headline, "Headline 3", "not slide 2 again, which is where slide 3 was");
    const now = await saved(doc);
    await updateCarousel(doc.id, { slides: now.slides.filter((s) => s.id !== "s4") });
    paid.calls[1].finish();
    assert.match(noteOf(await paid.only(2, res)), /slide 4\b.*removed/);
    const after = await saved(doc);
    assert.deepEqual(after.slides.map((s) => [s.id, /old-/.test(s.imageUrl!)]), [["s1", true], ["s9", true], ["s8", true], ["s2", false], ["s3", false]]);
  });

  it("a slide being painted elsewhere is skipped without a charge or a failure, and so is the next one, which copies its style", async () => {
    const doc = await seed();
    stubs();
    SLIDE_WAIT.ms = 5; // it waits first
    const paid = imageProvider(app);
    const page = renderCarouselSlide(doc.id, 0);
    await paid.call(1);
    const both = await paid.only(1, repaint(doc, "1-2", chat()));
    assert.match(both.summary.headline, /^Nothing was painted or charged.*it is being painted elsewhere/);
    assert.match(noteOf(both), /not started or charged again: slide 1\./);

    const apart = repaint(doc, "1,3", chat());
    assert.equal((await paid.call(2, apart)).headline, "Headline 3", "slide 3 does not follow it");
    paid.calls[1].finish();
    assert.doesNotMatch(noteOf(await paid.only(2, apart)), /Failed/);
    paid.calls[0].finish();
    await page;
    assert.deepEqual(paid.painted(), ["Headline 1", "Headline 3"]);
  });
});

/* ───────────────────────────── carousel_edit ───────────────────────────── */

describe("carousel_edit", () => {
  useChat();

  /** An edit whose save is overtaken: `meanwhile` runs after its last check of the carousel and before it saves. */
  async function overtaken(doc: CarouselDoc, meanwhile: () => Promise<unknown>): Promise<ToolResult> {
    setToolServiceOverrides({});
    let reads: Awaited<ReturnType<typeof holdReads>> | null = null;
    let waiting!: () => void;
    const answered = new Promise<void>((resolve) => (waiting = resolve));
    const res = runTool(
      "carousel_edit",
      { seq: doc.seq, slides: [{ slide: 3, headline: "Edited in chat" }] },
      ctxFor({
        report: chat(async () => {
          reads = await holdReads(1);
          waiting();
        }),
      }),
    );
    await answered;
    await reads!.reached;
    await meanwhile();
    reads!.release();
    return res;
  }

  it("keeps an image that lands just as it saves, and still saves the edit", async () => {
    const doc = await seed();
    const paid = imageProvider(app);
    const page = renderCarouselSlide(doc.id, 0);
    await paid.call(1);
    let url = "";
    const res = await overtaken(doc, async () => {
      paid.calls[0].finish();
      url = (await page).url;
    });
    assert.match(res.summary.headline, /^Saved the changes/);
    const now = await saved(doc);
    assert.deepEqual([now.slides[0].imageUrl, now.slides[2].headline], [url, "Edited in chat"]);
  });

  it("is refused when the script changed instead, and does not blame the database", async () => {
    const doc = await seed();
    const res = await overtaken(doc, async () => {
      const now = await saved(doc);
      await updateCarousel(doc.id, { slides: now.slides.map((s, i) => (i === 1 ? { ...s, headline: "Edited on the page" } : s)) });
    });
    assert.match(res.summary.headline, /^Not saved: .* changed while the card was open/);
    const now = await saved(doc);
    assert.deepEqual([now.slides[1].headline, now.slides[2].headline], ["Edited on the page", "Headline 3"]);
  });
});
