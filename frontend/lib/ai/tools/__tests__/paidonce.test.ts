// AI chat and the Carousels page, working on the same carousel at the same time: nobody pays twice for
// a slide, every image goes on its own slide, and an approval only covers the slides the user saw.
// The tools, the painter (lib/carousels/render), the store and the page's image route are all the real
// ones, on the harness's PGlite. Only the script job, the reviser and the PDF print are stand-ins.
//
// The paid call is made up, and every one is counted. Each finishes as soon as it's asked for, unless
// a test does something first (`onCall`), such as painting or moving a slide while it's being made.
// There are no timers. Nothing can reach the internet, in these tests or after them (`localOnly`).
import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { assertWithinBudget, ctxFor, setToolServiceOverrides } from "./harness";
import type { CarouselDoc, CarouselSlide } from "../../../carousels/types";
import type { RunArtifact, RunChoice, RunConfirm } from "../../agent/protocol";

const { runTool } = await import("../registry");
const { MAX_CHANGED_CARDS } = await import("../carousel");
const { createCarousel, deleteCarousel, getCarousel, updateCarousel } = await import("../../../carousels/store");
const { SLIDE_WAIT, renderCarouselSlide } = await import("../../../carousels/render");
const { forgetPaidMemory } = await import("../../paid-images");
const { isOutdated } = await import("../../../carousels/made-from");
const { embedBacklog, whenIngestIdle } = await import("../../../brain/ingest");
const imageRoute = await import("../../../../app/api/carousels/image/route");

/* ───────────────────────────── the made-up paid call ───────────────────────────── */

/** SAFETY: the only real `fetch` from here on, and it only reaches this Mac. See lib/carousels/__tests__/paidonce.test.ts. */
const originalFetch = globalThis.fetch;
const localOnly: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw new Error(`tests don't use the internet: ${url.host}`);
  return originalFetch(input, init);
};

/** The headline each paid image was made for, in order. */
const paid: string[] = [];
const prompts: string[] = [];
/** Runs while a paid image is being made, with its headline. The image is finished when this is. */
let onCall: ((headline: string, nth: number) => Promise<void> | void) | null = null;
/** What the next call that onCall has finished with answers, instead of an image. */
let refusedOnce: Response | null = null;
/** What the image call answers instead of an image. An error means no answer came. */
let refuse: ((headline: string) => Response | Error | null) | null = null;
/** How many images the last paid call had to copy the style of. */
const references: number[] = [];
const strays: string[] = [];
const PNG = Buffer.from("not really a picture").toString("base64");

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  // The Brain makes saved text searchable with the same key. This is a refused key's answer, so it uses keywords.
  if (url === "https://api.openai.com/v1/embeddings") return Response.json({ error: { message: "made up" } }, { status: 401 });
  if (!/^https:\/\/api\.openai\.com\/v1\/images\/(generations|edits)$/.test(url)) {
    strays.push(url);
    throw new Error(`the test asked for ${url}`);
  }
  const prompt = init?.body instanceof FormData ? String(init.body.get("prompt")) : (JSON.parse(String(init?.body)) as { prompt: string }).prompt;
  const headline = /HEADLINE: "([^"]*)"/.exec(prompt)?.[1] ?? "?";
  paid.push(headline);
  prompts.push(prompt);
  references.push(init?.body instanceof FormData ? init.body.getAll("image[]").length : 0);
  const answer = refuse?.(headline);
  if (answer instanceof Response) return answer;
  if (answer) throw answer;
  await onCall?.(headline, paid.length);
  const refusal = refusedOnce;
  refusedOnce = null;
  if (refusal) return refusal;
  return Response.json({ data: [{ b64_json: PNG }] });
}

async function brainIdle(): Promise<void> {
  for (let quiet = 0; quiet < 3; quiet += embedBacklog() ? 0 : 1) {
    await whenIngestIdle();
    await new Promise((go) => setImmediate(go));
  }
}

function suite(name: string, tests: () => void): void {
  describe(name, () => {
    before(() => {
      process.env.OPENAI_API_KEY = "made-up-for-this-test";
      globalThis.fetch = fakeFetch as typeof fetch;
    });
    afterEach(() => {
      paid.length = 0;
      prompts.length = 0;
      references.length = 0;
      onCall = null;
      refuse = null;
      SLIDE_WAIT.ms = 8 * 60_000;
      setToolServiceOverrides(null);
    });
    after(async () => {
      await brainIdle();
      globalThis.fetch = localOnly;
      delete process.env.OPENAI_API_KEY;
      assert.deepEqual(strays.splice(0), [], "nothing else was asked for, not even in the background");
    });
    tests();
  });
}

/* ───────────────────────────── carousels, and the page ───────────────────────────── */

const KELMIO = "sc-domain:kelmio.example";
let made = 0;

const slide = (n: number, count: number, imageUrl: string | null = null): CarouselSlide => ({
  id: `id-${n}`,
  index: n - 1,
  role: n === 1 ? "hook" : n === count ? "cta" : "body",
  headline: `Head ${n}`,
  body: n === 1 ? "" : `Body ${n}`,
  visual: "bold type",
  imagePrompt: "",
  imageUrl,
  status: imageUrl ? "ready" : "draft",
});

/** A saved carousel of `count` slides; the ones in `painted` already have an image. */
async function seed(count = 6, painted: number[] = []): Promise<CarouselDoc> {
  const doc = await createCarousel({
    property: KELMIO,
    title: `Paid once ${++made}`,
    presetId: "",
    ratio: "4:5",
    quality: "medium",
    source: { kind: "topic", topic: "tents" },
    brand: { source: "none", colors: [] },
    credit: { handle: "", website: "", showOnAll: true },
    slides: Array.from({ length: count }, (_, i) => slide(i + 1, count, painted.includes(i + 1) ? `/api/carousels/img?name=old-${i + 1}.png` : null)),
  });
  assert.ok(doc);
  return doc;
}

const read = async (id: string): Promise<CarouselDoc> => {
  const doc = await getCarousel(id);
  assert.ok(doc);
  return doc;
};

