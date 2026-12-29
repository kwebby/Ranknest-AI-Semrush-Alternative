/**
 * What's being written in the composer, kept outside the page (../kept). So none of these loses anything:
 * leaving the page, or reloading it, with changes that aren't saved; a save that fails; a save that's
 * still running when more is written, or when the page is left; and a paid result that arrives late.
 *
 * Each piece of work keeps one id, whatever draft it's saved as, and everything that arrives late uses
 * that. The draft's own id is picked before its first save. So sending that save again, after its answer
 * was lost, can't make a second draft. A later save says which version it was written from, so it never
 * replaces newer work from somewhere else, or brings back a deleted draft, without asking.
 */

import type { XDraft } from "@/lib/x/types";
import { Kept, newId } from "../kept";
import { NO_PLAN, planTyped, type Plan } from "../logic";
import { shortMark, takeWhen } from "../paid";
import { read, send } from "../send";
import {
  blank, bodyMark, canSave, contentMark, contentOf, draftBody, hasAnything, hasPicture, nameOf, pictureAt, savedOf, withAnother, withPicture, type Content, type Saved,
} from "./content";
import { docs } from "./docBox";
import type { ComposeMode } from "./SourceRail";

export interface Work {
  readonly id: string;
  /** The draft it's saved as. Different only once it has been saved as a new one instead. */
  readonly draftId: string;
  readonly property: string;
  /** How the composer was opened (its address after "?"), so coming back the same way finds it again. */
  readonly from: string;
  readonly content: Content;
  /** Its mark (contentMark) when it was last saved, or opened. Anything else is unsaved. */
  readonly base: string;
  /** Null until its first save. */
  readonly saved: Saved | null;
  /** Nothing has been done to it yet, so a template or idea can still fill it in. */
  readonly fresh: boolean;
  readonly saving: boolean;
  /** Saves that may have worked, though their answer never came back. */
  readonly tried: readonly string[];
  readonly changedAt: number;
  readonly note: string | null;
  readonly problem: Problem | null;
  /** False when unsaved changes couldn't be copied to the browser's storage, so a reload would lose them. */
  readonly copied: boolean;
}

/** Why it isn't saved. Only "failed" can simply be tried again. */
export type Problem =
  | { readonly kind: "failed" | "gone"; readonly reason: string }
  | { readonly kind: "changed"; readonly reason: string; readonly theirs: XDraft };

export const works = new Kept<Work>("seofy.xmaster.unsaved.");

export const isUnsaved = (w: Work): boolean => contentMark(w.content) !== w.base && hasAnything(w.content);

/** Each page that shows a piece of work, and each paid result on its way to one. Neither may lose it. */
const holds = new Set<{ id: string }>();

/** Keeps work until what this returns is called: by a page that shows it, or until a paid result arrives. */
export function holdWork(id: string): () => void {
  const mine = { id };
  holds.add(mine);
  return () => {
    if (holds.delete(mine)) tidy(id);
  };
}

/** Lets go of work that nobody needs: it's all saved, no page shows it, and nothing is coming for it. A save that didn't work is never let go unsaid. */
function tidy(id: string): void {
  const w = works.get(id);
  if (w && !w.saving && !w.problem && !isUnsaved(w) && ![...holds].some((h) => h.id === id)) works.remove(id);
}

/* ------------------------------------------------------------------ the browser's copy */

/** Keeps the browser's copy the same as what's unsaved. */
function copy(w: Work): Work {
  let copied = true;
  if (isUnsaved(w)) {
    const { id, draftId, property, from, content, base, saved, tried, changedAt } = w;
    copied = works.copy(id, { id, draftId, property, from, content, base, saved, tried, changedAt });
  } else works.clearCopy(w.id);
  return copied === w.copied ? w : { ...w, copied };
}
const change = (id: string, next: (w: Work) => Work): Work | null => works.change(id, (w) => copy(next(w)));

const isPart = (p: unknown): boolean => {
  const x = p as { id?: unknown; text?: unknown; images?: unknown; rest?: unknown } | null;
  return !!x && typeof x.id === "string" && typeof x.text === "string" && Array.isArray(x.images) && !!x.rest && typeof x.rest === "object";
};

