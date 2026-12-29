/**
 * Makes a thumbnail's paid images, for Thumb AI's page and for AI chat. Server-only.
 *
 * Nobody pays twice for the same thumbnail, and no paid image is lost:
 *
 *  - A run is registered before anything is awaited, so two requests at the same moment start one. An
 *    identical request joins it and gets its result. A project has one run at a time: a different request
 *    for it is refused, and nothing is paid.
 *  - A new thumbnail has no project to be found by, so it's also found by what it is (`aboutOf`): its
 *    site, headline, subtitle and template. While one is being made, the page is sent to it instead of
 *    making another, and AI chat joins it.
 *  - A request that arrives during a run but only gets here after it has ended (`thumbArrival`) gets that
 *    run's result.
 *  - Each image is kept on disk as soon as it arrives (lib/ai/paid-images), and is then saved as a
 *    variation, before the next one is paid for. Saving it again is free, and never makes a second copy.
 *  - It ends at the first image that may have been charged for, or that couldn't be saved. A person has to
 *    say yes, or save it, before that project pays for another one. It never tries again by itself.
 */

import {
  PaidRefused,
  checkPaid,
  deleteKept,
  keptCount,
  openKept,
  requestKey,
  waitingImages,
  type PaidImage,
  type PaidOwner,
  type WaitingImage,
} from "@/lib/ai/paid-images";
import { saveThumbFile } from "./files";
import { problemOf, renderVariants, type ThumbProblem, type ThumbSave } from "./generate";
import { addVariants, claimProjectProperty, getProject, placeVariant, projectSite, replaceVariant, saveProject, setProjectStatus } from "./projects-store";
import { VARIANT_HINTS } from "./prompt";
import { listThumbTemplates } from "./templates-store";
import type { ThumbSpec, ThumbVariant, VariantMeta } from "./types";

/** Why nothing was started, or nothing was changed. Nothing was paid for. */
export class ThumbRefused extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly more: {
      /** What `tryAgain` has to be, to say yes to paying again. */
      token?: string;
      /** The project to look at, such as the one that's being made. */
      projectId?: string;
    } = {},
  ) {
    super(message);
    this.name = "ThumbRefused";
  }
}

const refusedBy = (err: unknown): unknown =>
  err instanceof PaidRefused
    ? new ThumbRefused(err.code, err.message, { not_kept: 404, cannot_check: 500, cannot_keep: 500, image_not_downloaded: 502 }[err.code as string] ?? 409, err.token ? { token: err.token } : {})
    : err;

/** Whatever this does throws ThumbRefused in place of PaidRefused. */
function check<T>(run: () => T): T {
  try {
    return run();
  } catch (err) {
    throw refusedBy(err);
  }
}

export interface ThumbResult {
  projectId: string;
  seq: number | null;
  /** The site the project belongs to. */
  site: string | null;
  /** How many were asked for, and what was made and saved. */
  asked: number;
  made: ThumbVariant[];
  errors: string[];
  /** How many had been tried when Stop was pressed. */
  stoppedAt: number | null;
  problem: ThumbProblem | null;
  provider: string;
  model: string;
}

/** A run that's going on, as whoever asks about it may see it. */
export interface ThumbRun {
  /** Null until a new thumbnail has been saved. */
  readonly projectId: string | null;
  readonly seq: number | null;
  readonly by: "page" | "chat";
  readonly asked: number;
  readonly done: Promise<ThumbResult>;
}

interface Run extends ThumbRun {
  projectId: string | null;
  seq: number | null;
  done: Promise<ThumbResult>;
  /** The same only for an identical request. */
  exact: string;
  /** Which thumbnail it is, whatever project it's in. Null when nothing says. */
  about: string | null;
}

/** On `globalThis`, because each route can have its own copy of this module. There's one server process. */
interface Runs {
  running: Set<Run>;
  /** One set for each request on its way here: the runs that have ended since it arrived. */
  arriving: Set<Set<Run>>;
  /** Kept images that are being saved now. */
  saving: Map<string, Promise<ThumbVariant>>;
}
const g = globalThis as typeof globalThis & { __ranknestThumbRuns?: Runs };
const runs: Runs = (g.__ranknestThumbRuns ??= { running: new Set(), arriving: new Set(), saving: new Map() });