/** A change saved by another window (or AI chat's carousel_edit), on the newest copy. */
async function elsewhere(id: string, change: (slides: CarouselSlide[]) => CarouselSlide[]): Promise<CarouselDoc> {
  const doc = await read(id);
  const saved = await updateCarousel(id, { slides: change(doc.slides).map((s, index) => ({ ...s, index })) }, { ifUpdatedAt: doc.updatedAt });
  assert.ok(saved);
  return saved;
}
const write = (id: string, slideId: string, text: Partial<CarouselSlide>) => elsewhere(id, (slides) => slides.map((s) => (s.id === slideId ? { ...s, ...text } : s)));

/** The Carousels page painting one slide, through its real route. "Generate missing" sends onlyIfMissing. */
async function page(id: string, slideId: string, opts: { missing?: boolean } = {}): Promise<{ status: number; json: { url?: string; already?: boolean; error?: string; message?: string } }> {
  const origin = "http://127.0.0.1:7171";
  const res = await imageRoute.POST(
    new NextRequest(`${origin}/api/carousels/image`, {
      method: "POST",
      headers: { host: "127.0.0.1:7171", "content-type": "application/json", origin, "sec-fetch-site": "same-origin" },
      // After the user's yes to the price the page showed: this carousel's model and quality (lib/carousels/price).
      body: JSON.stringify({ id, slideIndex: 0, slideId, approved: { model: "gpt-image-2", quality: "medium" }, ...(opts.missing === false ? {} : { onlyIfMissing: true }) }),
    }),
  );
  return { status: res.status, json: await res.json() };
}

const imagesOf = (doc: CarouselDoc) => new Map(doc.slides.map((s) => [s.id, s.imageUrl]));

/* ───────────────────────────── a run that shows cards ───────────────────────────── */

type Card = Omit<RunChoice, "id" | "tool">;
type Answer = Record<string, string> | ((card: Card) => Record<string, string> | null | Promise<Record<string, string> | null>);

/** Approval cards are answered from `answers` in turn (none left: Approve). `waiting` runs while a spend card is open. */
function cards(answers: Answer[] = [], waiting?: () => Promise<unknown>) {
  const queue = [...answers];
  const log = { approvals: [] as Card[], confirms: [] as Omit<RunConfirm, "id" | "tool">[], artifacts: [] as unknown[] };
  const report = {
    status() {},
    artifact(a: Omit<RunArtifact, "id"> & { id?: string }) {
      log.artifacts.push(a);
    },
    async confirm(c: Omit<RunConfirm, "id" | "tool">) {
      log.confirms.push(c);
      if (c.spend === "image") await waiting?.();
      return true;
    },
    async choose(c: Card) {
      const defaults = Object.fromEntries(c.fields.map((f) => [f.key, f.default]));
      if (!c.preview) return defaults;
      log.approvals.push(c);
      const next = queue.shift();
      const answer = typeof next === "function" ? await next(c) : next;
      if (answer === null) return null;
      return { ...defaults, decision: "approve", ...(answer ?? {}) };
    },
  };
  return { report, log };
}

/* ───────────────────────────── create_carousel ───────────────────────────── */

/** create_carousel, with a script job that has already saved a six-slide carousel. */
async function create(answers: Answer[] = [], over: Parameters<typeof setToolServiceOverrides>[0] = {}) {
  const doc = await seed(6);
  const pdf: string[] = [];
  const services: Parameters<typeof setToolServiceOverrides>[0] = {
    aiConfigured: async () => true,
    listCarouselTemplates: async () => [],
    pollMs: 1,
    sleep: async () => {},
    startCarouselJob: () => "c0ffee00-0000-4000-8000-0000000000bb",
    getCarouselJob: () => ({ id: "x", status: "done", phase: "Ready", done: 3, total: 3, startedAt: 0, doc }) as never,
    exportCarouselPdf: async (id) => {
      pdf.push(String(id));
      return { ok: true, libraryId: "l", librarySeq: 1, title: "PDF", fileName: "x.pdf", pages: 6, bytes: 10, downloadHref: "/d", viewHref: "/v", skipped: [], reused: false };
    },
    ...over,
  };
  setToolServiceOverrides(services);
  const { report, log } = cards(answers);
  return {
    doc,
    log,
    pdf,
    services,
    run: async (signal?: AbortSignal) => {
      const res = await runTool("create_carousel", { topic: "tents" }, ctxFor({ report, ...(signal ? { signal } : {}) }));
      assertWithinBudget(res);
      const raw = (res.raw ?? {}) as { painted?: number; existing?: number };
      return { res, headline: res.summary.headline, note: res.summary.note ?? "", painted: raw.painted, existing: raw.existing, saved: await getCarousel(doc.id) };
    },
  };
}

