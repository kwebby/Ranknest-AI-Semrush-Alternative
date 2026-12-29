/**
 * What AI chat did to a carousel, followed live by an open carousel editor.
 *
 * AI chat's creative tools change saved carousels (lib/ai/tools/creative.ts): carousel_edit
 * rewrites, adds, removes and moves slides, carousel_repaint paints them. The editor
 * (lib/carousels/useCarousels.ts) holds its own copy and autosaves it 800 ms after each change. A
 * creative tool's result card (a run `artifact` carrying `carousel`, lib/ai/agent/protocol.ts) is
 * followed here, from ChatRunProvider: "carousel:changed" `{ id, slides? }` on the window. The
 * editor saves its own pending edits first, then reads the carousel again and merges it
 * (mergeCarousel below):
 *  - a slide only AI chat changed takes AI chat's version (a repaint's new image shows at once);
 *  - what the user changed and has not saved yet elsewhere is kept;
 *  - a slide (or setting) both changed is a conflict: the user's version stays on screen, AI
 *    chat's stays saved (savePayload sends the saved one for it), and a notice offers to show AI
 *    chat's version or keep theirs.
 * The server refuses an autosave made from an older copy (PUT /api/carousels/<id> `ifUpdatedAt` →
 * 409 with the stored carousel), so the editor merges then too, event or not.
 *
 * Replayed events change nothing: the editor merges against the copy it last synced, and a
 * carousel nobody changed since reads back the same.
 *
 * No React; `dispatch` and the path are injectable so the tests drive it without a browser.
 */

import { mergeFields, sameJson } from "@/lib/flow/merge";

/** Fired on window with `{ id, slides? }` when AI chat changed a carousel. */
export const CAROUSEL_CHANGED = "carousel:changed";

export interface CarouselChange {
  id: string;
  slides?: string[];
}

export interface CarouselLiveDeps {
  dispatch: (name: string, detail: unknown) => void;
  path: () => string;
}

const browserDeps = (): CarouselLiveDeps => ({
  dispatch: (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail })),
  path: () => window.location.pathname,
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The carousel editor's page (/ai/carousels/<id>; the setup page swaps to the editor in place). */
export const CAROUSELS_PATH = "/ai/carousels";

/** Tell an open carousel editor what a creative tool changed. Never throws. */
export function followCarouselChange(change: CarouselChange | null | undefined, deps: CarouselLiveDeps = browserDeps()): void {
  try {
    if (!change || typeof change.id !== "string" || !UUID_RE.test(change.id)) return;
    if (!deps.path().startsWith(CAROUSELS_PATH)) return;
    const slides = Array.isArray(change.slides) ? [...new Set(change.slides.filter((s) => typeof s === "string" && s))] : undefined;
    deps.dispatch(CAROUSEL_CHANGED, { id: change.id, ...(slides?.length ? { slides } : {}) });
  } catch {
    // A courtesy: the editor's next save is refused as stale anyway, and it reads the carousel then.
  }
}

/* ───────────────────────────── merging a re-read carousel ───────────────────────────── */

type Obj = Record<string, unknown>;

export interface SlideLike {
  id: string;
  status?: string;
  [key: string]: unknown;
}

export interface CarouselLike {
  id: string;
  slides: SlideLike[];
  updatedAt?: string;
  [key: string]: unknown;
}

/** The settings a carousel's toolbar changes, each one decided on its own. */
export const DOC_FIELDS = ["title", "presetId", "ratio", "quality", "brand", "credit"] as const;

/**
 * A slide's copy is one piece (a headline changed by AI chat next to a body the user rewrote is
 * a conflict, not a mix), and so is its art: a repaint's image next to the user's new headline
 * is not — the image shows and the headline stays (the editor marks the prompt "edits not applied").
 */
const SLIDE_GROUPS = [
  ["headline", "body", "visual"],
  // `madeFrom` is what its image was made from, so it always goes with that image.
  ["imageUrl", "madeFrom", "imagePrompt", "status", "error", "refImage"],
];
/** Position is the list's business; `index` follows it. */
const SLIDE_IGNORE = ["index"];

export interface CarouselConflicts {
  /** Slides (by id) both sides changed: the user's version is shown, the saved one kept. */
  slides: string[];
  /** Settings both sides changed. */
  fields: string[];
  /** Both sides added, removed or moved slides: nothing is saved until the user chooses. */
  structure: boolean;
}

export const noConflicts = (c: CarouselConflicts | null | undefined): boolean =>
  !c || (!c.slides.length && !c.fields.length && !c.structure);

/** The editor's transient "generating" is not a change anyone made: read it as the synced status. */
function settledSlide(slide: SlideLike, base: SlideLike | undefined): SlideLike {
  return slide.status === "generating" ? { ...slide, status: base?.status ?? "draft" } : slide;
}

const idsOf = (slides: SlideLike[]): string[] => slides.map((s) => s.id);
const sameIds = (a: string[], b: string[]): boolean => a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * Three-way merge of the editor's carousel (`local`) with the one just read (`server`), against
 * the copy the editor last synced (`base`). `conflicts` carries what is still unresolved from an
 * earlier merge. Returns the carousel to show, every conflict now open, and whether anything of
 * the server's was taken. Pure.
 */