function isCopy(x: unknown): x is Pick<Work, "id" | "draftId" | "property" | "from" | "content" | "base" | "saved" | "tried" | "changedAt"> {
  const w = x as Partial<Work> | null;
  const c = w?.content as Partial<Content> | undefined;
  return (
    !!w && [w.id, w.draftId, w.property, w.from, w.base].every((s) => typeof s === "string") && typeof w.changedAt === "number" && Array.isArray(w.tried) &&
    !!c && ["post", "thread", "video"].includes(String(c.mode)) && typeof c.title === "string" && isPart(c.post) && Array.isArray(c.parts) && c.parts.every(isPart) &&
    !!c.video && isPart({ id: "", text: c.video.script, images: c.video.images, rest: c.video.rest }) && typeof c.video.hook === "string" && typeof c.video.showcase === "string" &&
    Array.isArray(c.tail) && !!c.plan && typeof c.plan.field === "string" && (w.saved === null || typeof w.saved?.updatedAt === "string")
  );
}

/** Brings back what a reload left in the browser's storage. Not while a page is being drawn. */
export function restoreWork(property: string): void {
  for (const x of works.copies()) {
    // What's in memory is always newer than its copy.
    if (!isCopy(x) || x.property !== property || works.get(x.id)) continue;
    works.put({ ...x, fresh: false, saving: false, note: null, problem: null, copied: true });
  }
}

/** A profile's unsaved work, newest first. Also anything whose save didn't work, even if nothing in it had changed. */
export const unsavedWork = (property: string): Work[] =>
  works.all().filter((w) => w.property === property && (w.saving || w.problem || isUnsaved(w))).sort((a, b) => b.changedAt - a.changedAt);

/* ------------------------------------------------------------------ opening */

function put(w: Pick<Work, "draftId" | "property" | "from" | "content" | "saved"> & { id?: string }, fresh: boolean): string {
  for (const other of works.all()) tidy(other.id);
  return works.put({ ...w, id: w.id ?? newId(), base: contentMark(w.content), fresh, saving: false, tried: [], changedAt: Date.now(), note: null, problem: null, copied: true }).id;
}

/** Something new. Nothing is saved until the user saves it. */
export const startWork = (property: string, from: string, content: Content): string => put({ draftId: newId(), property, from, content, saved: null }, true);

/** A saved draft. If this version is already here, its posts keep their ids: a picture may be on its way to one. */
export function openDraft(from: string, d: XDraft): string {
  const here = works.all().find((w) => w.draftId === d.id && w.property === d.property && (w.saving || isUnsaved(w) || w.saved?.updatedAt === d.updatedAt));
  if (here) return here.id;
  // One with nothing unsaved in it, which is only here to say that its save didn't work, is out of date now.
  // Never one that a page shows, or that a paid result is on its way to.
  for (const w of works.all()) {
    if (w.draftId === d.id && w.property === d.property && w.problem && !isUnsaved(w) && ![...holds].some((h) => h.id === w.id)) works.remove(w.id);
  }
  return put({ draftId: d.id, property: d.property, from, content: contentOf(d), saved: savedOf(d) }, false);
}

/** Fills in something new with the template or idea it was opened for, unless it has been changed already. */
export const seedWork = (id: string, fill: (c: Content) => Content): void => {
  change(id, (w) => {
    if (!w.fresh) return w;
    const content = fill(w.content);
    return { ...w, content, base: contentMark(content), fresh: false };
  });
};

/** Null when that draft isn't there, undefined when the app can't say. */
export async function fetchDraft(property: string, id: string): Promise<XDraft | null | undefined> {
  const j = await read<{ draft: XDraft | null }>(`/api/x/drafts?property=${encodeURIComponent(property)}&id=${encodeURIComponent(id)}`);
  return j && "draft" in j ? j.draft : undefined;
}

const changed = (theirs: XDraft): Problem => ({ kind: "changed", reason: "This draft was changed somewhere else, so yours isn't saved.", theirs });
const GONE: Problem = { kind: "gone", reason: "This draft was deleted, so nothing was saved." };

/** The app's version is one of our own saves. If nothing has been written since, nothing is unsaved. */
function adopt(w: Work, draft: XDraft): Work {
  const saved = savedOf(draft);
  const same = bodyMark(draftBody(w.content, saved)) === bodyMark(draft) && (!w.content.title || w.content.title === draft.title);
  return { ...w, saved, base: same ? contentMark(w.content) : w.base, tried: same ? [] : w.tried };
}