suite("create_carousel and the Carousels page, at the same time", () => {
  it("paints as before when nobody else is: every slide once, in order, then the PDF", async () => {
    const c = await create();
    const out = await c.run();
    assert.deepEqual(paid, ["Head 1", "Head 2", "Head 3", "Head 4", "Head 5", "Head 6"]);
    assert.deepEqual([out.painted, out.existing, c.pdf], [6, 0, [c.doc.id]]);
    assert.match(out.headline, /6 slides, 6 of 6 painted$/);
    assert.match(out.note, /Every slide is painted/);
    assert.match(c.log.approvals[0].detail ?? "", /^Approving paints 6 images with your image model at medium quality, one per slide\. Edit the text in place, or ask for changes\.$/);
  });

  it("doesn't pay again for a slide the page painted while it was on another one", async () => {
    const c = await create();
    onCall = async (headline) => {
      if (headline === "Head 2") assert.equal((await page(c.doc.id, "id-4")).status, 200);
    };
    const out = await c.run();
    assert.deepEqual([...paid].sort(), ["Head 1", "Head 2", "Head 3", "Head 4", "Head 5", "Head 6"], "one paid image for each slide");
    assert.deepEqual([out.painted, out.existing, c.pdf.length], [5, 1, 1]);
    assert.match(out.headline, /5 painted, 1 already had an image$/);
    assert.match(out.note, /Every slide is painted.*1 slide already had an image \(made elsewhere meanwhile, such as on its page\), so nothing more was painted or charged for it/s);
  });

  it("or while its card was open", async () => {
    const c = await create([
      async () => {
        await page(c.doc.id, "id-1");
        await page(c.doc.id, "id-4");
        return {};
      },
    ]);
    const out = await c.run();
    assert.equal(c.log.approvals.length, 1, "new images don't change what was approved");
    assert.equal(paid.length, 6);
    assert.deepEqual([out.painted, out.existing], [4, 2]);
    assert.match(out.headline, /4 painted, 2 already had images$/);
  });

  it("pays nothing when every image is already there, and still makes the PDF", async () => {
    const c = await create([
      async () => {
        for (let n = 1; n <= 6; n += 1) await page(c.doc.id, `id-${n}`);
        paid.length = 0;
        return {};
      },
    ]);
    const out = await c.run();
    assert.deepEqual(paid, []);
    assert.deepEqual([out.painted, out.existing, c.pdf], [0, 6, [c.doc.id]]);
    assert.match(out.headline, /0 painted, 6 already had images$/);
    assert.match(out.note, /Every slide is painted/);
  });

  /** The page starts painting a slide. AI chat gets there while it's still being made. */
  async function pagePaints(c: Awaited<ReturnType<typeof create>>, slideId: string, headline: string) {
    let finish!: () => void;
    const held = new Promise<void>((go) => (finish = go));
    let reached!: () => void;
    const waiting = new Promise<void>((go) => (reached = go));
    onCall = async (h) => {
      if (h === headline) await held;
    };
    const run = page(c.doc.id, slideId);
    while (!paid.length) await new Promise((go) => setImmediate(go));
    setToolServiceOverrides({
      ...c.services,
      renderCarouselSlide: async (...args) => {
        try {
          return await renderCarouselSlide(...args);
        } catch (err) {
          if ((err as { code?: string }).code === "already_generating") reached();
          throw err;
        }
      },
    });
    return { run, finish, waiting };
  }

  it("waits for a slide that's being painted on the page, and paints the rest in its style", async () => {
    const c = await create();
    const onPage = await pagePaints(c, "id-1", "Head 1");
    const running = c.run();
    await onPage.waiting;
    assert.deepEqual(paid, ["Head 1"], "nothing else has been paid for");
    onPage.finish();
    const out = await running;
    await onPage.run;
    assert.deepEqual(paid, ["Head 1", "Head 2", "Head 3", "Head 4", "Head 5", "Head 6"], "each slide once");
    assert.deepEqual(references, [0, 1, 1, 1, 1, 1], "each one had the slide before it to copy");
    assert.deepEqual([out.painted, out.existing, c.pdf.length], [5, 1, 1]);
    assert.match(out.note, /Every slide is painted/);
  });

  it("if it isn't done in time, it stops there and says so, and pays for no slide without its style", async () => {
    const c = await create();
    SLIDE_WAIT.ms = 5;
    const onPage = await pagePaints(c, "id-3", "Head 3");
    const out = await c.run();
    assert.deepEqual(paid, ["Head 3", "Head 1", "Head 2"]);
    assert.deepEqual([out.painted, out.existing, c.pdf.length], [2, 0, 0]);
    assert.match(out.note, new RegExp(`Slide 3 is already being painted elsewhere, such as on its page\\. This waited for it, but it was not done, so it was not started or charged again\\. Painting stopped there because each slide copies the style of the one before, and the LinkedIn PDF was not made\\..*carousel_repaint {seq: ${c.doc.seq}, slides: "unpainted"}`));
    assert.ok(!out.note.includes("Every slide is painted"));
    onPage.finish();
    await onPage.run;
    assert.equal(paid.length, 3);
  });

  it("Stop ends the wait, and nothing more is paid", async () => {
    const c = await create();
    const stop = new AbortController();
    const onPage = await pagePaints(c, "id-1", "Head 1");
    const running = c.run(stop.signal);
    await onPage.waiting;
    stop.abort();
    await running;
    assert.deepEqual(paid, ["Head 1"]);
    onPage.finish();
    await onPage.run;
    assert.equal(paid.length, 1);
  });

  it("paints it after the wait if the page was refused before any work: it was approved, and nobody has paid for it", async () => {
    const c = await create();
    const onPage = await pagePaints(c, "id-1", "Head 1");
    const running = c.run();
    await onPage.waiting;
    refusedOnce = Response.json({ error: { message: "too many requests" } }, { status: 429 });
    onPage.finish();
    const out = await running;
    assert.equal((await onPage.run).status, 502);
    assert.deepEqual(paid, ["Head 1", "Head 1", "Head 2", "Head 3", "Head 4", "Head 5", "Head 6"]);
    assert.deepEqual([out.painted, out.existing], [6, 0]);
  });

  it("stops when an image may have been charged for, says exactly that, and never tries it again", async () => {
    const c = await create();
    refuse = (headline) => (headline === "Head 3" ? new DOMException("The operation was aborted due to timeout", "TimeoutError") : null);
    const out = await c.run();
    assert.deepEqual(paid, ["Head 1", "Head 2", "Head 3"], "and nothing after it, which would copy its style");
    assert.deepEqual([out.painted, c.pdf.length], [2, 0]);
    assert.match(out.note, /Painting stopped at slide 3,.*RanknestAI can't tell whether the provider charged for it, so it won't try again by itself\. If you try again, you could be charged twice\. Tell the user exactly that\. Do not paint it again/s);

    refuse = null;
    const again = await page(c.doc.id, "id-3");
    assert.deepEqual([again.status, again.json.error, paid.length], [409, "maybe_charged", 3], "nor does the page without a yes");
  });

  it("the same when the page's try may have been charged for while chat waited", async () => {
    const c = await create();
    const onPage = await pagePaints(c, "id-1", "Head 1");
    const running = c.run();
    await onPage.waiting;
    refusedOnce = Response.json({ error: { message: "broken" } }, { status: 500 });
    onPage.finish();
    const out = await running;
    assert.equal((await onPage.run).json.error, "maybe_charged");
    assert.deepEqual([paid, out.painted], [["Head 1"], 0]);
    assert.match(out.note, /Painting stopped at slide 1,.*can't tell whether the provider charged for it/s);
  });

  it("stops when an image couldn't be saved, counts it as paid for, and it's still there after a restart", async () => {
    const c = await create();
    const { pg } = await import("../../../db/pg");
    const db = (await pg()) as unknown as { query: (sql: string, params?: unknown[]) => Promise<unknown> };
    const real = db.query;
    onCall = (headline) => {
      if (headline === "Head 2") db.query = (sql, params) => (/^\s*UPDATE carousels/.test(sql) ? Promise.reject(new Error("the database is busy")) : real(sql, params));
    };
    const out = await c.run().finally(() => (db.query = real));
    assert.deepEqual([paid, out.painted, c.pdf.length], [["Head 1", "Head 2"], 2, 0]);
    assert.match(out.note, /Painting stopped at slide 2,.*It's been kept: try again, and you won't pay for it again/s);
    forgetPaidMemory();
    const saved = await page(c.doc.id, "id-2");
    assert.deepEqual([saved.status, saved.json.already, paid.length], [200, true, 2]);
  });
});

suite("create_carousel never keeps an image with old text", () => {
  /** The user changes slide 4 in the card, after the page has painted it. */
  const rewriteFour = (c: { doc: CarouselDoc }) => async (card: Card) => {
    assert.equal((await page(c.doc.id, "id-4")).status, 200);
    return { edited: card.preview!.markdown.replace("**Head 4**", "**New four**") };
  };

  it("but text that's changed and changed back keeps its image, and the card and the run pay nothing for it", async () => {
    let url: string | undefined;
    const c = await create([
      async (card) => {
        url = (await page(c.doc.id, "id-4")).json.url;
        // The extra section is why the card is shown again.
        return { edited: `${card.preview!.markdown.replace("**Head 4**", "**New four**")}\n\n## Slide 9\n\n**Extra**` };
      },
      (card) => ({ edited: `${card.preview!.markdown.replace("**New four**", "**Head 4**")}\n\n## Slide 9\n\n**Extra**` }),
    ]);
    const out = await c.run();
    assert.match(c.log.approvals[1].detail ?? "", /Approving paints 6 images/, "while its text was different");
    assert.match(c.log.approvals[2].detail ?? "", /Approving paints 5 images .*1 slide already has theirs/);
    assert.deepEqual(paid, ["Head 4", "Head 1", "Head 2", "Head 3", "Head 5", "Head 6"]);
    assert.deepEqual([out.painted, out.existing, out.saved!.slides[3].imageUrl], [5, 1, url]);
    assert.match(out.note, /Every slide is painted/);
  });

  it("the same for an image from before its text was recorded", async () => {
    const c = await create([
      async (card) => {
        await write(c.doc.id, "id-4", { imageUrl: "/api/carousels/img?name=older.png", status: "ready" });
        return { edited: `${card.preview!.markdown.replace("**Head 4**", "**New four**")}\n\n## Slide 9\n\n**Extra**` };
      },
      (card) => ({ edited: card.preview!.markdown.replace("**New four**", "**Head 4**") }),
    ]);
    const out = await c.run();
    assert.ok(!paid.includes("Head 4") && !paid.includes("New four"));
    assert.deepEqual([out.painted, out.existing, out.saved!.slides[3].imageUrl], [5, 1, "/api/carousels/img?name=older.png"]);
  });

  it("paints a slide again when its text changed in the card after it was painted", async () => {
    const c = await create([(card) => rewriteFour(c)(card)]);
    const out = await c.run();
    assert.match(out.note, /Slide 4 already had an image, made before its text changed here, so it was painted \(and charged\) again with the new text\./);
    assert.deepEqual(paid, ["Head 4", "Head 1", "Head 2", "Head 3", "New four", "Head 5", "Head 6"]);
    assert.deepEqual([out.painted, out.existing], [6, 0]);
    const four = out.saved!.slides[3];
    assert.deepEqual([four.headline, /New four/.test(four.imagePrompt)], ["New four", true]);
    assert.match(out.note, /Every slide is painted/);
  });

  it("but not when the page has already painted the new text", async () => {
    const c = await create([(card) => rewriteFour(c)(card)]);
    onCall = async (headline) => {
      if (headline === "Head 1") await page(c.doc.id, "id-4", { missing: false });
    };
    const out = await c.run();
    assert.deepEqual(paid, ["Head 4", "Head 1", "New four", "Head 2", "Head 3", "Head 5", "Head 6"]);
    assert.deepEqual([out.painted, out.existing], [5, 1]);
    assert.match(out.note, /Every slide is painted/);
  });

  it("the same when AI rewrites it", async () => {
    const c = await create(
      [
        async () => {
          await page(c.doc.id, "id-4");
          return { decision: "revise", notes: "Sharper" };
        },
      ],
      { reviseCarouselSlides: async (input) => input.slides.map((s, i) => ({ headline: i === 3 ? "Sharper four" : s.headline, body: s.body, visual: s.visual })) },
    );
    const out = await c.run();
    assert.match(c.log.approvals[1].detail ?? "", /^Approving paints 6 images/, "it needs painting again, and the card counts it");
    assert.deepEqual(paid, ["Head 4", "Head 1", "Head 2", "Head 3", "Sharper four", "Head 5", "Head 6"]);
    assert.deepEqual([out.painted, out.existing], [6, 0]);
  });

  it("keeps the image and its prompt when the text of another slide changes", async () => {
    let url: string | undefined;
    const c = await create([
      async (card) => {
        url = (await page(c.doc.id, "id-4")).json.url;
        await write(c.doc.id, "id-4", { imagePrompt: "the user's own prompt" });
        return { edited: card.preview!.markdown.replace("**Head 2**", "**New two**") };
      },
    ]);
    const out = await c.run();
    assert.deepEqual([out.painted, out.existing], [5, 1]);
    assert.deepEqual([out.saved!.slides[3].imageUrl, out.saved!.slides[3].imagePrompt], [url, "the user's own prompt"]);
    assert.equal(out.saved!.slides[1].headline, "New two");
  });

  it("paints the newest text when a slide changes while others are painted, and says when one changed too late", async () => {
    const c = await create();
    onCall = async (headline) => {
      if (headline === "Head 1") await write(c.doc.id, "id-3", { headline: "Newer three" });
      if (headline === "Head 5") await write(c.doc.id, "id-5", { headline: "Too late" });
    };
    const out = await c.run();
    assert.deepEqual(paid, ["Head 1", "Head 2", "Newer three", "Head 4", "Head 5", "Head 6"]);
    assert.equal(out.saved!.slides[4].headline, "Too late", "the edit is kept");
    assert.match(out.note, new RegExp(`the image on slide 5 was made from other text than the slide has now\\. No new one was made; carousel_repaint {seq: ${c.doc.seq}, slides: "5"} replaces it \\(asked first\\)`));
    assert.deepEqual(out.saved!.slides.map(isOutdated), [false, false, false, false, true, false]);
    assert.ok(!out.note.includes("Every slide is painted"));
  });
});

suite("create_carousel: an approval only covers the slides it showed", () => {
  const changes: [string, (id: string) => Promise<unknown>][] = [
    ["its text", (id) => write(id, "id-3", { headline: "Changed three" })],
    ["its picture idea, which isn't on the card but is painted", (id) => write(id, "id-3", { visual: "a huge red three" })],
    ["its order", (id) => elsewhere(id, ([a, b, c, ...rest]) => [a, c, b, ...rest])],
    ["its slides: one more", (id) => elsewhere(id, ([a, ...rest]) => [a, { ...slide(9, 99), id: "new" }, ...rest])],
    ["its slides: one fewer", (id) => elsewhere(id, (slides) => slides.filter((s) => s.id !== "id-3"))],
  ];
  for (const [what, change] of changes) {
    it(`a carousel that changed ${what}: nothing is paid until it has been shown again`, async () => {
      let paidAtSecondCard = -1;
      const c = await create([
        async () => {
          await change(c.doc.id);
          return {};
        },
        () => {
          paidAtSecondCard = paid.length;
          return {};
        },
      ]);
      const out = await c.run();
      assert.equal(paidAtSecondCard, 0);
      assert.equal(c.log.approvals.length, 2);
      assert.match(c.log.approvals[1].detail ?? "", /^Nothing was painted, because the slides were changed somewhere else while this card was open\. These are the slides as they are now/);
      const now = out.saved!;
      for (const s of now.slides) assert.ok(c.log.approvals[1].preview!.markdown.includes(`**${s.headline}**`), `the card shows “${s.headline}”`);
      assert.deepEqual(paid, now.slides.map((s) => s.headline), "what the second card showed");
      assert.equal(out.painted, now.slides.length);
    });
  }

  it("an edit made in a card that's out of date isn't saved, and the card is shown again", async () => {
    const c = await create([
      async (card) => {
        await write(c.doc.id, "id-3", { body: "Someone else's words" });
        return { edited: card.preview!.markdown.replace("**Head 2**", "**Typed over an old copy**") };
      },
      () => null,
    ]);
    const out = await c.run();
    assert.match(c.log.approvals[1].detail ?? "", /^Your edit wasn't saved and nothing was painted/);
    assert.match(c.log.approvals[1].preview!.markdown, /Someone else's words/);
    assert.deepEqual([out.saved!.slides[1].headline, out.saved!.slides[2].body], ["Head 2", "Someone else's words"]);
    assert.deepEqual(paid, [], "the second card was cancelled");
  });

  it("and neither is a rewrite of slides that changed while it was being written", async () => {
    const c = await create([{ decision: "revise", notes: "Sharper" }, () => null], {
      reviseCarouselSlides: async (input) => {
        await write(c.doc.id, "id-2", { headline: "Changed meanwhile" });
        return input.slides.map(() => ({ headline: "Rewritten", body: "", visual: "" }));
      },
    });
    const out = await c.run();
    assert.match(c.log.approvals[1].detail ?? "", /^The rewrite wasn't saved/);
    assert.deepEqual(out.saved!.slides.map((s) => s.headline), ["Head 1", "Changed meanwhile", "Head 3", "Head 4", "Head 5", "Head 6"]);
    assert.deepEqual(paid, []);
  });

  it("an edit is saved over a newer copy that still says the same, and new images are kept", async () => {
    let url: string | undefined;
    const c = await create([
      async (card) => {
        url = (await page(c.doc.id, "id-5")).json.url;
        await updateCarousel(c.doc.id, { title: "A new title" });
        return { edited: card.preview!.markdown.replace("**Head 2**", "**Edited two**") };
      },
    ]);
    const out = await c.run();
    assert.equal(c.log.approvals.length, 1);
    assert.deepEqual([out.saved!.title, out.saved!.slides[1].headline, out.saved!.slides[4].imageUrl], ["A new title", "Edited two", url]);
    assert.deepEqual([out.painted, out.existing], [5, 1]);
  });

  it("stops asking when the slides keep changing, and pays nothing", async () => {
    let n = 0;
    const change: Answer = async () => {
      n += 1;
      await write(c.doc.id, "id-2", { headline: `Change ${n}` });
      return {};
    };
    const c = await create(Array.from({ length: 12 }, () => change));
    const out = await c.run();
    assert.equal(c.log.approvals.length, MAX_CHANGED_CARDS + 1);
    assert.deepEqual([paid.length, out.painted, c.pdf.length], [0, 0, 0]);
    assert.match(out.headline, /the slides kept changing while they were shown for approval$/);
    assert.match(out.note, /no image credits were used: the slides were changed somewhere else each time/);
  });

  it("finds text that changed while its image was made even when the new text has the old one in it", async () => {
    const c = await create();
    onCall = async (headline) => {
      if (headline === "Head 2") await write(c.doc.id, "id-2", { headline: "Head" });
      if (headline === "Head 4") await write(c.doc.id, "id-4", { headline: "Head 4, and more" });
    };
    const out = await c.run();
    assert.equal(paid.length, 6);
    assert.match(out.note, /the image on slide 2, 4 was made from other text than the slide has now/);
  });

  it("a slide whose text and image were both changed elsewhere isn't paid for again, and the user is told its image is out of date", async () => {
    const c = await create([
      async () => {
        await page(c.doc.id, "id-4");
        await write(c.doc.id, "id-4", { headline: "Four, changed" });
        return {};
      },
    ]);
    const out = await c.run();
    assert.equal(c.log.approvals.length, 2);
    assert.match(c.log.approvals[1].detail ?? "", /Approving paints 5 images .*one for each slide that needs one \(1 slide already has theirs\)/);
    assert.equal(paid.length, 6);
    assert.deepEqual([out.painted, out.existing], [5, 1]);
    assert.match(out.note, /the image on slide 4 was made from other text than the slide has now/);
    assert.ok(!out.note.includes("Every slide is painted"));
  });

  it("if nobody recorded what its image was made from, the user is asked to check it", async () => {
    const c = await create([
      async () => {
        await write(c.doc.id, "id-4", { headline: "Four, changed", imageUrl: "/api/carousels/img?name=older.png", status: "ready" });
        return {};
      },
    ]);
    const out = await c.run();
    assert.deepEqual([paid.length, out.painted, out.existing], [5, 5, 1]);
    assert.match(out.note, /check slide 4: the text and the image were both changed somewhere else/);
  });

  it("but one whose text changed elsewhere under an image we'd already seen is painted again", async () => {
    const c = await create([
      async (card) => {
        await page(c.doc.id, "id-4");
        return { edited: card.preview!.markdown.replace("**Head 2**", "**New two**\n\n## Slide 9\n\n**Extra**") };
      },
      async () => {
        await write(c.doc.id, "id-4", { headline: "Four, changed" });
        return {};
      },
    ]);
    const out = await c.run();
    assert.equal(paid.filter((h) => h === "Head 4").length, 1);
    assert.equal(paid.filter((h) => h === "Four, changed").length, 1, "its image had the old text");
    assert.ok(!out.note.includes("check slide 4"));
  });

  it("a carousel deleted while its card was open: nothing is paid", async () => {
    const c = await create([
      async () => {
        await deleteCarousel(c.doc.id);
        return {};
      },
    ]);
    const out = await c.run();
    assert.match(out.headline, /could not be read again, so nothing was painted/);
    assert.deepEqual(paid, []);
  });
});

suite("create_carousel paints each slide by its id", () => {
  it("when slides move while they're being painted", async () => {
    const c = await create();
    onCall = async (headline) => {
      if (headline === "Head 2") await elsewhere(c.doc.id, ([a, b, d, e, f, g]) => [a, e, d, b, f, g]);
    };
    const out = await c.run();
    assert.equal(paid.length, 6);
    assert.equal(new Set(paid).size, 6, "each one once");
    assert.deepEqual(out.saved!.slides.map((s) => s.id), ["id-1", "id-4", "id-3", "id-2", "id-5", "id-6"]);
    for (const s of out.saved!.slides) assert.ok(s.imagePrompt.includes(`HEADLINE: "${s.headline}"`), `${s.headline} has its own image`);
  });

  it("even when one moves between its check and the painter's", async () => {
    let moved = false;
    const c = await create([], {
      renderCarouselSlide: async (...args) => {
        if (!moved) {
          moved = true;
          await elsewhere(c.doc.id, ([a, ...rest]) => [...rest.slice(0, 1), a, ...rest.slice(1)]);
        }
        return renderCarouselSlide(...args);
      },
    });
    const out = await c.run();
    assert.deepEqual(paid, ["Head 1", "Head 2", "Head 3", "Head 4", "Head 5", "Head 6"]);
    assert.deepEqual([out.painted, out.existing], [6, 0]);
  });

  it("counts an image that was paid for but whose slide was removed, and pays for no slide that's gone", async () => {
    const c = await create();
    onCall = async (headline) => {
      if (headline === "Head 2") await elsewhere(c.doc.id, (slides) => slides.filter((s) => s.id !== "id-2" && s.id !== "id-5"));
    };
    const out = await c.run();
    assert.deepEqual(paid, ["Head 1", "Head 2", "Head 3", "Head 4", "Head 6"], "5 is never paid for");
    assert.equal(out.painted, 5, "all five paid images");
    assert.match(out.note, /slide 2: The image was made, but its slide was removed in the meantime/);
    assert.match(out.note, /nothing was made or paid for/);
    assert.deepEqual(out.saved!.slides.map((s) => [s.id, !!s.imageUrl]), [
      ["id-1", true],
      ["id-3", true],
      ["id-4", true],
      ["id-6", true],
    ]);
  });

  it("two refusals in a row still end it", async () => {
    const c = await create();
    refuse = (headline) => (headline === "Head 2" || headline === "Head 3" ? Response.json({ error: { message: "refused by the model" } }, { status: 429 }) : null);
    const out = await c.run();
    assert.deepEqual(paid, ["Head 1", "Head 2", "Head 3"]);
    assert.deepEqual([out.painted, out.existing], [1, 0]);
    assert.match(out.note, /slide 2: .*refused by the model; slide 3: .*refused by the model/);
  });
});

/* ───────────────────────────── carousel_repaint ───────────────────────────── */

async function repaint(doc: CarouselDoc, args: Record<string, unknown>, whileAsking?: () => Promise<unknown>, over: Parameters<typeof setToolServiceOverrides>[0] = {}) {
  const pdf: string[] = [];
  setToolServiceOverrides({
    ...over,
    listImageModels: async () => ({ models: [], openaiConfigured: true, openrouterConfigured: false, stale: false }),
    exportCarouselPdf: async (id) => {
      pdf.push(String(id));
      return { ok: true, libraryId: "l", librarySeq: 1, title: "PDF", fileName: "x.pdf", pages: 6, bytes: 10, downloadHref: "/d", viewHref: "/v", skipped: [], reused: false };
    },
  });
  const { report, log } = cards([], whileAsking);
  const res = await runTool("carousel_repaint", { seq: doc.seq, ...args }, ctxFor({ report }));
  assertWithinBudget(res);
  const raw = (res.raw ?? {}) as { painted?: number[]; existing?: number; skipped?: number; notAdded?: number };
  return { res, log, pdf, raw, headline: res.summary.headline, note: res.summary.note ?? "", saved: await getCarousel(doc.id) };
}

suite("carousel_repaint paints the slides that were approved, wherever they are", () => {
  it("when slides move while its card waits: the same slides, with the numbers they have now", async () => {
    const doc = await seed(6, [1, 2, 3, 4, 5, 6]);
    const was = imagesOf(doc);
    const out = await repaint(doc, { slides: "2, 5" }, () => elsewhere(doc.id, ([a, b, c, d, e, f]) => [a, d, b, e, c, f]));
    assert.match(out.log.confirms[0].detail ?? "", /Slides 2 and 5/, "the numbers they had when the card was shown");
    assert.deepEqual(paid, ["Head 2", "Head 5"]);
    assert.deepEqual(out.raw.painted, [3, 4]);
    assert.match(out.note, /Done: slides 3 and 4\./);
    for (const s of out.saved!.slides) assert.equal(s.imageUrl === was.get(s.id), s.id !== "id-2" && s.id !== "id-5", s.id);
  });

  it("doesn't paint a slide that was removed or says something else, and says why", async () => {
    const doc = await seed(6, [1, 2, 3, 4, 5, 6]);
    const out = await repaint(doc, { slides: "2, 3, 5", direction: "darker" }, async () => {
      await elsewhere(doc.id, (slides) => slides.filter((s) => s.id !== "id-2"));
      await write(doc.id, "id-3", { body: "Different words" });
    });
    assert.deepEqual(paid, ["Head 5"]);
    assert.match(prompts[0], /Extra direction from the user: darker/);
    assert.deepEqual([out.raw.painted, out.raw.skipped], [[4], 2]);
    assert.match(out.headline, /^Repainted 1 of 3 slides/);
    assert.match(out.note, /Not painted, and nothing paid: “Head 2” \(slide 2 when you were asked\) was removed; slide 2’s text was changed \(it was “Head 3”\)\./);
  });

  it("looks again before each image, because the ones before it take minutes", async () => {
    const doc = await seed(6, [1, 2, 3, 4, 5, 6]);
    onCall = async (headline) => {
      if (headline === "Head 2") {
        await write(doc.id, "id-4", { visual: "something else" });
        await elsewhere(doc.id, ([a, b, c, d, e, f]) => [a, c, b, d, e, f]);
      }
    };
    const out = await repaint(doc, { slides: "2-5" });
    assert.deepEqual(paid, ["Head 2", "Head 3", "Head 5"]);
    assert.deepEqual(out.raw.painted, [2, 3, 5]);
    assert.match(out.note, /slide 4’s text was changed/);
  });

  it("even when one moves between its check and the painter's", async () => {
    const doc = await seed(6, [1, 2, 3, 4, 5, 6]);
    const was = imagesOf(doc);
    const out = await repaint(doc, { slides: "2" }, undefined, {
      renderCarouselSlide: async (...args) => {
        await elsewhere(doc.id, ([a, b, c, ...rest]) => [a, c, b, ...rest]);
        return renderCarouselSlide(...args);
      },
    });
    assert.deepEqual([paid, out.raw.painted], [["Head 2"], [3]]);
    for (const s of out.saved!.slides) assert.equal(s.imageUrl === was.get(s.id), s.id !== "id-2", s.id);
  });

  it("pays nothing when none of them is what was approved", async () => {
    const doc = await seed(5, [1, 2, 3, 4, 5]);
    const out = await repaint(doc, { slides: "3" }, () => write(doc.id, "id-3", { headline: "All new" }));
    assert.deepEqual(paid, []);
    assert.match(out.headline, /^Nothing was painted: “.*” changed since the user was asked\.$/);
    assert.match(out.note, /slide 3’s text was changed \(it was “Head 3”\)/);
  });

  it("fills in a missing slide only if it's still missing, but paints one that had an image again", async () => {
    const doc = await seed(6, [2]);
    let repainted: string | undefined;
    const out = await repaint(doc, { slides: "2, 3, 4" }, async () => {
      await page(doc.id, "id-3");
      repainted = (await page(doc.id, "id-2", { missing: false })).json.url;
      paid.length = 0;
    });
    assert.deepEqual(paid, ["Head 2", "Head 4"], "3 got its image elsewhere; 2 was approved to be painted again");
    assert.deepEqual([out.raw.painted, out.raw.existing], [[2, 4], 1]);
    assert.notEqual(out.saved!.slides[1].imageUrl, repainted);
    assert.match(out.note, /Already given an image somewhere else, so not paid for again: slide 3\./);
  });

  it("makes the PDF, and pays nothing, when they all got their images elsewhere", async () => {
    const doc = await seed(5, [1, 2, 4, 5]);
    const out = await repaint(doc, { export_pdf: true }, async () => {
      await page(doc.id, "id-3");
      paid.length = 0;
    });
    assert.deepEqual([paid, out.raw.painted, out.raw.existing, out.pdf], [[], [], 1, [doc.id]]);
    assert.match(out.headline, /^Nothing to paint in carousel #\d+ .*: that slide already has an image$/);
    assert.match(out.note, /No image was paid for\./);
  });

  it("waits for a slide that's already being painted, then leaves it and the next one, which copies its style, and pays for neither", async () => {
    const doc = await seed(5, [1, 2, 3, 4, 5]);
    SLIDE_WAIT.ms = 5;
    let finish!: () => void;
    const held = new Promise<void>((go) => (finish = go));
    onCall = (_headline, nth) => (nth === 1 ? held : undefined);
    const first = page(doc.id, "id-2", { missing: false });
    while (!paid.length) await new Promise((go) => setImmediate(go));
    const out = await repaint(doc, { slides: "2, 3, 5" });
    assert.deepEqual(paid, ["Head 2", "Head 5"], "the page's image, and the one that copies a finished slide");
    assert.match(out.note, /not started or charged again: slide 2\..*slide 3 copies the style of slide 2, which is being painted elsewhere/s);
    finish();
    assert.equal((await first).status, 200);
  });

  /** The page starts painting slide 1. Once chat has been refused it, `then` runs and the page's image is finished. */
  async function pageHasIt(doc: CarouselDoc, then: () => Promise<unknown> = async () => {}) {
    let finish!: () => void;
    const held = new Promise<void>((go) => (finish = go));
    onCall = (_headline, nth) => (nth === 1 ? held : undefined);
    const run = page(doc.id, "id-1");
    while (!paid.length) await new Promise((go) => setImmediate(go));
    const over: Parameters<typeof setToolServiceOverrides>[0] = {
      renderCarouselSlide: async (...args) => {
        try {
          return await renderCarouselSlide(...args);
        } catch (err) {
          if ((err as { code?: string }).code === "already_generating") void then().then(finish);
          throw err;
        }
      },
    };
    return { run, over };
  }

  it("uses its image if it's done in time, pays nothing for it, and paints the next one in its style", async () => {
    const doc = await seed(3);
    const { run, over } = await pageHasIt(doc);
    const out = await repaint(doc, { slides: "1, 2" }, undefined, over);
    await run;
    assert.deepEqual([paid, references], [["Head 1", "Head 2"], [0, 1]]);
    assert.deepEqual([out.raw.painted, out.raw.existing], [[2], 1]);
  });

  it("checks the slide again after the wait, so text that changed meanwhile is never paid for", async () => {
    const doc = await seed(3);
    const { run, over } = await pageHasIt(doc, async () => {
      await write(doc.id, "id-1", { headline: "Not what was approved" });
      refusedOnce = Response.json({ error: { message: "too many requests" } }, { status: 429 });
    });
    const out = await repaint(doc, { slides: "1" }, undefined, over);
    assert.equal((await run).status, 502, "the page's try made nothing");
    assert.deepEqual(paid, ["Head 1"], "only the page's try");
    assert.match(out.note, /slide 1’s text was changed/);
  });

  it("doesn't pay for a second repaint of a slide that has just been repainted somewhere else", async () => {
    const doc = await seed(3, [1, 2, 3]);
    let finish!: () => void;
    const held = new Promise<void>((go) => (finish = go));
    onCall = (_headline, nth) => (nth === 1 ? held : undefined);
    const run = page(doc.id, "id-1", { missing: false });
    while (!paid.length) await new Promise((go) => setImmediate(go));
    const out = await repaint(doc, { slides: "1" }, undefined, {
      renderCarouselSlide: async (...args) => renderCarouselSlide(...args).finally(() => setImmediate(finish)),
    });
    await run;
    assert.deepEqual(paid, ["Head 1"]);
    assert.match(`${out.headline} ${out.note}`, /Nothing was painted or charged.*not started or charged again: slide 1\./s);
  });

  it("ends when an image may have been charged for, says exactly that, and pays for nothing after it", async () => {
    const doc = await seed(4);
    refuse = (headline) => (headline === "Head 2" ? Response.json({ error: { message: "broken" } }, { status: 500 }) : null);
    const out = await repaint(doc, { slides: "1-4" });
    assert.deepEqual([paid, out.pdf], [["Head 1", "Head 2"], []]);
    assert.match(out.note, /can't tell whether the provider charged for it.*It stopped there, because the next slide copies its style\. Tell the user exactly that\. Do not paint it again/s);
  });

  it("reports an image that was paid for but couldn't be added", async () => {
    const doc = await seed(5, [1, 2, 3, 4, 5]);
    onCall = async (headline) => {
      if (headline === "Head 3") await elsewhere(doc.id, (slides) => slides.filter((s) => s.id !== "id-3"));
    };
    const both = await repaint(doc, { slides: "2, 3" });
    assert.deepEqual([paid, both.raw.painted, both.raw.notAdded], [["Head 2", "Head 3"], [2], 1]);
    assert.match(both.note, /1 image more was made and paid for, but not added\./);

    const other = await seed(5, [1, 2, 3, 4, 5]);
    onCall = async () => {
      await elsewhere(other.id, (slides) => slides.filter((s) => s.id !== "id-3"));
    };
    const only = await repaint(other, { slides: "3" });
    assert.match(only.headline, /^1 image for “.*” was made and paid for, but not added to the carousel/);
  });
});

/* ───────────────────────────── carousel_edit ───────────────────────────── */

suite("carousel_edit saves only onto the carousel the user saw", () => {
  /** Edits slide 2 (and moves 3 to 4), running `between` just before each save. */
  async function edit(doc: CarouselDoc, between: (nth: number) => Promise<unknown>) {
    let saves = 0;
    setToolServiceOverrides({
      updateCarousel: async (...args) => {
        saves += 1;
        await between(saves);
        return updateCarousel(...args);
      },
    });
    const { report } = cards();
    const res = await runTool("carousel_edit", { seq: doc.seq, slides: [{ slide: 2, headline: "Edited two" }], move: [{ from: 3, to: 4 }] }, ctxFor({ report }));
    return { headline: res.summary.headline, saves, saved: await read(doc.id) };
  }

  it("keeps an image that's saved between its check and its save, on its own slide", async () => {
    const doc = await seed(6, [2]);
    let url: string | undefined;
    const out = await edit(doc, async (nth) => {
      if (nth === 1) url = (await page(doc.id, "id-3")).json.url;
    });
    assert.match(out.headline, /^Saved the changes/);
    assert.equal(out.saves, 2);
    assert.deepEqual(out.saved.slides.map((s) => s.id), ["id-1", "id-2", "id-4", "id-3", "id-5", "id-6"]);
    assert.deepEqual([out.saved.slides[1].headline, out.saved.slides[3].imageUrl], ["Edited two", url]);
  });

  it("saves nothing when the text changed between its check and its save", async () => {
    const doc = await seed();
    const out = await edit(doc, async (nth) => {
      if (nth === 1) await write(doc.id, "id-5", { body: "Someone else's" });
    });
    assert.match(out.headline, /changed while the card was open\.$/);
    assert.equal(out.saves, 1);
    assert.deepEqual(out.saved.slides.map((s) => s.headline), ["Head 1", "Head 2", "Head 3", "Head 4", "Head 5", "Head 6"]);
    assert.equal(out.saved.slides[4].body, "Someone else's");
  });

  it("checks again only once", async () => {
    const doc = await seed();
    const out = await edit(doc, async (nth) => {
      await updateCarousel(doc.id, { title: `Title ${nth}` });
    });
    assert.match(out.headline, /changed while the card was open\.$/);
    assert.equal(out.saves, 2);
    assert.equal(out.saved.slides[1].headline, "Head 2");
  });

  it("can move a slide while the page paints it, and each image still goes on its own slide", async () => {
    const doc = await seed();
    setToolServiceOverrides({});
    const said: string[] = [];
    onCall = async (headline) => {
      if (headline !== "Head 2") return;
      const { report } = cards();
      said.push((await runTool("carousel_edit", { seq: doc.seq, move: [{ from: 2, to: 5 }] }, ctxFor({ report }))).summary.headline);
    };
    const urls = new Map<string, string | undefined>();
    for (const s of doc.slides) urls.set(s.id, (await page(doc.id, s.id)).json.url);
    const saved = await read(doc.id);
    assert.match(said[0], /^Saved the changes/);
    assert.deepEqual(saved.slides.map((s) => s.id), ["id-1", "id-3", "id-4", "id-5", "id-2", "id-6"]);
    for (const s of saved.slides) assert.deepEqual([s.imageUrl, s.imagePrompt.includes(`HEADLINE: "${s.headline}"`)], [urls.get(s.id), true], s.headline);
    assert.equal(paid.length, 6);
  });

  it("says the database is unavailable only when it is", async () => {
    const doc = await seed();
    const out = await edit(doc, async () => {
      throw new Error("the disk is full");
    });
    assert.match(out.headline, /could not be saved \(the database is unavailable\)\.$/);
    assert.equal(out.saves, 1);
  });
});
