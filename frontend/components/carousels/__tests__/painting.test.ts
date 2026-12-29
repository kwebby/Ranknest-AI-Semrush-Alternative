// Painting from the Carousels page (painting.ts, through useCarousels and the editor): leaving and coming
// back, Stop, two carousels, two windows, slides that move, and answers that never come.
//
// The server here is a stand-in that keeps the real one's rules (lib/carousels/render): one paid image at
// a time for each slide, `onlyIfMissing` never pays for one that's there, and nothing is paid again after
// a request that may have been charged for without its token. Those have their own tests
// (lib/carousels/__tests__/paidonce.test.ts and kept.test.ts). It counts the images it's paid to make. The test finishes
// each one by hand, and moves the page's 3-second checks on by hand too (`tick`).
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { mount, type Mounted } from "@/components/dashboard/__tests__/hookRunner";
import type { EditorDoc, EditorSlide } from "@/lib/carousels/useCarousels";
import { all, button, contexts, page, part, press, restore, text } from "./harness";

const { useCarousels } = await import("@/lib/carousels/useCarousels");
const { MAX_CHECKS, answerQuestion, changeKept, clock, dismissInfo, paintAll, paintingOf, stopPainting } = await import("../painting");
const { SecondCharge, useWaitingImages } = await import("../PaidImages");
const { ENDS_RUN } = await import("@/lib/carousels/ends-run");
const { CarouselEditor } = await import("../CarouselEditor");
const { CarouselsRecent } = await import("../CarouselsRecent");
const { CanvasView, ScriptView, SwipeView } = await import("../EditorViews");
const { ConfirmDialog } = await import("@/components/ui/ConfirmDialog");

type Hook = ReturnType<typeof useCarousels>;

/* ───────────────────────────── the stand-in server ───────────────────────────── */

interface Body {
  id: string;
  slideIndex: number;
  slideId: string;
  prompt?: string;
  onlyIfMissing?: boolean;
  tryAgain?: string;
}
interface Waiting {
  token: string;
  slide: string;
  state: "kept" | "unsure" | "lost";
  message: string;
  at: string;
}
interface Paid {
  body: Body;
  /** Saves the image and answers. */
  finish(): void;
  /** Saves the image, but the answer never arrives. */
  finishUnheard(): void;
  /** Answers with an error, and makes nothing. */
  fail(error: string, message?: string): void;
  /** The connection drops, and the server goes on. */
  drop(): void;
}

let docs: Map<string, EditorDoc>;
let painting: Map<string, Set<string>>;
/** What's waiting for someone, by carousel. Null when the server can't say. */
let waitingOn: Map<string, Waiting[] | null>;
/** Every request to save or delete a kept image. */
let keptPosts: Record<string, unknown>[];
/** The images it was paid to make. */
let paid: Paid[];
/** Every image request, paid or not. */
let posts: Body[];
let asked: string[];
let ticks: (() => void)[];
let images = 0;
let version = 0;

const stamp = () => new Date(Date.UTC(2026, 11, 1) + ++version).toISOString();
const busy = (id: string) => painting.get(id) ?? painting.set(id, new Set()).get(id)!;
const copy = <T>(value: T): T => structuredClone(value);

function saved(id: string, change: (slides: EditorSlide[]) => EditorSlide[]): void {
  const doc = docs.get(id);
  if (doc) docs.set(id, { ...doc, slides: change(doc.slides).map((s, index) => ({ ...s, index })), updatedAt: stamp() });
}

function putImage(body: Body): { url: string; slide?: EditorSlide; doc?: EditorDoc } {
  const url = `/api/carousels/img?name=${++images}.png`;
  saved(body.id, (slides) => slides.map((s) => (s.id === body.slideId ? { ...s, imageUrl: url, imagePrompt: `painted ${images}`, status: "ready", error: null } : s)));
  busy(body.id).delete(body.slideId);
  const doc = docs.get(body.id);
  return { url, slide: copy(doc?.slides.find((s) => s.id === body.slideId)), doc: copy(doc) };
}

const reply = (json: object, status = 200) => Response.json(json, { status });

let tokens = 0;
function wait(id: string, slide: string, state: Waiting["state"]): string {
  const token = `token-${++tokens}`;
  waitingOn.set(id, [...(waitingOn.get(id) ?? []), { token, slide, state, message: `${state}: ${slide}`, at: stamp() }]);
  return token;
}