/** Unsaved changes that are back on screen may be to a draft that has been changed, deleted or even saved since. */
export async function checkWork(id: string): Promise<void> {
  const before = works.get(id);
  if (!before || before.saving || (!before.saved && !before.tried.length)) return;
  const draft = await fetchDraft(before.property, before.draftId);
  if (draft === undefined) return;
  change(id, (w) => {
    // A save since then knows better.
    if (w.saving || w.problem || w.draftId !== before.draftId || w.saved?.updatedAt !== before.saved?.updatedAt) return w;
    if (!draft) return w.saved ? { ...w, problem: GONE } : w;
    if (draft.updatedAt === w.saved?.updatedAt) return w;
    return w.tried.includes(bodyMark(draft)) ? adopt(w, draft) : { ...w, problem: changed(draft) };
  });
}

/* ------------------------------------------------------------------ changing */

export function editWork(id: string, next: (c: Content) => Content, note?: string | null): void {
  change(id, (w) => {
    const content = next(w.content);
    return { ...w, content, fresh: w.fresh && contentMark(content) === w.base, changedAt: Date.now(), note: note === undefined ? w.note : note };
  });
}

export const noteWork = (id: string, note: string | null): void => void change(id, (w) => ({ ...w, note }));

/* ---- paid results. The app keeps each one until it's told that it's safe here (../paid). */

/** Where something written goes: the work it was asked for, and what that was like then. */
export interface AskedWriting {
  readonly id: string;
  readonly mode: ComposeMode;
  readonly mark: string;
}
/** Where a picture goes: the post it was asked for, and the picture it had then. */
export interface AskedPicture {
  readonly id: string;
  readonly part: string;
  readonly had: string;
}

export const askWriting = (w: Work): AskedWriting => ({ id: w.id, mode: w.content.mode, mark: shortMark(contentMark(w.content)) });
export const askPicture = (w: Work, part: string): AskedPicture => ({ id: w.id, part, had: shortMark(pictureAt(w.content, part) ?? "") });

// As a request's `place`: only ids and marks.
export const writingPlace = (a: AskedWriting): string => `write ${a.id} ${a.mode} ${a.mark}`;
export const picturePlace = (a: AskedPicture): string => `picture ${a.id} ${a.part} ${a.had}`;
export function writingFrom(place: string | null): AskedWriting | null {
  const [kind, id, mode, mark] = (place ?? "").split(" ");
  return kind === "write" && mark && (mode === "post" || mode === "thread" || mode === "video") ? { id, mode, mark } : null;
}
export function pictureFrom(place: string | null): AskedPicture | null {
  const [kind, id, part, had] = (place ?? "").split(" ");
  return kind === "picture" && had ? { id, part, had } : null;
}

/** Says a result is taken once a reload can't lose it: it's saved, or this browser has a copy. Throwing it away is the user's choice. */
function takeInWork(property: string, job: string | undefined, id: string): void {
  if (!job) return;
  takeWhen(property, job, works, () => {
    const w = works.get(id);
    return !w || w.copied || !isUnsaved(w);
  });
}

/**
 * Something written, for the work it was asked for. On screen, it goes straight in. If that page has been
 * left, it's only put in if nothing has changed since. Otherwise it goes in what's on screen, if that's
 * empty, or becomes separate unsaved work. So it neither replaces newer words nor is lost, even if what it
 * was for has been discarded. `job` is its paid job, and separate work is made once for each.
 */
export function landResult(o: {
  property: string;
  asked: AskedWriting;
  job?: string;
  /** Where it was asked for, if this page asked and that's still on screen. */
  still: string | null;
  onScreen: string | null;
  next: (c: Content) => Content;
  note: string | null;
}): void {
  const { property, asked, job } = o;
  const w = works.get(asked.id);
  const screen = works.get(o.onScreen);
  const empty = screen && screen.property === property && !screen.saved && !screen.saving && !hasAnything(screen.content) ? screen : null;
  let into: string;
  if (w && w.property === property && (w.id === o.still || shortMark(contentMark(w.content)) === asked.mark)) {
    editWork(w.id, o.next, o.note);
    into = w.id;
  } else if (job && works.get(job)) {
    into = job;
  } else if (empty) {
    editWork(empty.id, (c) => o.next({ ...c, mode: asked.mode }), o.note);
    into = empty.id;
  } else {
    into = put({ id: job, draftId: newId(), property, from: w?.from ?? "", content: blank(asked.mode), saved: null }, true);
    editWork(into, o.next, o.note);
  }
  takeInWork(property, job, into);
}

