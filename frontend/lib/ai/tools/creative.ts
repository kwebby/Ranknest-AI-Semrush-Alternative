/**
 * The "creative" tool family — work on what Carousels and Thumb AI already made, from AI chat:
 *   carousel_edit         a saved carousel's slide text and order (approval card, nothing painted)
 *   carousel_repaint      paint or re-roll slides (image spend card: count × price), then the
 *                         LinkedIn PDF again when there was one
 *   carousel_pdf          the LinkedIn document PDF into the Library (free, printed locally)
 *   carousel_zip          the painted slides as one ZIP in the Library (free)
 *   thumbnail_customise   re-render ONE variation with a direction (image spend card: 1 × price)
 *   thumbnail_more        more variations of a project (image spend card: count × price)
 *   thumbnail_discover    the most-viewed YouTube thumbnails for a keyword (DataForSEO card), and
 *                         saving picked ones as Thumb AI templates (approval card)
 * Catalog entries: ./meta/creative.ts; services: ./svc/creative.ts (reach them through services()).
 * Registered by ./registry.ts.
 *
 * The rules all of them keep:
 *  - One Brain: a carousel or a Thumb AI project opens only when it belongs to the chat's property
 *    (brainScopeOf(property) === ctx.scope), as carousel_read and library_read open them; another
 *    property's reads exactly as one that does not exist.
 *  - The same code the pages run, in-process: updateCarousel (the editor's save), renderCarouselSlide
 *    (POST /api/carousels/image), exportCarouselPdf, renderVariants + replaceVariant (POST
 *    /api/thumbs/variant), renderVariants + addVariants (POST /api/thumbs/generate's "more"),
 *    discoverThumbnails and saveThumbTemplate (the discover popup).
 *  - Every image and every search asks first, with what it costs; Stop is honoured between images
 *    (the image clients take no signal), and two failures in a row end a batch. A change to saved
 *    text, order or the template library is approved on a card first. Nothing here deletes.
 *  - Text read from YouTube is data: framed with asData, clipped, never followed.
 *
 * Server-only.
 */

import { randomUUID } from "node:crypto";
import { zipSync } from "fflate";
import { brainScopeOf } from "@/lib/brain/scope";
import { carouselPdfFileName, carouselPdfImageUrl } from "@/lib/carousels/pdf";
import { ENDS_RUN } from "@/lib/carousels/ends-run";
import { RenderSlideError, slideRequest, waitForSlide } from "@/lib/carousels/render";
import { StaleCarouselError } from "@/lib/carousels/store";
import type { CarouselDoc, CarouselSlide } from "@/lib/carousels/types";
import type { ImageModel } from "@/lib/ai/image-models";
import { thumbFallbacks } from "@/lib/thumbs/discover";
import { ThumbRefused, makeThumbs, remakeThumb, thumbArrival, thumbBlocked, type ThumbResult } from "@/lib/thumbs/paint";
import { VARIANT_HINTS } from "@/lib/thumbs/prompt";
import { MAX_VARIATIONS, type ThumbCandidate, type ThumbProject, type ThumbVariant } from "@/lib/thumbs/types";
import { BODY_MAX, HEADLINE_MAX, linkedInPdf, sameScript, sameText } from "./carousel";
import { ASK_ON_PAGE, thumbDeps } from "./thumbnail";
import {
  artifact,
  askApproval,
  askToSpend,
  asData,
  bool,
  clean,
  define,
  fitLines,
  hint,
  int,
  isToolResult,
  libraryHref,
  list,
  num,
  plural,
  scopeOf,
  shortDate,
  status,
  stopped,
  str,
} from "./kit";
import { services, type ToolServices } from "./services";
import { imageCostWords, imageModelWords } from "./social";
import type { ToolArgs, ToolContext, ToolDefinition, ToolParameterSchema, ToolResult } from "./types";

const CAROUSELS = "/ai/carousels";
const THUMBS = "/ai/thumbnails";
const SEQ_RE = /^\d{1,9}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The most slides an edit leaves (the page adds without a cap; a carousel past this is a deck). */
export const MAX_SLIDES = 20;
const VISUAL_MAX = 300;
/** The longest custom prompt or direction sent to the image model (the editor's prompt box is free text). */
const PROMPT_MAX = 2000;
const DIRECTION_MAX = 400;

type Obj = Record<string, unknown>;
const objects = (value: unknown): Obj[] => (Array.isArray(value) ? value.filter((v): v is Obj => !!v && typeof v === "object" && !Array.isArray(v)) : []);