async function answer(input: unknown, init?: { method?: string; body?: string }): Promise<Response> {
  const method = init?.method ?? "GET";
  const url = String(input);
  asked.push(`${method} ${url}`);
  const id = /^\/api\/carousels\/([^/?]+)$/.exec(url)?.[1] ?? "";
  if (method === "GET" && url.startsWith("/api/carousels/image?id=")) {
    const carousel = url.split("=")[1];
    return reply({ painting: [...busy(carousel)], waiting: waitingOn.has(carousel) ? waitingOn.get(carousel) : [] });
  }
  if (method === "POST" && url === "/api/carousels/kept") {
    const body = JSON.parse(init?.body ?? "{}") as { id: string; slideId: string; token: string; action: string; replace?: string };
    keptPosts.push(body);
    const list = waitingOn.get(body.id) ?? [];
    const item = list.find((w) => w.token === body.token && w.slide === body.slideId);
    if (!item) return reply({ error: "not_kept", message: "It isn't here any more." }, 404);
    const current = docs.get(body.id)?.slides.find((s) => s.id === body.slideId)?.imageUrl;
    if (body.action === "save" && current && current !== body.replace) return reply({ error: "newer_image", message: "There's a newer one.", current }, 409);
    waitingOn.set(body.id, list.filter((w) => w !== item));
    return reply(body.action === "save" ? putImage({ ...body, slideIndex: 0 }) : { ok: true });
  }
  if (method === "POST" && url === "/api/carousels/image") {
    const body = JSON.parse(init?.body ?? "{}") as Body;
    posts.push(body);
    const slide = docs.get(body.id)?.slides.find((s) => s.id === body.slideId);
    if (!docs.has(body.id)) return reply({ error: "not_found" }, 404);
    if (busy(body.id).has(body.slideId)) return reply({ error: "already_generating", message: "Already being made." }, 409);
    if (!slide) return reply({ error: "slide_changed", message: "That slide has gone. Nothing was paid for." }, 409);
    if (body.onlyIfMissing && slide.imageUrl) return reply({ url: slide.imageUrl, slide: copy(slide), doc: copy(docs.get(body.id)), already: true });
    const unsettled = waitingOn.get(body.id)?.find((w) => w.slide === body.slideId && w.state !== "kept");
    if (unsettled && unsettled.token !== body.tryAgain) {
      return reply({ error: unsettled.state === "lost" ? "image_lost" : "maybe_charged", message: "It may have been charged.", token: unsettled.token }, 409);
    }
    if (unsettled) waitingOn.set(body.id, waitingOn.get(body.id)!.filter((w) => w !== unsettled));
    busy(body.id).add(body.slideId);
    return new Promise<Response>((resolve, reject) =>
      paid.push({
        body,
        finish: () => resolve(reply(putImage(body))),
        finishUnheard: () => {
          putImage(body);
          reject(new Error("the connection dropped"));
        },
        fail: (error, message) => {
          busy(body.id).delete(body.slideId);
          if (error === "maybe_charged") wait(body.id, body.slideId, "unsure");
          const token = waitingOn.get(body.id)?.at(-1)?.token;
          resolve(reply({ error, ...(message ? { message } : {}), ...(error === "maybe_charged" ? { token } : {}) }, 502));
        },
        drop: () => reject(new Error("the connection dropped")),
      }),
    );
  }
  const doc = docs.get(id);
  if (method === "GET" && url === "/api/carousels/job") return reply({ carousels: [...docs.values()].map((d) => ({ ...d, slideCount: d.slides.length, cover: null })) });
  if (method === "DELETE") {
    docs.delete(id);
    return reply({ ok: true });
  }
  if (!doc) return reply({ error: "not_found" }, 404);
  if (method === "PUT") {
    const body = JSON.parse(init?.body ?? "{}") as Partial<EditorDoc> & { ifUpdatedAt?: string };
    if (body.ifUpdatedAt && body.ifUpdatedAt !== doc.updatedAt) return reply({ error: "stale", doc: copy(doc) }, 409);
    const { ifUpdatedAt: _, ...patch } = body;
    docs.set(id, { ...doc, ...copy(patch), updatedAt: stamp() });
  }
  return reply({ doc: copy(docs.get(id)) });
}

const slide = (id: string, imageUrl: string | null = null): EditorSlide =>
  ({ id, index: 0, role: "body", headline: `Headline ${id}`, body: "", visual: "", imagePrompt: "", imageUrl, status: imageUrl ? "ready" : "draft", error: null }) as EditorSlide;

let made = 0;
/** A saved carousel with its own id. The slides named in `painted` already have an image. */
function seed(ids = ["a", "b", "c", "d"], painted: string[] = []): string {
  const id = `carousel-${++made}`;
  docs.set(id, {
    id,
    seq: made,
    property: null,
    title: `Carousel ${made}`,
    presetId: "",
    ratio: "4:5",
    slideCount: ids.length,
    quality: "medium",
    source: { kind: "topic", topic: "Tents" },
    brand: { source: "none", colors: [] },
    credit: { handle: "", website: "", showOnAll: false },
    slides: ids.map((s, index) => ({ ...slide(s, painted.includes(s) ? `/api/carousels/img?name=old-${s}.png` : null), index })),
    updatedAt: stamp(),
  } as unknown as EditorDoc);
  return id;
}

const flush = async () => {
  for (let i = 0; i < 12; i += 1) await new Promise((go) => setImmediate(go));
};
/** Lets one 3-second check go ahead. */
const tick = async () => {
  ticks.shift()?.();
  await flush();
};

/** Opens a carousel, as its page does. */
async function open(id: string): Promise<Mounted<undefined, Hook>> {
  const h = mount(useCarousels as () => Hook, undefined);
  await h.result.loadDoc(id);
  await flush();
  return h;
}
const shown = (h: Mounted<undefined, Hook>) => Object.fromEntries((h.result.doc?.slides ?? []).map((s) => [s.id, s.imageUrl]));
const onServer = (id: string) => Object.fromEntries((docs.get(id)?.slides ?? []).map((s) => [s.id, s.imageUrl]));
const slideIds = () => paid.map((p) => p.body.slideId);
/** Waits for a run that should be over by now. If it has gone on to pay for another image, this fails instead of waiting for that image. */
async function over(run: Promise<unknown>, images: number): Promise<void> {
  await flush();
  assert.equal(paid.length, images, `paid for: ${slideIds().join(", ") || "nothing"}`);
  await run;
}

const realWait = clock.wait;
beforeEach(() => {
  docs = new Map();
  painting = new Map();
  waitingOn = new Map();
  keptPosts = [];
  paid = [];
  posts = [];
  asked = [];
  ticks = [];
  page("/ai/carousels", () => ({}));
  globalThis.fetch = answer as unknown as typeof fetch;
  clock.wait = () => new Promise((go) => ticks.push(go));
});
afterEach(async () => {
  // Ends any run a failed test left going.
  for (const id of docs.keys()) stopPainting(id);
  for (const p of paid) p.drop();
  for (const go of ticks.splice(0)) go();
  await flush();
  clock.wait = realWait;
  restore();
});

/* ───────────────────────────── leaving and coming back ───────────────────────────── */