/** Pictures whose post isn't there any more, or has a different picture now. Until one is used or dismissed, the app keeps it. */
export interface Offer {
  /** Its paid job. */
  readonly id: string;
  readonly property: string;
  readonly url: string;
}
export const offers = new Kept<Offer>("seofy.xmaster.offered.");

/** A picture that was made, for the post it was asked for. It never replaces one that was added since. */
export function landMade(property: string, asked: AskedPicture | null, url: string, job?: string): void {
  const w = asked && works.get(asked.id);
  if (w && w.property === property) {
    if (hasPicture(w.content, url)) return takeInWork(property, job, w.id);
    const now = pictureAt(w.content, asked.part);
    const content = !now || shortMark(now) === asked.had ? withPicture(w.content, asked.part, url) : null;
    if (content) {
      editWork(w.id, () => content);
      return takeInWork(property, job, w.id);
    }
  }
  if (job) offers.put({ id: job, property, url });
  else if (w) noteWork(w.id, "That post has changed, so its picture wasn't added. Pictures made here are in Media.");
}

/** Adds a picture that was offered. False if it's a video, which has none. */
export function acceptOffer(offer: Offer, id: string): boolean {
  const w = works.get(id);
  const content = w && w.property === offer.property && (hasPicture(w.content, offer.url) ? w.content : withAnother(w.content, offer.url));
  if (!content) return false;
  editWork(id, () => content);
  offers.remove(offer.id);
  takeInWork(offer.property, offer.id, id);
  return true;
}

/** A picture for one post, whatever is on screen by now. */
export function landPicture(id: string, part: string, url: string | null): void {
  const w = works.get(id);
  if (!w) return;
  const content = withPicture(w.content, part, url);
  if (content) editWork(w.id, () => content);
  else if (url) noteWork(w.id, "That post isn't here any more, so its picture wasn't added. Pictures made here are in Media.");
}

/** Once every save that's on its way for a profile has ended. */
export const savesEnded = async (property: string): Promise<void> =>
  void (await Promise.all([...saves].filter(([id]) => works.get(id)?.property === property).map(([, save]) => save)));

/** Throws unsaved changes away, because the user asked to. */
export const discardWork = (id: string): void => works.remove(id);

/** A draft was deleted, and any unsaved changes to it with it. */
export function discardDraftWork(property: string, draftId: string): void {
  restoreWork(property);
  for (const w of works.all()) if (w.property === property && w.draftId === draftId) works.remove(w.id);
}

export function discardProfileWork(property: string): void {
  docs.remove(property);
  for (const o of offers.all()) if (o.property === property) offers.remove(o.id);
  restoreWork(property);
  for (const w of works.all()) if (w.property === property) works.remove(w.id);
}

/* ------------------------------------------------------------------ saving */

type Answer = { draft?: XDraft; error?: string };

const post = (w: Work, body: ReturnType<typeof draftBody>, score: unknown) =>
  send<Answer>("POST", "/api/x/drafts", { id: w.draftId, property: w.property, ...(w.saved ? { expect: w.saved.updatedAt } : { create: true }), ...body, score });

/** What to tell each composer when a save works. */
const savedListeners = new Set<(saved: { id: string; property: string; name: string; seq: number }) => void>();
export function onSaved(listener: (saved: { id: string; property: string; name: string; seq: number }) => void): () => void {
  savedListeners.add(listener);
  return () => void savedListeners.delete(listener);
}

const MAYBE_SAVED = "RanknestAI didn't answer, so this may not be saved. Check that it's still running, then save again.";

const clock = (field: string) => field.slice(11, 16);
const saves = new Map<string, Promise<void>>();

/**
 * Saves it as it is now. One save at a time, whichever page asked for it, and it still finishes properly
 * if that page is left. Anything written meanwhile stays, unsaved.
 */
export function saveWork(id: string, score: object | null = null): Promise<void> {
  const save = saves.get(id) ?? saveNow(id, score).finally(() => void saves.delete(id));
  saves.set(id, save);
  return save;
}

