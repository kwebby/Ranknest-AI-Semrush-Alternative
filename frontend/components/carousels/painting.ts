import type { WaitingImage } from "@/lib/ai/paid-images";
import { ENDS_RUN } from "@/lib/carousels/ends-run";
import type { EditorDoc, EditorSlide } from "@/lib/carousels/useCarousels";
import { refusalText } from "./refusal";

/**
 * The images this window is making, by carousel.
 *
 * This is kept outside the editor. Switching tabs or pressing New closes the editor, but an image that
 * has been started still finishes, and so does a run of several. When the editor opens again, it shows
 * the same progress and the same Stop, and it can't start a second run.
 *
 * The server is what makes sure nobody pays twice (lib/carousels/render). This keeps what's on screen
 * right:
 *  - every result belongs to one carousel and one slide, by id, whatever is open by then;
 *  - filling in what's missing says so (`onlyIfMissing`), and the server answers with an image the
 *    slide already has;
 *  - a slide that's being painted somewhere else isn't an error. It's shown as being painted, and the
 *    page checks now and then until it's done. A run waits for it, because the next slide copies its
 *    style. If it still isn't done, the run stops there and says so;
 *  - paying again after a request that may have been charged for needs a yes, for that one slide
 *    (`question`). A run never asks: it stops there and says so;
 *  - a paid image that couldn't be saved is shown, and saving it is free (`waiting`);
 *  - when no answer comes back, the image may still be on its way, so nothing is called a failure until
 *    the server has been asked.
 */

type SlideNow = Pick<EditorSlide, "id" | "imageUrl" | "status">;

export interface Painting {
  /** "Generate all images" or "Generate missing" is running. */
  readonly all: boolean;
  /** Stop was pressed. The image being made still finishes, and no other one starts. */
  readonly stopping: boolean;
  /** The slide this window is painting, by its id. */
  readonly slide: string | null;
  /** Slides that another window or AI chat is painting. */
  readonly elsewhere: readonly string[];
  /** Why a slide's last image wasn't made, by its id. */
  readonly errors: Readonly<Record<string, string>>;
  /** What went wrong that isn't shown on a slide, such as an image whose slide was removed, or why a run stopped. */
  readonly notes: readonly string[];
  /** Something to know that isn't a problem. */
  readonly info: string | null;
  /** What has to be answered before this slide is paid for again. Nothing has been started. */
  readonly question: Question | null;
  /** What's waiting for someone: paid images that aren't saved, and requests that may have been charged for. */
  readonly waiting: readonly WaitingImage[];
}

export interface Question {
  slideId: string;
  /** Sent back as the yes. */
  token: string;
  /** It's certain that this is another charge. Otherwise, it could be. */
  certain: boolean;
  message: string;
  prompt?: string;
  /** The price the user said yes to for this image. A yes to this question sends it again. */
  approved?: Approved;
}

/** The yes to a price question: the image model and quality it was asked with (lib/carousels/price). */
export interface Approved {
  model: string;
  quality: string;
}

export const NOT_PAINTING: Painting = {
  all: false,
  stopping: false,
  slide: null,
  elsewhere: [],
  errors: {},
  notes: [],
  info: null,
  question: null,
  waiting: [],
};

/** What an open editor does for its carousel. */
export interface PaintEditor {
  /** The slides on screen, or null when it's showing something else. */
  slides: () => readonly SlideNow[] | null;
  /** Saves what has been typed. */
  save: () => Promise<unknown>;
  change: (slideId: string, patch: Partial<EditorSlide>) => void;
  /** The carousel as it's saved now. */
  merge: (doc: EditorDoc) => void;
}

interface Entry {
  id: string;
  now: Painting;
  /** The slides as last seen, for when no editor is open. */
  slides: readonly SlideNow[];
  /** The slide this window is waiting for an answer about. Until it comes, the server's lock is ours. */
  asking: string | null;
  editors: Set<PaintEditor>;
  listeners: Set<() => void>;
  watching: boolean;
  /** Slides painted somewhere else that took too long to wait for. */
  late: Set<string>;
}