describe("painting goes on when the editor closes", () => {
  it("and it opens again with the same progress, the same Stop, and no way to start a second run", async () => {
    const id = seed();
    const first = await open(id);
    const run = first.result.generateAllImages();
    await flush();
    assert.deepEqual([first.result.genAll, first.result.genIdx, slideIds()], [true, 0, ["a"]]);

    first.unmount();
    paid[0].finish();
    await flush();
    assert.deepEqual(slideIds(), ["a", "b"], "leaving stops nothing");

    const again = await open(id);
    assert.deepEqual([again.result.genAll, again.result.genIdx, again.result.stopping], [true, 1, false]);
    assert.equal(shown(again).a, onServer(id).a);
    void again.result.generateAllImages();
    void again.result.generateAllImages(true);
    assert.equal(await again.result.generateOne(3), false);
    await flush();
    assert.deepEqual(slideIds(), ["a", "b"], "nothing new was started");

    again.result.stopAll();
    await flush();
    assert.deepEqual([again.result.genAll, again.result.stopping], [true, true]);
    paid[1].finish();
    await run;
    await flush();
    assert.deepEqual([again.result.genAll, again.result.genIdx, again.result.stopping], [false, null, false]);
    assert.deepEqual(slideIds(), ["a", "b"], "Stop let that image finish and started no other");
    assert.equal(shown(again).b, onServer(id).b, "and it shows in the editor that's open now");

    const rest = again.result.generateAllImages();
    await flush();
    paid[2].finish();
    await flush();
    paid[3].finish();
    await rest;
    await flush();
    assert.deepEqual(slideIds(), ["a", "b", "c", "d"], "four slides, four paid images");
    assert.deepEqual(shown(again), onServer(id));
    assert.ok(posts.every((p) => p.onlyIfMissing === true));
    again.unmount();
  });

  it("the same for one image", async () => {
    const id = seed(["a", "b"]);
    const first = await open(id);
    void first.result.generateOne(1);
    await flush();
    first.unmount();
    const again = await open(id);
    assert.deepEqual([again.result.genAll, again.result.genIdx], [false, 1]);
    assert.equal(await again.result.generateOne(0), false);
    void again.result.generateAllImages();
    await flush();
    paid[0].finish();
    await flush();
    assert.deepEqual([again.result.genIdx, shown(again).b, slideIds()], [null, onServer(id).b, ["b"]]);
    again.unmount();
  });

  it("an image that lands while it's opening is shown", async () => {
    const id = seed(["a", "b"]);
    const first = await open(id);
    void first.result.generateOne(0);
    await flush();
    first.unmount();

    // The new editor reads the carousel before the image is saved, and only gets the answer after it.
    const old = copy(docs.get(id));
    let release!: () => void;
    const gate = new Promise<void>((go) => (release = go));
    const real = globalThis.fetch;
    let held = false;
    globalThis.fetch = (async (input: string, init?: { method?: string; body?: string }) => {
      if (held || init?.method || input !== `/api/carousels/${id}`) return answer(input, init);
      held = true;
      await gate;
      return reply({ doc: old as object });
    }) as unknown as typeof fetch;
    const again = mount(useCarousels as () => Hook, undefined);
    const loading = again.result.loadDoc(id);
    await flush();
    paid[0].finish();
    await flush();
    release();
    await loading;
    await flush();
    globalThis.fetch = real;
    assert.ok(onServer(id).a);
    assert.deepEqual(shown(again), onServer(id));
    again.unmount();
  });

  it("a failure from while it was closed is still there", async () => {
    const id = seed(["a", "b"]);
    const first = await open(id);
    void first.result.generateOne(0);
    await flush();
    first.unmount();
    paid[0].fail("the model refused");
    await flush();
    const again = await open(id);
    assert.deepEqual([again.result.doc?.slides[0].status, again.result.doc?.slides[0].error], ["error", "the model refused"]);
    void again.result.generateOne(0);
    await flush();
    assert.equal(again.result.doc?.slides[0].status, "draft", "and goes when it's tried again");
    paid[1].finish();
    await flush();
    assert.equal(again.result.doc?.slides[0].status, "ready");
    again.unmount();
  });
});

/* ───────────────────────────── the right carousel, and the right slide ───────────────────────────── */

describe("an image only ever goes on its own slide", () => {
  it("not in another carousel that's been opened, even with the same slide ids", async () => {
    const one = seed(["a", "b"]);
    const two = seed(["a", "b"]);
    const h = await open(one);
    void h.result.generateOne(0);
    await flush();
    await h.result.loadDoc(two);
    await flush();
    assert.deepEqual([h.result.genAll, h.result.genIdx], [false, null], "the other one isn't busy");
    paid[0].finish();
    await flush();
    assert.deepEqual([h.result.doc?.id, shown(h)], [two, { a: null, b: null }]);
    assert.deepEqual([!!onServer(one).a, onServer(two).a], [true, null]);
    assert.ok(!asked.some((a) => a === `PUT /api/carousels/${two}`), "and nothing was saved into it");
    h.unmount();
  });

  it("two carousels are painted at once, each with its own Stop", async () => {
    const one = seed(["a", "b", "c"]);
    const two = seed(["a", "b", "c"]);
    const h1 = await open(one);
    const h2 = await open(two);
    const run1 = h1.result.generateAllImages();
    const run2 = h2.result.generateAllImages();
    await flush();
    assert.deepEqual(paid.map((p) => p.body.id), [one, two]);
    h1.result.stopAll();
    paid[0].finish();
    paid[1].finish();
    await run1;
    await flush();
    assert.deepEqual([h1.result.genAll, h2.result.genAll], [false, true]);
    assert.deepEqual(paid.map((p) => `${p.body.id} ${p.body.slideId}`), [`${one} a`, `${two} a`, `${two} b`]);
    h2.result.stopAll();
    paid[2].finish();
    await run2;
    h1.unmount();
    h2.unmount();
  });

  it("when slides move, are added or are removed while it's being made", async () => {
    const id = seed(["a", "b", "c"]);
    const h = await open(id);
    const run = h.result.generateAllImages();
    await flush();
    paid[0].finish();
    await flush();
    assert.deepEqual(slideIds(), ["a", "b"]);
    // AI chat moves b to the end, takes out c, and puts in a new slide.
    saved(id, ([a, b]) => [a, slide("new"), b]);
    paid[1].finish();
    await flush();
    assert.deepEqual(slideIds(), ["a", "b", "new"], "the run follows the slides as they are now");
    paid[2].finish();
    await run;
    await flush();
    assert.deepEqual(Object.keys(shown(h)), ["a", "new", "b"]);
    assert.deepEqual(shown(h), onServer(id));
    assert.deepEqual(h.result.doc?.slides.map((s) => s.imagePrompt), ["painted " + (images - 2), "painted " + images, "painted " + (images - 1)]);
    h.unmount();
  });

  it("each request says which slide it is, and saves what was typed first", async () => {
    const id = seed(["a", "b", "c"]);
    const h = await open(id);
    h.result.updateSlide(1, { headline: "Just typed" });
    await flush();
    const now = h.result.doc!.slides;
    h.result.patchDoc({ slides: [now[0], slide("just-added"), now[1], now[2]].map((s, index) => ({ ...s, index })) });
    await flush();
    asked.length = 0;
    void h.result.generateOne(1);
    await flush();
    assert.deepEqual(asked, [`PUT /api/carousels/${id}`, "POST /api/carousels/image"]);
    assert.deepEqual([posts[0].slideId, posts[0].slideIndex], ["just-added", 1], "v1 painted whatever was saved in that place");
    assert.equal(docs.get(id)?.slides[2].headline, "Just typed");
    paid[0].finish();
    await flush();
    h.unmount();
  });

  it("an attached photo and a new prompt, which also take time, go to the slide they were for", async () => {
    const gates: ((json: object) => void)[] = [];
    const bodies: Record<string, unknown>[] = [];
    globalThis.fetch = ((_input: string, init?: { body?: unknown }) => {
      if (typeof init?.body === "string") bodies.push(JSON.parse(init.body) as Record<string, unknown>);
      return new Promise<Response>((go) => gates.push((json) => go(reply(json))));
    }) as unknown as typeof fetch;
    const id = seed(["a", "b", "c"]);
    const doc = docs.get(id)!;
    const updates: unknown[] = [];
    let flushed = 0;
    const props = {
      doc,
      genIdx: null,
      genAll: false,
      onUpdateSlide: (i: number, patch: object) => void updates.push([i, patch]),
      onPatchDoc() {},
      onGenerateOne() {},
      onGenerateAll() {},
      onStop() {},
      onFlushSave: async () => ++flushed > 0,
    };
    const h = mount(CarouselEditor, props, contexts());
    press(button(h.result, "Regenerate prompt"));
    const [file] = all(h.result, (e) => e.type === "input" && e.props.type === "file");
    (file.props.onChange as (e: object) => void)({ target: { files: [new File(["x"], "x.png")], value: "" } });
    await h.settle();
    assert.equal(flushed, 1, "a slide that was just added is saved before its prompt is asked for");
    assert.deepEqual([bodies[0].slideId, gates.length], ["a", 2]);

    // Slide a moves to the end while both are on their way.
    h.rerender({ ...props, doc: { ...doc, slides: [doc.slides[1], doc.slides[2], doc.slides[0]] } });
    for (const go of gates.splice(0)) go({ prompt: "for a", url: "/api/carousels/file?name=photo.png" });
    await h.settle();
    assert.deepEqual(updates.map((u) => (u as [number])[0]), [2, 2]);

    // And when it's gone, they go nowhere.
    updates.length = 0;
    press(button(h.result, "Regenerate prompt"));
    await h.settle();
    h.rerender({ ...props, doc: { ...doc, slides: [doc.slides[0], doc.slides[2]] } });
    for (const go of gates.splice(0)) go({ prompt: "for b" });
    await h.settle();
    assert.deepEqual(updates, []);
    h.unmount();
  });
});