export function mergeCarousel<T extends CarouselLike>(
  base: CarouselLike,
  local: T,
  server: CarouselLike,
  conflicts: CarouselConflicts | null = null,
): { doc: T; conflicts: CarouselConflicts; incoming: boolean } {
  const out: CarouselConflicts = {
    slides: (conflicts?.slides ?? []).filter((id) => server.slides.some((s) => s.id === id)),
    fields: [...(conflicts?.fields ?? [])],
    structure: !!conflicts?.structure,
  };
  let incoming = false;
  const doc: Obj = { ...local };

  for (const f of DOC_FIELDS) {
    const l = local[f];
    const b = base[f];
    const s = server[f];
    // An open conflict ends only when both sides agree (or the user chooses): `base` has moved
    // on to the saved version, so "the server did not change it" no longer means "nobody did".
    if (out.fields.includes(f)) {
      if (sameJson(l, s)) out.fields = out.fields.filter((x) => x !== f);
      continue;
    }
    if (sameJson(s, b) || sameJson(s, l)) continue;
    if (!sameJson(l, b)) {
      out.fields.push(f);
      continue;
    }
    doc[f] = s;
    incoming = true;
  }

  const baseById = new Map(base.slides.map((s) => [s.id, s]));
  const serverById = new Map(server.slides.map((s) => [s.id, s]));
  const localById = new Map(local.slides.map((s) => [s.id, s]));
  const baseIds = idsOf(base.slides);
  const localIds = idsOf(local.slides);
  const serverIds = idsOf(server.slides);

  // Which list of slides wins: the side that did not add, remove or move any.
  let order: string[];
  if (out.structure) {
    // Still open from an earlier read: the user's list stays until both lists agree again.
    order = localIds;
    if (sameIds(localIds, serverIds)) out.structure = false;
  } else if (sameIds(serverIds, baseIds) || sameIds(serverIds, localIds)) order = localIds;
  else if (sameIds(localIds, baseIds)) order = serverIds;
  else {
    out.structure = true;
    order = localIds;
  }
  if (order === serverIds) {
    // A slide AI chat removed that the user changed meanwhile is not dropped without asking.
    for (const id of localIds) {
      if (serverById.has(id)) continue;
      const l = localById.get(id)!;
      const b = baseById.get(id);
      if (b && !sameJson({ ...settledSlide(l, b), index: 0 }, { ...b, index: 0 })) {
        out.structure = true;
        order = localIds;
        break;
      }
    }
    if (order === serverIds) incoming = true;
  } else if (!out.structure && !sameIds(serverIds, localIds)) {
    // The user's list wins; a slide they removed that AI chat changed is not dropped either.
    for (const id of baseIds) {
      if (localById.has(id)) continue;
      const s = serverById.get(id);
      const b = baseById.get(id);
      if (s && b && !sameJson({ ...s, index: 0 }, { ...b, index: 0 })) {
        out.structure = true;
        break;
      }
    }
  }

  const slides: SlideLike[] = [];
  for (const id of order) {
    const l = localById.get(id);
    const s = serverById.get(id);
    const b = baseById.get(id);
    if (!l) {
      if (s) slides.push(s);
      continue;
    }
    if (!s) {
      slides.push(l);
      continue;
    }
    const settled = settledSlide(l, b);
    if (out.slides.includes(id)) {
      if (sameJson({ ...settled, index: 0 }, { ...s, index: 0 })) out.slides = out.slides.filter((x) => x !== id);
      slides.push(l);
      continue;
    }
    const m = mergeFields(b ?? settled, settled, s, { groups: SLIDE_GROUPS, ignore: SLIDE_IGNORE });
    if (m.conflicts.length) {
      out.slides.push(id);
      slides.push(l);
      continue;
    }
    if (m.incoming) incoming = true;
    // A slide still painting here keeps its spinner until the editor's own answer lands.
    slides.push(l.status === "generating" && m.merged.imageUrl === b?.imageUrl ? { ...m.merged, status: "generating" } : m.merged);
  }
  doc.slides = slides.map((s, i) => (s.index === i ? s : { ...s, index: i }));
  if (server.updatedAt) doc.updatedAt = server.updatedAt;
  return { doc: doc as T, conflicts: out, incoming };
}

/**
 * What an autosave sends while conflicts are open: the editor's carousel with the saved version
 * of every conflicting slide and setting, so AI chat's stays saved until the user chooses.
 * Null while the slide list itself is in conflict: nothing is saved then.
 */
export function savePayload<T extends CarouselLike>(local: T, base: CarouselLike | null, conflicts: CarouselConflicts | null): T | null {
  const settled = { ...local, slides: local.slides.map((s) => settledSlide(s, base?.slides.find((b) => b.id === s.id))) } as T;
  if (noConflicts(conflicts) || !base) return settled;
  if (conflicts!.structure) return null;
  const out: Obj = { ...settled };
  for (const f of conflicts!.fields) out[f] = base[f];
  const saved = new Map(base.slides.map((s) => [s.id, s]));
  out.slides = settled.slides.map((s, i) => {
    if (!conflicts!.slides.includes(s.id)) return s;
    const b = saved.get(s.id);
    return b ? { ...b, index: i } : s;
  });
  return out as T;
}

/**
 * "Show AI chat's version": the editor's carousel with the saved version of everything in
 * conflict (the whole saved carousel when the slide list was).
 */
export function takeSaved<T extends CarouselLike>(local: T, base: CarouselLike, conflicts: CarouselConflicts): T {
  if (conflicts.structure) return { ...local, ...base, slides: base.slides.map((s) => ({ ...s })) } as T;
  return savePayload(local, base, { ...conflicts, structure: false }) ?? local;
}