// On globalThis, so that reloading this file during development doesn't lose track of a run.
const g = globalThis as typeof globalThis & { __ranknestPainting?: { entries: Map<string, Entry>; landed: number } };
const store = (g.__ranknestPainting ??= { entries: new Map(), landed: 0 });

/** How often the page asks about a slide that's being painted somewhere else. */
const CHECK_MS = 3_000;
/** Seven minutes, which is longer than any image can take (lib/ai/image and image-openrouter). */
export const MAX_CHECKS = 140;
/** Tests replace this, so they don't have to wait. */
export const clock = { wait: (ms: number): Promise<void> => new Promise((go) => setTimeout(go, ms)) };

function entryOf(id: string): Entry {
  let e = store.entries.get(id);
  if (!e) store.entries.set(id, (e = { id, now: NOT_PAINTING, slides: [], asking: null, editors: new Set(), listeners: new Set(), watching: false, late: new Set() }));
  // One from before this file was reloaded during development doesn't have the newer parts.
  e.late ??= new Set();
  if (!e.now.waiting) e.now = { ...NOT_PAINTING, ...e.now };
  return e;
}

function set(e: Entry, patch: Partial<Painting>): void {
  e.now = { ...e.now, ...patch };
  for (const listener of [...e.listeners]) listener();
}

const slidesNow = (e: Entry): readonly SlideNow[] => {
  for (const editor of e.editors) {
    const slides = editor.slides();
    if (slides) return slides;
  }
  return e.slides;
};

function change(e: Entry, slideId: string, patch: Partial<EditorSlide>): void {
  const { imageUrl } = patch;
  if (imageUrl !== undefined) e.slides = e.slides.map((s) => (s.id === slideId ? { ...s, imageUrl } : s));
  for (const editor of e.editors) editor.change(slideId, patch);
}

function merge(e: Entry, doc: EditorDoc | null | undefined): boolean {
  if (!doc || doc.id !== e.id) return false;
  e.slides = doc.slides;
  for (const editor of e.editors) editor.merge(doc);
  return true;
}