/* ───────────────────────────── what's paid for ───────────────────────────── */

describe("what the page asks to be paid for", () => {
  it("a missing slide that has an image by now is shown, not paid for", async () => {
    const id = seed(["a", "b"]);
    const h = await open(id);
    const url = putImage({ id, slideIndex: 0, slideId: "a" }).url;
    assert.equal(shown(h).a, null);
    assert.equal(await h.result.generateOne(0), true);
    await flush();
    assert.deepEqual([paid.length, shown(h).a, posts[0].onlyIfMissing], [0, url, true]);
    h.unmount();
  });

  it("painting a slide again on purpose is paid for, and so is painting them all again", async () => {
    const id = seed(["a", "b"], ["a", "b"]);
    const h = await open(id);
    void h.result.generateOne(0, { prompt: "My words" });
    await flush();
    paid[0].finish();
    await flush();
    const run = h.result.generateAllImages(true);
    await flush();
    paid[1].finish();
    await flush();
    paid[2].finish();
    await run;
    assert.deepEqual(slideIds(), ["a", "a", "b"]);
    assert.deepEqual([posts[0].prompt, posts.some((p) => "onlyIfMissing" in p)], ["My words", false]);
    h.unmount();
  });

  it("each slide once in a run, even when it fails", async () => {
    const id = seed(["a", "b"]);
    const h = await open(id);
    const run = h.result.generateAllImages();
    await flush();
    paid[0].fail("openai_key_missing");
    await flush();
    paid[1].fail("save_failed", "It's been kept. Try again.");
    await run;
    await flush();
    assert.deepEqual(slideIds(), ["a", "b"]);
    assert.deepEqual(h.result.doc?.slides.map((s) => [s.status, s.error]), [["error", "openai_key_missing"], ["error", "It's been kept. Try again."]]);
    h.unmount();
  });
});

/* ───────────────────────────── somewhere else ───────────────────────────── */