async function saveNow(id: string, score: object | null): Promise<void> {
  const start = works.get(id);
  if (!start || start.saving || !canSave(start.content)) return;
  const sent = start.content;
  if (sent.plan.field && !sent.plan.iso) {
    change(id, (w) => ({ ...w, note: null, problem: { kind: "failed", reason: "Nothing was saved, because that isn't a real date and time. Choose another, or clear it." } }));
    return;
  }
  let body = draftBody(sent, start.saved);
  const mark = bodyMark(body);
  let now = change(id, (w) => ({ ...w, saving: true, note: null, problem: null, tried: [...w.tried, mark] }))!;
  let r = await post(now, body, score);
  // An earlier save may have worked without its answer getting back. That's still ours, so carry on from it.
  const found = !r.ok && r.status === 409 ? r.data?.draft : undefined;
  if (found && now.tried.includes(bodyMark(found))) {
    const ours = change(id, (w) => ({ ...w, saved: savedOf(found) }));
    if (ours) {
      now = ours;
      body = draftBody(sent, now.saved);
      r = await post(now, body, score);
    }
  }
  const draft = r.ok ? r.data.draft : undefined;
  change(id, (w) => {
    if (!draft) {
      const theirs = r.ok ? undefined : r.data?.draft;
      const gone = !r.ok && r.status === 404 && r.data?.error === "gone";
      const problem: Problem =
        r.status === 409 && theirs ? changed(theirs)
          : gone ? GONE
          : { kind: "failed", reason: r.status === 0 ? MAYBE_SAVED : `Not saved. ${r.reason ?? "Try again."}` };
      return { ...w, saving: false, problem };
    }
    const saved = savedOf(draft);
    // The box shows what was really saved, unless it has been changed meanwhile.
    const content = w.content.plan === sent.plan ? { ...w.content, plan: saved.plan } : w.content;
    const base = contentMark({ ...sent, plan: saved.plan });
    // A time that doesn't exist. (A box filled in before the Mac changed time zone isn't one.)
    const moved = sent.plan.iso === saved.plan.iso && saved.plan.field !== sent.plan.field && planTyped(sent.plan.field).iso === sent.plan.iso;
    const note = [
      `Saved as #${draft.seq}.`,
      moved ? `It's planned for ${clock(saved.plan.field)}, because the clocks go forward and ${clock(sent.plan.field)} doesn't happen that day.` : "",
      contentMark(content) === base ? "" : "Your newer changes aren't saved yet.",
    ].filter(Boolean).join(" ");
    return { ...w, saving: false, saved, content, base, tried: [], note, problem: null };
  });
  if (draft) for (const listener of [...savedListeners]) listener({ id, property: start.property, name: nameOf(sent), seq: draft.seq });
  tidy(id);
}

/** The newer version's planned time, unless the user chose one here. So replacing it can't move it back on the calendar. */
export function newerPlan(w: Work): Plan | null {
  if (w.problem?.kind !== "changed") return null;
  const { plan } = savedOf(w.problem.theirs);
  const chosen = w.content.plan.field !== (w.saved?.plan.field ?? "");
  return chosen || plan.iso === w.content.plan.iso ? null : plan;
}

/**
 * Replaces the version that was saved somewhere else, with its words and pictures. Its time and status stay
 * (see newerPlan). Only for that very version: if it changes again, this asks again.
 */
export async function replaceTheirs(id: string, score: object | null = null): Promise<void> {
  change(id, (w) => {
    if (w.problem?.kind !== "changed" || w.saving) return w;
    const plan = newerPlan(w);
    return { ...w, saved: savedOf(w.problem.theirs), problem: null, ...(plan ? { content: { ...w.content, plan } } : {}) };
  });
  await saveWork(id, score);
}

/** Saves it as a new draft, when the one it was for has been changed or deleted. That one is left alone. */
export async function saveAsNewDraft(id: string, score: object | null = null): Promise<void> {
  change(id, (w) => (w.saving ? w : { ...w, draftId: newId(), saved: null, base: "", tried: [], problem: null }));
  await saveWork(id, score);
}

/** A new time in the box. Going back to the saved one keeps its exact moment. */
export const planWork = (id: string, field: string): void =>
  editWork(id, (c) => ({ ...c, plan: planTyped(field, [works.get(id)?.saved?.plan, c.plan].find((p: Plan | undefined) => p?.field === field) ?? NO_PLAN) }));