/** Reads the saved carousel again, into any editor that's open. */
async function reread(e: Entry): Promise<EditorDoc | null> {
  const json = (await fetch(`/api/carousels/${e.id}`, { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)) as { doc?: EditorDoc } | null;
  return merge(e, json?.doc) ? (json?.doc ?? null) : null;
}

/** Asks what's being painted, by anyone, and what's waiting, and notes both. Null without an answer. */
async function check(e: Entry): Promise<readonly string[] | null> {
  const ours = e.asking;
  const json = (await fetch(`/api/carousels/image?id=${encodeURIComponent(e.id)}`, { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)) as { painting?: unknown; waiting?: unknown } | null;
  // When the server can't say what's waiting, that doesn't mean nothing is.
  if (Array.isArray(json?.waiting) && JSON.stringify(json.waiting) !== JSON.stringify(e.now.waiting)) set(e, { waiting: json.waiting as WaitingImage[] });
  if (!Array.isArray(json?.painting)) return null;
  const painting = json.painting.filter((s): s is string => typeof s === "string");
  // Ours when the question was asked, or by the time it was answered.
  const elsewhere = painting.filter((s) => s !== ours && s !== e.asking);
  // Show a finished image before the slide stops looking busy, so it's never shown, or painted, as missing.
  if (e.now.elsewhere.some((s) => !elsewhere.includes(s))) await reread(e);
  if (elsewhere.length || e.now.elsewhere.length) set(e, { elsewhere: elsewhere.filter((s) => s !== e.asking) });
  return painting;
}

/** Only worth asking while a slide is being painted somewhere else, and something here is waiting to know. */
const worthChecking = (e: Entry): boolean => e.now.elsewhere.length > 0 && (e.editors.size > 0 || e.now.all);

async function watch(e: Entry): Promise<void> {
  if (e.watching) return;
  e.watching = true;
  for (let i = 0; i < MAX_CHECKS && worthChecking(e); i += 1) {
    await clock.wait(CHECK_MS);
    if (worthChecking(e)) await check(e);
  }
  e.watching = false;
  // It's taken too long, so stop showing it as busy. If it's still being made, the server refuses another.
  if (worthChecking(e)) {
    e.late = new Set(e.now.elsewhere);
    set(e, { elsewhere: [] });
  }
}

/** Waits until a slide isn't being painted somewhere else, or Stop is pressed. False when it took too long. */
const untilFree = (e: Entry, slideId: string): Promise<boolean> =>
  new Promise((go) => {
    const look = () => {
      if (e.now.elsewhere.includes(slideId) && !e.now.stopping) return;
      e.listeners.delete(look);
      go(!e.late.has(slideId));
    };
    e.listeners.add(look);
    look();
  });

interface Answer {
  /** 409 means nothing new was started. */
  status: number;
  url?: string;
  already?: boolean;
  kept?: boolean;
  slide?: Pick<EditorSlide, "imagePrompt" | "madeFrom">;
  doc?: EditorDoc | null;
  error?: string;
  message?: string;
  token?: string;
  current?: string;
}

const send = (url: string, body: object): Promise<Answer | null> =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    .then(async (r) => ({ ...((await r.json()) as Omit<Answer, "status">), status: r.status }))
    .catch(() => null);

/**
 * What became of one request. "gone" means the whole carousel is, and "stuck" that something has to be
 * put right first, or somebody has to say yes.
 */
type Outcome = "painted" | "elsewhere" | "failed" | "gone" | "stuck";

/** "Slide 3: …", with the number it has now. */
function aboutSlide(e: Entry, slideId: string, says: string): string {
  const at = slidesNow(e).findIndex((s) => s.id === slideId);
  return at < 0 ? says : `Slide ${at + 1}: ${says}`;
}

/** Puts a finished image on its slide, on screen and in any editor. */
function land(e: Entry, slideId: string, answer: Answer): void {
  const { imagePrompt, madeFrom } = answer.slide ?? {};
  change(e, slideId, { imageUrl: answer.url, madeFrom: madeFrom ?? null, ...(imagePrompt ? { imagePrompt } : {}), status: "ready", error: null });
}

function fail(e: Entry, slideId: string, why: string): Outcome {
  set(e, { errors: { ...e.now.errors, [slideId]: why } });
  change(e, slideId, { status: "error", error: why });
  return "failed";
}

/** It's being made somewhere else: by another window, by AI chat, or by a request of ours that lost its answer. */
async function waitFor(e: Entry, slideId: string): Promise<Outcome> {
  e.late.delete(slideId);
  if (!e.now.elsewhere.includes(slideId)) set(e, { elsewhere: [...e.now.elsewhere, slideId] });
  await reread(e);
  await check(e);
  void watch(e);
  return "elsewhere";
}

async function paint(e: Entry, slideId: string, opts: { prompt?: string; onlyIfMissing: boolean; tryAgain?: string; approved?: Approved }): Promise<Outcome> {
  set(e, { slide: slideId, errors: Object.fromEntries(Object.entries(e.now.errors).filter(([id]) => id !== slideId)) });
  const before = slidesNow(e).find((s) => s.id === slideId);
  if (before?.status === "error") change(e, slideId, { status: before.imageUrl ? "ready" : "draft", error: null });
  try {
    // An image is made from what's saved, so save what has just been typed, and any slide just added.
    for (const editor of [...e.editors]) await editor.save().catch(() => undefined);
    const at = slidesNow(e).findIndex((s) => s.id === slideId);
    const had = slidesNow(e)[at]?.imageUrl ?? null;

    e.asking = slideId;
    const answer = await send("/api/carousels/image", {
      id: e.id,
      slideIndex: at,
      slideId,
      prompt: opts.prompt,
      ...(opts.onlyIfMissing ? { onlyIfMissing: true } : {}),
      ...(opts.tryAgain ? { tryAgain: opts.tryAgain } : {}),
      ...(opts.approved ? { approved: opts.approved } : {}),
    });
    e.asking = null;

    if (answer?.url) {
      // One that was already there comes with the saved carousel, which can also bring new text.
      if (!answer.already) land(e, slideId, answer);
      if (!merge(e, answer.doc)) await reread(e);
      if (answer.kept) {
        set(e, { info: aboutSlide(e, slideId, "This image had already been paid for, so it was saved, and nothing new was painted or charged.") });
      } else if (answer.already && !e.now.all) {
        set(e, { info: aboutSlide(e, slideId, "This slide already had an image, so nothing new was painted or charged. Use Regenerate to replace it.") });
      }
      if (e.now.waiting.some((w) => w.slide === slideId)) await check(e);
      return "painted";
    }
    if (!answer) {
      // The connection can drop while the server goes on making the image.
      if ((await check(e))?.includes(slideId)) return await waitFor(e, slideId);
      const url = (await reread(e))?.slides.find((s) => s.id === slideId)?.imageUrl;
      return url && url !== had ? "painted" : fail(e, slideId, "failed");
    }
    if (answer.error === "already_generating") return await waitFor(e, slideId);

    const says = refusalText(answer);
    // No yes to this price: nothing was started, so the slide hasn't failed, and a run stops here rather
    // than asking again for every slide. Never waited on: pressing the button asks the price again.
    if (answer.error === "not_approved") {
      set(e, { notes: [...e.now.notes, aboutSlide(e, slideId, says ?? answer.message ?? "Nothing was started or paid for, because the price for this wasn't approved. Press the button again to see the price.")] });
      return "stuck";
    }
    if (answer.error === "not_found" || answer.error === "slide_changed" || answer.error === "not_added") {
      set(e, { notes: [...e.now.notes, says ?? answer.error] });
      if (answer.error === "not_found") return "gone";
      return (await reread(e)) || answer.error === "slide_changed" ? "failed" : "gone";
    }
    if (answer.error && ENDS_RUN.has(answer.error)) {
      await check(e);
      const { token } = answer;
      const why = says ?? answer.error;
      const note = (text: string) => set(e, { notes: [...e.now.notes, aboutSlide(e, slideId, text)] });
      // With a 409, nothing was started, so the slide hasn't failed.
      const started = answer.status !== 409;
      if (started) fail(e, slideId, why);
      // Whoever pressed the slide's own button is asked. A run never asks.
      if (e.now.all) note(`${why} Painting stopped there, because the next slide copies its style.`);
      else if (!started && token) set(e, { question: { slideId, token, certain: answer.error === "image_lost", message: why, prompt: opts.prompt, ...(opts.approved ? { approved: opts.approved } : {}) } });
      else if (!started) note(why);
      return "stuck";
    }
    // The editor has its own words, and a link, for a missing key.
    return fail(e, slideId, answer.error === "openai_key_missing" ? answer.error : (says ?? answer.error ?? "failed"));
  } finally {
    e.asking = null;
    store.landed += 1;
    set(e, { slide: null });
  }
}

/* ───────────────────────────── for the editor ───────────────────────────── */

export const paintingOf = (id: string | null): Painting => (id && store.entries.get(id)?.now) || NOT_PAINTING;

export function onPainting(id: string, listener: () => void): () => void {
  const e = entryOf(id);
  e.listeners.add(listener);
  return () => void e.listeners.delete(listener);
}

/** How many answers have come back, for any carousel. If it goes up while one is read, read that one again. */
export const answersSoFar = (): number => store.landed;

/** An editor has opened on this carousel. Returns what to call when it closes, which stops nothing. */
export function openEditor(id: string, editor: PaintEditor): () => void {
  const e = entryOf(id);
  e.editors.add(editor);
  // Another window or AI chat may be painting it, or this window before the page was reloaded.
  void check(e).then(() => watch(e));
  return () => void e.editors.delete(editor);
}

/**
 * Paints one slide. With no image on screen, one made since it was read is used, and nothing is paid.
 * `approved` is the user's yes to its price question; without one, the server refuses and nothing is spent.
 */
export async function paintSlide(id: string, slideId: string, prompt?: string, approved?: Approved): Promise<boolean> {
  const e = entryOf(id);
  return paintOne(e, slideId, prompt, undefined, approved);
}

async function paintOne(e: Entry, slideId: string, prompt?: string, tryAgain?: string, approved?: Approved): Promise<boolean> {
  const slide = slidesNow(e).find((s) => s.id === slideId);
  if (!slide || e.now.all || e.now.slide || e.now.elsewhere.includes(slideId)) return false;
  set(e, { notes: [], info: null, question: null });
  return (await paint(e, slideId, { prompt, onlyIfMissing: !slide.imageUrl, tryAgain, approved })) === "painted";
}

/** Answers the question. Yes makes that one image, with that prompt, and nothing else. */
export async function answerQuestion(id: string, yes: boolean): Promise<boolean> {
  const e = entryOf(id);
  const { question } = e.now;
  if (!question) return false;
  set(e, { question: null });
  return yes ? paintOne(e, question.slideId, question.prompt, question.token, question.approved) : false;
}

/** Why a kept image wasn't saved or deleted. `current` is the newer image that saving it would replace. */
export type KeptFailure = { message: string; current?: string } | null;

/**
 * Saves a kept image on its slide, which is free, or deletes it. Null means it worked. `replace` is the
 * newer image that somebody has agreed to replace.
 */
export async function changeKept(id: string, token: string, action: "save" | "delete", replace?: string): Promise<KeptFailure> {
  const e = entryOf(id);
  const slideId = e.now.waiting.find((w) => w.token === token)?.slide;
  if (!slideId) return { message: "This isn't waiting here any more." };
  // It goes onto what's saved, so save what has just been typed.
  for (const editor of [...e.editors]) await editor.save().catch(() => undefined);
  const answer = await send("/api/carousels/kept", { id, slideId, token, action, ...(replace ? { replace } : {}) });
  if (answer?.url) {
    land(e, slideId, answer);
    store.landed += 1;
    if (!merge(e, answer.doc)) await reread(e);
  }
  const done = !!answer && !answer.error && answer.status < 400;
  // Without an answer, it may have worked. What's still waiting says.
  if (!answer) await reread(e);
  await check(e);
  if (done) return null;
  if (!answer && !e.now.waiting.some((w) => w.token === token)) return null;
  return { message: refusalText(answer) ?? "That didn't work. Nothing was paid for. Try again.", ...(answer?.current ? { current: answer.current } : {}) };
}

/**
 * Paints every slide in order, or only the ones with no image. `force` paints them all again. Each is
 * tried once. Only one run at a time for each carousel, however often its editor is opened.
 */
export async function paintAll(id: string, force = false, approved?: Approved, max = Infinity): Promise<void> {
  const e = entryOf(id);
  if (e.now.all || e.now.slide) return;
  e.slides = slidesNow(e);
  set(e, { all: true, stopping: false, notes: [], info: null, question: null });
  const tried = new Set<string>();
  try {
    while (!e.now.stopping) {
      const next = slidesNow(e).find((s) => !tried.has(s.id) && (force || !s.imageUrl));
      // No more than the price question named: a slide added meanwhile waits for its own.
      if (!next || tried.size >= max) break;
      tried.add(next.id);
      let outcome = await paint(e, next.id, { onlyIfMissing: !force, approved });
      if (outcome === "elsewhere") {
        // The next slide copies this one's style, so wait for it. If it still has no image then, that
        // try failed, so make it here, once. If it's still being made, or is again, stop: going on would
        // pay for slides painted without its style.
        const free = await untilFree(e, next.id);
        if (e.now.stopping) break;
        const slide = slidesNow(e).find((s) => s.id === next.id);
        outcome = !free ? "elsewhere" : slide && !slide.imageUrl ? await paint(e, next.id, { onlyIfMissing: true, approved }) : "painted";
        if (outcome === "elsewhere") {
          const says = `${refusalText({ error: "already_generating" })} Generate missing stopped there, because the next slide copies its style. Press it again once it's done: images already made aren't charged again.`;
          set(e, { notes: [...e.now.notes, aboutSlide(e, next.id, says)] });
          break;
        }
      }
      if (outcome === "gone" || outcome === "stuck") break;
    }
  } finally {
    set(e, { all: false, stopping: false });
  }
}

/** Ends a run after the image being made now. */
export function stopPainting(id: string): void {
  const e = store.entries.get(id);
  if (e?.now.all) set(e, { stopping: true });
}

export function dismissNotes(id: string): void {
  const e = store.entries.get(id);
  if (e?.now.notes.length) set(e, { notes: [] });
}

export function dismissInfo(id: string): void {
  const e = store.entries.get(id);
  if (e?.now.info) set(e, { info: null });
}