describe("a slide that's being painted somewhere else", () => {
  it("isn't an error: it's shown as being painted, then with its image, and the run pays for none of it", async () => {
    const id = seed(["a", "b", "c"]);
    const h = await open(id);
    busy(id).add("a");
    saved(id, (slides) => slides.map((s) => (s.id === "c" ? { ...s, headline: "Changed elsewhere" } : s)));
    const run = h.result.generateAllImages();
    await flush();
    assert.deepEqual([paid.length, h.result.elsewhere, h.result.genAll, h.result.genIdx], [0, ["a"], true, null]);
    assert.deepEqual([h.result.doc?.slides[0].status, h.result.doc?.slides[0].error], ["draft", null]);
    assert.equal(h.result.doc?.slides[2].headline, "Changed elsewhere", "the saved copy was read again");

    await tick();
    assert.deepEqual([paid.length, h.result.elsewhere], [0, ["a"]], "the next slide copies its style, so it waits");
    const { url } = putImage({ id, slideIndex: 0, slideId: "a" });
    await tick();
    assert.deepEqual([shown(h).a, h.result.elsewhere, slideIds()], [url, [], ["b"]]);
    paid[0].finish();
    await flush();
    paid[1].finish();
    await run;
    assert.deepEqual(slideIds(), ["b", "c"]);
    h.unmount();
  });

  it("is made here when it fails there, once", async () => {
    const id = seed(["a", "b"]);
    const h = await open(id);
    busy(id).add("a");
    const run = h.result.generateAllImages();
    await flush();
    busy(id).delete("a");
    await tick();
    assert.deepEqual(slideIds(), ["a"]);
    paid[0].fail("refused");
    await flush();
    assert.deepEqual(slideIds(), ["a", "b"]);
    paid[1].finish();
    await run;
    assert.deepEqual(slideIds(), ["a", "b"]);
    h.unmount();
  });

  it("can't be started again here, and Stop doesn't have to wait for it", async () => {
    const id = seed(["a", "b"], ["a"]);
    const h = await open(id);
    busy(id).add("a");
    assert.equal(await h.result.generateOne(0), false, "the server refused");
    await flush();
    const before = posts.length;
    assert.equal(await h.result.generateOne(0), false);
    assert.equal(posts.length, before, "it isn't even asked");
    busy(id).add("b");
    const run = h.result.generateAllImages();
    await flush();
    h.result.stopAll();
    await run;
    assert.deepEqual([paid.length, h.result.genAll], [0, false]);
    h.unmount();
  });

  it("is shown as soon as the carousel opens, and the checks stop when it's done", async () => {
    const id = seed(["a", "b"]);
    busy(id).add("b");
    const h = await open(id);
    assert.deepEqual(h.result.elsewhere, ["b"]);
    assert.equal(ticks.length, 1);
    putImage({ id, slideIndex: 1, slideId: "b" });
    await tick();
    assert.deepEqual([h.result.elsewhere, shown(h).b, ticks.length], [[], onServer(id).b, 0]);
    h.unmount();
  });

  it("is never checked when nothing is being painted, after the editor closes, or for ever", async () => {
    const id = seed(["a", "b"]);
    const quiet = await open(id);
    void quiet.result.generateOne(0);
    await flush();
    assert.equal(ticks.length, 0, "painting here needs no checks");
    paid[0].finish();
    await flush();
    assert.equal(ticks.length, 0);

    busy(id).add("b");
    await quiet.result.generateOne(1);
    await flush();
    quiet.unmount();
    asked.length = 0;
    await tick();
    assert.deepEqual([asked, ticks.length], [[], 0], "nobody is looking");

    const again = await open(id);
    asked.length = 0;
    for (let i = 0; i < MAX_CHECKS + 20; i += 1) await tick();
    assert.equal(asked.filter((a) => a.startsWith("GET /api/carousels/image")).length, MAX_CHECKS);
    assert.deepEqual([again.result.elsewhere, ticks.length], [[], 0], "it gives up, and the slide can be tried");
    await again.result.generateOne(1);
    await flush();
    assert.deepEqual([slideIds(), again.result.elsewhere], [["a"], ["b"]], "and the server still refuses to pay twice");
    again.unmount();
  });

  it("two windows filling in the same carousel pay once for each slide", async () => {
    const id = seed(["a", "b", "c", "d"]);
    // Another window is painting b, and has done d.
    putImage({ id, slideIndex: 3, slideId: "d" });
    const h = await open(id);
    const run = h.result.generateAllImages();
    await flush();
    busy(id).add("b");
    paid[0].finish();
    await flush();
    assert.deepEqual(slideIds(), ["a"]);
    putImage({ id, slideIndex: 1, slideId: "b" });
    await tick();
    assert.deepEqual(slideIds(), ["a", "c"]);
    paid[1].finish();
    await run;
    assert.deepEqual(slideIds(), ["a", "c"]);
    assert.ok(Object.values(shown(h)).every(Boolean));
    h.unmount();
  });
});

/* ───────────────────────────── no answer ───────────────────────────── */

describe("when no answer comes back", () => {
  it("a slide that's still being made isn't called a failure, and isn't asked for again", async () => {
    const id = seed(["a", "b"], ["a"]);
    const h = await open(id);
    const old = shown(h).a;
    void h.result.generateOne(0);
    await flush();
    paid[0].drop();
    await flush();
    assert.deepEqual([h.result.doc?.slides[0].status, h.result.elsewhere, shown(h).a], ["ready", ["a"], old]);
    putImage(paid[0].body);
    await tick();
    assert.deepEqual([shown(h).a, h.result.elsewhere, paid.length], [onServer(id).a, [], 1]);
    assert.notEqual(shown(h).a, old);
    h.unmount();
  });

  it("one that was made meanwhile is shown", async () => {
    const id = seed(["a", "b"], ["a"]);
    const h = await open(id);
    const done = h.result.generateOne(0);
    await flush();
    paid[0].finishUnheard();
    assert.equal(await done, true);
    await flush();
    assert.deepEqual([shown(h).a, h.result.doc?.slides[0].status], [onServer(id).a, "ready"]);
    h.unmount();
  });

  it("and only one that really wasn't made has failed", async () => {
    const id = seed(["a", "b"], ["a"]);
    const h = await open(id);
    const done = h.result.generateOne(0);
    await flush();
    busy(id).delete("a");
    paid[0].drop();
    assert.equal(await done, false);
    await flush();
    assert.deepEqual([h.result.doc?.slides[0].status, h.result.doc?.slides[0].error], ["error", "failed"]);
    h.unmount();
  });
});

/* ───────────────────────────── slides and carousels that go ───────────────────────────── */

