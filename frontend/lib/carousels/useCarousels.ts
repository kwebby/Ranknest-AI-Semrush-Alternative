"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  CAROUSEL_CHANGED,
  DOC_FIELDS,
  mergeCarousel,
  noConflicts,
  savePayload,
  takeSaved,
  type CarouselConflicts,
} from "@/components/carousels/live";
import {
  NOT_PAINTING,
  answersSoFar,
  dismissNotes,
  onPainting,
  openEditor,
  paintAll,
  paintSlide,
  paintingOf,
  stopPainting,
} from "@/components/carousels/painting";
import type { Approved } from "@/components/carousels/painting";
import { refusalText } from "@/components/carousels/refusal";
import { sameJson } from "@/lib/flow/merge";
import { noteSiteError } from "@/lib/siteData";
import type {
  BrandConfig,
  CarouselDoc,
  CarouselRatio,
  CarouselSlide,
  CarouselSource,
  CreditConfig,
  GenQuality,
} from "./types";

/**
 * The whole carousel workflow in one hook: kick off the writing job, poll it,
 * edit the returned doc, and paint slides one at a time with gpt-image-2.
 *
 * Two things worth knowing:
 * - Painting isn't kept here, because it goes on when the editor closes. It's in
 *   components/carousels/painting.ts, by carousel. While a carousel is open, this hook gives
 *   that file its slides, and shows what it says.
 * - `docRef` shadows the `doc` state because what happens between renders (an image
 *   landing, a save answering) must see the latest slides; state there would be stale.
 * - `runId` invalidates in-flight polling. Loading another doc or resetting bumps it
 *   so a job that is still polling can't clobber what the user is now looking at.
 * - `baseRef` is the carousel as last read from or saved to the server. Every save says which
 *   copy it was made from (`ifUpdatedAt`); when AI chat (or a slide painted meanwhile) saved the
 *   carousel since, the server answers 409 with what it has and the editor merges it in
 *   (components/carousels/live.ts) instead of putting its older copy back. AI chat's changes also
 *   arrive as "carousel:changed" while this editor is open: it saves its own edits, reads the
 *   carousel again and merges, so a repaint's image shows without a reload. A slide both changed
 *   keeps the user's version on screen (AI chat's stays saved) until they choose.
 */

/**
 * The brand picker offers an `auto` theme, and an editor's slide can have a transient
 * `generating` status that is never persisted (nothing sets it now, but merging still
 * understands it). Neither is part of the stored shapes in ./types, so widen them here.
 */
export type EditorSlide = Omit<CarouselSlide, "status"> & {
  status: CarouselSlide["status"] | "generating";
};

export type EditorBrandConfig = Omit<BrandConfig, "theme"> & {
  theme?: "auto" | "light" | "dark" | null;
};

export type EditorDoc = Omit<CarouselDoc, "slides" | "brand"> & {
  slides: EditorSlide[];
  brand: EditorBrandConfig;
};

/** What the setup panel hands to `generate()`. */
export interface GeneratePayload {
  /** Image model for the slides; falls back to gpt-image-2 on the OpenAI key. */
  modelId?: string;
  provider?: "openai" | "openrouter";
  title: string;
  presetId: string;
  ratio: CarouselRatio;
  slideCount: number;
  quality: GenQuality;
  source: CarouselSource;
  brand: EditorBrandConfig;
  credit: CreditConfig;
  property: string | null;
}

/** Row shape returned by GET /api/carousels/job. */
export interface CarouselListItem {
  id: string;
  seq: number;
  title: string;
  property: string | null;
  presetId: string;
  ratio: CarouselRatio;
  slideCount: number;
  cover: string | null;
  updatedAt: string | null;
}

export interface GenProgress {
  phase: string;
  done: number;
  total: number;
}

interface JobStatus {
  status: "running" | "error" | "done";
  phase?: string;
  done?: number;
  total?: number;
  error?: string;
  doc?: EditorDoc;
}

/** An open price question: what it says, and what a yes starts. */
export interface PriceAsk {
  title: string;
  detail: string;
  confirm: string;
  answer: (yes: boolean) => void;
}