/** Call this as soon as a request arrives, before anything is awaited, and always call `leave` at the end. */
export function thumbArrival(): { ended: ReadonlySet<unknown>; leave: () => void } {
  const ended = new Set<Run>();
  runs.arriving.add(ended);
  return { ended, leave: () => void runs.arriving.delete(ended) };
}

type About = { site: string | null; title: string; subtitle?: string | null; templateId?: string | null };

const words = (text: string | null | undefined): string => String(text ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/** Which thumbnail it is. Null with no words on it, when nothing says that two are the same. */
function aboutOf({ site, title, subtitle, templateId }: About): string | null {
  return words(title) || words(subtitle) ? JSON.stringify([site, words(title), words(subtitle), templateId ?? null]) : null;
}

/** The same JSON for the same settings, whatever order they're in. */
const inOrder = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(inOrder)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([, v]) => v !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, v]) => [k, inOrder(v)]),
        )
      : value;
const exactly = (...everything: unknown[]): string => requestKey([inOrder(everything)]);

/** Whether this thumbnail is being made now, by anyone, for this site. It pays for nothing. */
export function findThumbRun(about: About): ThumbRun | null {
  const wanted = aboutOf(about);
  return (wanted !== null && [...runs.running].find((r) => r.about === wanted)) || null;
}

/**
 * Why nothing more can be paid for on this project now, so nobody is asked for a price first: it's being
 * made already, a paid image is waiting to be saved, or somebody has to say yes on its page. Null when
 * nothing is in the way. It pays for nothing.
 */
export function thumbBlocked(projectId: string): ThumbRefused | null {
  const id = projectId.toLowerCase();
  try {
    for (const r of runs.running) if (r.projectId === id) throw busy(r);
    check(() => mayPay(id));
    return null;
  } catch (err) {
    if (err instanceof ThumbRefused) return err;
    throw err;
  }
}

/** The run of a project that's going on now. */
export const thumbRunOf = (projectId: string): ThumbRun | null => [...runs.running].find((r) => r.projectId === projectId) ?? null;