describe("when a slide or a carousel is deleted", () => {
  it("an image that was paid for but couldn't be added is reported, and can be dismissed", async () => {
    const id = seed(["a", "b", "c"]);
    const h = await open(id);
    const run = h.result.generateAllImages();
    await flush();
    saved(id, (slides) => slides.filter((s) => s.id !== "a"));
    paid[0].fail("not_added", "The image was made, but its slide was removed. The file has been kept.");
    await flush();
    assert.deepEqual(h.result.notes, ["The image was made, but its slide was removed. The file has been kept."]);
    assert.deepEqual([Object.keys(shown(h)), slideIds()], [["b", "c"], ["a", "b"]], "the slide goes, and the run goes on");
    paid[1].finish();
    await flush();
    paid[2].finish();
    await run;
    assert.equal(h.result.notes.length, 1, "it's still there at the end");
    h.result.dismissNotes();
    await flush();
    assert.deepEqual(h.result.notes, []);
    h.unmount();
  });

  it("a slide that's gone isn't painted, and it says so", async () => {
    const id = seed(["a", "b"]);
    const h = await open(id);
    saved(id, (slides) => slides.filter((s) => s.id !== "a"));
    assert.equal(await h.result.generateOne(0), false);
    await flush();
    assert.deepEqual([paid.length, h.result.notes, Object.keys(shown(h))], [0, ["That slide has gone. Nothing was paid for."], ["b"]]);
    h.unmount();
  });

  it("a run ends when its carousel has gone", async () => {
    const id = seed(["a", "b", "c"]);
    const h = await open(id);
    const run = h.result.generateAllImages();
    await flush();
    docs.delete(id);
    paid[0].finish();
    await run;
    assert.equal(posts.length, 2, "one more request, which the server refuses");
    assert.deepEqual([paid.length, paintingOf(id).all], [1, false]);
    assert.match(h.result.notes[0], /can't be found/);
    h.unmount();
  });

  it("deleting a carousel in Recent stops its run first", async () => {
    const id = seed(["a", "b", "c"]);
    const run = (async () => {
      const h = await open(id);
      const going = h.result.generateAllImages();
      await flush();
      h.unmount();
      return going;
    })();
    await flush();
    await flush();
    const recent = mount(CarouselsRecent, {}, contexts());
    await recent.settle();
    press(button(recent.result, `Delete Carousel ${made}`));
    await recent.settle();
    assert.equal(paintingOf(id).stopping, false, "only asking changes nothing");
    (part(recent.result, ConfirmDialog).props.onConfirm as () => void)();
    assert.equal(paintingOf(id).stopping, true, "before the request to delete it");
    paid[0].finish();
    await run;
    assert.equal(posts.length, 1);
    recent.unmount();
  });
});

/* ───────────────────────────── a run stops where it can't go on safely ───────────────────────────── */

describe("a run never pays for a slide without the one before it to copy", () => {
  it("when a slide painted somewhere else isn't done in time, it stops there and says so", async () => {
    const id = seed(["a", "b", "c"]);
    const h = await open(id);
    busy(id).add("a");
    const run = h.result.generateAllImages();
    await flush();
    for (let i = 0; i < MAX_CHECKS; i += 1) await tick();
    await over(run, 0);
    await flush();
    assert.deepEqual([paid.length, posts.length, h.result.genAll], [0, 1, false]);
    assert.equal(
      h.result.notes[0],
      "Slide 1: This slide's image is already being made, so a second one wasn't started or charged. It will be saved to the carousel when it's done. Generate missing stopped there, because the next slide copies its style. Press it again once it's done: images already made aren't charged again.",
    );
    assert.deepEqual([h.result.doc?.slides[0].status, h.result.doc?.slides[0].error], ["draft", null], "it hasn't failed");

    // Once it's done, the rest can be made.
    putImage({ id, slideIndex: 0, slideId: "a" });
    const rest = h.result.generateAllImages();
    await flush();
    assert.deepEqual([slideIds(), h.result.notes], [["b"], []]);
    paid[0].finish();
    await flush();
    paid[1].finish();
    await rest;
    h.unmount();
  });

  it("the same when it's free for a moment, then started somewhere else again", async () => {
    const id = seed(["a", "b", "c"]);
    const h = await open(id);
    busy(id).add("a");
    const run = h.result.generateAllImages();
    await flush();
    // Its try ends with no image. Someone starts another one just before this window can.
    busy(id).clear();
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: string, init?: { method?: string; body?: string }) => {
      if (init?.method === "POST" && input === "/api/carousels/image") busy(id).add("a");
      return answer(input, init);
    }) as unknown as typeof fetch;
    await tick();
    await over(run, 0);
    globalThis.fetch = real;
    assert.deepEqual([paid.length, posts.map((p) => p.slideId)], [0, ["a", "a"]]);
    assert.match(h.result.notes[0], /^Slide 1: .*Generate missing stopped there, because the next slide copies its style/);
    h.unmount();
  });

  it("stops at each refusal that needs a person, asks nothing, and tries nothing again", async () => {
    for (const code of ENDS_RUN) {
      const id = seed(["a", "b", "c"]);
      const h = await open(id);
      const run = h.result.generateAllImages();
      await flush();
      const before = paid.length;
      paid.at(-1)!.fail(code, `Because of ${code}.`);
      await over(run, before);
      await flush();
      assert.equal(paid.filter((p) => p.body.id === id).length, 1, code);
      assert.deepEqual(h.result.notes, [`Slide 1: Because of ${code}. Painting stopped there, because the next slide copies its style.`]);
      assert.deepEqual([h.result.doc?.slides[0].status, paintingOf(id).question], ["error", null], code);
      h.unmount();
    }
  });

  it("a run that meets an earlier one that may have been charged for stops too, and asks nothing", async () => {
    const id = seed(["a", "b"]);
    wait(id, "a", "unsure");
    const h = await open(id);
    await over(h.result.generateAllImages(), 0);
    await flush();
    assert.deepEqual([paid.length, paintingOf(id).question], [0, null]);
    assert.match(h.result.notes[0], /^Slide 1: It may have been charged\. Painting stopped there/);
    assert.equal(h.result.doc?.slides[0].status, "draft", "nothing was started, so nothing failed");
    h.unmount();
  });
});

/* ───────────────────────────── a second charge is asked about ───────────────────────────── */