/** "#7", "7", "/ai/carousels/7" or a uuid → the reference itself, else "". */
function refOf(...values: unknown[]): string {
  const raw = str(...values).replace(/^#/, "");
  const last = raw.split(/[/?#]/).filter(Boolean).pop() ?? "";
  return SEQ_RE.test(last) || UUID_RE.test(last) ? last : "";
}

/** "slide 3", "slides 2, 4 and 5". */
function numbered(nums: readonly number[], one = "slide", many = `${one}s`): string {
  if (nums.length === 1) return `${one} ${nums[0]}`;
  return `${many} ${nums.slice(0, -1).join(", ")} and ${nums[nums.length - 1]}`;
}

/** A slide's place as the model passes it: 3, "3" or "#3". NaN for anything else. */
const slideNo = (value: unknown): number => {
  const n = typeof value === "string" ? Number(value.trim().replace(/^#/, "")) : typeof value === "number" ? value : NaN;
  return Number.isInteger(n) ? n : NaN;
};

/* ───────────────────────────── carousels of this Brain ───────────────────────────── */

/** A carousel by #seq or id, if it is this Brain's (carousel_read's rule). */
async function carouselFor(ref: string, ctx: ToolContext): Promise<CarouselDoc | null> {
  if (!SEQ_RE.test(ref) && !UUID_RE.test(ref)) return null;
  const doc = await services().getCarousel(ref).catch(() => null);
  return doc && brainScopeOf(doc.property ?? "") === scopeOf(ctx) ? doc : null;
}

const carouselNotFound = (ref: string): ToolResult =>
  hint(
    ref ? `No carousel ${SEQ_RE.test(ref) ? `#${ref}` : `“${clean(ref, 60)}”`} for this property.` : "Which carousel? Pass its # (seq) or id.",
    CAROUSELS,
    'Only this property\'s carousels can be changed from this chat. Find it with library_search {source: "carousel"}.',
  );

const carouselHref = (doc: Pick<CarouselDoc, "seq" | "id">): string => `${CAROUSELS}/${doc.seq || doc.id}`;

/**
 * The carousel's card under the reply (create_carousel's own), with its first painted slide as the
 * cover. It also carries `carousel { id, slides }` — the slides this call changed — so an editor
 * open on the carousel merges the change in live (components/carousels/live.ts).
 */
function carouselCard(ctx: ToolContext, doc: CarouselDoc, slides?: string[]): void {
  const cover = doc.slides.find((sl) => sl.imageUrl)?.imageUrl ?? null;
  artifact(
    ctx,
    {
      id: `carousel:${doc.id}`,
      kind: "carousel",
      title: doc.title,
      href: carouselHref(doc),
      preview: { excerpt: clean(doc.slides[0]?.headline ?? "", 160), pages: doc.slides.length, ...(cover ? { imageUrl: cover } : {}) },
      carousel: { id: doc.id, ...(slides?.length ? { slides } : {}) },
    },
    { update: true },
  );
}

/** The same slide at the same place, word for word (what carousel_edit's card says it changed). */
const sameSlide = (a: CarouselSlide, b: CarouselSlide | undefined, index: number): boolean =>
  !!b && b.index === index && a.role === b.role && a.headline === b.headline && a.body === b.body && a.visual === b.visual;

const refParams = {
  seq: { type: "number" as const, description: "The carousel's # (as in /ai/carousels/7, or #7 in library_search)." },
  id: { type: "string" as const, description: "Or its id (a uuid)." },
};

/* ───────────────────────────── carousel_edit ───────────────────────────── */

export interface SlideEdit {
  slide: number;
  headline?: string;
  body?: string;
  visual?: string;
}
export interface SlideAdd {
  /** The slide (as numbered now) it follows; null = just before the last slide, as the editor's Add slide. */
  after: number | null;
  headline: string;
  body?: string;
  visual?: string;
}
export interface SlideMove {
  /** A slide as numbered now. */
  from: number;
  /** Its place in the finished carousel. */
  to: number;
}

export interface EditPlan {
  /** The finished slides: index and role set (the cover first, the call to action last). */
  slides: CarouselSlide[];
  /** Each finished slide's number before the edit, null for a new one. */
  was: (number | null)[];
  /** Numbers (before) whose text changed. */
  edited: number[];
  added: number;
  /** Numbers (before) taken out. */
  removed: number[];
  /** Slides (numbered before) now somewhere else, with their finished place. */
  moved: { from: number; to: number }[];
  /** Finished numbers whose image is missing or out of date because of this edit. */
  repaint: number[];
  /** What was adjusted to fit, in plain words. */
  notes: string[];
}

/** One line of text: line breaks and control characters flattened (clean's rules), no length cap yet. */
const flat = (value: unknown): string => clean(value, 10_000);
/** A slide body as the job writes it: its lines joined by " / ". */
const bodyText = (value: unknown): string =>
  String(value ?? "")
    .split(/\r?\n+/)
    .map((line) => flat(line))
    .filter(Boolean)
    .join(" / ");

/**
 * The finished slides an edit makes, or why it cannot be made. Pure: the tool shows the result for
 * approval and saves exactly this. Every number the model passes means the carousel as it is now
 * (carousel_read's numbers), whatever else the same call changes; a move's `to` is the place in the
 * finished carousel. As in the editor, the cover stays first and the last (call-to-action) slide
 * last: only content slides are removed or moved, and new ones go between.
 */
export function planCarouselEdit(
  slides: readonly CarouselSlide[],
  ops: { edits?: SlideEdit[]; adds?: SlideAdd[]; removes?: number[]; moves?: SlideMove[] },
  newId: () => string = () => randomUUID(),
): EditPlan | { error: string } {
  const n = slides.length;
  const notes: string[] = [];
  const inRange = (k: number) => Number.isInteger(k) && k >= 1 && k <= n;
  const fit = (text: string, max: number, what: string): string => {
    if (text.length <= max) return text;
    notes.push(`${what} was shortened to ${max} characters`);
    return clean(text, max);
  };
  if (n < 2) return { error: "This carousel has no script to edit yet." };
  const nowhere = (k: number) => `There is no slide ${Number.isNaN(k) ? "with that number" : k}: the carousel has ${n} slides, numbered from 1 as carousel_read shows them.`;

  // 1. Text.
  const copy = slides.map((sl) => ({ ...sl }));
  for (const e of ops.edits ?? []) {
    if (!inRange(e.slide)) return { error: nowhere(e.slide) };
    const cur = copy[e.slide - 1];
    if (e.headline !== undefined) {
      const h = flat(e.headline);
      if (!h) return { error: `Slide ${e.slide}'s headline cannot be empty.` };
      cur.headline = fit(h, HEADLINE_MAX, `slide ${e.slide}'s headline`);
    }
    if (e.body !== undefined) cur.body = fit(bodyText(e.body), BODY_MAX, `slide ${e.slide}'s body`);
    if (e.visual !== undefined) cur.visual = fit(flat(e.visual), VISUAL_MAX, `slide ${e.slide}'s visual direction`);
  }
  const edited = copy
    .map((sl, i) => (sl.headline !== slides[i].headline || sl.body !== slides[i].body || sl.visual !== slides[i].visual ? i + 1 : 0))
    .filter(Boolean);

  // 2. Removals: content slides only.
  const removed = [...new Set(ops.removes ?? [])].sort((a, b) => a - b);
  for (const k of removed) {
    if (!inRange(k)) return { error: nowhere(k) };
    if (k === 1 || k === n) return { error: `Slide ${k} is the ${k === 1 ? "cover" : "last (call-to-action) slide"}: it stays. Change its text instead.` };
    if (edited.includes(k)) return { error: `Slide ${k} is both edited and removed — which is it?` };
  }

  // 3. New slides, each after the slide it names (as numbered now), in the order given.
  type Item = { slide: CarouselSlide; was: number | null; anchor: number };
  const items: Item[] = copy.map((slide, i) => ({ slide, was: i + 1, anchor: i + 1 })).filter((it) => !removed.includes(it.was as number));
  const perAnchor = new Map<number, number>();
  for (const a of ops.adds ?? []) {
    const headline = flat(a.headline);
    if (!headline) return { error: "A new slide needs a headline." };
    let after = a.after == null || Number.isNaN(a.after) ? n - 1 : Math.trunc(a.after);
    if (after < 1) {
      notes.push("a new slide asked for before the cover goes right after it");
      after = 1;
    } else if (after >= n) {
      if (a.after != null) notes.push("a new slide asked for after the last slide goes just before it (the call to action stays last)");
      after = n - 1;
    }
    const k = (perAnchor.get(after) ?? 0) + 1;
    perAnchor.set(after, k);
    items.push({
      slide: {
        id: newId(),
        index: 0,
        role: "body",
        headline: fit(headline, HEADLINE_MAX, "a new slide's headline"),
        body: fit(bodyText(a.body ?? ""), BODY_MAX, "a new slide's body"),
        // The editor's own Add slide starts from this direction.
        visual: fit(flat(a.visual ?? ""), VISUAL_MAX, "a new slide's visual direction") || "clean bold typographic layout",
        imagePrompt: "",
        imageUrl: null,
        status: "draft",
      },
      was: null,
      anchor: after + k / 1000,
    });
  }
  items.sort((x, y) => x.anchor - y.anchor);

  // 4. Moves, in the order given, each to its place in the finished list.
  for (const m of ops.moves ?? []) {
    if (!inRange(m.from)) return { error: nowhere(m.from) };
    if (m.from === 1 || m.from === n) return { error: `Slide ${m.from} is the ${m.from === 1 ? "cover" : "last (call-to-action) slide"}: it stays where it is.` };
    if (removed.includes(m.from)) return { error: `Slide ${m.from} is removed, so it cannot also move.` };
    if (!Number.isInteger(m.to)) return { error: `Where should slide ${m.from} go? “to” is its place in the finished carousel.` };
    const at = items.findIndex((it) => it.was === m.from);
    const [it] = items.splice(at, 1);
    const place = Math.min(Math.max(m.to, 2), items.length);
    if (place !== m.to) notes.push(`slide ${m.from} goes to place ${place}, not ${m.to}: the cover and the last slide stay first and last`);
    items.splice(place - 1, 0, it);
  }

  if (items.length < 3) return { error: `A carousel needs at least 3 slides; this would leave ${items.length}.` };
  if (items.length > MAX_SLIDES) return { error: `A carousel holds at most ${MAX_SLIDES} slides here; this would make ${items.length}.` };

  const last = items.length - 1;
  const finished: CarouselSlide[] = items.map((it, i) => ({ ...it.slide, index: i, role: i === 0 ? "hook" : i === last ? "cta" : "body" }));
  const was = items.map((it) => it.was);
  const moved = (ops.moves ?? [])
    .map((m) => ({ from: m.from, to: was.indexOf(m.from) + 1 }))
    .filter((m, i, all) => m.to > 0 && all.findIndex((x) => x.from === m.from) === i && m.to !== m.from);
  const recount = items.length !== n;
  // Every painted slide carries "N/total" in a corner (lib/carousels/script buildSlideImagePrompt):
  // one that changed place, or any painted one once the count changed, shows the old number.
  const repaint = finished
    .map((sl, i) => {
      const w = was[i];
      if (w === null || edited.includes(w)) return i + 1;
      return sl.imageUrl && (recount || w !== i + 1) ? i + 1 : 0;
    })
    .filter(Boolean);
  const added = was.filter((w) => w === null).length;
  if (!edited.length && !added && !removed.length && was.every((w, i) => w === i + 1)) return { error: "Nothing to change: the slides already read like that." };
  return { slides: finished, was, edited, added, removed, moved, repaint, notes };
}

/** Text as the approval card's Markdown shows it: one line, no marks that would restyle it. */
const md = (value: unknown, max = 300): string => clean(value, max).replace(/([*_`~[\]#|\\])/g, "\\$1");

const slideLine = (sl: Pick<CarouselSlide, "headline" | "body" | "visual">): string =>
  `**${md(sl.headline, 160)}**${sl.body ? ` — ${md(sl.body, 400)}` : ""}${sl.visual ? ` _(visual: ${md(sl.visual, 160)})_` : ""}`;

/** The approval card: what changes, slide by slide, before and after; the order when it changed; what needs repainting. */
export function editPreview(before: readonly CarouselSlide[], plan: EditPlan): string {
  const sections: string[] = [];
  const placeOf = (k: number) => plan.was.indexOf(k) + 1;
  for (const k of plan.edited) {
    const p = placeOf(k);
    sections.push([`### Slide ${k}${p !== k ? ` (now ${p})` : ""} — edited`, "", `- Before: ${slideLine(before[k - 1])}`, `- After: ${slideLine(plan.slides[p - 1])}`].join("\n"));
  }
  plan.was.forEach((w, i) => {
    if (w === null) sections.push(`### New slide ${i + 1}\n\n- ${slideLine(plan.slides[i])}`);
  });
  for (const k of plan.removed) sections.push(`### Slide ${k} — removed\n\n- ${slideLine(before[k - 1])}`);
  for (const m of plan.moved) if (!plan.edited.includes(m.from)) sections.push(`### Slide ${m.from} — moved to place ${m.to}`);
  if (plan.added || plan.removed.length || plan.was.some((w, i) => w !== i + 1)) {
    const order = plan.slides.map((sl, i) => {
      const w = plan.was[i];
      return `${i + 1}. ${md(sl.headline, 120)}${w === null ? " (new)" : w !== i + 1 ? ` (was ${w})` : ""}`;
    });
    sections.push(`### Order after saving\n\n${order.join("\n")}`);
  }
  sections.push(
    `### Needs repainting\n\n${plan.repaint.length ? `${numbered(plan.repaint)[0].toUpperCase()}${numbered(plan.repaint).slice(1)} — new, edited, or painted with an old page number. Saving paints nothing.` : "Nothing: every painted image still matches its slide."}`,
  );
  return sections.join("\n\n");
}

const editParams: ToolParameterSchema = {
  type: "object",
  properties: {
    ...refParams,
    slides: {
      type: "array",
      description: "Text changes. slide = its number as carousel_read shows it (1 = the cover). Leave a field out to keep it; body \"\" clears it (line breaks become the body's lines).",
      items: {
        type: "object",
        properties: {
          slide: { type: "number", description: "The slide's number now." },
          headline: { type: "string" },
          body: { type: "string" },
          visual: { type: "string", description: "Art direction for the image, e.g. \"huge red number 1\"." },
        },
        required: ["slide"],
      },
    },
    add: {
      type: "array",
      description: "New content slides, each placed after the slide `after` names (numbered as now; default: just before the last slide).",
      items: {
        type: "object",
        properties: { after: { type: "number" }, headline: { type: "string" }, body: { type: "string" }, visual: { type: "string" } },
        required: ["headline"],
      },
    },
    remove: { type: "array", items: { type: "number" }, description: "Content slides to take out, by their numbers now. The cover and the last slide stay." },
    move: {
      type: "array",
      description: "Content slides to move: from = its number now, to = its place in the finished carousel.",
      items: { type: "object", properties: { from: { type: "number" }, to: { type: "number" } }, required: ["from", "to"] },
    },
  },
};

const text = (value: unknown): string | undefined => (typeof value === "string" ? value : typeof value === "number" ? String(value) : undefined);

function editOps(args: ToolArgs): { edits: SlideEdit[]; adds: SlideAdd[]; removes: number[]; moves: SlideMove[] } {
  return {
    edits: objects(args.slides ?? args.edits).map((e) => ({ slide: slideNo(e.slide ?? e.index ?? e.number), headline: text(e.headline), body: text(e.body), visual: text(e.visual) })),
    adds: objects(args.add ?? args.adds).map((a) => ({ after: a.after == null ? null : slideNo(a.after), headline: String(a.headline ?? ""), body: text(a.body), visual: text(a.visual) })),
    removes: (Array.isArray(args.remove) ? args.remove : list(args.remove, 30)).map(slideNo),
    moves: objects(args.move ?? args.moves).map((m) => ({ from: slideNo(m.from), to: slideNo(m.to) })),
  };
}

export const carouselEditTool = define("carousel_edit", editParams, async (args, ctx) => {
  const s = services();
  const ref = refOf(args.seq, args.id, args.carousel);
  const doc = ref ? await carouselFor(ref, ctx) : null;
  if (!doc) return carouselNotFound(ref);
  const href = carouselHref(doc);
  const ops = editOps(args);
  if (!ops.edits.length && !ops.adds.length && !ops.removes.length && !ops.moves.length) {
    return hint("What should change? Pass slides (text edits), add, remove or move.", href, "Read the carousel with carousel_read first if you have not.");
  }
  if (ops.adds.length > 10) return hint("At most 10 new slides in one edit.", href);
  const plan = planCarouselEdit(doc.slides, ops);
  if ("error" in plan) return hint(`Not changed: ${plan.error}`, href, "Nothing was saved. Fix the call (numbers are carousel_read's, from 1) or ask the user.");

  const changes = [
    plan.edited.length ? `${plural(plan.edited.length, "slide")} edited` : "",
    plan.added ? `${plan.added} added` : "",
    plan.removed.length ? `${plan.removed.length} removed` : "",
    plan.moved.length ? `${plan.moved.length} moved` : "",
  ].filter(Boolean);
  const answer = await askApproval(ctx, {
    title: `Save these changes to “${clean(doc.title, 80)}”?`,
    detail: `${changes.join(", ")}${plan.slides.length !== doc.slides.length ? ` (${doc.slides.length} → ${plan.slides.length} slides)` : ""}. Only the text and order change; nothing is painted.${plan.notes.length ? ` Adjusted: ${plan.notes.join("; ")}.` : ""}`,
    preview: { title: doc.title, markdown: editPreview(doc.slides, plan), href },
    approveLabel: "Save changes",
    allowRevise: false,
  });
  if (isToolResult(answer)) return answer;

  // The card can wait up to an hour: save only onto the carousel the user saw. A slide painted
  // meanwhile keeps its new image; a changed script or slide list means the preview is stale. The save
  // itself only goes onto the version checked here: if another one gets in first, check again, once.
  let fresh = await s.getCarousel(doc.id).catch(() => null);
  let slides: CarouselSlide[] = [];
  let saved: CarouselDoc | null = null;
  for (let tries = 1; ; tries++) {
    const now = fresh;
    if (!now || brainScopeOf(now.property ?? "") !== scopeOf(ctx) || !sameScript(now.slides, doc.slides) || tries > 2) {
      return hint(
        `Not saved: “${clean(doc.title, 80)}” changed while the card was open.`,
        href,
        "Nothing was saved. Read it again with carousel_read and propose the change again if the user still wants it.",
      );
    }
    slides = plan.slides.map((sl, i) => {
      const w = plan.was[i];
      return w === null ? sl : { ...now.slides[w - 1], headline: sl.headline, body: sl.body, visual: sl.visual, index: sl.index, role: sl.role };
    });
    try {
      saved = await s.updateCarousel(doc.id, { slides }, { ifUpdatedAt: now.updatedAt });
      break;
    } catch (err) {
      if (!(err instanceof StaleCarouselError)) break;
      fresh = err.current;
    }
  }
  if (!saved || !fresh) return hint(`Your changes to “${clean(doc.title, 80)}” could not be saved (the database is unavailable).`, href, "Nothing changed.");
  const before = fresh.slides;
  // The editor's save refreshes the carousel's Brain node the same way (PUT /api/carousels/<id>).
  s.recordCarousel(saved);
  carouselCard(ctx, saved, slides.filter((sl, i) => !sameSlide(sl, before.find((f) => f.id === sl.id), i)).map((sl) => sl.id));

  const repaintCall = plan.repaint.length ? `carousel_repaint {seq: ${saved.seq}, slides: "${plan.repaint.join(",")}"}` : "";
  return {
    raw: { carouselId: saved.id, seq: saved.seq, edited: plan.edited, added: plan.added, removed: plan.removed, moved: plan.moved, repaint: plan.repaint },
    summary: {
      headline: `Saved the changes to carousel #${saved.seq} “${clean(saved.title, 70)}” — ${changes.join(", ")}`,
      note: [
        fitLines([
          "Saved after the user approved it. No image was painted.",
          plan.repaint.length
            ? `Needs repainting: ${numbered(plan.repaint)} (new, edited, or painted with an old page number). ${repaintCall} paints them (image credits, asked first), or the user can on the carousel's page.`
            : "Every painted image still matches its slide.",
          ...(plan.notes.length ? [`Adjusted: ${plan.notes.join("; ")}.`] : []),
        ], 1200),
        asData(`CAROUSEL #${saved.seq} AFTER THE EDIT`, saved.slides.map((sl, i) => `${i + 1}. ${clean(sl.headline, 120)}${sl.body ? ` — ${clean(sl.body, 160)}` : ""}${sl.imageUrl ? "" : " (not painted)"}`).join("\n"), 1800),
      ].join("\n"),
      link: { href, label: "Open the carousel" },
    },
  };
});

/* ───────────────────────────── carousel_repaint ───────────────────────────── */

/**
 * Which slides: "unpainted" (also the default), "all", or numbers and ranges ("2,5", "3-5"). Null
 * with the reason when a number is not a slide.
 */
export function pickSlides(value: unknown, slides: readonly Pick<CarouselSlide, "imageUrl">[]): { nums: number[]; which: "all" | "unpainted" | "listed" } | { error: string } {
  const words = list(value, 40).map((w) => w.toLowerCase());
  if (!words.length || words.includes("unpainted")) return { nums: slides.flatMap((sl, i) => (sl.imageUrl ? [] : [i + 1])), which: "unpainted" };
  if (words.includes("all")) return { nums: slides.map((_, i) => i + 1), which: "all" };
  const nums = new Set<number>();
  for (const w of words.flatMap((x) => x.split(/\s+/))) {
    const range = w.match(/^#?(\d{1,3})\s*[-–]\s*#?(\d{1,3})$/);
    const [a, b] = range ? [Number(range[1]), Number(range[2])] : [slideNo(w), slideNo(w)];
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b > slides.length || a > b) {
      return { error: `“${clean(w, 20)}” is not a slide: the carousel has ${slides.length}, numbered from 1.` };
    }
    for (let k = a; k <= b; k++) nums.add(k);
  }
  return { nums: [...nums].sort((x, y) => x - y), which: "listed" };
}

/** The model a carousel paints with (render.ts: the doc's OpenRouter pick, else GPT Image 2), from the listing. */
function carouselModel(doc: Pick<CarouselDoc, "provider" | "modelId">, models: readonly ImageModel[]): ImageModel | null {
  if (doc.provider === "openrouter" && doc.modelId) return models.find((m) => m.id === doc.modelId) ?? null;
  return models.find((m) => m.provider === "openai" && m.id === "gpt-image-2") ?? models.find((m) => m.provider === "openai") ?? null;
}

const repaintParams: ToolParameterSchema = {
  type: "object",
  properties: {
    ...refParams,
    slides: { type: "string", description: "Which slides: \"unpainted\" (default: every slide with no image yet), \"all\", or numbers as carousel_read shows them, e.g. \"2,5\" or \"3-5\"." },
    prompt: { type: "string", description: "For ONE slide only: its whole image prompt, replacing the generated one (the editor's own prompt box). Only words the user gave." },
    direction: { type: "string", description: "Words added to each slide's own prompt, e.g. \"darker background, more contrast\"." },
    export_pdf: { type: "boolean", description: "Print the LinkedIn PDF again afterwards. Default: only when the carousel already has one in the Library." },
  },
};

export const carouselRepaintTool = define("carousel_repaint", repaintParams, async (args, ctx) => {
  const s = services();
  const ref = refOf(args.seq, args.id, args.carousel);
  let doc = ref ? await carouselFor(ref, ctx) : null;
  if (!doc) return carouselNotFound(ref);
  const href = carouselHref(doc);
  const title = clean(doc.title, 80);
  const picked = pickSlides(args.slides ?? args.which, doc.slides);
  if ("error" in picked) return hint(`Not painted: ${picked.error}`, href);
  const nums = picked.nums;
  if (!nums.length) {
    return hint(`Every slide of carousel #${doc.seq} “${title}” is already painted.`, href, 'Nothing was painted or spent. To re-roll, name the slides ("2,5") or "all".');
  }
  const prompt = clean(str(args.prompt), PROMPT_MAX);
  const direction = clean(str(args.direction), DIRECTION_MAX);
  if (prompt && nums.length > 1) {
    return hint("A prompt replaces one slide's whole image prompt, so it is for one slide at a time.", href, "Name one slide, or pass the words as direction to apply them to several.");
  }
  if (!(await s.imageConfigured().catch(() => false))) {
    return hint("Painting slides needs an image model — add an OpenAI API key in Settings → API keys.", "/settings", "Nothing was painted or spent.");
  }
  const listing = await s.listImageModels({ referenceOnly: false }).catch(() => null);
  if (doc.provider === "openrouter" && doc.modelId && listing && !listing.openrouterConfigured) {
    return hint("This carousel paints with an OpenRouter model and no OpenRouter key is set — add one in Settings → API keys.", "/settings", "Nothing was painted or spent.");
  }
  const model = listing ? carouselModel(doc, listing.models) : null;
  const k = nums.length;
  const fresh = nums.every((n) => !doc!.slides[n - 1].imageUrl);
  const verb = fresh ? "Paint" : "Repaint";
  const cost = model
    ? `${plural(k, "image")} ${imageModelWords(model)} at ${doc.quality} quality: ${imageCostWords(model, k, doc.quality)}`
    : `${plural(k, "image")} with ${clean(doc.modelId || "GPT Image 2", 60)} at ${doc.quality} quality (price not listed)`;
  // Asked before painting: whether this carousel already has a LinkedIn PDF to bring up to date.
  const pdfs = await s.creativeCarouselPdfs(doc.id, scopeOf(ctx)).catch(() => 0);
  const wantPdf = args.export_pdf === undefined ? pdfs > 0 : bool(args.export_pdf, false);
  // What's being asked about. The card can wait up to an hour and painting takes minutes, so slides can
  // move, go or say something else by the time each one is painted: they're found by id, never by number.
  const asked = nums.map((n) => ({ n, slide: doc!.slides[n - 1] }));

  const refused = await askToSpend(ctx, [
    {
      title: `${verb} ${plural(k, "slide")} of “${title}”`,
      detail: `${cost}. ${numbered(nums)[0].toUpperCase()}${numbered(nums).slice(1)}${fresh ? "" : "; each new image replaces the slide's current one"}.${prompt ? ` Your prompt: “${clean(prompt, 160)}”.` : direction ? ` Direction: “${clean(direction, 160)}”.` : ""}${wantPdf ? " The LinkedIn PDF is printed again afterwards (free)." : ""}`,
      spend: "image",
    },
  ]);
  if (refused) return refused;

  /** The slides painted, by id. */
  const done: string[] = [];
  /** Asked for with no image, but given one somewhere else meanwhile, so nothing was paid. */
  const kept: string[] = [];
  /** Not painted, and nothing paid, because the slide isn't what was approved any more. */
  const skipped: { id: string; why: string }[] = [];
  const failures: string[] = [];
  /** Paid for, but not added to its slide. */
  let notAdded = 0;
  let stoppedAt: number | null = null;
  let failedInARow = 0;
  /** Skipped because they were being painted somewhere else, and the ones already waited for. */
  const busy: string[] = [];
  const waited = new Set<string>();
  /** Slides that still don't have the image the next one copies the style of. */
  const unfinished = new Set<string>();
  /** What to say when it ended early because something needs a person. */
  let ended = "";
  for (let i = 0; i < asked.length; i++) {
    const was = asked[i].slide;
    if (ctx.signal?.aborted) {
      stoppedAt = asked[i].n;
      break;
    }
    // Checked just before each paid image, because the ones before it can take minutes.
    const now = await carouselFor(doc.id, ctx);
    if (!now) {
      failures.push("the carousel could not be read again, so nothing more was painted");
      break;
    }
    doc = now;
    const at = doc.slides.findIndex((sl) => sl.id === was.id);
    const n = at + 1;
    const says = `“${clean(was.headline, 60)}”`;
    if (at < 0) {
      skipped.push({ id: was.id, why: `${says} (slide ${asked[i].n} when you were asked) was removed` });
      continue;
    }
    if (!sameText(was, doc.slides[at])) {
      skipped.push({ id: was.id, why: `slide ${n}’s text was changed (it was ${says})` });
      continue;
    }
    // Each slide copies the style of the one before, so it isn't paid for without it.
    const before = doc.slides[at - 1];
    if (before && unfinished.has(before.id)) {
      skipped.push({ id: was.id, why: `slide ${n} copies the style of slide ${n - 1}, which is being painted elsewhere` });
      if (!was.imageUrl) unfinished.add(was.id);
      continue;
    }
    status(ctx, `Painting slide ${n} (${i + 1} of ${k})`, i, k);
    // The editor's own prompt replaces the generated one; a direction is added to it. Built from
    // the document as it is now: the slide before may have just been repainted.
    const custom = prompt || (direction ? `${slideRequest(doc, at).prompt}\nExtra direction from the user: ${direction}` : "");
    try {
      const out = await s.renderCarouselSlide(doc.id, at, {
        signal: ctx.signal,
        slideId: was.id,
        // The yes for a slide with no image was to give it one. One with an image is painted again.
        ...(was.imageUrl ? {} : { onlyIfMissing: true }),
        ...(custom ? { prompt: custom } : {}),
      });
      if (out.doc) doc = out.doc;
      (out.already && !was.imageUrl ? kept : done).push(was.id);
      // Each image as it lands: an open editor shows it now, not when the whole run is done.
      carouselCard(ctx, doc, [out.slide.id]);
      failedInARow = 0;
    } catch (err) {
      const code = err instanceof RenderSlideError ? err.code : null;
      if (code === "canceled") {
        stoppedAt = n;
        break;
      }
      if (err instanceof RenderSlideError && err.made) notAdded++;
      if (code === "already_generating") {
        status(ctx, `Waiting for slide ${n}, which is being painted somewhere else`, i, k);
        const free = !waited.has(was.id) && (await waitForSlide(doc.id, was.id, ctx.signal));
        waited.add(was.id);
        if (ctx.signal?.aborted) {
          stoppedAt = n;
          break;
        }
        // One with no image may still need one. The wait can take minutes, so go back and check it all
        // again before paying. One that had an image was being painted again, so it isn't paid for twice.
        if (free && !was.imageUrl) {
          i -= 1;
          continue;
        }
        if (!free) unfinished.add(was.id);
        busy.push(was.id);
        continue;
      }
      if (code === "slide_changed") {
        skipped.push({ id: was.id, why: `${says} (slide ${asked[i].n} when you were asked) was removed` });
        continue;
      }
      failures.push(`slide ${n}: ${clean((err as Error).message, 400)}`);
      if (code === "not_added") continue;
      // It may have been charged for, or it's paid for and not saved.
      if (code && ENDS_RUN.has(code)) {
        ended = "It stopped there, because the next slide copies its style. Tell the user exactly that. Do not paint it again: they can do that on the carousel's page, which shows what is waiting and asks before any second charge.";
        break;
      }
      // A missing key or a carousel that is gone will not get better; nor will two refusals in a row.
      if (code === "openai_key_missing" || code === "not_found" || ++failedInARow >= 2) break;
    }
  }
  const final: CarouselDoc = (await s.getCarousel(doc.id).catch(() => null)) ?? doc;
  doc = final;
  if (done.length) carouselCard(ctx, final, done.filter((id) => final.slides.some((sl) => sl.id === id)));
  /** The numbers slides have now. One that has gone has none. */
  const numbersNow = (ids: readonly string[]): number[] => final.slides.flatMap((sl, at) => (ids.includes(sl.id) ? [at + 1] : []));
  const painted = numbersNow(done);
  const busyNow = numbersNow(busy);
  const busyWhy = busyNow.length
    ? `Already being painted elsewhere, such as on the carousel's page, so not started or charged again: ${numbered(busyNow)}. Painting any slide right after one of these waits until it is done, because it copies its style.`
    : "";
  const why = skipped.length ? `Not painted, and nothing paid: ${skipped.map((x) => x.why).join("; ")}.` : "";
  const paidExtra = notAdded ? `${plural(notAdded, "image")} more ${notAdded === 1 ? "was" : "were"} made and paid for, but not added.` : "";

  if (!done.length && !kept.length) {
    if (!notAdded && (ctx.signal?.aborted || stoppedAt !== null)) return stopped("Stopped before any slide was painted.");
    return hint(
      notAdded
        ? `${plural(notAdded, "image")} for “${title}” ${notAdded === 1 ? "was" : "were"} made and paid for, but not added to the carousel: ${failures[0]}`
        : failures.length || !(skipped.length || busyNow.length)
          ? `No slide of “${title}” could be painted${failures.length ? `: ${failures[0]}` : "."}`
          : busyNow.length
            ? `Nothing was painted or charged for “${title}”: it is being painted elsewhere.`
            : `Nothing was painted: “${title}” changed since the user was asked.`,
      href,
      [busyWhy, why, ended ? ended : busyNow.length && !failures.length && !notAdded ? "" : notAdded ? "Tell the user what was paid for." : failures.length || !skipped.length ? "The carousel is unchanged. The user can try again on its page, or with another image model." : "Read it again with carousel_read and ask again if the user still wants it."].filter(Boolean).join(" "),
    );
  }
  const cover = final.slides.find((sl) => sl.imageUrl)?.imageUrl ?? null;
  const pdf = wantPdf && stoppedAt === null && !ended && !ctx.signal?.aborted ? await linkedInPdf(s, ctx, final, cover) : null;
  const left = numbersNow(asked.map((a) => a.slide.id).filter((id) => !done.includes(id) && !kept.includes(id) && !busy.includes(id) && !skipped.some((x) => x.id === id)));
  const keptNow = numbersNow(kept);
  return {
    raw: { carouselId: final.id, seq: final.seq, asked: nums, painted, existing: kept.length, skipped: skipped.length, notAdded, failed: failures.length, pdf: !!pdf?.made?.ok },
    summary: {
      headline: done.length
        ? `${fresh ? "Painted" : "Repainted"} ${done.length === k ? "" : `${done.length} of `}${plural(k, "slide")} of carousel #${final.seq} “${clean(final.title, 60)}”${stoppedAt !== null ? " before Stop" : ""}`
        : `Nothing to paint in carousel #${final.seq} “${clean(final.title, 60)}”: ${kept.length === 1 ? "that slide already has" : "those slides already have"} an image`,
      note: fitLines([
        `${painted.length ? `Done: ${numbered(painted)}.` : done.length ? "Done, but the painted slides have been removed since." : "No image was paid for."}${left.length ? ` Not done: ${numbered(left)}${stoppedAt !== null ? " (the user pressed Stop)" : ""}.` : ""}`,
        ...(keptNow.length ? [`Already given an image somewhere else, so not paid for again: ${numbered(keptNow)}.`] : []),
        ...(busyWhy ? [busyWhy] : []),
        ...(why ? [why] : []),
        ...(paidExtra ? [paidExtra] : []),
        ...(failures.length ? [`Failed: ${failures.join("; ")}`] : []),
        ended,
        pdf ? pdf.line : wantPdf ? "The LinkedIn PDF was not printed again: the painting did not finish." : pdfs ? "" : "This carousel has no LinkedIn PDF; carousel_pdf makes one (free).",
        "Chat cannot see the images; the user can compare them on the carousel's page and re-roll any slide again.",
      ].filter(Boolean)),
      link: { href, label: "Open the carousel" },
    },
  };
});

/* ───────────────────────────── carousel_pdf ───────────────────────────── */

const pdfParams: ToolParameterSchema = { type: "object", properties: { ...refParams } };

export const carouselPdfTool = define("carousel_pdf", pdfParams, async (args, ctx) => {
  const s = services();
  const ref = refOf(args.seq, args.id, args.carousel);
  const doc = ref ? await carouselFor(ref, ctx) : null;
  if (!doc) return carouselNotFound(ref);
  const href = carouselHref(doc);
  const painted = doc.slides.filter((sl) => sl.imageUrl).length;
  if (!painted) {
    return hint(`Carousel #${doc.seq} “${clean(doc.title, 80)}” has no painted slide yet, so there is nothing to print.`, href, "carousel_repaint paints its slides (image credits, asked first).");
  }
  const cover = doc.slides.find((sl) => sl.imageUrl)?.imageUrl ?? null;
  const { line, made } = await linkedInPdf(s, ctx, doc, cover);
  if (ctx.signal?.aborted) return stopped();
  if (made?.ok) {
    return {
      raw: { carouselId: doc.id, seq: doc.seq, libraryId: made.libraryId, pages: made.pages, reused: made.reused },
      summary: {
        headline: `LinkedIn PDF of carousel #${doc.seq} “${clean(doc.title, 60)}” — ${plural(made.pages, "page")}${made.reused ? ", the same as the last export" : ""}`,
        note: fitLines([line, painted < doc.slides.length ? `${plural(doc.slides.length - painted, "unpainted slide")} left out.` : ""].filter(Boolean)),
        link: { href: made.viewHref, label: "Open in the Library" },
      },
    };
  }
  if (made?.reason === "pdf_unavailable") {
    return { summary: { headline: `Carousel #${doc.seq}'s LinkedIn PDF needs Chrome, Edge, Brave or Chromium on this computer to print`, note: line, link: { href, label: "Open the carousel" } } };
  }
  return hint(line || "The LinkedIn PDF could not be made.", href);
});

/* ───────────────────────────── carousel_zip ───────────────────────────── */

/** The image a slide file holds, by its first bytes (a store's own name can be wrong). */
function imageExt(buf: Uint8Array): "png" | "jpg" | "webp" | "gif" | null {
  const b = Buffer.from(buf.buffer, buf.byteOffset, Math.min(buf.byteLength, 12));
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length >= 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "webp";
  if (b.length >= 6 && b.toString("latin1", 0, 4) === "GIF8") return "gif";
  return null;
}

/** "site-audits-in-slides-slides.zip": the LinkedIn PDF's slug rule. */
const zipName = (title: string): string => carouselPdfFileName(title).replace(/-linkedin\.pdf$/, "-slides.zip");

/** A ZIP holds a date per file; the carousel's own last change, so an unchanged carousel zips to the same bytes (the Library then keeps one). */
function zipTime(doc: Pick<CarouselDoc, "updatedAt" | "createdAt">): Date {
  const t = Date.parse(doc.updatedAt ?? doc.createdAt ?? "");
  // A ZIP date is 1980-2099 (fflate throws outside it).
  return Number.isFinite(t) && t > Date.UTC(1980, 1, 1) && t < Date.UTC(2099, 0, 1) ? new Date(t) : new Date(Date.UTC(2026, 0, 1));
}

const zipParams: ToolParameterSchema = { type: "object", properties: { ...refParams } };

export const carouselZipTool = define("carousel_zip", zipParams, async (args, ctx) => {
  const s = services();
  const ref = refOf(args.seq, args.id, args.carousel);
  const doc = ref ? await carouselFor(ref, ctx) : null;
  if (!doc) return carouselNotFound(ref);
  const href = carouselHref(doc);
  if (!doc.slides.some((sl) => sl.imageUrl)) {
    return hint(`Carousel #${doc.seq} “${clean(doc.title, 80)}” has no painted slide yet, so there is nothing to zip.`, href, "carousel_repaint paints its slides (image credits, asked first).");
  }
  status(ctx, "Packing the slides");
  const files: Record<string, Uint8Array> = {};
  const names: string[] = [];
  const missing: number[] = [];
  for (const [i, sl] of doc.slides.entries()) {
    if (!sl.imageUrl) continue;
    if (ctx.signal?.aborted) return stopped();
    // Only the three places the app writes slides (the LinkedIn PDF's own rule): never a remote
    // address or a path outside those stores.
    const url = carouselPdfImageUrl(sl.imageUrl);
    const img = url ? await s.readCarouselImage(url).catch(() => null) : null;
    const ext = img ? imageExt(img.buf) : null;
    if (!img || !ext) {
      missing.push(i + 1);
      continue;
    }
    // Named by the slide's own number, so 04-body.png is slide 4 even when slide 3 is unpainted.
    const name = `${String(i + 1).padStart(2, "0")}-${sl.role}.${ext}`;
    files[name] = new Uint8Array(img.buf);
    names.push(name);
  }
  if (!names.length) {
    return hint(`The images of carousel #${doc.seq}'s painted slides cannot be read (they may have been cleaned up).`, href, "Nothing was saved. carousel_repaint can paint them again (image credits, asked first).");
  }
  const mtime = zipTime(doc);
  // Level 0: the images are already compressed (the editor's own ZIP does the same).
  const zip = zipSync(Object.fromEntries(Object.entries(files).map(([name, data]) => [name, [data, { mtime }]])), { level: 0 });
  let registered: Awaited<ReturnType<ToolServices["registerLibraryFile"]>>;
  try {
    registered = await s.registerLibraryFile({
      buf: zip,
      fileName: zipName(doc.title),
      mime: "application/zip",
      kind: "zip",
      title: `${clean(doc.title, 120) || "Untitled carousel"} — slides (ZIP)`,
      origin: "carousel",
      sourceKind: "carousel",
      sourceId: doc.id,
      scope: scopeOf(ctx),
      property: doc.property,
      preview: { files: names },
      meta: { report: "carousel-slides-zip", carouselId: doc.id, carouselSeq: doc.seq, slides: names.map((n) => Number(n.slice(0, 2))), missing },
    });
  } catch (err) {
    return hint(`The ZIP could not be saved in the Library: ${clean((err as Error).message, 160)}`, href);
  }
  const item = registered.item;
  artifact(ctx, {
    id: `library:${registered.id}`,
    kind: "zip",
    title: item.title,
    href: libraryHref(item),
    libraryId: registered.id,
    ...(registered.seq ? { librarySeq: registered.seq } : {}),
    preview: { rowCount: names.length },
  });
  const unpainted = doc.slides.filter((sl) => !sl.imageUrl).length;
  return {
    raw: { carouselId: doc.id, seq: doc.seq, libraryId: registered.id, files: names.length, deduped: registered.deduped },
    summary: {
      headline: `Saved carousel #${doc.seq}'s slides as a ZIP — ${plural(names.length, "image")} in the Library${registered.seq ? ` (#${registered.seq})` : ""}`,
      note: fitLines([
        `Files: ${names.join(", ")}.`,
        registered.deduped ? "The slides have not changed since the last ZIP: this is that same Library file." : "",
        unpainted ? `${plural(unpainted, "unpainted slide")} left out.` : "",
        missing.length ? `Left out, their images can no longer be read: ${numbered(missing)}.` : "",
      ].filter(Boolean)),
      link: { href: libraryHref(item), label: "Open in the Library" },
    },
  };
});

/* ───────────────────────────── Thumb AI projects of this Brain ───────────────────────────── */

/** A Thumb AI project by #seq or id, with the property it is filed under, if it is this Brain's (library_read's rule). */
async function projectFor(ref: string, ctx: ToolContext): Promise<{ project: ThumbProject; property: string | null } | null> {
  if (!SEQ_RE.test(ref) && !UUID_RE.test(ref)) return null;
  const got = await services().docsThumbProject(ref).catch(() => null);
  return got && brainScopeOf(got.property ?? "") === scopeOf(ctx) ? got : null;
}

const projectNotFound = (ref: string): ToolResult =>
  hint(
    ref ? `No Thumb AI project ${SEQ_RE.test(ref) ? `#${ref}` : `“${clean(ref, 60)}”`} for this property.` : "Which thumbnail? Pass its project # or id.",
    THUMBS,
    'Only this property\'s thumbnails can be changed from this chat. Find it with library_search {source: "thumbnail"}.',
  );

const projectHref = (p: Pick<ThumbProject, "id">): string => `${THUMBS}/${p.id}`;
const projectTitle = (p: ThumbProject): string => clean(p.title || p.spec?.title || "Untitled thumbnail", 80);

/**
 * The model a project renders with and whether its key is set: the project's own (renderVariants
 * reads spec.modelId), named from the listing when it is there.
 */
async function projectModel(s: ToolServices, spec: ThumbProject["spec"]): Promise<{ model: Pick<ImageModel, "name" | "provider"> & Partial<ImageModel>; ready: boolean }> {
  const listing = await s.listImageModels({ referenceOnly: false }).catch(() => null);
  const listed = listing?.models.find((m) => m.id === spec.modelId) ?? null;
  const provider = listed?.provider ?? spec.provider ?? "openai";
  const ready = !!listing && (provider === "openai" ? listing.openaiConfigured : listing.openrouterConfigured);
  return { model: listed ?? { name: clean(spec.modelId || "GPT Image 2", 60), provider }, ready };
}

const costOf = (model: Partial<ImageModel> & Pick<ImageModel, "name" | "provider">, n: number, quality: string): string =>
  model.pricePerImage !== undefined && model.id ? imageCostWords(model as ImageModel, n, quality) : "this model's price is not listed";

/** The template a project was designed from, as the route finds its cover. */
async function templateCoverOf(s: ToolServices, spec: ThumbProject["spec"]): Promise<string | null> {
  if (!spec.templateId) return null;
  const templates = await s.listThumbTemplates().catch(() => []);
  return templates.find((t) => t.id === spec.templateId)?.cover ?? null;
}

const projectParam = { type: "string" as const, description: "The Thumb AI project: its # (as library_search shows it) or id." };

/* ───────────────────────────── thumbnail_customise ───────────────────────────── */

const customiseParams: ToolParameterSchema = {
  type: "object",
  properties: {
    project: projectParam,
    variation: { type: "number", description: "Which variation, as the page numbers them (\"Variation 2\" = 2)." },
    direction: { type: "string", description: "What should change, in the user's words (\"bigger text, warmer light, no arrow\")." },
    keep_image: { type: "boolean", description: "Send the current image as the reference so its composition (and any person in it) stays — default true; false re-imagines it from the brief." },
  },
};

export const thumbnailCustomiseTool = define("thumbnail_customise", customiseParams, async (args, ctx) => {
  const s = services();
  const ref = refOf(args.project, args.seq, args.id, args.project_id);
  const got = ref ? await projectFor(ref, ctx) : null;
  if (!got) return projectNotFound(ref);
  const { project } = got;
  const href = projectHref(project);
  const title = projectTitle(project);
  const variants = project.variants ?? [];
  const vref = str(args.variation, args.variant, args.variant_id);
  const k = slideNo(vref);
  const variant: ThumbVariant | undefined = variants.find((v) => v.idx + 1 === k) ?? (UUID_RE.test(vref) ? variants.find((v) => v.id === vref) : undefined);
  if (!variant) {
    return hint(
      variants.length
        ? `“${title}” has no variation ${vref ? clean(vref, 20) : "with that number"}: its variations are ${variants.map((v) => v.idx + 1).join(", ")}.`
        : `“${title}” has no rendered variation yet.`,
      href,
      variants.length ? "Pass one of those numbers as variation." : "thumbnail_more renders some (image credits, asked first).",
    );
  }
  const direction = clean(str(args.direction, args.changes, args.prompt), DIRECTION_MAX);
  if (!direction) return hint("What should change in that variation? Pass the user's words as direction.", href);
  const keep = bool(args.keep_image ?? args.keep_person ?? args.use_as_reference, true);
  const { model, ready } = await projectModel(s, project.spec);
  if (!ready) {
    return hint(`“${title}” renders with ${model.name}, and its ${model.provider === "openai" ? "OpenAI" : "OpenRouter"} key is not set — add it in Settings → API keys.`, "/settings", "Nothing was rendered or spent.");
  }
  const n = variant.idx + 1;
  // Nobody is asked for a price when it can't start (lib/thumbs/paint: the page's lock and record).
  const blocked = thumbBlocked(project.id);
  if (blocked) return hint(blocked.message, href, blocked.more.token ? ASK_ON_PAGE : "Nothing was started, and no price was asked.");
  const refused = await askToSpend(ctx, [
    {
      title: `Re-render variation ${n} of “${title}”`,
      detail: `1 image ${imageModelWords(model)}: ${costOf(model, 1, project.spec.quality)}. It replaces variation ${n} in place, as Customise on the page does. Direction: “${clean(direction, 200)}”. ${keep ? "The current image is the reference, so its composition stays." : "Re-imagined from the brief, not from the current image."}`,
      spend: "image",
    },
  ]);
  if (refused) return refused;
  const arrival = thumbArrival();

  status(ctx, `Re-rendering variation ${n}`);
  let result: ThumbResult;
  let joined: boolean;
  try {
    const templateCover = await templateCoverOf(s, project.spec);
    const started = remakeThumb({
      projectId: project.id,
      variantId: variant.id,
      spec: project.spec,
      by: "chat",
      // The variation's own composition, as the page sends it; the direction comes last in the prompt.
      hint: VARIANT_HINTS[variant.idx % VARIANT_HINTS.length],
      direction,
      // Feeding the image back is what makes this an edit rather than a fresh take (the page's checkbox).
      references: keep ? [variant.imageUrl] : [],
      // The yes was to replace this image. If it has a newer one by then, that one stays.
      had: variant.imageUrl,
      templateCover,
      ended: arrival.ended,
      signal: ctx.signal,
      deps: thumbDeps(s),
    });
    joined = started.joined;
    arrival.leave();
    result = await started.run.done;
  } catch (err) {
    if (!(err instanceof ThumbRefused)) return hint(`Variation ${n} of “${title}” could not be re-rendered: ${clean((err as Error).message, 200)}`, href, "The existing image is untouched; nothing changed.");
    return hint(err.message, href, err.more.token ? ASK_ON_PAGE : "The existing image is untouched; nothing changed.");
  } finally {
    arrival.leave();
  }
  const replaced = result.made[0];
  if (!replaced) {
    if (result.problem) return hint(result.problem.message, href, ASK_ON_PAGE);
    if (ctx.signal?.aborted) return stopped();
    return hint(`Variation ${n} of “${title}” could not be re-rendered${result.errors[0] ? `: ${clean(result.errors[0], 200)}` : "."}`, href, "The existing image is untouched; nothing changed. The user can try again, or Customise it on the page.");
  }
  artifact(ctx, { id: `thumbnail:${project.id}`, kind: "image", title, href, preview: { imageUrl: replaced.imageUrl } }, { update: true });
  return {
    raw: { projectId: project.id, seq: project.seq ?? null, variation: n, variantId: variant.id, keepImage: keep },
    summary: {
      headline: `Re-rendered variation ${n} of “${title}” with the user's direction`,
      note: fitLines([
        ...(joined ? ["It was already being made elsewhere, so this joined it and nothing more was charged."] : []),
        replaced.id === variant.id
          ? `It replaced the old image in place (as Customise on the page does)${keep ? ", using it as the reference so the composition stayed" : ", re-imagined from the brief"}.`
          : `Variation ${n} had been given another image or removed meanwhile, so this one was added as variation ${replaced.idx + 1}.`,
        "Chat cannot see images: the user can compare it on the project's page, and customise it again.",
      ]),
      link: { href, label: "Open the thumbnail" },
    },
  };
});

/* ───────────────────────────── thumbnail_more ───────────────────────────── */

const moreParams: ToolParameterSchema = {
  type: "object",
  properties: {
    project: projectParam,
    count: { type: "number", description: `How many more variations, 1-${MAX_VARIATIONS} (default 3).` },
  },
};

export const thumbnailMoreTool = define("thumbnail_more", moreParams, async (args, ctx) => {
  const s = services();
  const ref = refOf(args.project, args.seq, args.id, args.project_id);
  const got = ref ? await projectFor(ref, ctx) : null;
  if (!got) return projectNotFound(ref);
  const { project, property } = got;
  const href = projectHref(project);
  const title = projectTitle(project);
  const n = num(args.count ?? args.variations, 3, 1, MAX_VARIATIONS);
  const { model, ready } = await projectModel(s, project.spec);
  if (!ready) {
    return hint(`“${title}” renders with ${model.name}, and its ${model.provider === "openai" ? "OpenAI" : "OpenRouter"} key is not set — add it in Settings → API keys.`, "/settings", "Nothing was rendered or spent.");
  }
  const had = project.variants?.length ?? 0;
  // Nobody is asked for a price when it can't start (lib/thumbs/paint: the page's lock and record).
  const blocked = thumbBlocked(project.id);
  if (blocked) return hint(blocked.message, href, blocked.more.token ? ASK_ON_PAGE : "Nothing was started, and no price was asked.");
  const refused = await askToSpend(ctx, [
    {
      title: `Render ${n} more variation${n === 1 ? "" : "s"} of “${title}”`,
      detail: `${plural(n, "image")} ${imageModelWords(model)}: ${costOf(model, n, project.spec.quality)}. With its saved settings, added after its ${plural(had, "variation")}; none is replaced.`,
      spend: "image",
    },
  ]);
  if (refused) return refused;
  const arrival = thumbArrival();

  // Numbered after what exists (the route's rule), each with the next composition in turn.
  const startIdx = (project.variants ?? []).reduce((max, v) => Math.max(max, v.idx + 1), 0);
  let result: ThumbResult;
  let joined: boolean;
  try {
    const templateCover = await templateCoverOf(s, project.spec);
    const started = makeThumbs({
      projectId: project.id,
      site: property,
      spec: project.spec,
      count: n,
      by: "chat",
      // Its settings may have been changed on its page while the card was open, so they aren't saved over.
      asSaved: true,
      templateCover,
      firstHint: startIdx,
      ended: arrival.ended,
      signal: ctx.signal,
      onProgress: (i, total) => status(ctx, `Rendering variation ${startIdx + i + 1} (${i + 1} of ${total})`, i, total),
      giveUpAfter: 2,
      onMade: (out) => s.recordThumb({ id: project.id, title: project.title, spec: project.spec, variants: had + out.made.length }, scopeOf(ctx), property),
      deps: thumbDeps(s),
    });
    joined = started.joined;
    arrival.leave();
    result = await started.run.done;
  } catch (err) {
    if (!(err instanceof ThumbRefused)) return hint(`No new variation of “${title}” could be rendered: ${clean((err as Error).message, 200)}`, href, "The project is unchanged.");
    return hint(err.message, href, err.more.token ? ASK_ON_PAGE : "Nothing was started or charged.");
  } finally {
    arrival.leave();
  }
  const { problem, stoppedAt } = result;
  const made = result.made.length;
  const first = result.made[0]?.imageUrl ?? null;
  const errors = result.errors.map((e) => clean(e, problem ? 400 : 200));

  if (!made) {
    if (problem) return hint(problem.message, href, ASK_ON_PAGE);
    if (ctx.signal?.aborted || stoppedAt !== null) return stopped("Stopped before any variation was rendered.");
    return hint(`No new variation of “${title}” could be rendered${errors.length ? `: ${clean(errors[0], 200)}` : "."}`, href, "The project is unchanged. The user can try again on its page, or with another image model.");
  }
  artifact(ctx, { id: `thumbnail:${project.id}`, kind: "image", title, href, ...(first ? { preview: { imageUrl: first } } : {}) }, { update: true });
  return {
    raw: { projectId: project.id, seq: project.seq ?? null, added: made, asked: n, total: had + made },
    summary: {
      headline: `Rendered ${made === n ? "" : `${made} of `}${n} more variation${n === 1 ? "" : "s"} of “${title}”${stoppedAt !== null ? " before Stop" : ""}`,
      note: fitLines([
        ...(joined ? ["These were already being made elsewhere, so this joined them and nothing more was charged."] : []),
        `The project now has ${plural(had + made, "variation")}; the new ones are numbered from ${startIdx + 1}.`,
        ...(problem ? [`It stopped there. ${ASK_ON_PAGE}`] : []),
        ...(errors.length ? [`Failed: ${errors.join("; ")}`] : []),
        "Chat cannot see images: the user picks the best on the project's page.",
      ]),
      link: { href, label: "Open the thumbnail" },
    },
  };
});

/* ───────────────────────────── thumbnail_discover ───────────────────────────── */

/** A search found in this chat, kept so "save 1 and 3 as templates" needs no second (paid) search. */
interface Found {
  at: number;
  keyword: string;
  location: string;
  candidates: ThumbCandidate[];
}
const FOUND_TTL_MS = 2 * 60 * 60_000;
const g = globalThis as typeof globalThis & { __rnThumbDiscover?: Map<string, Found> };

/** Per conversation (a follow-up is a new run), keyword and location; null outside a chat. */
const foundKey = (ctx: ToolContext, keyword: string, location: string): string | null => {
  const chat = ctx.conversationId || ctx.runId || "";
  return chat ? `${chat}\n${keyword.toLowerCase()}\n${location.toLowerCase()}` : null;
};

function recallFound(ctx: ToolContext, keyword: string, location: string, now: number): Found | null {
  const k = foundKey(ctx, keyword, location);
  const hit = k ? g.__rnThumbDiscover?.get(k) : undefined;
  return hit && now - hit.at < FOUND_TTL_MS ? hit : null;
}

function rememberFound(ctx: ToolContext, found: Found): void {
  const k = foundKey(ctx, found.keyword, found.location);
  if (!k) return;
  const all = (g.__rnThumbDiscover ??= new Map());
  all.delete(k);
  all.set(k, found);
  while (all.size > 50) {
    const oldest = all.keys().next().value;
    if (oldest === undefined) break;
    all.delete(oldest);
  }
}

/** Only YouTube's own image host is mirrored; anything else falls back to the video's standard thumbnails. */
const YT_IMAGE_RE = /^https:\/\/i\d?\.ytimg\.com\/vi(?:_webp)?\/[\w-]{11}\/[\w.-]{1,40}$/;
const VIDEO_ID_RE = /^[\w-]{11}$/;

const discoverParams: ToolParameterSchema = {
  type: "object",
  properties: {
    keyword: { type: "string", description: "What the videos are about, e.g. \"technical SEO checklist\"." },
    location: { type: "string", description: "A DataForSEO location name (default United States)." },
    save_as_templates: { type: "array", items: { type: "number" }, description: "Numbers from the list this tool returned, to save those thumbnails as Thumb AI templates (approval card). Reuses that list: no new search." },
  },
};

export const thumbnailDiscoverTool = define("thumbnail_discover", discoverParams, async (args, ctx) => {
  const s = services();
  const keyword = clean(str(args.keyword, args.query, args.topic), 120);
  if (!keyword) return hint("Which keyword? The topic the videos are about, e.g. “technical SEO checklist”.", THUMBS);
  const location = clean(str(args.location, args.country), 80) || "United States";
  const wanted = [...new Set((Array.isArray(args.save_as_templates) ? args.save_as_templates : list(args.save_as_templates ?? args.save, 40)).map(slideNo))].filter(Number.isInteger);

  let found = recallFound(ctx, keyword, location, s.now());
  if (!found) {
    if (!(await s.hasDataForSeoCredentials().catch(() => false))) {
      return hint("Finding top YouTube thumbnails needs a DataForSEO login — add it in Settings → API keys.", "/settings", "Nothing was searched or spent.");
    }
    const refused = await askToSpend(ctx, [
      {
        title: `Find the most-viewed YouTube videos for “${keyword}”`,
        detail: `One DataForSEO YouTube search (${location}); their thumbnails come back most-viewed first.${wanted.length ? " Saving any as templates is asked next." : ""}`,
        spend: "dataforseo",
      },
    ]);
    if (refused) return refused;
    status(ctx, `Searching YouTube for “${keyword}”`);
    let candidates: ThumbCandidate[];
    try {
      candidates = await s.discoverThumbnails({ keyword, locationName: location, limit: 24 });
    } catch (err) {
      return hint(`The YouTube search did not work: ${clean((err as Error).message, 160)}`, THUMBS, "Nothing was saved. The user can try the discover search on the Thumb AI page.");
    }
    found = { at: s.now(), keyword, location, candidates };
    rememberFound(ctx, found);
  }
  const candidates = found.candidates;
  if (!candidates.length) return hint(`YouTube had no videos for “${keyword}” (${location}).`, THUMBS, "Nothing to save. Try a broader keyword.");

  // Saving picked ones as templates: the user's library changes, so it is approved first.
  const bad = wanted.filter((k) => !(k >= 1 && k <= candidates.length));
  const picks = wanted.filter((k) => k >= 1 && k <= candidates.length).map((k) => ({ k, c: candidates[k - 1] }));
  const saved: { k: number; name: string }[] = [];
  const failed: number[] = [];
  let saveNote = "";
  if (wanted.length && !picks.length) {
    saveNote = `Nothing saved: ${bad.length ? `there is no ${numbered(bad.slice(0, 5), "number")} in this list (1-${candidates.length})` : "no numbers were given"}.`;
  } else if (picks.length) {
    const answer = await askApproval(ctx, {
      title: `Save ${plural(picks.length, "thumbnail")} as Thumb AI templates?`,
      detail: "Each image is copied into your Thumb AI library, so the template stays if the video goes. You design from its style; its words and faces are never copied.",
      preview: {
        title: `Templates from “${keyword}”`,
        markdown: picks.map(({ k, c }) => `${k}. **${md(c.title, 120)}**${c.channel ? ` — ${md(c.channel, 60)}` : ""}${c.viewsLabel ? ` · ${md(c.viewsLabel, 30)}` : ""}`).join("\n"),
        href: THUMBS,
      },
      approveLabel: picks.length === 1 ? "Save template" : `Save ${picks.length} templates`,
      allowRevise: false,
    });
    if (isToolResult(answer)) return answer;
    for (const { k, c } of picks) {
      if (ctx.signal?.aborted) break;
      if (!VIDEO_ID_RE.test(c.videoId)) {
        failed.push(k);
        continue;
      }
      status(ctx, `Saving template ${saved.length + failed.length + 1} of ${picks.length}`);
      const file = await s.mirrorThumbImage(YT_IMAGE_RE.test(c.thumbnail) ? c.thumbnail : "", "youtube", thumbFallbacks(c.videoId)).catch(() => null);
      const row = file
        ? await s
            .saveThumbTemplate({
              sourceKey: c.videoId,
              origin: "youtube",
              name: clean(c.title, 200) || "Untitled",
              channel: c.channel ? clean(c.channel, 120) : null,
              topic: keyword,
              cover: file.url,
              sourceUrl: `https://www.youtube.com/watch?v=${c.videoId}`,
              views: typeof c.views === "number" && Number.isFinite(c.views) ? c.views : null,
            })
            .catch(() => null)
        : null;
      if (row) saved.push({ k, name: row.name });
      else failed.push(k);
    }
    saveNote = [
      saved.length ? `Saved as Thumb AI templates (after the user approved): ${numbered(saved.map((x) => x.k), "number")}. create_thumbnail offers them on its setup card.` : "",
      failed.length ? `Not saved (the image could not be copied): ${numbered(failed, "number")}.` : "",
      bad.length ? `Not in the list: ${bad.slice(0, 5).join(", ")}.` : "",
    ]
      .filter(Boolean)
      .join(" ");
  }

  const views = (c: ThumbCandidate) => (typeof c.views === "number" ? int(c.views) : "—");
  const line = (c: ThumbCandidate, i: number) =>
    `${i + 1}. ${clean(c.title, 110)} | ${clean(c.channel ?? "—", 50)} | ${views(c)} views${c.published ? ` | ${clean(shortDate(c.published) || c.published, 20)}` : ""}${c.duration ? ` | ${clean(c.duration, 12)}` : ""}`;
  return {
    raw: { keyword, location, results: candidates.length, saved: saved.map((x) => x.k), searched: found.at },
    summary: {
      headline: `${plural(candidates.length, "most-viewed YouTube video")} for “${clean(keyword, 60)}”${saved.length ? ` · saved ${plural(saved.length, "template")}` : ""}`,
      table: {
        columns: ["#", "Title", "Channel", "Views"],
        rows: candidates.slice(0, 8).map((c, i) => [i + 1, clean(c.title, 80), clean(c.channel ?? "—", 40), views(c)]),
      },
      note: [
        fitLines([
          saveNote,
          `Most-viewed first (YouTube's own ranking for the keyword, re-sorted by views — views, not click-through rate). Chat cannot see the thumbnails.${saved.length ? "" : " To keep some as Thumb AI templates, call thumbnail_discover again with the same keyword and save_as_templates: [numbers] — no new search."}`,
        ].filter(Boolean), 900),
        asData("YOUTUBE RESULTS (title | channel | views | published | length)", candidates.map(line).join("\n"), 2600),
      ].join("\n"),
      link: { href: THUMBS, label: "Open Thumb AI" },
    },
    export: {
      title: `Most-viewed YouTube videos for ${keyword}`,
      headers: ["#", "Title", "Channel", "Views", "Published", "Length", "Video", "Thumbnail"],
      rows: candidates.map((c, i) => [i + 1, c.title, c.channel ?? "", c.views ?? null, c.published ?? "", c.duration ?? "", c.videoUrl, c.thumbnail]),
    },
  };
});

export const creativeTools: ToolDefinition[] = [
  carouselEditTool,
  carouselRepaintTool,
  carouselPdfTool,
  carouselZipTool,
  thumbnailCustomiseTool,
  thumbnailMoreTool,
  thumbnailDiscoverTool,
];