const busy = (run: Run): ThumbRefused =>
  new ThumbRefused(
    "already_generating",
    `This thumbnail is already being made${run.seq ? ` (#${run.seq})` : ""}, so a second one wasn't started or charged. Its images are saved as they're made.`,
    409,
    run.projectId ? { projectId: run.projectId } : {},
  );

interface Want {
  projectId: string | null;
  exact: string;
  about: string | null;
  /** AI chat can't open a page to look at the other one, so it joins it even if its settings differ. */
  joinAlike?: boolean;
}

/** The run to join, if there is one. Throws when there's one to wait for instead. Synchronous. */
function runFor(want: Want, ended: ReadonlySet<unknown>): Run | null {
  const alike = (r: Run) => r.exact === want.exact || (want.about !== null && r.about === want.about);
  for (const r of runs.running) {
    if (want.projectId && r.projectId === want.projectId) {
      if (r.exact === want.exact) return r;
      throw busy(r);
    }
    if (!alike(r)) continue;
    if (want.joinAlike || (!want.projectId && r.exact === want.exact)) return r;
    throw busy(r);
  }
  for (const r of ended as ReadonlySet<Run>) {
    if (r.exact === want.exact && (!want.projectId || r.projectId === want.projectId)) return r;
    if (want.joinAlike && alike(r)) return r;
  }
  return null;
}

/** Registers a run and starts it. Synchronous up to the first thing `work` awaits. */
function begin(run: Omit<Run, "done">, work: (run: Run) => Promise<ThumbResult>): Run {
  const started = run as Run;
  runs.running.add(started);
  started.done = Promise.resolve()
    .then(() => work(started))
    .finally(() => {
      // Together, so no request can see that it has ended but not find it.
      runs.running.delete(started);
      for (const ended of runs.arriving) ended.add(started);
    });
  // Whoever asked for it handles its error. Until then, it isn't an unhandled one.
  started.done.catch(() => undefined);
  return started;
}

/* ───────────────────────────── making images ───────────────────────────── */

/** What a run uses. AI chat passes its own, so its tests can replace them. */
export interface ThumbDeps {
  saveProject: typeof saveProject;
  getProject: typeof getProject;
  claimProperty: typeof claimProjectProperty;
  addVariants: typeof addVariants;
  /** Only for an image from a stand-in `render`, which keeps none. */
  replaceVariant: typeof replaceVariant;
  setStatus: typeof setProjectStatus;
  render: (opts: Parameters<typeof renderVariants>[0]) => Promise<
    Omit<Awaited<ReturnType<typeof renderVariants>>, "results"> & {
      results: { idx: number; imageUrl: string; prompt: string; meta: VariantMeta; kept?: PaidImage<ThumbSave> }[];
    }
  >;
  listTemplates: () => Promise<{ id: string; cover: string }[]>;
}

const REAL: ThumbDeps = {
  saveProject,
  getProject,
  claimProperty: claimProjectProperty,
  addVariants,
  replaceVariant,
  setStatus: setProjectStatus,
  render: renderVariants,
  listTemplates: listThumbTemplates,
};

export interface MakeThumbs {
  /** Null for a new thumbnail. */
  projectId: string | null;
  /** The site it's for, if it's new. */
  site: string | null;
  spec: ThumbSpec;
  count: number;
  by: "page" | "chat";
  /** The template's image, when that's already known. */
  templateCover?: string | null;
  /** Which composition to start from. The first one, unless it says. */
  firstHint?: number;
  /**
   * Adds to a saved project without saving `spec` on it, because it may have been changed on its page
   * since `spec` was read. If nothing is made, the project stays exactly as it was.
   */
  asSaved?: boolean;
  /** From the request's thumbArrival. */
  ended?: ReadonlySet<unknown>;
  /** Stops before the next image. The one being made still finishes, and is saved. */
  signal?: AbortSignal;
  onProgress?: (i: number, count: number) => void;
  /** Ends after this many failures in a row. */
  giveUpAfter?: number;
  /** The person's yes to paying again. */
  tryAgain?: string | null;
  /** AI chat joins a run of the same thumbnail, even if its other settings differ. */
  joinAlike?: boolean;
  /** Called once, at the end, when anything was made. */
  onMade?: (result: ThumbResult) => Promise<unknown> | unknown;
  deps?: Partial<ThumbDeps>;
}

/**
 * Starts making a thumbnail's images, or joins the run that's already making them. Nothing is awaited
 * before it's registered. Throws ThumbRefused, with nothing started, when another run has to end first,
 * or a person has to do something.
 */
export function makeThumbs(want: MakeThumbs): { joined: boolean; run: ThumbRun } {
  const { site, spec, count } = want;
  // The database takes an id in any case, and they're all one project.
  const projectId = want.projectId?.toLowerCase() ?? null;
  const exact = exactly("make", site, spec, count);
  const about = aboutOf({ site, title: spec.title, subtitle: spec.textStyle?.subtitle, templateId: spec.templateId });
  const running = runFor({ projectId, exact, about, joinAlike: want.joinAlike }, want.ended ?? new Set());
  if (running) return { joined: true, run: running };
  if (projectId) check(() => mayPay(projectId, want.tryAgain));
  return { joined: false, run: begin({ projectId, seq: null, by: want.by, asked: count, exact, about }, (run) => make(run, want, { ...REAL, ...want.deps })) };
}

const ownerOf = (projectId: string): PaidOwner => ({ tool: "thumb", id: projectId.toLowerCase() });

/** Refuses while an image that's already paid for is waiting to be saved, or somebody has to say yes first. */
function mayPay(projectId: string, tryAgain?: string | null): void {
  const kept = keptCount(ownerOf(projectId));
  if (kept) {
    throw new ThumbRefused(
      "images_waiting",
      `${kept === 1 ? "An image" : `${kept} images`} you've already paid for ${kept === 1 ? "is" : "are"} waiting to be saved here, so nothing new was started or paid for. Save ${kept === 1 ? "it" : "them"} first, which is free, or delete ${kept === 1 ? "it" : "them"}.`,
      409,
      { projectId },
    );
  }
  checkPaid(ownerOf(projectId), tryAgain);
}

async function coverOf(spec: ThumbSpec, deps: ThumbDeps): Promise<string | null> {
  if (!spec.templateId) return null;
  return (await deps.listTemplates()).find((t) => t.id === spec.templateId)?.cover ?? null;
}

async function make(run: Run, want: MakeThumbs, deps: ThumbDeps): Promise<ThumbResult> {
  const { spec, count, signal } = want;
  const asSaved = want.asSaved === true && want.projectId !== null;
  const saved = await (asSaved ? deps.getProject(want.projectId!) : deps.saveProject({ id: want.projectId, spec, status: "generating" })).catch(() => null);
  if (!saved) {
    if (asSaved) throw new ThumbRefused("not_found", "This thumbnail couldn't be read, so nothing was made or paid for. It may have been deleted, or the database isn't available.", 503);
    throw want.projectId
      ? new ThumbRefused("not_saved", "This thumbnail couldn't be saved, so nothing was made or paid for. It may have been deleted, or the database isn't available.", 503)
      : new ThumbRefused("db_unavailable", "The thumbnail could not be saved (the database is unavailable), so nothing was made or paid for.", 503);
  }
  run.projectId = saved.id;
  run.seq = saved.seq ?? null;

  const result: ThumbResult = {
    projectId: saved.id,
    seq: run.seq,
    site: null,
    asked: count,
    made: [],
    errors: [],
    stoppedAt: null,
    problem: null,
    provider: spec.provider,
    model: spec.modelId,
  };
  let failure: string | null = null;
  try {
    // The first site it's made for keeps it. A project from before can belong to another one.
    result.site = await deps.claimProperty(saved.id, want.site).catch(() => (want.projectId ? null : want.site));
    const templateCover = want.templateCover !== undefined ? want.templateCover : await coverOf(spec, deps);
    // Numbered after the ones it has, so a new batch is never mixed in with an older one.
    const startIdx = (saved.variants ?? []).reduce((max, v) => Math.max(max, v.idx + 1), 0);
    let failedInARow = 0;
    for (let i = 0; i < count; i++) {
      if (signal?.aborted) {
        result.stoppedAt = i;
        break;
      }
      want.onProgress?.(i, count);
      // One at a time, each with its own composition, and saved before the next one is paid for.
      const out = await deps
        .render({
          spec,
          templateCover,
          count: 1,
          startIdx: startIdx + i,
          hints: [VARIANT_HINTS[((want.firstHint ?? 0) + i) % VARIANT_HINTS.length]],
          keep: {
            projectId: saved.id,
            site: result.site,
            label: run.seq ? `thumbnail #${run.seq}` : "a thumbnail",
            tryAgain: i === 0 ? want.tryAgain : null,
            signal,
          },
        })
        .catch((err: unknown) => ({ results: [], errors: [`Variation ${startIdx + i + 1}: ${(err as Error).message}`], provider: spec.provider, model: spec.modelId, problem: undefined }));
      result.provider = out.provider ?? result.provider;
      result.model = out.model ?? result.model;
      const [image] = out.results;
      if (!image) {
        if (signal?.aborted && !out.problem) {
          result.stoppedAt = i;
          break;
        }
        result.errors.push(out.errors[0] ?? `Variation ${startIdx + i + 1}: no image came back`);
        if (out.problem) {
          result.problem = out.problem;
          break;
        }
        if (++failedInARow >= (want.giveUpAfter ?? Infinity)) break;
        continue;
      }
      failedInARow = 0;
      try {
        const variant = image.kept ? await saveThumb(saved.id, image.kept) : (await deps.addVariants(saved.id, out.results))[0];
        if (!variant) throw new ThumbRefused("save_failed", "The image was made but couldn't be saved.", 500);
        result.made.push(variant);
      } catch (err) {
        // Paid for, but not saved. Making more would only risk more of the same.
        const refused = err instanceof ThumbRefused ? err : null;
        const message = refused?.message ?? "The image was made but couldn't be saved.";
        result.errors.push(`Variation ${startIdx + i + 1}: ${message}`);
        result.problem = { code: refused?.code ?? "save_failed", message, started: true, ...(refused?.more.token ? { token: refused.more.token } : {}) };
        break;
      }
    }
  } catch (err) {
    failure = (err as Error).message || "generation_failed";
    result.errors.push(failure);
  } finally {
    const why = result.errors[0] ?? (result.stoppedAt !== null && !result.made.length ? "Stopped before any variation was made." : null);
    if (!asSaved || result.made.length) {
      await deps.setStatus(saved.id, result.made.length ? "ready" : "error", result.made.length ? why : (why ?? "generation_failed")).catch(() => undefined);
    }
  }
  if (result.made.length) {
    try {
      await want.onMade?.(result);
    } catch (err) {
      console.error("[thumbs] couldn't note a finished thumbnail:", String((err as Error)?.message ?? err).slice(0, 200));
    }
  }
  return result;
}

export interface RemakeThumb {
  projectId: string;
  variantId: string;
  spec: ThumbSpec;
  by: "page" | "chat";
  hint?: string;
  direction?: string;
  references?: string[];
  templateCover?: string | null;
  /** The image somebody agreed to replace, if that isn't the one it has now. A newer one is never replaced. */
  had?: string;
  ended?: ReadonlySet<unknown>;
  signal?: AbortSignal;
  tryAgain?: string | null;
  deps?: Partial<ThumbDeps>;
}

/** Makes one variation again, in its place, or joins the run that's already doing exactly that. As synchronous as makeThumbs. */
export function remakeThumb(want: RemakeThumb): { joined: boolean; run: ThumbRun } {
  const { spec, hint, direction, references } = want;
  const projectId = want.projectId.toLowerCase();
  const variantId = want.variantId.toLowerCase();
  const exact = exactly("remake", projectId, variantId, spec, hint ?? null, direction ?? null, references ?? []);
  const running = runFor({ projectId, exact, about: null }, want.ended ?? new Set());
  if (running) return { joined: true, run: running };
  check(() => mayPay(projectId, want.tryAgain));
  return { joined: false, run: begin({ projectId, seq: null, by: want.by, asked: 1, exact, about: null }, (run) => remake(run, { ...want, projectId, variantId }, { ...REAL, ...want.deps })) };
}

async function remake(run: Run, want: RemakeThumb, deps: ThumbDeps): Promise<ThumbResult> {
  const { projectId, variantId, spec, signal } = want;
  // All of this is found before anything is paid for, so no paid image has nowhere to go.
  const [project, owner] = await Promise.all([getProject(projectId), projectSite(projectId)]);
  if (!project || !owner) throw new ThumbRefused("not_found", "This thumbnail can't be found, so nothing was made or paid for. It may have been deleted.", 404);
  const variant = project.variants.find((v) => v.id === variantId);
  if (!variant) throw new ThumbRefused("variant_not_found", "This variation isn't in the thumbnail any more, so nothing was made or paid for.", 404);
  run.seq = project.seq ?? null;
  const templateCover = want.templateCover !== undefined ? want.templateCover : await coverOf(spec, deps);
  const result: ThumbResult = {
    projectId,
    seq: run.seq,
    site: owner.site,
    asked: 1,
    made: [],
    errors: [],
    stoppedAt: null,
    problem: null,
    provider: spec.provider,
    model: spec.modelId,
  };
  if (signal?.aborted) return { ...result, stoppedAt: 0 };
  const out = await deps.render({
    spec,
    templateCover,
    count: 1,
    startIdx: variant.idx,
    hints: want.hint ? [want.hint] : undefined,
    extraDirection: want.direction,
    extraReferences: want.references,
    keep: {
      projectId,
      site: owner.site,
      label: run.seq ? `thumbnail #${run.seq}` : "a thumbnail",
      replaces: { variantId, had: want.had ?? variant.imageUrl },
      tryAgain: want.tryAgain,
      signal,
    },
  });
  Object.assign(result, { errors: out.errors, problem: out.problem ?? null, provider: out.provider, model: out.model });
  const [image] = out.results;
  if (!image) return signal?.aborted && !out.problem ? { ...result, errors: [], stoppedAt: 0 } : result;
  try {
    const saved = image.kept ? await saveThumb(projectId, image.kept) : await deps.replaceVariant(variantId, projectId, image);
    if (!saved) throw new ThumbRefused("save_failed", "The image was made but couldn't be saved.", 500);
    result.made.push(saved);
  } catch (err) {
    if (!(err instanceof ThumbRefused)) throw err;
    result.errors.push(err.message);
    result.problem = { code: err.code, message: err.message, started: true, ...(err.more.token ? { token: err.more.token } : {}) };
  }
  return result;
}

/* ───────────────────────────── saving ───────────────────────────── */

/** Saves a paid image as a variation, and keeps it until that's certain. Free. Throws ThumbRefused when it isn't saved. */
async function saveThumb(projectId: string, image: PaidImage<ThumbSave>): Promise<ThumbVariant> {
  let saved: ThumbVariant | null;
  try {
    const { idx, prompt, meta, replaces } = image.record.save;
    const { bytes, ext } = await image.image();
    // With its own token, so it's the same file and the same variation every time.
    const { url } = await saveThumbFile(bytes, { fileName: `image.${ext}`, subdir: "generated", id: image.token });
    saved = await placeVariant(projectId, { id: image.token, idx, imageUrl: url, prompt, meta, replaces });
  } catch (err) {
    const { onDisk } = image;
    image.release();
    if (err instanceof PaidRefused) throw refusedBy(err);
    console.error(`[thumbs] couldn't save the image made for ${projectId} (kept as ${image.token}):`, String((err as Error)?.message ?? err).slice(0, 200));
    throw new ThumbRefused(
      "save_failed",
      onDisk
        ? "The image was made but couldn't be saved. It's been kept, so you can save it again for free."
        : "The image was made but couldn't be saved. It's only in memory, because it couldn't be written to disk, so it'll be lost when RanknestAI closes. You can save it again for free before then.",
      500,
    );
  }
  image.close();
  if (!saved) {
    throw new ThumbRefused("not_added", "The image was made, but its thumbnail was deleted in the meantime, so it wasn't added. The image file has been kept.", 409);
  }
  return saved;
}

/** What's waiting for someone on this project. Throws ThumbRefused if that can't be read. */
export const waitingThumbs = (projectId: string): WaitingImage[] => check(() => waitingImages(ownerOf(projectId)));

/** A project's kept images belong to it, and to the site it's for. */
async function keptOwner(projectId: string): Promise<{ owner: PaidOwner; site: string | null }> {
  const found = /^[0-9a-f-]{36}$/i.test(projectId) ? await projectSite(projectId) : null;
  if (!found) throw new ThumbRefused("not_found", "This thumbnail can't be found, so nothing was changed. It may have been deleted.", 404);
  return { owner: ownerOf(projectId), site: found.site };
}

/**
 * Saves a kept image as a variation. It never pays for anything, and never replaces a newer image. Two of
 * these for the same image at once are one save, and both get its answer.
 */
export function saveKeptThumb(projectId: string, token: string): Promise<ThumbVariant> {
  const same = JSON.stringify([projectId, token]);
  const now = runs.saving.get(same);
  if (now) return now;
  const save = (async () => {
    const { owner, site } = await keptOwner(projectId);
    return saveThumb(projectId, check(() => openKept<ThumbSave>(owner, site, token)));
  })().finally(() => runs.saving.delete(same));
  runs.saving.set(same, save);
  return save;
}

/** Deletes a kept image, or clears a warning. Only after someone was told what that means, and said yes. */
export async function deleteKeptThumb(projectId: string, token: string): Promise<void> {
  const { owner, site } = await keptOwner(projectId);
  check(() => deleteKept(owner, site, token));
}