describe("a possible second charge", () => {
  it("is asked about when the slide's own button is pressed again, and only a yes pays, once, for what was asked", async () => {
    const id = seed(["a", "b"]);
    const h = await open(id);
    const first = h.result.generateOne(0);
    await flush();
    paid[0].fail("maybe_charged", "It timed out. Nobody can tell.");
    assert.equal(await first, false);
    await flush();
    assert.deepEqual([h.result.doc?.slides[0].error, paintingOf(id).question], ["It timed out. Nobody can tell.", null], "it says so, and asks nothing yet");
    const [{ token }] = paintingOf(id).waiting;

    assert.equal(await h.result.generateOne(0, { prompt: "my own words" }), false);
    assert.deepEqual(paintingOf(id).question, { slideId: "a", token, certain: false, message: "It may have been charged.", prompt: "my own words" });
    assert.equal(paid.length, 1);

    assert.equal(await answerQuestion(id, false), false);
    assert.deepEqual([paintingOf(id).question, paid.length], [null, 1], "no pays nothing");
    await over(answerQuestion(id, true), 1);
    assert.equal(paintingOf(id).question, null, "and there's nothing left to say yes to");
    assert.equal(posts.length, 2);

    await over(h.result.generateOne(0, { prompt: "my own words" }), 1);
    const both = [answerQuestion(id, true), answerQuestion(id, true)];
    await flush();
    assert.deepEqual(paid.map((p) => [p.body.slideId, p.body.tryAgain, p.body.prompt]).slice(1), [["a", token, "my own words"]], "two presses are one yes");
    paid[1].finish();
    assert.deepEqual(await Promise.all(both), [true, false]);
    await flush();
    assert.deepEqual([paintingOf(id).waiting, shown(h).a], [[], onServer(id).a]);

    void h.result.generateOne(1);
    await flush();
    assert.equal(posts.at(-1)?.tryAgain, undefined, "the yes was only for that one");
    paid[2].finish();
    await flush();
    h.unmount();
  });

  it("says when it's certain, and starting anything else takes the question away", async () => {
    const id = seed(["a", "b"]);
    const token = wait(id, "a", "lost");
    const h = await open(id);
    await h.result.generateOne(0);
    assert.deepEqual([paintingOf(id).question?.certain, paintingOf(id).question?.token], [true, token]);
    void h.result.generateOne(1);
    await flush();
    assert.equal(paintingOf(id).question, null);
    assert.deepEqual(slideIds(), ["b"]);
    paid[0].finish();
    await flush();
    h.unmount();
  });

  it("a refusal with nothing to say yes to is only a message", async () => {
    const id = seed(["a", "b"]);
    const h = await open(id);
    const real = globalThis.fetch;
    globalThis.fetch = (async () => reply({ error: "paid_images_full", message: "Too many are waiting." }, 409)) as unknown as typeof fetch;
    await h.result.generateOne(0);
    globalThis.fetch = real;
    await flush();
    assert.deepEqual([h.result.notes, paintingOf(id).question, h.result.doc?.slides[0].status], [["Slide 1: Too many are waiting."], null, "draft"]);
    h.unmount();
  });
});

/* ───────────────────────────── kept images ───────────────────────────── */

describe("a paid image that isn't saved", () => {
  it("is there when the carousel opens, which asks for nothing that could cost money", async () => {
    const id = seed(["a", "b"]);
    const token = wait(id, "b", "kept");
    const h = await open(id);
    assert.deepEqual(paintingOf(id).waiting.map((w) => [w.token, w.slide, w.state]), [[token, "b", "kept"]]);
    assert.deepEqual(asked.filter((a) => !a.startsWith("GET ")), []);
    h.unmount();
  });

  it("is saved for free on its own slide, even if that has moved", async () => {
    const id = seed(["a", "b", "c"]);
    const token = wait(id, "b", "kept");
    const h = await open(id);
    saved(id, ([a, b, c]) => [a, c, b]);
    assert.equal(await changeKept(id, token, "save"), null);
    await flush();
    assert.deepEqual(keptPosts, [{ id, slideId: "b", token, action: "save" }]);
    assert.deepEqual([Object.entries(onServer(id)).filter(([, url]) => url).map(([s]) => s), shown(h).b], [["b"], onServer(id).b]);
    assert.deepEqual([paid.length, posts.length, paintingOf(id).waiting], [0, 0, []]);
    h.unmount();
  });

  it("replaces a newer image only with a yes for that image", async () => {
    const id = seed(["a", "b"], ["a"]);
    const token = wait(id, "a", "kept");
    const h = await open(id);
    const newer = onServer(id).a!;
    assert.deepEqual(await changeKept(id, token, "save"), { message: "There's a newer one.", current: newer });
    assert.deepEqual([onServer(id).a, paintingOf(id).waiting.length], [newer, 1]);
    assert.equal(await changeKept(id, token, "save", newer), null);
    assert.notEqual(onServer(id).a, newer);
    assert.equal(paid.length, 0);
    h.unmount();
  });

  it("says so when it can't be saved, and works out what happened when no answer comes back", async () => {
    const id = seed(["a", "b"]);
    const token = wait(id, "a", "kept");
    const h = await open(id);
    assert.deepEqual(await changeKept(id, "another-token", "save"), { message: "This isn't waiting here any more." });
    assert.equal(keptPosts.length, 0);

    const real = globalThis.fetch;
    const lose = (arrives: boolean) => {
      globalThis.fetch = (async (input: string, init?: { method?: string; body?: string }) => {
        if (init?.method !== "POST") return answer(input, init);
        if (arrives) await answer(input, init);
        throw new Error("the connection dropped");
      }) as unknown as typeof fetch;
    };
    lose(false);
    assert.match((await changeKept(id, token, "save"))!.message, /Nothing was paid for/);
    assert.equal(paintingOf(id).waiting.length, 1);
    lose(true);
    assert.equal(await changeKept(id, token, "save"), null, "it was saved, and only its answer was lost");
    globalThis.fetch = real;
    await flush();
    assert.deepEqual([shown(h).a, paid.length], [onServer(id).a, 0]);
    h.unmount();
  });

  it("stays on screen when the server can't say what's waiting", async () => {
    const id = seed(["a", "b"]);
    wait(id, "a", "kept");
    const h = await open(id);
    waitingOn.set(id, null);
    const other = await open(id);
    assert.equal(paintingOf(id).waiting.length, 1);
    other.unmount();
    h.unmount();
  });
});

describe("an image the slide already had", () => {
  it("is shown, and it says that nothing was charged", async () => {
    const id = seed(["a", "b"]);
    const h = await open(id);
    const { url } = putImage({ id, slideIndex: 0, slideId: "b" });
    assert.equal(await h.result.generateOne(1), true);
    await flush();
    assert.deepEqual([paid.length, shown(h).b], [0, url]);
    assert.equal(paintingOf(id).info, "Slide 2: This slide already had an image, so nothing new was painted or charged. Use Regenerate to replace it.");
    dismissInfo(id);
    assert.equal(paintingOf(id).info, null);
    h.unmount();
  });
});