/** The price, from a free GET, and what a yes is for. Null when it couldn't be worked out. */
async function priceOf(url: string): Promise<{ price?: string; approval?: Approved; painting?: string[] } | null> {
  return (await fetch(url, { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)) as { price?: string; approval?: Approved; painting?: string[] } | null;
}

const NO_PRICE = "RanknestAI couldn't work out the price, so nothing was started or paid for. Try again.";

export function useCarousels() {
  const [doc, setDocState] = useState<EditorDoc | null>(null);
  /** The price question that's open. */
  const [priceAsk, setPriceAsk] = useState<PriceAsk | null>(null);
  /** Said instead of a price question: it couldn't be worked out, or the image is already being made. */
  const [priceNote, setPriceNote] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<GenProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The sentence to show for `error`, when there is one (components/carousels/refusal.ts). */
  const [refusal, setRefusal] = useState<string | null>(null);

  const [conflicts, setConflictsState] = useState<CarouselConflicts | null>(null);

  const runId = useRef(0);
  const docRef = useRef<EditorDoc | null>(null);
  /** The carousel as the server last had it, to this editor's knowledge (see above). */
  const baseRef = useRef<EditorDoc | null>(null);
  const conflictsRef = useRef<CarouselConflicts | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Saves go one at a time: two in flight would carry the same `ifUpdatedAt`, and the second would be refused. */
  const saveChain = useRef<Promise<unknown>>(Promise.resolve());
  const reconciling = useRef(false);
  const readAgain = useRef(false);
  /** How many painting answers had come back when the carousel on screen was read (painting.ts). */
  const readAt = useRef(0);

  const setDoc = useCallback((next: EditorDoc | null) => {
    docRef.current = next;
    setDocState(next);
  }, []);

  const setConflicts = useCallback((next: CarouselConflicts | null) => {
    const value = noConflicts(next) ? null : next;
    conflictsRef.current = value;
    setConflictsState(value);
  }, []);

  /** A carousel read from (or just saved to) the server: what the editor shows and syncs against. */
  const takeServer = useCallback(
    (next: EditorDoc | null) => {
      baseRef.current = next;
      setConflicts(null);
    },
    [setConflicts],
  );

  /**
   * Merge the server's carousel into the one on screen (live.ts mergeCarousel). True when what is
   * on screen now still differs from the server's: the user's own edits, saved next.
   */
  const mergeIn = useCallback(
    (server: EditorDoc): boolean => {
      const local = docRef.current;
      if (!local || local.id !== server.id) return false;
      const base = baseRef.current?.id === server.id ? baseRef.current : null;
      if (!base) {
        baseRef.current = server;
        setDoc(server);
        return false;
      }
      const merged = mergeCarousel(base, local, server, conflictsRef.current);
      baseRef.current = server;
      setConflicts(merged.conflicts);
      setDoc(merged.doc);
      const payload = savePayload(merged.doc, server, merged.conflicts);
      return (
        !!payload &&
        (DOC_FIELDS.some((f) => !sameJson(payload[f], server[f])) || !sameJson(payload.slides, server.slides))
      );
    },
    [setDoc, setConflicts],
  );

  /** One PUT of the editor's carousel; a 409 merges the server's in and tries once more. */
  const putNow = useCallback(
    async (retry: boolean): Promise<boolean> => {
      const current = docRef.current;
      if (!current) return true;
      const base = baseRef.current?.id === current.id ? baseRef.current : null;
      // While the slide list itself is in conflict nothing is saved: the user chooses first.
      const payload = savePayload(current, base, conflictsRef.current);
      if (!payload) return false;
      const res = await fetch(`/api/carousels/${current.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slides: payload.slides,
          title: payload.title,
          presetId: payload.presetId,
          ratio: payload.ratio,
          quality: payload.quality,
          brand: payload.brand,
          credit: payload.credit,
          ...(base?.updatedAt ? { ifUpdatedAt: base.updatedAt } : {}),
        }),
      }).catch(() => null);
      if (!res) return false;
      if (res.status === 409) {
        const json = (await res.json().catch(() => null)) as { doc?: EditorDoc } | null;
        if (!json?.doc) return false;
        const unsaved = mergeIn(json.doc);
        if (unsaved && retry) return putNow(false);
        return !unsaved && noConflicts(conflictsRef.current);
      }
      if (!res.ok) return false;
      const json = (await res.json().catch(() => null)) as { doc?: EditorDoc } | null;
      if (json?.doc && docRef.current?.id === json.doc.id) baseRef.current = json.doc;
      // With a conflict open, what is stored is not what is on screen (AI chat's slide is kept for it).
      return noConflicts(conflictsRef.current);
    },
    [mergeIn],
  );

  /**
   * Saves the editor now. True when the server stored it (or there is nothing open): the LinkedIn
   * PDF is printed from the stored carousel, so a save that failed must not be taken for one that
   * landed — nor one made while a conflict with AI chat is open (the user chooses first). The
   * autosave ignores the answer, as it always has.
   */
  const flushSave = useCallback(async (): Promise<boolean> => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const run = saveChain.current.then(() => putNow(true));
    saveChain.current = run.catch(() => false);
    return run.catch(() => false);
  }, [putNow]);

  const scheduleSave = useCallback(() => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void flushSave(), 800);
  }, [flushSave]);

  /**
   * AI chat changed this carousel: save the editor's own edits first, then read it again and
   * merge. Calls that arrive while one runs are folded into one more read.
   */
  const reconcile = useCallback(async () => {
    if (!docRef.current) return;
    if (reconciling.current) {
      readAgain.current = true;
      return;
    }
    reconciling.current = true;
    try {
      do {
        readAgain.current = false;
        const id: string | undefined = docRef.current?.id;
        if (!id) break;
        if (saveTimer.current) await flushSave();
        else await saveChain.current;
        const res = (await fetch(`/api/carousels/${id}`, { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null)) as { doc?: EditorDoc } | null;
        if (res?.doc && docRef.current?.id === id && mergeIn(res.doc)) scheduleSave();
      } while (readAgain.current);
    } finally {
      reconciling.current = false;
    }
  }, [flushSave, mergeIn, scheduleSave]);

  useEffect(() => {
    const onChanged = (e: Event) => {
      const detail = (e as CustomEvent<{ id?: string }>).detail;
      if (!detail?.id || detail.id !== docRef.current?.id) return;
      void reconcile();
    };
    window.addEventListener(CAROUSEL_CHANGED, onChanged);
    return () => window.removeEventListener(CAROUSEL_CHANGED, onChanged);
  }, [reconcile]);

  // Painting goes on when this closes, so it's followed here and not run here (painting.ts).
  const docId = doc?.id ?? null;
  const subscribe = useCallback((go: () => void) => (docId ? onPainting(docId, go) : () => {}), [docId]);
  const painting = useSyncExternalStore(subscribe, () => paintingOf(docId), () => NOT_PAINTING);

  useEffect(() => {
    if (!docId) return;
    const here = () => (docRef.current?.id === docId ? docRef.current : null);
    const close = openEditor(docId, {
      slides: () => here()?.slides ?? null,
      save: async () => {
        if (here()) await (saveTimer.current ? flushSave() : saveChain.current);
      },
      change: (slideId, patch) => {
        const current = here();
        if (current) setDoc({ ...current, slides: current.slides.map((s) => (s.id === slideId ? { ...s, ...patch } : s)) });
      },
      merge: (server) => {
        if (here() && mergeIn(server)) scheduleSave();
      },
    });
    // An image landed after this carousel was read, so it isn't on screen yet.
    if (answersSoFar() !== readAt.current) void reconcile();
    return close;
  }, [docId, flushSave, mergeIn, reconcile, scheduleSave, setDoc]);

  /**
   * The user's answer to a conflict: "saved" shows AI chat's version of everything in conflict,
   * "mine" keeps theirs and saves it over AI chat's.
   */
  const resolveConflicts = useCallback(
    (choice: "saved" | "mine") => {
      const current = docRef.current;
      const base = baseRef.current;
      const open = conflictsRef.current;
      if (!current || !open) return;
      if (choice === "saved" && base?.id === current.id) setDoc(takeSaved(current, base, open));
      setConflicts(null);
      if (choice === "mine") void flushSave();
    },
    [setDoc, setConflicts, flushSave],
  );

  /** Start the writing job and poll it to completion (max 400 × 1.5s = 10 min). */
  /** Writes a carousel now. `approved` is the yes to its price question (askGenerate): without one, the server refuses. */
  const generate = useCallback(
    async (payload: GeneratePayload, approved?: { kind: string; research: boolean }) => {
      const run = ++runId.current;
      setLoading(true);
      setError(null);
      setRefusal(null);
      setProgress({ phase: "Starting", done: 0, total: 3 });
      setDoc(null);
      try {
        const started = (await fetch("/api/carousels/job", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(approved ? { ...payload, approved } : payload),
        }).then((r) => r.json())) as { jobId?: string; error?: string; message?: string } | null;

        if (!started?.jobId) {
          noteSiteError(started?.error, payload.property);
          setError(started?.error ?? "start_failed");
          setRefusal(refusalText(started));
          setLoading(false);
          setProgress(null);
          return;
        }

        for (let i = 0; i < 400; i++) {
          if (run !== runId.current) return;
          await new Promise((r) => setTimeout(r, 1500));
          const status = (await fetch(`/api/carousels/status?id=${started.jobId}`, {
            cache: "no-store",
          })
            .then((r) => r.json())
            .catch(() => null)) as JobStatus | null;
          if (!status) continue;
          if (run !== runId.current) return;
          if (status.status === "running") {
            setProgress({
              phase: status.phase ?? "Working",
              done: status.done ?? 0,
              total: status.total ?? 3,
            });
            continue;
          }
          if (status.status === "error") {
            setError(status.error ?? "carousel_failed");
            setRefusal(refusalText(status));
            break;
          }
          if (status.status === "done" && status.doc) {
            readAt.current = answersSoFar();
            takeServer(status.doc);
            setDoc(status.doc);
            setProgress(null);
            break;
          }
        }
      } catch {
        setError("carousel_failed");
      } finally {
        if (run === runId.current) {
          setLoading(false);
          setProgress(null);
        }
      }
    },
    [setDoc, takeServer],
  );

  /** Asks the price first, then runs `yes` with nothing else. Resolves once it's answered and done. */
  const ask = useCallback(
    (price: string, what: { title: string; confirm: string }, yes: () => Promise<unknown>): Promise<void> =>
      new Promise((done) => {
        setPriceNote(null);
        setPriceAsk({
          ...what,
          detail: price,
          answer: (ok) => {
            setPriceAsk(null);
            if (!ok) return done();
            void yes().finally(() => done());
          },
        });
      }),
    [],
  );

  /** "Generate carousel": its price first. Writing the slides spends nothing on images. */
  const askGenerate = useCallback(
    async (payload: GeneratePayload): Promise<void> => {
      const kind = payload.source?.kind ?? "topic";
      const approved = { kind, research: payload.source?.research === true || kind === "research" };
      const json = await priceOf(`/api/carousels/job?price=1&kind=${encodeURIComponent(kind)}&research=${approved.research ? 1 : 0}`);
      if (!json?.price) return setPriceNote(NO_PRICE);
      await ask(json.price, { title: "Generate this carousel?", confirm: "Generate" }, () => generate(payload, approved));
    },
    [ask, generate],
  );

  const loadDoc = useCallback(
    async (id: string) => {
      const landed = answersSoFar();
      const res = (await fetch(`/api/carousels/${id}`, { cache: "no-store" })
        .then((r) => r.json())
        .catch(() => null)) as { doc?: EditorDoc } | null;
      if (!res?.doc) return false;
      runId.current++;
      setError(null);
      setRefusal(null);
      setLoading(false);
      setProgress(null);
      readAt.current = landed;
      takeServer(res.doc);
      // A failure isn't saved until something else is, so show one from before this was opened.
      const { errors } = paintingOf(res.doc.id);
      setDoc({ ...res.doc, slides: res.doc.slides.map((s) => (errors[s.id] ? { ...s, status: "error", error: errors[s.id] } : s)) });
      return true;
    },
    [setDoc, takeServer],
  );

  const patchDoc = useCallback(
    (patch: Partial<EditorDoc>) => {
      const current = docRef.current;
      if (!current) return;
      setDoc({ ...current, ...patch });
      scheduleSave();
    },
    [setDoc, scheduleSave],
  );

  const updateSlide = useCallback(
    (index: number, patch: Partial<EditorSlide>) => {
      const current = docRef.current;
      if (!current) return;
      setDoc({
        ...current,
        slides: current.slides.map((s, i) => (i === index ? { ...s, ...patch } : s)),
      });
      scheduleSave();
    },
    [setDoc, scheduleSave],
  );

  /**
   * Paints one slide now. `approved` is the user's yes to its price question (askPaintOne): without one,
   * the server refuses and nothing is spent.
   */
  const generateOne = useCallback(async (index: number, opts?: { prompt?: string; approved?: Approved }): Promise<boolean> => {
    const current = docRef.current;
    const slide = current?.slides[index];
    return current && slide ? paintSlide(current.id, slide.id, opts?.prompt, opts?.approved) : false;
  }, []);

  /** Paint every slide in order, no more than `max`; `force` also repaints slides that already have art. */
  const generateAllImages = useCallback(async (force = false, approved?: Approved, max?: number): Promise<void> => {
    if (docRef.current) await paintAll(docRef.current.id, force, approved, max);
  }, []);

  /** One slide's image, after its price question. One already being made is joined, and nothing is asked. */
  const askPaintOne = useCallback(
    async (index: number, opts?: { prompt?: string }): Promise<void> => {
      const current = docRef.current;
      const slide = current?.slides[index];
      if (!current || !slide) return;
      const json = await priceOf(`/api/carousels/image?id=${encodeURIComponent(current.id)}&price=1`);
      if (json?.painting?.includes(slide.id)) {
        return setPriceNote(`Slide ${index + 1}'s image is already being made, so nothing new was started or charged. It'll show here when it's saved.`);
      }
      if (!json?.price || !json.approval) return setPriceNote(NO_PRICE);
      const approval = json.approval;
      const again = !!slide.imageUrl;
      await ask(
        `${json.price} It's saved on this slide${again ? ", in place of its image now" : ""}.`,
        { title: again ? `Make slide ${index + 1}'s image again?` : `Make slide ${index + 1}'s image?`, confirm: again ? "Make it again" : "Make image" },
        () => generateOne(index, { prompt: opts?.prompt, approved: approval }),
      );
    },
    [ask, generateOne],
  );

  /** Paint every slide in order; `force` also repaints slides that already have art. After its price question. */
  const askPaintAll = useCallback(
    async (force = false): Promise<void> => {
      const current = docRef.current;
      if (!current) return;
      const n = force ? current.slides.length : current.slides.filter((s) => !s.imageUrl).length;
      if (!n) return;
      const json = await priceOf(`/api/carousels/image?id=${encodeURIComponent(current.id)}&price=${n}`);
      if (!json?.price || !json.approval) return setPriceNote(NO_PRICE);
      const approval = json.approval;
      await ask(
        `${json.price} They're saved on this carousel's slides, in order.`,
        { title: force ? `Make all ${n} images again?` : n === 1 ? "Make the missing image?" : `Make the ${n} missing images?`, confirm: force ? "Make them again" : `Make ${n}` },
        () => generateAllImages(force, approval, n),
      );
    },
    [ask, generateAllImages],
  );

  const stopAll = useCallback(() => {
    if (docRef.current) stopPainting(docRef.current.id);
  }, []);

  const dismissPaintNotes = useCallback(() => {
    if (docRef.current) dismissNotes(docRef.current.id);
  }, []);

  const reset = useCallback(() => {
    runId.current++;
    takeServer(null);
    setDoc(null);
    setError(null);
    setRefusal(null);
    setProgress(null);
    setLoading(false);
  }, [setDoc, takeServer]);

  return {
    doc,
    loading,
    progress,
    error,
    refusal,
    /** The slide being painted here. -1 when it's one that isn't on screen any more. */
    genIdx: painting.slide === null ? null : (doc?.slides.findIndex((s) => s.id === painting.slide) ?? -1),
    genAll: painting.all,
    stopping: painting.stopping,
    /** Slides being painted by another window or AI chat, by id. */
    elsewhere: painting.elsewhere,
    /** What went wrong with painting that isn't about a slide that's still here. */
    notes: painting.notes,
    dismissNotes: dismissPaintNotes,
    generate,
    /** "Generate carousel"'s button: the price question first, then generate. */
    askGenerate,
    /** The open price question, and what to say instead of one. */
    priceAsk,
    priceNote,
    dismissPriceNote: () => setPriceNote(null),
    loadDoc,
    patchDoc,
    updateSlide,
    generateOne,
    generateAllImages,
    /** The editor's buttons: the price question first, then generateOne or generateAllImages. */
    askPaintOne,
    askPaintAll,
    stopAll,
    flushSave,
    reset,
    setDoc,
    conflicts,
    resolveConflicts,
  };
}