describe("the messages about paid images", () => {
  type Props = Parameters<typeof useWaitingImages>[0];
  const item = (state: Waiting["state"]) => ({ token: `t-${state}`, state, message: `A ${state} one.`, where: "Slide 2" });
  const Shown = (props: Props) => {
    const { list, dialog } = useWaitingImages(props);
    return [list, dialog] as unknown as null;
  };
  const dialog = (tree: unknown) => all(tree, (e) => e.type === ConfirmDialog)[0]?.props;

  it("save for free without asking, and ask before deleting, clearing or replacing anything", async () => {
    const calls: unknown[][] = [];
    let failure: { message: string; current?: string } | null = null;
    const props: Props = {
      items: [item("kept"), item("unsure"), item("lost")],
      onSave: async (...args) => (calls.push(["save", ...args]), failure),
      onDelete: async (...args) => (calls.push(["delete", ...args]), failure),
    };
    const h = mount(Shown, props, contexts());
    assert.equal(all(h.result, (e) => e.type === "button" && text(e) === "Save it for free").length, 1, "only a kept image can be saved");
    press(button(h.result, "Save it for free"));
    await h.settle();
    assert.deepEqual([calls, dialog(h.result)], [[["save", "t-kept"]], undefined]);

    press(button(h.result, "Delete"));
    await h.settle();
    assert.deepEqual([dialog(h.result)?.title, dialog(h.result)?.detail], ["Delete this paid image?", "You've already paid for it. Once it's deleted, it can't be recovered."]);
    assert.equal(calls.length, 1, "nothing yet");
    (dialog(h.result)!.onCancel as () => void)();
    await h.settle();
    assert.equal(dialog(h.result), undefined);

    press(button(h.result, "Clear warning"));
    await h.settle();
    assert.match(String(dialog(h.result)?.detail), /^A unsure one\. Once this is cleared, RanknestAI won't warn you about it/);
    (dialog(h.result)!.onConfirm as () => void)();
    await h.settle();
    assert.deepEqual([calls.at(-1), dialog(h.result)], [["delete", "t-unsure"], undefined]);

    failure = { message: "There's a newer one.", current: "/newer.png" };
    press(button(h.result, "Save it for free"));
    await h.settle();
    assert.equal(dialog(h.result)?.title, "Replace the newer image?");
    failure = { message: "It's being saved already." };
    (dialog(h.result)!.onConfirm as () => void)();
    await h.settle();
    assert.deepEqual([calls.at(-1), dialog(h.result)], [["save", "t-kept", "/newer.png"], undefined]);
    assert.equal(all(h.result, (e) => e.props.role === "alert" && text(e) === "It's being saved already.").length, 1);
    h.unmount();
  });

  it("ask before paying again, and say when it's certain", () => {
    const answers: boolean[] = [];
    for (const [certain, title, label] of [
      [false, "This could be a second charge", "Try again anyway"],
      [true, "Pay for this image again?", "Make it again"],
    ] as const) {
      const h = mount(SecondCharge, { certain, message: "Why.", onAnswer: (yes: boolean) => void answers.push(yes) }, contexts());
      const props = dialog(h.result)!;
      assert.deepEqual([props.title, props.detail, props.confirmLabel], [title, "Why.", label]);
      (props.onCancel as () => void)();
      (props.onConfirm as () => void)();
      h.unmount();
    }
    assert.deepEqual(answers, [false, true, false, true]);
  });
});

/* ───────────────────────────── on screen ───────────────────────────── */

describe("the editor shows what's happening", () => {
  const props = (over: object = {}) => ({
    doc: docs.get(seed(["a", "b", "c", "d"], ["a"]))!,
    genIdx: null as number | null,
    genAll: false,
    onUpdateSlide() {},
    onPatchDoc() {},
    onGenerateOne() {},
    onGenerateAll() {},
    onStop() {},
    ...over,
  });

  it("a slide being painted somewhere else can't be painted or removed, and the others can", async () => {
    const h = mount(CarouselEditor, props({ elsewhere: ["b"] }), contexts());
    assert.equal(button(h.result, /^Slide 2, .*Painting…$/).type, "button");
    for (const name of ["Regenerate", "Generate missing", "Add slide"]) assert.equal(button(h.result, name).props.disabled, false, name);
    press(button(h.result, "Next slide"));
    await h.settle();
    assert.equal(button(h.result, "Generate image").props.disabled, true);
    assert.equal(button(h.result, "Remove").props.disabled, true);
    for (const [view, component] of [["canvas", CanvasView], ["swipe", SwipeView], ["script", ScriptView]] as const) {
      page(`/ai/carousels/c1?view=${view}`, () => ({}));
      const v = mount(CarouselEditor, props({ elsewhere: ["b"] }), contexts());
      const isPainting = part(v.result, component).props.isPainting as (s: object, i: number) => boolean;
      assert.deepEqual(["a", "b", "c"].map((id, i) => isPainting({ id }, i)), [false, true, false], view);
      v.unmount();
    }
    h.unmount();
  });

  it("an image made from older text says so, everywhere the slide is shown, and only Regenerate makes a new one", async () => {
    const doc = props().doc;
    const madeFrom = { headline: "Headline a", body: "", visual: "", request: "x" };
    const asks: unknown[] = [];
    for (const [headline, old] of [["Headline a", false], ["Headline a, changed", true], ["Headline", true]] as const) {
      const slides = doc.slides.map((s) => (s.id === "a" ? { ...s, headline, madeFrom } : s));
      const h = mount(CarouselEditor, props({ doc: { ...doc, slides }, onGenerateOne: (...args: unknown[]) => void asks.push(args) }), contexts());
      assert.equal(button(h.result, new RegExp(`^Slide 1, ${headline}, ${old ? "Image has older text" : "Image ready"}$`)).type, "button");
      assert.equal(/This image was made from older text, so it doesn't show what the slide says now/.test(text(h.result)), old, headline);
      assert.equal(all(h.result, (e) => e.type === "a" && e.props["aria-label"] === "Download slide 1 as a PNG").length > 0, true, "it can still be downloaded");
      h.unmount();
    }
    assert.deepEqual([asks, posts], [[], []]);
  });

  it("Stop says it's stopping, and messages can be dismissed", () => {
    let dismissed = 0;
    const h = mount(CarouselEditor, props({ genAll: true, genIdx: 1, stopping: true, notes: ["Not added."], onDismissNotes: () => void (dismissed += 1) }), contexts());
    assert.equal(button(h.result, "Stopping…").props.disabled, true);
    assert.equal(all(h.result, (e) => text(e.props.children).trim() === "Not added.").length > 0, true);
    const [note] = all(h.result, (e) => e.props.role === "alert" && typeof e.props.onDismiss === "function");
    (note.props.onDismiss as () => void)();
    assert.equal(dismissed, 1);
    h.unmount();
  });
});

describe("paintAll by itself", () => {
  it("does nothing with no slides to paint", async () => {
    await paintAll("nothing-here");
    assert.deepEqual([posts, paintingOf("nothing-here").all], [[], false]);
  });
});
